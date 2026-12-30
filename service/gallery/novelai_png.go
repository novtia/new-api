package gallery

import (
	"bytes"
	"encoding/binary"
	"errors"
	"fmt"
	"hash/crc32"
	"image"
	"image/png"
	"path/filepath"
	"strconv"
	"strings"
	"unicode/utf16"

	"github.com/QuantumNous/new-api/common"
)

const maxNovelAIEncodePixels = 25_000_000

var ErrUnsupportedNovelAIConvert = errors.New("image format cannot be converted to NovelAI PNG")

type novelAIExportCharCenter struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
}

type novelAIExportCharCaption struct {
	CharCaption string                    `json:"char_caption"`
	Centers     []novelAIExportCharCenter `json:"centers"`
}

type novelAIExportV4Prompt struct {
	Caption struct {
		BaseCaption  string                     `json:"base_caption"`
		CharCaptions []novelAIExportCharCaption `json:"char_captions"`
	} `json:"caption"`
	UseCoords bool `json:"use_coords"`
	UseOrder  bool `json:"use_order"`
}

type novelAIExportV4Negative struct {
	Caption struct {
		BaseCaption  string                     `json:"base_caption"`
		CharCaptions []novelAIExportCharCaption `json:"char_captions"`
	} `json:"caption"`
	LegacyUC bool `json:"legacy_uc"`
}

type novelAIExportComment struct {
	Prompt           string                   `json:"prompt"`
	Steps            *int                     `json:"steps,omitempty"`
	Height           int                      `json:"height,omitempty"`
	Width            int                      `json:"width,omitempty"`
	Scale            *float64                 `json:"scale,omitempty"`
	UncondScale      float64                  `json:"uncond_scale"`
	CfgRescale       *float64                 `json:"cfg_rescale,omitempty"`
	Seed             any                      `json:"seed,omitempty"`
	NSamples         int                      `json:"n_samples"`
	NoiseSchedule    string                   `json:"noise_schedule,omitempty"`
	Sampler          string                   `json:"sampler,omitempty"`
	UC               string                   `json:"uc"`
	V4Prompt         *novelAIExportV4Prompt   `json:"v4_prompt,omitempty"`
	V4NegativePrompt *novelAIExportV4Negative `json:"v4_negative_prompt,omitempty"`
}

// HasStandardNovelAIPNGChunks reports whether data is already a PNG containing
// standard NovelAI tEXt/iTXt chunks recognized by novelai.net (which checks
// Software.includes("NovelAI"), Source, Description, and Comment).
func HasStandardNovelAIPNGChunks(data []byte) bool {
	if !bytes.HasPrefix(data, pngSignature) {
		return false
	}
	texts := parsePNGTextChunks(data)
	_, hasDesc := texts["Description"]
	return hasDesc &&
		strings.Contains(texts["Software"], "NovelAI") &&
		strings.TrimSpace(texts["Source"]) != "" &&
		strings.TrimSpace(texts["Comment"]) != ""
}

// ReplaceExtensionWithPNG swaps a filename extension to .png while preserving the base name.
func ReplaceExtensionWithPNG(filename string) string {
	trimmed := strings.TrimSpace(filename)
	if trimmed == "" {
		return "artwork.png"
	}
	ext := filepath.Ext(trimmed)
	base := strings.TrimSuffix(trimmed, ext)
	if base == "" {
		base = "artwork"
	}
	return base + ".png"
}

func novelAISourceLabel(modelName string) string {
	lower := strings.ToLower(strings.TrimSpace(modelName))
	switch {
	case strings.Contains(lower, "4-5"), strings.Contains(lower, "4.5"):
		return "NovelAI Diffusion V4.5"
	case strings.Contains(lower, "4"):
		return "NovelAI Diffusion V4"
	case strings.Contains(lower, "3"):
		return "NovelAI Diffusion V3"
	default:
		return "NovelAI Diffusion V5"
	}
}

func parseCharacterCenter(pos string) (x, y float64, explicit bool) {
	left, right, ok := strings.Cut(strings.TrimSpace(pos), ",")
	if !ok {
		return 0.5, 0.5, false
	}
	px, errX := strconv.ParseFloat(strings.TrimSpace(left), 64)
	py, errY := strconv.ParseFloat(strings.TrimSpace(right), 64)
	if errX != nil || errY != nil {
		return 0.5, 0.5, false
	}
	px = max(0, min(1, px))
	py = max(0, min(1, py))
	return px, py, px != 0.5 || py != 0.5
}

func isASCII(s string) bool {
	for i := range len(s) {
		if s[i] >= 0x80 {
			return false
		}
	}
	return true
}

func escapeJSONNonASCII(data []byte) string {
	var b strings.Builder
	b.Grow(len(data))
	for _, r := range string(data) {
		if r < 0x80 {
			b.WriteRune(r)
			continue
		}
		if r <= 0xFFFF {
			fmt.Fprintf(&b, `\u%04x`, r)
			continue
		}
		hi, lo := utf16.EncodeRune(r)
		fmt.Fprintf(&b, `\u%04x\u%04x`, hi, lo)
	}
	return b.String()
}

func writePNGChunk(out *bytes.Buffer, chunkType string, payload []byte) {
	var lenBuf [4]byte
	binary.BigEndian.PutUint32(lenBuf[:], uint32(len(payload)))
	out.Write(lenBuf[:])
	out.WriteString(chunkType)
	out.Write(payload)
	h := crc32.NewIEEE()
	_, _ = h.Write([]byte(chunkType))
	_, _ = h.Write(payload)
	var crcBuf [4]byte
	binary.BigEndian.PutUint32(crcBuf[:], h.Sum32())
	out.Write(crcBuf[:])
}

func buildNovelAICommentJSON(meta ParsedMetadata, width, height int) (string, error) {
	comment := novelAIExportComment{
		Prompt:        meta.Prompt,
		Steps:         meta.Steps,
		Height:        height,
		Width:         width,
		Scale:         meta.Scale,
		UncondScale:   1,
		CfgRescale:    meta.CfgRescale,
		NSamples:      1,
		NoiseSchedule: meta.NoiseSchedule,
		Sampler:       meta.Sampler,
		UC:            meta.Undesired,
	}
	if seedRaw := strings.TrimSpace(meta.Seed); seedRaw != "" {
		if seedNum, err := strconv.ParseUint(seedRaw, 10, 64); err == nil {
			comment.Seed = seedNum
		} else {
			comment.Seed = seedRaw
		}
	}

	isV3 := strings.Contains(strings.ToLower(meta.Model), "diffusion-3")
	if !isV3 || len(meta.Characters) > 0 {
		v4Pos := &novelAIExportV4Prompt{UseOrder: true}
		v4Pos.Caption.BaseCaption = meta.Prompt
		v4Neg := &novelAIExportV4Negative{}
		v4Neg.Caption.BaseCaption = meta.Undesired
		useCoords := false
		for _, ch := range meta.Characters {
			prompt := strings.TrimSpace(ch.Prompt)
			if prompt == "" {
				continue
			}
			x, y, explicit := parseCharacterCenter(ch.Pos)
			if explicit {
				useCoords = true
			}
			centers := []novelAIExportCharCenter{{X: x, Y: y}}
			v4Pos.Caption.CharCaptions = append(v4Pos.Caption.CharCaptions, novelAIExportCharCaption{
				CharCaption: prompt,
				Centers:     centers,
			})
			v4Neg.Caption.CharCaptions = append(v4Neg.Caption.CharCaptions, novelAIExportCharCaption{
				CharCaption: "",
				Centers:     centers,
			})
		}
		v4Pos.UseCoords = useCoords
		if v4Pos.Caption.CharCaptions == nil {
			v4Pos.Caption.CharCaptions = []novelAIExportCharCaption{}
		}
		if v4Neg.Caption.CharCaptions == nil {
			v4Neg.Caption.CharCaptions = []novelAIExportCharCaption{}
		}
		comment.V4Prompt = v4Pos
		comment.V4NegativePrompt = v4Neg
	}

	raw, err := common.Marshal(comment)
	if err != nil {
		return "", err
	}
	return escapeJSONNonASCII(raw), nil
}

func injectPNGMetadataChunks(pngBytes []byte, entries [][2]string) ([]byte, error) {
	if len(pngBytes) < 24 || !bytes.HasPrefix(pngBytes, pngSignature) {
		return nil, ErrUnsupportedNovelAIConvert
	}
	var out bytes.Buffer
	out.Grow(len(pngBytes) + 1024)
	out.Write(pngSignature)

	off := len(pngSignature)
	for off+12 <= len(pngBytes) {
		chunkLen := int(binary.BigEndian.Uint32(pngBytes[off : off+4]))
		chunkType := string(pngBytes[off+4 : off+8])
		end := off + 12 + chunkLen
		if chunkLen < 0 || end > len(pngBytes) {
			return nil, ErrUnsupportedNovelAIConvert
		}
		if chunkType == "IEND" {
			for _, entry := range entries {
				key, val := entry[0], entry[1]
				if isASCII(val) {
					payload := make([]byte, 0, len(key)+1+len(val))
					payload = append(payload, key...)
					payload = append(payload, 0)
					payload = append(payload, val...)
					writePNGChunk(&out, "tEXt", payload)
				} else {
					payload := make([]byte, 0, len(key)+5+len(val))
					payload = append(payload, key...)
					payload = append(payload, 0, 0, 0, 0, 0)
					payload = append(payload, val...)
					writePNGChunk(&out, "iTXt", payload)
				}
			}
			out.Write(pngBytes[off:end])
			return out.Bytes(), nil
		}
		if chunkType != "tEXt" && chunkType != "iTXt" && chunkType != "zTXt" && chunkType != "eXIf" {
			out.Write(pngBytes[off:end])
		}
		off = end
	}
	return nil, ErrUnsupportedNovelAIConvert
}

// EncodeNormalizedPNG ensures non-GIF images are stored as PNG. When meta.HasMetadata
// is true, it writes canonical official NovelAI tEXt/iTXt chunks.
func EncodeNormalizedPNG(data []byte, width, height int, meta ParsedMetadata) ([]byte, error) {
	if meta.HasMetadata {
		return EncodeOfficialNovelAIPNG(data, width, height, meta)
	}
	if bytes.HasPrefix(data, pngSignature) {
		return data, nil
	}
	cfg, format, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil {
		return nil, err
	}
	if format == "gif" || cfg.Width <= 0 || cfg.Height <= 0 || int64(cfg.Width)*int64(cfg.Height) > maxNovelAIEncodePixels {
		return nil, ErrUnsupportedNovelAIConvert
	}
	img, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return nil, err
	}
	var buf bytes.Buffer
	enc := png.Encoder{CompressionLevel: png.DefaultCompression}
	if err := enc.Encode(&buf, img); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// EncodeOfficialNovelAIPNG returns a PNG with standard NovelAI tEXt/iTXt chunks
// (Title, Description, Software, Source, Comment). Existing PNGs keep their
// pixel stream untouched; WebP/JPEG inputs are decoded and encoded losslessly to PNG.
func EncodeOfficialNovelAIPNG(data []byte, width, height int, meta ParsedMetadata) ([]byte, error) {
	if !meta.HasMetadata {
		return nil, ErrUnsupportedNovelAIConvert
	}
	var pngBytes []byte
	if bytes.HasPrefix(data, pngSignature) {
		pngBytes = data
		if width <= 0 || height <= 0 {
			if cfg, _, err := image.DecodeConfig(bytes.NewReader(data)); err == nil {
				width, height = cfg.Width, cfg.Height
			}
		}
	} else {
		cfg, format, err := image.DecodeConfig(bytes.NewReader(data))
		if err != nil {
			return nil, err
		}
		if format == "gif" || cfg.Width <= 0 || cfg.Height <= 0 || int64(cfg.Width)*int64(cfg.Height) > maxNovelAIEncodePixels {
			return nil, ErrUnsupportedNovelAIConvert
		}
		img, _, err := image.Decode(bytes.NewReader(data))
		if err != nil {
			return nil, err
		}
		var buf bytes.Buffer
		enc := png.Encoder{CompressionLevel: png.DefaultCompression}
		if err := enc.Encode(&buf, img); err != nil {
			return nil, err
		}
		pngBytes = buf.Bytes()
		width, height = cfg.Width, cfg.Height
	}

	commentJSON, err := buildNovelAICommentJSON(meta, width, height)
	if err != nil {
		return nil, err
	}
	entries := [][2]string{
		{"Title", "AI generated image"},
		{"Description", meta.Prompt},
		{"Software", "NovelAI"},
		{"Source", novelAISourceLabel(meta.Model)},
		{"Comment", commentJSON},
	}
	return injectPNGMetadataChunks(pngBytes, entries)
}
