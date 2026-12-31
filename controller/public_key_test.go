package controller

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

type mockDiscordUser struct {
	id       string
	username string
	member   bool
	joinedAt time.Time
}

type mockDiscord struct {
	mu    sync.Mutex
	users map[string]*mockDiscordUser // authorization code -> user
}

var snowflakeSeq int64

// makeSnowflake 按 Discord 雪花规则生成 ID；低 22 位用递增序号，保证同一毫秒创建的用户 ID 也不同。
func makeSnowflake(created time.Time) string {
	seq := atomic.AddInt64(&snowflakeSeq, 1) & 0x3FFFFF
	return strconv.FormatInt((created.UnixMilli()-1420070400000)<<22|seq, 10)
}

// newMockDiscord 启动一个本地 Discord API 替身，授权码即用户标识。
func newMockDiscord(t *testing.T) *mockDiscord {
	t.Helper()
	md := &mockDiscord{users: map[string]*mockDiscordUser{}}
	byToken := func(r *http.Request) *mockDiscordUser {
		md.mu.Lock()
		defer md.mu.Unlock()
		return md.users[strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer at-")]
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/oauth2/token", func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		code := r.PostForm.Get("code")
		md.mu.Lock()
		_, ok := md.users[code]
		md.mu.Unlock()
		if !ok {
			w.WriteHeader(http.StatusBadRequest)
			_, _ = w.Write([]byte(`{"error":"invalid_grant"}`))
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]string{"access_token": "at-" + code})
	})
	mux.HandleFunc("/users/@me", func(w http.ResponseWriter, r *http.Request) {
		u := byToken(r)
		if u == nil {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]string{"id": u.id, "username": u.username, "global_name": u.username})
	})
	mux.HandleFunc("/users/@me/guilds/", func(w http.ResponseWriter, r *http.Request) {
		u := byToken(r)
		if u == nil {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		if !strings.HasSuffix(r.URL.Path, "/"+defaultPoolGuildID+"/member") || !u.member {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]string{"joined_at": u.joinedAt.UTC().Format("2006-01-02T15:04:05.000000+00:00")})
	})
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)

	oldBase := discordAPIBase
	discordAPIBase = srv.URL
	t.Cleanup(func() { discordAPIBase = oldBase })
	return md
}

func (md *mockDiscord) addUser(code, name string, accountAge, joinAge time.Duration, member bool) {
	md.mu.Lock()
	defer md.mu.Unlock()
	md.users[code] = &mockDiscordUser{
		id:       makeSnowflake(time.Now().Add(-accountAge)),
		username: name,
		member:   member,
		joinedAt: time.Now().Add(-joinAge),
	}
}

func setupPublicKeyTest(t *testing.T) *mockDiscord {
	t.Helper()
	db := setupModelListControllerTestDB(t)
	require.NoError(t, db.AutoMigrate(&model.Token{}, &model.PublicKeyClaim{}))
	model.ResetPoolLinkCache()
	t.Setenv("PUBLIC_POOL_DISCORD_CLIENT_ID", "test-client")
	t.Setenv("PUBLIC_POOL_DISCORD_CLIENT_SECRET", "test-secret")
	return newMockDiscord(t)
}

func createPoolForTest(t *testing.T, remain int) *model.Token {
	t.Helper()
	pool := &model.Token{
		UserId: 1, Key: "pool-" + common.GetRandomString(10), Name: "公益池",
		Status: common.TokenStatusEnabled, ExpiredTime: -1, RemainQuota: remain, IsPublicPool: true,
	}
	require.NoError(t, pool.Insert())
	return pool
}

const (
	oldAccount = 400 * 24 * time.Hour
	oldMember  = 30 * 24 * time.Hour
)

func countChildren(t *testing.T, poolID int) int64 {
	t.Helper()
	var n int64
	require.NoError(t, model.DB.Model(&model.Token{}).Where("pool_parent_id = ?", poolID).Count(&n).Error)
	return n
}

func TestProcessDiscordClaimSuccessAndIdempotent(t *testing.T) {
	md := setupPublicKeyTest(t)
	pool := createPoolForTest(t, 10_000_000)
	md.addUser("alice", "alice", oldAccount, oldMember, true)

	ticket, errCode := processDiscordClaim(context.Background(), "alice", "http://x/cb", "10.0.0.1", model.PublicPoolTypeLLM)
	require.Empty(t, errCode)
	assert.True(t, strings.HasPrefix(ticket.key, "sk-"))
	assert.Equal(t, model.PublicPoolTypeLLM, ticket.poolType)
	assert.False(t, ticket.existing)

	child, err := model.GetTokenById(1 + pool.Id)
	require.NoError(t, err)
	assert.Equal(t, pool.Id, child.PoolParentId)
	assert.Equal(t, strings.TrimPrefix(ticket.key, "sk-"), child.Key)
	assert.False(t, child.AllowUserQuotaQuery)

	// 同一个 Discord 账号换 IP 再来，拿到同一把 Key，不会新建。
	again, errCode := processDiscordClaim(context.Background(), "alice", "http://x/cb", "203.0.113.77", model.PublicPoolTypeLLM)
	require.Empty(t, errCode)
	assert.True(t, again.existing)
	assert.Equal(t, ticket.key, again.key)
	assert.EqualValues(t, 1, countChildren(t, pool.Id))
}

func TestProcessDiscordClaimSeparatePoolsPerType(t *testing.T) {
	md := setupPublicKeyTest(t)
	llmPool := createPoolForTest(t, 10_000_000)
	naiPool := model.Token{
		UserId:           1,
		Key:              "pool-nai-" + common.GetRandomString(8),
		KeyKind:          model.TokenKeyKindNovelAI,
		KeyPrefix:        model.TokenKeyPrefixNovelAI,
		Group:            "novelai",
		Name:             "novelai-pool",
		Status:           common.TokenStatusEnabled,
		ExpiredTime:      -1,
		RemainQuota:      8_000_000,
		IsPublicPool:     true,
		PublicPoolType:   model.PublicPoolTypeNovelAI,
		PoolQuotaPercent: 50,
	}
	require.NoError(t, naiPool.Insert())
	md.addUser("alice", "alice", oldAccount, oldMember, true)

	llmTicket, errCode := processDiscordClaim(context.Background(), "alice", "http://x/cb", "10.0.0.1", model.PublicPoolTypeLLM)
	require.Empty(t, errCode)
	naiTicket, errCode := processDiscordClaim(context.Background(), "alice", "http://x/cb", "10.0.0.1", model.PublicPoolTypeNovelAI)
	require.Empty(t, errCode)
	assert.NotEqual(t, llmTicket.key, naiTicket.key)
	assert.True(t, strings.HasPrefix(llmTicket.key, "sk-"))
	assert.True(t, strings.HasPrefix(naiTicket.key, "nai-"))
	assert.Equal(t, model.PublicPoolTypeLLM, llmTicket.poolType)
	assert.Equal(t, model.PublicPoolTypeNovelAI, naiTicket.poolType)
	assert.EqualValues(t, 1, countChildren(t, llmPool.Id))
	assert.EqualValues(t, 1, countChildren(t, naiPool.Id))
	assert.Equal(t, "/balance/llm", poolRedirectPath(model.PublicPoolTypeLLM))
	assert.Equal(t, "/balance/novelai", poolRedirectPath(model.PublicPoolTypeNovelAI))
}

func TestProcessDiscordClaimRejections(t *testing.T) {
	md := setupPublicKeyTest(t)
	pool := createPoolForTest(t, 10_000_000)
	md.addUser("stranger", "stranger", oldAccount, oldMember, false)
	md.addUser("newbie", "newbie", 2*24*time.Hour, oldMember, true)
	md.addUser("justjoined", "justjoined", oldAccount, time.Hour, true)

	cases := map[string]string{
		"stranger":   pkErrNotMember,
		"newbie":     pkErrAccountTooNew,
		"justjoined": pkErrJoinedTooRecent,
		"unknown":    pkErrDiscord,
	}
	for code, want := range cases {
		_, errCode := processDiscordClaim(context.Background(), code, "http://x/cb", "10.0.0.2", model.PublicPoolTypeLLM)
		assert.Equal(t, want, errCode, code)
	}
	assert.EqualValues(t, 0, countChildren(t, pool.Id), "rejected visitors must not receive keys")
}

func TestProcessDiscordClaimBannedAccountCannotReclaim(t *testing.T) {
	md := setupPublicKeyTest(t)
	createPoolForTest(t, 10_000_000)
	md.addUser("mallory", "mallory", oldAccount, oldMember, true)

	_, errCode := processDiscordClaim(context.Background(), "mallory", "http://x/cb", "10.0.0.3", model.PublicPoolTypeLLM)
	require.Empty(t, errCode)
	var claim model.PublicKeyClaim
	require.NoError(t, model.DB.First(&claim).Error)
	require.NoError(t, model.BanPublicKeyClaim(claim.Id))

	_, errCode = processDiscordClaim(context.Background(), "mallory", "http://x/cb", "198.51.100.9", model.PublicPoolTypeLLM)
	assert.Equal(t, pkErrBanned, errCode)
}

func TestProcessDiscordClaimIPLimitAndNoPool(t *testing.T) {
	md := setupPublicKeyTest(t)
	t.Setenv("PUBLIC_POOL_CLAIMS_PER_IP_PER_DAY", "2")

	md.addUser("u1", "u1", oldAccount, oldMember, true)
	_, errCode := processDiscordClaim(context.Background(), "u1", "http://x/cb", "10.0.0.4", model.PublicPoolTypeLLM)
	assert.Equal(t, pkErrNoPool, errCode, "no pool configured yet")

	createPoolForTest(t, 10_000_000)
	for i, name := range []string{"u1", "u2", "u3"} {
		md.addUser(name, name, oldAccount, oldMember, true)
		_, errCode := processDiscordClaim(context.Background(), name, "http://x/cb", "10.0.0.5", model.PublicPoolTypeLLM)
		if i < 2 {
			assert.Empty(t, errCode, name)
		} else {
			assert.Equal(t, pkErrIPLimit, errCode, name)
		}
	}
}

func TestProcessDiscordClaimRespectsHourlyGlobalLimit(t *testing.T) {
	md := setupPublicKeyTest(t)
	t.Setenv("PUBLIC_POOL_MAX_CLAIMS_PER_HOUR", "1")
	createPoolForTest(t, 10_000_000)
	md.addUser("a", "a", oldAccount, oldMember, true)
	md.addUser("b", "b", oldAccount, oldMember, true)

	_, errCode := processDiscordClaim(context.Background(), "a", "http://x/cb", "10.0.1.1", model.PublicPoolTypeLLM)
	require.Empty(t, errCode)
	_, errCode = processDiscordClaim(context.Background(), "b", "http://x/cb", "10.0.1.2", model.PublicPoolTypeLLM)
	assert.Equal(t, pkErrBusy, errCode)
}

func TestOneTimeStoreCannotBeReused(t *testing.T) {
	s := newOneTimeStore[int](time.Minute)
	token, ok := s.put(7)
	require.True(t, ok)
	v, ok := s.take(token)
	assert.True(t, ok)
	assert.Equal(t, 7, v)
	_, ok = s.take(token)
	assert.False(t, ok, "second use must fail")

	_, ok = s.take("")
	assert.False(t, ok)

	expired := newOneTimeStore[int](-time.Second)
	token, _ = expired.put(1)
	_, ok = expired.take(token)
	assert.False(t, ok, "expired entries are rejected")
}

func publicKeyRouter() *gin.Engine {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.GET("/config", GetPublicKeyConfig)
	r.GET("/start", PublicKeyDiscordStart)
	r.GET("/callback", PublicKeyDiscordCallback)
	r.POST("/redeem", PublicKeyRedeem)
	return r
}

func doRequest(r http.Handler, method, target, body, ip string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, target, strings.NewReader(body))
	req.Header.Set("CF-Connecting-IP", ip)
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	return w
}

func TestPublicKeyHTTPFlowEndToEnd(t *testing.T) {
	md := setupPublicKeyTest(t)
	createPoolForTest(t, 10_000_000)
	md.addUser("bob", "bob", oldAccount, oldMember, true)
	r := publicKeyRouter()
	ip := "192.0.2.10"

	// 配置接口
	w := doRequest(r, http.MethodGet, "/config", "", ip)
	var cfg struct {
		Data struct {
			Available bool    `json:"available"`
			DailyCap  float64 `json:"daily_cap_usd"`
		} `json:"data"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &cfg))
	assert.True(t, cfg.Data.Available)
	assert.InDelta(t, 10.0, cfg.Data.DailyCap, 0.001)

	// 发起授权，拿到带 state 的 Discord 地址
	w = doRequest(r, http.MethodGet, "/start", "", ip)
	var start struct {
		Success bool `json:"success"`
		Data    struct {
			URL string `json:"url"`
		} `json:"data"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &start))
	require.True(t, start.Success)
	authURL, err := url.Parse(start.Data.URL)
	require.NoError(t, err)
	assert.Equal(t, "identify guilds.members.read", authURL.Query().Get("scope"))
	state := authURL.Query().Get("state")
	require.NotEmpty(t, state)

	// 回调：成功后重定向到 /balance#ticket=...
	w = doRequest(r, http.MethodGet, "/callback?code=bob&state="+state, "", ip)
	require.Equal(t, http.StatusFound, w.Code)
	loc := w.Header().Get("Location")
	require.True(t, strings.HasPrefix(loc, "/balance#ticket="), loc)
	ticket := strings.TrimPrefix(loc, "/balance#ticket=")

	// 同一个 state 不能再次使用
	w = doRequest(r, http.MethodGet, "/callback?code=bob&state="+state, "", ip)
	assert.Equal(t, "/balance#error="+pkErrStateInvalid, w.Header().Get("Location"))

	// 票据只能兑换一次
	w = doRequest(r, http.MethodPost, "/redeem", `{"ticket":"`+ticket+`"}`, ip)
	var redeem struct {
		Success bool `json:"success"`
		Data    struct {
			Key string `json:"key"`
		} `json:"data"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &redeem))
	require.True(t, redeem.Success)
	assert.True(t, strings.HasPrefix(redeem.Data.Key, "sk-"))

	w = doRequest(r, http.MethodPost, "/redeem", `{"ticket":"`+ticket+`"}`, ip)
	assert.Contains(t, w.Body.String(), `"success":false`)
}

func TestPublicKeyCallbackDeniedAndForgedState(t *testing.T) {
	setupPublicKeyTest(t)
	createPoolForTest(t, 10_000_000)
	r := publicKeyRouter()

	w := doRequest(r, http.MethodGet, "/callback?code=x&state=forged", "", "192.0.2.20")
	assert.Equal(t, "/balance#error="+pkErrStateInvalid, w.Header().Get("Location"))

	w = doRequest(r, http.MethodGet, "/start", "", "192.0.2.21")
	var start struct {
		Data struct {
			URL string `json:"url"`
		} `json:"data"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &start))
	u, _ := url.Parse(start.Data.URL)
	w = doRequest(r, http.MethodGet, "/callback?error=access_denied&state="+u.Query().Get("state"), "", "192.0.2.21")
	assert.Equal(t, "/balance#error="+pkErrDenied, w.Header().Get("Location"))
}

func TestPublicKeyStartRateLimitedPerIP(t *testing.T) {
	setupPublicKeyTest(t)
	createPoolForTest(t, 10_000_000)
	r := publicKeyRouter()

	blocked := 0
	for i := 0; i < 14; i++ {
		w := doRequest(r, http.MethodGet, "/start", "", "192.0.2.30")
		if strings.Contains(w.Body.String(), pkErrRateLimited) {
			blocked++
		}
	}
	assert.Equal(t, 4, blocked)
}

func TestPublicKeyConfigUnavailableWithoutPoolOrDiscord(t *testing.T) {
	setupPublicKeyTest(t)
	r := publicKeyRouter()

	w := doRequest(r, http.MethodGet, "/config", "", "192.0.2.40")
	assert.Contains(t, w.Body.String(), `"reason":"`+pkErrNoPool+`"`)

	t.Setenv("PUBLIC_POOL_DISCORD_CLIENT_ID", "")
	t.Setenv("PUBLIC_POOL_DISCORD_CLIENT_SECRET", "")
	w = doRequest(r, http.MethodGet, "/config", "", "192.0.2.40")
	assert.Contains(t, w.Body.String(), `"reason":"`+pkErrDisabled+`"`)
}

func TestDiscordSnowflakeTime(t *testing.T) {
	want := time.Date(2020, 5, 17, 8, 30, 0, 0, time.UTC)
	got, ok := discordSnowflakeTime(makeSnowflake(want))
	require.True(t, ok)
	assert.WithinDuration(t, want, got, time.Second)
	_, ok = discordSnowflakeTime("not-a-number")
	assert.False(t, ok)
}

func TestValidatePublicPoolToggle(t *testing.T) {
	ctxWithRole := func(role int) *gin.Context {
		c, _ := gin.CreateTestContext(httptest.NewRecorder())
		c.Request = httptest.NewRequest(http.MethodPost, "/", nil)
		c.Set("role", role)
		return c
	}

	assert.False(t, validatePublicPoolToggle(ctxWithRole(common.RoleCommonUser), nil, false, false), "ordinary users cannot create public keys")
	assert.True(t, validatePublicPoolToggle(ctxWithRole(common.RoleAdminUser), nil, false, false))
	assert.False(t, validatePublicPoolToggle(ctxWithRole(common.RoleAdminUser), nil, true, false), "unlimited LLM keys cannot be public")
	assert.True(t, validatePublicPoolToggle(ctxWithRole(common.RoleAdminUser), nil, true, true), "novelai public keys are always unlimited")
	assert.False(t, validatePublicPoolToggle(ctxWithRole(common.RoleAdminUser), &model.Token{PoolParentId: 5}, false, false), "claimed keys cannot be public pools")
}

func TestBalanceUnlockRequiresTurnstile(t *testing.T) {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.POST("/unlock", BalanceUnlock)

	old := common.TurnstileCheckEnabled
	t.Cleanup(func() { common.TurnstileCheckEnabled = old })

	common.TurnstileCheckEnabled = false
	w := doRequest(r, http.MethodPost, "/unlock", "", "203.0.113.50")
	assert.Contains(t, w.Body.String(), "turnstile_disabled", "without turnstile nobody may self-unlock")

	common.TurnstileCheckEnabled = true
	w = doRequest(r, http.MethodPost, "/unlock", "", "203.0.113.50")
	assert.Contains(t, w.Body.String(), `"success":true`)
}

func TestGalleryDiscordAuthFlowAndIsolation(t *testing.T) {
	md := setupPublicKeyTest(t)
	require.NoError(t, model.DB.AutoMigrate(&model.GalleryUser{}, &model.GallerySession{}))
	md.addUser("gal_alice", "gal_alice", oldAccount, oldMember, true)
	md.mu.Lock()
	aliceID := md.users["gal_alice"].id
	md.mu.Unlock()

	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.GET("/api/gallery/auth/me", TryGalleryUserAuth(), GetGalleryAuthMe)
	r.GET("/api/gallery/auth/discord/start", GalleryDiscordStart)
	r.GET("/api/public_key/discord/callback", PublicKeyDiscordCallback)
	r.POST("/api/gallery/auth/logout", TryGalleryUserAuth(), GalleryLogout)
	r.GET("/api/gallery/protected", func(c *gin.Context) {
		// Simulate a logged-in New API user session that MUST be ignored by GalleryUserAuth.
		c.Set("id", 99)
		c.Set("role", common.RoleRootUser)
		c.Next()
	}, GalleryUserAuth(), func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"gallery_user_id": c.GetInt(galleryUserIDContextKey)})
	})

	// 1. Works even with no public key pool configured.
	w := doRequest(r, http.MethodGet, "/api/gallery/auth/me", "", "198.51.100.1")
	require.Equal(t, http.StatusOK, w.Code)
	assert.Contains(t, w.Body.String(), `"discord_available":true`)
	assert.Contains(t, w.Body.String(), `"user":null`)

	// 2. New API user context without gallery cookie is rejected with 401.
	w = doRequest(r, http.MethodGet, "/api/gallery/protected", "", "198.51.100.1")
	assert.Equal(t, http.StatusUnauthorized, w.Code)

	// 3. Start sets HttpOnly nonce cookie bound to callback state.
	w = doRequest(r, http.MethodGet, "/api/gallery/auth/discord/start", "", "198.51.100.1")
	require.Equal(t, http.StatusOK, w.Code)
	var start struct {
		Success bool `json:"success"`
		Data    struct {
			URL string `json:"url"`
		} `json:"data"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &start))
	require.True(t, start.Success)
	authURL, err := url.Parse(start.Data.URL)
	require.NoError(t, err)
	state := authURL.Query().Get("state")
	require.NotEmpty(t, state)
	var nonceCookie *http.Cookie
	for _, ck := range w.Result().Cookies() {
		if ck.Name == galleryOAuthNonceCookieName {
			nonceCookie = ck
		}
	}
	require.NotNil(t, nonceCookie)
	assert.True(t, nonceCookie.HttpOnly)

	// 4. Callback missing nonce cookie is rejected (login CSRF defense).
	reqNoNonce := httptest.NewRequest(http.MethodGet, "/api/public_key/discord/callback?code=gal_alice&state="+state, nil)
	reqNoNonce.Header.Set("CF-Connecting-IP", "198.51.100.1")
	wNoNonce := httptest.NewRecorder()
	r.ServeHTTP(wNoNonce, reqNoNonce)
	assert.Equal(t, http.StatusFound, wNoNonce.Code)
	assert.Equal(t, "/novelai/gallery#auth_error="+pkErrStateInvalid, wNoNonce.Header().Get("Location"))

	// 5. Fresh start + valid nonce cookie signs user in and sets opaque HttpOnly session cookie.
	w = doRequest(r, http.MethodGet, "/api/gallery/auth/discord/start", "", "198.51.100.1")
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &start))
	authURL, _ = url.Parse(start.Data.URL)
	state = authURL.Query().Get("state")
	nonceCookie = nil
	for _, ck := range w.Result().Cookies() {
		if ck.Name == galleryOAuthNonceCookieName {
			nonceCookie = ck
		}
	}
	require.NotNil(t, nonceCookie)

	cbReq := httptest.NewRequest(http.MethodGet, "/api/public_key/discord/callback?code=gal_alice&state="+state, nil)
	cbReq.Header.Set("CF-Connecting-IP", "198.51.100.1")
	cbReq.AddCookie(nonceCookie)
	wCB := httptest.NewRecorder()
	r.ServeHTTP(wCB, cbReq)
	require.Equal(t, http.StatusFound, wCB.Code)
	assert.Equal(t, "/novelai/gallery", wCB.Header().Get("Location"))

	var sessCookie *http.Cookie
	for _, ck := range wCB.Result().Cookies() {
		if ck.Name == gallerySessionCookieName && ck.Value != "" {
			sessCookie = ck
		}
	}
	require.NotNil(t, sessCookie)
	assert.True(t, sessCookie.HttpOnly)
	assert.Equal(t, "/api", sessCookie.Path)

	// DB must store only the SHA-256 hash, never the raw session token.
	var stored model.GallerySession
	require.NoError(t, model.DB.First(&stored).Error)
	assert.NotEqual(t, sessCookie.Value, stored.TokenHash)
	assert.Equal(t, sha256Hex(sessCookie.Value), stored.TokenHash)

	// 6. Authenticated request resolves Discord GalleryUser (not New API user 99).
	protReq := httptest.NewRequest(http.MethodGet, "/api/gallery/protected", nil)
	protReq.AddCookie(sessCookie)
	wProt := httptest.NewRecorder()
	r.ServeHTTP(wProt, protReq)
	require.Equal(t, http.StatusOK, wProt.Code)
	assert.Contains(t, wProt.Body.String(), `"gallery_user_id":1`)

	meReq := httptest.NewRequest(http.MethodGet, "/api/gallery/auth/me", nil)
	meReq.AddCookie(sessCookie)
	wMe := httptest.NewRecorder()
	r.ServeHTTP(wMe, meReq)
	assert.Contains(t, wMe.Body.String(), aliceID)

	// 7. Logout revokes session immediately.
	outReq := httptest.NewRequest(http.MethodPost, "/api/gallery/auth/logout", nil)
	outReq.AddCookie(sessCookie)
	wOut := httptest.NewRecorder()
	r.ServeHTTP(wOut, outReq)
	require.Equal(t, http.StatusOK, wOut.Code)

	protReq2 := httptest.NewRequest(http.MethodGet, "/api/gallery/protected", nil)
	protReq2.AddCookie(sessCookie)
	wProt2 := httptest.NewRecorder()
	r.ServeHTTP(wProt2, protReq2)
	assert.Equal(t, http.StatusUnauthorized, wProt2.Code)

	// 8. Avatar URL validation rejects non-numeric IDs and unsafe hashes.
	assert.Equal(t, "https://cdn.discordapp.com/avatars/12345/a_bcdef123.png?size=64", DiscordAvatarURL("12345", "a_bcdef123"))
	assert.Empty(t, DiscordAvatarURL("12345", "../../evil"))
	assert.Empty(t, DiscordAvatarURL("not-digits", "abcd1234"))
}

func TestPublicKeyClaimWithSession(t *testing.T) {
	setupPublicKeyTest(t)
	require.NoError(t, model.DB.AutoMigrate(&model.GalleryUser{}, &model.GallerySession{}))

	naiPool := model.Token{
		UserId:         1,
		Key:            "naipoolclaim01",
		KeyKind:        model.TokenKeyKindNovelAI,
		KeyPrefix:      model.TokenKeyPrefixNovelAI,
		Group:          "novelai",
		Name:           "nai-pool",
		Status:         common.TokenStatusEnabled,
		ExpiredTime:    -1,
		UnlimitedQuota: true,
		IsPublicPool:   true,
		PublicPoolType: model.PublicPoolTypeNovelAI,
		DailyCapImages: 25,
		DailyCapCount:  60,
	}
	require.NoError(t, model.DB.Create(&naiPool).Error)

	user, err := model.UpsertGalleryDiscordUser(model.DB, "1443179122162401299", "claim_user", "ClaimUser", "")
	require.NoError(t, err)
	rawToken, ok := randomHexToken(32)
	require.True(t, ok)
	_, err = model.CreateGallerySession(model.DB, user.Id, sha256Hex(rawToken), 3600)
	require.NoError(t, err)

	r := gin.New()
	r.POST("/api/public_key/claim", middleware.SessionCookieOriginGuard(), GalleryUserAuth(), PublicKeyClaimWithSession)

	// Unauthenticated claim fails closed with 401.
	wUnauth := doRequest(r, http.MethodPost, "/api/public_key/claim", `{"pool_type":"novelai"}`, "198.51.100.20")
	assert.Equal(t, http.StatusUnauthorized, wUnauth.Code)

	// Authenticated claim issues a NovelAI key with zero USD fields.
	req1 := httptest.NewRequest(http.MethodPost, "/api/public_key/claim", strings.NewReader(`{"pool_type":"novelai"}`))
	req1.Header.Set("Content-Type", "application/json")
	req1.Header.Set("CF-Connecting-IP", "198.51.100.20")
	req1.AddCookie(&http.Cookie{Name: gallerySessionCookieName, Value: rawToken})
	w1 := httptest.NewRecorder()
	r.ServeHTTP(w1, req1)
	require.Equal(t, http.StatusOK, w1.Code)
	assert.Contains(t, w1.Body.String(), `"existing":false`)
	assert.Contains(t, w1.Body.String(), `"daily_cap_images":25`)
	assert.NotContains(t, w1.Body.String(), "daily_cap_usd")

	// Second call returns the existing key without creating a duplicate.
	req2 := httptest.NewRequest(http.MethodPost, "/api/public_key/claim", strings.NewReader(`{"pool_type":"novelai"}`))
	req2.Header.Set("Content-Type", "application/json")
	req2.Header.Set("CF-Connecting-IP", "198.51.100.20")
	req2.AddCookie(&http.Cookie{Name: gallerySessionCookieName, Value: rawToken})
	w2 := httptest.NewRecorder()
	r.ServeHTTP(w2, req2)
	require.Equal(t, http.StatusOK, w2.Code)
	assert.Contains(t, w2.Body.String(), `"existing":true`)

	// Banned gallery user is rejected.
	require.NoError(t, model.DB.Model(&model.GalleryUser{}).Where("id = ?", user.Id).Update("banned", true).Error)
	req3 := httptest.NewRequest(http.MethodPost, "/api/public_key/claim", strings.NewReader(`{"pool_type":"novelai"}`))
	req3.Header.Set("Content-Type", "application/json")
	req3.Header.Set("CF-Connecting-IP", "198.51.100.20")
	req3.AddCookie(&http.Cookie{Name: gallerySessionCookieName, Value: rawToken})
	w3 := httptest.NewRecorder()
	r.ServeHTTP(w3, req3)
	assert.Equal(t, http.StatusUnauthorized, w3.Code)
}
