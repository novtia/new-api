package router

import (
	"bytes"
	"encoding/binary"
	"image"
	"image/color"
	"image/png"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/service/gallery"
	"github.com/gin-gonic/gin"
	"github.com/glebarez/sqlite"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

func TestGalleryMediaDragURLRouteAndCORS(t *testing.T) {
	gin.SetMode(gin.TestMode)
	t.Setenv("GALLERY_SIGNING_SECRET", "router-drag-test-secret")
	dir := t.TempDir()
	t.Setenv("GALLERY_STORAGE_DIR", dir)
	t.Setenv("GALLERY_STORAGE_BACKEND", "local")

	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	require.NoError(t, err)
	require.NoError(t, db.AutoMigrate(&model.Option{}, &model.GalleryArtwork{}))
	origDB := model.DB
	model.DB = db
	t.Cleanup(func() { model.DB = origDB })

	store, err := gallery.NewLocalDiskStorage(dir)
	require.NoError(t, err)
	payload := []byte("\x89PNG\r\n\x1a\nfake-png-bytes")
	key, err := store.PutOriginal("png", payload)
	require.NoError(t, err)
	privKey, err := store.PutOriginal("png", payload)
	require.NoError(t, err)

	now := common.GetTimestamp()
	pubArt := model.GalleryArtwork{
		OwnerId:             7,
		Title:               "Public",
		OriginalFilename:    "pub.png",
		Visibility:          model.GalleryVisibilityPublic,
		EffectiveVisibility: model.GalleryVisibilityPublic,
		Width:               10,
		Height:              10,
		MimeType:            "image/png",
		SizeBytes:           int64(len(payload)),
		StorageKey:          key,
		Sha256:              strings.Repeat("a", 64),
		CreatedAt:           now,
		UpdatedAt:           now,
	}
	privArt := model.GalleryArtwork{
		OwnerId:             7,
		Title:               "Private",
		OriginalFilename:    "priv.png",
		Visibility:          model.GalleryVisibilityPrivate,
		EffectiveVisibility: model.GalleryVisibilityPrivate,
		Width:               10,
		Height:              10,
		MimeType:            "image/png",
		SizeBytes:           int64(len(payload)),
		StorageKey:          privKey,
		Sha256:              strings.Repeat("b", 64),
		CreatedAt:           now,
		UpdatedAt:           now,
	}
	require.NoError(t, db.Create(&pubArt).Error)
	require.NoError(t, db.Create(&privArt).Error)

	r := gin.New()
	SetGalleryMediaRouter(r)

	// OPTIONS preflight exposes CORS headers without credentials.
	optRec := httptest.NewRecorder()
	optReq := httptest.NewRequest(http.MethodOptions, "/api/gallery-media/1/file", nil)
	r.ServeHTTP(optRec, optReq)
	assert.Equal(t, http.StatusNoContent, optRec.Code)
	assert.Equal(t, "*", optRec.Header().Get("Access-Control-Allow-Origin"))
	assert.Equal(t, "cross-origin", optRec.Header().Get("Cross-Origin-Resource-Policy"))
	assert.Empty(t, optRec.Header().Get("Access-Control-Allow-Credentials"))

	// Both public and private signed drag URLs serve raw bytes with CORS without requiring cookies.
	for _, art := range []model.GalleryArtwork{pubArt, privArt} {
		dragURL := gallery.SignDragFileURL(art.Id, art.OwnerId, art.EffectiveVisibility)
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, dragURL, nil))
		require.Equal(t, http.StatusOK, rec.Code)
		assert.Equal(t, payload, rec.Body.Bytes())
		assert.Equal(t, "image/png", rec.Header().Get("Content-Type"))
		assert.Equal(t, "*", rec.Header().Get("Access-Control-Allow-Origin"))
		assert.Equal(t, "cross-origin", rec.Header().Get("Cross-Origin-Resource-Policy"))
		assert.Equal(t, "no-referrer", rec.Header().Get("Referrer-Policy"))
		assert.Contains(t, rec.Header().Get("Content-Disposition"), "inline; filename*=UTF-8''")
		assert.Contains(t, rec.Header().Get("Content-Disposition"), art.OriginalFilename)

		headRec := httptest.NewRecorder()
		r.ServeHTTP(headRec, httptest.NewRequest(http.MethodHead, dragURL, nil))
		assert.Equal(t, http.StatusOK, headRec.Code)
		assert.Equal(t, "*", headRec.Header().Get("Access-Control-Allow-Origin"))
		assert.Empty(t, headRec.Body.Bytes())
	}

	// Invalid signature fails closed with no CORS headers.
	badRec := httptest.NewRecorder()
	r.ServeHTTP(badRec, httptest.NewRequest(http.MethodGet, "/api/gallery-media/1/file?exp=9999999999&sig=bad&mode=drag", nil))
	assert.Equal(t, http.StatusUnauthorized, badRec.Code)
	assert.Empty(t, badRec.Header().Get("Access-Control-Allow-Origin"))

	// Switching a public artwork to private immediately invalidates its previously signed public drag URL.
	oldPubDragURL := gallery.SignDragFileURL(pubArt.Id, pubArt.OwnerId, model.GalleryVisibilityPublic)
	require.NoError(t, db.Model(&pubArt).Update("effective_visibility", model.GalleryVisibilityPrivate).Error)
	revokedRec := httptest.NewRecorder()
	r.ServeHTTP(revokedRec, httptest.NewRequest(http.MethodGet, oldPubDragURL, nil))
	assert.Equal(t, http.StatusNotFound, revokedRec.Code)
	assert.Empty(t, revokedRec.Header().Get("Access-Control-Allow-Origin"))

	// Legacy non-standard WebP artwork with metadata has only its EXIF chunk washed in place (stays image/webp).
	vp8lData := []byte{
		0x2f, 0x00, 0x00, 0x00, 0x00, 0x07, 0x50, 0xfd, 0x01, 0x08, 0xfe, 0x01, 0x00, 0x00,
	}
	webpRaw := make([]byte, 0, 20+len(vp8lData))
	webpRaw = append(webpRaw, "RIFF"...)
	webpRaw = binary.LittleEndian.AppendUint32(webpRaw, uint32(4+8+len(vp8lData)))
	webpRaw = append(webpRaw, "WEBPVP8L"...)
	webpRaw = binary.LittleEndian.AppendUint32(webpRaw, uint32(len(vp8lData)))
	webpRaw = append(webpRaw, vp8lData...)

	webpKey, err := store.PutOriginal("webp", webpRaw)
	require.NoError(t, err)
	steps := 28
	scale := 6.0
	legacyArt := model.GalleryArtwork{
		OwnerId:             7,
		Title:               "Legacy WebP",
		OriginalFilename:    "legacy.webp",
		Visibility:          model.GalleryVisibilityPublic,
		EffectiveVisibility: model.GalleryVisibilityPublic,
		Width:               16,
		Height:              12,
		MimeType:            "image/webp",
		SizeBytes:           int64(len(webpRaw)),
		StorageKey:          webpKey,
		Sha256:              strings.Repeat("c", 64),
		Model:               "nai-diffusion-5-full",
		Steps:               &steps,
		Scale:               &scale,
		Sampler:             "k_euler_ancestral",
		NoiseSchedule:       "karras",
		Seed:                "123456789",
		Prompt:              "1girl, sunny",
		Undesired:           "lowres",
		HasMetadata:         true,
		CreatedAt:           now,
		UpdatedAt:           now,
	}
	require.NoError(t, db.Create(&legacyArt).Error)
	legacyDragURL := gallery.SignDragFileURL(legacyArt.Id, legacyArt.OwnerId, legacyArt.EffectiveVisibility)
	convRec := httptest.NewRecorder()
	r.ServeHTTP(convRec, httptest.NewRequest(http.MethodGet, legacyDragURL, nil))
	require.Equal(t, http.StatusOK, convRec.Code)
	assert.Equal(t, "image/webp", convRec.Header().Get("Content-Type"))
	assert.Contains(t, convRec.Header().Get("Content-Disposition"), "legacy.webp")
	assert.True(t, gallery.HasStandardNovelAIWebPExif(convRec.Body.Bytes()))
	parsed := gallery.ParseImageMetadata(convRec.Body.Bytes(), "legacy.webp")
	assert.True(t, parsed.HasMetadata)
	assert.Equal(t, "123456789", parsed.Seed)
	assert.Equal(t, "1girl, sunny", parsed.Prompt)

	// Legacy PNG artwork missing standard NovelAI tEXt chunks gets canonical chunks injected on the fly.
	img := image.NewRGBA(image.Rect(0, 0, 8, 8))
	img.Set(0, 0, color.RGBA{R: 10, G: 20, B: 30, A: 255})
	var plainPNG bytes.Buffer
	require.NoError(t, png.Encode(&plainPNG, img))
	plainPNGKey, err := store.PutOriginal("png", plainPNG.Bytes())
	require.NoError(t, err)
	legacyPNGArt := model.GalleryArtwork{
		OwnerId:             7,
		Title:               "Legacy PNG",
		OriginalFilename:    "legacy.png",
		Visibility:          model.GalleryVisibilityPublic,
		EffectiveVisibility: model.GalleryVisibilityPublic,
		Width:               8,
		Height:              8,
		MimeType:            "image/png",
		SizeBytes:           int64(plainPNG.Len()),
		StorageKey:          plainPNGKey,
		Sha256:              strings.Repeat("e", 64),
		Model:               "nai-diffusion-5-full",
		Steps:               &steps,
		Scale:               &scale,
		Sampler:             "k_euler_ancestral",
		NoiseSchedule:       "karras",
		Seed:                "987654321",
		Prompt:              "1girl, twilight",
		Undesired:           "lowres",
		HasMetadata:         true,
		CreatedAt:           now,
		UpdatedAt:           now,
	}
	require.NoError(t, db.Create(&legacyPNGArt).Error)
	pngDragURL := gallery.SignDragFileURL(legacyPNGArt.Id, legacyPNGArt.OwnerId, legacyPNGArt.EffectiveVisibility)
	pngRec := httptest.NewRecorder()
	r.ServeHTTP(pngRec, httptest.NewRequest(http.MethodGet, pngDragURL, nil))
	require.Equal(t, http.StatusOK, pngRec.Code)
	assert.Equal(t, "image/png", pngRec.Header().Get("Content-Type"))
	assert.True(t, gallery.HasStandardNovelAIPNGChunks(pngRec.Body.Bytes()))
}
