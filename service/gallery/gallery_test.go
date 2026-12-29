package gallery

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"compress/gzip"
	"context"
	"encoding/binary"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"unicode/utf16"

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
