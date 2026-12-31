package novelaipool

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/QuantumNous/new-api/common"
)

const (
	OptionQueueConfig = "NovelAIQueueConfig"

	MaxConcurrencyPerKey = 3
	MaxDelayMinSec       = 120
	MaxDelayMaxSec       = 180
	MaxAllowedQueueSize  = 200
	MinQueueWaitSec      = 10
	MaxQueueWaitSec      = 300

	defaultQueueIdleDuration = 2 * time.Second
	delayPollInterval        = 200 * time.Millisecond
)

var (
	ErrQueueFull    = errors.New("novelai generation queue is full")
	ErrQueueTimeout = errors.New("timed out waiting in novelai generation queue")
)

// QueueConfig controls per-account concurrency, burst-aware random delay, and
// bounded FIFO queuing for NovelAI generation requests.
type QueueConfig struct {
	ConcurrencyPerKey int  `json:"concurrency_per_key"`
	DelayMinSec       int  `json:"delay_min_sec"`
	DelayMaxSec       int  `json:"delay_max_sec"`
	MaxQueueSize      int  `json:"max_queue_size"`
	MaxQueueWaitSec   int  `json:"max_queue_wait_sec"`
	ApplyToAllKeys    bool `json:"apply_to_all_keys"`
}

func DefaultQueueConfig() QueueConfig {
	return QueueConfig{
		ConcurrencyPerKey: 1,
		DelayMinSec:       8,
		DelayMaxSec:       30,
		MaxQueueSize:      32,
		MaxQueueWaitSec:   90,
		ApplyToAllKeys:    false,
	}
}

// NormalizeQueueConfig clamps bounds and swaps inverted delay ranges.
func NormalizeQueueConfig(cfg QueueConfig) QueueConfig {
	cfg.ConcurrencyPerKey = min(max(cfg.ConcurrencyPerKey, 1), MaxConcurrencyPerKey)
	cfg.DelayMinSec = min(max(cfg.DelayMinSec, 0), MaxDelayMinSec)
	cfg.DelayMaxSec = min(max(cfg.DelayMaxSec, 0), MaxDelayMaxSec)
	if cfg.DelayMinSec > cfg.DelayMaxSec {
		cfg.DelayMinSec, cfg.DelayMaxSec = cfg.DelayMaxSec, cfg.DelayMinSec
	}
	cfg.MaxQueueSize = min(max(cfg.MaxQueueSize, 0), MaxAllowedQueueSize)
	cfg.MaxQueueWaitSec = min(max(cfg.MaxQueueWaitSec, MinQueueWaitSec), MaxQueueWaitSec)
	return cfg
}

// ValidateAndMarshalQueueConfig strictly validates an admin-supplied JSON string
// and returns normalized JSON suitable for persistence in options.
func ValidateAndMarshalQueueConfig(raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		encoded, err := common.Marshal(DefaultQueueConfig())
		return string(encoded), err
	}
	cfg := DefaultQueueConfig()
	if err := common.UnmarshalJsonStr(raw, &cfg); err != nil {
		return "", fmt.Errorf("invalid NovelAI queue config JSON: %w", err)
	}
	if cfg.ConcurrencyPerKey < 1 || cfg.ConcurrencyPerKey > MaxConcurrencyPerKey {
		return "", fmt.Errorf("concurrency_per_key must be between 1 and %d", MaxConcurrencyPerKey)
	}
	if cfg.DelayMinSec < 0 || cfg.DelayMinSec > MaxDelayMinSec {
		return "", fmt.Errorf("delay_min_sec must be between 0 and %d", MaxDelayMinSec)
	}
	if cfg.DelayMaxSec < 0 || cfg.DelayMaxSec > MaxDelayMaxSec {
		return "", fmt.Errorf("delay_max_sec must be between 0 and %d", MaxDelayMaxSec)
	}
	if cfg.MaxQueueSize < 0 || cfg.MaxQueueSize > MaxAllowedQueueSize {
		return "", fmt.Errorf("max_queue_size must be between 0 and %d", MaxAllowedQueueSize)
	}
	if cfg.MaxQueueWaitSec < MinQueueWaitSec || cfg.MaxQueueWaitSec > MaxQueueWaitSec {
		return "", fmt.Errorf("max_queue_wait_sec must be between %d and %d", MinQueueWaitSec, MaxQueueWaitSec)
	}
	cfg = NormalizeQueueConfig(cfg)
	encoded, err := common.Marshal(cfg)
	if err != nil {
		return "", err
	}
	return string(encoded), nil
}

// GetQueueConfig reads the live NovelAI queue configuration from OptionMap.
func GetQueueConfig() QueueConfig {
	common.OptionMapRWMutex.RLock()
	raw := common.OptionMap[OptionQueueConfig]
	common.OptionMapRWMutex.RUnlock()
	if strings.TrimSpace(raw) == "" {
		return DefaultQueueConfig()
	}
	cfg := DefaultQueueConfig()
	if err := common.UnmarshalJsonStr(raw, &cfg); err != nil {
		return DefaultQueueConfig()
	}
	return NormalizeQueueConfig(cfg)
}

// DelayBounds converts second bounds to a closed millisecond interval.
// Returns enabled=false when both bounds are 0.
func DelayBounds(minSec, maxSec int) (loMS, hiMS int64, enabled bool) {
	lo := min(max(minSec, 0), MaxDelayMinSec)
	hi := min(max(maxSec, 0), MaxDelayMaxSec)
	if lo > hi {
		lo, hi = hi, lo
	}
	if lo == 0 && hi == 0 {
		return 0, 0, false
	}
	return int64(lo) * 1000, int64(hi) * 1000, true
}

// DifferentDelay draws uniformly from [lo, hi] while avoiding repeating last
// when the interval has more than one millisecond.
func DifferentDelay(lo, hi int64, last *int64, roll func() uint64) int64 {
	if lo >= hi {
		return lo
	}
	span := uint64(hi-lo) + 1
	for range 8 {
		ms := lo + int64(roll()%span)
		if last == nil || ms != *last {
			return ms
		}
	}
	prev := lo
	if last != nil {
		prev = *last
	}
	if prev >= hi {
		return lo
	}
	return prev + 1
}

func shouldEndBurst(genNow, genAtSchedule uint64, running int) bool {
	return genNow == genAtSchedule && running == 0
}

func seedPaceRNG() uint64 {
	mixed := uint64(time.Now().UnixNano()) ^ 0x9E37_79B9_7F4A_7C15
	if mixed == 0 {
		return 0xA076_1D64_78BD_642F
	}
	return mixed
}

type accountLimiter struct {
	mu           sync.Mutex
	running      int
	burst        bool
	gen          uint64
	hasLast      bool
	lastMS       int64
	rng          uint64
	idleDuration time.Duration
	onRelease    func()
}

func newAccountLimiter(idleDuration time.Duration, onRelease func()) *accountLimiter {
	return &accountLimiter{
		idleDuration: idleDuration,
		onRelease:    onRelease,
	}
}

func (l *accountLimiter) nextUint64Locked() uint64 {
	x := l.rng
	if x == 0 {
		x = seedPaceRNG()
	}
	x ^= x >> 12
	x ^= x << 25
	x ^= x >> 27
	if x == 0 {
		x = 0x9E37_79B9_7F4A_7C15
	}
	l.rng = x
	return x * 0x2545_F491_4F6C_DD1D
}

func (l *accountLimiter) drawLocked(minSec, maxSec int) (int64, bool) {
	lo, hi, enabled := DelayBounds(minSec, maxSec)
	if !enabled {
		return 0, false
	}
	var lastPtr *int64
	if l.hasLast {
		v := l.lastMS
		lastPtr = &v
	}
	ms := DifferentDelay(lo, hi, lastPtr, l.nextUint64Locked)
	l.lastMS = ms
	l.hasLast = true
	return ms, true
}

func (l *accountLimiter) tryAcquire(maxConcurrent int, activeCounter *atomic.Int64) *QueuePermit {
	limit := max(maxConcurrent, 1)
	l.mu.Lock()
	if l.running >= limit {
		l.mu.Unlock()
		return nil
	}
	l.running++
	l.mu.Unlock()
	if activeCounter != nil {
		activeCounter.Add(1)
	}
	return &QueuePermit{
		limiter:       l,
		activeCounter: activeCounter,
	}
}

func (l *accountLimiter) releasePermit(activeCounter *atomic.Int64) {
	if activeCounter != nil {
		activeCounter.Add(-1)
	}
	l.mu.Lock()
	if l.running > 0 {
		l.running--
	}
	if l.running == 0 {
		l.gen++
		genAtSchedule := l.gen
		idle := l.idleDuration
		if idle <= 0 {
			idle = defaultQueueIdleDuration
		}
		time.AfterFunc(idle, func() {
			l.mu.Lock()
			if shouldEndBurst(l.gen, genAtSchedule, l.running) {
				l.burst = false
			}
			l.mu.Unlock()
		})
	}
	onRelease := l.onRelease
	l.mu.Unlock()
	if onRelease != nil {
		onRelease()
	}
}

// QueuePermit holds a per-account concurrency slot until Release is called.
type QueuePermit struct {
	limiter       *accountLimiter
	activeCounter *atomic.Int64
	once          sync.Once
}

func (p *QueuePermit) Release() {
	if p == nil || p.limiter == nil {
		return
	}
	p.once.Do(func() {
		p.limiter.releasePermit(p.activeCounter)
	})
}

// WaitTurn sleeps for a fresh non-repeating random delay when inside an active
// burst while holding the account permit so later requests cannot overtake it.
// Returns false when ctx is canceled before the upstream call should start.
func (p *QueuePermit) WaitTurn(ctx context.Context, cfgFn func() QueueConfig) bool {
	if p == nil || p.limiter == nil {
		return ctx.Err() == nil
	}
	if ctx.Err() != nil {
		return false
	}
	l := p.limiter
	l.mu.Lock()
	inBurst := l.burst
	var waitMS int64
	var hasDelay bool
	if inBurst {
		cfg := cfgFn()
		waitMS, hasDelay = l.drawLocked(cfg.DelayMinSec, cfg.DelayMaxSec)
	}
	l.mu.Unlock()

	if inBurst && hasDelay && waitMS > 0 {
		deadline := time.Now().Add(time.Duration(waitMS) * time.Millisecond)
		timer := time.NewTimer(min(time.Duration(waitMS)*time.Millisecond, delayPollInterval))
		defer timer.Stop()
		for {
			select {
			case <-ctx.Done():
				return false
			case <-timer.C:
				if ctx.Err() != nil {
					return false
				}
				cfg := cfgFn()
				if _, _, enabled := DelayBounds(cfg.DelayMinSec, cfg.DelayMaxSec); !enabled {
					break
				}
				left := time.Until(deadline)
				if left <= 0 {
					break
				}
				timer.Reset(min(left, delayPollInterval))
				continue
			}
			break
		}
	}

	if ctx.Err() != nil {
		return false
	}
	l.mu.Lock()
	l.burst = true
	l.mu.Unlock()
	return true
}

type queueWaiter struct {
	ch chan struct{}
}

// QueueMetrics reports sanitized real-time queue status.
type QueueMetrics struct {
	QueuedCount int `json:"queued_count"`
	ActiveSlots int `json:"active_slots"`
}

// PoolQueue coordinates per-account Gate/Pace limiters behind a bounded FIFO
// waiter queue so different visitors are served strictly in arrival order.
type PoolQueue struct {
	mu           sync.Mutex
	waiters      []*queueWaiter
	limiters     sync.Map // map[string]*accountLimiter
	activeSlots  atomic.Int64
	idleDuration time.Duration
}

func NewPoolQueue(idleDuration time.Duration) *PoolQueue {
	if idleDuration <= 0 {
		idleDuration = defaultQueueIdleDuration
	}
	return &PoolQueue{idleDuration: idleDuration}
}

var defaultPoolQueue = NewPoolQueue(defaultQueueIdleDuration)

func (q *PoolQueue) getLimiter(accountKey string) *accountLimiter {
	if v, ok := q.limiters.Load(accountKey); ok {
		return v.(*accountLimiter)
	}
	created := newAccountLimiter(q.idleDuration, q.notifyHead)
	actual, _ := q.limiters.LoadOrStore(accountKey, created)
	return actual.(*accountLimiter)
}

func (q *PoolQueue) notifyHead() {
	q.mu.Lock()
	if len(q.waiters) > 0 {
		select {
		case q.waiters[0].ch <- struct{}{}:
		default:
		}
	}
	q.mu.Unlock()
}

func (q *PoolQueue) removeWaiterLocked(target *queueWaiter) {
	for i, w := range q.waiters {
		if w == target {
			q.waiters = append(q.waiters[:i], q.waiters[i+1:]...)
			if i == 0 && len(q.waiters) > 0 {
				select {
				case q.waiters[0].ch <- struct{}{}:
				default:
				}
			}
			return
		}
	}
}

// TryAcquireAccount attempts to take one permit on accountKey without waiting.
func (q *PoolQueue) TryAcquireAccount(accountKey string, maxConcurrent int) *QueuePermit {
	return q.getLimiter(accountKey).tryAcquire(maxConcurrent, &q.activeSlots)
}

// AcquireWithQueue runs tryAcquire in strict FIFO order. tryAcquire returns:
//   - (permit, true) when an account slot was acquired;
//   - (nil, true) when eligible accounts exist but are currently busy;
//   - (nil, false) when no eligible account exists (returns immediately).
func (q *PoolQueue) AcquireWithQueue(
	ctx context.Context,
	cfgFn func() QueueConfig,
	tryAcquire func() (*QueuePermit, bool),
) (*QueuePermit, error) {
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}

	q.mu.Lock()
	noWaiters := len(q.waiters) == 0
	q.mu.Unlock()

	if noWaiters {
		permit, eligible := tryAcquire()
		if permit != nil {
			return permit, nil
		}
		if !eligible {
			return nil, nil
		}
	}

	cfg := NormalizeQueueConfig(cfgFn())
	q.mu.Lock()
	if cfg.MaxQueueSize <= 0 || len(q.waiters) >= cfg.MaxQueueSize {
		q.mu.Unlock()
		return nil, ErrQueueFull
	}
	w := &queueWaiter{ch: make(chan struct{}, 1)}
	q.waiters = append(q.waiters, w)
	isHead := len(q.waiters) == 1
	q.mu.Unlock()
	if isHead {
		select {
		case w.ch <- struct{}{}:
		default:
		}
	}

	waitCtx, cancel := context.WithTimeout(ctx, time.Duration(cfg.MaxQueueWaitSec)*time.Second)
	defer cancel()
	ticker := time.NewTicker(delayPollInterval)
	defer ticker.Stop()

	for {
		select {
		case <-waitCtx.Done():
			q.mu.Lock()
			q.removeWaiterLocked(w)
			q.mu.Unlock()
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			return nil, ErrQueueTimeout
		case <-w.ch:
		case <-ticker.C:
		}

		q.mu.Lock()
		atHead := len(q.waiters) > 0 && q.waiters[0] == w
		q.mu.Unlock()
		if !atHead {
			continue
		}

		permit, eligible := tryAcquire()
		if permit != nil || !eligible {
			q.mu.Lock()
			q.removeWaiterLocked(w)
			q.mu.Unlock()
			return permit, nil
		}
	}
}

func (q *PoolQueue) Snapshot() QueueMetrics {
	q.mu.Lock()
	queued := len(q.waiters)
	q.mu.Unlock()
	return QueueMetrics{
		QueuedCount: queued,
		ActiveSlots: int(max(q.activeSlots.Load(), 0)),
	}
}

func OfficialAccountKey(channelID int) string {
	return "official:" + strconv.Itoa(channelID)
}

func ContributedAccountKey(contributionID int) string {
	return "contrib:" + strconv.Itoa(contributionID)
}

func TryAcquireAccountPermit(accountKey string, maxConcurrent int) *QueuePermit {
	return defaultPoolQueue.TryAcquireAccount(accountKey, maxConcurrent)
}

func AcquireWithQueue(ctx context.Context, tryAcquire func() (*QueuePermit, bool)) (*QueuePermit, error) {
	return defaultPoolQueue.AcquireWithQueue(ctx, GetQueueConfig, tryAcquire)
}

func QueueSnapshot() QueueMetrics {
	return defaultPoolQueue.Snapshot()
}
