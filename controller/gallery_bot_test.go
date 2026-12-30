package controller

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"hash/crc32"
	"image"
	"image/color"
	"image/png"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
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

func makeBotTestPNG(t *testing.T, r, g, b uint8) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 16, 16))
	for y := range 16 {
		for x := range 16 {
			img.Set(x, y, color.RGBA{R: r, G: g, B: b, A: 255})
		}
	}
	var buf bytes.Buffer
	require.NoError(t, png.Encode(&buf, img))
	return buf.Bytes()
}

func makeBotTestPNGWithMeta(t *testing.T, r, g, b uint8, comment string) []byte {
	t.Helper()
	raw := makeBotTestPNG(t, r, g, b)
	if comment == "" {
		return raw
	}
	payload := append([]byte("Comment\x00"), []byte(comment)...)
	var lenBuf [4]byte
	binary.BigEndian.PutUint32(lenBuf[:], uint32(len(payload)))
	var chunk bytes.Buffer
	chunk.WriteString("tEXt")
	chunk.Write(payload)
	var crcBuf [4]byte
	binary.BigEndian.PutUint32(crcBuf[:], crc32.ChecksumIEEE(chunk.Bytes()))
	var out bytes.Buffer
	out.Write(raw[:len(raw)-12])
	out.Write(lenBuf[:])
	out.Write(chunk.Bytes())
	out.Write(crcBuf[:])
	out.Write(raw[len(raw)-12:])
	return out.Bytes()
}

func setupGalleryBotTest(t *testing.T) (*gin.Engine, *gorm.DB) {
	t.Helper()
	gin.SetMode(gin.TestMode)
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	require.NoError(t, err)
	require.NoError(t, db.AutoMigrate(
		&model.Option{},
		&model.User{},
		&model.Log{},
		&model.PublicKeyClaim{},
		&model.GalleryUser{},
		&model.GallerySession{},
		&model.GalleryCollection{},
		&model.GalleryArtwork{},
		&model.GalleryFavorite{},
		&model.GalleryQuotaLock{},
		&model.GalleryDiscordSyncState{},
	))
	require.NoError(t, model.EnsureGalleryQuotaLockRow(db))
	require.NoError(t, db.Create(&model.User{
		Id:       1,
		Username: "root",
		Role:     common.RoleRootUser,
		Status:   common.UserStatusEnabled,
	}).Error)

	origDB, origLogDB := model.DB, model.LOG_DB
	model.DB, model.LOG_DB = db, db
	t.Cleanup(func() {
		model.DB, model.LOG_DB = origDB, origLogDB
	})

	origRedis := common.RedisEnabled
	common.RedisEnabled = false
	t.Cleanup(func() { common.RedisEnabled = origRedis })

	galleryStorageMu.Lock()
	origInst, origSig := galleryStorageInst, galleryStorageSig
	galleryStorageInst, galleryStorageSig = nil, ""
	galleryStorageMu.Unlock()
	t.Cleanup(func() {
		galleryStorageMu.Lock()
		galleryStorageInst, galleryStorageSig = origInst, origSig
		galleryStorageMu.Unlock()
	})

	common.OptionMapRWMutex.Lock()
	origOpt := common.OptionMap
	common.OptionMap = map[string]string{}
	common.OptionMapRWMutex.Unlock()
	t.Cleanup(func() {
		common.OptionMapRWMutex.Lock()
		common.OptionMap = origOpt
		common.OptionMapRWMutex.Unlock()
	})

	t.Setenv("GALLERY_STORAGE_DIR", t.TempDir())
	t.Setenv("GALLERY_SAFETY_RESERVE_BYTES", "0")

	r := gin.New()
	bot := r.Group("/api/gallery/bot")
	bot.Use(GalleryBotAuth())
	bot.POST("/check", CheckGalleryBotSources)
	bot.POST("/ingest", IngestGalleryBotArtwork)

	opt := r.Group("/api/option")
	opt.Use(func(c *gin.Context) {
		c.Set("id", 1)
		c.Set("role", common.RoleRootUser)
		c.Set("username", "root")
		c.Next()
	})
	opt.GET("/", GetOptions)
	opt.PUT("/", UpdateOption)
	opt.GET("/gallery_discord", GetGalleryDiscordSyncConfig)
	opt.PUT("/gallery_discord", UpdateGalleryDiscordSyncConfig)
	opt.POST("/gallery_discord/bot_token/rotate", RotateGalleryBotToken)
	opt.DELETE("/gallery_discord/bot_token", RevokeGalleryBotToken)
	return r, db
}

func doBotMultipartUpload(t *testing.T, r *gin.Engine, token string, fields map[string]string, filename string, fileBytes []byte) *httptest.ResponseRecorder {
	t.Helper()
	var buf bytes.Buffer
	w := multipart.NewWriter(&buf)
	for k, v := range fields {
		require.NoError(t, w.WriteField(k, v))
	}
	part, err := w.CreateFormFile("file", filename)
	require.NoError(t, err)
	_, err = part.Write(fileBytes)
	require.NoError(t, err)
	require.NoError(t, w.Close())

	req := httptest.NewRequest(http.MethodPost, "/api/gallery/bot/ingest", &buf)
	req.Header.Set("Content-Type", w.FormDataContentType())
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	return rec
}

func TestGalleryBotAuthCheckAndIngest(t *testing.T) {
	r, db := setupGalleryBotTest(t)

	// Fail closed when token hash is unset in database.
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/api/gallery/bot/check", strings.NewReader(`{"source_paths":["discord:1/2/3/4"]}`))
	r.ServeHTTP(rec, req)
	assert.Equal(t, http.StatusServiceUnavailable, rec.Code)

	// Rotate bot token through DB-backed endpoint; plaintext is returned once and only SHA-256 hash is persisted.
	rotRec := httptest.NewRecorder()
	r.ServeHTTP(rotRec, httptest.NewRequest(http.MethodPost, "/api/option/gallery_discord/bot_token/rotate", nil))
	require.Equal(t, http.StatusOK, rotRec.Code)
	var rotResp struct {
		Success bool `json:"success"`
		Data    struct {
			Token              string `json:"token"`
			BotTokenConfigured bool   `json:"bot_token_configured"`
		} `json:"data"`
	}
	require.NoError(t, common.Unmarshal(rotRec.Body.Bytes(), &rotResp))
	require.True(t, rotResp.Success)
	require.True(t, rotResp.Data.BotTokenConfigured)
	botToken := rotResp.Data.Token
	require.Len(t, botToken, 64)

	sum := sha256.Sum256([]byte(botToken))
	assert.Equal(t, hex.EncodeToString(sum[:]), gallery.LoadGalleryBotTokenHash())

	// Saving Discord config and token persists in DB and never leaks through GET /api/option/ or GET /api/option/gallery_discord.
	saveRec := httptest.NewRecorder()
	saveReq := httptest.NewRequest(http.MethodPut, "/api/option/gallery_discord", strings.NewReader(`{
		"enabled": true,
		"guild_id": "1587426707508437036",
		"poll_interval_seconds": 45,
		"discord_bot_token": "dc-secret-token-value",
		"channels": [{"channel_id": "1587426709886599254", "thread_as_collection": false, "visibility": "public", "dedup_scope": "public"}]
	}`))
	saveReq.Header.Set("Content-Type", "application/json")
	r.ServeHTTP(saveRec, saveReq)
	require.Equal(t, http.StatusOK, saveRec.Code)
	assert.NotContains(t, saveRec.Body.String(), "dc-secret-token-value")
	assert.Contains(t, saveRec.Body.String(), `"discord_bot_token_configured":true`)

	optsRec := httptest.NewRecorder()
	r.ServeHTTP(optsRec, httptest.NewRequest(http.MethodGet, "/api/option/", nil))
	require.Equal(t, http.StatusOK, optsRec.Code)
	assert.NotContains(t, optsRec.Body.String(), "dc-secret-token-value")
	assert.NotContains(t, optsRec.Body.String(), gallery.OptionDiscordBotToken)
	assert.NotContains(t, optsRec.Body.String(), gallery.OptionGalleryBotTokenHash)
	assert.NotContains(t, optsRec.Body.String(), gallery.OptionDiscordSyncConfig)

	// Generic option update endpoint refuses direct writes to Discord sync options.
	blockRec := httptest.NewRecorder()
	blockReq := httptest.NewRequest(http.MethodPut, "/api/option/", strings.NewReader(`{"key":"GalleryDiscordBotToken","value":"x"}`))
	blockReq.Header.Set("Content-Type", "application/json")
	r.ServeHTTP(blockRec, blockReq)
	assert.Contains(t, blockRec.Body.String(), `"success":false`)

	// Wrong token rejected.
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, "/api/gallery/bot/check", strings.NewReader(`{"source_paths":["discord:1/2/3/4"]}`))
	req.Header.Set("Authorization", "Bearer wrong-token")
	r.ServeHTTP(rec, req)
	assert.Equal(t, http.StatusUnauthorized, rec.Code)

	// Seed a private artwork owned by user 99 with the same bytes as pngShared to verify
	// public Discord dedup never leaks or collides with private uploads.
	pngNoMeta := makeBotTestPNG(t, 5, 6, 7)
	pngShared := makeBotTestPNGWithMeta(t, 10, 20, 30, `{"prompt":"1girl, shared","steps":28}`)
	pngSecond := makeBotTestPNGWithMeta(t, 40, 50, 60, `{"prompt":"1girl, second","steps":28}`)

	// Metadata-less screenshots are skipped by default on bot ingest.
	skipRec := doBotMultipartUpload(t, r, botToken, map[string]string{
		"source_path":      "discord:111111111111111111/222222222222222222/333333333333333329/444444444444444429",
		"discord_user_id":  "999999999999999999",
		"discord_username": "privuser",
		"visibility":       "public",
	}, "Screenshot_1.png", pngNoMeta)
	require.Equal(t, http.StatusOK, skipRec.Code)
	assert.Contains(t, skipRec.Body.String(), `"status":"skipped"`)

	privRec := doBotMultipartUpload(t, r, botToken, map[string]string{
		"source_path":      "discord:111111111111111111/222222222222222222/333333333333333330/444444444444444440",
		"discord_user_id":  "999999999999999999",
		"discord_username": "privuser",
		"visibility":       "private",
	}, "secret.png", pngShared)
	require.Equal(t, http.StatusOK, privRec.Code)
	assert.Contains(t, privRec.Body.String(), `"status":"created"`)

	// First public post from Alice succeeds despite private match, creates shared collection "dc-main",
	// and does not forge LastLoginAt.
	rec1 := doBotMultipartUpload(t, r, botToken, map[string]string{
		"source_path":          "discord:111111111111111111/222222222222222222/333333333333333331/444444444444444441",
		"discord_user_id":      "123456789012345678",
		"discord_username":     "alice",
		"discord_display_name": "Alice",
		"discord_avatar_hash":  "a_1234abcd",
		"gallery_name":         "dc-main",
		"visibility":           "public",
		"is_r18":               "true",
		"dedup_scope":          "public",
		"posted_at":            "1735600000",
	}, "alice.png", pngShared)
	require.Equal(t, http.StatusOK, rec1.Code)
	assert.Contains(t, rec1.Body.String(), `"status":"created"`)

	var alice model.GalleryUser
	require.NoError(t, db.Where("discord_id = ?", "123456789012345678").Take(&alice).Error)
	assert.Equal(t, int64(0), alice.LastLoginAt)

	// Bob posting a different image to the same channel shares the SAME public collection.
	rec2 := doBotMultipartUpload(t, r, botToken, map[string]string{
		"source_path":          "discord:111111111111111111/222222222222222222/333333333333333332/444444444444444442",
		"discord_user_id":      "223456789012345678",
		"discord_username":     "bob",
		"discord_display_name": "Bob",
		"gallery_name":         "dc-main",
		"visibility":           "public",
		"dedup_scope":          "public",
	}, "bob.png", pngSecond)
	require.Equal(t, http.StatusOK, rec2.Code)
	assert.Contains(t, rec2.Body.String(), `"status":"created"`)

	var cols []model.GalleryCollection
	require.NoError(t, db.Where("name = ?", "dc-main").Find(&cols).Error)
	assert.Len(t, cols, 1)

	// Reposting Alice's exact public image under Bob is deduped by public SHA-256.
	dupRec := doBotMultipartUpload(t, r, botToken, map[string]string{
		"source_path":      "discord:111111111111111111/222222222222222222/333333333333333333/444444444444444443",
		"discord_user_id":  "223456789012345678",
		"discord_username": "bob",
		"gallery_name":     "dc-main",
		"visibility":       "public",
		"dedup_scope":      "public",
	}, "repost.png", pngShared)
	require.Equal(t, http.StatusOK, dupRec.Code)
	assert.Contains(t, dupRec.Body.String(), `"status":"dup"`)

	// Check endpoint reports already-imported Discord source path.
	checkRec := httptest.NewRecorder()
	checkReq := httptest.NewRequest(http.MethodPost, "/api/gallery/bot/check", strings.NewReader(`{"source_paths":["discord:111111111111111111/222222222222222222/333333333333333331/444444444444444441","discord:111111111111111111/222222222222222222/999/999"]}`))
	checkReq.Header.Set("Authorization", "Bearer "+botToken)
	r.ServeHTTP(checkRec, checkReq)
	require.Equal(t, http.StatusOK, checkRec.Code)
	assert.Contains(t, checkRec.Body.String(), "discord:111111111111111111/222222222222222222/333333333333333331/444444444444444441")
	assert.NotContains(t, checkRec.Body.String(), "999/999")

	// Banned Discord author is rejected with 403.
	require.NoError(t, db.Create(&model.PublicKeyClaim{
		DiscordId: "323456789012345678",
		PoolType:  model.PublicPoolTypeLLM,
		Banned:    true,
	}).Error)
	banRec := doBotMultipartUpload(t, r, botToken, map[string]string{
		"source_path":      "discord:111111111111111111/222222222222222222/333333333333333334/444444444444444444",
		"discord_user_id":  "323456789012345678",
		"discord_username": "banned",
		"gallery_name":     "dc-main",
		"visibility":       "public",
	}, "ban.png", makeBotTestPNG(t, 70, 80, 90))
	assert.Equal(t, http.StatusForbidden, banRec.Code)

	// Verify DB cursor upsert works idempotently.
	store := dbDiscordStateStore{}
	require.NoError(t, store.Save(context.Background(), "1587426709886599254", gallery.DiscordStreamState{
		BackfillDone:  true,
		LastMessageID: "500000000000000001",
	}))
	require.NoError(t, store.Save(context.Background(), "1587426709886599254", gallery.DiscordStreamState{
		BackfillDone:  true,
		LastMessageID: "500000000000000009",
	}))
	st, err := store.Load(context.Background(), "1587426709886599254")
	require.NoError(t, err)
	assert.True(t, st.BackfillDone)
	assert.Equal(t, "500000000000000009", st.LastMessageID)

	// Revoking external bot token immediately restores fail-closed 503.
	revRec := httptest.NewRecorder()
	r.ServeHTTP(revRec, httptest.NewRequest(http.MethodDelete, "/api/option/gallery_discord/bot_token", nil))
	require.Equal(t, http.StatusOK, revRec.Code)
	recAfterRevoke := httptest.NewRecorder()
	reqAfterRevoke := httptest.NewRequest(http.MethodPost, "/api/gallery/bot/check", strings.NewReader(`{"source_paths":["discord:1/2/3/4"]}`))
	reqAfterRevoke.Header.Set("Authorization", "Bearer "+botToken)
	r.ServeHTTP(recAfterRevoke, reqAfterRevoke)
	assert.Equal(t, http.StatusServiceUnavailable, recAfterRevoke.Code)

	// Verify posted_at timestamp was applied to Alice's artwork.
	var aliceArt model.GalleryArtwork
	require.NoError(t, db.Where("owner_id = ?", alice.Id).Take(&aliceArt).Error)
	assert.Equal(t, int64(1735600000), aliceArt.CreatedAt)
	assert.True(t, aliceArt.IsR18)
	assert.Equal(t, cols[0].Id, *aliceArt.GalleryId)
}

func TestListGalleryArtworksExcludeTags(t *testing.T) {
	r, db := setupGalleryBotTest(t)
	r.GET("/api/gallery/artworks", func(c *gin.Context) {
		c.Set(galleryUserIDContextKey, 1)
		ListGalleryArtworks(c)
	})

	now := common.GetTimestamp()
	seed := []model.GalleryArtwork{
		{
			OwnerId:             1,
			Title:               "Clean sky",
			OriginalFilename:    "clean.png",
			Visibility:          model.GalleryVisibilityPublic,
			EffectiveVisibility: model.GalleryVisibilityPublic,
			Width:               832,
			Height:              1216,
			MimeType:            "image/png",
			StorageKey:          "k-clean",
			Sha256:              strings.Repeat("1", 64),
			Prompt:              "1girl, blue sky, sunlight",
			Undesired:           "nsfw, furry, gore",
			ArtistsJSON:         `["alice"]`,
			CharactersJSON:      `[{"name":"c1","prompt":"white dress"}]`,
			CreatedAt:           now,
			UpdatedAt:           now,
		},
		{
			OwnerId:             1,
			Title:               "Prompt match",
			OriginalFilename:    "prompt.png",
			Visibility:          model.GalleryVisibilityPublic,
			EffectiveVisibility: model.GalleryVisibilityPublic,
			Width:               832,
			Height:              1216,
			MimeType:            "image/png",
			StorageKey:          "k-prompt",
			Sha256:              strings.Repeat("2", 64),
			Prompt:              "1girl, 1.2::NSFW::, night",
			ArtistsJSON:         `["bob"]`,
			CharactersJSON:      `[]`,
			CreatedAt:           now,
			UpdatedAt:           now,
		},
		{
			OwnerId:             1,
			Title:               "Char match",
			OriginalFilename:    "char.png",
			Visibility:          model.GalleryVisibilityPublic,
			EffectiveVisibility: model.GalleryVisibilityPublic,
			Width:               832,
			Height:              1216,
			MimeType:            "image/png",
			StorageKey:          "k-char",
			Sha256:              strings.Repeat("3", 64),
			Prompt:              "1boy, castle",
			ArtistsJSON:         `[]`,
			CharactersJSON:      `[{"name":"hero","prompt":"furry ears, cape"}]`,
			CreatedAt:           now,
			UpdatedAt:           now,
		},
		{
			OwnerId:             1,
			Title:               "Artist match",
			OriginalFilename:    "artist.png",
			Visibility:          model.GalleryVisibilityPublic,
			EffectiveVisibility: model.GalleryVisibilityPublic,
			Width:               832,
			Height:              1216,
			MimeType:            "image/png",
			StorageKey:          "k-artist",
			Sha256:              strings.Repeat("4", 64),
			Prompt:              "landscape",
			ArtistsJSON:         `["BannedArtist"]`,
			CharactersJSON:      `[]`,
			CreatedAt:           now,
			UpdatedAt:           now,
		},
		{
			OwnerId:             1,
			Title:               "Special GORE_100%! tag",
			OriginalFilename:    "special.png",
			Visibility:          model.GalleryVisibilityPublic,
			EffectiveVisibility: model.GalleryVisibilityPublic,
			Width:               832,
			Height:              1216,
			MimeType:            "image/png",
			StorageKey:          "k-special",
			Sha256:              strings.Repeat("5", 64),
			Prompt:              "dark room",
			ArtistsJSON:         `[]`,
			CharactersJSON:      `[]`,
			CreatedAt:           now,
			UpdatedAt:           now,
		},
		{
			OwnerId:             1,
			Title:               "Null fields",
			OriginalFilename:    "null.png",
			Visibility:          model.GalleryVisibilityPublic,
			EffectiveVisibility: model.GalleryVisibilityPublic,
			Width:               832,
			Height:              1216,
			MimeType:            "image/png",
			StorageKey:          "k-null",
			Sha256:              strings.Repeat("6", 64),
			CreatedAt:           now,
			UpdatedAt:           now,
		},
	}
	for i := range seed {
		require.NoError(t, db.Create(&seed[i]).Error)
	}
	require.NoError(t, db.Exec("UPDATE gallery_artworks SET prompt = NULL, artists_json = NULL, characters_json = NULL WHERE storage_key = ?", "k-null").Error)

	queryTitles := func(target string) ([]string, int) {
		t.Helper()
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, target, nil)
		r.ServeHTTP(rec, req)
		require.Equal(t, http.StatusOK, rec.Code)
		var resp struct {
			Success bool `json:"success"`
			Data    struct {
				Items []struct {
					Title string `json:"title"`
				} `json:"items"`
				Total int `json:"total"`
			} `json:"data"`
		}
		require.NoError(t, common.Unmarshal(rec.Body.Bytes(), &resp))
		require.True(t, resp.Success)
		titles := make([]string, 0, len(resp.Data.Items))
		for _, item := range resp.Data.Items {
			titles = append(titles, item.Title)
		}
		return titles, resp.Data.Total
	}

	// Case-insensitive filtering across prompt, characters_json, artists_json, and title
	// keeps undesired-only matches and NULL-column rows.
	titles, total := queryTitles("/api/gallery/artworks?exclude=nsfw&exclude=furry&exclude=bannedartist&exclude=gore_100%25!&exclude=NSFW")
	assert.Equal(t, 2, total)
	assert.ElementsMatch(t, []string{"Clean sky", "Null fields"}, titles)

	// LIKE wildcards are escaped literally so "100%" does not match "1000" and "_" does not match arbitrary characters.
	titles, total = queryTitles("/api/gallery/artworks?exclude=goreX100%25!")
	assert.Equal(t, 6, total)
	assert.Len(t, titles, 6)

	// Combine with artist filter (in-memory pagination branch) to ensure exclude applies consistently.
	titles, total = queryTitles("/api/gallery/artworks?artist=alice&exclude=furry")
	assert.Equal(t, 1, total)
	assert.Equal(t, []string{"Clean sky"}, titles)
}

func makeTestWebPWithExifUserComment(t *testing.T, commentJSON string) []byte {
	t.Helper()
	// Valid 1x1 lossless WebP (VP8L) carrying an old non-standard EXIF chunk.
	// Header: 1x1, no alpha, version 0, valid Huffman stream decoding a single black pixel.
	vp8lData := []byte{
		0x2f, 0x00, 0x00, 0x00, 0x00, 0x88, 0x88, 0xfe, 0x07, 0x00,
	}
	uc := append([]byte("ASCII\x00\x00\x00"), []byte(commentJSON)...)
	var tiff bytes.Buffer
	tiff.WriteString("MM")
	var u16 [2]byte
	var u32 [4]byte
	binary.BigEndian.PutUint16(u16[:], 42)
	tiff.Write(u16[:])
	binary.BigEndian.PutUint32(u32[:], 8)
	tiff.Write(u32[:])
	binary.BigEndian.PutUint16(u16[:], 1)
	tiff.Write(u16[:])
	binary.BigEndian.PutUint16(u16[:], 0x9286)
	tiff.Write(u16[:])
	binary.BigEndian.PutUint16(u16[:], 7)
	tiff.Write(u16[:])
	binary.BigEndian.PutUint32(u32[:], uint32(len(uc)))
	tiff.Write(u32[:])
	binary.BigEndian.PutUint32(u32[:], 26)
	tiff.Write(u32[:])
	binary.BigEndian.PutUint32(u32[:], 0)
	tiff.Write(u32[:])
	tiff.Write(uc)

	var body bytes.Buffer
	body.WriteString("WEBPVP8L")
	binary.LittleEndian.PutUint32(u32[:], uint32(len(vp8lData)))
	body.Write(u32[:])
	body.Write(vp8lData)
	body.WriteString("EXIF")
	binary.LittleEndian.PutUint32(u32[:], uint32(tiff.Len()))
	body.Write(u32[:])
	body.Write(tiff.Bytes())
	if tiff.Len()%2 == 1 {
		body.WriteByte(0)
	}

	var out bytes.Buffer
	out.WriteString("RIFF")
	binary.LittleEndian.PutUint32(u32[:], uint32(body.Len()))
	out.Write(u32[:])
	out.Write(body.Bytes())
	return out.Bytes()
}

func TestSaveGalleryArtworkWashesWebPExifInPlace(t *testing.T) {
	_, db := setupGalleryBotTest(t)
	user, err := model.UpsertGalleryDiscordUser(db, "423456789012345678", "alice", "Alice", "")
	require.NoError(t, err)
	dir := t.TempDir()
	store, err := gallery.NewLocalDiskStorage(dir)
	require.NoError(t, err)
	cfg := gallery.Config{
		StorageDir:         dir,
		PrivateQuotaBytes:  1 << 30,
		MaxTotalBytes:      10 << 30,
		SafetyReserveBytes: 0,
		MaxFileBytes:       20 << 20,
		MaxImagePixels:     40_000_000,
		MaxImageEdge:       8192,
	}

	webpBytes := makeTestWebPWithExifUserComment(t, `{"Source":"NovelAI Diffusion V5","Comment":"{\"prompt\":\"1girl, sunlit\",\"uc\":\"lowres\",\"steps\":28,\"scale\":6,\"sampler\":\"k_euler_ancestral\",\"noise_schedule\":\"karras\",\"seed\":555666}"}`)
	require.False(t, gallery.HasStandardNovelAIWebPExif(webpBytes))

	res := saveGalleryArtwork(cfg, store, saveArtworkParams{
		UserID:     user.Id,
		Filename:   "sample.webp",
		Visibility: model.GalleryVisibilityPublic,
		Dedup:      true,
		Data:       webpBytes,
	})
	require.Equal(t, "created", res.Status)

	var saved model.GalleryArtwork
	require.NoError(t, db.Where("id = ?", res.Artwork.Id).Take(&saved).Error)
	assert.Equal(t, "image/webp", saved.MimeType)
	assert.Equal(t, "sample.webp", saved.OriginalFilename)
	assert.True(t, strings.HasSuffix(saved.StorageKey, ".webp"))
	assert.Equal(t, "555666", saved.Seed)

	rc, _, _, err := store.OpenOriginal(context.Background(), saved.StorageKey)
	require.NoError(t, err)
	defer rc.Close()
	storedBytes, err := io.ReadAll(rc)
	require.NoError(t, err)
	assert.True(t, gallery.HasStandardNovelAIWebPExif(storedBytes))

	// Re-uploading the original WebP bytes still hits SHA-256 deduplication.
	dupRes := saveGalleryArtwork(cfg, store, saveArtworkParams{
		UserID:     user.Id,
		Filename:   "sample.webp",
		Visibility: model.GalleryVisibilityPublic,
		Dedup:      true,
		Data:       webpBytes,
	})
	assert.Equal(t, "dup", dupRes.Status)

	// Backfill washes a legacy non-standard WebP in place idempotently without bloating to PNG.
	legacyKey, err := store.PutOriginal("webp", webpBytes)
	require.NoError(t, err)
	legacySteps := 28
	legacyArt := model.GalleryArtwork{
		OwnerId:             user.Id,
		Title:               "Legacy WebP",
		OriginalFilename:    "legacy.webp",
		Visibility:          model.GalleryVisibilityPublic,
		EffectiveVisibility: model.GalleryVisibilityPublic,
		Width:               1,
		Height:              1,
		MimeType:            "image/webp",
		SizeBytes:           int64(len(webpBytes)),
		StorageKey:          legacyKey,
		Sha256:              strings.Repeat("d", 64),
		Model:               "nai-diffusion-5-full",
		Steps:               &legacySteps,
		Seed:                "777888",
		Prompt:              "1girl, park",
		HasMetadata:         true,
		CreatedAt:           common.GetTimestamp(),
		UpdatedAt:           common.GetTimestamp(),
	}
	require.NoError(t, db.Create(&legacyArt).Error)

	status, _, _, err := normalizeOneGalleryArtwork(context.Background(), store, legacyArt.Id, false)
	require.NoError(t, err)
	assert.Equal(t, "converted", status)

	var after model.GalleryArtwork
	require.NoError(t, db.Where("id = ?", legacyArt.Id).Take(&after).Error)
	assert.Equal(t, "image/webp", after.MimeType)
	assert.Equal(t, "legacy.webp", after.OriginalFilename)
	assert.Equal(t, strings.Repeat("d", 64), after.Sha256)
	assert.True(t, strings.HasSuffix(after.StorageKey, ".webp"))
	_, _, _, oldErr := store.OpenOriginal(context.Background(), legacyKey)
	assert.ErrorIs(t, oldErr, os.ErrNotExist)

	status2, _, _, err := normalizeOneGalleryArtwork(context.Background(), store, legacyArt.Id, false)
	require.NoError(t, err)
	assert.Equal(t, "skipped_official", status2)
}
