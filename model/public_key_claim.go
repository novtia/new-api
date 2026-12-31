package model

import (
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

var (
	ErrPublicKeyAlreadyClaimed = errors.New("this Discord account has already claimed a public key")
	ErrNoPublicPool            = errors.New("no public pool is available right now")
)

// PublicKeyClaim 记录“哪个 Discord 账号在哪个公益池类型领取了哪个访客 Key”。
// (DiscordId, PoolType) 联合唯一索引是“每种类型一人一 Key”的最终保证。
type PublicKeyClaim struct {
	Id          int    `json:"id" gorm:"primaryKey"`
	DiscordId   string `json:"discord_id" gorm:"type:varchar(32);uniqueIndex:idx_pk_claim_discord_pool,priority:1"`
	PoolType    string `json:"pool_type" gorm:"type:varchar(16);default:'llm';uniqueIndex:idx_pk_claim_discord_pool,priority:2"`
	DiscordName string `json:"discord_name" gorm:"type:varchar(128)"`
	TokenId     int    `json:"token_id" gorm:"index"`
	PoolId      int    `json:"pool_id" gorm:"index"`
	ClientIp    string `json:"client_ip" gorm:"type:varchar(64);index"`
	CreatedAt   int64  `json:"created_at" gorm:"bigint;index"`
	Banned      bool   `json:"banned" gorm:"default:false"`
}

func GetPublicKeyClaimByDiscordID(discordID string) (*PublicKeyClaim, error) {
	return GetPublicKeyClaimByDiscordIDAndType(discordID, PublicPoolTypeLLM)
}

func GetPublicKeyClaimByDiscordIDAndType(discordID, poolType string) (*PublicKeyClaim, error) {
	normalized := NormalizePublicPoolType(poolType)
	var c PublicKeyClaim
	query := DB.Where("discord_id = ?", discordID)
	if normalized == PublicPoolTypeLLM {
		query = query.Where("pool_type = ? OR pool_type = '' OR pool_type IS NULL", PublicPoolTypeLLM)
	} else {
		query = query.Where("pool_type = ?", normalized)
	}
	if err := query.Take(&c).Error; err != nil {
		return nil, err
	}
	return &c, nil
}

func CountPublicKeyClaimsByIPSince(ip string, since int64) (int64, error) {
	var n int64
	err := DB.Model(&PublicKeyClaim{}).Where("client_ip = ? AND created_at >= ?", ip, since).Count(&n).Error
	return n, err
}

func CountPublicKeyClaimsSince(since int64) (int64, error) {
	var n int64
	err := DB.Model(&PublicKeyClaim{}).Where("created_at >= ?", since).Count(&n).Error
	return n, err
}

// PickPublicPool 选出 LLM 公益池中可用额度最多的密钥。
func PickPublicPool() (*Token, error) {
	return PickPublicPoolByType(PublicPoolTypeLLM)
}

// PickPublicPoolByType 选出指定类型中当前可用且可划拨额度最多的公益密钥。
func PickPublicPoolByType(poolType string) (*Token, error) {
	normalized := NormalizePublicPoolType(poolType)
	var pools []Token
	query := DB.Where("is_public_pool = ? AND status = ?", true, common.TokenStatusEnabled)
	if normalized == PublicPoolTypeLLM {
		query = query.Where("(public_pool_type = ? OR public_pool_type = '' OR public_pool_type IS NULL)", PublicPoolTypeLLM).
			Where("(key_kind = ? OR key_kind = '' OR key_kind IS NULL)", TokenKeyKindLLM)
	} else {
		query = query.Where("public_pool_type = ?", normalized).
			Where("key_kind = ?", TokenKeyKindNovelAI).
			Order("id asc")
	}
	if err := query.Find(&pools).Error; err != nil {
		return nil, err
	}
	var best *Token
	bestAvailable := 0
	for i := range pools {
		if !poolParentUsable(&pools[i]) {
			continue
		}
		if normalized == PublicPoolTypeNovelAI {
			return &pools[i], nil
		}
		avail := PublicPoolAvailableQuota(&pools[i])
		if best == nil || avail > bestAvailable {
			best = &pools[i]
			bestAvailable = avail
		}
	}
	if best == nil {
		return nil, ErrNoPublicPool
	}
	return best, nil
}

// CreatePublicKeyClaim 在同一事务内创建访客 Key 与领取记录。
// 同一个 Discord 账号并发领取同一类型时，联合唯一索引保证只有一个事务成功，其余整体回滚。
func CreatePublicKeyClaim(pool *Token, claim *PublicKeyClaim, key string) (*Token, error) {
	now := common.GetTimestamp()
	dailyCount, dailyImages := EffectivePoolCountCaps(pool)
	poolType := NormalizePublicPoolType(pool.PublicPoolType)
	if pool.EffectiveKeyKind() != poolType {
		return nil, ErrNoPublicPool
	}
	var dailyCap, hourlyCap int
	if poolType != PublicPoolTypeNovelAI {
		dailyCap, hourlyCap = EffectivePoolCaps(pool)
	}
	child := &Token{
		UserId:             pool.UserId,
		Name:               "公益-" + claim.DiscordName,
		Key:                key,
		KeyKind:            poolType,
		KeyPrefix:          DefaultKeyPrefixForKind(poolType),
		Status:             common.TokenStatusEnabled,
		CreatedTime:        now,
		AccessedTime:       now,
		ExpiredTime:        -1,
		UnlimitedQuota:     true,
		ModelLimitsEnabled: pool.ModelLimitsEnabled,
		ModelLimits:        pool.ModelLimits,
		Group:              pool.Group,
		CrossGroupRetry:    pool.CrossGroupRetry,
		AutoGroups:         pool.AutoGroups,
		// 访客 Key 不允许查询账户余额，余额页只展示限额信息。
		AllowUserQuotaQuery: false,
		PoolParentId:        pool.Id,
		PublicPoolType:      poolType,
		DailyCapQuota:       dailyCap,
		HourlyCapQuota:      hourlyCap,
		DailyCapCount:       dailyCount,
		DailyCapImages:      dailyImages,
	}
	err := DB.Transaction(func(tx *gorm.DB) error {
		if err := tx.Create(child).Error; err != nil {
			return err
		}
		claim.TokenId = child.Id
		claim.PoolId = pool.Id
		claim.PoolType = poolType
		claim.CreatedAt = now
		return tx.Create(claim).Error
	})
	if err != nil {
		if isUniqueViolation(err) {
			return nil, ErrPublicKeyAlreadyClaimed
		}
		return nil, err
	}
	return child, nil
}

// migratePublicKeyClaimPoolType backfills legacy pool types and replaces any
// single-column unique constraint/index on public_key_claims.discord_id with
// the composite unique index (discord_id, pool_type). Safe to run repeatedly.
func migratePublicKeyClaimPoolType(db *gorm.DB) error {
	if db == nil {
		return nil
	}
	if db.Migrator().HasTable(&Token{}) && db.Migrator().HasColumn(&Token{}, "public_pool_type") {
		if err := db.Model(&Token{}).
			Where("is_public_pool = ? AND (public_pool_type IS NULL OR public_pool_type = '')", true).
			Update("public_pool_type", PublicPoolTypeLLM).Error; err != nil {
			return fmt.Errorf("backfill token public_pool_type: %w", err)
		}
	}
	if !db.Migrator().HasTable(&PublicKeyClaim{}) || !db.Migrator().HasColumn(&PublicKeyClaim{}, "pool_type") {
		return nil
	}
	if err := db.Model(&PublicKeyClaim{}).
		Where("pool_type IS NULL OR pool_type = ''").
		Update("pool_type", PublicPoolTypeLLM).Error; err != nil {
		return fmt.Errorf("backfill public_key_claims pool_type: %w", err)
	}
	switch db.Dialector.Name() {
	case "sqlite":
		if err := dropLegacyDiscordUniqueSQLite(db); err != nil {
			return err
		}
	case "mysql":
		if err := dropLegacyDiscordUniqueMySQL(db); err != nil {
			return err
		}
	case "postgres":
		if err := dropLegacyDiscordUniquePostgres(db); err != nil {
			return err
		}
	}
	if !db.Migrator().HasIndex(&PublicKeyClaim{}, "idx_pk_claim_discord_pool") {
		if err := db.Migrator().CreateIndex(&PublicKeyClaim{}, "idx_pk_claim_discord_pool"); err != nil {
			return fmt.Errorf("create idx_pk_claim_discord_pool: %w", err)
		}
	}
	return nil
}

// migrateTokenKeyKind backfills legacy token key_kind and key_prefix values.
// Uses Unscoped so soft-deleted rows remain consistent on upgraded databases.
func migrateTokenKeyKind(db *gorm.DB) error {
	if db == nil || !db.Migrator().HasTable(&Token{}) {
		return nil
	}
	if !db.Migrator().HasColumn(&Token{}, "key_kind") || !db.Migrator().HasColumn(&Token{}, "key_prefix") {
		return nil
	}
	groupCol := "`group`"
	if db.Dialector.Name() == "postgres" {
		groupCol = `"group"`
	}
	if err := db.Unscoped().Model(&Token{}).
		Where("(key_kind IS NULL OR key_kind = '') AND (public_pool_type = ? OR LOWER("+groupCol+") = ?)", PublicPoolTypeNovelAI, TokenKeyKindNovelAI).
		Update("key_kind", TokenKeyKindNovelAI).Error; err != nil {
		return fmt.Errorf("backfill novelai token key_kind: %w", err)
	}
	if err := db.Unscoped().Model(&Token{}).
		Where("key_kind IS NULL OR key_kind = ''").
		Update("key_kind", TokenKeyKindLLM).Error; err != nil {
		return fmt.Errorf("backfill llm token key_kind: %w", err)
	}
	if err := db.Unscoped().Model(&Token{}).
		Where("key_prefix IS NULL OR key_prefix = ''").
		Update("key_prefix", TokenKeyPrefixLLM).Error; err != nil {
		return fmt.Errorf("backfill token key_prefix: %w", err)
	}
	return nil
}

func dropLegacyDiscordUniqueSQLite(db *gorm.DB) error {
	var indexes []struct {
		Name   string `gorm:"column:name"`
		Unique int    `gorm:"column:unique"`
		Origin string `gorm:"column:origin"`
	}
	if err := db.Raw("PRAGMA index_list('public_key_claims')").Scan(&indexes).Error; err != nil {
		return err
	}
	needsRebuild := false
	for _, idx := range indexes {
		if idx.Unique == 0 || idx.Name == "idx_pk_claim_discord_pool" {
			continue
		}
		var cols []struct {
			Name string `gorm:"column:name"`
		}
		if err := db.Raw("PRAGMA index_info('" + strings.ReplaceAll(idx.Name, "'", "''") + "')").Scan(&cols).Error; err != nil {
			return err
		}
		if len(cols) != 1 || cols[0].Name != "discord_id" {
			continue
		}
		if idx.Origin == "u" {
			needsRebuild = true
			continue
		}
		if err := db.Exec("DROP INDEX IF EXISTS `" + strings.ReplaceAll(idx.Name, "`", "") + "`").Error; err != nil {
			return err
		}
	}
	if needsRebuild {
		return rebuildPublicKeyClaimsSQLite(db)
	}
	return nil
}

func rebuildPublicKeyClaimsSQLite(db *gorm.DB) error {
	return db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Exec(`CREATE TABLE public_key_claims_new (
			id integer PRIMARY KEY AUTOINCREMENT,
			discord_id varchar(32),
			pool_type varchar(16) DEFAULT 'llm',
			discord_name varchar(128),
			token_id integer,
			pool_id integer,
			client_ip varchar(64),
			created_at bigint,
			banned numeric DEFAULT false
		)`).Error; err != nil {
			return err
		}
		if err := tx.Exec(`INSERT INTO public_key_claims_new (id, discord_id, pool_type, discord_name, token_id, pool_id, client_ip, created_at, banned)
			SELECT id, discord_id, COALESCE(NULLIF(pool_type, ''), 'llm'), discord_name, token_id, pool_id, client_ip, created_at, banned FROM public_key_claims`).Error; err != nil {
			return err
		}
		if err := tx.Exec("DROP TABLE public_key_claims").Error; err != nil {
			return err
		}
		if err := tx.Exec("ALTER TABLE public_key_claims_new RENAME TO public_key_claims").Error; err != nil {
			return err
		}
		return tx.Exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_pk_claim_discord_pool ON public_key_claims (discord_id, pool_type)").Error
	})
}

func dropLegacyDiscordUniqueMySQL(db *gorm.DB) error {
	var rows []struct {
		IndexName  string `gorm:"column:index_name"`
		ColumnName string `gorm:"column:column_name"`
	}
	err := db.Raw(`
		SELECT index_name, column_name
		FROM information_schema.statistics
		WHERE table_schema = DATABASE()
			AND table_name = 'public_key_claims'
			AND non_unique = 0
			AND index_name <> 'PRIMARY'
			AND index_name <> 'idx_pk_claim_discord_pool'
	`).Scan(&rows).Error
	if err != nil {
		return err
	}
	byIndex := make(map[string][]string)
	for _, r := range rows {
		byIndex[r.IndexName] = append(byIndex[r.IndexName], r.ColumnName)
	}
	for name, cols := range byIndex {
		if len(cols) == 1 && cols[0] == "discord_id" {
			if err := db.Exec("ALTER TABLE `public_key_claims` DROP INDEX `" + strings.ReplaceAll(name, "`", "") + "`").Error; err != nil {
				return err
			}
		}
	}
	return nil
}

func dropLegacyDiscordUniquePostgres(db *gorm.DB) error {
	var constraints []struct {
		Name string `gorm:"column:conname"`
	}
	if err := db.Raw(`
		SELECT c.conname
		FROM pg_constraint c
		JOIN pg_class t ON t.oid = c.conrelid
		JOIN pg_namespace n ON n.oid = t.relnamespace
		JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = c.conkey[1]
		WHERE n.nspname = current_schema()
			AND t.relname = 'public_key_claims'
			AND c.contype = 'u'
			AND array_length(c.conkey, 1) = 1
			AND a.attname = 'discord_id'
	`).Scan(&constraints).Error; err != nil {
		return err
	}
	for _, con := range constraints {
		if err := db.Exec("ALTER TABLE ? DROP CONSTRAINT ?", clause.Table{Name: "public_key_claims"}, clause.Column{Name: con.Name}).Error; err != nil {
			return err
		}
	}
	var indexes []struct {
		Name string `gorm:"column:indexname"`
	}
	if err := db.Raw(`
		SELECT i.relname AS indexname
		FROM pg_index ix
		JOIN pg_class t ON t.oid = ix.indrelid
		JOIN pg_class i ON i.oid = ix.indexrelid
		JOIN pg_namespace n ON n.oid = t.relnamespace
		JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = ix.indkey[0]
		WHERE n.nspname = current_schema()
			AND t.relname = 'public_key_claims'
			AND ix.indisunique
			AND NOT ix.indisprimary
			AND ix.indnatts = 1
			AND a.attname = 'discord_id'
			AND i.relname <> 'idx_pk_claim_discord_pool'
	`).Scan(&indexes).Error; err != nil {
		return err
	}
	for _, idx := range indexes {
		if err := db.Exec("DROP INDEX IF EXISTS ?", clause.Column{Name: idx.Name}).Error; err != nil {
			return err
		}
	}
	return nil
}

func isUniqueViolation(err error) bool {
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "unique") || strings.Contains(msg, "duplicate")
}

// ListPublicKeyClaims 供后台查看领取记录，附带每个访客 Key 的当日用量。
type PublicKeyClaimView struct {
	PublicKeyClaim
	DailyUsedQuota  int   `json:"daily_used_quota"`
	DailyCapQuota   int   `json:"daily_cap_quota"`
	UsedQuota       int   `json:"used_quota"`
	DailyUsedCount  int   `json:"daily_used_count"`
	DailyUsedImages int   `json:"daily_used_images"`
	PoolFlaggedAt   int64 `json:"pool_flagged_at"`
	TokenStatus     int   `json:"token_status"`
}

func ListPublicKeyClaims(offset, limit int) ([]PublicKeyClaimView, int64, error) {
	var total int64
	if err := DB.Model(&PublicKeyClaim{}).Count(&total).Error; err != nil {
		return nil, 0, err
	}
	var claims []PublicKeyClaim
	if err := DB.Order("id desc").Offset(offset).Limit(limit).Find(&claims).Error; err != nil {
		return nil, 0, err
	}
	views := make([]PublicKeyClaimView, 0, len(claims))
	for _, c := range claims {
		v := PublicKeyClaimView{PublicKeyClaim: c}
		var t Token
		if err := DB.Select("id", "status", "key_kind", "public_pool_type", "group", "used_quota", "daily_cap_quota", "daily_used_quota", "daily_reset_day", "pool_flagged_at",
			"daily_used_count", "daily_used_images").
			Where("id = ?", c.TokenId).Take(&t).Error; err == nil {
			isNovelAI := NormalizePublicPoolType(c.PoolType) == PublicPoolTypeNovelAI || isNovelAIToken(&t)
			info := GetPoolChildInfo(&Token{PoolParentId: 1, KeyKind: t.KeyKind, PublicPoolType: t.PublicPoolType, Group: t.Group,
				DailyCapQuota: t.DailyCapQuota, DailyUsedQuota: t.DailyUsedQuota, DailyResetDay: t.DailyResetDay,
				DailyUsedCount: t.DailyUsedCount, DailyUsedImages: t.DailyUsedImages}, time.Now())
			v.DailyUsedCount = info.DailyUsedCount
			v.DailyUsedImages = info.DailyUsedImages
			if !isNovelAI {
				v.DailyUsedQuota = info.DailyUsedQuota
				v.DailyCapQuota = t.DailyCapQuota
				v.UsedQuota = t.UsedQuota
			}
			v.PoolFlaggedAt = t.PoolFlaggedAt
			v.TokenStatus = t.Status
		}
		views = append(views, v)
	}
	return views, total, nil
}

// BanPublicKeyClaim 封禁某个领取记录：标记 banned 并停用其访客 Key。
// 因为 DiscordId 唯一，被封禁的账号无法重新领取。
func BanPublicKeyClaim(claimID int) error {
	var c PublicKeyClaim
	if err := DB.Where("id = ?", claimID).Take(&c).Error; err != nil {
		return err
	}
	if err := DB.Model(&PublicKeyClaim{}).Where("id = ?", claimID).Update("banned", true).Error; err != nil {
		return err
	}
	token, err := GetTokenById(c.TokenId)
	if err != nil {
		return err
	}
	token.Status = common.TokenStatusDisabled
	return token.SelectUpdate()
}
