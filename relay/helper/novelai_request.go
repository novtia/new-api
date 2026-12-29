package helper

import (
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/relaykit/dto"

	"github.com/gin-gonic/gin"
	"github.com/tidwall/gjson"
)

// novelAILimits bounds a NovelAI native image request. Defaults allow full
// Anlas/points-capable generation (up to 2048x2048, 50 steps, 4 samples), and
// operators can tighten them via env vars (e.g., to Opus free-tier bounds).
type novelAILimits struct {
	maxPixels  int
	maxSteps   int
	maxSamples int
	actions    []string
}

// defaultNovelAIPublicMaxPixels limits public-pool keys (both parent pool keys
// and claimed visitor keys) to the 832x1216 pixel area budget so they stay
// within free-tier resolution bounds.
const defaultNovelAIPublicMaxPixels = 832 * 1216

func loadNovelAILimits() novelAILimits {
	limits := novelAILimits{
		maxPixels:  common.GetEnvOrDefault("NOVELAI_MAX_PIXELS", 2048*2048),
		maxSteps:   common.GetEnvOrDefault("NOVELAI_MAX_STEPS", 50),
		maxSamples: min(common.GetEnvOrDefault("NOVELAI_MAX_SAMPLES", 4), dto.MaxImageN),
	}
	for action := range strings.SplitSeq(common.GetEnvOrDefaultString("NOVELAI_ALLOWED_ACTIONS", "generate,img2img,infill"), ",") {
		limits.actions = append(limits.actions, strings.TrimSpace(action))
	}
	return limits
}

// GetAndValidateNovelAIRequest parses a NovelAI native image request
// (/ai/generate-image, /ai/generate-image-stream, /ai/upscale, and
// /ai/encode-vibe) into the image request that drives routing, billing and
// pool accounting. The original body is what reaches the upstream; this view
// only carries the fields those need.
func GetAndValidateNovelAIRequest(c *gin.Context) (*dto.ImageRequest, error) {
	storage, err := common.GetBodyStorage(c)
	if err != nil {
		return nil, err
	}
	body, err := storage.Bytes()
	if err != nil {
		return nil, err
	}
	if !gjson.ValidBytes(body) {
		return nil, errors.New("request body is not valid JSON")
	}

	model := strings.TrimSpace(gjson.GetBytes(body, "model").String())
	if model == "" {
		return nil, errors.New("model is required")
	}
	path, _, _ := strings.Cut(c.Request.URL.Path, "?")
	if strings.HasSuffix(path, "/upscale") {
		if !common.GetEnvOrDefaultBool("NOVELAI_ALLOW_UPSCALE", true) {
			return nil, errors.New("upscale is not allowed")
		}
		image := gjson.GetBytes(body, "image")
		if image.Type != gjson.String || strings.TrimSpace(image.String()) == "" {
			return nil, errors.New("image is required")
		}
		return &dto.ImageRequest{
			Model: model,
			N:     common.GetPointer(uint(1)),
			Size:  "upscale",
		}, nil
	}
	if strings.HasSuffix(path, "/encode-vibe") {
		if !common.GetEnvOrDefaultBool("NOVELAI_ALLOW_ENCODE_VIBE", true) {
			return nil, errors.New("encode-vibe is not allowed")
		}
		image := gjson.GetBytes(body, "image")
		if image.Type != gjson.String || strings.TrimSpace(image.String()) == "" {
			return nil, errors.New("image is required")
		}
		if infoExtracted := gjson.GetBytes(body, "information_extracted"); infoExtracted.Exists() {
			val := infoExtracted.Float()
			if infoExtracted.Type != gjson.Number || val < 0 || val > 1 {
				return nil, errors.New("information_extracted must be a number between 0 and 1")
			}
		}
		return &dto.ImageRequest{
			Model: model,
			N:     common.GetPointer(uint(1)),
			Size:  "encode-vibe",
		}, nil
	}
	parameters := gjson.GetBytes(body, "parameters")
	if !parameters.IsObject() {
		return nil, errors.New("parameters is required")
	}

	limits := loadNovelAILimits()
	isPublicPool := common.GetContextKeyBool(c, constant.ContextKeyTokenIsPublicPool)
	if isPublicPool {
		publicMax := common.GetEnvOrDefault("NOVELAI_PUBLIC_POOL_MAX_PIXELS", defaultNovelAIPublicMaxPixels)
		if publicMax > 0 && publicMax < limits.maxPixels {
			limits.maxPixels = publicMax
		}
	}
	action := strings.TrimSpace(gjson.GetBytes(body, "action").String())
	if action == "" {
		action = "generate"
	}
	if !slices.Contains(limits.actions, action) {
		return nil, fmt.Errorf("action %q is not allowed", action)
	}

	width, height := parameters.Get("width"), parameters.Get("height")
	if !width.Exists() || !height.Exists() || float64(width.Int()) != width.Float() || float64(height.Int()) != height.Float() {
		return nil, errors.New("parameters.width and parameters.height must be integers")
	}
	if width.Int() <= 0 || height.Int() <= 0 || width.Int() > 1<<16 || height.Int() > 1<<16 || width.Int()*height.Int() > int64(limits.maxPixels) {
		if isPublicPool {
			return nil, fmt.Errorf("public key image area must not exceed %d pixels (832x1216 range)", limits.maxPixels)
		}
		return nil, fmt.Errorf("image area must not exceed %d pixels", limits.maxPixels)
	}

	if steps := parameters.Get("steps"); steps.Exists() && (steps.Int() < 1 || steps.Int() > int64(limits.maxSteps)) {
		return nil, fmt.Errorf("parameters.steps must be between 1 and %d", limits.maxSteps)
	}

	samples := int64(1)
	if node := parameters.Get("n_samples"); node.Exists() {
		samples = node.Int()
		if float64(samples) != node.Float() {
			return nil, errors.New("parameters.n_samples must be an integer")
		}
	}
	if samples < 1 || samples > int64(limits.maxSamples) {
		return nil, fmt.Errorf("parameters.n_samples must be between 1 and %d", limits.maxSamples)
	}

	request := &dto.ImageRequest{
		Model:  model,
		Prompt: gjson.GetBytes(body, "input").String(),
		N:      common.GetPointer(uint(samples)),
		Size:   fmt.Sprintf("%dx%d", width.Int(), height.Int()),
	}
	if strings.HasSuffix(c.Request.URL.Path, "-stream") {
		request.Stream = common.GetPointer(true)
	}
	return request, nil
}
