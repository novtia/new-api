package novelaipool

import (
	"errors"
	"math"
	"strconv"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/tidwall/gjson"
)

const (
	DefaultMaxPixels = 832 * 1216
	MinPolicyPixels  = 64 * 64
	MaxPolicyPixels  = 2048 * 2048
	MinPolicySteps   = 1
	MaxFreeSteps     = 28
	MaxPolicySteps   = 50
	MaxAnlasBudget   = 1_000_000
	MaxDailyImages   = 10_000
	MaxDailyRequests = 100_000
	MaxNoteRunes     = 120
	OpusFreeAreaMax  = 1024 * 1024

	EnvMinAnlasBuffer = "NOVELAI_POOL_MIN_ANLAS_BUFFER"
)

// RequestClass is the parsed, policy-relevant view of an incoming /ai/* request.
type RequestClass struct {
	Endpoint              string
	Model                 string
	IsV5                  bool
	IsKnownFreeOpusFamily bool
	Action                string
	Width                 int64
	Height                int64
	Pixels                int64
	Steps                 int
	Samples               int
	HasImg2Img            bool
	HasReferences         bool
	ReferenceCount        int
	UpscaledEnhance       bool
	RequiresAnlas         bool
	EstimatedMaxAnlas     int
}

// PolicyInput holds mutable policy fields submitted by a contributor.
type PolicyInput struct {
	ShowInList            *bool    `json:"show_in_list"`
	Note                  *string  `json:"note"`
	Status                *string  `json:"status"`
	AllowUsageQuota       *bool    `json:"allow_usage_quota"`
	ShareAllUsage         *bool    `json:"share_all_usage"`
	AllocatedUsagePercent *float64 `json:"allocated_usage_percent"`
	ReserveUsagePercent   *float64 `json:"reserve_usage_percent"`
	AllowAnlas            *bool    `json:"allow_anlas"`
	AllowPurchasedAnlas   *bool    `json:"allow_purchased_anlas"`
	AllocatedAnlas        *int     `json:"allocated_anlas"`
	ReserveAnlas          *int     `json:"reserve_anlas"`
	DailyUsagePercentCap  *float64 `json:"daily_usage_percent_cap"`
	DailyAnlasCap         *int     `json:"daily_anlas_cap"`
	DailyImageCap         *int     `json:"daily_image_cap"`
	DailyRequestCap       *int     `json:"daily_request_cap"`
	AllowV5               *bool    `json:"allow_v5"`
	AllowImg2Img          *bool    `json:"allow_img2img"`
	AllowReferences       *bool    `json:"allow_references"`
	AllowUpscale          *bool    `json:"allow_upscale"`
	AllowEncodeVibe       *bool    `json:"allow_encode_vibe"`
	MaxPixels             *int     `json:"max_pixels"`
	MaxSteps              *int     `json:"max_steps"`
	MaxSamples            *int     `json:"max_samples"`
}

// HasDuplicateJSONKeys walks body lexically and returns true if any JSON object
// (root or nested, including parameters and reference entries) repeats a key.
// Rejecting duplicates closes gjson-first vs upstream-last smuggling bugs.
func HasDuplicateJSONKeys(body []byte) bool {
	if !gjson.ValidBytes(body) {
		return false
	}
	type frame struct {
		isObject     bool
		expectingKey bool
		seen         map[string]struct{}
	}
	stack := make([]frame, 0, 8)
	n := len(body)
	for i := 0; i < n; {
		ch := body[i]
		switch ch {
		case ' ', '\t', '\r', '\n':
			i++
		case '{':
			stack = append(stack, frame{isObject: true, expectingKey: true, seen: make(map[string]struct{})})
			i++
		case '[':
			stack = append(stack, frame{isObject: false})
			i++
		case '}', ']':
			if len(stack) > 0 {
				stack = stack[:len(stack)-1]
			}
			i++
		case ',':
			if len(stack) > 0 && stack[len(stack)-1].isObject {
				stack[len(stack)-1].expectingKey = true
			}
			i++
		case ':':
			i++
		case '"':
			start := i
			i++
			for i < n {
				if body[i] == '\\' {
					i += 2
					continue
				}
				if body[i] == '"' {
					i++
					break
				}
				i++
			}
			if len(stack) > 0 && stack[len(stack)-1].isObject && stack[len(stack)-1].expectingKey {
				var decoded string
				if err := common.Unmarshal(body[start:i], &decoded); err != nil {
					decoded = string(body[start+1 : i-1])
				}
				top := &stack[len(stack)-1]
				if _, dup := top.seen[decoded]; dup {
					return true
				}
				top.seen[decoded] = struct{}{}
				top.expectingKey = false
			}
		default:
			i++
		}
	}
	return false
}

func isKnownFreeOpusModel(lowerModel string) bool {
	return strings.HasPrefix(lowerModel, "nai-diffusion-4-5-") ||
		strings.HasPrefix(lowerModel, "nai-diffusion-4-") ||
		lowerModel == "nai-diffusion-3" ||
		lowerModel == "nai-diffusion-furry-3"
}

func hasNonEmptyNode(node gjson.Result) bool {
	if !node.Exists() || node.Type == gjson.Null {
		return false
	}
	switch node.Type {
	case gjson.String:
		return strings.TrimSpace(node.String()) != ""
	case gjson.JSON:
		if node.IsArray() {
			return len(node.Array()) > 0
		}
		if node.IsObject() {
			return len(node.Map()) > 0
		}
	case gjson.True:
		return true
	case gjson.Number:
		return node.Float() != 0
	}
	return false
}

func countReferenceSignals(root, params gjson.Result) (bool, int) {
	keys := []string{
		"reference_image_multiple",
		"reference_image_multiple_cached",
		"reference_information_extracted_multiple",
		"reference_strength_multiple",
		"director_reference_images",
		"director_reference_images_cached",
		"director_reference_descriptions",
		"character_reference",
		"vibe_transfer",
		"reference_image",
		"reference_image_cache_secret_key",
	}
	found := false
	maxItems := 0
	for _, container := range []gjson.Result{params, root} {
		if !container.IsObject() {
			continue
		}
		for _, key := range keys {
			node := container.Get(key)
			if !hasNonEmptyNode(node) {
				continue
			}
			found = true
			if node.IsArray() {
				if l := len(node.Array()); l > maxItems {
					maxItems = l
				}
			} else if maxItems == 0 {
				maxItems = 1
			}
		}
	}
	return found, maxItems
}

// ClassifyRequest inspects a validated NovelAI native request body strictly.
func ClassifyRequest(path string, body []byte) (RequestClass, error) {
	if !gjson.ValidBytes(body) {
		return RequestClass{}, errors.New("request body is not valid JSON")
	}
	if HasDuplicateJSONKeys(body) {
		return RequestClass{}, errors.New("duplicate JSON keys are not allowed")
	}
	cleanPath, _, _ := strings.Cut(path, "?")
	root := gjson.ParseBytes(body)
	if root.Get("n").Exists() {
		return RequestClass{}, errors.New("top-level n is not allowed on NovelAI requests")
	}

	modelName := strings.TrimSpace(root.Get("model").String())
	if modelName == "" {
		return RequestClass{}, errors.New("model is required")
	}
	lowerModel := strings.ToLower(modelName)
	class := RequestClass{
		Model:                 modelName,
		IsV5:                  strings.HasPrefix(lowerModel, "nai-diffusion-5"),
		IsKnownFreeOpusFamily: isKnownFreeOpusModel(lowerModel),
		Action:                "generate",
		Samples:               1,
		Steps:                 MaxFreeSteps,
	}

	switch {
	case strings.HasSuffix(cleanPath, "/upscale"):
		class.Endpoint = "upscale"
		class.RequiresAnlas = true
		class.EstimatedMaxAnlas = EstimateMaxAnlasCost(class)
		return class, nil
	case strings.HasSuffix(cleanPath, "/encode-vibe"):
		class.Endpoint = "encode-vibe"
		class.RequiresAnlas = true
		class.EstimatedMaxAnlas = EstimateMaxAnlasCost(class)
		return class, nil
	case strings.HasSuffix(cleanPath, "/generate-image-stream"):
		class.Endpoint = "stream"
	default:
		class.Endpoint = "generate"
	}

	params := root.Get("parameters")
	if !params.IsObject() {
		return RequestClass{}, errors.New("parameters is required")
	}

	actionNode := root.Get("action")
	if actionNode.Exists() && actionNode.Type != gjson.Null {
		if actionNode.Type != gjson.String {
			return RequestClass{}, errors.New("action must be a string")
		}
		if trimmed := strings.ToLower(strings.TrimSpace(actionNode.String())); trimmed != "" {
			class.Action = trimmed
		}
	}
	switch class.Action {
	case "generate", "img2img", "infill":
	default:
		return RequestClass{}, errors.New("action is not allowed")
	}

	wNode, hNode := params.Get("width"), params.Get("height")
	if !wNode.Exists() || !hNode.Exists() || wNode.Type != gjson.Number || hNode.Type != gjson.Number {
		return RequestClass{}, errors.New("parameters.width and parameters.height must be integers")
	}
	w, h := wNode.Int(), hNode.Int()
	if float64(w) != wNode.Float() || float64(h) != hNode.Float() || w <= 0 || h <= 0 || w > 1<<16 || h > 1<<16 {
		return RequestClass{}, errors.New("parameters.width and parameters.height are out of range")
	}
	class.Width = w
	class.Height = h
	class.Pixels = w * h

	if stepsNode := params.Get("steps"); stepsNode.Exists() && stepsNode.Type != gjson.Null {
		if stepsNode.Type != gjson.Number {
			return RequestClass{}, errors.New("parameters.steps must be an integer")
		}
		s := stepsNode.Int()
		if float64(s) != stepsNode.Float() || s < MinPolicySteps || s > MaxPolicySteps {
			return RequestClass{}, errors.New("parameters.steps is out of range")
		}
		class.Steps = int(s)
	}

	if samplesNode := params.Get("n_samples"); samplesNode.Exists() && samplesNode.Type != gjson.Null {
		if samplesNode.Type != gjson.Number {
			return RequestClass{}, errors.New("parameters.n_samples must be an integer")
		}
		n := samplesNode.Int()
		if float64(n) != samplesNode.Float() || n < 1 || n > dto.MaxImageN {
			return RequestClass{}, errors.New("parameters.n_samples is out of range")
		}
		class.Samples = int(n)
	}

	class.UpscaledEnhance = params.Get("upscaled_enhance").Bool()
	class.HasImg2Img = class.Action == "img2img" ||
		class.Action == "infill" ||
		hasNonEmptyNode(params.Get("image")) ||
		hasNonEmptyNode(params.Get("image_cache_secret_key")) ||
		hasNonEmptyNode(params.Get("mask")) ||
		hasNonEmptyNode(params.Get("mask_cache_secret_key")) ||
		hasNonEmptyNode(root.Get("image")) ||
		hasNonEmptyNode(root.Get("mask")) ||
		hasNonEmptyNode(params.Get("inpaintImg2ImgStrength")) ||
		class.UpscaledEnhance
	class.HasReferences, class.ReferenceCount = countReferenceSignals(root, params)

	if class.IsV5 ||
		!class.IsKnownFreeOpusFamily ||
		class.Pixels > OpusFreeAreaMax ||
		class.Steps > MaxFreeSteps ||
		class.Samples > 1 ||
		class.HasImg2Img ||
		class.HasReferences {
		class.RequiresAnlas = true
	}
	class.EstimatedMaxAnlas = EstimateMaxAnlasCost(class)
	return class, nil
}

// EstimateMaxAnlasCost returns a conservative upper bound of Anlas points a
// request may spend so reserve_anlas and allow_purchased_anlas=false cannot
// be blown past by a single large request. Calibrate against live NovelAI
// billing before enabling allow_anlas=true for the community pool.
func EstimateMaxAnlasCost(req RequestClass) int {
	buffer := max(common.GetEnvOrDefault(EnvMinAnlasBuffer, 0), 0)
	switch req.Endpoint {
	case "encode-vibe":
		return 2 + buffer
	case "upscale":
		return 15 + buffer
	}

	pixels := max(req.Pixels, int64(512*512))
	steps := max(req.Steps, 1)
	samples := max(req.Samples, 1)
	// Conservative pixel-step envelope calibrated above standard 1024x1024@28
	// single-image generation so large canvases/high steps reserve safely.
	areaFactor := float64(pixels) / float64(1024*1024)
	stepFactor := float64(steps) / float64(28)
	perImage := max(math.Ceil(20*areaFactor*stepFactor), 1)
	if req.HasImg2Img || req.UpscaledEnhance {
		perImage = math.Ceil(perImage * 1.25)
	}
	if req.IsV5 {
		perImage = math.Ceil(perImage * 1.35)
	}
	refOverhead := float64(req.ReferenceCount) * 4
	total := math.Ceil(perImage*float64(samples)) + refOverhead
	if math.IsNaN(total) || math.IsInf(total, 0) || total > float64(MaxAnlasBudget) {
		return MaxAnlasBudget
	}
	return common.QuotaRound(total) + buffer
}

func effectiveDailyCounters(k *model.NovelAIContributedKey, now time.Time) (pctUsed float64, anlasUsed, imgUsed, reqUsed int) {
	if k.DailyResetDay != model.PoolDayKey(now) {
		return 0, 0, 0, 0
	}
	return k.DailyUsagePercentUsed, k.DailyAnlasUsed, k.DailyImageUsed, k.DailyRequestUsed
}

// EffectiveRequiresAnlas determines whether a request will spend Anlas on a
// specific contributor key, including non-Opus or inactive subscriptions.
func EffectiveRequiresAnlas(k *model.NovelAIContributedKey, req RequestClass) bool {
	if req.Endpoint == "upscale" || req.Endpoint == "encode-vibe" {
		return true
	}
	if k == nil || k.UpstreamTier == nil || *k.UpstreamTier < 3 || k.UpstreamActive == nil || !*k.UpstreamActive {
		return true
	}
	return req.RequiresAnlas
}

// MatchesPolicy evaluates whether key k is allowed to serve req at time now.
func MatchesPolicy(k *model.NovelAIContributedKey, req RequestClass, now time.Time) (bool, string) {
	if k == nil || k.Status != model.NovelAIContributionStatusActive {
		return false, "inactive"
	}
	if k.CooldownUntil > now.Unix() {
		return false, "cooldown"
	}
	if k.PendingReconcile {
		return false, "pending_reconcile"
	}

	dailyPctUsed, dailyAnlasUsed, dailyImgUsed, dailyReqUsed := effectiveDailyCounters(k, now)
	if k.DailyRequestCap > 0 && dailyReqUsed+1 > k.DailyRequestCap {
		return false, "daily_request_cap"
	}
	images := max(req.Samples, 1)
	if req.Endpoint == "encode-vibe" {
		images = 0
	}
	if k.DailyImageCap > 0 && dailyImgUsed+images > k.DailyImageCap {
		return false, "daily_image_cap"
	}

	switch req.Endpoint {
	case "upscale":
		if !k.AllowUpscale {
			return false, "upscale_disabled"
		}
	case "encode-vibe":
		if !k.AllowEncodeVibe {
			return false, "encode_vibe_disabled"
		}
	default:
		if k.MaxPixels > 0 && req.Pixels > int64(k.MaxPixels) {
			return false, "max_pixels"
		}
		if k.MaxSteps > 0 && req.Steps > k.MaxSteps {
			return false, "max_steps"
		}
		if k.MaxSamples > 0 && req.Samples > k.MaxSamples {
			return false, "max_samples"
		}
	}

	if req.IsV5 && !k.AllowV5 {
		return false, "v5_disabled"
	}
	if req.HasImg2Img && !k.AllowImg2Img {
		return false, "img2img_disabled"
	}
	if req.HasReferences && !k.AllowReferences {
		return false, "references_disabled"
	}

	// Rolling Opus / V5 percentage quota gate.
	needsUsageQuota := req.IsV5
	if needsUsageQuota {
		if !k.AllowUsageQuota {
			return false, "usage_quota_disabled"
		}
		if k.UpstreamIsNegative != nil && *k.UpstreamIsNegative {
			return false, "usage_quota_negative"
		}
		if k.UpstreamUsagePercent == nil {
			return false, "usage_snapshot_missing"
		}
		if *k.UpstreamUsagePercent <= k.ReserveUsagePercent {
			return false, "reserve_usage_percent"
		}
		if !k.ShareAllUsage && k.UsedUsagePercent >= k.AllocatedUsagePercent {
			return false, "allocated_usage_exhausted"
		}
		if k.DailyUsagePercentCap > 0 && dailyPctUsed >= k.DailyUsagePercentCap {
			return false, "daily_usage_cap"
		}
	}

	// Anlas points gate with conservative worst-case upper bound check.
	if EffectiveRequiresAnlas(k, req) {
		if !k.AllowAnlas {
			// V5 Opus generations primarily draw rolling usage.percent when
			// within standard Opus bounds; non-Opus accounts, upscale,
			// encode-vibe, high steps, multi-sample, large canvas, img2img,
			// and references require Anlas explicitly.
			isV5OpusOnly := req.IsV5 &&
				k.UpstreamTier != nil && *k.UpstreamTier >= 3 &&
				k.UpstreamActive != nil && *k.UpstreamActive &&
				!req.HasImg2Img && !req.HasReferences &&
				req.Endpoint != "upscale" && req.Endpoint != "encode-vibe" &&
				req.Pixels <= OpusFreeAreaMax && req.Steps <= MaxFreeSteps && req.Samples <= 1
			if !isV5OpusOnly {
				return false, "anlas_disabled"
			}
			return true, ""
		}

		cost := req.EstimatedMaxAnlas
		if cost <= 0 {
			cost = EstimateMaxAnlasCost(req)
		}
		if k.AllocatedAnlas > 0 && k.AllocatedAnlas-k.UsedAnlas < cost {
			return false, "allocated_anlas_exhausted"
		}
		if k.DailyAnlasCap > 0 && k.DailyAnlasCap-dailyAnlasUsed < cost {
			return false, "daily_anlas_cap"
		}
		if k.UpstreamFixedAnlas == nil {
			return false, "anlas_snapshot_missing"
		}
		fixed := max(*k.UpstreamFixedAnlas, 0)
		purchased := 0
		if k.UpstreamPurchasedAnlas != nil {
			purchased = max(*k.UpstreamPurchasedAnlas, 0)
		}
		if !k.AllowPurchasedAnlas {
			if fixed-k.ReserveAnlas < cost {
				return false, "reserve_fixed_anlas"
			}
		} else {
			if fixed+purchased-k.ReserveAnlas < cost {
				return false, "reserve_anlas"
			}
		}
	}

	return true, ""
}

func validatePercent(val float64, field string) error {
	if math.IsNaN(val) || math.IsInf(val, 0) || val < 0 || val > 100 {
		return errors.New(field + " must be between 0 and 100")
	}
	return nil
}

// DefaultNovelAIContributedPolicy initializes safe default bounds for a new contribution.
func DefaultNovelAIContributedPolicy() model.NovelAIContributedKey {
	return model.NovelAIContributedKey{
		Status:                model.NovelAIContributionStatusActive,
		ShowInList:            true,
		AllowUsageQuota:       true,
		ShareAllUsage:         true,
		AllocatedUsagePercent: 100,
		ReserveUsagePercent:   10,
		AllowAnlas:            false,
		AllowPurchasedAnlas:   false,
		AllocatedAnlas:        0,
		ReserveAnlas:          0,
		AllowV5:               true,
		AllowImg2Img:          false,
		AllowReferences:       false,
		AllowUpscale:          false,
		AllowEncodeVibe:       false,
		MaxPixels:             DefaultMaxPixels,
		MaxSteps:              MaxFreeSteps,
		MaxSamples:            1,
	}
}

// ApplyPolicyInput validates and applies PolicyInput to k in place.
func ApplyPolicyInput(k *model.NovelAIContributedKey, in PolicyInput) error {
	if in.ShowInList != nil {
		k.ShowInList = *in.ShowInList
	}
	if in.Note != nil {
		note := strings.TrimSpace(*in.Note)
		if len([]rune(note)) > MaxNoteRunes {
			return errors.New("note must be at most " + strconv.Itoa(MaxNoteRunes) + " characters")
		}
		k.Note = note
	}
	if in.Status != nil {
		switch strings.ToLower(strings.TrimSpace(*in.Status)) {
		case model.NovelAIContributionStatusActive:
			if k.Status == model.NovelAIContributionStatusPaused {
				k.Status = model.NovelAIContributionStatusActive
			}
		case model.NovelAIContributionStatusPaused:
			if k.Status == model.NovelAIContributionStatusActive || k.Status == model.NovelAIContributionStatusExhausted {
				k.Status = model.NovelAIContributionStatusPaused
			}
		default:
			return errors.New("status must be active or paused")
		}
	}
	if in.AllowUsageQuota != nil {
		k.AllowUsageQuota = *in.AllowUsageQuota
	}
	if in.ShareAllUsage != nil {
		k.ShareAllUsage = *in.ShareAllUsage
	}
	if in.AllocatedUsagePercent != nil {
		if err := validatePercent(*in.AllocatedUsagePercent, "allocated_usage_percent"); err != nil {
			return err
		}
		k.AllocatedUsagePercent = *in.AllocatedUsagePercent
	}
	if in.ReserveUsagePercent != nil {
		if err := validatePercent(*in.ReserveUsagePercent, "reserve_usage_percent"); err != nil {
			return err
		}
		k.ReserveUsagePercent = *in.ReserveUsagePercent
	}
	if in.DailyUsagePercentCap != nil {
		if err := validatePercent(*in.DailyUsagePercentCap, "daily_usage_percent_cap"); err != nil {
			return err
		}
		k.DailyUsagePercentCap = *in.DailyUsagePercentCap
	}
	if in.AllowAnlas != nil {
		k.AllowAnlas = *in.AllowAnlas
	}
	if in.AllowPurchasedAnlas != nil {
		k.AllowPurchasedAnlas = *in.AllowPurchasedAnlas
	}
	if in.AllocatedAnlas != nil {
		if *in.AllocatedAnlas < 0 || *in.AllocatedAnlas > MaxAnlasBudget {
			return errors.New("allocated_anlas is out of range")
		}
		k.AllocatedAnlas = *in.AllocatedAnlas
	}
	if in.ReserveAnlas != nil {
		if *in.ReserveAnlas < 0 || *in.ReserveAnlas > MaxAnlasBudget {
			return errors.New("reserve_anlas is out of range")
		}
		k.ReserveAnlas = *in.ReserveAnlas
	}
	if in.DailyAnlasCap != nil {
		if *in.DailyAnlasCap < 0 || *in.DailyAnlasCap > MaxAnlasBudget {
			return errors.New("daily_anlas_cap is out of range")
		}
		k.DailyAnlasCap = *in.DailyAnlasCap
	}
	if in.DailyImageCap != nil {
		if *in.DailyImageCap < 0 || *in.DailyImageCap > MaxDailyImages {
			return errors.New("daily_image_cap is out of range")
		}
		k.DailyImageCap = *in.DailyImageCap
	}
	if in.DailyRequestCap != nil {
		if *in.DailyRequestCap < 0 || *in.DailyRequestCap > MaxDailyRequests {
			return errors.New("daily_request_cap is out of range")
		}
		k.DailyRequestCap = *in.DailyRequestCap
	}
	if in.AllowV5 != nil {
		k.AllowV5 = *in.AllowV5
	}
	if in.AllowImg2Img != nil {
		k.AllowImg2Img = *in.AllowImg2Img
	}
	if in.AllowReferences != nil {
		k.AllowReferences = *in.AllowReferences
	}
	if in.AllowUpscale != nil {
		k.AllowUpscale = *in.AllowUpscale
	}
	if in.AllowEncodeVibe != nil {
		k.AllowEncodeVibe = *in.AllowEncodeVibe
	}
	if in.MaxPixels != nil {
		if *in.MaxPixels < MinPolicyPixels || *in.MaxPixels > MaxPolicyPixels {
			return errors.New("max_pixels is out of range")
		}
		k.MaxPixels = *in.MaxPixels
	}
	if in.MaxSteps != nil {
		if *in.MaxSteps < MinPolicySteps || *in.MaxSteps > MaxPolicySteps {
			return errors.New("max_steps is out of range")
		}
		k.MaxSteps = *in.MaxSteps
	}
	if in.MaxSamples != nil {
		if *in.MaxSamples < 1 || *in.MaxSamples > dto.MaxImageN {
			return errors.New("max_samples is out of range")
		}
		k.MaxSamples = *in.MaxSamples
	}

	// Enforce coupled safety invariants server-side.
	if !k.AllowUsageQuota {
		k.AllowV5 = false
	}
	if !k.AllowAnlas {
		k.AllowPurchasedAnlas = false
		k.AllowUpscale = false
		k.AllowEncodeVibe = false
		k.AllowImg2Img = false
		k.AllowReferences = false
		k.AllocatedAnlas = 0
		k.DailyAnlasCap = 0
		if k.MaxSteps > MaxFreeSteps {
			k.MaxSteps = MaxFreeSteps
		}
		if k.MaxSamples > 1 {
			k.MaxSamples = 1
		}
	}
	return nil
}

// ApplyOfficialPolicyInput validates and applies PolicyInput to an official
// NovelAI public pool policy using the exact same rules as community keys.
func ApplyOfficialPolicyInput(base model.NovelAIPoolPolicy, in PolicyInput) (model.NovelAIPoolPolicy, error) {
	view := base.ToContributedView()
	if err := ApplyPolicyInput(&view, in); err != nil {
		return base, err
	}
	return model.NovelAIPoolPolicy{
		ShowInList:            view.ShowInList,
		Note:                  view.Note,
		AllowUsageQuota:       view.AllowUsageQuota,
		ShareAllUsage:         view.ShareAllUsage,
		AllocatedUsagePercent: view.AllocatedUsagePercent,
		ReserveUsagePercent:   view.ReserveUsagePercent,
		AllowAnlas:            view.AllowAnlas,
		AllowPurchasedAnlas:   view.AllowPurchasedAnlas,
		AllocatedAnlas:        view.AllocatedAnlas,
		ReserveAnlas:          view.ReserveAnlas,
		DailyUsagePercentCap:  view.DailyUsagePercentCap,
		DailyAnlasCap:         view.DailyAnlasCap,
		DailyImageCap:         view.DailyImageCap,
		DailyRequestCap:       view.DailyRequestCap,
		AllowV5:               view.AllowV5,
		AllowImg2Img:          view.AllowImg2Img,
		AllowReferences:       view.AllowReferences,
		AllowUpscale:          view.AllowUpscale,
		AllowEncodeVibe:       view.AllowEncodeVibe,
		MaxPixels:             view.MaxPixels,
		MaxSteps:              view.MaxSteps,
		MaxSamples:            view.MaxSamples,
	}, nil
}
