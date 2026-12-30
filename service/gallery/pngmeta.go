package gallery

import (
	"bytes"
	"compress/gzip"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"io"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode/utf16"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
)

const (
	maxPNGChunkDataBytes   = 1 << 20
	maxMetaTextLen         = 64 << 10
	maxStealthPixels       = 25_000_000
	maxStealthPayloadBytes = 2 << 20
	stealthMagicLen        = 15
)

var (
	pngSignature  = []byte{137, 80, 78, 71, 13, 10, 26, 10}
	artistPattern = regexp.MustCompile(`(?i)artist:([^,:\n}]+)`)
	r18HintRegex  = regexp.MustCompile(`(?i)\b(nsfw|rating:explicit|explicit|r18|r-18)\b`)
	stepsPattern  = regexp.MustCompile(`(?i)Steps:\s*(\d+)`)
	scalePattern  = regexp.MustCompile(`(?i)CFG scale:\s*([0-9.]+)`)
	sampPattern   = regexp.MustCompile(`(?i)Sampler:\s*([^,\n]+)`)
	seedPattern   = regexp.MustCompile(`(?i)Seed:\s*(\d+)`)
	modelPattern  = regexp.MustCompile(`(?i)Model:\s*([^,\n]+)`)
)

type ParsedMetadata struct {
	Model         string
	Steps         *int
	Scale         *float64
	CfgRescale    *float64
	Sampler       string
	NoiseSchedule string
	Seed          string
	Prompt        string
	Undesired     string
	Artists       []string
	Characters    []model.GalleryCharacter
	HasMetadata   bool
	AutoR18Hint   bool
}

func truncateText(s string, maxBytes int) string {
	s = strings.TrimSpace(s)
	if len(s) <= maxBytes {
		return s
	}
	cut := maxBytes
	for cut > 0 && (s[cut]&0xC0) == 0x80 {
		cut--
	}
	return s[:cut]
}

func extractArtists(prompt string) []string {
	matches := artistPattern.FindAllStringSubmatch(prompt, 12)
	if len(matches) == 0 {
		return nil
	}
	var out []string
	for _, m := range matches {
		name := strings.TrimSpace(m[1])
		if name == "" || slices.Contains(out, name) {
			continue
		}
		out = append(out, truncateText(name, 80))
		if len(out) >= 8 {
			break
		}
	}
	return out
}

func DetectR18Hint(prompt, filename string) bool {
	return r18HintRegex.MatchString(prompt + " " + filename)
}

func parsePNGTextChunks(data []byte) map[string]string {
	texts := make(map[string]string)
	if len(data) < 24 || !bytes.HasPrefix(data, pngSignature) {
		return texts
	}
	off := len(pngSignature)
	for off+12 <= len(data) {
		chunkLen := int(binary.BigEndian.Uint32(data[off : off+4]))
		chunkType := string(data[off+4 : off+8])
		start := off + 8
		end := start + chunkLen
		if chunkLen < 0 || end+4 > len(data) {
			break
		}
		if chunkLen <= maxPNGChunkDataBytes {
			chunk := data[start:end]
			switch chunkType {
			case "tEXt":
				if key, val, ok := bytes.Cut(chunk, []byte{0}); ok && len(key) > 0 {
					texts[string(key)] = truncateText(string(val), maxMetaTextLen)
				}
			case "iTXt":
				key, rest, ok := bytes.Cut(chunk, []byte{0})
				if ok && len(key) > 0 && len(rest) >= 2 && rest[0] == 0 {
					// Skip compressionFlag, compressionMethod, languageTag\0, translatedKeyword\0.
					afterMethod := rest[2:]
					if _, afterLang, ok2 := bytes.Cut(afterMethod, []byte{0}); ok2 {
						if _, textVal, ok3 := bytes.Cut(afterLang, []byte{0}); ok3 {
							texts[string(key)] = truncateText(string(textVal), maxMetaTextLen)
						}
					}
				}
			}
		}
		if chunkType == "IEND" {
			break
		}
		off = end + 4
	}
	return texts
}

type novelAIComment struct {
	Prompt        string   `json:"prompt"`
	UC            string   `json:"uc"`
	Steps         *int     `json:"steps"`
	Scale         *float64 `json:"scale"`
	CfgRescale    *float64 `json:"cfg_rescale"`
	Sampler       string   `json:"sampler"`
	NoiseSchedule string   `json:"noise_schedule"`
	Seed          any      `json:"seed"`
	Source        string   `json:"source"`
	Model         string   `json:"model"`
	ModelName     string   `json:"model_name"`
	V4Prompt      *struct {
		Caption struct {
			BaseCaption  string `json:"base_caption"`
			CharCaptions []struct {
				CharCaption string `json:"char_caption"`
				Centers     []struct {
					X float64 `json:"x"`
					Y float64 `json:"y"`
				} `json:"centers"`
			} `json:"char_captions"`
		} `json:"caption"`
	} `json:"v4_prompt"`
	V4NegativePrompt *struct {
		Caption struct {
			BaseCaption string `json:"base_caption"`
		} `json:"caption"`
	} `json:"v4_negative_prompt"`
}

func readPNGDimensions(data []byte) (w, h int, colorType byte, ok bool) {
	if len(data) < 33 || !bytes.HasPrefix(data, pngSignature) {
		return 0, 0, 0, false
	}
	if string(data[12:16]) != "IHDR" {
		return 0, 0, 0, false
	}
	w = int(binary.BigEndian.Uint32(data[16:20]))
	h = int(binary.BigEndian.Uint32(data[20:24]))
	bitDepth := data[24]
	colorType = data[25]
	if w <= 0 || h <= 0 || bitDepth != 8 || int64(w)*int64(h) > maxStealthPixels {
		return 0, 0, 0, false
	}
	return w, h, colorType, true
}

func extractStealthPayload(readBits func(startBit, numBytes int) ([]byte, bool), magic string) ([]byte, bool) {
	header, ok := readBits(0, stealthMagicLen+4)
	if !ok || string(header[:stealthMagicLen]) != magic {
		return nil, false
	}
	bitLen := binary.BigEndian.Uint32(header[stealthMagicLen:])
	if bitLen == 0 || bitLen%8 != 0 {
		return nil, false
	}
	byteLen := int(bitLen / 8)
	if byteLen > maxStealthPayloadBytes {
		return nil, false
	}
	raw, ok := readBits((stealthMagicLen+4)*8, byteLen)
	if !ok {
		return nil, false
	}
	if !strings.HasSuffix(magic, "comp") {
		return raw, true
	}
	zr, err := gzip.NewReader(bytes.NewReader(raw))
	if err != nil {
		return nil, false
	}
	defer zr.Close()
	decompressed, err := io.ReadAll(io.LimitReader(zr, maxStealthPayloadBytes+1))
	if err != nil || len(decompressed) > maxStealthPayloadBytes {
		return nil, false
	}
	return decompressed, true
}

// parsePNGStealthMetadata decodes NovelAI / sd-webui stealth PNG metadata
// embedded in column-major alpha or RGB least-significant bits.
func parsePNGStealthMetadata(data []byte) map[string]string {
	w, h, colorType, ok := readPNGDimensions(data)
	if !ok || (colorType != 6 && colorType != 2) {
		return nil
	}
	img, err := png.Decode(bytes.NewReader(data))
	if err != nil {
		return nil
	}

	var pix []byte
	var stride int
	hasAlpha := false
	switch src := img.(type) {
	case *image.NRGBA:
		pix, stride, hasAlpha = src.Pix, src.Stride, true
	case *image.RGBA:
		pix, stride = src.Pix, src.Stride
	default:
		return nil
	}

	var payload []byte
	if hasAlpha {
		readAlpha := func(startBit, numBytes int) ([]byte, bool) {
			if startBit+numBytes*8 > w*h {
				return nil, false
			}
			out := make([]byte, numBytes)
			for k := range numBytes * 8 {
				idx := startBit + k
				x := idx / h
				y := idx % h
				bit := pix[y*stride+x*4+3] & 1
				out[k>>3] = (out[k>>3] << 1) | bit
			}
			return out, true
		}
		for _, magic := range []string{"stealth_pngcomp", "stealth_pnginfo"} {
			if p, found := extractStealthPayload(readAlpha, magic); found {
				payload = p
				break
			}
		}
	}
	if payload == nil {
		readRGB := func(startBit, numBytes int) ([]byte, bool) {
			if startBit+numBytes*8 > w*h*3 {
				return nil, false
			}
			out := make([]byte, numBytes)
			for k := range numBytes * 8 {
				idx := startBit + k
				pixelIdx := idx / 3
				ch := idx % 3
				x := pixelIdx / h
				y := pixelIdx % h
				bit := pix[y*stride+x*4+ch] & 1
				out[k>>3] = (out[k>>3] << 1) | bit
			}
			return out, true
		}
		for _, magic := range []string{"stealth_rgbcomp", "stealth_rgbinfo"} {
			if p, found := extractStealthPayload(readRGB, magic); found {
				payload = p
				break
			}
		}
	}

	if len(payload) == 0 {
		return nil
	}
	var fields map[string]json.RawMessage
	if err := common.Unmarshal(payload, &fields); err != nil {
		return nil
	}
	texts := make(map[string]string, len(fields))
	for k, rawVal := range fields {
		var s string
		if err := common.Unmarshal(rawVal, &s); err == nil {
			texts[k] = truncateText(s, maxMetaTextLen)
		}
	}
	return texts
}

func extractWebPExif(data []byte) []byte {
	if len(data) < 12 || string(data[0:4]) != "RIFF" || string(data[8:12]) != "WEBP" {
		return nil
	}
	off := 12
	for off+8 <= len(data) {
		chunkID := string(data[off : off+4])
		chunkLen := int(binary.LittleEndian.Uint32(data[off+4 : off+8]))
		start := off + 8
		end := start + chunkLen
		if chunkLen < 0 || end > len(data) {
			break
		}
		if chunkID == "EXIF" && chunkLen <= maxPNGChunkDataBytes {
			return data[start:end]
		}
		off = end + (chunkLen & 1)
	}
	return nil
}

func extractJPEGExif(data []byte) []byte {
	if len(data) < 4 || data[0] != 0xFF || data[1] != 0xD8 {
		return nil
	}
	off := 2
	for off+4 <= len(data) {
		if data[off] != 0xFF {
			break
		}
		marker := data[off+1]
		if marker == 0xDA || marker == 0xD9 {
			break
		}
		segLen := int(binary.BigEndian.Uint16(data[off+2 : off+4]))
		if segLen < 2 || off+2+segLen > len(data) {
			break
		}
		payload := data[off+4 : off+2+segLen]
		if marker == 0xE1 && bytes.HasPrefix(payload, []byte("Exif\x00\x00")) {
			return payload[6:]
		}
		off += 2 + segLen
	}
	return nil
}

func decodeUTF16Bytes(raw []byte, order binary.ByteOrder) string {
	n := len(raw) / 2
	if n == 0 {
		return ""
	}
	u16 := make([]uint16, n)
	for i := range n {
		u16[i] = order.Uint16(raw[i*2 : i*2+2])
	}
	return string(utf16.Decode(u16))
}

func scanExifUserComment(exif []byte, order binary.ByteOrder, ifdOff, depth int) string {
	if depth > 2 || ifdOff < 0 || ifdOff+2 > len(exif) {
		return ""
	}
	entryCount := min(int(order.Uint16(exif[ifdOff:ifdOff+2])), 512)
	for i := range entryCount {
		eoff := ifdOff + 2 + i*12
		if eoff+12 > len(exif) {
			break
		}
		tag := order.Uint16(exif[eoff : eoff+2])
		count := int(order.Uint32(exif[eoff+4 : eoff+8]))
		valOff := int(order.Uint32(exif[eoff+8 : eoff+12]))
		if tag == 0x8769 {
			if sub := scanExifUserComment(exif, order, valOff, depth+1); sub != "" {
				return sub
			}
			continue
		}
		if tag != 0x9286 || count <= 0 || count > maxPNGChunkDataBytes {
			continue
		}
		var raw []byte
		if count <= 4 {
			raw = exif[eoff+8 : eoff+8+count]
		} else {
			if valOff < 0 || valOff+count > len(exif) {
				continue
			}
			raw = exif[valOff : valOff+count]
		}
		var decoded string
		switch {
		case bytes.HasPrefix(raw, []byte("UNICODE\x00")):
			decoded = decodeUTF16Bytes(raw[8:], order)
		case bytes.HasPrefix(raw, []byte("ASCII\x00\x00\x00")):
			decoded = string(raw[8:])
		default:
			decoded = string(raw)
		}
		decoded = strings.TrimRight(decoded, "\x00")
		decoded = strings.TrimSpace(strings.TrimPrefix(decoded, "\uFEFF"))
		if decoded != "" {
			return truncateText(decoded, maxMetaTextLen)
		}
	}
	return ""
}

func parseExifMetadata(data []byte) map[string]string {
	exif := extractWebPExif(data)
	if exif == nil {
		exif = extractJPEGExif(data)
	}
	if len(exif) < 8 {
		return nil
	}
	if bytes.HasPrefix(exif, []byte("Exif\x00\x00")) {
		exif = exif[6:]
	}
	if len(exif) < 8 {
		return nil
	}
	var order binary.ByteOrder
	switch string(exif[:2]) {
	case "II":
		order = binary.LittleEndian
	case "MM":
		order = binary.BigEndian
	default:
		return nil
	}
	if order.Uint16(exif[2:4]) != 42 {
		return nil
	}
	ifdOff := int(order.Uint32(exif[4:8]))
	uc := scanExifUserComment(exif, order, ifdOff, 0)
	if uc == "" {
		return nil
	}
	if strings.HasPrefix(uc, "{") {
		var fields map[string]json.RawMessage
		if err := common.Unmarshal([]byte(uc), &fields); err == nil {
			unwrapped := make(map[string]string, len(fields))
			hasWrapperKey := false
			for k, rawVal := range fields {
				if k == "Comment" || k == "Description" || k == "parameters" || k == "Source" || k == "Software" {
					hasWrapperKey = true
				}
				var s string
				if err := common.Unmarshal(rawVal, &s); err == nil {
					unwrapped[k] = truncateText(s, maxMetaTextLen)
				} else if len(rawVal) > 0 && rawVal[0] == '{' {
					unwrapped[k] = truncateText(string(rawVal), maxMetaTextLen)
				}
			}
			if hasWrapperKey && (unwrapped["Comment"] != "" || unwrapped["Description"] != "" || unwrapped["parameters"] != "") {
				return unwrapped
			}
		}
		return map[string]string{"Comment": uc}
	}
	if strings.Contains(uc, "Steps:") {
		return map[string]string{"parameters": uc}
	}
	return map[string]string{"Description": uc}
}

func inferNovelAIModel(source string) string {
	lower := strings.ToLower(source)
	switch {
	case strings.Contains(lower, "5"):
		return "nai-diffusion-5-full"
	case strings.Contains(lower, "4.5"), strings.Contains(lower, "4-5"):
		return "nai-diffusion-4-5-full"
	case strings.Contains(lower, "4"):
		return "nai-diffusion-4-full"
	case strings.Contains(lower, "3"):
		return "nai-diffusion-3"
	default:
		return "nai-diffusion-5-full"
	}
}

func stringifySeed(v any) string {
	switch s := v.(type) {
	case string:
		return truncateText(s, 64)
	case float64:
		return strconv.FormatInt(int64(s), 10)
	case int64:
		return strconv.FormatInt(s, 10)
	case int:
		return strconv.Itoa(s)
	default:
		return ""
	}
}

func ParseImageMetadata(data []byte, filename string) ParsedMetadata {
	meta := ParsedMetadata{}
	texts := parsePNGTextChunks(data)
	if texts["Comment"] == "" && texts["parameters"] == "" && texts["Description"] == "" {
		if stealth := parsePNGStealthMetadata(data); len(stealth) > 0 {
			texts = stealth
		}
	}
	if texts["Comment"] == "" && texts["parameters"] == "" && texts["Description"] == "" {
		if exifMeta := parseExifMetadata(data); len(exifMeta) > 0 {
			texts = exifMeta
		}
	}
	if len(texts) == 0 {
		meta.AutoR18Hint = DetectR18Hint("", filename)
		return meta
	}

	if rawComment := strings.TrimPrefix(texts["Comment"], "\uFEFF"); rawComment != "" {
		var c novelAIComment
		if err := common.Unmarshal([]byte(rawComment), &c); err == nil {
			prompt := c.Prompt
			if prompt == "" {
				prompt = texts["Description"]
			}
			if prompt == "" && c.V4Prompt != nil {
				prompt = c.V4Prompt.Caption.BaseCaption
			}
			undesired := c.UC
			if undesired == "" && c.V4NegativePrompt != nil {
				undesired = c.V4NegativePrompt.Caption.BaseCaption
			}
			sampler := truncateText(c.Sampler, 64)
			noiseSchedule := truncateText(c.NoiseSchedule, 64)
			seed := stringifySeed(c.Seed)
			var chars []model.GalleryCharacter
			if c.V4Prompt != nil {
				for i, ch := range c.V4Prompt.Caption.CharCaptions {
					if i >= 12 || strings.TrimSpace(ch.CharCaption) == "" {
						continue
					}
					pos := ""
					if len(ch.Centers) > 0 {
						pos = fmt.Sprintf("%.2f, %.2f", ch.Centers[0].X, ch.Centers[0].Y)
					}
					chars = append(chars, model.GalleryCharacter{
						Name:   fmt.Sprintf("Character %d", i+1),
						Pos:    pos,
						Prompt: truncateText(ch.CharCaption, 2048),
					})
				}
			}
			hasFields := strings.TrimSpace(prompt) != "" ||
				strings.TrimSpace(undesired) != "" ||
				c.Steps != nil ||
				c.Scale != nil ||
				sampler != "" ||
				seed != "" ||
				len(chars) > 0
			if hasFields {
				meta.HasMetadata = true
				meta.Prompt = truncateText(prompt, maxMetaTextLen)
				meta.Undesired = truncateText(undesired, maxMetaTextLen)
				meta.Steps = c.Steps
				meta.Scale = c.Scale
				meta.CfgRescale = c.CfgRescale
				meta.Sampler = sampler
				meta.NoiseSchedule = noiseSchedule
				meta.Seed = seed
				meta.Characters = chars
				modelSource := texts["Source"]
				if modelSource == "" {
					modelSource = c.Source
				}
				if modelSource == "" {
					modelSource = c.Model
				}
				if modelSource == "" {
					modelSource = c.ModelName
				}
				meta.Model = inferNovelAIModel(modelSource)
				meta.Artists = extractArtists(meta.Prompt)
				meta.AutoR18Hint = DetectR18Hint(meta.Prompt, filename)
				return meta
			}
		}
	}

	if params := texts["parameters"]; params != "" {
		meta.HasMetadata = true
		beforeNeg, afterNeg, hasNeg := strings.Cut(params, "Negative prompt:")
		meta.Prompt = truncateText(beforeNeg, maxMetaTextLen)
		if hasNeg {
			negPart, settingsPart, _ := strings.Cut(afterNeg, "Steps:")
			meta.Undesired = truncateText(negPart, maxMetaTextLen)
			if settingsPart != "" {
				params = "Steps:" + settingsPart
			}
		}
		if m := stepsPattern.FindStringSubmatch(params); len(m) == 2 {
			if n, err := strconv.Atoi(m[1]); err == nil {
				meta.Steps = &n
			}
		}
		if m := scalePattern.FindStringSubmatch(params); len(m) == 2 {
			if f, err := strconv.ParseFloat(m[1], 64); err == nil {
				meta.Scale = &f
			}
		}
		if m := sampPattern.FindStringSubmatch(params); len(m) == 2 {
			meta.Sampler = truncateText(m[1], 64)
		}
		if m := seedPattern.FindStringSubmatch(params); len(m) == 2 {
			meta.Seed = truncateText(m[1], 64)
		}
		if m := modelPattern.FindStringSubmatch(params); len(m) == 2 {
			meta.Model = truncateText(m[1], 64)
		}
		meta.Artists = extractArtists(meta.Prompt)
		meta.AutoR18Hint = DetectR18Hint(meta.Prompt, filename)
		return meta
	}

	if desc := texts["Description"]; desc != "" {
		meta.HasMetadata = true
		meta.Prompt = truncateText(desc, maxMetaTextLen)
		meta.Artists = extractArtists(meta.Prompt)
	}
	meta.AutoR18Hint = DetectR18Hint(meta.Prompt, filename)
	return meta
}

// StripPNGMetadata removes non-essential textual/metadata chunks (tEXt, iTXt, zTXt, eXIf)
// from a PNG byte stream without re-encoding image pixel data.
func StripPNGMetadata(data []byte) []byte {
	if len(data) < 24 || !bytes.HasPrefix(data, pngSignature) {
		return data
	}
	var out bytes.Buffer
	out.Grow(len(data))
	out.Write(pngSignature)
	off := len(pngSignature)
	for off+12 <= len(data) {
		chunkLen := int(binary.BigEndian.Uint32(data[off : off+4]))
		chunkType := string(data[off+4 : off+8])
		end := off + 12 + chunkLen
		if chunkLen < 0 || end > len(data) {
			return data
		}
		if chunkType != "tEXt" && chunkType != "iTXt" && chunkType != "zTXt" && chunkType != "eXIf" {
			out.Write(data[off:end])
		}
		if chunkType == "IEND" {
			break
		}
		off = end
	}
	return out.Bytes()
}
