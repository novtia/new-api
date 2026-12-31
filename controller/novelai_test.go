package controller

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/i18n"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/setting"
	"github.com/QuantumNous/new-api/setting/ratio_setting"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func setupNovelAISubscriptionTest(t *testing.T) {
	t.Helper()
	originalDB := model.DB
	originalLogDB := model.LOG_DB
	originalMemoryCache := common.MemoryCacheEnabled
	originalUsableGroups := setting.UserUsableGroups2JSONString()
	originalGroupRatios := ratio_setting.GroupRatio2JSONString()
	t.Cleanup(func() {
		model.DB = originalDB
		model.LOG_DB = originalLogDB
		common.MemoryCacheEnabled = originalMemoryCache
		_ = setting.UpdateUserUsableGroupsByJSONString(originalUsableGroups)
		_ = ratio_setting.UpdateGroupRatioByJSONString(originalGroupRatios)
		model.ResetPoolLinkCache()
		if originalMemoryCache && originalDB != nil &&
			originalDB.Migrator().HasTable(&model.Channel{}) && originalDB.Migrator().HasTable(&model.Ability{}) {
			model.InitChannelCache()
		}
	})

	db := setupModelListControllerTestDB(t)
	require.NoError(t, i18n.Init())
	require.NoError(t, db.AutoMigrate(&model.Option{}, &model.Token{}, &model.PublicKeyClaim{}, &model.NovelAIContributedKey{}))
	common.MemoryCacheEnabled = true
	model.ResetPoolLinkCache()
	officialNovelAIPoolCache.mu.Lock()
	officialNovelAIPoolCache.expiresAt = time.Time{}
	officialNovelAIPoolCache.raw = nil
	officialNovelAIPoolCache.mu.Unlock()

	require.NoError(t, setting.UpdateUserUsableGroupsByJSONString(`{"default":"Default","vip":"VIP","novelai":"NovelAI"}`))
	require.NoError(t, ratio_setting.UpdateGroupRatioByJSONString(`{"default":1,"vip":2,"novelai":1}`))
}

func newNovelAISubscriptionRouter() *gin.Engine {
	r := gin.New()
	r.GET("/user/subscription", middleware.TokenAuthWithoutPoolLock(), NovelAISubscription)
	return r
}

func TestNovelAISubscriptionPassthroughAndPoolConcurrency(t *testing.T) {
	setupNovelAISubscriptionTest(t)

	var gotAuth string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		assert.Equal(t, "/user/subscription", r.URL.Path)
		gotAuth = r.Header.Get("Authorization")
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"tier":3,"active":true,"expiresAt":1800000000,"trainingStepsLeft":{"fixedTrainingStepsLeft":9000,"purchasedTrainingSteps":120},"usage":{"percent":64,"purchasedPercent":114,"isNegative":false}}`))
	}))
	t.Cleanup(upstream.Close)

	user := &model.User{
		Username:    "nai_user",
		Password:    "password",
		Role:        common.RoleAdminUser,
		Status:      common.UserStatusEnabled,
		Group:       "default",
		AffCode:     "nai-user-aff",
		Quota:       100000,
		AccessToken: common.GetPointer("user-at"),
	}
	require.NoError(t, model.DB.Create(user).Error)

	pool := &model.Token{
		UserId:           user.Id,
		Key:              "pool" + common.GetRandomString(16),
		KeyKind:          model.TokenKeyKindNovelAI,
		KeyPrefix:        model.TokenKeyPrefixNovelAI,
		Group:            "novelai",
		Name:             "pool",
		Status:           common.TokenStatusEnabled,
		ExpiredTime:      -1,
		RemainQuota:      50000,
		IsPublicPool:     true,
		PublicPoolType:   model.PublicPoolTypeNovelAI,
		PoolQuotaPercent: 50,
	}
	require.NoError(t, model.DB.Create(pool).Error)
	child := &model.Token{
		UserId:         user.Id,
		Key:            "child" + common.GetRandomString(16),
		KeyKind:        model.TokenKeyKindNovelAI,
		KeyPrefix:      model.TokenKeyPrefixNovelAI,
		Group:          "novelai",
		Name:           "child",
		Status:         common.TokenStatusEnabled,
		ExpiredTime:    -1,
		UnlimitedQuota: true,
		PoolParentId:   pool.Id,
		PublicPoolType: model.PublicPoolTypeNovelAI,
		DailyCapQuota:  10000,
	}
	require.NoError(t, model.DB.Create(child).Error)

	priority := int64(10)
	weight := uint(100)
	ch := &model.Channel{
		Type:     constant.ChannelTypeNovelAI,
		Key:      "pst-upstream-secret-1\npst-upstream-secret-2",
		Status:   common.ChannelStatusEnabled,
		Name:     "novelai-official",
		BaseURL:  common.GetPointer(upstream.URL),
		Models:   "nai-diffusion-5-full,nai-diffusion-5-curated",
		Group:    "novelai",
		Priority: &priority,
		Weight:   &weight,
		ChannelInfo: model.ChannelInfo{
			IsMultiKey:           true,
			MultiKeySize:         2,
			MultiKeyMode:         constant.MultiKeyModePolling,
			MultiKeyPollingIndex: 1,
		},
	}
	require.NoError(t, model.DB.Create(ch).Error)
	require.NoError(t, ch.AddAbilities(nil))
	model.InitChannelCache()

	// Hold the single in-flight public pool slot to prove /user/subscription does
	// not contend on the generation concurrency lock.
	release, ok := model.AcquirePublicPoolCall(child.Id)
	require.True(t, ok)
	defer release()

	r := newNovelAISubscriptionRouter()
	req := httptest.NewRequest(http.MethodGet, "/user/subscription", nil)
	req.Header.Set("Authorization", "Bearer nai-"+child.Key)
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)

	require.Equal(t, http.StatusOK, rec.Code)
	assert.NotEmpty(t, gotAuth)
	// Public pool subscription aggregates both enabled channel keys with PoolQuotaPercent=50:
	// 2 * (64+114) * 50% = 178 -> percent=100, purchasedPercent=78; 2 * (9000+120) * 50% = 9120.
	// Raw owner metadata such as expiresAt is stripped.
	assert.NotContains(t, rec.Body.String(), "expiresAt")
	assert.Contains(t, rec.Body.String(), `"shared_pool":true`)
	assert.Contains(t, rec.Body.String(), `"online_keys":2`)
	assert.Contains(t, rec.Body.String(), `"fixedTrainingStepsLeft":9120`)
	assert.Contains(t, rec.Body.String(), `"percent":100`)
	assert.Contains(t, rec.Body.String(), `"purchasedPercent":78`)

	// Polling index must remain untouched by the read-only subscription check.
	cachedInfo, err := model.CacheGetChannelInfo(ch.Id)
	require.NoError(t, err)
	assert.Equal(t, 1, cachedInfo.MultiKeyPollingIndex)
}

func TestNovelAISubscriptionFallbackPinAndModelLimits(t *testing.T) {
	setupNovelAISubscriptionTest(t)

	badUpstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte(`{"statusCode":401,"message":"invalid token"}`))
	}))
	t.Cleanup(badUpstream.Close)

	goodUpstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"tier":3,"active":true,"trainingStepsLeft":{"fixedTrainingStepsLeft":10000,"purchasedTrainingSteps":0},"usage":{"percent":100}}`))
	}))
	t.Cleanup(goodUpstream.Close)

	admin := &model.User{
		Username: "nai_admin",
		Password: "password",
		Role:     common.RoleAdminUser,
		Status:   common.UserStatusEnabled,
		Group:    "default",
		AffCode:  "nai-admin-aff",
		Quota:    100000,
	}
	require.NoError(t, model.DB.Create(admin).Error)

	adminToken := &model.Token{
		UserId:         admin.Id,
		Key:            "adm" + common.GetRandomString(16),
		KeyKind:        model.TokenKeyKindNovelAI,
		KeyPrefix:      model.TokenKeyPrefixNovelAI,
		Group:          "novelai",
		Name:           "admin-key",
		Status:         common.TokenStatusEnabled,
		ExpiredTime:    -1,
		UnlimitedQuota: true,
	}
	require.NoError(t, model.DB.Create(adminToken).Error)

	restrictedToken := &model.Token{
		UserId:             admin.Id,
		Key:                "lim" + common.GetRandomString(16),
		KeyKind:            model.TokenKeyKindNovelAI,
		KeyPrefix:          model.TokenKeyPrefixLLM,
		Group:              "novelai",
		Name:               "restricted-key",
		Status:             common.TokenStatusEnabled,
		ExpiredTime:        -1,
		UnlimitedQuota:     true,
		ModelLimitsEnabled: true,
		ModelLimits:        "gpt-4o",
	}
	require.NoError(t, model.DB.Create(restrictedToken).Error)

	highPrio := int64(20)
	lowPrio := int64(5)
	chBad := &model.Channel{
		Type:     constant.ChannelTypeNovelAI,
		Key:      "pst-bad",
		Status:   common.ChannelStatusEnabled,
		Name:     "novelai-bad",
		BaseURL:  common.GetPointer(badUpstream.URL),
		Models:   "nai-diffusion-5-full",
		Group:    "novelai",
		Priority: &highPrio,
	}
	chGood := &model.Channel{
		Type:     constant.ChannelTypeNovelAI,
		Key:      "pst-good",
		Status:   common.ChannelStatusEnabled,
		Name:     "novelai-good",
		BaseURL:  common.GetPointer(goodUpstream.URL),
		Models:   "nai-diffusion-5-full",
		Group:    "novelai",
		Priority: &lowPrio,
	}
	chOpenAI := &model.Channel{
		Type:     constant.ChannelTypeOpenAI,
		Key:      "sk-openai",
		Status:   common.ChannelStatusEnabled,
		Name:     "openai-other",
		Models:   "gpt-4o",
		Group:    "default",
		Priority: &highPrio,
	}
	require.NoError(t, model.DB.Create(chBad).Error)
	require.NoError(t, chBad.AddAbilities(nil))
	require.NoError(t, model.DB.Create(chGood).Error)
	require.NoError(t, chGood.AddAbilities(nil))
	require.NoError(t, model.DB.Create(chOpenAI).Error)
	require.NoError(t, chOpenAI.AddAbilities(nil))
	model.InitChannelCache()

	r := newNovelAISubscriptionRouter()

	t.Run("falls back to secondary NovelAI channel when primary returns 401", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/user/subscription", nil)
		req.Header.Set("Authorization", "Bearer nai-"+adminToken.Key)
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)

		require.Equal(t, http.StatusOK, rec.Code)
		assert.JSONEq(t, `{"tier":3,"active":true,"trainingStepsLeft":{"fixedTrainingStepsLeft":10000,"purchasedTrainingSteps":0},"usage":{"percent":100}}`, rec.Body.String())
	})

	t.Run("admin pin hits exact channel and forwards upstream error", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/user/subscription", nil)
		req.Header.Set("Authorization", fmt.Sprintf("Bearer nai-%s-%d", adminToken.Key, chBad.Id))
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)

		require.Equal(t, http.StatusUnauthorized, rec.Code)
		assert.JSONEq(t, `{"statusCode":401,"message":"invalid token"}`, rec.Body.String())
	})

	t.Run("admin pin to non-NovelAI channel is rejected", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/user/subscription", nil)
		req.Header.Set("Authorization", fmt.Sprintf("Bearer nai-%s-%d", adminToken.Key, chOpenAI.Id))
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)

		require.Equal(t, http.StatusBadRequest, rec.Code)
		assert.Contains(t, strings.ToLower(rec.Body.String()), "novelai")
	})

	t.Run("token model limits forbid channels with no allowed NovelAI model (legacy sk- prefix)", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/user/subscription", nil)
		req.Header.Set("Authorization", "Bearer sk-"+restrictedToken.Key)
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)

		require.Equal(t, http.StatusForbidden, rec.Code)
	})
}

func TestTokenKindManagementAndUpstreamSubscriptions(t *testing.T) {
	setupNovelAISubscriptionTest(t)
	gin.SetMode(gin.TestMode)

	admin := &model.User{Username: "nai_mgr", Password: "password", Role: common.RoleAdminUser, Status: common.UserStatusEnabled, Group: "default", AffCode: "nai-mgr", Quota: 100000}
	require.NoError(t, model.DB.Create(admin).Error)

	var seenCookie string
	multiUpstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seenCookie = r.Header.Get("Cookie")
		w.Header().Set("Content-Type", "application/json")
		switch r.Header.Get("Authorization") {
		case "Bearer pst-key-1":
			_, _ = w.Write([]byte(`{"tier":3,"active":true,"trainingStepsLeft":{"fixedTrainingStepsLeft":9000,"purchasedTrainingSteps":120},"usage":{"percent":64,"isNegative":false}}`))
		case "Bearer pst-key-2":
			_, _ = w.Write([]byte(`{"tier":3,"active":true,"trainingStepsLeft":{"fixedTrainingStepsLeft":8000,"purchasedTrainingSteps":50}}`))
		default:
			w.WriteHeader(http.StatusUnauthorized)
		}
	}))
	t.Cleanup(multiUpstream.Close)

	failUpstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte(`{"message":"secret-leak"}`))
	}))
	t.Cleanup(failUpstream.Close)

	chMulti := &model.Channel{
		Type:           constant.ChannelTypeNovelAI,
		Key:            "pst-key-1\npst-key-2",
		Status:         common.ChannelStatusEnabled,
		Name:           "novelai-multi",
		BaseURL:        common.GetPointer(multiUpstream.URL),
		Group:          "novelai",
		HeaderOverride: common.GetPointer(`{"Cookie":"{header.cookie}"}`),
		ChannelInfo:    model.ChannelInfo{IsMultiKey: true, MultiKeySize: 2, MultiKeyMode: constant.MultiKeyModePolling},
	}
	chFail := &model.Channel{
		Type:    constant.ChannelTypeNovelAI,
		Key:     "pst-bad-secret",
		Status:  common.ChannelStatusEnabled,
		Name:    "novelai-fail",
		BaseURL: common.GetPointer(failUpstream.URL),
		Group:   "novelai",
	}
	require.NoError(t, model.DB.Create(chMulti).Error)
	require.NoError(t, model.DB.Create(chFail).Error)
	model.InitChannelCache()

	r := gin.New()
	asAdmin := func(c *gin.Context) {
		c.Set("id", admin.Id)
		c.Set("role", admin.Role)
		c.Set("group", admin.Group)
		c.Next()
	}
	r.POST("/api/token/", asAdmin, AddToken)
	r.PUT("/api/token/", asAdmin, UpdateToken)
	r.POST("/api/token/batch/keys", asAdmin, GetTokenKeysBatch)
	r.GET("/api/token/novelai/subscription", asAdmin, GetNovelAIUpstreamSubscriptions)
	r.GET("/api/usage/token/", middleware.TokenAuthReadOnly(), GetTokenUsage)

	postJSON := func(method, target, body string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(method, target, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Cookie", "admin_session=top-secret")
		r.ServeHTTP(rec, req)
		return rec
	}

	// Reject cross-kind creation.
	assert.Contains(t, postJSON(http.MethodPost, "/api/token/", `{"name":"bad-llm","key_kind":"llm","group":"novelai","unlimited_quota":true}`).Body.String(), `"success":false`)
	assert.Contains(t, postJSON(http.MethodPost, "/api/token/", `{"name":"bad-nai","key_kind":"novelai","group":"default","unlimited_quota":true}`).Body.String(), `"success":false`)
	assert.Contains(t, postJSON(http.MethodPost, "/api/token/", `{"name":"bad-auto","key_kind":"llm","group":"auto","auto_groups":["novelai"],"unlimited_quota":true}`).Body.String(), `"success":false`)

	// Create valid LLM and NovelAI keys.
	assert.Contains(t, postJSON(http.MethodPost, "/api/token/", `{"name":"ok-llm","key_kind":"llm","group":"default","unlimited_quota":true}`).Body.String(), `"success":true`)
	assert.Contains(t, postJSON(http.MethodPost, "/api/token/", `{"name":"ok-nai","key_kind":"novelai","remain_quota":10000,"unlimited_quota":false}`).Body.String(), `"success":true`)

	var llmTok, naiTok model.Token
	require.NoError(t, model.DB.Where("name = ?", "ok-llm").Take(&llmTok).Error)
	require.NoError(t, model.DB.Where("name = ?", "ok-nai").Take(&naiTok).Error)
	assert.Equal(t, model.TokenKeyPrefixLLM, llmTok.KeyPrefix)
	assert.Equal(t, model.TokenKeyPrefixNovelAI, naiTok.KeyPrefix)
	assert.Equal(t, "novelai", naiTok.Group)

	// Reject changing key_kind or group across kinds; status_only still works.
	assert.Contains(t, postJSON(http.MethodPut, "/api/token/", fmt.Sprintf(`{"id":%d,"name":"ok-nai","key_kind":"llm","group":"novelai","remain_quota":10000}`, naiTok.Id)).Body.String(), `"success":false`)
	assert.Contains(t, postJSON(http.MethodPut, "/api/token/", fmt.Sprintf(`{"id":%d,"name":"ok-nai","group":"default","remain_quota":10000}`, naiTok.Id)).Body.String(), `"success":false`)
	assert.Contains(t, postJSON(http.MethodPut, "/api/token/?status_only=true", fmt.Sprintf(`{"id":%d,"status":%d}`, naiTok.Id, common.TokenStatusDisabled)).Body.String(), `"success":true`)
	assert.Contains(t, postJSON(http.MethodPut, "/api/token/?status_only=true", fmt.Sprintf(`{"id":%d,"status":%d}`, naiTok.Id, common.TokenStatusEnabled)).Body.String(), `"success":true`)

	// Toggling public pool ON without public_pool_type defaults to novelai for NovelAI keys.
	toggleRec := postJSON(http.MethodPut, "/api/token/", fmt.Sprintf(`{"id":%d,"name":"ok-nai","group":"novelai","remain_quota":10000,"is_public_pool":true}`, naiTok.Id))
	assert.Contains(t, toggleRec.Body.String(), `"success":true`)
	require.NoError(t, model.DB.First(&naiTok, naiTok.Id).Error)
	assert.Equal(t, model.PublicPoolTypeNovelAI, naiTok.PublicPoolType)

	// Batch keys returns matching prefixes.
	batchRec := postJSON(http.MethodPost, "/api/token/batch/keys", fmt.Sprintf(`{"ids":[%d,%d]}`, llmTok.Id, naiTok.Id))
	var batchResp struct {
		Success bool `json:"success"`
		Data    struct {
			Keys     map[string]string `json:"keys"`
			Prefixes map[string]string `json:"prefixes"`
		} `json:"data"`
	}
	require.NoError(t, json.Unmarshal(batchRec.Body.Bytes(), &batchResp))
	require.True(t, batchResp.Success)
	assert.Equal(t, "sk-", batchResp.Data.Prefixes[fmt.Sprint(llmTok.Id)])
	assert.Equal(t, "nai-", batchResp.Data.Prefixes[fmt.Sprint(naiTok.Id)])

	// GetTokenUsage works with nai- prefixed key and reports key_kind/key_prefix.
	usageRec := httptest.NewRecorder()
	usageReq := httptest.NewRequest(http.MethodGet, "/api/usage/token/", nil)
	usageReq.Header.Set("Authorization", "Bearer nai-"+naiTok.Key)
	r.ServeHTTP(usageRec, usageReq)
	require.Equal(t, http.StatusOK, usageRec.Code)
	assert.Contains(t, usageRec.Body.String(), `"key_kind":"novelai"`)
	assert.Contains(t, usageRec.Body.String(), `"key_prefix":"nai-"`)

	// Admin upstream subscription probe covers multi-key channels, strips browser headers, and sanitizes errors.
	subRec := postJSON(http.MethodGet, "/api/token/novelai/subscription", "")
	require.Equal(t, http.StatusOK, subRec.Code)
	assert.NotContains(t, subRec.Body.String(), "secret-leak")
	assert.NotContains(t, subRec.Body.String(), "pst-bad-secret")
	assert.NotEqual(t, "admin_session=top-secret", seenCookie)

	var subResp struct {
		Success bool `json:"success"`
		Data    struct {
			Items []NovelAIUpstreamSubscriptionItem `json:"items"`
		} `json:"data"`
	}
	require.NoError(t, json.Unmarshal(subRec.Body.Bytes(), &subResp))
	require.True(t, subResp.Success)
	require.Len(t, subResp.Data.Items, 3)

	assert.Equal(t, 1, subResp.Data.Items[0].KeyIndex)
	assert.Equal(t, 2, subResp.Data.Items[0].EnabledKeyCount)
	require.NotNil(t, subResp.Data.Items[0].OpusPercent)
	assert.Equal(t, 64, *subResp.Data.Items[0].OpusPercent)

	assert.Equal(t, 2, subResp.Data.Items[1].KeyIndex)
	require.NotNil(t, subResp.Data.Items[1].OpusPercent)
	assert.Equal(t, 80, *subResp.Data.Items[1].OpusPercent)

	assert.Equal(t, "upstream_auth_failed", subResp.Data.Items[2].Error)
}
