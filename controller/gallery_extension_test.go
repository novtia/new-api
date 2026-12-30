package controller

import (
	"bytes"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"hash/crc32"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	"github.com/gin-gonic/gin"
	"github.com/glebarez/sqlite"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

func makeNovelAITestPNG(t *testing.T, r, g, b uint8) []byte {
	t.Helper()
	raw := makeBotTestPNG(t, r, g, b)
	chunks := [][2]string{
		{"Software", "NovelAI"},
		{"Source", "NovelAI Diffusion V5"},
		{"Comment", `{"prompt":"1girl, sunlit","uc":"lowres","steps":28,"scale":5.5,"seed":123456}`},
	}
	var out bytes.Buffer
	out.Write(raw[:len(raw)-12])
	for _, pair := range chunks {
		payload := append([]byte(pair[0]), 0)
		payload = append(payload, []byte(pair[1])...)
		var lenBuf [4]byte
		binary.BigEndian.PutUint32(lenBuf[:], uint32(len(payload)))
		var crcBuf bytes.Buffer
		crcBuf.WriteString("tEXt")
		crcBuf.Write(payload)
		var sumBuf [4]byte
		binary.BigEndian.PutUint32(sumBuf[:], crc32.ChecksumIEEE(crcBuf.Bytes()))
		out.Write(lenBuf[:])
		out.WriteString("tEXt")
		out.Write(payload)
		out.Write(sumBuf[:])
	}
	out.Write(raw[len(raw)-12:])
	return out.Bytes()
}

func setupGalleryExtensionTest(t *testing.T) (*gin.Engine, *gorm.DB, string, *model.GalleryUser, string, *model.GalleryUser, string) {
	t.Helper()
	gin.SetMode(gin.TestMode)
	dbPath := filepath.Join(t.TempDir(), "ext_test.db?_pragma=busy_timeout(30000)&_pragma=journal_mode(WAL)&_txlock=immediate")
	db, err := gorm.Open(sqlite.Open(dbPath), &gorm.Config{})
	require.NoError(t, err)
	require.NoError(t, db.AutoMigrate(
		&model.Option{},
		&model.PublicKeyClaim{},
		&model.GalleryUser{},
		&model.GallerySession{},
		&model.GalleryExtensionToken{},
		&model.GalleryCollection{},
		&model.GalleryArtwork{},
		&model.GalleryFavorite{},
		&model.GalleryQuotaLock{},
	))
	require.NoError(t, model.EnsureGalleryQuotaLockRow(db))

	origDB, origLogDB := model.DB, model.LOG_DB
	model.DB, model.LOG_DB = db, db
	t.Cleanup(func() {
		model.DB, model.LOG_DB = origDB, origLogDB
		if sqlDB, closeErr := db.DB(); closeErr == nil {
			_ = sqlDB.Close()
		}
	})

	galleryStorageMu.Lock()
	origInst, origSig := galleryStorageInst, galleryStorageSig
	galleryStorageInst, galleryStorageSig = nil, ""
	galleryStorageMu.Unlock()
	t.Cleanup(func() {
		galleryStorageMu.Lock()
		galleryStorageInst, galleryStorageSig = origInst, origSig
		galleryStorageMu.Unlock()
	})

	origSecure := common.SessionCookieSecure
	common.SessionCookieSecure = false
	t.Cleanup(func() { common.SessionCookieSecure = origSecure })

	extDir := t.TempDir()
	t.Setenv("GALLERY_STORAGE_DIR", t.TempDir())
	t.Setenv("GALLERY_EXTENSION_DIR", extDir)
	t.Setenv("GALLERY_SAFETY_RESERVE_BYTES", "0")
	t.Setenv("GALLERY_MAX_FILE_BYTES", "1048576")

	alice, err := model.UpsertGalleryDiscordUser(db, "111111111111111111", "alice", "Alice", "")
	require.NoError(t, err)
	bob, err := model.UpsertGalleryDiscordUser(db, "222222222222222222", "bob", "Bob", "")
	require.NoError(t, err)

	aliceSessRaw, ok := randomHexToken(32)
	require.True(t, ok)
	_, err = model.CreateGallerySession(db, alice.Id, sha256Hex(aliceSessRaw), 3600)
	require.NoError(t, err)

	bobSessRaw, ok := randomHexToken(32)
	require.True(t, ok)
	_, err = model.CreateGallerySession(db, bob.Id, sha256Hex(bobSessRaw), 3600)
	require.NoError(t, err)

	r := gin.New()
	api := r.Group("/api/gallery")
	read := api.Group("")
	read.Use(GalleryUserAuth(), middleware.DisableCache())
	read.GET("/extension/meta", GetGalleryExtensionMeta)
	read.GET("/extension/tokens", ListGalleryExtensionTokens)

	authed := api.Group("")
	authed.Use(middleware.SessionCookieOriginGuard(), GalleryUserAuth(), middleware.DisableCache())
	authed.POST("/extension/tokens", CreateGalleryExtensionToken)
	authed.DELETE("/extension/tokens/:id", RevokeGalleryExtensionToken)
	authed.POST("/extension/tokens/revoke-all", RevokeAllGalleryExtensionTokens)
	authed.POST("/artworks/batch-delete", BatchDeleteGalleryArtworks)

	ext := api.Group("/ext")
	ext.Use(GalleryExtensionAuth(), middleware.DisableCache())
	ext.GET("/me", GetGalleryExtensionMe)
	ext.GET("/collections", ListGalleryExtensionCollections)
	ext.POST("/check", CheckGalleryExtensionHashes)
	ext.POST("/upload", UploadGalleryExtensionArtwork)

	// Mounted outside API gzip group just like router/gallery_media.go.
	r.GET("/api/gallery/extension/download", GalleryUserAuth(), middleware.DisableCache(), DownloadGalleryExtension)

	return r, db, extDir, alice, aliceSessRaw, bob, bobSessRaw
}

func doExtUpload(t *testing.T, r *gin.Engine, bearer string, cookie string, fields map[string]string, filename string, data []byte) *httptest.ResponseRecorder {
	t.Helper()
	var buf bytes.Buffer
	w := multipart.NewWriter(&buf)
	for k, v := range fields {
		require.NoError(t, w.WriteField(k, v))
	}
	part, err := w.CreateFormFile("file", filename)
	require.NoError(t, err)
	_, err = part.Write(data)
	require.NoError(t, err)
	require.NoError(t, w.Close())

	req := httptest.NewRequest(http.MethodPost, "/api/gallery/ext/upload", &buf)
	req.Header.Set("Content-Type", w.FormDataContentType())
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
	if cookie != "" {
		req.AddCookie(&http.Cookie{Name: gallerySessionCookieName, Value: cookie})
	}
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	return rec
}

func TestGalleryExtensionTokensAuthAndSecurity(t *testing.T) {
	r, db, _, alice, aliceSess, bob, bobSess := setupGalleryExtensionTest(t)

	// Unicode rune length validation rejects empty and > 64-char names, accepts 64 CJK runes.
	for _, tc := range []struct {
		name string
		code int
	}{
		{"   ", http.StatusBadRequest},
		{strings.Repeat("甲", 65), http.StatusBadRequest},
		{strings.Repeat("乙", 64), http.StatusOK},
	} {
		req := httptest.NewRequest(http.MethodPost, "/api/gallery/extension/tokens", strings.NewReader(`{"name":"`+tc.name+`"}`))
		req.Header.Set("Content-Type", "application/json")
		req.AddCookie(&http.Cookie{Name: gallerySessionCookieName, Value: aliceSess})
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		assert.Equal(t, tc.code, rec.Code)
	}

	// Create token and verify plaintext returned once and only SHA-256 hash is stored.
	createReq := httptest.NewRequest(http.MethodPost, "/api/gallery/extension/tokens", strings.NewReader(`{"name":"Home Chrome"}`))
	createReq.Header.Set("Content-Type", "application/json")
	createReq.AddCookie(&http.Cookie{Name: gallerySessionCookieName, Value: aliceSess})
	createRec := httptest.NewRecorder()
	r.ServeHTTP(createRec, createReq)
	require.Equal(t, http.StatusOK, createRec.Code)
	var createResp struct {
		Success bool `json:"success"`
		Data    struct {
			Token string `json:"token"`
			Item  struct {
				Id          int    `json:"id"`
				TokenPrefix string `json:"token_prefix"`
			} `json:"item"`
		} `json:"data"`
	}
	require.NoError(t, common.Unmarshal(createRec.Body.Bytes(), &createResp))
	require.True(t, createResp.Success)
	tok := createResp.Data.Token
	tokID := createResp.Data.Item.Id
	assert.True(t, strings.HasPrefix(tok, "mgext_"))
	assert.Equal(t, tok[:14], createResp.Data.Item.TokenPrefix)

	var stored model.GalleryExtensionToken
	require.NoError(t, db.Where("id = ?", tokID).Take(&stored).Error)
	assert.Equal(t, sha256Hex(tok), stored.TokenHash)
	assert.NotEqual(t, tok, stored.TokenHash)

	// Listing tokens never returns token_hash or plaintext, and works even under
	// SessionCookieSecure + Referrer-Policy: no-referrer (no Origin/Referer on GET).
	common.SessionCookieSecure = true
	listReq := httptest.NewRequest(http.MethodGet, "/api/gallery/extension/tokens", nil)
	listReq.AddCookie(&http.Cookie{Name: gallerySessionCookieName, Value: aliceSess})
	listRec := httptest.NewRecorder()
	r.ServeHTTP(listRec, listReq)
	common.SessionCookieSecure = false
	require.Equal(t, http.StatusOK, listRec.Code)
	assert.NotContains(t, listRec.Body.String(), tok)
	assert.NotContains(t, listRec.Body.String(), stored.TokenHash)

	// Cookie alone cannot access /ext/me; valid Bearer succeeds even when a same-origin Cookie is present.
	cookieOnlyReq := httptest.NewRequest(http.MethodGet, "/api/gallery/ext/me", nil)
	cookieOnlyReq.AddCookie(&http.Cookie{Name: gallerySessionCookieName, Value: aliceSess})
	cookieOnlyRec := httptest.NewRecorder()
	r.ServeHTTP(cookieOnlyRec, cookieOnlyReq)
	assert.Equal(t, http.StatusUnauthorized, cookieOnlyRec.Code)

	bearerAndCookieReq := httptest.NewRequest(http.MethodGet, "/api/gallery/ext/me", nil)
	bearerAndCookieReq.Header.Set("Authorization", "Bearer "+tok)
	bearerAndCookieReq.AddCookie(&http.Cookie{Name: gallerySessionCookieName, Value: aliceSess})
	bearerAndCookieRec := httptest.NewRecorder()
	r.ServeHTTP(bearerAndCookieRec, bearerAndCookieReq)
	require.Equal(t, http.StatusOK, bearerAndCookieRec.Code)
	assert.Contains(t, bearerAndCookieRec.Body.String(), `"max_file_bytes":1048576`)

	// Bearer token cannot call cookie-authenticated delete endpoint.
	delReq := httptest.NewRequest(http.MethodPost, "/api/gallery/artworks/batch-delete", strings.NewReader(`{"ids":[1]}`))
	delReq.Header.Set("Authorization", "Bearer "+tok)
	delReq.Header.Set("Content-Type", "application/json")
	delRec := httptest.NewRecorder()
	r.ServeHTTP(delRec, delReq)
	assert.Equal(t, http.StatusUnauthorized, delRec.Code)

	// Bob cannot revoke Alice's token (IDOR).
	idorReq := httptest.NewRequest(http.MethodDelete, "/api/gallery/extension/tokens/"+strconv.Itoa(tokID), nil)
	idorReq.AddCookie(&http.Cookie{Name: gallerySessionCookieName, Value: bobSess})
	idorRec := httptest.NewRecorder()
	r.ServeHTTP(idorRec, idorReq)
	assert.Equal(t, http.StatusNotFound, idorRec.Code)

	// PublicKeyClaim ban blocks extension token with 403 even when GalleryUser.Banned is false.
	require.NoError(t, db.Create(&model.PublicKeyClaim{
		DiscordId: alice.DiscordId,
		PoolType:  model.PublicPoolTypeLLM,
		Banned:    true,
	}).Error)
	banReq := httptest.NewRequest(http.MethodGet, "/api/gallery/ext/me", nil)
	banReq.Header.Set("Authorization", "Bearer "+tok)
	banRec := httptest.NewRecorder()
	r.ServeHTTP(banRec, banReq)
	assert.Equal(t, http.StatusForbidden, banRec.Code)
	require.NoError(t, db.Where("discord_id = ?", alice.DiscordId).Delete(&model.PublicKeyClaim{}).Error)

	// GalleryUser.Banned also blocks with 403.
	require.NoError(t, db.Model(&model.GalleryUser{}).Where("id = ?", alice.Id).Update("banned", true).Error)
	userBanReq := httptest.NewRequest(http.MethodGet, "/api/gallery/ext/me", nil)
	userBanReq.Header.Set("Authorization", "Bearer "+tok)
	userBanRec := httptest.NewRecorder()
	r.ServeHTTP(userBanRec, userBanReq)
	assert.Equal(t, http.StatusForbidden, userBanRec.Code)
	require.NoError(t, db.Model(&model.GalleryUser{}).Where("id = ?", alice.Id).Update("banned", false).Error)

	// Expired token returns 401.
	require.NoError(t, db.Model(&model.GalleryExtensionToken{}).Where("id = ?", tokID).Update("expires_at", 1).Error)
	expReq := httptest.NewRequest(http.MethodGet, "/api/gallery/ext/me", nil)
	expReq.Header.Set("Authorization", "Bearer "+tok)
	expRec := httptest.NewRecorder()
	r.ServeHTTP(expRec, expReq)
	assert.Equal(t, http.StatusUnauthorized, expRec.Code)

	// Concurrent token creation for Bob enforces the active cap of 5.
	var wg sync.WaitGroup
	codes := make(chan int, 8)
	for i := range 8 {
		wg.Go(func() {
			req := httptest.NewRequest(http.MethodPost, "/api/gallery/extension/tokens", strings.NewReader(`{"name":"tok-`+strconv.Itoa(i)+`"}`))
			req.Header.Set("Content-Type", "application/json")
			req.AddCookie(&http.Cookie{Name: gallerySessionCookieName, Value: bobSess})
			rec := httptest.NewRecorder()
			r.ServeHTTP(rec, req)
			codes <- rec.Code
		})
	}
	wg.Wait()
	close(codes)
	okCount, conflictCount := 0, 0
	for code := range codes {
		if code == http.StatusOK {
			okCount++
		} else if code == http.StatusConflict {
			conflictCount++
		}
	}
	assert.Equal(t, 5, okCount)
	assert.Equal(t, 3, conflictCount)

	// Revoke all clears Bob's active tokens.
	revAllReq := httptest.NewRequest(http.MethodPost, "/api/gallery/extension/tokens/revoke-all", nil)
	revAllReq.AddCookie(&http.Cookie{Name: gallerySessionCookieName, Value: bobSess})
	revAllRec := httptest.NewRecorder()
	r.ServeHTTP(revAllRec, revAllReq)
	require.Equal(t, http.StatusOK, revAllRec.Code)
	assert.Contains(t, revAllRec.Body.String(), `"revoked":5`)

	bobActive, err := model.ListActiveGalleryExtensionTokens(db, bob.Id, common.GetTimestamp())
	require.NoError(t, err)
	assert.Empty(t, bobActive)

	// Invalid bearer auth failures are rate-limited at 20 / 60s.
	got429 := false
	for range 25 {
		req := httptest.NewRequest(http.MethodGet, "/api/gallery/ext/me", nil)
		req.Header.Set("Authorization", "Bearer mgext_"+strings.Repeat("0", 64))
		req.RemoteAddr = "198.51.100.77:12345"
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		if rec.Code == http.StatusTooManyRequests {
			got429 = true
			break
		}
	}
	assert.True(t, got429)
}

func TestGalleryExtensionCheckUploadAndDownload(t *testing.T) {
	r, db, extDir, alice, aliceSess, bob, _ := setupGalleryExtensionTest(t)

	// Create owned and foreign collections.
	aliceCol := &model.GalleryCollection{OwnerId: alice.Id, Name: "Alice Private", Visibility: model.GalleryVisibilityPrivate}
	bobCol := &model.GalleryCollection{OwnerId: bob.Id, Name: "Bob Col", Visibility: model.GalleryVisibilityPublic}
	require.NoError(t, db.Create(aliceCol).Error)
	require.NoError(t, db.Create(bobCol).Error)

	plainTok := "mgext_" + strings.Repeat("a", 64)
	_, err := model.CreateGalleryExtensionToken(db, alice.Id, "ext", plainTok[:14], sha256Hex(plainTok), 3600, 5)
	require.NoError(t, err)

	// /ext/collections returns only Alice's collections.
	colReq := httptest.NewRequest(http.MethodGet, "/api/gallery/ext/collections", nil)
	colReq.Header.Set("Authorization", "Bearer "+plainTok)
	colRec := httptest.NewRecorder()
	r.ServeHTTP(colRec, colReq)
	require.Equal(t, http.StatusOK, colRec.Code)
	assert.Contains(t, colRec.Body.String(), "Alice Private")
	assert.NotContains(t, colRec.Body.String(), "Bob Col")

	// Non-NovelAI PNG is skipped.
	plainPNG := makeBotTestPNG(t, 10, 20, 30)
	skipRec := doExtUpload(t, r, plainTok, "", map[string]string{"visibility": "public"}, "plain.png", plainPNG)
	require.Equal(t, http.StatusOK, skipRec.Code)
	assert.Contains(t, skipRec.Body.String(), `"status":"skipped"`)

	// Foreign gallery_id returns 404.
	foreignRec := doExtUpload(t, r, plainTok, "", map[string]string{"gallery_id": strconv.Itoa(bobCol.Id)}, "art.png", makeNovelAITestPNG(t, 1, 2, 3))
	assert.Equal(t, http.StatusNotFound, foreignRec.Code)

	// Valid NovelAI PNG uploads cleanly into Alice's private collection and forces effective private visibility.
	naiPNG := makeNovelAITestPNG(t, 12, 34, 56)
	naiSum := sha256.Sum256(naiPNG)
	naiHash := hex.EncodeToString(naiSum[:])
	upRec := doExtUpload(t, r, plainTok, "", map[string]string{
		"gallery_id":  strconv.Itoa(aliceCol.Id),
		"visibility":  "public",
		"dedup":       "true",
		"dedup_scope": "owner",
	}, "nai.png", naiPNG)
	require.Equal(t, http.StatusOK, upRec.Code)
	assert.Contains(t, upRec.Body.String(), `"status":"created"`)
	assert.Contains(t, upRec.Body.String(), `"effective_visibility":"private"`)

	// Duplicate upload returns dup.
	dupRec := doExtUpload(t, r, plainTok, "", map[string]string{"dedup": "true", "dedup_scope": "owner"}, "nai.png", naiPNG)
	require.Equal(t, http.StatusOK, dupRec.Code)
	assert.Contains(t, dupRec.Body.String(), `"status":"dup"`)

	// /ext/check rejects invalid scope and invalid hash, matches owner scope, omits private item in public scope.
	badScopeReq := httptest.NewRequest(http.MethodPost, "/api/gallery/ext/check", strings.NewReader(`{"hashes":["`+naiHash+`"],"dedup_scope":"all"}`))
	badScopeReq.Header.Set("Authorization", "Bearer "+plainTok)
	badScopeReq.Header.Set("Content-Type", "application/json")
	badScopeRec := httptest.NewRecorder()
	r.ServeHTTP(badScopeRec, badScopeReq)
	assert.Equal(t, http.StatusBadRequest, badScopeRec.Code)

	badHashReq := httptest.NewRequest(http.MethodPost, "/api/gallery/ext/check", strings.NewReader(`{"hashes":["not-a-hash"]}`))
	badHashReq.Header.Set("Authorization", "Bearer "+plainTok)
	badHashReq.Header.Set("Content-Type", "application/json")
	badHashRec := httptest.NewRecorder()
	r.ServeHTTP(badHashRec, badHashReq)
	assert.Equal(t, http.StatusBadRequest, badHashRec.Code)

	chkOwnerReq := httptest.NewRequest(http.MethodPost, "/api/gallery/ext/check", strings.NewReader(`{"hashes":["`+naiHash+`"],"dedup_scope":"owner"}`))
	chkOwnerReq.Header.Set("Authorization", "Bearer "+plainTok)
	chkOwnerReq.Header.Set("Content-Type", "application/json")
	chkOwnerRec := httptest.NewRecorder()
	r.ServeHTTP(chkOwnerRec, chkOwnerReq)
	require.Equal(t, http.StatusOK, chkOwnerRec.Code)
	assert.Contains(t, chkOwnerRec.Body.String(), naiHash)

	chkPubReq := httptest.NewRequest(http.MethodPost, "/api/gallery/ext/check", strings.NewReader(`{"hashes":["`+naiHash+`"],"dedup_scope":"public"}`))
	chkPubReq.Header.Set("Authorization", "Bearer "+plainTok)
	chkPubReq.Header.Set("Content-Type", "application/json")
	chkPubRec := httptest.NewRecorder()
	r.ServeHTTP(chkPubRec, chkPubReq)
	require.Equal(t, http.StatusOK, chkPubRec.Code)
	assert.NotContains(t, chkPubRec.Body.String(), naiHash)

	// Upload exceeding GALLERY_MAX_FILE_BYTES (1 MiB in test fixture) is rejected.
	tooBig := bytes.Repeat([]byte{1}, (1<<20)+1024)
	bigRec := doExtUpload(t, r, plainTok, "", nil, "big.png", tooBig)
	assert.Equal(t, http.StatusBadRequest, bigRec.Code)

	// Meta returns available:false before publishing artifacts.
	metaMissingReq := httptest.NewRequest(http.MethodGet, "/api/gallery/extension/meta", nil)
	metaMissingReq.AddCookie(&http.Cookie{Name: gallerySessionCookieName, Value: aliceSess})
	metaMissingRec := httptest.NewRecorder()
	r.ServeHTTP(metaMissingRec, metaMissingReq)
	require.Equal(t, http.StatusOK, metaMissingRec.Code)
	assert.Contains(t, metaMissingRec.Body.String(), `"available":false`)

	// Publish chromium.zip and meta.json; verify headers, exact Content-Length, and target whitelist.
	zipPayload := []byte("PK\x03\x04fake-zip-payload")
	require.NoError(t, os.WriteFile(filepath.Join(extDir, "chromium.zip"), zipPayload, 0o640))
	require.NoError(t, os.WriteFile(filepath.Join(extDir, "meta.json"), []byte(`{"version":"1.0.0","targets":{"chromium":{"filename":"chromium.zip","size_bytes":22,"sha256":"abc"}}}`), 0o640))

	metaReq := httptest.NewRequest(http.MethodGet, "/api/gallery/extension/meta", nil)
	metaReq.AddCookie(&http.Cookie{Name: gallerySessionCookieName, Value: aliceSess})
	metaRec := httptest.NewRecorder()
	r.ServeHTTP(metaRec, metaReq)
	require.Equal(t, http.StatusOK, metaRec.Code)
	assert.Contains(t, metaRec.Body.String(), `"available":true`)

	dlReq := httptest.NewRequest(http.MethodGet, "/api/gallery/extension/download?target=chromium", nil)
	dlReq.AddCookie(&http.Cookie{Name: gallerySessionCookieName, Value: aliceSess})
	dlRec := httptest.NewRecorder()
	r.ServeHTTP(dlRec, dlReq)
	require.Equal(t, http.StatusOK, dlRec.Code)
	assert.Equal(t, zipPayload, dlRec.Body.Bytes())
	assert.Equal(t, strconv.Itoa(len(zipPayload)), dlRec.Header().Get("Content-Length"))
	assert.Equal(t, "nosniff", dlRec.Header().Get("X-Content-Type-Options"))
	assert.Equal(t, "no-store", dlRec.Header().Get("Cache-Control"))
	assert.Contains(t, dlRec.Header().Get("Content-Disposition"), "attachment")
	assert.Empty(t, dlRec.Header().Get("Content-Encoding"))

	badTargetReq := httptest.NewRequest(http.MethodGet, "/api/gallery/extension/download?target=../meta.json", nil)
	badTargetReq.AddCookie(&http.Cookie{Name: gallerySessionCookieName, Value: aliceSess})
	badTargetRec := httptest.NewRecorder()
	r.ServeHTTP(badTargetRec, badTargetReq)
	assert.Equal(t, http.StatusBadRequest, badTargetRec.Code)
}
