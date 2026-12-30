package gallery

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"compress/gzip"
	"compress/zlib"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"fmt"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"
	"unicode/utf16"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func makeSamplePNGWithText(t *testing.T, w, h int, chunks [][2]string) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := range h {
		for x := range w {
			img.Set(x, y, color.RGBA{R: 40, G: 80, B: 140, A: 255})
		}
	}
	var base bytes.Buffer
	require.NoError(t, png.Encode(&base, img))
	raw := base.Bytes()

	// Insert tEXt chunks right before IEND (last 12 bytes).
	var out bytes.Buffer
	out.Write(raw[:len(raw)-12])
	for _, pair := range chunks {
		payload := append([]byte(pair[0]), 0)
		payload = append(payload, []byte(pair[1])...)
		var lenBuf [4]byte
		binary.BigEndian.PutUint32(lenBuf[:], uint32(len(payload)))
		out.Write(lenBuf[:])
		out.WriteString("tEXt")
		out.Write(payload)
		out.Write([]byte{0, 0, 0, 0}) // CRC not required by chunk scanner
	}
	out.Write(raw[len(raw)-12:])
	return out.Bytes()
}

func TestThinProvisionedQuotaMathAndVisibilityMoves(t *testing.T) {
	const gb = int64(1) << 30
	const ugb = uint64(1) << 30
	cfg := Config{
		PrivateQuotaBytes:  gb,
		SafetyReserveBytes: 2 * gb,
		MaxTotalBytes:      0,
	}
	disk := DiskStats{Total: 100 * ugb, Free: 50 * ugb}

	// Empty accounts reserve 0 bytes from the public pool.
	emptySnap := BuildQuotaSnapshot(cfg, model.GalleryQuotaUsage{}, disk)
	assert.Equal(t, gb, emptySnap.PrivateLimitBytes)
	assert.Equal(t, int64(0), emptySnap.PrivateUsedBytes)
	assert.Equal(t, 5*gb, emptySnap.ReserveBytes) // 5% of 100 GiB > 2 GiB
	assert.Equal(t, 45*gb, emptySnap.PublicRemainingBytes)

	// Actual private usage reduces remaining public space dynamically.
	usage := model.GalleryQuotaUsage{
		PrivateUsedUser:  900 << 20,
		TotalPrivateUsed: 3 * gb,
		TotalPublicUsed:  10 * gb,
	}
	snap := BuildQuotaSnapshot(cfg, usage, DiskStats{Total: 100 * ugb, Free: 37 * ugb})
	assert.Equal(t, 32*gb, snap.PublicRemainingBytes)
	assert.Equal(t, gb-(900<<20), snap.PrivateRemainingBytes)

	// Exceeding user 1 GiB private cap fails even with plenty of disk free.
	err := CheckUploadQuota(cfg, usage, disk, model.GalleryVisibilityPrivate, 200<<20)
	assert.ErrorIs(t, err, model.ErrGalleryPrivateQuotaExceed)

	// Uploading within private cap succeeds.
	err = CheckUploadQuota(cfg, usage, disk, model.GalleryVisibilityPrivate, 100<<20)
	assert.NoError(t, err)

	// Moving private -> public always succeeds; public -> private enforces 1 GiB cap.
	assert.NoError(t, CheckVisibilityChangeQuota(cfg, usage, model.GalleryVisibilityPrivate, model.GalleryVisibilityPublic, 500<<20))
	assert.ErrorIs(t, CheckVisibilityChangeQuota(cfg, usage, model.GalleryVisibilityPublic, model.GalleryVisibilityPrivate, 200<<20), model.ErrGalleryPrivateQuotaExceed)

	// Safety reserve blocks disk exhaustion.
	lowDisk := DiskStats{Total: 100 * ugb, Free: 5*ugb + (10 << 20)}
	assert.ErrorIs(t, CheckUploadQuota(cfg, model.GalleryQuotaUsage{}, lowDisk, model.GalleryVisibilityPublic, 20<<20), model.ErrGalleryDiskFull)
}

func makeSamplePNGWithStealthAlpha(t *testing.T, w, h int, magic string, payload []byte) []byte {
	t.Helper()
	var data []byte
	if magic == "stealth_pngcomp" {
		var gzBuf bytes.Buffer
		zw := gzip.NewWriter(&gzBuf)
		_, err := zw.Write(payload)
		require.NoError(t, err)
		require.NoError(t, zw.Close())
		data = gzBuf.Bytes()
	} else {
		data = payload
	}
	var packet bytes.Buffer
	packet.WriteString(magic)
	var lenBuf [4]byte
	binary.BigEndian.PutUint32(lenBuf[:], uint32(len(data)*8))
	packet.Write(lenBuf[:])
	packet.Write(data)
	raw := packet.Bytes()
	require.LessOrEqual(t, len(raw)*8, w*h)

	img := image.NewNRGBA(image.Rect(0, 0, w, h))
	for y := range h {
		for x := range w {
			img.SetNRGBA(x, y, color.NRGBA{R: 50, G: 90, B: 130, A: 255})
		}
	}
	for byteIdx, b := range raw {
		for bitIdx := range 8 {
			bit := (b >> uint(7-bitIdx)) & 1
			pos := byteIdx*8 + bitIdx
			x := pos / h
			y := pos % h
			c := img.NRGBAAt(x, y)
			c.A = (c.A & 0xFE) | bit
			img.SetNRGBA(x, y, c)
		}
	}
	var out bytes.Buffer
	require.NoError(t, png.Encode(&out, img))
	return out.Bytes()
}

func TestParseAndStripNovelAIPNGMetadata(t *testing.T) {
	comment := `{"prompt":"1.2::artist:ciloranko::, 1girl, nsfw","uc":"lowres","steps":28,"scale":5.2,"cfg_rescale":0.25,"sampler":"k_euler_ancestral","noise_schedule":"karras","seed":3849201742}`
	data := makeSamplePNGWithText(t, 32, 24, [][2]string{
		{"Source", "NovelAI Diffusion V5"},
		{"Comment", comment},
	})

	meta := ParseImageMetadata(data, "sample.png")
	assert.True(t, meta.HasMetadata)
	assert.Equal(t, "nai-diffusion-5-full", meta.Model)
	require.NotNil(t, meta.Steps)
	assert.Equal(t, 28, *meta.Steps)
	assert.Equal(t, "3849201742", meta.Seed)
	assert.Equal(t, []string{"ciloranko"}, meta.Artists)
	assert.True(t, meta.AutoR18Hint)

	stripped := StripPNGMetadata(data)
	after := ParseImageMetadata(stripped, "clean.png")
	assert.False(t, after.HasMetadata)
	assert.Empty(t, after.Prompt)

	stealthPayload := `{"Source":"NovelAI Diffusion V5 0ADF9AB7","Description":"fallback","Comment":"{\"prompt\":\"2::artist:ashiyama::, 1girl\",\"v4_negative_prompt\":{\"caption\":{\"base_caption\":\"lowres\"}},\"steps\":28,\"scale\":5.8,\"cfg_rescale\":0.5,\"sampler\":\"k_euler_ancestral\",\"noise_schedule\":\"karras\",\"seed\":258655884}"}`
	stealthPNG := makeSamplePNGWithStealthAlpha(t, 64, 64, "stealth_pngcomp", []byte(stealthPayload))
	stealthMeta := ParseImageMetadata(stealthPNG, "image.png")
	assert.True(t, stealthMeta.HasMetadata)
	assert.Equal(t, "nai-diffusion-5-full", stealthMeta.Model)
	assert.Equal(t, "2::artist:ashiyama::, 1girl", stealthMeta.Prompt)
	assert.Equal(t, "lowres", stealthMeta.Undesired)
	require.NotNil(t, stealthMeta.Steps)
	assert.Equal(t, 28, *stealthMeta.Steps)
	require.NotNil(t, stealthMeta.Scale)
	assert.Equal(t, 5.8, *stealthMeta.Scale)
	require.NotNil(t, stealthMeta.CfgRescale)
	assert.Equal(t, 0.5, *stealthMeta.CfgRescale)
	assert.Equal(t, "k_euler_ancestral", stealthMeta.Sampler)
	assert.Equal(t, "karras", stealthMeta.NoiseSchedule)
	assert.Equal(t, "258655884", stealthMeta.Seed)
	assert.Equal(t, []string{"ashiyama"}, stealthMeta.Artists)

	// WebP EXIF UserComment (TIFF big-endian, UNICODE UTF-16BE JSON with leading BOM).
	exifJSON := "\uFEFF" + `{"prompt":"0.9::artist:nixeu::, 1girl, nsfw","uc":"lowres","steps":23,"scale":7.0,"cfg_rescale":0.0,"sampler":"k_euler_ancestral","noise_schedule":"karras","seed":900398677,"source":"NovelAI Diffusion V5 0ADF9AB7"}`
	u16 := utf16.Encode([]rune(exifJSON))
	var ucVal bytes.Buffer
	ucVal.WriteString("UNICODE\x00")
	for _, code := range u16 {
		var b [2]byte
		binary.BigEndian.PutUint16(b[:], code)
		ucVal.Write(b[:])
	}
	var tiff bytes.Buffer
	tiff.WriteString("MM")
	var u16b [2]byte
	var u32b [4]byte
	binary.BigEndian.PutUint16(u16b[:], 42)
	tiff.Write(u16b[:])
	binary.BigEndian.PutUint32(u32b[:], 8)
	tiff.Write(u32b[:])
	binary.BigEndian.PutUint16(u16b[:], 1)
	tiff.Write(u16b[:])
	binary.BigEndian.PutUint16(u16b[:], 0x9286)
	tiff.Write(u16b[:])
	binary.BigEndian.PutUint16(u16b[:], 7)
	tiff.Write(u16b[:])
	binary.BigEndian.PutUint32(u32b[:], uint32(ucVal.Len()))
	tiff.Write(u32b[:])
	binary.BigEndian.PutUint32(u32b[:], 26)
	tiff.Write(u32b[:])
	binary.BigEndian.PutUint32(u32b[:], 0)
	tiff.Write(u32b[:])
	tiff.Write(ucVal.Bytes())
	var webpBuf bytes.Buffer
	webpBuf.WriteString("RIFF")
	binary.LittleEndian.PutUint32(u32b[:], uint32(4+8+tiff.Len()+(tiff.Len()&1)))
	webpBuf.Write(u32b[:])
	webpBuf.WriteString("WEBPEXIF")
	binary.LittleEndian.PutUint32(u32b[:], uint32(tiff.Len()))
	webpBuf.Write(u32b[:])
	webpBuf.Write(tiff.Bytes())
	if tiff.Len()&1 == 1 {
		webpBuf.WriteByte(0)
	}
	webpMeta := ParseImageMetadata(webpBuf.Bytes(), "sample.webp")
	assert.True(t, webpMeta.HasMetadata)
	assert.Equal(t, "nai-diffusion-5-full", webpMeta.Model)
	require.NotNil(t, webpMeta.Steps)
	assert.Equal(t, 23, *webpMeta.Steps)
	require.NotNil(t, webpMeta.Scale)
	assert.Equal(t, 7.0, *webpMeta.Scale)
	assert.Equal(t, "k_euler_ancestral", webpMeta.Sampler)
	assert.Equal(t, "900398677", webpMeta.Seed)
	assert.Equal(t, []string{"nixeu"}, webpMeta.Artists)
	assert.True(t, webpMeta.AutoR18Hint)

	// WebP EXIF UserComment (ASCII) wrapping NovelAI outer JSON object with stringified Comment.
	wrappedJSON := `{"Comment":"{\"prompt\":\"1girl, nsfw, artist:teshima_nari\",\"uc\":\"lowres\",\"steps\":28,\"scale\":5.5,\"sampler\":\"k_euler_ancestral\",\"seed\":1563181609}","Description":"fallback","Source":"NovelAI Diffusion V5 0ADF9AB7","Software":"NovelAI"}`
	wrappedUC := append([]byte("ASCII\x00\x00\x00"), []byte(wrappedJSON)...)
	var wtiff bytes.Buffer
	wtiff.WriteString("MM")
	binary.BigEndian.PutUint16(u16b[:], 42)
	wtiff.Write(u16b[:])
	binary.BigEndian.PutUint32(u32b[:], 8)
	wtiff.Write(u32b[:])
	binary.BigEndian.PutUint16(u16b[:], 1)
	wtiff.Write(u16b[:])
	binary.BigEndian.PutUint16(u16b[:], 0x9286)
	wtiff.Write(u16b[:])
	binary.BigEndian.PutUint16(u16b[:], 7)
	wtiff.Write(u16b[:])
	binary.BigEndian.PutUint32(u32b[:], uint32(len(wrappedUC)))
	wtiff.Write(u32b[:])
	binary.BigEndian.PutUint32(u32b[:], 26)
	wtiff.Write(u32b[:])
	binary.BigEndian.PutUint32(u32b[:], 0)
	wtiff.Write(u32b[:])
	wtiff.Write(wrappedUC)
	var wrappedWebp bytes.Buffer
	wrappedWebp.WriteString("RIFF")
	binary.LittleEndian.PutUint32(u32b[:], uint32(4+8+wtiff.Len()+(wtiff.Len()&1)))
	wrappedWebp.Write(u32b[:])
	wrappedWebp.WriteString("WEBPEXIF")
	binary.LittleEndian.PutUint32(u32b[:], uint32(wtiff.Len()))
	wrappedWebp.Write(u32b[:])
	wrappedWebp.Write(wtiff.Bytes())
	if wtiff.Len()&1 == 1 {
		wrappedWebp.WriteByte(0)
	}
	wrappedMeta := ParseImageMetadata(wrappedWebp.Bytes(), "wrapped.webp")
	assert.True(t, wrappedMeta.HasMetadata)
	assert.Equal(t, "nai-diffusion-5-full", wrappedMeta.Model)
	assert.Equal(t, "1girl, nsfw, artist:teshima_nari", wrappedMeta.Prompt)
	assert.Equal(t, "lowres", wrappedMeta.Undesired)
	require.NotNil(t, wrappedMeta.Steps)
	assert.Equal(t, 28, *wrappedMeta.Steps)
	require.NotNil(t, wrappedMeta.Scale)
	assert.Equal(t, 5.5, *wrappedMeta.Scale)
	assert.Equal(t, "k_euler_ancestral", wrappedMeta.Sampler)
	assert.Equal(t, "1563181609", wrappedMeta.Seed)
	assert.Equal(t, []string{"teshima_nari"}, wrappedMeta.Artists)
	assert.True(t, wrappedMeta.AutoR18Hint)

	// Empty JSON comment must not claim HasMetadata=true.
	emptyJSONPNG := makeSamplePNGWithText(t, 16, 16, [][2]string{{"Comment", "{}"}})
	assert.False(t, ParseImageMetadata(emptyJSONPNG, "empty.png").HasMetadata)
}

func TestValidateImageAndRejectUnsafeFiles(t *testing.T) {
	cfg := LoadConfig()
	_, err := ValidateAndBuildThumb(cfg, []byte(`<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`))
	assert.ErrorIs(t, err, ErrUnsupportedMedia)

	pngBytes := makeSamplePNGWithText(t, 1200, 800, nil)
	validated, err := ValidateAndBuildThumb(cfg, pngBytes)
	require.NoError(t, err)
	assert.Equal(t, 1200, validated.Width)
	assert.Equal(t, 800, validated.Height)
	assert.Equal(t, "image/png", validated.MimeType)
	assert.Equal(t, "png", validated.Ext)
	assert.NotEmpty(t, validated.ThumbData)
}

func TestArchiveSafetyAndExtraction(t *testing.T) {
	cfg := LoadConfig()
	pngBytes := makeSamplePNGWithText(t, 64, 48, nil)

	// Valid ZIP
	var zipBuf bytes.Buffer
	zw := zip.NewWriter(&zipBuf)
	f, err := zw.Create("folder_a/test.png")
	require.NoError(t, err)
	_, err = f.Write(pngBytes)
	require.NoError(t, err)
	require.NoError(t, zw.Close())

	entries, err := ExtractArchiveImages(cfg, "pack.zip", zipBuf.Bytes())
	require.NoError(t, err)
	require.Len(t, entries, 1)
	assert.Equal(t, "test.png", entries[0].Filename)
	assert.Equal(t, "folder_a", entries[0].SuggestedGallery)

	// Valid ZIP exceeding the previous 200-image cap (with non-image sidecars) extracts cleanly.
	var largeZipBuf bytes.Buffer
	lzw := zip.NewWriter(&largeZipBuf)
	for i := range 205 {
		imgEntry, err := lzw.Create(fmt.Sprintf("set/img_%03d.png", i))
		require.NoError(t, err)
		_, err = imgEntry.Write(pngBytes)
		require.NoError(t, err)
		metaEntry, err := lzw.Create(fmt.Sprintf("set/img_%03d.json", i))
		require.NoError(t, err)
		_, err = metaEntry.Write([]byte(`{}`))
		require.NoError(t, err)
	}
	require.NoError(t, lzw.Close())
	largeEntries, err := ExtractArchiveImages(cfg, "large.zip", largeZipBuf.Bytes())
	require.NoError(t, err)
	assert.Len(t, largeEntries, 205)

	// Path traversal in ZIP must be rejected.
	var badZip bytes.Buffer
	bzw := zip.NewWriter(&badZip)
	bf, err := bzw.Create("../escape.png")
	require.NoError(t, err)
	_, err = bf.Write(pngBytes)
	require.NoError(t, err)
	require.NoError(t, bzw.Close())
	_, err = ExtractArchiveImages(cfg, "evil.zip", badZip.Bytes())
	assert.ErrorIs(t, err, ErrUnsafeArchivePath)

	// Symlink in TAR must be rejected.
	var badTar bytes.Buffer
	tw := tar.NewWriter(&badTar)
	require.NoError(t, tw.WriteHeader(&tar.Header{
		Name:     "link.png",
		Typeflag: tar.TypeSymlink,
		Linkname: "/etc/passwd",
	}))
	require.NoError(t, tw.Close())
	_, err = ExtractArchiveImages(cfg, "evil.tar", badTar.Bytes())
	assert.ErrorIs(t, err, ErrUnsafeArchivePath)

	// Unsupported .rar rejected clearly.
	_, err = ExtractArchiveImages(cfg, "pack.rar", []byte("Rar!"))
	assert.ErrorIs(t, err, ErrUnsupportedArchive)
}

func TestSignedMediaURLVerification(t *testing.T) {
	t.Setenv("GALLERY_SIGNING_SECRET", "test-gallery-signing-secret")
	pub := SignMediaURL(42, "thumb", false)
	assert.Equal(t, "/api/gallery-media/42/thumb", pub)

	priv := SignMediaURL(42, "file", true)
	assert.Contains(t, priv, "exp=")
	assert.Contains(t, priv, "sig=")

	var exp, sig string
	parts := bytes.Split([]byte(priv), []byte("?"))
	require.Len(t, parts, 2)
	for _, kv := range bytes.Split(parts[1], []byte("&")) {
		k, v, _ := bytes.Cut(kv, []byte("="))
		if string(k) == "exp" {
			exp = string(v)
		}
		if string(k) == "sig" {
			sig = string(v)
		}
	}
	assert.True(t, VerifyMediaSignature(42, "file", exp, sig))
	assert.False(t, VerifyMediaSignature(43, "file", exp, sig))
	assert.False(t, VerifyMediaSignature(42, "thumb", exp, sig))
	assert.False(t, VerifyMediaSignature(42, "file", "1000", sig))

	showcaseURL := SignShowcaseThumbURL(42)
	assert.Contains(t, showcaseURL, "/api/gallery-media/42/thumb?")
	assert.Contains(t, showcaseURL, "mode=showcase")
	var scExp, scSig string
	scParts := bytes.Split([]byte(showcaseURL), []byte("?"))
	require.Len(t, scParts, 2)
	for _, kv := range bytes.Split(scParts[1], []byte("&")) {
		k, v, _ := bytes.Cut(kv, []byte("="))
		if string(k) == "exp" {
			scExp = string(v)
		}
		if string(k) == "sig" {
			scSig = string(v)
		}
	}
	assert.True(t, VerifyShowcaseSignature(42, scExp, scSig))
	assert.False(t, VerifyShowcaseSignature(43, scExp, scSig))
	// Domain separation: showcase signature must never validate as media/private signature.
	assert.False(t, VerifyMediaSignature(42, "thumb", scExp, scSig))
	assert.False(t, VerifyMediaSignature(42, "file", scExp, scSig))

	for _, vis := range []string{model.GalleryVisibilityPublic, model.GalleryVisibilityPrivate} {
		dragURL := SignDragFileURL(42, 7, vis)
		assert.Contains(t, dragURL, "/api/gallery-media/42/file?")
		assert.Contains(t, dragURL, "mode=drag")
		var dExp, dSig string
		dParts := bytes.Split([]byte(dragURL), []byte("?"))
		require.Len(t, dParts, 2)
		for _, kv := range bytes.Split(dParts[1], []byte("&")) {
			k, v, _ := bytes.Cut(kv, []byte("="))
			if string(k) == "exp" {
				dExp = string(v)
			}
			if string(k) == "sig" {
				dSig = string(v)
			}
		}
		assert.True(t, VerifyDragFileSignature(42, 7, vis, dExp, dSig))
		assert.False(t, VerifyDragFileSignature(43, 7, vis, dExp, dSig))
		assert.False(t, VerifyDragFileSignature(42, 8, vis, dExp, dSig))
		otherVis := model.GalleryVisibilityPrivate
		if vis == model.GalleryVisibilityPrivate {
			otherVis = model.GalleryVisibilityPublic
		}
		assert.False(t, VerifyDragFileSignature(42, 7, otherVis, dExp, dSig))
		assert.False(t, VerifyDragFileSignature(42, 7, vis, "1000", dSig))
		// Domain separation: drag signature must never validate as media or showcase signature.
		assert.False(t, VerifyMediaSignature(42, "file", dExp, dSig))
		assert.False(t, VerifyShowcaseSignature(42, dExp, dSig))
	}
}

func TestEncodeOfficialNovelAIPNGAndRoundTrip(t *testing.T) {
	img := image.NewRGBA(image.Rect(0, 0, 24, 16))
	for y := range 16 {
		for x := range 24 {
			img.Set(x, y, color.RGBA{R: 120, G: 80, B: 200, A: 255})
		}
	}
	var jpgBuf bytes.Buffer
	require.NoError(t, jpeg.Encode(&jpgBuf, img, &jpeg.Options{Quality: 90}))

	steps := 28
	scale := 6.0
	cfgRescale := 0.25
	meta := ParsedMetadata{
		Model:         "nai-diffusion-5-full",
		Steps:         &steps,
		Scale:         &scale,
		CfgRescale:    &cfgRescale,
		Sampler:       "k_euler_ancestral",
		NoiseSchedule: "karras",
		Seed:          "2720535293",
		Prompt:        "artist:nixeu, 1girl, 光影",
		Undesired:     "lowres, worst quality",
		Characters: []model.GalleryCharacter{
			{Name: "Character 1", Pos: "0.20, 0.70", Prompt: "hair bun, white dress"},
		},
		HasMetadata: true,
	}

	assert.False(t, HasStandardNovelAIPNGChunks(jpgBuf.Bytes()))
	missingSoftwarePNG := makeSamplePNGWithText(t, 16, 16, [][2]string{
		{"Source", "NovelAI Diffusion V5"},
		{"Description", "1girl"},
		{"Comment", `{"prompt":"1girl","steps":28}`},
	})
	assert.False(t, HasStandardNovelAIPNGChunks(missingSoftwarePNG))
	assert.Equal(t, "画风尝试 P16.png", ReplaceExtensionWithPNG("画风尝试 P16.webp"))

	encoded, err := EncodeOfficialNovelAIPNG(jpgBuf.Bytes(), 24, 16, meta)
	require.NoError(t, err)
	assert.True(t, HasStandardNovelAIPNGChunks(encoded))

	// Valid PNG decodable with standard library and CRC-checked chunks.
	decodedImg, err := png.Decode(bytes.NewReader(encoded))
	require.NoError(t, err)
	assert.Equal(t, 24, decodedImg.Bounds().Dx())
	assert.Equal(t, 16, decodedImg.Bounds().Dy())

	texts := parsePNGTextChunks(encoded)
	assert.Equal(t, "NovelAI", texts["Software"])
	assert.Equal(t, "NovelAI Diffusion V5", texts["Source"])
	assert.Equal(t, "AI generated image", texts["Title"])
	assert.Equal(t, meta.Prompt, texts["Description"])
	assert.True(t, isASCII(texts["Comment"]))

	parsed := ParseImageMetadata(encoded, "out.png")
	assert.True(t, parsed.HasMetadata)
	assert.Equal(t, "nai-diffusion-5-full", parsed.Model)
	require.NotNil(t, parsed.Steps)
	assert.Equal(t, 28, *parsed.Steps)
	require.NotNil(t, parsed.Scale)
	assert.Equal(t, 6.0, *parsed.Scale)
	require.NotNil(t, parsed.CfgRescale)
	assert.Equal(t, 0.25, *parsed.CfgRescale)
	assert.Equal(t, "k_euler_ancestral", parsed.Sampler)
	assert.Equal(t, "karras", parsed.NoiseSchedule)
	assert.Equal(t, "2720535293", parsed.Seed)
	assert.Equal(t, meta.Prompt, parsed.Prompt)
	assert.Equal(t, meta.Undesired, parsed.Undesired)
	require.Len(t, parsed.Characters, 1)
	assert.Equal(t, "0.20, 0.70", parsed.Characters[0].Pos)
	assert.Equal(t, "hair bun, white dress", parsed.Characters[0].Prompt)

	// Existing PNG without standard chunks keeps identical pixels after metadata injection.
	var plainPNGBuf bytes.Buffer
	require.NoError(t, png.Encode(&plainPNGBuf, img))
	assert.False(t, HasStandardNovelAIPNGChunks(plainPNGBuf.Bytes()))
	injected, err := EncodeOfficialNovelAIPNG(plainPNGBuf.Bytes(), 24, 16, meta)
	require.NoError(t, err)
	assert.True(t, HasStandardNovelAIPNGChunks(injected))
	injImg, err := png.Decode(bytes.NewReader(injected))
	require.NoError(t, err)
	assert.Equal(t, img.RGBAAt(5, 5), injImg.At(5, 5))
}

func TestInjectOfficialNovelAIWebPExifAndRoundTrip(t *testing.T) {
	// Minimal valid 1x1 lossless WebP (VP8L) without VP8X or EXIF chunks.
	vp8lData := []byte{
		0x2f, 0x00, 0x00, 0x00, 0x00, 0x07, 0x50, 0xfd, 0x01, 0x08, 0xfe, 0x01, 0x00, 0x00,
	}
	var base bytes.Buffer
	base.WriteString("RIFF")
	var sz [4]byte
	binary.LittleEndian.PutUint32(sz[:], uint32(4+8+len(vp8lData)))
	base.Write(sz[:])
	base.WriteString("WEBPVP8L")
	binary.LittleEndian.PutUint32(sz[:], uint32(len(vp8lData)))
	base.Write(sz[:])
	base.Write(vp8lData)

	assert.False(t, HasStandardNovelAIWebPExif(base.Bytes()))

	steps := 28
	scale := 6.0
	meta := ParsedMetadata{
		Model:         "nai-diffusion-5-full",
		Steps:         &steps,
		Scale:         &scale,
		Sampler:       "k_euler_ancestral",
		NoiseSchedule: "karras",
		Seed:          "2720535293",
		Prompt:        "artist:nixeu, 1girl, 光影",
		Undesired:     "lowres",
		Characters: []model.GalleryCharacter{
			{Name: "Character 1", Pos: "0.30, 0.70", Prompt: "hair bun"},
		},
		HasMetadata: true,
	}

	washed, err := InjectOfficialNovelAIWebPExif(base.Bytes(), 526, 768, meta)
	require.NoError(t, err)
	assert.True(t, HasStandardNovelAIWebPExif(washed))

	// VP8L pixel chunk is untouched byte-for-byte.
	chunks, err := parseWebPChunks(washed)
	require.NoError(t, err)
	require.Equal(t, "VP8X", chunks[0].id)
	assert.NotZero(t, chunks[0].data[0]&webpVP8XFlagEXIF)
	var gotVP8L []byte
	for _, ch := range chunks {
		if ch.id == "VP8L" {
			gotVP8L = ch.data
		}
	}
	assert.Equal(t, vp8lData, gotVP8L)

	// Verify exact novelai.net ExifReader UserComment outer envelope contract:
	// Software.includes("NovelAI"), Source, Title, Description, and stringified Comment JSON.
	exifBytes := extractWebPExif(washed)
	require.NotEmpty(t, exifBytes)
	ifdOff := int(binary.LittleEndian.Uint32(exifBytes[4:8]))
	subOff, ok := readExifSubIFDOffset(exifBytes, binary.LittleEndian, ifdOff)
	require.True(t, ok)
	ucRaw := readExifTagASCII(exifBytes, binary.LittleEndian, subOff, 0x9286)
	require.True(t, isASCII(ucRaw))
	require.Contains(t, ucRaw, exifASCIIMagic)
	var envelope novelAIWebPUserCommentEnvelope
	require.NoError(t, common.Unmarshal([]byte(ucRaw[len(exifASCIIMagic):]), &envelope))
	assert.Equal(t, "NovelAI", envelope.Software)
	assert.Equal(t, "NovelAI Diffusion V5", envelope.Source)
	assert.Equal(t, "AI generated image", envelope.Title)
	assert.Equal(t, meta.Prompt, envelope.Description)
	var inner map[string]any
	require.NoError(t, common.Unmarshal([]byte(envelope.Comment), &inner))
	assert.Equal(t, meta.Prompt, inner["prompt"])
	assert.Equal(t, float64(526), inner["width"])
	assert.Equal(t, float64(768), inner["height"])

	// Re-parsing through ParseImageMetadata restores all fields cleanly.
	parsed := ParseImageMetadata(washed, "sample.webp")
	assert.True(t, parsed.HasMetadata)
	assert.Equal(t, "nai-diffusion-5-full", parsed.Model)
	require.NotNil(t, parsed.Steps)
	assert.Equal(t, 28, *parsed.Steps)
	assert.Equal(t, "2720535293", parsed.Seed)
	assert.Equal(t, meta.Prompt, parsed.Prompt)
	assert.Equal(t, meta.Undesired, parsed.Undesired)
	require.Len(t, parsed.Characters, 1)
	assert.Equal(t, "0.30, 0.70", parsed.Characters[0].Pos)
	assert.Equal(t, "hair bun", parsed.Characters[0].Prompt)

	// Unwrapped inner-JSON UserComment (even with VP8X flag + Software TIFF tag, matching the old wash format)
	// must be rejected by HasStandardNovelAIWebPExif so novelai.net-incompatible WebPs get upgraded automatically.
	oldInnerUC := append([]byte(exifASCIIMagic), []byte(envelope.Comment)...)
	var oldData bytes.Buffer
	oldDoc := []byte("AI generated image\x00")
	oldDesc := []byte("1girl\x00")
	oldSW := []byte("NovelAI Diffusion V5\x00")
	const oldDataStart = 8 + (2 + 4*12 + 4) + (2 + 1*12 + 4)
	putOld := func(b []byte) uint32 {
		off := uint32(oldDataStart + oldData.Len())
		oldData.Write(b)
		if oldData.Len()%2 == 1 {
			oldData.WriteByte(0)
		}
		return off
	}
	oldDocOff := putOld(oldDoc)
	oldDescOff := putOld(oldDesc)
	oldSWOff := putOld(oldSW)
	oldUCOff := putOld(oldInnerUC)
	var oldTIFF bytes.Buffer
	oldTIFF.WriteString("II")
	oldTIFF.Write([]byte{42, 0, 8, 0, 0, 0})
	oldTIFF.Write([]byte{4, 0})
	writeTIFFEntry(&oldTIFF, 0x010D, 2, uint32(len(oldDoc)), oldDocOff)
	writeTIFFEntry(&oldTIFF, 0x010E, 2, uint32(len(oldDesc)), oldDescOff)
	writeTIFFEntry(&oldTIFF, 0x0131, 2, uint32(len(oldSW)), oldSWOff)
	writeTIFFEntry(&oldTIFF, 0x8769, 4, 1, 62)
	oldTIFF.Write([]byte{0, 0, 0, 0})
	oldTIFF.Write([]byte{1, 0})
	writeTIFFEntry(&oldTIFF, 0x9286, 7, uint32(len(oldInnerUC)), oldUCOff)
	oldTIFF.Write([]byte{0, 0, 0, 0})
	oldTIFF.Write(oldData.Bytes())
	var oldWebP bytes.Buffer
	oldWebP.WriteString("RIFF\x00\x00\x00\x00WEBPVP8X\x0a\x00\x00\x00")
	oldWebP.Write([]byte{webpVP8XFlagEXIF, 0, 0, 0, 0, 0, 0, 0, 0, 0})
	oldWebP.WriteString("VP8L")
	binary.LittleEndian.PutUint32(sz[:], uint32(len(vp8lData)))
	oldWebP.Write(sz[:])
	oldWebP.Write(vp8lData)
	oldWebP.WriteString("EXIF")
	binary.LittleEndian.PutUint32(sz[:], uint32(oldTIFF.Len()))
	oldWebP.Write(sz[:])
	oldWebP.Write(oldTIFF.Bytes())
	if oldTIFF.Len()%2 == 1 {
		oldWebP.WriteByte(0)
	}
	oldBytes := oldWebP.Bytes()
	binary.LittleEndian.PutUint32(oldBytes[4:8], uint32(len(oldBytes)-8))
	assert.False(t, HasStandardNovelAIWebPExif(oldBytes))

	// Empty prompt stores TIFF ImageDescription inline without crashing or breaking offsets.
	emptyPromptMeta := ParsedMetadata{Model: "nai-diffusion-5-full", Seed: "1", Prompt: "", HasMetadata: true}
	emptyWashed, err := InjectOfficialNovelAIWebPExif(base.Bytes(), 10, 10, emptyPromptMeta)
	require.NoError(t, err)
	assert.True(t, HasStandardNovelAIWebPExif(emptyWashed))
}

func TestCachedThumbServesLocalCopyAndGridSize(t *testing.T) {
	disk, err := NewLocalDiskStorage(t.TempDir())
	require.NoError(t, err)
	store := &MultiGalleryStorage{active: disk, readers: []GalleryStorage{disk}}

	img := image.NewRGBA(image.Rect(0, 0, 480, 720))
	for y := range 720 {
		for x := range 480 {
			img.Set(x, y, color.RGBA{R: uint8(x % 256), G: uint8(y % 256), B: 90, A: 255})
		}
	}
	var buf bytes.Buffer
	require.NoError(t, jpeg.Encode(&buf, img, &jpeg.Options{Quality: 85}))
	original := buf.Bytes()
	key, err := disk.PutThumb(original)
	require.NoError(t, err)

	full, _, err := OpenCachedThumb(context.Background(), store, key, 0)
	require.NoError(t, err)
	got, err := io.ReadAll(full)
	require.NoError(t, err)
	require.NoError(t, full.Close())
	assert.Equal(t, original, got)

	grid, _, err := OpenCachedThumb(context.Background(), store, key, GridThumbMaxEdge)
	require.NoError(t, err)
	gridBytes, err := io.ReadAll(grid)
	require.NoError(t, err)
	require.NoError(t, grid.Close())
	cfg, err := jpeg.DecodeConfig(bytes.NewReader(gridBytes))
	require.NoError(t, err)
	assert.Equal(t, 240, cfg.Width)
	assert.Equal(t, 360, cfg.Height)

	// The source thumbnail disappearing from the store must not affect cached reads.
	require.NoError(t, disk.DeleteThumb(key))
	again, _, err := OpenCachedThumb(context.Background(), store, key, GridThumbMaxEdge)
	require.NoError(t, err)
	require.NoError(t, again.Close())

	// Deleting through the storage facade purges every cached size.
	require.NoError(t, store.DeleteThumb(key))
	_, _, err = OpenCachedThumb(context.Background(), store, key, 0)
	assert.Error(t, err)
	_, _, err = OpenCachedThumb(context.Background(), store, key, GridThumbMaxEdge)
	assert.Error(t, err)
}

func TestS3StoragePutGetDeleteAndTestConnection(t *testing.T) {
	objects := map[string][]byte{}
	var seenAuth []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seenAuth = append(seenAuth, r.Header.Get("Authorization"))
		switch r.Method {
		case http.MethodPut:
			body, err := io.ReadAll(r.Body)
			if err != nil {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			objects[r.URL.Path] = body
			w.WriteHeader(http.StatusOK)
		case http.MethodGet:
			data, ok := objects[r.URL.Path]
			if !ok {
				w.WriteHeader(http.StatusNotFound)
				return
			}
			w.Header().Set("Content-Type", "application/octet-stream")
			_, _ = w.Write(data)
		case http.MethodDelete:
			delete(objects, r.URL.Path)
			w.WriteHeader(http.StatusNoContent)
		default:
			w.WriteHeader(http.StatusMethodNotAllowed)
		}
	}))
	defer srv.Close()

	store, err := NewS3Storage(S3Config{
		Endpoint:        srv.URL,
		Region:          "test-region",
		Bucket:          "bucket-a",
		Prefix:          "gallery",
		AccessKeyID:     "test-key",
		SecretAccessKey: "test-secret",
	}, nil)
	require.NoError(t, err)

	require.NoError(t, store.TestConnection(context.Background()))
	assert.Empty(t, objects)

	origKey, err := store.PutOriginal("png", []byte("png-bytes"))
	require.NoError(t, err)
	assert.Contains(t, objects, "/bucket-a/gallery/orig/"+origKey)

	rc, size, _, err := store.OpenOriginal(context.Background(), origKey)
	require.NoError(t, err)
	got, err := io.ReadAll(rc)
	require.NoError(t, err)
	require.NoError(t, rc.Close())
	assert.Equal(t, int64(len("png-bytes")), size)
	assert.Equal(t, []byte("png-bytes"), got)

	require.NoError(t, store.DeleteOriginal(origKey))
	_, _, _, err = store.OpenOriginal(context.Background(), origKey)
	assert.Error(t, err)

	for _, h := range seenAuth {
		assert.Contains(t, h, "AWS4-HMAC-SHA256 Credential=test-key/")
		assert.Contains(t, h, "/test-region/s3/aws4_request")
	}

	s3Cfg := Config{
		StorageBackend:    "s3",
		PrivateQuotaBytes: 1 << 30,
		MaxTotalBytes:     100 << 30,
	}
	snap := BuildQuotaSnapshot(s3Cfg, model.GalleryQuotaUsage{TotalPublicUsed: 10 << 30}, DiskStats{})
	assert.Equal(t, int64(0), snap.ReserveBytes)
	assert.Equal(t, int64(90)<<30, snap.PublicRemainingBytes)
}

func TestMultiStorageMountsFallbackToggleAndSecretRedaction(t *testing.T) {
	localDir := t.TempDir()
	primaryObjects := map[string][]byte{}
	secondaryObjects := map[string][]byte{}
	makeSrv := func(objects map[string][]byte) *httptest.Server {
		return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			switch r.Method {
			case http.MethodPut:
				body, err := io.ReadAll(r.Body)
				if err != nil {
					w.WriteHeader(http.StatusBadRequest)
					return
				}
				objects[r.URL.Path] = body
				w.WriteHeader(http.StatusOK)
			case http.MethodGet:
				data, ok := objects[r.URL.Path]
				if !ok {
					w.WriteHeader(http.StatusNotFound)
					return
				}
				_, _ = w.Write(data)
			case http.MethodDelete:
				delete(objects, r.URL.Path)
				w.WriteHeader(http.StatusNoContent)
			default:
				w.WriteHeader(http.StatusMethodNotAllowed)
			}
		}))
	}
	primarySrv := makeSrv(primaryObjects)
	defer primarySrv.Close()
	secondarySrv := makeSrv(secondaryObjects)
	defer secondarySrv.Close()

	// Seed a file directly into local disk and into secondary S3.
	localStore, err := NewLocalDiskStorage(localDir)
	require.NoError(t, err)
	localKey, err := localStore.PutOriginal("png", []byte("from-local"))
	require.NoError(t, err)

	secondaryStore, err := NewS3Storage(S3Config{
		Endpoint:        secondarySrv.URL,
		Region:          "auto",
		Bucket:          "sec",
		Prefix:          "gallery",
		AccessKeyID:     "sec-ak",
		SecretAccessKey: "sec-sk",
	}, nil)
	require.NoError(t, err)
	secKey, err := secondaryStore.PutOriginal("png", []byte("from-secondary"))
	require.NoError(t, err)

	mounts := []StorageMount{
		{
			ID:              "m-primary",
			Name:            "Primary S3",
			Backend:         "s3",
			Enabled:         true,
			IsActive:        true,
			Endpoint:        primarySrv.URL,
			Region:          "auto",
			Bucket:          "pri",
			Prefix:          "gallery",
			AccessKeyID:     "pri-ak",
			SecretAccessKey: "pri-sk",
			MaxTotalBytes:   100 << 30,
		},
		{
			ID:              "m-secondary",
			Name:            "Secondary S3",
			Backend:         "s3",
			Enabled:         true,
			IsActive:        false,
			Endpoint:        secondarySrv.URL,
			Region:          "auto",
			Bucket:          "sec",
			Prefix:          "gallery",
			AccessKeyID:     "sec-ak",
			SecretAccessKey: "sec-sk",
		},
		{
			ID:      LocalMountID,
			Name:    "Local Disk",
			Backend: "local",
			Enabled: true,
		},
	}

	// DTOs must never expose secret keys.
	dtos := ToStorageMountDTOs(mounts)
	require.Len(t, dtos, 3)
	assert.True(t, dtos[0].SecretConfigured)
	assert.Equal(t, "m-primary", ActiveStorageMountID(mounts))

	multi, err := NewMultiGalleryStorage(localDir, mounts)
	require.NoError(t, err)

	// Writes go strictly to active mount.
	newKey, err := multi.PutOriginal("png", []byte("from-primary"))
	require.NoError(t, err)
	assert.Contains(t, primaryObjects, "/pri/gallery/orig/"+newKey)
	assert.NotContains(t, secondaryObjects, "/sec/gallery/orig/"+newKey)

	// Reads fall back across enabled mounts in order.
	for _, tc := range []struct {
		key  string
		want string
	}{
		{newKey, "from-primary"},
		{secKey, "from-secondary"},
		{localKey, "from-local"},
	} {
		rc, _, _, err := multi.OpenOriginal(context.Background(), tc.key)
		require.NoError(t, err)
		got, err := io.ReadAll(rc)
		require.NoError(t, err)
		require.NoError(t, rc.Close())
		assert.Equal(t, []byte(tc.want), got)
	}

	// Disabling secondary S3 and local disk stops fallback reads from them.
	sigBefore := StorageMountsSignature(localDir, mounts)
	mounts[1].Enabled = false
	mounts[2].Enabled = false
	assert.NotEqual(t, sigBefore, StorageMountsSignature(localDir, mounts))

	restricted, err := NewMultiGalleryStorage(localDir, mounts)
	require.NoError(t, err)
	_, _, _, err = restricted.OpenOriginal(context.Background(), secKey)
	assert.ErrorIs(t, err, ErrObjectNotFound)
	_, _, _, err = restricted.OpenOriginal(context.Background(), localKey)
	assert.ErrorIs(t, err, ErrObjectNotFound)

	// Disabling the active mount clears active target and rejects new writes.
	mounts[0].Enabled = false
	normalized := NormalizeStorageMounts(mounts)
	assert.Empty(t, ActiveStorageMountID(normalized))
	noActive, err := NewMultiGalleryStorage(localDir, normalized)
	require.NoError(t, err)
	_, err = noActive.PutOriginal("png", []byte("blocked"))
	assert.ErrorIs(t, err, ErrNoActiveStore)
}

func TestDiscordSyncHelpersAndForumPagination(t *testing.T) {
	assert.True(t, isAllowedDiscordMediaURL("https://cdn.discordapp.com/attachments/1/2/a.png"))
	assert.True(t, isAllowedDiscordMediaURL("https://media.discordapp.net/attachments/1/2/a.webp"))
	assert.False(t, isAllowedDiscordMediaURL("http://cdn.discordapp.com/attachments/1/2/a.png"))
	assert.False(t, isAllowedDiscordMediaURL("https://evil.example/a.png"))
	assert.True(t, IsValidDiscordSnowflake("1587426707508437036"))
	assert.False(t, IsValidDiscordSnowflake("abc"))

	var checkedPaths []string
	var uploaded []string
	pngWithMeta := makeSamplePNGWithText(t, 16, 16, [][2]string{
		{"Source", "NovelAI Diffusion V5"},
		{"Comment", `{"prompt":"1girl, masterpiece","steps":28}`},
	})
	pngZipMeta := makeSamplePNGWithText(t, 20, 12, [][2]string{
		{"Source", "NovelAI Diffusion V5"},
		{"Comment", `{"prompt":"1boy, archived","steps":28}`},
	})
	pngNoMeta := makeSamplePNGWithText(t, 16, 16, nil)

	var zipBuf bytes.Buffer
	zw := zip.NewWriter(&zipBuf)
	for _, entry := range []struct {
		name string
		data []byte
	}{
		{"pack/art_in_zip.png", pngZipMeta},
		{"pack/dup_in_zip.png", pngZipMeta},
		{"pack/shot_in_zip.png", pngNoMeta},
	} {
		w, err := zw.Create(entry.name)
		require.NoError(t, err)
		_, err = w.Write(entry.data)
		require.NoError(t, err)
	}
	require.NoError(t, zw.Close())
	zipBytes := zipBuf.Bytes()
	zipEntrySum := sha256.Sum256(pngZipMeta)
	zipEntrySha := hex.EncodeToString(zipEntrySum[:])

	discordSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		assert.Equal(t, "Bot dc-secret", r.Header.Get("Authorization"))
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/guilds/111111111111111111/threads/active":
			_, _ = io.WriteString(w, `{"threads":[{"id":"333333333333333333","parent_id":"222222222222222222","name":"Thread Alpha","type":11,"last_message_id":"500000000000000004"}]}`)
		case "/channels/222222222222222222":
			_, _ = io.WriteString(w, `{"id":"222222222222222222","guild_id":"111111111111111111","name":"forum-showcase","type":15,"nsfw":true}`)
		case "/channels/222222222222222222/threads/archived/public":
			_, _ = io.WriteString(w, `{"threads":[],"has_more":false}`)
		case "/channels/333333333333333333/messages":
			_, _ = io.WriteString(w, fmt.Sprintf(`[
				{"id":"500000000000000004","timestamp":"2026-12-30T09:02:00Z","author":{"id":"444444444444444444","username":"alice","global_name":"Alice"},"attachments":[{"id":"600000000000000004","filename":"pack.zip","content_type":"application/zip","url":"https://cdn.discordapp.com/attachments/3/5/pack.zip","size":%d}]},
				{"id":"500000000000000003","timestamp":"2026-12-30T09:01:00Z","author":{"id":"444444444444444444","username":"alice","global_name":"Alice"},"attachments":[{"id":"600000000000000003","filename":"Screenshot_1.png","content_type":"image/png","url":"https://cdn.discordapp.com/attachments/3/5/shot.png","size":%d}]},
				{"id":"500000000000000002","timestamp":"2026-12-30T09:00:00Z","author":{"id":"444444444444444444","username":"alice","global_name":"Alice"},"attachments":[{"id":"600000000000000002","filename":"art.png","content_type":"image/png","url":"https://cdn.discordapp.com/attachments/3/5/art.png","size":%d}]},
				{"id":"500000000000000001","timestamp":"2026-12-30T08:00:00Z","author":{"id":"444444444444444444","username":"alice","bot":true},"attachments":[{"id":"600000000000000001","filename":"skip.png","content_type":"image/png","url":"https://cdn.discordapp.com/attachments/3/5/skip.png","size":%d}]}
			]`, len(zipBytes), len(pngNoMeta), len(pngWithMeta), len(pngWithMeta)))
		default:
			http.NotFound(w, r)
		}
	}))
	defer discordSrv.Close()

	stateStore := &memDiscordStateStore{states: make(map[string]DiscordStreamState)}
	sink := &memDiscordIngestSink{
		onCheck: func(paths []string) {
			checkedPaths = append(checkedPaths, paths...)
		},
		onIngest: func(meta DiscordIngestMeta, _ []byte) string {
			uploaded = append(uploaded, fmt.Sprintf("%s|%s|%t", meta.SourcePath, meta.GalleryName, meta.IsR18))
			return "created"
		},
	}

	syncer, err := NewDiscordSyncer(DiscordSyncConfig{
		Enabled: true,
		GuildID: "111111111111111111",
		Channels: []DiscordSyncChannelConfig{
			{ChannelID: "222222222222222222", ThreadAsCollection: true},
		},
	}, "dc-secret", Config{
		MaxFileBytes:      DefaultMaxFileBytes,
		MaxArchiveBytes:   DefaultMaxArchiveBytes,
		MaxArchiveEntries: DefaultMaxArchiveEntries,
		MaxExtractedBytes: DefaultMaxExtractedBytes,
	}, stateStore, sink, nil)
	require.NoError(t, err)
	syncer.discordAPIBase = discordSrv.URL
	syncer.mediaClient = &http.Client{
		Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
			body := pngWithMeta
			switch req.URL.Path {
			case "/attachments/3/5/shot.png":
				body = pngNoMeta
			case "/attachments/3/5/pack.zip":
				body = zipBytes
			}
			return &http.Response{
				StatusCode: http.StatusOK,
				Body:       io.NopCloser(bytes.NewReader(body)),
				Header:     make(http.Header),
			}, nil
		}),
	}

	stats, err := syncer.SyncOnce(context.Background())
	require.NoError(t, err)
	assert.Equal(t, 2, stats.Created)
	assert.Equal(t, 1, stats.Dup)
	assert.Equal(t, 2, stats.Skipped)
	assert.Contains(t, checkedPaths, "discord:111111111111111111/333333333333333333/500000000000000004/600000000000000004/"+zipEntrySha)
	assert.Equal(t, []string{
		"discord:111111111111111111/333333333333333333/500000000000000004/600000000000000004/" + zipEntrySha + "|Thread Alpha|true",
		"discord:111111111111111111/333333333333333333/500000000000000002/600000000000000002|Thread Alpha|true",
	}, uploaded)

	st := stateStore.states["333333333333333333"]
	assert.True(t, st.BackfillDone)
	assert.Equal(t, "500000000000000004", st.LastMessageID)
}

type memDiscordStateStore struct {
	states map[string]DiscordStreamState
}

func (m *memDiscordStateStore) Load(_ context.Context, streamID string) (DiscordStreamState, error) {
	return m.states[streamID], nil
}

func (m *memDiscordStateStore) Save(_ context.Context, streamID string, state DiscordStreamState) error {
	m.states[streamID] = state
	return nil
}

type memDiscordIngestSink struct {
	onCheck  func([]string)
	onIngest func(DiscordIngestMeta, []byte) string
}

func (m *memDiscordIngestSink) ExistingSources(_ context.Context, paths []string) (map[string]bool, error) {
	if m.onCheck != nil {
		m.onCheck(paths)
	}
	return map[string]bool{}, nil
}

func (m *memDiscordIngestSink) Ingest(_ context.Context, meta DiscordIngestMeta, fileBytes []byte) (string, error) {
	return m.onIngest(meta, fileBytes), nil
}

type roundTripFunc func(*http.Request) (*http.Response, error)

func (fn roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) {
	return fn(r)
}

func TestParseStrictNovelAIMetadataSharedFixtures(t *testing.T) {
	rawJSON, err := os.ReadFile("../../extension/__tests__/fixtures/novelai-meta-cases.json")
	require.NoError(t, err)

	type chunkSpec struct {
		Type       string `json:"type"`
		Key        string `json:"key"`
		Value      string `json:"value"`
		Compressed bool   `json:"compressed"`
	}
	type fixtureCase struct {
		Name         string      `json:"name"`
		Kind         string      `json:"kind"`
		Filename     string      `json:"filename"`
		Chunks       []chunkSpec `json:"chunks"`
		ExtraChunks  []chunkSpec `json:"extraChunks"`
		Magic        string      `json:"magic"`
		Width        int         `json:"width"`
		Height       int         `json:"height"`
		Payload      string      `json:"payload"`
		Endian       string      `json:"endian"`
		Encoding     string      `json:"encoding"`
		TagType      uint16      `json:"tagType"`
		UserComment  string      `json:"userComment"`
		ExpectMatch  bool        `json:"expectMatch"`
		ExpectModel  string      `json:"expectModel"`
		ExpectPrompt string      `json:"expectPrompt"`
		ExpectSeed   string      `json:"expectSeed"`
		ExpectR18    bool        `json:"expectR18"`
	}

	var cases []fixtureCase
	require.NoError(t, common.Unmarshal(rawJSON, &cases))
	require.NotEmpty(t, cases)

	appendChunks := func(base []byte, specs []chunkSpec) []byte {
		if len(specs) == 0 {
			return base
		}
		var out bytes.Buffer
		out.Write(base[:len(base)-12])
		for _, spec := range specs {
			var payload bytes.Buffer
			switch spec.Type {
			case "tEXt":
				payload.WriteString(spec.Key)
				payload.WriteByte(0)
				payload.WriteString(spec.Value)
			case "zTXt":
				var zBuf bytes.Buffer
				zw := zlib.NewWriter(&zBuf)
				_, err := zw.Write([]byte(spec.Value))
				require.NoError(t, err)
				require.NoError(t, zw.Close())
				payload.WriteString(spec.Key)
				payload.Write([]byte{0, 0})
				payload.Write(zBuf.Bytes())
			case "iTXt":
				payload.WriteString(spec.Key)
				payload.WriteByte(0)
				if spec.Compressed {
					payload.Write([]byte{1, 0, 0, 0})
					var zBuf bytes.Buffer
					zw := zlib.NewWriter(&zBuf)
					_, err := zw.Write([]byte(spec.Value))
					require.NoError(t, err)
					require.NoError(t, zw.Close())
					payload.Write(zBuf.Bytes())
				} else {
					payload.Write([]byte{0, 0, 0, 0})
					payload.WriteString(spec.Value)
				}
			}
			writePNGChunk(&out, spec.Type, payload.Bytes())
		}
		out.Write(base[len(base)-12:])
		return out.Bytes()
	}

	makeStealthRGB := func(w, h int, magic string, payload []byte) []byte {
		var packet bytes.Buffer
		packet.WriteString(magic)
		var lenBuf [4]byte
		binary.BigEndian.PutUint32(lenBuf[:], uint32(len(payload)*8))
		packet.Write(lenBuf[:])
		packet.Write(payload)
		raw := packet.Bytes()
		img := image.NewRGBA(image.Rect(0, 0, w, h))
		for y := range h {
			for x := range w {
				img.SetRGBA(x, y, color.RGBA{R: 40, G: 80, B: 120, A: 255})
			}
		}
		for byteIdx, b := range raw {
			for bitIdx := range 8 {
				bit := (b >> uint(7-bitIdx)) & 1
				pos := byteIdx*8 + bitIdx
				pixelIdx := pos / 3
				ch := pos % 3
				x := pixelIdx / h
				y := pixelIdx % h
				c := img.RGBAAt(x, y)
				switch ch {
				case 0:
					c.R = (c.R & 0xFE) | bit
				case 1:
					c.G = (c.G & 0xFE) | bit
				case 2:
					c.B = (c.B & 0xFE) | bit
				}
				img.SetRGBA(x, y, c)
			}
		}
		var out bytes.Buffer
		require.NoError(t, png.Encode(&out, img))
		return out.Bytes()
	}

	buildWebP := func(tc fixtureCase) []byte {
		var order binary.ByteOrder = binary.BigEndian
		endianTag := "MM"
		if tc.Endian == "little" {
			order = binary.LittleEndian
			endianTag = "II"
		}
		var uc bytes.Buffer
		if tc.Encoding == "utf16" {
			uc.WriteString("UNICODE\x00")
			for _, code := range utf16.Encode([]rune(tc.UserComment)) {
				var b [2]byte
				order.PutUint16(b[:], code)
				uc.Write(b[:])
			}
		} else {
			uc.WriteString("ASCII\x00\x00\x00")
			uc.WriteString(tc.UserComment)
		}
		var tiff bytes.Buffer
		var u16b [2]byte
		var u32b [4]byte
		tiff.WriteString(endianTag)
		order.PutUint16(u16b[:], 42)
		tiff.Write(u16b[:])
		order.PutUint32(u32b[:], 8)
		tiff.Write(u32b[:])
		order.PutUint16(u16b[:], 1)
		tiff.Write(u16b[:])
		order.PutUint16(u16b[:], 0x9286)
		tiff.Write(u16b[:])
		tagType := tc.TagType
		if tagType == 0 {
			tagType = 7
		}
		order.PutUint16(u16b[:], tagType)
		tiff.Write(u16b[:])
		order.PutUint32(u32b[:], uint32(uc.Len()))
		tiff.Write(u32b[:])
		order.PutUint32(u32b[:], 26)
		tiff.Write(u32b[:])
		order.PutUint32(u32b[:], 0)
		tiff.Write(u32b[:])
		tiff.Write(uc.Bytes())

		var webp bytes.Buffer
		webp.WriteString("RIFF")
		binary.LittleEndian.PutUint32(u32b[:], uint32(4+8+tiff.Len()+(tiff.Len()&1)))
		webp.Write(u32b[:])
		webp.WriteString("WEBPEXIF")
		binary.LittleEndian.PutUint32(u32b[:], uint32(tiff.Len()))
		webp.Write(u32b[:])
		webp.Write(tiff.Bytes())
		if tiff.Len()&1 == 1 {
			webp.WriteByte(0)
		}
		return webp.Bytes()
	}

	buildJPEG := func(userComment string) []byte {
		uc := append([]byte("ASCII\x00\x00\x00"), []byte(userComment)...)
		var tiff bytes.Buffer
		var u16b [2]byte
		var u32b [4]byte
		tiff.WriteString("II")
		binary.LittleEndian.PutUint16(u16b[:], 42)
		tiff.Write(u16b[:])
		binary.LittleEndian.PutUint32(u32b[:], 8)
		tiff.Write(u32b[:])
		binary.LittleEndian.PutUint16(u16b[:], 1)
		tiff.Write(u16b[:])
		binary.LittleEndian.PutUint16(u16b[:], 0x9286)
		tiff.Write(u16b[:])
		binary.LittleEndian.PutUint16(u16b[:], 7)
		tiff.Write(u16b[:])
		binary.LittleEndian.PutUint32(u32b[:], uint32(len(uc)))
		tiff.Write(u32b[:])
		binary.LittleEndian.PutUint32(u32b[:], 26)
		tiff.Write(u32b[:])
		binary.LittleEndian.PutUint32(u32b[:], 0)
		tiff.Write(u32b[:])
		tiff.Write(uc)

		payloadLen := 6 + tiff.Len() + 2
		var out bytes.Buffer
		out.Write([]byte{0xFF, 0xD8, 0xFF, 0xE1})
		binary.BigEndian.PutUint16(u16b[:], uint16(payloadLen))
		out.Write(u16b[:])
		out.WriteString("Exif\x00\x00")
		out.Write(tiff.Bytes())
		out.Write([]byte{0xFF, 0xD9})
		return out.Bytes()
	}

	for _, tc := range cases {
		t.Run(tc.Name, func(t *testing.T) {
			var data []byte
			switch tc.Kind {
			case "png_text":
				base := makeSamplePNGWithText(t, 16, 16, nil)
				data = appendChunks(base, tc.Chunks)
			case "png_stealth":
				var base []byte
				if tc.Magic == "stealth_rgbinfo" {
					base = makeStealthRGB(tc.Width, tc.Height, tc.Magic, []byte(tc.Payload))
				} else {
					base = makeSamplePNGWithStealthAlpha(t, tc.Width, tc.Height, tc.Magic, []byte(tc.Payload))
				}
				data = appendChunks(base, tc.ExtraChunks)
			case "webp_exif":
				data = buildWebP(tc)
			case "jpeg_exif":
				data = buildJPEG(tc.UserComment)
			default:
				t.Fatalf("unknown fixture kind: %s", tc.Kind)
			}
			meta, ok := ParseStrictNovelAIMetadata(data, tc.Filename)
			assert.Equal(t, tc.ExpectMatch, ok)
			if tc.ExpectMatch {
				assert.Equal(t, tc.ExpectModel, meta.Model)
				assert.Equal(t, tc.ExpectPrompt, meta.Prompt)
				assert.Equal(t, tc.ExpectSeed, meta.Seed)
				assert.Equal(t, tc.ExpectR18, meta.AutoR18Hint)
			}
		})
	}
}
