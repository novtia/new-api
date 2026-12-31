package novelaipool

import (
	"context"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestDelayBoundsAndDifferentDelay(t *testing.T) {
	_, _, enabled := DelayBounds(0, 0)
	assert.False(t, enabled)

	lo, hi, enabled := DelayBounds(30, 8)
	require.True(t, enabled)
	assert.Equal(t, int64(8000), lo)
	assert.Equal(t, int64(30000), hi)

	lo, hi, enabled = DelayBounds(-4, 250)
	require.True(t, enabled)
	assert.Equal(t, int64(0), lo)
	assert.Equal(t, int64(180000), hi)

	prev := int64(1000)
	got := DifferentDelay(1000, 3000, &prev, func() uint64 { return 0 })
	assert.NotEqual(t, int64(1000), got)
	assert.GreaterOrEqual(t, got, int64(1000))
	assert.LessOrEqual(t, got, int64(3000))

	fixed := int64(8000)
	assert.Equal(t, int64(8000), DifferentDelay(8000, 8000, &fixed, func() uint64 { return 123 }))

	lim := newAccountLimiter(2*time.Second, nil)
	lim.rng = 0x1234_5678_9ABC_DEF0
	var last int64 = -1
	for range 32 {
		ms, ok := lim.drawLocked(8, 30)
		require.True(t, ok)
		if last >= 0 {
			assert.NotEqual(t, last, ms)
		}
		assert.GreaterOrEqual(t, ms, int64(8000))
		assert.LessOrEqual(t, ms, int64(30000))
		last = ms
	}
}

func TestShouldEndBurst(t *testing.T) {
	assert.True(t, shouldEndBurst(5, 5, 0))
	assert.False(t, shouldEndBurst(6, 5, 0))
	assert.False(t, shouldEndBurst(5, 5, 1))
}

func TestQueueConfigValidationAndLiveRead(t *testing.T) {
	encoded, err := ValidateAndMarshalQueueConfig(`{"concurrency_per_key":2,"delay_min_sec":20,"delay_max_sec":5,"max_queue_size":16,"max_queue_wait_sec":60,"apply_to_all_keys":true}`)
	require.NoError(t, err)
	assert.JSONEq(t, `{"concurrency_per_key":2,"delay_min_sec":5,"delay_max_sec":20,"max_queue_size":16,"max_queue_wait_sec":60,"apply_to_all_keys":true}`, encoded)

	_, err = ValidateAndMarshalQueueConfig(`{"concurrency_per_key":4}`)
	assert.Error(t, err)
	_, err = ValidateAndMarshalQueueConfig(`{"max_queue_wait_sec":5}`)
	assert.Error(t, err)
	_, err = ValidateAndMarshalQueueConfig(`{not-json`)
	assert.Error(t, err)

	common.OptionMapRWMutex.Lock()
	if common.OptionMap == nil {
		common.OptionMap = make(map[string]string)
	}
	prev := common.OptionMap[OptionQueueConfig]
	common.OptionMap[OptionQueueConfig] = encoded
	common.OptionMapRWMutex.Unlock()
	t.Cleanup(func() {
		common.OptionMapRWMutex.Lock()
		common.OptionMap[OptionQueueConfig] = prev
		common.OptionMapRWMutex.Unlock()
	})
	cfg := GetQueueConfig()
	assert.Equal(t, 2, cfg.ConcurrencyPerKey)
	assert.Equal(t, 5, cfg.DelayMinSec)
	assert.Equal(t, 20, cfg.DelayMaxSec)
	assert.True(t, cfg.ApplyToAllKeys)
}

func TestPoolQueueFIFOFullTimeoutAndHotDisable(t *testing.T) {
	q := NewPoolQueue(80 * time.Millisecond)
	cfg := QueueConfig{
		ConcurrencyPerKey: 1,
		DelayMinSec:       0,
		DelayMaxSec:       0,
		MaxQueueSize:      4,
		MaxQueueWaitSec:   10,
	}
	cfgFn := func() QueueConfig { return cfg }

	var mu sync.Mutex
	var order []int
	firstHeld := make(chan struct{})
	releaseFirst := make(chan struct{})

	var wg sync.WaitGroup
	wg.Go(func() {
		p, err := q.AcquireWithQueue(t.Context(), cfgFn, func() (*QueuePermit, bool) {
			return q.TryAcquireAccount("official:2", 1), true
		})
		require.NoError(t, err)
		require.NotNil(t, p)
		mu.Lock()
		order = append(order, 1)
		mu.Unlock()
		close(firstHeld)
		<-releaseFirst
		p.Release()
	})
	<-firstHeld

	for idx := 2; idx <= 4; idx++ {
		workerID := idx
		wg.Go(func() {
			p, err := q.AcquireWithQueue(t.Context(), cfgFn, func() (*QueuePermit, bool) {
				return q.TryAcquireAccount("official:2", 1), true
			})
			require.NoError(t, err)
			require.NotNil(t, p)
			mu.Lock()
			order = append(order, workerID)
			mu.Unlock()
			p.Release()
		})
		// Ensure sequential enqueue order deterministically.
		deadline := time.Now().Add(2 * time.Second)
		for q.Snapshot().QueuedCount < workerID-1 && time.Now().Before(deadline) {
			time.Sleep(5 * time.Millisecond)
		}
	}

	// Queue full check with MaxQueueSize=3.
	fullCfg := cfg
	fullCfg.MaxQueueSize = 3
	_, err := q.AcquireWithQueue(t.Context(), func() QueueConfig { return fullCfg }, func() (*QueuePermit, bool) {
		return q.TryAcquireAccount("official:2", 1), true
	})
	require.ErrorIs(t, err, ErrQueueFull)

	close(releaseFirst)
	wg.Wait()
	assert.Equal(t, []int{1, 2, 3, 4}, order)

	// Hot disable wakes WaitTurn immediately when delay switches to 0/0.
	var delayMin, delayMax atomic.Int64
	delayMin.Store(10)
	delayMax.Store(20)
	dynamicCfg := func() QueueConfig {
		return QueueConfig{
			ConcurrencyPerKey: 1,
			DelayMinSec:       int(delayMin.Load()),
			DelayMaxSec:       int(delayMax.Load()),
		}
	}
	lim := newAccountLimiter(2*time.Second, nil)
	lim.burst = true
	p := lim.tryAcquire(1, nil)
	require.NotNil(t, p)
	start := time.Now()
	go func() {
		time.Sleep(100 * time.Millisecond)
		delayMin.Store(0)
		delayMax.Store(0)
	}()
	assert.True(t, p.WaitTurn(t.Context(), dynamicCfg))
	assert.Less(t, time.Since(start), 1500*time.Millisecond)
	p.Release()

	// Cancelled ctx aborts WaitTurn without proceeding.
	cancelCtx, cancel := context.WithCancel(t.Context())
	lim.burst = true
	p2 := lim.tryAcquire(1, nil)
	require.NotNil(t, p2)
	go func() {
		time.Sleep(60 * time.Millisecond)
		cancel()
	}()
	assert.False(t, p2.WaitTurn(cancelCtx, func() QueueConfig {
		return QueueConfig{ConcurrencyPerKey: 1, DelayMinSec: 5, DelayMaxSec: 10}
	}))
	p2.Release()
}
