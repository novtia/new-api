package controller

import (
	"bytes"
	"crypto/rand"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	novelaipool "github.com/QuantumNous/new-api/service/novelai_pool"
	"github.com/gin-gonic/gin"
	"github.com/glebarez/sqlite"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

func setupNovelAIPoolControllerTest(t *testing.T) (*model.GalleryUser, string, *httptest.Server) {
	t.Helper()
	gin.SetMode(gin.TestMode)
	initModelListColumnNames(t)
	prevDB := model.DB
	prevLogDB := model.LOG_DB
	prevTurnstile := common.TurnstileCheckEnabled
	prevSecure := common.SessionCookieSecure
	prevRedis := common.RedisEnabled

	dbPath := filepath.Join(t.TempDir(), "novelai_pool_ctrl.db")
	db, err := gorm.Open(sqlite.Open(dbPath), &gorm.Config{})
	require.NoError(t, err)
	require.NoError(t, db.AutoMigrate(
		&model.User{},
		&model.Token{},
		&model.PublicKeyClaim{},
		&model.NovelAIContributedKey{},
		&model.GalleryUser{},
		&model.GallerySession{},
		&model.AuditLog{},
		&model.Log{},
	))
	model.DB = db
	model.LOG_DB = db
	common.TurnstileCheckEnabled = false
	common.SessionCookieSecure = false
	common.RedisEnabled = false
	model.ResetPoolLinkCache()

	keyBuf := make([]byte, 32)
	_, err = rand.Read(keyBuf)
	require.NoError(t, err)
	t.Setenv(novelaipool.EnvMasterKey, hex.EncodeToString(keyBuf))
	novelaipool.ResetKeyRingCache()

	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/user/subscription" && strings.HasPrefix(r.Header.Get("Authorization"), "Bearer pst-") {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"tier":3,"active":true,"trainingStepsLeft":{"fixedTrainingStepsLeft":500,"purchasedTrainingSteps":0},"usage":{"percent":82,"purchasedPercent":0,"isNegative":false}}`))
			return
		}
		w.WriteHeader(http.StatusUnauthorized)
	}))
	t.Setenv(novelaipool.EnvAPIBaseURL, upstream.URL)

	user, err := model.UpsertGalleryDiscordUser(db, "discord-owner", "owner", "Owner", "")
	require.NoError(t, err)
	rawToken, ok := randomHexToken(32)
	require.True(t, ok)
	_, err = model.CreateGallerySession(db, user.Id, sha256Hex(rawToken), 3600)
	require.NoError(t, err)

	t.Cleanup(func() {
		upstream.Close()
		model.DB = prevDB
		model.LOG_DB = prevLogDB
		common.TurnstileCheckEnabled = prevTurnstile
		common.SessionCookieSecure = prevSecure
		common.RedisEnabled = prevRedis
		novelaipool.ResetKeyRingCache()
		if sqlDB, err := db.DB(); err == nil {
			_ = sqlDB.Close()
		}
	})
	return user, rawToken, upstream
}

func TestNovelAIUSDFieldsRemovedAcrossAPIs(t *testing.T) {
	setupNovelAIPoolControllerTest(t)

	owner := model.User{
		Id:       1,
		Username: "nai_owner",
		Password: "password",
		Role:     common.RoleAdminUser,
		Status:   common.UserStatusEnabled,
		Group:    "default",
		AffCode:  "nai-owner-aff",
	}
	require.NoError(t, model.DB.Create(&owner).Error)

	// Parent pool token with RemainQuota=0 must still be usable for NovelAI.
	parent := model.Token{
		UserId:         1,
		Name:           "novelai-parent",
		Key:            "naiparent00001",
		KeyKind:        model.TokenKeyKindNovelAI,
		KeyPrefix:      model.TokenKeyPrefixNovelAI,
		Group:          "novelai",
		Status:         common.TokenStatusEnabled,
		ExpiredTime:    -1,
		UnlimitedQuota: true,
		RemainQuota:    0,
		IsPublicPool:   true,
		PublicPoolType: model.PublicPoolTypeNovelAI,
		DailyCapImages: 20,
		DailyCapCount:  50,
	}
	require.NoError(t, model.DB.Create(&parent).Error)

	child := model.Token{
		UserId:         1,
		Name:           "novelai-child",
		Key:            "naichild000001",
		KeyKind:        model.TokenKeyKindNovelAI,
		KeyPrefix:      model.TokenKeyPrefixNovelAI,
		Group:          "novelai",
		Status:         common.TokenStatusEnabled,
		ExpiredTime:    -1,
		UnlimitedQuota: true,
		PoolParentId:   parent.Id,
		PublicPoolType: model.PublicPoolTypeNovelAI,
		DailyCapImages: 20,
		DailyCapCount:  50,
	}
	require.NoError(t, model.DB.Create(&child).Error)

	r := gin.New()
	r.GET("/api/public_key/config", GetPublicKeyConfig)
	r.GET("/api/usage/token/", middleware.TokenAuthReadOnly(), GetTokenUsage)
	r.POST("/api/token/", func(c *gin.Context) {
		c.Set("id", 1)
		c.Set("role", common.RoleAdminUser)
		AddToken(c)
	})

	// 1. /api/public_key/config?type=novelai omits *_usd fields.
	recCfg := httptest.NewRecorder()
	reqCfg := httptest.NewRequest(http.MethodGet, "/api/public_key/config?type=novelai", nil)
	r.ServeHTTP(recCfg, reqCfg)
	require.Equal(t, http.StatusOK, recCfg.Code)
	assert.NotContains(t, recCfg.Body.String(), "daily_cap_usd")
	assert.NotContains(t, recCfg.Body.String(), "pool_available_usd")
	assert.Contains(t, recCfg.Body.String(), `"daily_cap_images":20`)

	// 2. /api/usage/token/ for nai-... omits USD quota fields.
	recUsage := httptest.NewRecorder()
	reqUsage := httptest.NewRequest(http.MethodGet, "/api/usage/token/", nil)
	reqUsage.Header.Set("Authorization", "Bearer nai-"+child.Key)
	r.ServeHTTP(recUsage, reqUsage)
	require.Equal(t, http.StatusOK, recUsage.Code)
	assert.NotContains(t, recUsage.Body.String(), "total_granted")
	assert.NotContains(t, recUsage.Body.String(), "total_available")
	assert.NotContains(t, recUsage.Body.String(), "daily_cap_quota")
	assert.Contains(t, recUsage.Body.String(), `"daily_cap_images":20`)

	// 3. Creating NovelAI token with non-zero USD quota is rejected.
	recTok := httptest.NewRecorder()
	reqTok := httptest.NewRequest(http.MethodPost, "/api/token/", bytes.NewBufferString(`{"name":"bad-usd-nai","key_kind":"novelai","group":"novelai","unlimited_quota":false,"remain_quota":500000}`))
	reqTok.Header.Set("Content-Type", "application/json")
	r.ServeHTTP(recTok, reqTok)
	assert.Contains(t, recTok.Body.String(), "NovelAI keys do not use currency quota limits")
}

func TestNovelAIPoolContributionLifecycleAndGuards(t *testing.T) {
	_, ownerCookie, upstream := setupNovelAIPoolControllerTest(t)
	require.NoError(t, model.DB.AutoMigrate(&model.Channel{}))
	officialNovelAIPoolCache.mu.Lock()
	officialNovelAIPoolCache.expiresAt = time.Time{}
	officialNovelAIPoolCache.raw = nil
	officialNovelAIPoolCache.mu.Unlock()

	other, err := model.UpsertGalleryDiscordUser(model.DB, "discord-other", "other", "Other", "")
	require.NoError(t, err)
	otherCookie, ok := randomHexToken(32)
	require.True(t, ok)
	_, err = model.CreateGallerySession(model.DB, other.Id, sha256Hex(otherCookie), 3600)
	require.NoError(t, err)

	r := gin.New()
	pool := r.Group("/api/novelai/pool")
	pool.GET("/summary", GalleryUserAuth(), GetNovelAIPoolSummary)
	pool.GET("/mine", GalleryUserAuth(), ListMyNovelAIContributions)
	authed := pool.Group("", middleware.SessionCookieOriginGuard(), GalleryUserAuth())
	authed.POST("/contributions", middleware.TurnstileCheck(), CreateNovelAIContribution)
	authed.PATCH("/contributions/:id", UpdateNovelAIContribution)
	authed.DELETE("/contributions/:id", DeleteNovelAIContribution)

	// Unauthenticated request rejected with 401.
	rec401 := httptest.NewRecorder()
	r.ServeHTTP(rec401, httptest.NewRequest(http.MethodGet, "/api/novelai/pool/summary", nil))
	assert.Equal(t, http.StatusUnauthorized, rec401.Code)

	// Create contribution succeeds without echoing secret or ciphertext.
	secret := "pst-lifecycle-secret-1234"
	recCreate := httptest.NewRecorder()
	reqCreate := httptest.NewRequest(http.MethodPost, "/api/novelai/pool/contributions", bytes.NewBufferString(`{"api_key":"`+secret+`","allow_anlas":false}`))
	reqCreate.Header.Set("Content-Type", "application/json")
	reqCreate.AddCookie(&http.Cookie{Name: gallerySessionCookieName, Value: ownerCookie})
	r.ServeHTTP(recCreate, reqCreate)
	require.Equal(t, http.StatusOK, recCreate.Code)
	assert.NotContains(t, recCreate.Body.String(), secret)
	assert.NotContains(t, recCreate.Body.String(), "key_ciphertext")
	assert.Contains(t, recCreate.Body.String(), "pst-••••1234")

	var list []model.NovelAIContributedKey
	require.NoError(t, model.DB.Find(&list).Error)
	require.Len(t, list, 1)
	idStr := strconv.Itoa(list[0].Id)

	// Another user cannot edit or revoke owner's contribution.
	recPatch := httptest.NewRecorder()
	reqPatch := httptest.NewRequest(http.MethodPatch, "/api/novelai/pool/contributions/"+idStr, bytes.NewBufferString(`{"note":"hacked"}`))
	reqPatch.Header.Set("Content-Type", "application/json")
	reqPatch.AddCookie(&http.Cookie{Name: gallerySessionCookieName, Value: otherCookie})
	r.ServeHTTP(recPatch, reqPatch)
	assert.Equal(t, http.StatusNotFound, recPatch.Code)

	// Turnstile check rejects empty token when enabled.
	common.TurnstileCheckEnabled = true
	recTS := httptest.NewRecorder()
	reqTS := httptest.NewRequest(http.MethodPost, "/api/novelai/pool/contributions", bytes.NewBufferString(`{"api_key":"pst-another-key-9999"}`))
	reqTS.Header.Set("Content-Type", "application/json")
	reqTS.AddCookie(&http.Cookie{Name: gallerySessionCookieName, Value: ownerCookie})
	r.ServeHTTP(recTS, reqTS)
	assert.Contains(t, recTS.Body.String(), "Turnstile token is empty")
	common.TurnstileCheckEnabled = false

	// Owner revokes key -> ciphertext wiped and same token can be re-submitted.
	recDel := httptest.NewRecorder()
	reqDel := httptest.NewRequest(http.MethodDelete, "/api/novelai/pool/contributions/"+idStr, nil)
	reqDel.AddCookie(&http.Cookie{Name: gallerySessionCookieName, Value: ownerCookie})
	r.ServeHTTP(recDel, reqDel)
	require.Equal(t, http.StatusOK, recDel.Code)

	stored, err := model.GetNovelAIContributedKeyByID(list[0].Id)
	require.NoError(t, err)
	assert.Equal(t, "", stored.KeyCiphertext)

	recRecreate := httptest.NewRecorder()
	reqRecreate := httptest.NewRequest(http.MethodPost, "/api/novelai/pool/contributions", bytes.NewBufferString(`{"api_key":"`+secret+`"}`))
	reqRecreate.Header.Set("Content-Type", "application/json")
	reqRecreate.AddCookie(&http.Cookie{Name: gallerySessionCookieName, Value: ownerCookie})
	r.ServeHTTP(recRecreate, reqRecreate)
	require.Equal(t, http.StatusOK, recRecreate.Code)

	// Official NovelAI channel summary applies pool_quota_percent to (percent + purchasedPercent) and Anlas
	// without leaking raw upstream totals or channel secrets.
	officialSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"tier":3,"active":true,"trainingStepsLeft":{"fixedTrainingStepsLeft":8268,"purchasedTrainingSteps":0},"usage":{"percent":90,"purchasedPercent":40,"isNegative":false}}`))
	}))
	t.Cleanup(officialSrv.Close)

	officialKey := "pst-official-secret-8888"
	ch := &model.Channel{
		Type:    constant.ChannelTypeNovelAI,
		Name:    "secret-official-channel",
		Key:     officialKey,
		Status:  common.ChannelStatusEnabled,
		BaseURL: common.GetPointer(officialSrv.URL),
		Group:   "novelai",
		Models:  "nai-diffusion-5-full",
	}
	require.NoError(t, model.DB.Create(ch).Error)
	require.NoError(t, model.DB.AutoMigrate(&model.Token{}))
	poolTok := &model.Token{
		UserId:           1,
		Name:             "nai-official-pool",
		Key:              "naipoolpct0001",
		KeyKind:          model.TokenKeyKindNovelAI,
		KeyPrefix:        model.TokenKeyPrefixNovelAI,
		Group:            "novelai",
		Status:           common.TokenStatusEnabled,
		ExpiredTime:      -1,
		UnlimitedQuota:   true,
		IsPublicPool:     true,
		PublicPoolType:   model.PublicPoolTypeNovelAI,
		PoolQuotaPercent: 50,
	}
	require.NoError(t, model.DB.Create(poolTok).Error)
	_ = upstream

	recSum := httptest.NewRecorder()
	reqSum := httptest.NewRequest(http.MethodGet, "/api/novelai/pool/summary", nil)
	reqSum.AddCookie(&http.Cookie{Name: gallerySessionCookieName, Value: ownerCookie})
	r.ServeHTTP(recSum, reqSum)
	require.Equal(t, http.StatusOK, recSum.Code)
	assert.Contains(t, recSum.Body.String(), `"official_pool"`)
	assert.Contains(t, recSum.Body.String(), `"online_keys":2`)
	assert.Contains(t, recSum.Body.String(), `"available_usage_percent":65`)
	assert.Contains(t, recSum.Body.String(), `"available_anlas":4134`)
	assert.Contains(t, recSum.Body.String(), `"total_available_anlas":4134`)
	assert.NotContains(t, recSum.Body.String(), officialKey)
	assert.NotContains(t, recSum.Body.String(), "secret-official-channel")

	// Official pool policy enforcement blocks disallowed capabilities and enforces reserves.
	policyJSON, err := model.MarshalNovelAIPoolPolicy(model.NovelAIPoolPolicy{
		ShowInList:            true,
		Note:                  "Official note",
		AllowUsageQuota:       true,
		ShareAllUsage:         false,
		AllocatedUsagePercent: 50,
		ReserveUsagePercent:   10,
		AllowAnlas:            false,
		AllowV5:               true,
		MaxPixels:             832 * 1216,
		MaxSteps:              28,
		MaxSamples:            1,
	})
	require.NoError(t, err)
	require.NoError(t, model.DB.Model(&model.Token{}).Where("id = ?", poolTok.Id).Update("novelai_pool_policy", policyJSON).Error)

	allowed, reason := checkOfficialNovelAIPoolPolicy(t.Context(), novelaipool.RequestClass{
		Endpoint:      "generate-image",
		IsV5:          true,
		Pixels:        832 * 1216,
		Steps:         28,
		Samples:       1,
		HasImg2Img:    true,
		RequiresAnlas: true,
	})
	assert.False(t, allowed)
	assert.Equal(t, "img2img_disabled", reason)

	recSum2 := httptest.NewRecorder()
	reqSum2 := httptest.NewRequest(http.MethodGet, "/api/novelai/pool/summary", nil)
	reqSum2.AddCookie(&http.Cookie{Name: gallerySessionCookieName, Value: ownerCookie})
	r.ServeHTTP(recSum2, reqSum2)
	require.Equal(t, http.StatusOK, recSum2.Code)
	assert.Contains(t, recSum2.Body.String(), `"available_usage_percent":60`)
	assert.Contains(t, recSum2.Body.String(), `"available_anlas":0`)
	assert.Contains(t, recSum2.Body.String(), `"note":"Official note"`)

	// contributed_only mode excludes official channel from /summary.
	t.Setenv(novelaipool.EnvRouting, novelaipool.RoutingContributedOnly)
	recOnly := httptest.NewRecorder()
	reqOnly := httptest.NewRequest(http.MethodGet, "/api/novelai/pool/summary", nil)
	reqOnly.AddCookie(&http.Cookie{Name: gallerySessionCookieName, Value: ownerCookie})
	r.ServeHTTP(recOnly, reqOnly)
	require.Equal(t, http.StatusOK, recOnly.Code)
	assert.NotContains(t, recOnly.Body.String(), `"official_pool"`)
	assert.Contains(t, recOnly.Body.String(), `"online_keys":1`)
}

func TestGetNovelAIPoolRecentCallsFiltersPrivateKeysAndSanitizesFields(t *testing.T) {
	_, ownerCookie, _ := setupNovelAIPoolControllerTest(t)
	r := gin.New()
	r.GET("/api/novelai/pool/recent-calls", GalleryUserAuth(), GetNovelAIPoolRecentCalls)

	// Unauthenticated request is rejected.
	unauthRec := httptest.NewRecorder()
	r.ServeHTTP(unauthRec, httptest.NewRequest(http.MethodGet, "/api/novelai/pool/recent-calls", nil))
	require.Equal(t, http.StatusUnauthorized, unauthRec.Code)

	parent := &model.Token{
		UserId:         1,
		Key:            "secret-parent-key",
		KeyKind:        model.TokenKeyKindNovelAI,
		Name:           "NovelAI",
		Status:         common.TokenStatusEnabled,
		IsPublicPool:   true,
		PublicPoolType: model.PublicPoolTypeNovelAI,
	}
	require.NoError(t, model.DB.Create(parent).Error)

	child := &model.Token{
		UserId:         1,
		Key:            "secret-child-key",
		KeyKind:        model.TokenKeyKindNovelAI,
		Name:           "公益-Noititia",
		Status:         common.TokenStatusEnabled,
		PoolParentId:   parent.Id,
		PublicPoolType: model.PublicPoolTypeNovelAI,
	}
	require.NoError(t, model.DB.Create(child).Error)

	adminPrivate := &model.Token{
		UserId:  1,
		Key:     "secret-admin-key",
		KeyKind: model.TokenKeyKindNovelAI,
		Name:    "管理员",
		Status:  common.TokenStatusEnabled,
	}
	require.NoError(t, model.DB.Create(adminPrivate).Error)

	require.NoError(t, model.DB.Create(&model.PublicKeyClaim{
		DiscordId:   "d-1",
		PoolType:    model.PublicPoolTypeNovelAI,
		DiscordName: "Noititia",
		TokenId:     child.Id,
		PoolId:      parent.Id,
	}).Error)

	now := time.Now().Unix()
	require.NoError(t, model.LOG_DB.Create(&model.Log{
		UserId:    1,
		Username:  "root",
		CreatedAt: now - 10,
		Type:      model.LogTypeConsume,
		TokenId:   child.Id,
		TokenName: "公益-Noititia",
		ModelName: "nai-diffusion-5-full",
		UseTime:   4,
		Ip:        "198.51.100.1",
		RequestId: "req-secret",
		Other:     `{"image_count":2,"image_size":"832x1216","billing_source":"contributed_pool","admin_info":{"secret":"x"}}`,
	}).Error)
	require.NoError(t, model.LOG_DB.Create(&model.Log{
		UserId:    1,
		Username:  "root",
		CreatedAt: now - 5,
		Type:      model.LogTypeConsume,
		TokenId:   adminPrivate.Id,
		TokenName: "管理员",
		ModelName: "nai-diffusion-5-curated",
		UseTime:   3,
		Other:     `{"image_count":1,"image_size":"1024x1024","billing_source":"novelai_official"}`,
	}).Error)

	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/novelai/pool/recent-calls", nil)
	req.AddCookie(&http.Cookie{Name: gallerySessionCookieName, Value: ownerCookie})
	r.ServeHTTP(rec, req)
	require.Equal(t, http.StatusOK, rec.Code)

	body := rec.Body.String()
	assert.Contains(t, body, `"user_name":"Noititia"`)
	assert.Contains(t, body, `"model_name":"nai-diffusion-5-full"`)
	assert.Contains(t, body, `"image_count":2`)
	assert.Contains(t, body, `"image_size":"832x1216"`)
	assert.Contains(t, body, `"billing_source":"contributed_pool"`)
	assert.NotContains(t, body, "管理员")
	assert.NotContains(t, body, "nai-diffusion-5-curated")
	assert.NotContains(t, body, "198.51.100.1")
	assert.NotContains(t, body, "req-secret")
	assert.NotContains(t, body, "admin_info")
	assert.NotContains(t, body, "secret-child-key")
	assert.NotContains(t, body, `"root"`)
}
