package novelaipool

import (
	"context"
	"math"
	"strings"
	"sync"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/relay/helper"
)

const (
	RoutingContributedFirst = "contributed_first"
	RoutingOfficialFirst    = "official_first"
	RoutingContributedOnly  = "contributed_only"
	RoutingDisabled         = "disabled"
)

func init() {
	helper.SetNovelAIPoolBoundsProvider(AllowedPublicPoolBounds)
}

var inFlight sync.Map // map[int]struct{}

// RoutingMode returns the configured shared pool routing mode.
func RoutingMode() string {
	switch strings.ToLower(strings.TrimSpace(common.GetEnvOrDefaultString(EnvRouting, RoutingContributedFirst))) {
	case RoutingOfficialFirst:
		return RoutingOfficialFirst
	case RoutingContributedOnly:
		return RoutingContributedOnly
	case RoutingDisabled:
		return RoutingDisabled
	default:
		return RoutingContributedFirst
	}
}

func IsBusy(id int) bool {
	_, busy := inFlight.Load(id)
	return busy
}

// AllowedPublicPoolBounds returns the union ceiling of currently active
// contributed keys and the official NovelAI pool policy so ingress validation
// admits requests allowed by any active pool source.
func AllowedPublicPoolBounds() helper.NovelAIPoolBounds {
	var bounds helper.NovelAIPoolBounds
	mode := RoutingMode()
	if mode == RoutingDisabled {
		return bounds
	}
	if mode != RoutingContributedOnly {
		if pool, err := model.PickPublicPoolByType(model.PublicPoolTypeNovelAI); err == nil && pool != nil {
			p := model.ParseNovelAIPoolPolicy(pool)
			bounds.Active = true
			if p.MaxPixels > bounds.MaxPixels {
				bounds.MaxPixels = p.MaxPixels
			}
			if p.MaxSteps > bounds.MaxSteps {
				bounds.MaxSteps = p.MaxSteps
			}
			if p.MaxSamples > bounds.MaxSamples {
				bounds.MaxSamples = p.MaxSamples
			}
			if p.AllowUpscale {
				bounds.AllowUpscale = true
			}
			if p.AllowEncodeVibe {
				bounds.AllowEncodeVibe = true
			}
			if p.AllowImg2Img {
				bounds.AllowImg2Img = true
			}
		}
	}
	if !IsMasterKeyConfigured() {
		return bounds
	}
	keys, err := model.ListActiveNovelAIContributedKeys(time.Now().Unix())
	if err != nil || len(keys) == 0 {
		return bounds
	}
	bounds.Active = true
	for i := range keys {
		k := &keys[i]
		if k.MaxPixels > bounds.MaxPixels {
			bounds.MaxPixels = k.MaxPixels
		}
		if k.MaxSteps > bounds.MaxSteps {
			bounds.MaxSteps = k.MaxSteps
		}
		if k.MaxSamples > bounds.MaxSamples {
			bounds.MaxSamples = k.MaxSamples
		}
		if k.AllowUpscale {
			bounds.AllowUpscale = true
		}
		if k.AllowEncodeVibe {
			bounds.AllowEncodeVibe = true
		}
		if k.AllowImg2Img {
			bounds.AllowImg2Img = true
		}
	}
	return bounds
}

// HasEligibleCandidate reports whether at least one active contributed key may
// accept req (ignoring transient in-flight busy state so admission stays fair).
func HasEligibleCandidate(req RequestClass) bool {
	if RoutingMode() == RoutingDisabled || !IsMasterKeyConfigured() {
		return false
	}
	now := time.Now()
	keys, err := model.ListActiveNovelAIContributedKeys(now.Unix())
	if err != nil {
		return false
	}
	for i := range keys {
		if ok, _ := MatchesPolicy(&keys[i], req, now); ok {
			return true
		}
		// Keys awaiting post-request reconciliation can settle on lease acquire.
		if keys[i].PendingReconcile {
			return true
		}
	}
	return false
}

// ReleaseOutcome describes the completed upstream attempt for accounting.
type ReleaseOutcome struct {
	StatusCode   int
	Completed    bool
	ImagesServed int
	TimedOut     bool
	NetworkError bool
}

// Lease represents exclusive single-key ownership for one request attempt.
type Lease struct {
	ID             int
	APIKey         string
	BeforeSnapshot *model.NovelAIContributionSnapshot
	EstimatedAnlas int
	releasedOnce   sync.Once
}

func (l *Lease) Release(outcome ReleaseOutcome) {
	if l == nil {
		return
	}
	l.releasedOnce.Do(func() {
		// Always perform snapshot fetch and DB writes before releasing inFlight.
		defer inFlight.Delete(l.ID)
		now := time.Now()
		nowSec := now.Unix()

		if outcome.Completed && outcome.StatusCode >= 200 && outcome.StatusCode < 300 {
			after, errCode := FetchSubscription(context.Background(), l.APIKey, 8*time.Second)
			if errCode != "" || after == nil {
				beforeAnlas := totalAnlasFromSnapshot(l.BeforeSnapshot)
				var beforePct *float64
				if l.BeforeSnapshot != nil {
					beforePct = l.BeforeSnapshot.UsagePercent
				}
				if err := model.RecordNovelAIContributionPending(l.ID, beforeAnlas, beforePct, l.EstimatedAnlas, outcome.ImagesServed, now); err != nil {
					common.SysError(common.LogText("novelai pool: failed to mark pending reconcile for key %d: %v", l.ID, err))
				}
				return
			}
			anlasDelta, pctDelta := computeConsumptionDelta(l.BeforeSnapshot, after)
			if err := model.RecordNovelAIContributionUsage(l.ID, model.NovelAIContributionUsageDelta{
				AnlasDelta:    anlasDelta,
				UsagePctDelta: pctDelta,
				ImagesServed:  outcome.ImagesServed,
				Snapshot:      after,
				SyncedAt:      nowSec,
			}, now); err != nil {
				common.SysError(common.LogText("novelai pool: failed to record usage for key %d: %v", l.ID, err))
			}
			return
		}

		switch {
		case outcome.StatusCode == 401:
			// Confirm 401 against /user/subscription before permanently invalidating.
			_, probeErr := FetchSubscription(context.Background(), l.APIKey, 6*time.Second)
			markInvalid := probeErr == "upstream_auth_failed"
			cooldown := int64(60)
			if markInvalid {
				cooldown = 0
			}
			_ = model.MarkNovelAIContributionFailure(l.ID, "upstream_auth_failed", cooldown, markInvalid, false, nowSec)
		case outcome.StatusCode == 403:
			// Avoid killing healthy keys on transient WAF/Cloudflare 403s.
			_ = model.MarkNovelAIContributionFailure(l.ID, "upstream_forbidden", 300, false, true, nowSec)
		case outcome.StatusCode == 429:
			_ = model.MarkNovelAIContributionFailure(l.ID, "upstream_rate_limited", 60, false, false, nowSec)
		case outcome.StatusCode >= 500 || outcome.TimedOut || outcome.NetworkError:
			code := "upstream_server_error"
			if outcome.TimedOut {
				code = "upstream_timeout"
			} else if outcome.NetworkError {
				code = "upstream_unreachable"
			}
			_ = model.MarkNovelAIContributionFailure(l.ID, code, 15, false, false, nowSec)
		}
	})
}

// AcquireLease picks an idle eligible key, reconciles any pending snapshot,
// refreshes stale/sensitive snapshots, re-verifies DB policy before forwarding,
// and holds the in-flight lock until Release is called.
func AcquireLease(ctx context.Context, req RequestClass, excludeIDs map[int]struct{}) *Lease {
	if RoutingMode() == RoutingDisabled || !IsMasterKeyConfigured() {
		return nil
	}
	now := time.Now()
	keys, err := model.ListActiveNovelAIContributedKeys(now.Unix())
	if err != nil {
		return nil
	}
	syncTTL := int64(SyncTTL().Seconds())

	for i := range keys {
		k := keys[i]
		if _, excluded := excludeIDs[k.Id]; excluded {
			continue
		}
		if _, loaded := inFlight.LoadOrStore(k.Id, struct{}{}); loaded {
			continue
		}

		apiKey, decErr := DecryptAPIKey(k.KeyCiphertext, k.DiscordId, k.KeyVersion)
		if decErr != nil {
			common.SysLog(common.LogText("novelai pool: decrypt skipped for contribution %d", k.Id))
			inFlight.Delete(k.Id)
			continue
		}

		if k.PendingReconcile {
			reconciledSnap, recErr := FetchSubscription(ctx, apiKey, 8*time.Second)
			if recErr != "" || reconciledSnap == nil {
				_ = model.MarkNovelAIContributionFailure(k.Id, recErr, 30, recErr == "upstream_auth_failed", recErr == "upstream_forbidden", now.Unix())
				inFlight.Delete(k.Id)
				continue
			}
			beforeSnap := &model.NovelAIContributionSnapshot{
				FixedAnlas:   k.LastBeforeAnlas,
				UsagePercent: k.LastBeforeUsagePercent,
			}
			anlasDelta, pctDelta := computeConsumptionDelta(beforeSnap, reconciledSnap)
			if err := model.RecordNovelAIContributionReconcile(k.Id, anlasDelta, pctDelta, reconciledSnap, now); err != nil {
				inFlight.Delete(k.Id)
				continue
			}
			refreshed, getErr := model.GetNovelAIContributedKeyByID(k.Id)
			if getErr != nil {
				inFlight.Delete(k.Id)
				continue
			}
			k = *refreshed
		}

		if ok, _ := MatchesPolicy(&k, req, now); !ok {
			inFlight.Delete(k.Id)
			continue
		}

		before := snapshotFromModel(&k)
		needsProbe := k.LastSyncedAt <= 0 ||
			now.Unix()-k.LastSyncedAt >= syncTTL ||
			req.IsV5 ||
			EffectiveRequiresAnlas(&k, req)

		if needsProbe {
			snap, probeErr := FetchSubscription(ctx, apiKey, 8*time.Second)
			if probeErr != "" || snap == nil {
				markInvalid := probeErr == "upstream_auth_failed"
				inc403 := probeErr == "upstream_forbidden"
				cooldown := int64(30)
				if inc403 {
					cooldown = 300
				} else if markInvalid {
					cooldown = 0
				}
				_ = model.MarkNovelAIContributionFailure(k.Id, probeErr, cooldown, markInvalid, inc403, now.Unix())
				inFlight.Delete(k.Id)
				continue
			}
			_ = model.UpdateNovelAIContributionSnapshot(k.Id, snap, now.Unix(), false)
			before = snap
		}

		// Re-read DB right before returning lease so a concurrent pause/revoke
		// or policy tightening during the HTTP probe aborts safely.
		latest, getErr := model.GetNovelAIContributedKeyByID(k.Id)
		if getErr != nil || latest.Status != model.NovelAIContributionStatusActive {
			inFlight.Delete(k.Id)
			continue
		}
		if before != nil {
			latest.UpstreamTier = before.Tier
			latest.UpstreamActive = before.Active
			latest.UpstreamFixedAnlas = before.FixedAnlas
			latest.UpstreamPurchasedAnlas = before.PurchasedAnlas
			latest.UpstreamUsagePercent = before.UsagePercent
			latest.UpstreamPurchasedPercent = before.PurchasedPercent
			latest.UpstreamIsNegative = before.IsNegative
		}
		if ok, _ := MatchesPolicy(latest, req, time.Now()); !ok {
			inFlight.Delete(k.Id)
			continue
		}

		_ = model.TouchNovelAIContributionAttempt(k.Id, time.Now().Unix())
		return &Lease{
			ID:             k.Id,
			APIKey:         apiKey,
			BeforeSnapshot: before,
			EstimatedAnlas: req.EstimatedMaxAnlas,
		}
	}
	return nil
}

// DisplayStatus computes the derived live UI state without overwriting status='active'.
func DisplayStatus(k *model.NovelAIContributedKey, now time.Time) string {
	if k == nil {
		return "invalid"
	}
	switch k.Status {
	case model.NovelAIContributionStatusPaused:
		return "paused"
	case model.NovelAIContributionStatusExhausted:
		return "exhausted"
	case model.NovelAIContributionStatusInvalid:
		return "invalid"
	case model.NovelAIContributionStatusRevoked:
		return "revoked"
	}
	if IsBusy(k.Id) {
		return "busy"
	}
	if k.PendingReconcile {
		return "pending_reconcile"
	}
	if k.CooldownUntil > now.Unix() {
		return "cooldown"
	}
	dailyPctUsed, dailyAnlasUsed, dailyImgUsed, dailyReqUsed := effectiveDailyCounters(k, now)
	if (k.DailyRequestCap > 0 && dailyReqUsed >= k.DailyRequestCap) ||
		(k.DailyImageCap > 0 && dailyImgUsed >= k.DailyImageCap) ||
		(k.DailyAnlasCap > 0 && dailyAnlasUsed >= k.DailyAnlasCap) ||
		(k.DailyUsagePercentCap > 0 && dailyPctUsed >= k.DailyUsagePercentCap) {
		return "daily_capped"
	}
	if k.AllowUsageQuota && k.UpstreamUsagePercent != nil && *k.UpstreamUsagePercent <= k.ReserveUsagePercent {
		if !k.AllowAnlas {
			return "reserve_reached"
		}
	}
	return "idle"
}

func availableUsagePercentForSummary(k *model.NovelAIContributedKey) float64 {
	if k.Status != model.NovelAIContributionStatusActive || !k.AllowUsageQuota {
		return 0
	}
	if k.UpstreamIsNegative != nil && *k.UpstreamIsNegative {
		return 0
	}
	if k.UpstreamUsagePercent == nil {
		return 0
	}
	live := max(*k.UpstreamUsagePercent-k.ReserveUsagePercent, 0)
	if k.ShareAllUsage {
		return live
	}
	allocatedLeft := max(k.AllocatedUsagePercent-k.UsedUsagePercent, 0)
	return min(live, allocatedLeft)
}

func availableAnlasForSummary(k *model.NovelAIContributedKey) int {
	if k.Status != model.NovelAIContributionStatusActive || !k.AllowAnlas || k.UpstreamFixedAnlas == nil {
		return 0
	}
	live := max(*k.UpstreamFixedAnlas, 0)
	if k.AllowPurchasedAnlas && k.UpstreamPurchasedAnlas != nil {
		live += max(*k.UpstreamPurchasedAnlas, 0)
	}
	aboveReserve := max(live-k.ReserveAnlas, 0)
	if k.AllocatedAnlas == 0 {
		return aboveReserve
	}
	allocatedLeft := max(k.AllocatedAnlas-k.UsedAnlas, 0)
	return min(aboveReserve, allocatedLeft)
}

type PublicContributorItem struct {
	ID                    int      `json:"id"`
	DisplayName           string   `json:"display_name"`
	AvatarURL             string   `json:"avatar_url"`
	DisplayStatus         string   `json:"display_status"`
	Note                  string   `json:"note"`
	AllowUsageQuota       bool     `json:"allow_usage_quota"`
	ShareAllUsage         bool     `json:"share_all_usage"`
	AllocatedUsagePercent float64  `json:"allocated_usage_percent"`
	UsedUsagePercent      float64  `json:"used_usage_percent"`
	AvailableUsagePercent float64  `json:"available_usage_percent"`
	AllowAnlas            bool     `json:"allow_anlas"`
	AllocatedAnlas        int      `json:"allocated_anlas"`
	UsedAnlas             int      `json:"used_anlas"`
	AvailableAnlas        int      `json:"available_anlas"`
	AllowV5               bool     `json:"allow_v5"`
	AllowImg2Img          bool     `json:"allow_img2img"`
	AllowReferences       bool     `json:"allow_references"`
	AllowUpscale          bool     `json:"allow_upscale"`
	AllowEncodeVibe       bool     `json:"allow_encode_vibe"`
	MaxPixels             int      `json:"max_pixels"`
	MaxSteps              int      `json:"max_steps"`
	MaxSamples            int      `json:"max_samples"`
	ServedRequests        int64    `json:"served_requests"`
	ServedImages          int64    `json:"served_images"`
	IsOwner               bool     `json:"is_owner"`
	Capabilities          []string `json:"capabilities"`
}

type AnonymousBucketSummary struct {
	KeyCount              int     `json:"key_count"`
	AvailableUsagePercent float64 `json:"available_usage_percent"`
	AvailableAnlas        int     `json:"available_anlas"`
	ServedRequests        int64   `json:"served_requests"`
	ServedImages          int64   `json:"served_images"`
}

type OfficialPoolSummary struct {
	OnlineKeys            int      `json:"online_keys"`
	Note                  string   `json:"note"`
	AllowUsageQuota       bool     `json:"allow_usage_quota"`
	AllowAnlas            bool     `json:"allow_anlas"`
	AvailableUsagePercent float64  `json:"available_usage_percent"`
	AvailableAnlas        int      `json:"available_anlas"`
	MaxPixels             int      `json:"max_pixels"`
	MaxSteps              int      `json:"max_steps"`
	MaxSamples            int      `json:"max_samples"`
	HasOpus               bool     `json:"has_opus"`
	Capabilities          []string `json:"capabilities"`
	UpdatedAt             int64    `json:"updated_at"`
}

type PoolSummary struct {
	MasterKeyConfigured  bool                    `json:"master_key_configured"`
	RoutingMode          string                  `json:"routing_mode"`
	TurnstileEnabled     bool                    `json:"turnstile_enabled"`
	TurnstileSiteKey     string                  `json:"turnstile_site_key"`
	MaxPerUser           int                     `json:"max_per_user"`
	OnlineKeys           int                     `json:"online_keys"`
	IdleKeys             int                     `json:"idle_keys"`
	BusyKeys             int                     `json:"busy_keys"`
	DailyCappedKeys      int                     `json:"daily_capped_keys"`
	PendingReconcileKeys int                     `json:"pending_reconcile_keys"`
	ExhaustedKeys        int                     `json:"exhausted_keys"`
	InvalidKeys          int                     `json:"invalid_keys"`
	PausedKeys           int                     `json:"paused_keys"`
	TotalAvailableUsage  float64                 `json:"total_available_usage_percent"`
	TotalAvailableAnlas  int                     `json:"total_available_anlas"`
	TotalServedRequests  int64                   `json:"total_served_requests"`
	TotalServedImages    int64                   `json:"total_served_images"`
	QueuedCount          int                     `json:"queued_count"`
	ActiveSlots          int                     `json:"active_slots"`
	OfficialPool         *OfficialPoolSummary    `json:"official_pool,omitempty"`
	Contributors         []PublicContributorItem `json:"contributors"`
	AnonymousBucket      *AnonymousBucketSummary `json:"anonymous_bucket,omitempty"`
}

func discordAvatarURL(discordID, hash string) string {
	if discordID == "" || hash == "" {
		return ""
	}
	ext := "png"
	if strings.HasPrefix(hash, "a_") {
		ext = "gif"
	}
	return "https://cdn.discordapp.com/avatars/" + discordID + "/" + hash + "." + ext + "?size=64"
}

func capabilitiesOf(k *model.NovelAIContributedKey) []string {
	caps := make([]string, 0, 6)
	if k.AllowUsageQuota {
		caps = append(caps, "Opus")
	}
	if k.AllowV5 {
		caps = append(caps, "V5")
	}
	if k.AllowAnlas {
		caps = append(caps, "Anlas")
	}
	if k.AllowImg2Img {
		caps = append(caps, "img2img")
	}
	if k.AllowReferences {
		caps = append(caps, "Refs")
	}
	if k.AllowUpscale {
		caps = append(caps, "Upscale")
	}
	if k.AllowEncodeVibe {
		caps = append(caps, "Encode Vibe")
	}
	return caps
}

func BuildSummary(viewerDiscordID string) (PoolSummary, error) {
	now := time.Now()
	qSnap := QueueSnapshot()
	summary := PoolSummary{
		MasterKeyConfigured: IsMasterKeyConfigured(),
		RoutingMode:         RoutingMode(),
		TurnstileEnabled:    common.TurnstileCheckEnabled,
		TurnstileSiteKey:    common.TurnstileSiteKey,
		MaxPerUser:          MaxPerUser(),
		QueuedCount:         qSnap.QueuedCount,
		ActiveSlots:         qSnap.ActiveSlots,
		Contributors:        make([]PublicContributorItem, 0),
	}
	rows, err := model.ListNovelAIContributedKeysForRoster()
	if err != nil {
		return summary, err
	}
	var anon *AnonymousBucketSummary
	for i := range rows {
		k := &rows[i].Key
		state := DisplayStatus(k, now)
		summary.TotalServedRequests += k.ServedRequests
		summary.TotalServedImages += k.ServedImages

		switch state {
		case "idle":
			summary.OnlineKeys++
			summary.IdleKeys++
		case "busy":
			summary.OnlineKeys++
			summary.BusyKeys++
		case "daily_capped":
			summary.DailyCappedKeys++
		case "pending_reconcile":
			summary.PendingReconcileKeys++
		case "exhausted":
			summary.ExhaustedKeys++
		case "invalid":
			summary.InvalidKeys++
		case "paused":
			summary.PausedKeys++
		case "cooldown", "reserve_reached":
			summary.OnlineKeys++
		}

		availUsage := availableUsagePercentForSummary(k)
		availAnlas := availableAnlasForSummary(k)
		summary.TotalAvailableUsage += availUsage
		summary.TotalAvailableAnlas += availAnlas

		if !k.ShowInList {
			if anon == nil {
				anon = &AnonymousBucketSummary{}
			}
			anon.KeyCount++
			anon.AvailableUsagePercent += availUsage
			anon.AvailableAnlas += availAnlas
			anon.ServedRequests += k.ServedRequests
			anon.ServedImages += k.ServedImages
			continue
		}

		summary.Contributors = append(summary.Contributors, PublicContributorItem{
			ID:                    k.Id,
			DisplayName:           rows[i].DisplayName,
			AvatarURL:             discordAvatarURL(k.DiscordId, rows[i].AvatarHash),
			DisplayStatus:         state,
			Note:                  k.Note,
			AllowUsageQuota:       k.AllowUsageQuota,
			ShareAllUsage:         k.ShareAllUsage,
			AllocatedUsagePercent: k.AllocatedUsagePercent,
			UsedUsagePercent:      k.UsedUsagePercent,
			AvailableUsagePercent: availUsage,
			AllowAnlas:            k.AllowAnlas,
			AllocatedAnlas:        k.AllocatedAnlas,
			UsedAnlas:             k.UsedAnlas,
			AvailableAnlas:        availAnlas,
			AllowV5:               k.AllowV5,
			AllowImg2Img:          k.AllowImg2Img,
			AllowReferences:       k.AllowReferences,
			AllowUpscale:          k.AllowUpscale,
			AllowEncodeVibe:       k.AllowEncodeVibe,
			MaxPixels:             k.MaxPixels,
			MaxSteps:              k.MaxSteps,
			MaxSamples:            k.MaxSamples,
			ServedRequests:        k.ServedRequests,
			ServedImages:          k.ServedImages,
			IsOwner:               viewerDiscordID != "" && k.DiscordId == viewerDiscordID,
			Capabilities:          capabilitiesOf(k),
		})
	}
	summary.AnonymousBucket = anon
	summary.TotalAvailableUsage = math.Round(summary.TotalAvailableUsage*100) / 100
	if summary.AnonymousBucket != nil {
		summary.AnonymousBucket.AvailableUsagePercent = math.Round(summary.AnonymousBucket.AvailableUsagePercent*100) / 100
	}
	return summary, nil
}

// BuildSubscriptionAggregate returns a sanitized NovelAI-compatible subscription
// payload so standard clients (e.g. SillyTavern) can inspect pool availability
// without leaking any contributor's account details.
func BuildSubscriptionAggregate() (map[string]any, error) {
	summary, err := BuildSummary("")
	if err != nil {
		return nil, err
	}
	tier := 0
	active := summary.OnlineKeys > 0
	if active {
		tier = 3
	}
	usagePct := min(max(summary.TotalAvailableUsage, 0), 100)
	isNeg := usagePct <= 0
	return map[string]any{
		"tier":   tier,
		"active": active,
		"trainingStepsLeft": map[string]any{
			"fixedTrainingStepsLeft": summary.TotalAvailableAnlas,
			"purchasedTrainingSteps": 0,
		},
		"usage": map[string]any{
			"percent":          usagePct,
			"purchasedPercent": 0,
			"isNegative":       isNeg,
		},
		"shared_pool":  true,
		"online_keys":  summary.OnlineKeys,
		"idle_keys":    summary.IdleKeys,
		"routing_mode": summary.RoutingMode,
	}, nil
}
