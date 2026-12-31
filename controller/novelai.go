package controller

import (
	"context"
	"errors"
	"io"
	"math"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/i18n"
	"github.com/QuantumNous/new-api/logger"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	relaychannel "github.com/QuantumNous/new-api/relay/channel"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/QuantumNous/new-api/service"
	novelaipool "github.com/QuantumNous/new-api/service/novelai_pool"

	"github.com/gin-gonic/gin"
)

const (
	novelAISubscriptionMaxBytes       = 1 << 20
	novelAISubscriptionTimeout        = 20 * time.Second
	novelAIAdminSubscriptionTimeout   = 25 * time.Second
	novelAIAdminMaxConcurrentProbes   = 10
	novelAIAdminMaxKeysPerChannel     = 10
	novelAIOpusMonthlyFixedAnlasLimit = 10000
)

type novelAISubscriptionAttempt struct {
	statusCode  int
	contentType string
	body        []byte
	errStatus   int
	errMessage  string
	errCode     string
}

type NovelAIUpstreamSubscriptionItem struct {
	ChannelID              int      `json:"channel_id"`
	ChannelName            string   `json:"channel_name"`
	Group                  string   `json:"group"`
	KeyIndex               int      `json:"key_index"`
	EnabledKeyCount        int      `json:"enabled_key_count"`
	Tier                   *int     `json:"tier"`
	Active                 *bool    `json:"active"`
	FixedTrainingStepsLeft *int     `json:"fixed_training_steps_left"`
	PurchasedTrainingSteps *int     `json:"purchased_training_steps"`
	OpusPercent            *int     `json:"opus_percent"`
	UsagePercent           *float64 `json:"usage_percent"`
	PurchasedUsagePercent  *float64 `json:"purchased_usage_percent"`
	IsNegative             *bool    `json:"is_negative"`
	Error                  string   `json:"error"`
}

type novelAIUpstreamSubscriptionPayload struct {
	Tier              *int  `json:"tier"`
	Active            *bool `json:"active"`
	TrainingStepsLeft *struct {
		FixedTrainingStepsLeft *int `json:"fixedTrainingStepsLeft"`
		PurchasedTrainingSteps *int `json:"purchasedTrainingSteps"`
	} `json:"trainingStepsLeft"`
	Usage *struct {
		Percent          *float64 `json:"percent"`
		PurchasedPercent *float64 `json:"purchasedPercent"`
		IsNegative       *bool    `json:"isNegative"`
	} `json:"usage"`
}

// NovelAISubscription returns the sanitized, policy-allocated shared pool
// aggregate for public pool keys (never exposing the owner's raw upstream
// balance or billing metadata), and relays GET /user/subscription verbatim for
// private/admin NovelAI keys.
func NovelAISubscription(c *gin.Context) {
	if common.GetContextKeyBool(c, constant.ContextKeyTokenIsPublicPool) {
		mode := novelaipool.RoutingMode()
		onlineKeys := 0
		idleKeys := 0
		hasOpus := false
		totalUsagePct := 0.0
		totalAnlas := 0
		hadSource := false

		if mode != novelaipool.RoutingDisabled {
			summary, err := novelaipool.BuildSummary("")
			if err != nil {
				writeNovelAIError(c, http.StatusServiceUnavailable, "shared pool subscription unavailable")
				return
			}
			hadSource = true
			onlineKeys += summary.OnlineKeys
			idleKeys += summary.IdleKeys
			totalUsagePct += summary.TotalAvailableUsage
			totalAnlas += summary.TotalAvailableAnlas
			if summary.OnlineKeys > 0 {
				hasOpus = true
			}
		}

		if mode != novelaipool.RoutingContributedOnly {
			if rawOfficial := getOfficialNovelAIPoolRaw(c.Request.Context()); rawOfficial != nil {
				hadSource = true
				pool, _ := model.PickPublicPoolByType(model.PublicPoolTypeNovelAI)
				policy := model.ParseNovelAIPoolPolicy(pool)
				official := buildOfficialPoolSummary(rawOfficial, policy)
				onlineKeys += official.OnlineKeys
				idleKeys += official.OnlineKeys
				totalUsagePct += official.AvailableUsagePercent
				totalAnlas += official.AvailableAnlas
				if official.HasOpus && policy.AllowUsageQuota {
					hasOpus = true
				}
			}
		}

		if !hadSource && onlineKeys == 0 {
			writeNovelAIError(c, http.StatusServiceUnavailable, "shared pool subscription unavailable")
			return
		}

		totalUsagePct = math.Round(max(totalUsagePct, 0)*100) / 100
		usagePct := math.Round(min(totalUsagePct, 100)*100) / 100
		purchasedPct := math.Round(max(totalUsagePct-100, 0)*100) / 100
		tier := 0
		if hasOpus && onlineKeys > 0 {
			tier = 3
		}
		c.Header("Cache-Control", "no-store")
		c.JSON(http.StatusOK, gin.H{
			"tier":   tier,
			"active": onlineKeys > 0,
			"trainingStepsLeft": gin.H{
				"fixedTrainingStepsLeft": max(totalAnlas, 0),
				"purchasedTrainingSteps": 0,
			},
			"usage": gin.H{
				"percent":          usagePct,
				"purchasedPercent": purchasedPct,
				"isNegative":       totalUsagePct <= 0,
			},
			"shared_pool":  true,
			"online_keys":  onlineKeys,
			"idle_keys":    idleKeys,
			"routing_mode": mode,
		})
		return
	}
	candidates, errStatus, errMsg := resolveNovelAISubscriptionChannels(c)
	if errStatus != 0 {
		writeNovelAIError(c, errStatus, errMsg)
		return
	}

	var lastAttempt *novelAISubscriptionAttempt
	for i, ch := range candidates {
		attempt := fetchNovelAISubscriptionFromChannel(c, ch)
		if attempt.errStatus == 0 {
			// For 401/5xx from one upstream account, fall back to remaining
			// candidates if any are configured.
			if (attempt.statusCode == http.StatusUnauthorized || attempt.statusCode >= http.StatusInternalServerError) && i < len(candidates)-1 {
				lastAttempt = attempt
				continue
			}
			writeNovelAISubscriptionResponse(c, attempt)
			return
		}
		lastAttempt = attempt
	}

	if lastAttempt != nil {
		if lastAttempt.errStatus == 0 {
			writeNovelAISubscriptionResponse(c, lastAttempt)
			return
		}
		writeNovelAIError(c, lastAttempt.errStatus, lastAttempt.errMessage)
		return
	}
	writeNovelAIError(c, http.StatusServiceUnavailable, "no available NovelAI channel")
}

func resolveNovelAISubscriptionChannels(c *gin.Context) ([]*model.Channel, int, string) {
	constraints := service.GetChannelConstraints(c)
	if pin, found, overridden := constraints.ResolvedPin(); found {
		for _, lost := range overridden {
			logger.LogWarn(c, common.LogText(
				"channel pin overridden: winning_source=%s winning_channel_id=%d overridden_source=%s overridden_channel_id=%d",
				pin.Source, pin.ChannelId, lost.Source, lost.ChannelId,
			))
		}
		ch, err := model.CacheGetChannel(pin.ChannelId)
		if err != nil {
			return nil, http.StatusBadRequest, i18n.T(c, i18n.MsgDistributorInvalidChannelId)
		}
		if ch.Status != common.ChannelStatusEnabled {
			return nil, http.StatusForbidden, i18n.T(c, i18n.MsgDistributorChannelDisabled)
		}
		if ch.Type != constant.ChannelTypeNovelAI {
			return nil, http.StatusBadRequest, "pinned channel is not a NovelAI channel"
		}
		if ok, _ := model.ChannelSatisfiesFilters(ch, "", constraints.Filters); !ok {
			usingGroup := common.GetContextKeyString(c, constant.ContextKeyUsingGroup)
			return nil, http.StatusBadRequest, i18n.T(c, i18n.MsgDistributorNoAvailableChannel, map[string]any{"Group": usingGroup, "Model": "novelai"})
		}
		return []*model.Channel{ch}, 0, ""
	}

	modelLimitEnabled := common.GetContextKeyBool(c, constant.ContextKeyTokenModelLimitEnabled)
	var tokenModelLimit map[string]bool
	if modelLimitEnabled {
		raw, ok := common.GetContextKey(c, constant.ContextKeyTokenModelLimit)
		if !ok {
			return nil, http.StatusForbidden, i18n.T(c, i18n.MsgDistributorTokenNoModelAccess)
		}
		tokenModelLimit, ok = raw.(map[string]bool)
		if !ok || len(tokenModelLimit) == 0 {
			return nil, http.StatusForbidden, i18n.T(c, i18n.MsgDistributorTokenNoModelAccess)
		}
	}

	usingGroup := common.GetContextKeyString(c, constant.ContextKeyUsingGroup)
	userGroup := common.GetContextKeyString(c, constant.ContextKeyUserGroup)
	if usingGroup == "" {
		usingGroup = userGroup
	}
	var groups []string
	if usingGroup == "auto" {
		groups = service.GetRequestAutoGroups(c, userGroup)
		if len(groups) == 0 {
			return nil, http.StatusServiceUnavailable, "auto groups is not enabled"
		}
	} else {
		groups = []string{usingGroup}
	}

	candidates := make([]*model.Channel, 0)
	seenIDs := make(map[int]struct{})
	sawNovelAIChannel := false
	for _, group := range groups {
		groupChannels, err := model.GetEnabledChannelsByGroupAndType(group, constant.ChannelTypeNovelAI)
		if err != nil {
			logger.LogError(c, common.LogText("failed to query NovelAI channels for group %s: %v", group, err))
			return nil, http.StatusServiceUnavailable, i18n.T(c, i18n.MsgDistributorGetChannelFailed, map[string]any{"Group": group, "Model": "novelai", "Error": err.Error()})
		}
		filtered := make([]*model.Channel, 0, len(groupChannels))
		for _, ch := range groupChannels {
			if _, seen := seenIDs[ch.Id]; seen {
				continue
			}
			if ok, _ := model.ChannelSatisfiesFilters(ch, "", constraints.Filters); !ok {
				continue
			}
			sawNovelAIChannel = true
			if modelLimitEnabled && !channelAllowsAnyTokenModel(ch, tokenModelLimit) {
				continue
			}
			seenIDs[ch.Id] = struct{}{}
			filtered = append(filtered, ch)
		}
		candidates = append(candidates, orderNovelAIChannelsByPriorityAndWeight(filtered)...)
	}

	if len(candidates) == 0 {
		if modelLimitEnabled && sawNovelAIChannel {
			return nil, http.StatusForbidden, i18n.T(c, i18n.MsgDistributorTokenNoModelAccess)
		}
		return nil, http.StatusServiceUnavailable, i18n.T(c, i18n.MsgDistributorNoAvailableChannel, map[string]any{"Group": usingGroup, "Model": "novelai"})
	}
	return candidates, 0, ""
}

func channelAllowsAnyTokenModel(ch *model.Channel, tokenModelLimit map[string]bool) bool {
	if ch == nil {
		return false
	}
	for _, m := range ch.GetModels() {
		m = strings.TrimSpace(m)
		if m != "" && middleware.TokenModelLimitAllows(tokenModelLimit, m) {
			return true
		}
	}
	return false
}

// orderNovelAIChannelsByPriorityAndWeight preserves priority tiers while
// shuffling channels within each tier proportionally to their weight.
func orderNovelAIChannelsByPriorityAndWeight(channels []*model.Channel) []*model.Channel {
	if len(channels) <= 1 {
		return slices.Clone(channels)
	}
	ordered := make([]*model.Channel, 0, len(channels))
	for start := 0; start < len(channels); {
		priority := channels[start].GetPriority()
		end := start + 1
		for end < len(channels) && channels[end].GetPriority() == priority {
			end++
		}
		tier := slices.Clone(channels[start:end])
		for len(tier) > 0 {
			totalWeight := 0
			for _, ch := range tier {
				totalWeight += ch.GetWeight() + 10
			}
			pick := common.GetRandomInt(totalWeight)
			chosen := 0
			for idx, ch := range tier {
				pick -= ch.GetWeight() + 10
				if pick < 0 {
					chosen = idx
					break
				}
			}
			ordered = append(ordered, tier[chosen])
			tier = slices.Delete(tier, chosen, chosen+1)
		}
		start = end
	}
	return ordered
}

func fetchNovelAISubscriptionFromChannel(c *gin.Context, ch *model.Channel) *novelAISubscriptionAttempt {
	apiKey, _, keyErr := ch.PeekEnabledKey()
	if keyErr != nil {
		return &novelAISubscriptionAttempt{errStatus: http.StatusServiceUnavailable, errMessage: keyErr.Error(), errCode: "channel_key_unavailable"}
	}
	return fetchNovelAISubscriptionWithKey(c.Request.Context(), ch, apiKey, c)
}

func fetchNovelAISubscriptionWithKey(ctx context.Context, ch *model.Channel, apiKey string, clientCtx *gin.Context) *novelAISubscriptionAttempt {
	apiKey = strings.TrimSpace(apiKey)
	if apiKey == "" {
		return &novelAISubscriptionAttempt{errStatus: http.StatusServiceUnavailable, errMessage: "novelai channel api key is empty", errCode: "channel_key_empty"}
	}

	baseURL := strings.TrimSpace(ch.GetBaseURL())
	if baseURL == "" {
		baseURL = constant.GetChannelBaseURL(constant.ChannelTypeNovelAI)
	}
	targetURL := strings.TrimRight(baseURL, "/") + "/user/subscription"

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, targetURL, nil)
	if err != nil {
		return &novelAISubscriptionAttempt{errStatus: http.StatusBadGateway, errMessage: err.Error(), errCode: "upstream_unreachable"}
	}
	req.Header.Set("Authorization", "Bearer "+apiKey)
	req.Header.Set("Accept", "application/json")

	channelSetting := ch.GetSetting()
	relayInfo := &relaycommon.RelayInfo{
		ChannelMeta: &relaycommon.ChannelMeta{
			ChannelId:       ch.Id,
			ChannelType:     ch.Type,
			ChannelBaseUrl:  baseURL,
			ApiKey:          apiKey,
			ChannelSetting:  channelSetting,
			HeadersOverride: ch.GetHeaderOverride(),
		},
	}
	// Admin probes pass clientCtx=nil so header override templates cannot leak browser headers.
	if err = relaychannel.ApplyHeaderOverride(relayInfo, clientCtx, req); err != nil {
		return &novelAISubscriptionAttempt{errStatus: http.StatusBadRequest, errMessage: err.Error(), errCode: "invalid_header_override"}
	}

	baseClient, err := service.GetHttpClientWithProxySettings(channelSetting.Proxy, channelSetting)
	if err != nil {
		return &novelAISubscriptionAttempt{errStatus: http.StatusBadGateway, errMessage: err.Error(), errCode: "upstream_unreachable"}
	}
	client := *baseClient
	client.Timeout = novelAISubscriptionTimeout
	client.CheckRedirect = func(_ *http.Request, _ []*http.Request) error {
		return http.ErrUseLastResponse
	}

	resp, err := client.Do(req)
	if err != nil {
		errCode := "upstream_unreachable"
		if errors.Is(err, context.DeadlineExceeded) {
			errCode = "upstream_timeout"
		}
		return &novelAISubscriptionAttempt{errStatus: http.StatusBadGateway, errMessage: err.Error(), errCode: errCode}
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(io.LimitReader(resp.Body, novelAISubscriptionMaxBytes+1))
	if err != nil {
		errCode := "upstream_unreachable"
		if errors.Is(err, context.DeadlineExceeded) {
			errCode = "upstream_timeout"
		}
		return &novelAISubscriptionAttempt{errStatus: http.StatusBadGateway, errMessage: err.Error(), errCode: errCode}
	}
	if len(body) > novelAISubscriptionMaxBytes {
		return &novelAISubscriptionAttempt{errStatus: http.StatusBadGateway, errMessage: "novelai subscription response exceeds size limit", errCode: "response_too_large"}
	}

	contentType := strings.TrimSpace(resp.Header.Get("Content-Type"))
	if contentType == "" {
		contentType = "application/json; charset=utf-8"
	}
	return &novelAISubscriptionAttempt{
		statusCode:  resp.StatusCode,
		contentType: contentType,
		body:        body,
	}
}

type novelAIProbeTarget struct {
	channel         *model.Channel
	keyIndex        int
	enabledKeyCount int
	apiKey          string
}

// GetNovelAIUpstreamSubscriptions returns sanitized upstream Opus/Anlas balances
// across enabled NovelAI channels for the admin dashboard card.
func GetNovelAIUpstreamSubscriptions(c *gin.Context) {
	channels, err := model.GetEnabledChannelsByType(constant.ChannelTypeNovelAI)
	if err != nil {
		common.ApiErrorMsg(c, "Failed to load NovelAI channels")
		return
	}

	targets := make([]novelAIProbeTarget, 0, len(channels))
	items := make([]NovelAIUpstreamSubscriptionItem, 0, len(channels))
	targetItemIndexes := make([]int, 0, len(channels))
	for _, ch := range channels {
		enabledKeys := enabledNovelAIChannelKeys(ch)
		if len(enabledKeys) == 0 {
			items = append(items, NovelAIUpstreamSubscriptionItem{
				ChannelID:       ch.Id,
				ChannelName:     ch.Name,
				Group:           ch.Group,
				KeyIndex:        0,
				EnabledKeyCount: 0,
				Error:           "channel_key_empty",
			})
			continue
		}
		limit := min(len(enabledKeys), novelAIAdminMaxKeysPerChannel)
		for i := range limit {
			targetItemIndexes = append(targetItemIndexes, len(items))
			items = append(items, NovelAIUpstreamSubscriptionItem{
				ChannelID:       ch.Id,
				ChannelName:     ch.Name,
				Group:           ch.Group,
				KeyIndex:        enabledKeys[i].index,
				EnabledKeyCount: len(enabledKeys),
			})
			targets = append(targets, novelAIProbeTarget{
				channel:         ch,
				keyIndex:        enabledKeys[i].index,
				enabledKeyCount: len(enabledKeys),
				apiKey:          enabledKeys[i].key,
			})
		}
	}

	if len(targets) > 0 {
		ctx, cancel := context.WithTimeout(c.Request.Context(), novelAIAdminSubscriptionTimeout)
		defer cancel()
		sem := make(chan struct{}, min(len(targets), novelAIAdminMaxConcurrentProbes))
		var wg sync.WaitGroup
		for i, target := range targets {
			itemIdx := targetItemIndexes[i]
			wg.Go(func() {
				select {
				case sem <- struct{}{}:
					defer func() { <-sem }()
				case <-ctx.Done():
					items[itemIdx].Error = "upstream_timeout"
					return
				}
				attempt := fetchNovelAISubscriptionWithKey(ctx, target.channel, target.apiKey, nil)
				applyNovelAISubscriptionAttempt(&items[itemIdx], attempt)
			})
		}
		wg.Wait()
	}

	common.ApiSuccess(c, gin.H{"items": items})
}

type novelAIChannelKeyEntry struct {
	index int
	key   string
}

func enabledNovelAIChannelKeys(ch *model.Channel) []novelAIChannelKeyEntry {
	if ch == nil {
		return nil
	}
	if !ch.ChannelInfo.IsMultiKey {
		key := strings.TrimSpace(ch.Key)
		if key == "" {
			return nil
		}
		return []novelAIChannelKeyEntry{{index: 1, key: key}}
	}
	keys := ch.GetKeys()
	statusList := ch.ChannelInfo.MultiKeyStatusList
	enabled := make([]novelAIChannelKeyEntry, 0, len(keys))
	for i, raw := range keys {
		status := common.ChannelStatusEnabled
		if statusList != nil {
			if s, ok := statusList[i]; ok {
				status = s
			}
		}
		if status != common.ChannelStatusEnabled {
			continue
		}
		key := strings.TrimSpace(raw)
		if key == "" {
			continue
		}
		enabled = append(enabled, novelAIChannelKeyEntry{index: i + 1, key: key})
	}
	return enabled
}

func applyNovelAISubscriptionAttempt(item *NovelAIUpstreamSubscriptionItem, attempt *novelAISubscriptionAttempt) {
	if attempt == nil {
		item.Error = "upstream_unreachable"
		return
	}
	if attempt.errStatus != 0 {
		if attempt.errCode != "" {
			item.Error = attempt.errCode
		} else {
			item.Error = "upstream_unreachable"
		}
		return
	}
	switch {
	case attempt.statusCode == http.StatusUnauthorized || attempt.statusCode == http.StatusForbidden:
		item.Error = "upstream_auth_failed"
		return
	case attempt.statusCode == http.StatusTooManyRequests:
		item.Error = "upstream_rate_limited"
		return
	case attempt.statusCode >= http.StatusInternalServerError:
		item.Error = "upstream_server_error"
		return
	case attempt.statusCode != http.StatusOK:
		item.Error = "upstream_error"
		return
	}

	var payload novelAIUpstreamSubscriptionPayload
	if err := common.Unmarshal(attempt.body, &payload); err != nil {
		item.Error = "invalid_response"
		return
	}
	item.Tier = payload.Tier
	item.Active = payload.Active
	if payload.TrainingStepsLeft != nil {
		item.FixedTrainingStepsLeft = payload.TrainingStepsLeft.FixedTrainingStepsLeft
		item.PurchasedTrainingSteps = payload.TrainingStepsLeft.PurchasedTrainingSteps
	}
	if payload.Usage != nil {
		item.UsagePercent = payload.Usage.Percent
		item.PurchasedUsagePercent = payload.Usage.PurchasedPercent
		item.IsNegative = payload.Usage.IsNegative
	}
	if item.UsagePercent != nil {
		percent := min(max(int(math.Round(*item.UsagePercent)), 0), 100)
		item.OpusPercent = &percent
	} else if item.Tier != nil && *item.Tier >= 3 && item.Active != nil && *item.Active && item.FixedTrainingStepsLeft != nil {
		percent := min(max(int(math.Round(float64(*item.FixedTrainingStepsLeft)*100/novelAIOpusMonthlyFixedAnlasLimit)), 0), 100)
		item.OpusPercent = &percent
	}
}

func writeNovelAISubscriptionResponse(c *gin.Context, attempt *novelAISubscriptionAttempt) {
	c.Header("Cache-Control", "no-store")
	c.Data(attempt.statusCode, attempt.contentType, attempt.body)
}

func writeNovelAIError(c *gin.Context, statusCode int, message string) {
	c.JSON(statusCode, gin.H{
		"statusCode": statusCode,
		"message":    message,
	})
}
