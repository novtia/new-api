package novelaipool

import (
	"context"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/service"
)

const (
	EnvImageBaseURL   = "NOVELAI_POOL_IMAGE_BASE_URL"
	EnvAPIBaseURL     = "NOVELAI_POOL_API_BASE_URL"
	EnvProxy          = "NOVELAI_POOL_PROXY"
	EnvRequestTimeout = "NOVELAI_POOL_REQUEST_TIMEOUT_SEC"
	EnvStreamTimeout  = "NOVELAI_POOL_STREAM_TIMEOUT_SEC"
	EnvSyncTTLSec     = "NOVELAI_POOL_SYNC_TTL_SEC"
	EnvMaxRetries     = "NOVELAI_POOL_MAX_RETRIES"
	EnvMaxPerUser     = "NOVELAI_POOL_MAX_PER_USER"
	EnvRouting        = "NOVELAI_POOL_ROUTING"

	defaultImageBaseURL = "https://image.novelai.net"
	defaultAPIBaseURL   = "https://api.novelai.net"
	subscriptionMaxSize = 1 << 20
)

func ImageBaseURL() string {
	return strings.TrimRight(common.GetEnvOrDefaultString(EnvImageBaseURL, defaultImageBaseURL), "/")
}

func APIBaseURL() string {
	return strings.TrimRight(common.GetEnvOrDefaultString(EnvAPIBaseURL, defaultAPIBaseURL), "/")
}

func ProxyURL() string {
	return strings.TrimSpace(common.GetEnvOrDefaultString(EnvProxy, ""))
}

func SyncTTL() time.Duration {
	return time.Duration(max(common.GetEnvOrDefault(EnvSyncTTLSec, 60), 5)) * time.Second
}

func MaxRetries() int {
	return min(max(common.GetEnvOrDefault(EnvMaxRetries, 3), 1), 10)
}

func MaxPerUser() int {
	return min(max(common.GetEnvOrDefault(EnvMaxPerUser, 5), 1), 50)
}

func RequestTimeout(isStream bool) time.Duration {
	if isStream {
		return time.Duration(max(common.GetEnvOrDefault(EnvStreamTimeout, 180), 15)) * time.Second
	}
	return time.Duration(max(common.GetEnvOrDefault(EnvRequestTimeout, 120), 15)) * time.Second
}

type rawSubscriptionResponse struct {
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

// FetchSubscription probes GET /user/subscription on the official NovelAI API
// host, strictly isolated from admin channel overrides. All errors are mapped
// to sanitized codes without echoing raw upstream bodies or credentials.
func FetchSubscription(ctx context.Context, apiKey string, timeout time.Duration) (*model.NovelAIContributionSnapshot, string) {
	apiKey = strings.TrimSpace(apiKey)
	if apiKey == "" {
		return nil, "upstream_auth_failed"
	}
	if timeout <= 0 {
		timeout = 8 * time.Second
	}
	reqCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	targetURL := APIBaseURL() + "/user/subscription"
	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, targetURL, nil)
	if err != nil {
		return nil, "upstream_unreachable"
	}
	req.Header.Set("Authorization", "Bearer "+apiKey)
	req.Header.Set("Accept", "application/json")

	baseClient, err := service.GetHttpClientWithProxy(ProxyURL())
	if err != nil {
		return nil, "upstream_unreachable"
	}
	client := *baseClient
	client.Timeout = timeout
	client.CheckRedirect = func(_ *http.Request, _ []*http.Request) error {
		return http.ErrUseLastResponse
	}

	resp, err := client.Do(req)
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) {
			return nil, "upstream_timeout"
		}
		return nil, "upstream_unreachable"
	}
	defer resp.Body.Close()

	switch {
	case resp.StatusCode == http.StatusUnauthorized:
		return nil, "upstream_auth_failed"
	case resp.StatusCode == http.StatusForbidden:
		return nil, "upstream_forbidden"
	case resp.StatusCode == http.StatusTooManyRequests:
		return nil, "upstream_rate_limited"
	case resp.StatusCode >= http.StatusInternalServerError:
		return nil, "upstream_server_error"
	case resp.StatusCode != http.StatusOK:
		return nil, "upstream_error"
	}

	body, err := io.ReadAll(io.LimitReader(resp.Body, subscriptionMaxSize+1))
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) {
			return nil, "upstream_timeout"
		}
		return nil, "upstream_unreachable"
	}
	if len(body) > subscriptionMaxSize {
		return nil, "response_too_large"
	}

	var raw rawSubscriptionResponse
	if err := common.Unmarshal(body, &raw); err != nil {
		return nil, "invalid_response"
	}
	snap := &model.NovelAIContributionSnapshot{
		Tier:   raw.Tier,
		Active: raw.Active,
	}
	if raw.TrainingStepsLeft != nil {
		snap.FixedAnlas = raw.TrainingStepsLeft.FixedTrainingStepsLeft
		snap.PurchasedAnlas = raw.TrainingStepsLeft.PurchasedTrainingSteps
	}
	if raw.Usage != nil {
		snap.UsagePercent = raw.Usage.Percent
		snap.PurchasedPercent = raw.Usage.PurchasedPercent
		snap.IsNegative = raw.Usage.IsNegative
	}
	return snap, ""
}

func totalAnlasFromSnapshot(snap *model.NovelAIContributionSnapshot) *int {
	if snap == nil || (snap.FixedAnlas == nil && snap.PurchasedAnlas == nil) {
		return nil
	}
	total := 0
	if snap.FixedAnlas != nil {
		total += max(*snap.FixedAnlas, 0)
	}
	if snap.PurchasedAnlas != nil {
		total += max(*snap.PurchasedAnlas, 0)
	}
	return &total
}

func snapshotFromModel(k *model.NovelAIContributedKey) *model.NovelAIContributionSnapshot {
	if k == nil {
		return nil
	}
	return &model.NovelAIContributionSnapshot{
		Tier:             k.UpstreamTier,
		Active:           k.UpstreamActive,
		FixedAnlas:       k.UpstreamFixedAnlas,
		PurchasedAnlas:   k.UpstreamPurchasedAnlas,
		UsagePercent:     k.UpstreamUsagePercent,
		PurchasedPercent: k.UpstreamPurchasedPercent,
		IsNegative:       k.UpstreamIsNegative,
	}
}

func computeConsumptionDelta(before, after *model.NovelAIContributionSnapshot) (anlasDelta int, usagePctDelta float64) {
	if before == nil || after == nil {
		return 0, 0
	}
	bAnlas := totalAnlasFromSnapshot(before)
	aAnlas := totalAnlasFromSnapshot(after)
	if bAnlas != nil && aAnlas != nil && *bAnlas > *aAnlas {
		anlasDelta = *bAnlas - *aAnlas
	}
	// usage.percent represents remaining rolling percentage (0..100).
	if before.UsagePercent != nil && after.UsagePercent != nil && *before.UsagePercent > *after.UsagePercent {
		usagePctDelta = *before.UsagePercent - *after.UsagePercent
	}
	return anlasDelta, usagePctDelta
}
