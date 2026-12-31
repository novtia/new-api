package controller

import (
	"context"
	"errors"
	"math"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/model"
	novelaipool "github.com/QuantumNous/new-api/service/novelai_pool"
	"github.com/gin-gonic/gin"
)

var novelAIPoolUserLimiter common.InMemoryRateLimiter

func init() {
	novelAIPoolUserLimiter.Init(10 * time.Minute)
}

type novelAICreateContributionRequest struct {
	APIKey string `json:"api_key"`
	novelaipool.PolicyInput
}

type myNovelAIContributionDTO struct {
	model.NovelAIContributedKey
	DisplayStatus string `json:"display_status"`
}

func toMyContributionDTO(k *model.NovelAIContributedKey, now time.Time) myNovelAIContributionDTO {
	return myNovelAIContributionDTO{
		NovelAIContributedKey: *k,
		DisplayStatus:         novelaipool.DisplayStatus(k, now),
	}
}

func recordNovelAIPoolAudit(c *gin.Context, action string, params map[string]any, success bool, markAdminLogged bool) {
	if markAdminLogged {
		common.SetContextKey(c, constant.ContextKeyAuditLogged, true)
	}
	model.RecordAuditLog(c, model.AuditLog{
		UserId:     c.GetInt("id"),
		Username:   c.GetString("username"),
		ActorRole:  c.GetInt("role"),
		Category:   model.AuditCategoryOperation,
		Action:     action,
		AuthMethod: "gallery_cookie",
		Success:    success,
		Other: model.AuditOther{
			Op: &model.AuditOperation{
				Action: action,
				Params: params,
			},
		},
	})
}

const (
	novelAIOfficialPoolCacheTTL = 60 * time.Second
	novelAIOfficialPoolTimeout  = 8 * time.Second
)

type officialNovelAIPoolRaw struct {
	onlineKeys     int
	usagePercent   float64
	fixedAnlas     int
	purchasedAnlas int
	hasOpus        bool
	hasV5          bool
	isNegative     bool
	updatedAt      int64
}

var officialNovelAIPoolCache struct {
	mu        sync.Mutex
	expiresAt time.Time
	raw       *officialNovelAIPoolRaw
}

func getOfficialNovelAIPoolRaw(parentCtx context.Context) *officialNovelAIPoolRaw {
	now := time.Now()
	officialNovelAIPoolCache.mu.Lock()
	if now.Before(officialNovelAIPoolCache.expiresAt) {
		cached := officialNovelAIPoolCache.raw
		officialNovelAIPoolCache.mu.Unlock()
		return cached
	}
	officialNovelAIPoolCache.mu.Unlock()

	channels, err := model.GetEnabledChannelsByType(constant.ChannelTypeNovelAI)
	if err != nil {
		return nil
	}

	var targets []novelAIProbeTarget
	hasV5 := false
	for _, ch := range channels {
		inNovelAIGroup := false
		for part := range strings.SplitSeq(ch.Group, ",") {
			if strings.EqualFold(strings.TrimSpace(part), "novelai") {
				inNovelAIGroup = true
				break
			}
		}
		if !inNovelAIGroup {
			continue
		}
		if strings.Contains(strings.ToLower(ch.Models), "nai-diffusion-5") {
			hasV5 = true
		}
		enabledKeys := enabledNovelAIChannelKeys(ch)
		limit := min(len(enabledKeys), novelAIAdminMaxKeysPerChannel)
		for i := range limit {
			targets = append(targets, novelAIProbeTarget{
				channel:         ch,
				keyIndex:        enabledKeys[i].index,
				enabledKeyCount: len(enabledKeys),
				apiKey:          enabledKeys[i].key,
			})
		}
	}

	if len(targets) == 0 {
		officialNovelAIPoolCache.mu.Lock()
		officialNovelAIPoolCache.raw = nil
		officialNovelAIPoolCache.expiresAt = time.Now().Add(novelAIOfficialPoolCacheTTL)
		officialNovelAIPoolCache.mu.Unlock()
		return nil
	}

	ctx, cancel := context.WithTimeout(parentCtx, novelAIOfficialPoolTimeout)
	defer cancel()
	results := make([]NovelAIUpstreamSubscriptionItem, len(targets))
	sem := make(chan struct{}, min(len(targets), novelAIAdminMaxConcurrentProbes))
	var wg sync.WaitGroup
	for i, target := range targets {
		wg.Go(func() {
			select {
			case sem <- struct{}{}:
				defer func() { <-sem }()
			case <-ctx.Done():
				results[i].Error = "upstream_timeout"
				return
			}
			attempt := fetchNovelAISubscriptionWithKey(ctx, target.channel, target.apiKey, nil)
			applyNovelAISubscriptionAttempt(&results[i], attempt)
		})
	}
	wg.Wait()

	var raw officialNovelAIPoolRaw
	raw.hasV5 = hasV5
	allNegative := true
	for i := range results {
		item := &results[i]
		if item.Error != "" {
			continue
		}
		raw.onlineKeys++
		if item.Tier != nil && *item.Tier >= 3 && item.Active != nil && *item.Active {
			raw.hasOpus = true
		}
		isNeg := item.IsNegative != nil && *item.IsNegative
		if !isNeg {
			allNegative = false
			if item.UsagePercent != nil {
				raw.usagePercent += max(*item.UsagePercent, 0)
			} else if item.OpusPercent != nil {
				raw.usagePercent += float64(max(*item.OpusPercent, 0))
			}
			if item.PurchasedUsagePercent != nil {
				raw.usagePercent += max(*item.PurchasedUsagePercent, 0)
			}
		}
		if item.FixedTrainingStepsLeft != nil {
			raw.fixedAnlas += max(*item.FixedTrainingStepsLeft, 0)
		}
		if item.PurchasedTrainingSteps != nil {
			raw.purchasedAnlas += max(*item.PurchasedTrainingSteps, 0)
		}
	}
	raw.isNegative = allNegative
	if raw.onlineKeys == 0 {
		officialNovelAIPoolCache.mu.Lock()
		officialNovelAIPoolCache.raw = nil
		officialNovelAIPoolCache.expiresAt = time.Now().Add(15 * time.Second)
		officialNovelAIPoolCache.mu.Unlock()
		return nil
	}
	raw.updatedAt = time.Now().Unix()

	cached := raw
	officialNovelAIPoolCache.mu.Lock()
	officialNovelAIPoolCache.raw = &cached
	officialNovelAIPoolCache.expiresAt = time.Now().Add(novelAIOfficialPoolCacheTTL)
	officialNovelAIPoolCache.mu.Unlock()
	return &cached
}

func buildOfficialPoolSummary(raw *officialNovelAIPoolRaw, p model.NovelAIPoolPolicy) novelaipool.OfficialPoolSummary {
	summary := novelaipool.OfficialPoolSummary{
		OnlineKeys:      raw.onlineKeys,
		Note:            p.Note,
		AllowUsageQuota: p.AllowUsageQuota,
		AllowAnlas:      p.AllowAnlas,
		MaxPixels:       p.MaxPixels,
		MaxSteps:        p.MaxSteps,
		MaxSamples:      p.MaxSamples,
		HasOpus:         raw.hasOpus,
		UpdatedAt:       raw.updatedAt,
	}
	if p.AllowUsageQuota && !raw.isNegative {
		aboveReserve := max(raw.usagePercent-p.ReserveUsagePercent, 0)
		if p.ShareAllUsage {
			summary.AvailableUsagePercent = math.Round(aboveReserve*100) / 100
		} else {
			summary.AvailableUsagePercent = math.Round(aboveReserve*p.AllocatedUsagePercent) / 100
		}
	}
	if p.AllowAnlas {
		totalAnlas := max(raw.fixedAnlas, 0)
		if p.AllowPurchasedAnlas {
			totalAnlas += max(raw.purchasedAnlas, 0)
		}
		aboveReserve := max(totalAnlas-p.ReserveAnlas, 0)
		switch {
		case p.AllocatedAnlas > 0:
			summary.AvailableAnlas = min(aboveReserve, p.AllocatedAnlas)
		case !p.ShareAllUsage:
			summary.AvailableAnlas = int(math.Floor(float64(aboveReserve) * p.AllocatedUsagePercent / 100))
		default:
			summary.AvailableAnlas = aboveReserve
		}
	}
	caps := make([]string, 0, 7)
	if raw.hasOpus && p.AllowUsageQuota {
		caps = append(caps, "Opus")
	}
	if raw.hasV5 && p.AllowUsageQuota && p.AllowV5 {
		caps = append(caps, "V5")
	}
	if p.AllowAnlas && summary.AvailableAnlas > 0 {
		caps = append(caps, "Anlas")
	}
	if p.AllowAnlas && p.AllowImg2Img {
		caps = append(caps, "img2img")
	}
	if p.AllowAnlas && p.AllowReferences {
		caps = append(caps, "Refs")
	}
	if p.AllowAnlas && p.AllowUpscale {
		caps = append(caps, "Upscale")
	}
	if p.AllowAnlas && p.AllowEncodeVibe {
		caps = append(caps, "Encode Vibe")
	}
	summary.Capabilities = caps
	return summary
}

func checkOfficialNovelAIPoolPolicy(ctx context.Context, reqClass novelaipool.RequestClass) (bool, string) {
	pool, err := model.PickPublicPoolByType(model.PublicPoolTypeNovelAI)
	if err != nil || pool == nil {
		return true, ""
	}
	policy := model.ParseNovelAIPoolPolicy(pool)
	view := policy.ToContributedView()
	// Official pool daily caps are enforced per-visitor on child tokens; pool-level
	// snapshot counters are not tracked on multi-key official channels.
	view.DailyUsagePercentCap = 0
	view.DailyAnlasCap = 0
	view.DailyImageCap = 0
	view.DailyRequestCap = 0
	if raw := getOfficialNovelAIPoolRaw(ctx); raw != nil {
		tier := 0
		if raw.hasOpus {
			tier = 3
		}
		active := raw.onlineKeys > 0
		usagePct := raw.usagePercent
		isNeg := raw.isNegative
		fixed := raw.fixedAnlas
		purchased := raw.purchasedAnlas
		view.UpstreamTier = &tier
		view.UpstreamActive = &active
		view.UpstreamUsagePercent = &usagePct
		view.UpstreamIsNegative = &isNeg
		view.UpstreamFixedAnlas = &fixed
		view.UpstreamPurchasedAnlas = &purchased
		return novelaipool.MatchesPolicy(&view, reqClass, time.Now())
	}
	// If upstream snapshot is temporarily unavailable, still enforce static capability/parameter bounds.
	switch reqClass.Endpoint {
	case "upscale":
		if !policy.AllowUpscale || !policy.AllowAnlas {
			return false, "upscale_disabled"
		}
	case "encode-vibe":
		if !policy.AllowEncodeVibe || !policy.AllowAnlas {
			return false, "encode_vibe_disabled"
		}
	default:
		if policy.MaxPixels > 0 && reqClass.Pixels > int64(policy.MaxPixels) {
			return false, "max_pixels"
		}
		if policy.MaxSteps > 0 && reqClass.Steps > policy.MaxSteps {
			return false, "max_steps"
		}
		if policy.MaxSamples > 0 && reqClass.Samples > policy.MaxSamples {
			return false, "max_samples"
		}
	}
	if reqClass.IsV5 && (!policy.AllowUsageQuota || !policy.AllowV5) {
		return false, "v5_disabled"
	}
	if reqClass.HasImg2Img && (!policy.AllowAnlas || !policy.AllowImg2Img) {
		return false, "img2img_disabled"
	}
	if reqClass.HasReferences && (!policy.AllowAnlas || !policy.AllowReferences) {
		return false, "references_disabled"
	}
	if reqClass.RequiresAnlas && !policy.AllowAnlas {
		return false, "anlas_disabled"
	}
	return true, ""
}

func GetNovelAIPoolSummary(c *gin.Context) {
	discordID := c.GetString(galleryDiscordIDContextKey)
	summary, err := novelaipool.BuildSummary(discordID)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to load shared pool summary."))
		return
	}
	if summary.RoutingMode != novelaipool.RoutingContributedOnly {
		if rawOfficial := getOfficialNovelAIPoolRaw(c.Request.Context()); rawOfficial != nil {
			pool, _ := model.PickPublicPoolByType(model.PublicPoolTypeNovelAI)
			policy := model.ParseNovelAIPoolPolicy(pool)
			official := buildOfficialPoolSummary(rawOfficial, policy)
			summary.OnlineKeys += official.OnlineKeys
			summary.IdleKeys += official.OnlineKeys
			summary.TotalAvailableUsage = math.Round((summary.TotalAvailableUsage+official.AvailableUsagePercent)*100) / 100
			summary.TotalAvailableAnlas += official.AvailableAnlas
			if policy.ShowInList {
				summary.OfficialPool = &official
			}
		}
	}
	common.ApiSuccess(c, summary)
}

func ListMyNovelAIContributions(c *gin.Context) {
	discordID := c.GetString(galleryDiscordIDContextKey)
	items, err := model.ListNovelAIContributedKeysByDiscordID(discordID)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to load your contributions."))
		return
	}
	now := time.Now()
	out := make([]myNovelAIContributionDTO, 0, len(items))
	for i := range items {
		out = append(out, toMyContributionDTO(&items[i], now))
	}
	common.ApiSuccess(c, gin.H{"items": out})
}

func CreateNovelAIContribution(c *gin.Context) {
	if !novelaipool.IsMasterKeyConfigured() {
		common.ApiErrorStatus(c, http.StatusServiceUnavailable, common.NewMessage("pool_master_key_missing"))
		return
	}
	discordID := c.GetString(galleryDiscordIDContextKey)
	galleryUserID := c.GetInt(galleryUserIDContextKey)
	if !novelAIPoolUserLimiter.Request("create:"+discordID, 10, 600) {
		common.ApiErrorStatus(c, http.StatusTooManyRequests, common.NewMessage("Too many requests. Please try again later."))
		return
	}

	var req novelAICreateContributionRequest
	if err := common.DecodeJson(c.Request.Body, &req); err != nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid request payload."))
		return
	}
	apiKey, err := novelaipool.ValidateNovelAIKeyFormat(req.APIKey)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Please enter a valid NovelAI Persistent API Token starting with pst-."))
		return
	}

	count, err := model.CountNonRevokedNovelAIContributionsByDiscordID(discordID)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to check existing contributions."))
		return
	}
	if int(count) >= novelaipool.MaxPerUser() {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Maximum contributed keys reached for your account."))
		return
	}

	entry := novelaipool.DefaultNovelAIContributedPolicy()
	if err := novelaipool.ApplyPolicyInput(&entry, req.PolicyInput); err != nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage(err.Error()))
		return
	}
	entry.Status = model.NovelAIContributionStatusActive

	fingerprint, err := novelaipool.ComputeKeyFingerprint(apiKey)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusServiceUnavailable, common.NewMessage("pool_master_key_missing"))
		return
	}

	snap, probeErr := novelaipool.FetchSubscription(c.Request.Context(), apiKey, 10*time.Second)
	if probeErr != "" || snap == nil {
		recordNovelAIPoolAudit(c, "novelai_pool.create", map[string]any{
			"discord_id": discordID,
			"error_code": probeErr,
		}, false, false)
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Unable to verify this NovelAI token upstream."))
		return
	}

	ciphertext, version, err := novelaipool.EncryptAPIKey(apiKey, discordID)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusServiceUnavailable, common.NewMessage("pool_master_key_missing"))
		return
	}

	now := common.GetTimestamp()
	entry.GalleryUserId = galleryUserID
	entry.DiscordId = discordID
	entry.ActiveFingerprint = fingerprint
	entry.KeyHint = novelaipool.MaskNovelAIKeyHint(apiKey)
	entry.KeyCiphertext = ciphertext
	entry.KeyVersion = version
	entry.UpstreamTier = snap.Tier
	entry.UpstreamActive = snap.Active
	entry.UpstreamFixedAnlas = snap.FixedAnlas
	entry.UpstreamPurchasedAnlas = snap.PurchasedAnlas
	entry.UpstreamUsagePercent = snap.UsagePercent
	entry.UpstreamPurchasedPercent = snap.PurchasedPercent
	entry.UpstreamIsNegative = snap.IsNegative
	entry.LastSyncedAt = now
	entry.LastManualRefreshAt = now
	entry.CreatedAt = now
	entry.UpdatedAt = now

	if err := model.CreateNovelAIContributedKey(&entry); err != nil {
		if errors.Is(err, model.ErrNovelAIContributionConflict) {
			// Neutral error message avoids leaking whether another user owns this key.
			common.ApiErrorStatus(c, http.StatusConflict, common.NewMessage("This key cannot be registered at this time."))
			return
		}
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to save contribution."))
		return
	}

	recordNovelAIPoolAudit(c, "novelai_pool.create", map[string]any{
		"contribution_id": entry.Id,
		"discord_id":      discordID,
		"allow_anlas":     entry.AllowAnlas,
		"allow_v5":        entry.AllowV5,
	}, true, false)
	common.ApiSuccess(c, toMyContributionDTO(&entry, time.Unix(now, 0)))
}

func UpdateNovelAIContribution(c *gin.Context) {
	id, err := strconv.Atoi(c.Param("id"))
	if err != nil || id <= 0 {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid contribution ID."))
		return
	}
	discordID := c.GetString(galleryDiscordIDContextKey)
	var input novelaipool.PolicyInput
	if err := common.DecodeJson(c.Request.Body, &input); err != nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid request payload."))
		return
	}
	updated, err := model.ApplyNovelAIContributionPolicyUpdate(id, discordID, func(k *model.NovelAIContributedKey) error {
		return novelaipool.ApplyPolicyInput(k, input)
	})
	if err != nil {
		if errors.Is(err, model.ErrNovelAIContributionNotFound) {
			common.ApiErrorStatus(c, http.StatusNotFound, common.NewMessage("Contribution not found."))
			return
		}
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage(err.Error()))
		return
	}
	recordNovelAIPoolAudit(c, "novelai_pool.update", map[string]any{
		"contribution_id": updated.Id,
		"discord_id":      discordID,
		"status":          updated.Status,
		"allow_anlas":     updated.AllowAnlas,
		"allow_v5":        updated.AllowV5,
	}, true, false)
	common.ApiSuccess(c, toMyContributionDTO(updated, time.Now()))
}

func RefreshNovelAIContribution(c *gin.Context) {
	if !novelaipool.IsMasterKeyConfigured() {
		common.ApiErrorStatus(c, http.StatusServiceUnavailable, common.NewMessage("pool_master_key_missing"))
		return
	}
	id, err := strconv.Atoi(c.Param("id"))
	if err != nil || id <= 0 {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid contribution ID."))
		return
	}
	discordID := c.GetString(galleryDiscordIDContextKey)
	if !novelAIPoolUserLimiter.Request("refresh:"+discordID, 20, 300) {
		common.ApiErrorStatus(c, http.StatusTooManyRequests, common.NewMessage("Too many requests. Please try again later."))
		return
	}
	k, err := model.GetNovelAIContributedKeyByID(id)
	if err != nil || k.DiscordId != discordID || k.Status == model.NovelAIContributionStatusRevoked {
		common.ApiErrorStatus(c, http.StatusNotFound, common.NewMessage("Contribution not found."))
		return
	}
	now := time.Now()
	if now.Unix()-k.LastManualRefreshAt < 15 {
		common.ApiErrorStatus(c, http.StatusTooManyRequests, common.NewMessage("Please wait a moment before refreshing again."))
		return
	}
	if novelaipool.IsBusy(id) {
		common.ApiErrorStatus(c, http.StatusConflict, common.NewMessage("This key is currently generating an image. Please try again shortly."))
		return
	}
	apiKey, err := novelaipool.DecryptAPIKey(k.KeyCiphertext, k.DiscordId, k.KeyVersion)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to read contributed key."))
		return
	}
	snap, probeErr := novelaipool.FetchSubscription(c.Request.Context(), apiKey, 10*time.Second)
	if probeErr != "" || snap == nil {
		common.ApiErrorStatus(c, http.StatusBadGateway, common.NewMessage("Unable to refresh upstream balance right now."))
		return
	}
	if k.PendingReconcile {
		var beforeAnlas *int
		if k.LastBeforeAnlas != nil {
			v := *k.LastBeforeAnlas
			beforeAnlas = &v
		}
		var deltaAnlas int
		var deltaPct float64
		if beforeAnlas != nil {
			total := 0
			if snap.FixedAnlas != nil {
				total += max(*snap.FixedAnlas, 0)
			}
			if snap.PurchasedAnlas != nil {
				total += max(*snap.PurchasedAnlas, 0)
			}
			if *beforeAnlas > total {
				deltaAnlas = *beforeAnlas - total
			}
		}
		if k.LastBeforeUsagePercent != nil && snap.UsagePercent != nil && *k.LastBeforeUsagePercent > *snap.UsagePercent {
			deltaPct = *k.LastBeforeUsagePercent - *snap.UsagePercent
		}
		_ = model.RecordNovelAIContributionReconcile(id, deltaAnlas, deltaPct, snap, now)
	}
	if err := model.UpdateNovelAIContributionSnapshot(id, snap, now.Unix(), true); err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to save refreshed balance."))
		return
	}
	updated, err := model.GetNovelAIContributedKeyByID(id)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to load refreshed contribution."))
		return
	}
	common.ApiSuccess(c, toMyContributionDTO(updated, now))
}

func ResetNovelAIContributionUsage(c *gin.Context) {
	id, err := strconv.Atoi(c.Param("id"))
	if err != nil || id <= 0 {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid contribution ID."))
		return
	}
	discordID := c.GetString(galleryDiscordIDContextKey)
	updated, err := model.ResetNovelAIContributionUsage(id, discordID)
	if err != nil {
		if errors.Is(err, model.ErrNovelAIContributionNotFound) {
			common.ApiErrorStatus(c, http.StatusNotFound, common.NewMessage("Contribution not found."))
			return
		}
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to reset contribution usage."))
		return
	}
	recordNovelAIPoolAudit(c, "novelai_pool.reset_usage", map[string]any{
		"contribution_id": updated.Id,
		"discord_id":      discordID,
	}, true, false)
	common.ApiSuccess(c, toMyContributionDTO(updated, time.Now()))
}

func DeleteNovelAIContribution(c *gin.Context) {
	id, err := strconv.Atoi(c.Param("id"))
	if err != nil || id <= 0 {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid contribution ID."))
		return
	}
	discordID := c.GetString(galleryDiscordIDContextKey)
	if err := model.RevokeNovelAIContributedKey(id, discordID); err != nil {
		if errors.Is(err, model.ErrNovelAIContributionNotFound) {
			common.ApiErrorStatus(c, http.StatusNotFound, common.NewMessage("Contribution not found."))
			return
		}
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to revoke contribution."))
		return
	}
	recordNovelAIPoolAudit(c, "novelai_pool.revoke", map[string]any{
		"contribution_id": id,
		"discord_id":      discordID,
	}, true, false)
	common.ApiSuccess(c, gin.H{"ok": true})
}

func AdminListNovelAIContributions(c *gin.Context) {
	page, _ := strconv.Atoi(c.DefaultQuery("p", "1"))
	size, _ := strconv.Atoi(c.DefaultQuery("page_size", "20"))
	if page < 1 {
		page = 1
	}
	if size < 1 || size > 100 {
		size = 20
	}
	items, total, err := model.ListNovelAIContributedKeysAdmin((page-1)*size, size)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to load contributions."))
		return
	}
	now := time.Now()
	out := make([]myNovelAIContributionDTO, 0, len(items))
	for i := range items {
		out = append(out, toMyContributionDTO(&items[i], now))
	}
	common.ApiSuccess(c, gin.H{"items": out, "total": total, "page": page, "page_size": size})
}

func AdminDisableNovelAIContribution(c *gin.Context) {
	id, err := strconv.Atoi(c.Param("id"))
	if err != nil || id <= 0 {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid contribution ID."))
		return
	}
	updated, err := model.AdminDisableNovelAIContributedKey(id)
	if err != nil {
		if errors.Is(err, model.ErrNovelAIContributionNotFound) {
			common.ApiErrorStatus(c, http.StatusNotFound, common.NewMessage("Contribution not found."))
			return
		}
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to disable contribution."))
		return
	}
	recordNovelAIPoolAudit(c, "novelai_pool.admin_disable", map[string]any{
		"contribution_id": updated.Id,
		"discord_id":      updated.DiscordId,
	}, true, true)
	common.ApiSuccess(c, toMyContributionDTO(updated, time.Now()))
}

const novelAIPoolRecentCallsLimit = 50

type novelAIPoolRecentCallDTO struct {
	ID            int    `json:"id"`
	CreatedAt     int64  `json:"created_at"`
	UserName      string `json:"user_name"`
	ModelName     string `json:"model_name"`
	ImageSize     string `json:"image_size"`
	ImageCount    int    `json:"image_count"`
	UseTime       int    `json:"use_time"`
	BillingSource string `json:"billing_source"`
}

func GetNovelAIPoolRecentCalls(c *gin.Context) {
	var poolTokens []model.Token
	if err := model.DB.Select("id", "name").
		Where("key_kind = ? AND (is_public_pool = ? OR pool_parent_id > 0)", model.TokenKeyKindNovelAI, true).
		Find(&poolTokens).Error; err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to load recent calls."))
		return
	}
	if len(poolTokens) == 0 {
		common.ApiSuccess(c, gin.H{"items": []novelAIPoolRecentCallDTO{}})
		return
	}

	tokenIDs := make([]int, 0, len(poolTokens))
	userNames := make(map[int]string, len(poolTokens))
	for _, tok := range poolTokens {
		tokenIDs = append(tokenIDs, tok.Id)
		label := strings.TrimSpace(tok.Name)
		label, _ = strings.CutPrefix(label, "公益-")
		label = strings.TrimSpace(label)
		if label == "" {
			label = "Guest"
		}
		userNames[tok.Id] = label
	}

	var claims []model.PublicKeyClaim
	if err := model.DB.Select("token_id", "discord_name").
		Where("token_id IN ?", tokenIDs).
		Find(&claims).Error; err == nil {
		for _, claim := range claims {
			if name := strings.TrimSpace(claim.DiscordName); name != "" {
				userNames[claim.TokenId] = name
			}
		}
	}

	logs, err := model.GetPublicPoolConsumeLogs(tokenIDs, novelAIPoolRecentCallsLimit)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to load recent calls."))
		return
	}

	items := make([]novelAIPoolRecentCallDTO, 0, len(logs))
	for i, row := range logs {
		var meta struct {
			ImageCount    int    `json:"image_count"`
			ImageSize     string `json:"image_size"`
			BillingSource string `json:"billing_source"`
		}
		if row.Other != "" {
			_ = common.UnmarshalJsonStr(row.Other, &meta)
		}
		billingSource := "novelai_official"
		if meta.BillingSource == "contributed_pool" {
			billingSource = "contributed_pool"
		}
		userName := userNames[row.TokenId]
		if userName == "" {
			label := strings.TrimSpace(row.TokenName)
			label, _ = strings.CutPrefix(label, "公益-")
			userName = strings.TrimSpace(label)
		}
		if userName == "" {
			userName = "Guest"
		}
		items = append(items, novelAIPoolRecentCallDTO{
			ID:            i + 1,
			CreatedAt:     row.CreatedAt,
			UserName:      userName,
			ModelName:     row.ModelName,
			ImageSize:     meta.ImageSize,
			ImageCount:    max(meta.ImageCount, 0),
			UseTime:       max(row.UseTime, 0),
			BillingSource: billingSource,
		})
	}
	common.ApiSuccess(c, gin.H{"items": items})
}
