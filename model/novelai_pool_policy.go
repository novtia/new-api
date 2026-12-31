package model

import (
	"github.com/QuantumNous/new-api/common"
)

const (
	DefaultOfficialNovelAIMaxPixels = 832 * 1216
	DefaultOfficialNovelAIMaxSteps  = 28
)

// NovelAIPoolPolicy defines sharing rules for an official NovelAI public pool
// token stored as JSON in tokens.novelai_pool_policy. It mirrors the
// community contribution policy fields without widening the shared tokens table.
type NovelAIPoolPolicy struct {
	ShowInList            bool    `json:"show_in_list"`
	Note                  string  `json:"note"`
	AllowUsageQuota       bool    `json:"allow_usage_quota"`
	ShareAllUsage         bool    `json:"share_all_usage"`
	AllocatedUsagePercent float64 `json:"allocated_usage_percent"`
	ReserveUsagePercent   float64 `json:"reserve_usage_percent"`
	AllowAnlas            bool    `json:"allow_anlas"`
	AllowPurchasedAnlas   bool    `json:"allow_purchased_anlas"`
	AllocatedAnlas        int     `json:"allocated_anlas"`
	ReserveAnlas          int     `json:"reserve_anlas"`
	DailyUsagePercentCap  float64 `json:"daily_usage_percent_cap"`
	DailyAnlasCap         int     `json:"daily_anlas_cap"`
	DailyImageCap         int     `json:"daily_image_cap"`
	DailyRequestCap       int     `json:"daily_request_cap"`
	AllowV5               bool    `json:"allow_v5"`
	AllowImg2Img          bool    `json:"allow_img2img"`
	AllowReferences       bool    `json:"allow_references"`
	AllowUpscale          bool    `json:"allow_upscale"`
	AllowEncodeVibe       bool    `json:"allow_encode_vibe"`
	MaxPixels             int     `json:"max_pixels"`
	MaxSteps              int     `json:"max_steps"`
	MaxSamples            int     `json:"max_samples"`
}

// DefaultOfficialNovelAIPoolPolicy returns the default policy hydrated from
// any legacy pool_quota_percent already saved on pool.
func DefaultOfficialNovelAIPoolPolicy(pool *Token) NovelAIPoolPolicy {
	shareAll := true
	allocPct := 100.0
	if pool != nil && pool.PoolQuotaPercent > 0 && pool.PoolQuotaPercent < 100 {
		shareAll = false
		allocPct = float64(pool.PoolQuotaPercent)
	}
	return NovelAIPoolPolicy{
		ShowInList:            true,
		AllowUsageQuota:       true,
		ShareAllUsage:         shareAll,
		AllocatedUsagePercent: allocPct,
		ReserveUsagePercent:   0,
		AllowAnlas:            true,
		AllowPurchasedAnlas:   true,
		AllocatedAnlas:        0,
		ReserveAnlas:          0,
		AllowV5:               true,
		AllowImg2Img:          true,
		AllowReferences:       true,
		AllowUpscale:          true,
		AllowEncodeVibe:       true,
		MaxPixels:             DefaultOfficialNovelAIMaxPixels,
		MaxSteps:              DefaultOfficialNovelAIMaxSteps,
		MaxSamples:            1,
	}
}

// ParseNovelAIPoolPolicy decodes tokens.novelai_pool_policy, falling back to
// DefaultOfficialNovelAIPoolPolicy when unset or malformed.
func ParseNovelAIPoolPolicy(pool *Token) NovelAIPoolPolicy {
	def := DefaultOfficialNovelAIPoolPolicy(pool)
	if pool == nil || pool.NovelAIPoolPolicy == "" {
		return def
	}
	parsed := def
	if err := common.UnmarshalJsonStr(pool.NovelAIPoolPolicy, &parsed); err != nil {
		return def
	}
	if parsed.MaxPixels <= 0 {
		parsed.MaxPixels = def.MaxPixels
	}
	if parsed.MaxSteps <= 0 {
		parsed.MaxSteps = def.MaxSteps
	}
	if parsed.MaxSamples <= 0 {
		parsed.MaxSamples = def.MaxSamples
	}
	return parsed
}

// MarshalNovelAIPoolPolicy serializes a validated official pool policy.
func MarshalNovelAIPoolPolicy(p NovelAIPoolPolicy) (string, error) {
	raw, err := common.Marshal(p)
	if err != nil {
		return "", err
	}
	return string(raw), nil
}

// ToContributedView projects the policy onto NovelAIContributedKey so shared
// validation and request-matching helpers work identically for both pool types.
func (p NovelAIPoolPolicy) ToContributedView() NovelAIContributedKey {
	return NovelAIContributedKey{
		Status:                NovelAIContributionStatusActive,
		ShowInList:            p.ShowInList,
		Note:                  p.Note,
		AllowUsageQuota:       p.AllowUsageQuota,
		ShareAllUsage:         p.ShareAllUsage,
		AllocatedUsagePercent: p.AllocatedUsagePercent,
		ReserveUsagePercent:   p.ReserveUsagePercent,
		AllowAnlas:            p.AllowAnlas,
		AllowPurchasedAnlas:   p.AllowPurchasedAnlas,
		AllocatedAnlas:        p.AllocatedAnlas,
		ReserveAnlas:          p.ReserveAnlas,
		DailyUsagePercentCap:  p.DailyUsagePercentCap,
		DailyAnlasCap:         p.DailyAnlasCap,
		DailyImageCap:         p.DailyImageCap,
		DailyRequestCap:       p.DailyRequestCap,
		AllowV5:               p.AllowV5,
		AllowImg2Img:          p.AllowImg2Img,
		AllowReferences:       p.AllowReferences,
		AllowUpscale:          p.AllowUpscale,
		AllowEncodeVibe:       p.AllowEncodeVibe,
		MaxPixels:             p.MaxPixels,
		MaxSteps:              p.MaxSteps,
		MaxSamples:            p.MaxSamples,
	}
}
