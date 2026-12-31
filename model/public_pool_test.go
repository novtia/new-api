package model

import (
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func setupPoolTest(t *testing.T) {
	t.Helper()
	truncateTables(t)
	resetBatchUpdateTestState(t)
	require.NoError(t, DB.AutoMigrate(&PublicKeyClaim{}))
	ResetPoolLinkCache()
	t.Cleanup(func() {
		DB.Exec("DELETE FROM public_key_claims")
		ResetPoolLinkCache()
	})
}

func createTestPool(t *testing.T, remain int) Token {
	t.Helper()
	token := Token{
		UserId:       1,
		Key:          "pool-parent-" + common.GetRandomString(8),
		Name:         "pool",
		Status:       common.TokenStatusEnabled,
		ExpiredTime:  -1,
		RemainQuota:  remain,
		IsPublicPool: true,
	}
	require.NoError(t, token.Insert())
	return token
}

func createTestPoolChild(t *testing.T, pool Token, dailyCap, hourlyCap int) Token {
	t.Helper()
	token := Token{
		UserId:         1,
		Key:            "pool-child-" + common.GetRandomString(8),
		Name:           "child",
		Status:         common.TokenStatusEnabled,
		ExpiredTime:    -1,
		UnlimitedQuota: true,
		PoolParentId:   pool.Id,
		DailyCapQuota:  dailyCap,
		HourlyCapQuota: hourlyCap,
	}
	require.NoError(t, token.Insert())
	return token
}

func TestPublicPoolCallAllowsOneInFlight(t *testing.T) {
	setupPoolTest(t)
	pool := createTestPool(t, 1_000_000)
	child := createTestPoolChild(t, pool, 100_000, 0)
	other := createTestPoolChild(t, pool, 100_000, 0)

	release, ok := AcquirePublicPoolCall(child.Id)
	require.True(t, ok)
	require.NotNil(t, release)
	t.Cleanup(release)

	_, busy := AcquirePublicPoolCall(child.Id)
	assert.False(t, busy)

	releaseOther, ok := AcquirePublicPoolCall(other.Id)
	require.True(t, ok)
	releaseOther()

	// 公益池本身不是访客 Key，不占这个名额。
	releaseParent, ok := AcquirePublicPoolCall(pool.Id)
	require.True(t, ok)
	releaseParentAgain, ok := AcquirePublicPoolCall(pool.Id)
	require.True(t, ok)
	releaseParent()
	releaseParentAgain()

	release()
	release, ok = AcquirePublicPoolCall(child.Id)
	require.True(t, ok)
	release()
}

func TestPublicPoolCallRejectsOverlappingAttempts(t *testing.T) {
	setupPoolTest(t)
	pool := createTestPool(t, 1_000_000)
	child := createTestPoolChild(t, pool, 100_000, 0)

	release, ok := AcquirePublicPoolCall(child.Id)
	require.True(t, ok)
	t.Cleanup(release)

	var failed atomic.Int32
	var wg sync.WaitGroup
	for range 16 {
		wg.Go(func() {
			if _, acquired := AcquirePublicPoolCall(child.Id); !acquired {
				failed.Add(1)
			}
		})
	}
	wg.Wait()
	assert.Equal(t, int32(16), failed.Load())
}

func TestPoolChildChargesParentThroughReserveSettleRefund(t *testing.T) {
	setupPoolTest(t)
	pool := createTestPool(t, 1_000_000)
	child := createTestPoolChild(t, pool, 100_000, 0)

	reserved, err := TryReserveTokenQuota(child.Id, child.Key, 100, true)
	require.NoError(t, err)
	require.True(t, reserved)

	got := getTokenFromDB(t, child.Id)
	assert.Equal(t, 100, got.UsedQuota)
	assert.Equal(t, 100, got.DailyUsedQuota)
	assert.Equal(t, 1_000_000-100, getTokenFromDB(t, pool.Id).RemainQuota)

	// 实际用量比预扣多 50：补扣同样落在父密钥上。
	require.NoError(t, DecreaseTokenQuota(child.Id, child.Key, 50))
	assert.Equal(t, 1_000_000-150, getTokenFromDB(t, pool.Id).RemainQuota)
	assert.Equal(t, 150, getTokenFromDB(t, child.Id).DailyUsedQuota)

	// 退款 30：父密钥与窗口计数同步回退。
	require.NoError(t, IncreaseTokenQuota(child.Id, child.Key, 30))
	assert.Equal(t, 1_000_000-120, getTokenFromDB(t, pool.Id).RemainQuota)
	got = getTokenFromDB(t, child.Id)
	assert.Equal(t, 120, got.DailyUsedQuota)
	assert.Equal(t, 120, got.UsedQuota)
}

func TestPoolChildDailyCapBlocksAndLeavesParentUntouched(t *testing.T) {
	setupPoolTest(t)
	pool := createTestPool(t, 1_000_000)
	child := createTestPoolChild(t, pool, 1000, 0)

	reserved, err := TryReserveTokenQuota(child.Id, child.Key, 600, true)
	require.NoError(t, err)
	require.True(t, reserved)

	reserved, err = TryReserveTokenQuota(child.Id, child.Key, 600, true)
	assert.False(t, reserved)
	assert.ErrorIs(t, err, ErrPublicPoolDailyLimit)

	assert.Equal(t, 1_000_000-600, getTokenFromDB(t, pool.Id).RemainQuota, "failed reserve must not charge the pool")
	assert.Equal(t, 600, getTokenFromDB(t, child.Id).DailyUsedQuota)
}

func TestPoolChildDailyWindowRollsOver(t *testing.T) {
	setupPoolTest(t)
	pool := createTestPool(t, 1_000_000)
	child := createTestPoolChild(t, pool, 1000, 0)

	// 模拟昨天已经用满。
	yesterday := PoolDayKey(time.Now().Add(-24 * time.Hour))
	require.NoError(t, DB.Model(&Token{}).Where("id = ?", child.Id).
		Updates(map[string]any{"daily_used_quota": 1000, "daily_reset_day": yesterday}).Error)

	reserved, err := TryReserveTokenQuota(child.Id, child.Key, 400, true)
	require.NoError(t, err)
	require.True(t, reserved)
	got := getTokenFromDB(t, child.Id)
	assert.Equal(t, 400, got.DailyUsedQuota)
	assert.Equal(t, PoolDayKey(time.Now()), got.DailyResetDay)
}

func TestPoolChildHourlyCapFlagsOnlyRealBursts(t *testing.T) {
	setupPoolTest(t)
	pool := createTestPool(t, 1_000_000)
	child := createTestPoolChild(t, pool, 10_000, 400)

	// 单次预估就超过小时上限：拒绝但不标记。
	reserved, err := TryReserveTokenQuota(child.Id, child.Key, 500, true)
	assert.False(t, reserved)
	assert.ErrorIs(t, err, ErrPublicPoolHourlyLim)
	assert.Zero(t, getTokenFromDB(t, child.Id).PoolFlaggedAt)

	reserved, err = TryReserveTokenQuota(child.Id, child.Key, 300, true)
	require.NoError(t, err)
	require.True(t, reserved)

	// 已经消耗后再冲破小时上限：拒绝并标记。
	reserved, err = TryReserveTokenQuota(child.Id, child.Key, 200, true)
	assert.False(t, reserved)
	assert.ErrorIs(t, err, ErrPublicPoolHourlyLim)
	assert.NotZero(t, getTokenFromDB(t, child.Id).PoolFlaggedAt)
}

func TestPoolExhaustionInvalidatesChildren(t *testing.T) {
	setupPoolTest(t)
	pool := createTestPool(t, 50)
	child := createTestPoolChild(t, pool, 100_000, 0)

	reserved, err := TryReserveTokenQuota(child.Id, child.Key, 100, true)
	assert.False(t, reserved)
	assert.ErrorIs(t, err, ErrPublicPoolExhausted)
	assert.Zero(t, getTokenFromDB(t, child.Id).DailyUsedQuota, "window usage must be rolled back")
	assert.Zero(t, getTokenFromDB(t, child.Id).UsedQuota)

	// 池子还有额度时鉴权通过。
	_, err = ValidateUserToken(child.Key)
	require.NoError(t, err)

	// 池子耗尽后访客 Key 鉴权失败。
	require.NoError(t, DB.Model(&Token{}).Where("id = ?", pool.Id).Update("remain_quota", 0).Error)
	_, err = ValidateUserToken(child.Key)
	assert.ErrorIs(t, err, ErrTokenInvalid)

	// 管理员取消公益标记同样让访客 Key 失效。
	require.NoError(t, DB.Model(&Token{}).Where("id = ?", pool.Id).
		Updates(map[string]any{"remain_quota": 1000, "is_public_pool": false}).Error)
	_, err = ValidateUserToken(child.Key)
	assert.ErrorIs(t, err, ErrTokenInvalid)
}

func TestPoolChildRejectedAtAuthWhenWindowIsFull(t *testing.T) {
	setupPoolTest(t)
	pool := createTestPool(t, 1_000_000)
	child := createTestPoolChild(t, pool, 1000, 0)

	reserved, err := TryReserveTokenQuota(child.Id, child.Key, 1000, true)
	require.NoError(t, err)
	require.True(t, reserved)

	_, err = ValidateUserToken(child.Key)
	assert.ErrorIs(t, err, ErrTokenInvalid)
}

func TestPoolConcurrentReservesNeverOverspendPool(t *testing.T) {
	setupPoolTest(t)
	pool := createTestPool(t, 1000)
	child := createTestPoolChild(t, pool, 1_000_000, 0)

	var ok int32
	var wg sync.WaitGroup
	for i := 0; i < 30; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			reserved, _ := TryReserveTokenQuota(child.Id, child.Key, 100, true)
			if reserved {
				atomic.AddInt32(&ok, 1)
			}
		}()
	}
	wg.Wait()

	assert.EqualValues(t, 10, ok)
	assert.Equal(t, 0, getTokenFromDB(t, pool.Id).RemainQuota)
	assert.Equal(t, 1000, getTokenFromDB(t, child.Id).DailyUsedQuota)
}

func TestOrdinaryTokensAreUnaffectedByPoolHooks(t *testing.T) {
	setupPoolTest(t)
	token := createReserveTestToken(t, 500)

	reserved, err := TryReserveTokenQuota(token.Id, token.Key, 200, false)
	require.NoError(t, err)
	require.True(t, reserved)
	require.NoError(t, IncreaseTokenQuota(token.Id, token.Key, 50))
	assert.Equal(t, 350, getTokenFromDB(t, token.Id).RemainQuota)
	assert.False(t, IsPublicPoolChild(token.Id))
}

func TestCreatePublicKeyClaimIsOncePerDiscordAccount(t *testing.T) {
	setupPoolTest(t)
	pool := createTestPool(t, 1_000_000)

	claim := func() *PublicKeyClaim {
		return &PublicKeyClaim{DiscordId: "1234567890", DiscordName: "tester", ClientIp: "1.2.3.4"}
	}
	child, err := CreatePublicKeyClaim(&pool, claim(), "sk-first-"+common.GetRandomString(8))
	require.NoError(t, err)
	assert.True(t, child.UnlimitedQuota)
	assert.False(t, child.AllowUserQuotaQuery)
	assert.Equal(t, pool.Id, child.PoolParentId)
	assert.Equal(t, PublicPoolDailyCapQuota(), child.DailyCapQuota)

	_, err = CreatePublicKeyClaim(&pool, claim(), "sk-second-"+common.GetRandomString(8))
	assert.ErrorIs(t, err, ErrPublicKeyAlreadyClaimed)

	var count int64
	require.NoError(t, DB.Model(&Token{}).Where("pool_parent_id = ?", pool.Id).Count(&count).Error)
	assert.EqualValues(t, 1, count, "the failed claim must roll its token back")
}

func TestCreatePublicKeyClaimConcurrentDuplicates(t *testing.T) {
	setupPoolTest(t)
	pool := createTestPool(t, 1_000_000)

	var success int32
	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			c := &PublicKeyClaim{DiscordId: "999000111", DiscordName: "racer", ClientIp: "5.6.7.8"}
			if _, err := CreatePublicKeyClaim(&pool, c, "sk-race-"+common.GetRandomString(10)); err == nil {
				atomic.AddInt32(&success, 1)
			}
		}()
	}
	wg.Wait()
	assert.EqualValues(t, 1, success)

	var count int64
	require.NoError(t, DB.Model(&Token{}).Where("pool_parent_id = ?", pool.Id).Count(&count).Error)
	assert.EqualValues(t, 1, count)
}

func TestPickPublicPoolSkipsUnusablePools(t *testing.T) {
	setupPoolTest(t)
	_, err := PickPublicPool()
	assert.ErrorIs(t, err, ErrNoPublicPool)

	empty := createTestPool(t, 0)
	_ = empty
	_, err = PickPublicPool()
	assert.ErrorIs(t, err, ErrNoPublicPool)

	good := createTestPool(t, 5000)
	picked, err := PickPublicPool()
	require.NoError(t, err)
	assert.Equal(t, good.Id, picked.Id)
}

func TestBanPublicKeyClaimDisablesToken(t *testing.T) {
	setupPoolTest(t)
	pool := createTestPool(t, 1_000_000)
	claim := &PublicKeyClaim{DiscordId: "42424242", DiscordName: "bad", ClientIp: "9.9.9.9"}
	child, err := CreatePublicKeyClaim(&pool, claim, "sk-ban-"+common.GetRandomString(8))
	require.NoError(t, err)

	require.NoError(t, BanPublicKeyClaim(claim.Id))
	assert.Equal(t, common.TokenStatusDisabled, getTokenFromDB(t, child.Id).Status)
	got, err := GetPublicKeyClaimByDiscordID("42424242")
	require.NoError(t, err)
	assert.True(t, got.Banned)

	_, err = ValidateUserToken(child.Key)
	assert.ErrorIs(t, err, ErrTokenInvalid)
}

func TestPoolDayKeyUsesShanghaiTime(t *testing.T) {
	// UTC 2026-10-14 16:30 已经是东八区 10-15 00:30。
	utc := time.Date(2026, 10, 14, 16, 30, 0, 0, time.UTC)
	assert.Equal(t, 20261015, PoolDayKey(utc))
	assert.Equal(t, time.Date(2026, 10, 15, 16, 0, 0, 0, time.UTC).Unix(), PoolNextResetAt(utc))
}

func TestPoolLimitsAreConfigurableAndPropagateToExistingChildren(t *testing.T) {
	setupPoolTest(t)
	pool := createTestPool(t, 10_000_000)

	// 未设置时使用默认值：每日默认上限，每小时为其默认比例。
	daily, hourly := EffectivePoolCaps(&pool)
	assert.Equal(t, PublicPoolDailyCapQuota(), daily)
	assert.Equal(t, PublicPoolHourlyCapQuota(), hourly)

	first, err := CreatePublicKeyClaim(&pool, &PublicKeyClaim{DiscordId: "1001", DiscordName: "a", ClientIp: "1.1.1.1"}, "sk-a-"+common.GetRandomString(8))
	require.NoError(t, err)
	assert.Equal(t, daily, first.DailyCapQuota)

	// 管理员把限额改成每日 3000 / 每小时 500（额度单位）。
	pool.DailyCapQuota, pool.HourlyCapQuota = 3000, 500
	require.NoError(t, pool.Update())
	require.NoError(t, PropagatePoolLimits(&pool))

	got := getTokenFromDB(t, first.Id)
	assert.Equal(t, 3000, got.DailyCapQuota, "existing visitors follow the new limit")
	assert.Equal(t, 500, got.HourlyCapQuota)

	reloaded := getTokenFromDB(t, pool.Id)
	second, err := CreatePublicKeyClaim(&reloaded, &PublicKeyClaim{DiscordId: "1002", DiscordName: "b", ClientIp: "2.2.2.2"}, "sk-b-"+common.GetRandomString(8))
	require.NoError(t, err)
	assert.Equal(t, 3000, second.DailyCapQuota)
	assert.Equal(t, 500, second.HourlyCapQuota)

	// 只设置每日、每小时留空：每小时按新的每日上限折算。
	reloaded.DailyCapQuota, reloaded.HourlyCapQuota = 5000, 0
	d, h := EffectivePoolCaps(&reloaded)
	assert.Equal(t, 5000, d)
	assert.Equal(t, 5000*poolHourlyPercent()/100, h)

	// 新限额真实生效：每小时 500，占用 600 会被拦。
	reserved, err := TryReserveTokenQuota(first.Id, first.Key, 600, true)
	assert.False(t, reserved)
	assert.ErrorIs(t, err, ErrPublicPoolHourlyLim)
}

func setPoolChildCountCaps(t *testing.T, child Token, requests, images int) {
	t.Helper()
	require.NoError(t, DB.Model(&Token{}).Where("id = ?", child.Id).
		Updates(map[string]any{"daily_cap_count": requests, "daily_cap_images": images}).Error)
	ResetPoolLinkCache()
}

func TestPoolChildCountAndImageCapsAreIndependentOfQuota(t *testing.T) {
	setupPoolTest(t)
	pool := createTestPool(t, 1_000_000)
	child := createTestPoolChild(t, pool, 0, 0)
	setPoolChildCountCaps(t, child, 3, 4)

	for range 2 {
		reserved, err := ReservePoolChildUsage(child.Id, 1, 2)
		require.NoError(t, err)
		require.True(t, reserved)
	}
	got := getTokenFromDB(t, child.Id)
	assert.Equal(t, 2, got.DailyUsedCount)
	assert.Equal(t, 4, got.DailyUsedImages)
	assert.Equal(t, 1_000_000, getTokenFromDB(t, pool.Id).RemainQuota, "count limits must not touch the pool quota")

	// 张数已满：次数还有余量也要拒绝，且不留下任何占用。
	reserved, err := ReservePoolChildUsage(child.Id, 1, 1)
	assert.False(t, reserved)
	assert.ErrorIs(t, err, ErrPublicPoolDailyImageLimit)
	got = getTokenFromDB(t, child.Id)
	assert.Equal(t, 2, got.DailyUsedCount)
	assert.Equal(t, 4, got.DailyUsedImages)

	// 退还一次请求后可以再用；多退不会变成负数。
	RefundPoolChildUsage(child.Id, 1, 2)
	reserved, err = ReservePoolChildUsage(child.Id, 1, 2)
	require.NoError(t, err)
	assert.True(t, reserved)
	RefundPoolChildUsage(child.Id, 10, 10)
	got = getTokenFromDB(t, child.Id)
	assert.Equal(t, 0, got.DailyUsedCount)
	assert.Equal(t, 0, got.DailyUsedImages)
}

func TestPoolChildCountCapsRollOverAndBlockAtAuth(t *testing.T) {
	setupPoolTest(t)
	pool := createTestPool(t, 1_000_000)
	child := createTestPoolChild(t, pool, 0, 0)
	setPoolChildCountCaps(t, child, 2, 0)

	for range 2 {
		reserved, err := ReservePoolChildUsage(child.Id, 1, 0)
		require.NoError(t, err)
		require.True(t, reserved)
	}
	_, err := ValidateUserToken(child.Key)
	assert.Error(t, err, "a visitor at its request cap is rejected before reaching the upstream")

	yesterday := PoolDayKey(time.Now().Add(-24 * time.Hour))
	require.NoError(t, DB.Model(&Token{}).Where("id = ?", child.Id).Update("daily_reset_day", yesterday).Error)
	ResetPoolLinkCache()
	_, err = ValidateUserToken(child.Key)
	require.NoError(t, err)
	reserved, err := ReservePoolChildUsage(child.Id, 1, 0)
	require.NoError(t, err)
	assert.True(t, reserved)
	assert.Equal(t, 1, getTokenFromDB(t, child.Id).DailyUsedCount, "a new day starts from zero")
}

func TestPoolChildConcurrentCountReservesNeverExceedCap(t *testing.T) {
	setupPoolTest(t)
	pool := createTestPool(t, 1_000_000)
	child := createTestPoolChild(t, pool, 0, 0)
	setPoolChildCountCaps(t, child, 10, 0)

	var ok int32
	var wg sync.WaitGroup
	for range 30 {
		wg.Go(func() {
			if reserved, _ := ReservePoolChildUsage(child.Id, 1, 0); reserved {
				atomic.AddInt32(&ok, 1)
			}
		})
	}
	wg.Wait()

	assert.EqualValues(t, 10, ok)
	assert.Equal(t, 10, getTokenFromDB(t, child.Id).DailyUsedCount)
}

func TestPublicPoolQuotaPercentReservesPrivateShareAndAutoUpdates(t *testing.T) {
	setupPoolTest(t)
	pool := Token{
		UserId:           1,
		Key:              "pool-nai-" + common.GetRandomString(8),
		KeyKind:          TokenKeyKindNovelAI,
		KeyPrefix:        TokenKeyPrefixNovelAI,
		Group:            "novelai",
		Name:             "nai-pool",
		Status:           common.TokenStatusEnabled,
		ExpiredTime:      -1,
		RemainQuota:      1_000_000,
		IsPublicPool:     true,
		PublicPoolType:   PublicPoolTypeNovelAI,
		PoolQuotaPercent: 60,
	}
	require.NoError(t, pool.Insert())
	child := createTestPoolChild(t, pool, 2_000_000, 0)

	budget, bounded := PublicPoolBudgetQuota(&pool)
	assert.True(t, bounded)
	assert.Equal(t, 600_000, budget)
	assert.Equal(t, 600_000, PublicPoolAvailableQuota(&pool))

	ok, err := TryReserveTokenQuota(child.Id, child.Key, 400_000, true)
	require.NoError(t, err)
	assert.True(t, ok)

	// Remaining 400k of the 1M key is reserved and must not be consumed by visitors.
	ok, err = TryReserveTokenQuota(child.Id, child.Key, 300_000, true)
	assert.False(t, ok)
	assert.ErrorIs(t, err, ErrPublicPoolExhausted)

	// Finish the remaining 200k of the public allocation; 400k stays intact on parent.
	ok, err = TryReserveTokenQuota(child.Id, child.Key, 200_000, true)
	require.NoError(t, err)
	assert.True(t, ok)

	gotPool := getTokenFromDB(t, pool.Id)
	assert.Equal(t, 400_000, gotPool.RemainQuota)
	assert.Equal(t, 600_000, gotPool.PoolUsedQuota)
	assert.False(t, poolParentUsable(&gotPool))

	// Raising total quota from 1M to 2M auto-updates 60% budget to 1.2M (600k more available).
	require.NoError(t, DB.Model(&Token{}).Where("id = ?", pool.Id).Update("remain_quota", 1_400_000).Error)
	gotPool = getTokenFromDB(t, pool.Id)
	budget, bounded = PublicPoolBudgetQuota(&gotPool)
	assert.True(t, bounded)
	assert.Equal(t, 1_200_000, budget)
	assert.Equal(t, 600_000, PublicPoolAvailableQuota(&gotPool))
	assert.True(t, poolParentUsable(&gotPool))

	ok, err = TryReserveTokenQuota(child.Id, child.Key, 500_000, true)
	require.NoError(t, err)
	assert.True(t, ok)
	assert.Equal(t, 1_100_000, getTokenFromDB(t, pool.Id).PoolUsedQuota)
	assert.Equal(t, 900_000, getTokenFromDB(t, pool.Id).RemainQuota)
}

func TestMigratePublicKeyClaimPoolTypeSQLiteIdempotent(t *testing.T) {
	truncateTables(t)
	t.Cleanup(func() {
		DB.Exec("DELETE FROM public_key_claims")
	})
	require.NoError(t, DB.Exec("DROP TABLE IF EXISTS public_key_claims").Error)
	require.NoError(t, DB.Exec(`CREATE TABLE public_key_claims (
		id integer PRIMARY KEY AUTOINCREMENT,
		discord_id varchar(32),
		discord_name varchar(128),
		token_id integer,
		pool_id integer,
		client_ip varchar(64),
		created_at bigint,
		banned numeric DEFAULT false
	)`).Error)
	require.NoError(t, DB.Exec("CREATE UNIQUE INDEX idx_public_key_claims_discord_id ON public_key_claims(discord_id)").Error)
	require.NoError(t, DB.Exec("INSERT INTO public_key_claims (discord_id, discord_name, token_id, pool_id, client_ip, created_at, banned) VALUES ('u1', 'alice', 1, 1, '1.1.1.1', 100, 0)").Error)

	require.NoError(t, DB.AutoMigrate(&PublicKeyClaim{}))
	require.NoError(t, migratePublicKeyClaimPoolType(DB))
	// Second run must be a safe no-op.
	require.NoError(t, migratePublicKeyClaimPoolType(DB))

	var existing PublicKeyClaim
	require.NoError(t, DB.Where("discord_id = ?", "u1").Take(&existing).Error)
	assert.Equal(t, PublicPoolTypeLLM, existing.PoolType)

	// Same Discord user can now claim a NovelAI key, while duplicate LLM claim fails.
	naiClaim := PublicKeyClaim{DiscordId: "u1", PoolType: PublicPoolTypeNovelAI, DiscordName: "alice", TokenId: 2, PoolId: 2, CreatedAt: 101}
	require.NoError(t, DB.Create(&naiClaim).Error)
	dupLLM := PublicKeyClaim{DiscordId: "u1", PoolType: PublicPoolTypeLLM, DiscordName: "alice", TokenId: 3, PoolId: 1, CreatedAt: 102}
	assert.Error(t, DB.Create(&dupLLM).Error)
}

func TestMigrateTokenKeyKindAndKeyIsolation(t *testing.T) {
	setupPoolTest(t)

	llmLegacy := Token{UserId: 1, Key: "legllm111111", Name: "llm-leg", Status: common.TokenStatusEnabled, ExpiredTime: -1, Group: "default"}
	naiByPool := Token{UserId: 1, Key: "legnai111111", Name: "nai-pool-leg", Status: common.TokenStatusEnabled, ExpiredTime: -1, IsPublicPool: true, PublicPoolType: PublicPoolTypeNovelAI, RemainQuota: 1000}
	naiByGroup := Token{UserId: 1, Key: "legnai222222", Name: "nai-grp-leg", Status: common.TokenStatusEnabled, ExpiredTime: -1, Group: "NovelAI"}
	naiDeleted := Token{UserId: 1, Key: "legnai333333", Name: "nai-del-leg", Status: common.TokenStatusEnabled, ExpiredTime: -1, Group: "novelai"}
	require.NoError(t, DB.Create(&llmLegacy).Error)
	require.NoError(t, DB.Create(&naiByPool).Error)
	require.NoError(t, DB.Create(&naiByGroup).Error)
	require.NoError(t, DB.Create(&naiDeleted).Error)
	require.NoError(t, DB.Delete(&naiDeleted).Error)

	// Clear backfilled columns to simulate upgrading from an older schema.
	require.NoError(t, DB.Unscoped().Model(&Token{}).Where("1 = 1").Updates(map[string]any{"key_kind": "", "key_prefix": ""}).Error)
	require.NoError(t, migrateTokenKeyKind(DB))
	require.NoError(t, migrateTokenKeyKind(DB))

	var gotLLM, gotPool, gotGroup, gotDel Token
	require.NoError(t, DB.First(&gotLLM, llmLegacy.Id).Error)
	require.NoError(t, DB.First(&gotPool, naiByPool.Id).Error)
	require.NoError(t, DB.First(&gotGroup, naiByGroup.Id).Error)
	require.NoError(t, DB.Unscoped().First(&gotDel, naiDeleted.Id).Error)

	assert.Equal(t, TokenKeyKindLLM, gotLLM.KeyKind)
	assert.Equal(t, TokenKeyPrefixLLM, gotLLM.KeyPrefix)
	assert.Equal(t, TokenKeyKindNovelAI, gotPool.KeyKind)
	assert.Equal(t, TokenKeyPrefixLLM, gotPool.KeyPrefix)
	assert.Equal(t, TokenKeyKindNovelAI, gotGroup.KeyKind)
	assert.Equal(t, TokenKeyPrefixLLM, gotGroup.KeyPrefix)
	assert.Equal(t, TokenKeyKindNovelAI, gotDel.KeyKind)
	assert.Equal(t, TokenKeyPrefixLLM, gotDel.KeyPrefix)

	// Create a new nai- prefixed key and verify filtering, search, batch key select, and public pool isolation.
	naiNew := Token{UserId: 1, Key: "newnai444444", KeyKind: TokenKeyKindNovelAI, KeyPrefix: TokenKeyPrefixNovelAI, Group: "novelai", Name: "nai-new", Status: common.TokenStatusEnabled, ExpiredTime: -1}
	require.NoError(t, DB.Create(&naiNew).Error)

	llmCount, err := CountUserTokensByKind(1, TokenKeyKindLLM)
	require.NoError(t, err)
	assert.EqualValues(t, 1, llmCount)

	naiList, err := GetAllUserTokensByKind(1, TokenKeyKindNovelAI, 0, 20)
	require.NoError(t, err)
	assert.Len(t, naiList, 3)

	found, total, err := SearchUserTokensByKind(1, TokenKeyKindNovelAI, "", "nai-newnai444444", 0, 20)
	require.NoError(t, err)
	assert.EqualValues(t, 1, total)
	require.Len(t, found, 1)
	assert.Equal(t, naiNew.Id, found[0].Id)

	wrongKindFound, wrongTotal, err := SearchUserTokensByKind(1, TokenKeyKindLLM, "", "nai-newnai444444", 0, 20)
	require.NoError(t, err)
	assert.EqualValues(t, 0, wrongTotal)
	assert.Empty(t, wrongKindFound)

	selected, err := GetTokenKeysByIds([]int{llmLegacy.Id, naiNew.Id}, 1)
	require.NoError(t, err)
	byID := make(map[int]*Token, len(selected))
	for i := range selected {
		byID[selected[i].Id] = &selected[i]
	}
	assert.Equal(t, TokenKeyPrefixLLM, byID[llmLegacy.Id].EffectiveKeyPrefix())
	assert.Equal(t, TokenKeyPrefixNovelAI, byID[naiNew.Id].EffectiveKeyPrefix())

	// A mismatched key_kind='llm' pool must never be selected for NovelAI.
	badPool := Token{UserId: 1, Key: "badpool55555", KeyKind: TokenKeyKindLLM, KeyPrefix: TokenKeyPrefixLLM, Name: "bad", Status: common.TokenStatusEnabled, ExpiredTime: -1, RemainQuota: 999999, IsPublicPool: true, PublicPoolType: PublicPoolTypeNovelAI}
	require.NoError(t, DB.Create(&badPool).Error)
	picked, err := PickPublicPoolByType(PublicPoolTypeNovelAI)
	require.NoError(t, err)
	assert.Equal(t, naiByPool.Id, picked.Id)

	// New NovelAI visitor claim gets key_kind=novelai and key_prefix=nai-.
	claim := &PublicKeyClaim{DiscordId: "u-nai-1", DiscordName: "bob", ClientIp: "127.0.0.1"}
	child, err := CreatePublicKeyClaim(picked, claim, "claimkey6666")
	require.NoError(t, err)
	assert.Equal(t, TokenKeyKindNovelAI, child.KeyKind)
	assert.Equal(t, TokenKeyPrefixNovelAI, child.KeyPrefix)
}
