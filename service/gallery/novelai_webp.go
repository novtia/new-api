package gallery

import (
	"bytes"
	"encoding/binary"
	"errors"
	"image"
	"strings"

	"github.com/QuantumNous/new-api/common"
)

var (
	ErrInvalidWebP = errors.New("invalid WebP RIFF container")
)

const (
	webpVP8XFlagEXIF  = 0x08
	webpVP8XFlagAlpha = 0x10
	exifASCIIMagic    = "ASCII\x00\x00\x00"
)

type webpChunk struct {
	id   string
	data []byte
}

func parseWebPChunks(data []byte) ([]webpChunk, error) {
	if len(data) < 12 || string(data[0:4]) != "RIFF" || string(data[8:12]) != "WEBP" {
		return nil, ErrInvalidWebP
	}
	var chunks []webpChunk
	off := 12
	for off+8 <= len(data) {
		id := string(data[off : off+4])
		sz := int(binary.LittleEndian.Uint32(data[off+4 : off+8]))
		start := off + 8
		end := start + sz
		if sz < 0 || end > len(data) {
			return nil, ErrInvalidWebP
		}
		chunkData := make([]byte, sz)
		copy(chunkData, data[start:end])
		chunks = append(chunks, webpChunk{id: id, data: chunkData})
		off = end + (sz & 1)
	}
	return chunks, nil
}

func hasWebPVP8XExifFlag(data []byte) bool {
	chunks, err := parseWebPChunks(data)
	if err != nil {
		return false
	}
	for _, ch := range chunks {
		if ch.id == "VP8X" && len(ch.data) >= 10 {
			return (ch.data[0] & webpVP8XFlagEXIF) != 0
		}
	}
	return false
}

func readExifTagASCII(exif []byte, order binary.ByteOrder, ifdOff, targetTag int) string {
	if ifdOff < 0 || ifdOff+2 > len(exif) {
		return ""
	}
	entryCount := min(int(order.Uint16(exif[ifdOff:ifdOff+2])), 512)
	for i := range entryCount {
		eoff := ifdOff + 2 + i*12
		if eoff+12 > len(exif) {
			break
		}
		tag := int(order.Uint16(exif[eoff : eoff+2]))
		count := int(order.Uint32(exif[eoff+4 : eoff+8]))
		valOff := int(order.Uint32(exif[eoff+8 : eoff+12]))
		if tag != targetTag || count <= 0 || count > maxPNGChunkDataBytes {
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
		return string(raw)
	}
	return ""
}

func readExifSubIFDOffset(exif []byte, order binary.ByteOrder, ifdOff int) (int, bool) {
	if ifdOff < 0 || ifdOff+2 > len(exif) {
		return 0, false
	}
	entryCount := min(int(order.Uint16(exif[ifdOff:ifdOff+2])), 512)
	for i := range entryCount {
		eoff := ifdOff + 2 + i*12
		if eoff+12 > len(exif) {
			break
		}
		if order.Uint16(exif[eoff:eoff+2]) == 0x8769 {
			return int(order.Uint32(exif[eoff+8 : eoff+12])), true
		}
	}
	return 0, false
}

type novelAIWebPUserCommentEnvelope struct {
	Title       string `json:"Title"`
	Description string `json:"Description"`
	Software    string `json:"Software"`
	Source      string `json:"Source"`
	Comment     string `json:"Comment"`
}

// HasStandardNovelAIWebPExif reports whether data is a WebP carrying the VP8X
// EXIF flag, raw TIFF EXIF tags matching NovelAI's nai_sig.py layout, and an
// Exif Sub-IFD UserComment prefixed with "ASCII\x00\x00\x00" containing the
// outer NovelAI metadata envelope (Title, Description, Software="NovelAI",
// Source, and stringified Comment JSON) required by novelai.net's import modal.
func HasStandardNovelAIWebPExif(data []byte) bool {
	if !hasWebPVP8XExifFlag(data) {
		return false
	}
	exif := extractWebPExif(data)
	if len(exif) < 8 || bytes.HasPrefix(exif, []byte("Exif\x00\x00")) {
		return false
	}
	var order binary.ByteOrder
	switch string(exif[:2]) {
	case "II":
		order = binary.LittleEndian
	case "MM":
		order = binary.BigEndian
	default:
		return false
	}
	if order.Uint16(exif[2:4]) != 42 {
		return false
	}
	ifdOff := int(order.Uint32(exif[4:8]))
	softwareTag := strings.TrimRight(readExifTagASCII(exif, order, ifdOff, 0x0131), "\x00")
	if !strings.Contains(strings.ToLower(softwareTag), "novelai") {
		return false
	}
	subOff, ok := readExifSubIFDOffset(exif, order, ifdOff)
	if !ok {
		return false
	}
	uc := readExifTagASCII(exif, order, subOff, 0x9286)
	if !strings.HasPrefix(uc, exifASCIIMagic) {
		return false
	}
	jsonPart := strings.TrimSpace(strings.TrimRight(uc[len(exifASCIIMagic):], "\x00"))
	var env map[string]any
	if err := common.Unmarshal([]byte(jsonPart), &env); err != nil {
		return false
	}
	sw, _ := env["Software"].(string)
	src, _ := env["Source"].(string)
	_, hasDesc := env["Description"].(string)
	commentRaw, _ := env["Comment"].(string)
	if !hasDesc || !strings.Contains(sw, "NovelAI") || strings.TrimSpace(src) == "" || strings.TrimSpace(commentRaw) == "" {
		return false
	}
	var inner map[string]any
	if err := common.Unmarshal([]byte(commentRaw), &inner); err != nil {
		return false
	}
	if _, hasReqType := inner["req_type"]; hasReqType {
		return false
	}
	_, hasPrompt := inner["prompt"]
	_, hasV4 := inner["v4_prompt"]
	return hasPrompt || hasV4
}

func writeTIFFEntry(buf *bytes.Buffer, tag, typ uint16, count uint32, valOrOff uint32) {
	var e [12]byte
	binary.LittleEndian.PutUint16(e[0:2], tag)
	binary.LittleEndian.PutUint16(e[2:4], typ)
	binary.LittleEndian.PutUint32(e[4:8], count)
	binary.LittleEndian.PutUint32(e[8:12], valOrOff)
	buf.Write(e[:])
}

func writeTIFFInlineEntry(buf *bytes.Buffer, tag, typ uint16, val []byte) {
	var e [12]byte
	binary.LittleEndian.PutUint16(e[0:2], tag)
	binary.LittleEndian.PutUint16(e[2:4], typ)
	binary.LittleEndian.PutUint32(e[4:8], uint32(len(val)))
	copy(e[8:12], val)
	buf.Write(e[:])
}

// buildNovelAIWebPExif builds a raw little-endian TIFF EXIF payload matching
// both NovelAI's web app (novelai.net ExifReader UserComment outer envelope)
// and NovelAI/novelai-image-metadata (nai_sig.py TIFF tags + double-decoded Comment):
//   - IFD0: 0x010D DocumentName, 0x010E ImageDescription, 0x0131 Software, 0x8769 ExifIFDPointer
//   - ExifIFD: 0x9286 UserComment ("ASCII\0\0\0" + pure-ASCII JSON envelope)
func buildNovelAIWebPExif(meta ParsedMetadata, width, height int) ([]byte, error) {
	commentJSON, err := buildNovelAICommentJSON(meta, width, height)
	if err != nil {
		return nil, err
	}
	sourceLabel := novelAISourceLabel(meta.Model)
	envelopeRaw, err := common.Marshal(novelAIWebPUserCommentEnvelope{
		Title:       "AI generated image",
		Description: meta.Prompt,
		Software:    "NovelAI",
		Source:      sourceLabel,
		Comment:     commentJSON,
	})
	if err != nil {
		return nil, err
	}
	envelopeASCII := escapeJSONNonASCII(envelopeRaw)

	docName := []byte("AI generated image\x00")
	imgDesc := append([]byte(meta.Prompt), 0)
	software := append([]byte(sourceLabel), 0)
	userComment := make([]byte, 0, len(exifASCIIMagic)+len(envelopeASCII))
	userComment = append(userComment, exifASCIIMagic...)
	userComment = append(userComment, envelopeASCII...)

	// Layout:
	// [0..8)   TIFF header ("II", 42, IFD0 offset=8)
	// [8..62)  IFD0: count(2) + 4*12(48) + nextIFD(4) = 54 bytes
	// [62..80) Exif Sub-IFD: count(2) + 1*12(12) + nextIFD(4) = 18 bytes
	// [80..)   Data area (even-aligned)
	const (
		ifd0Offset = 8
		ifd0Size   = 2 + 4*12 + 4
		subOffset  = ifd0Offset + ifd0Size
		subSize    = 2 + 1*12 + 4
		dataStart  = subOffset + subSize
	)

	var dataBuf bytes.Buffer
	appendData := func(b []byte) uint32 {
		off := uint32(dataStart + dataBuf.Len())
		dataBuf.Write(b)
		if dataBuf.Len()%2 == 1 {
			dataBuf.WriteByte(0)
		}
		return off
	}

	var docOff, descOff, swOff, ucOff uint32
	if len(docName) > 4 {
		docOff = appendData(docName)
	}
	if len(imgDesc) > 4 {
		descOff = appendData(imgDesc)
	}
	if len(software) > 4 {
		swOff = appendData(software)
	}
	if len(userComment) > 4 {
		ucOff = appendData(userComment)
	}

	var out bytes.Buffer
	out.Grow(dataStart + dataBuf.Len())
	out.WriteString("II")
	var hdr [6]byte
	binary.LittleEndian.PutUint16(hdr[0:2], 42)
	binary.LittleEndian.PutUint32(hdr[2:6], ifd0Offset)
	out.Write(hdr[:])

	var cnt [2]byte
	binary.LittleEndian.PutUint16(cnt[:], 4)
	out.Write(cnt[:])
	for _, entry := range []struct {
		tag uint16
		val []byte
		off uint32
	}{
		{tag: 0x010D, val: docName, off: docOff},
		{tag: 0x010E, val: imgDesc, off: descOff},
		{tag: 0x0131, val: software, off: swOff},
	} {
		if len(entry.val) <= 4 {
			writeTIFFInlineEntry(&out, entry.tag, 2, entry.val)
		} else {
			writeTIFFEntry(&out, entry.tag, 2, uint32(len(entry.val)), entry.off)
		}
	}
	writeTIFFEntry(&out, 0x8769, 4, 1, subOffset)
	out.Write([]byte{0, 0, 0, 0})

	binary.LittleEndian.PutUint16(cnt[:], 1)
	out.Write(cnt[:])
	if len(userComment) <= 4 {
		writeTIFFInlineEntry(&out, 0x9286, 7, userComment)
	} else {
		writeTIFFEntry(&out, 0x9286, 7, uint32(len(userComment)), ucOff)
	}
	out.Write([]byte{0, 0, 0, 0})

	out.Write(dataBuf.Bytes())
	return out.Bytes(), nil
}

func putUint24LE(dst []byte, v uint32) {
	dst[0] = byte(v)
	dst[1] = byte(v >> 8)
	dst[2] = byte(v >> 16)
}

func detectWebPAlphaFlag(chunks []webpChunk) byte {
	for _, ch := range chunks {
		if ch.id == "ALPH" {
			return webpVP8XFlagAlpha
		}
		if ch.id == "VP8L" && len(ch.data) >= 5 && ch.data[0] == 0x2F {
			// Bit 4 of byte 4 (bit 28 of the 32-bit bitstream header) indicates alpha.
			if (ch.data[4] & 0x10) != 0 {
				return webpVP8XFlagAlpha
			}
		}
	}
	return 0
}

// InjectOfficialNovelAIWebPExif rewrites only the WebP VP8X flag and EXIF chunk
// to match NovelAI's official format without re-encoding image pixel data.
func InjectOfficialNovelAIWebPExif(data []byte, width, height int, meta ParsedMetadata) ([]byte, error) {
	if !meta.HasMetadata {
		return nil, ErrInvalidWebP
	}
	chunks, err := parseWebPChunks(data)
	if err != nil {
		return nil, err
	}
	if width <= 0 || height <= 0 {
		if cfg, _, cfgErr := image.DecodeConfig(bytes.NewReader(data)); cfgErr == nil {
			width, height = cfg.Width, cfg.Height
		}
	}
	if width <= 0 || height <= 0 || width > (1<<24) || height > (1<<24) {
		return nil, ErrInvalidWebP
	}

	exifPayload, err := buildNovelAIWebPExif(meta, width, height)
	if err != nil {
		return nil, err
	}

	hasVP8X := false
	kept := make([]webpChunk, 0, len(chunks)+2)
	for _, ch := range chunks {
		if ch.id == "EXIF" {
			continue
		}
		if ch.id == "VP8X" && len(ch.data) >= 10 {
			hasVP8X = true
			ch.data[0] |= webpVP8XFlagEXIF
		}
		kept = append(kept, ch)
	}
	if !hasVP8X {
		vp8x := make([]byte, 10)
		vp8x[0] = webpVP8XFlagEXIF | detectWebPAlphaFlag(kept)
		putUint24LE(vp8x[4:7], uint32(width-1))
		putUint24LE(vp8x[7:10], uint32(height-1))
		kept = append([]webpChunk{{id: "VP8X", data: vp8x}}, kept...)
	}
	kept = append(kept, webpChunk{id: "EXIF", data: exifPayload})

	var out bytes.Buffer
	out.Grow(len(data) + len(exifPayload) + 64)
	out.WriteString("RIFF")
	out.Write([]byte{0, 0, 0, 0})
	out.WriteString("WEBP")
	for _, ch := range kept {
		out.WriteString(ch.id)
		var szBuf [4]byte
		binary.LittleEndian.PutUint32(szBuf[:], uint32(len(ch.data)))
		out.Write(szBuf[:])
		out.Write(ch.data)
		if len(ch.data)%2 == 1 {
			out.WriteByte(0)
		}
	}
	buf := out.Bytes()
	binary.LittleEndian.PutUint32(buf[4:8], uint32(len(buf)-8))
	return buf, nil
}
