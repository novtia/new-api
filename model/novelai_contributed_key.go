package model

import (
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"gorm.io/gorm"
)

const (
	NovelAIContributionStatusActive    = "active"
	NovelAIContributionStatusPaused    = "paused"
	NovelAIContributionStatusExhausted = "exhausted"
	NovelAIContributionStatusInvalid   = "invalid"
	NovelAIContributionStatusRevoked   = "revoked"
)

var (
	ErrNovelAIContributionNotFound = errors.New("novelai contribution not found")
	ErrNovelAIContributionConflict = errors.New("novelai contribution key conflict")
)

// NovelAIContributedKey stores a community member's voluntary NovelAI Persistent
// API Token encrypted with AES-256-GCM under a dedicated master key ring.
//
// It intentionally lives in its own table rather than channels.key so admin
// channel editors, auto-ban logic, and upstream subscription probes stay
// isolated from contributed credentials.
type NovelAIContributedKey struct {
	Id                int    `json:"id" gorm:"primaryKey"`
	GalleryUserId     int    `json:"gallery_user_id" gorm:"not null;index"`
	DiscordId         string `json:"discord_id" gorm:"type:varchar(32);not null;index"`
	ActiveFingerprint string `json:"-" gorm:"type:varchar(96);not null;uniqueIndex"`
	KeyHint           string `json:"key_hint" gorm:"type:varchar(24);not null"`
	KeyCiphertext     string `json:"-" gorm:"type:text;not null"`
	KeyVersion        int    `json:"-" gorm:"not null"`

	Status     string `json:"status" gorm:"type:varchar(16);not null;index"`
	ShowInList bool   `json:"show_in_list" gorm:"not null"`
	Note       string `json:"note" gorm:"type:varchar(120)"`

	// Opus / V5 rolling usage percentage allocation (0..100).
	AllowUsageQuota       bool    `json:"allow_usage_quota" gorm:"not null"`
	ShareAllUsage         bool    `json:"share_all_usage" gorm:"not null"`
	AllocatedUsagePercent float64 `json:"allocated_usage_percent" gorm:"not null"`
	UsedUsagePercent      float64 `json:"used_usage_percent" gorm:"not null"`
	ReserveUsagePercent   float64 `json:"reserve_usage_percent" gorm:"not null"`

	// Anlas points allocation.
	AllowAnlas          bool `json:"allow_anlas" gorm:"not null"`
	AllowPurchasedAnlas bool `json:"allow_purchased_anlas" gorm:"not null"`
	AllocatedAnlas      int  `json:"allocated_anlas" gorm:"not null"`
	UsedAnlas           int  `json:"used_anlas" gorm:"not null"`
	ReserveAnlas        int  `json:"reserve_anlas" gorm:"not null"`

	// Daily caps (00:00 Asia/Shanghai via PoolDayKey; 0 means unlimited).
	DailyUsagePercentCap  float64 `json:"daily_usage_percent_cap" gorm:"not null"`
	DailyUsagePercentUsed float64 `json:"daily_usage_percent_used" gorm:"not null"`
	DailyAnlasCap         int     `json:"daily_anlas_cap" gorm:"not null"`
	DailyAnlasUsed        int     `json:"daily_anlas_used" gorm:"not null"`
	DailyImageCap         int     `json:"daily_image_cap" gorm:"not null"`
	DailyImageUsed        int     `json:"daily_image_used" gorm:"not null"`
	DailyRequestCap       int     `json:"daily_request_cap" gorm:"not null"`
	DailyRequestUsed      int     `json:"daily_request_used" gorm:"not null"`
	DailyResetDay         int     `json:"daily_reset_day" gorm:"not null"`

	// Per-key capability & parameter bounds.
	AllowV5         bool `json:"allow_v5" gorm:"not null"`
	AllowImg2Img    bool `json:"allow_img2img" gorm:"not null"`
	AllowReferences bool `json:"allow_references" gorm:"not null"`
	AllowUpscale    bool `json:"allow_upscale" gorm:"not null"`
	AllowEncodeVibe bool `json:"allow_encode_vibe" gorm:"not null"`
	MaxPixels       int  `json:"max_pixels" gorm:"not null"`
	MaxSteps        int  `json:"max_steps" gorm:"not null"`
	MaxSamples      int  `json:"max_samples" gorm:"not null"`

	// Latest live snapshot from GET https://api.novelai.net/user/subscription.
	UpstreamTier             *int     `json:"upstream_tier"`
	UpstreamActive           *bool    `json:"upstream_active"`
	UpstreamFixedAnlas       *int     `json:"upstream_fixed_anlas"`
	UpstreamPurchasedAnlas   *int     `json:"upstream_purchased_anlas"`
	UpstreamUsagePercent     *float64 `json:"upstream_usage_percent"`
	UpstreamPurchasedPercent *float64 `json:"upstream_purchased_percent"`
	UpstreamIsNegative       *bool    `json:"upstream_is_negative"`

	// Reconciliation marker set when post-request snapshot fetch fails so the
	// next lease settles the real delta before serving another request.
	PendingReconcile       bool     `json:"pending_reconcile" gorm:"not null"`
	LastBeforeAnlas        *int     `json:"last_before_anlas"`
	LastBeforeUsagePercent *float64 `json:"last_before_usage_percent"`
	PendingEstAnlas        int      `json:"pending_est_anlas" gorm:"not null"`

	// Independent timestamps prevent failed syncs from bypassing refresh
	// cooldowns or pinning bad 400 requests onto the oldest key.
	LastSyncedAt        int64  `json:"last_synced_at" gorm:"type:bigint;not null"`
	LastManualRefreshAt int64  `json:"last_manual_refresh_at" gorm:"type:bigint;not null"`
	LastAttemptedAt     int64  `json:"last_attempted_at" gorm:"type:bigint;not null;index"`
	LastOkAt            int64  `json:"last_ok_at" gorm:"type:bigint;not null;index"`
	LastErrorCode       string `json:"last_error_code" gorm:"type:varchar(48)"`
	CooldownUntil       int64  `json:"cooldown_until" gorm:"type:bigint;not null;index"`
	Consecutive403      int    `json:"consecutive_403" gorm:"not null"`

	ServedRequests int64 `json:"served_requests" gorm:"type:bigint;not null"`
	ServedImages   int64 `json:"served_images" gorm:"type:bigint;not null"`
	CreatedAt      int64 `json:"created_at" gorm:"type:bigint;not null"`
	UpdatedAt      int64 `json:"updated_at" gorm:"type:bigint;not null"`
	RevokedAt      int64 `json:"revoked_at" gorm:"type:bigint;not null"`
}

func (NovelAIContributedKey) TableName() string {
	return "novelai_contributed_keys"
}

// NovelAIContributedKeyWithAuthor pairs a contribution with optional Discord
// profile fields for roster rendering.
type NovelAIContributedKeyWithAuthor struct {
	Key         NovelAIContributedKey
	DisplayName string
	AvatarHash  string
}

// NovelAIContributionPolicyUpdate carries validated policy changes without
// modifying credentials.
type NovelAIContributionPolicyUpdate struct {
	ShowInList            *bool
	Note                  *string
	Status                *string // active or paused only
	AllowUsageQuota       *bool
	ShareAllUsage         *bool
	AllocatedUsagePercent *float64
	ReserveUsagePercent   *float64
	AllowAnlas            *bool
	AllowPurchasedAnlas   *bool
	AllocatedAnlas        *int
	ReserveAnlas          *int
	DailyUsagePercentCap  *float64
	DailyAnlasCap         *int
	DailyImageCap         *int
	DailyRequestCap       *int
	AllowV5               *bool
	AllowImg2Img          *bool
	AllowReferences       *bool
	AllowUpscale          *bool
	AllowEncodeVibe       *bool
	MaxPixels             *int
	MaxSteps              *int
	MaxSamples            *int
}

// NovelAIContributionSnapshot carries parsed fields from GET /user/subscription.
type NovelAIContributionSnapshot struct {
	Tier             *int
	Active           *bool
	FixedAnlas       *int
	PurchasedAnlas   *int
	UsagePercent     *float64
	PurchasedPercent *float64
	IsNegative       *bool
}

// NovelAIContributionUsageDelta carries post-request accounting updates.
type NovelAIContributionUsageDelta struct {
	AnlasDelta    int
	UsagePctDelta float64
	ImagesServed  int
	Snapshot      *NovelAIContributionSnapshot
	SyncedAt      int64
}

func isSQLiteBusyError(err error) bool {
	if err == nil {
		return false
	}
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "database is locked") || strings.Contains(msg, "sqlite_busy")
}

// withNovelAIPoolRetryTx wraps a DB transaction with bounded retries on SQLite
// because lockForUpdate(tx) skips FOR UPDATE on SQLite.
func withNovelAIPoolRetryTx(fn func(tx *gorm.DB) error) error {
	var err error
	for attempt := range 4 {
		err = DB.Transaction(fn)
		if err == nil {
			return nil
		}
		if !common.UsingMainDatabase(common.DatabaseTypeSQLite) || !isSQLiteBusyError(err) || attempt == 3 {
			return err
		}
		time.Sleep(time.Duration(25<<attempt) * time.Millisecond)
	}
	return err
}

func applySnapshotFields(updates map[string]any, snap *NovelAIContributionSnapshot) {
	if snap == nil {
		return
	}
	updates["upstream_tier"] = snap.Tier
	updates["upstream_active"] = snap.Active
	updates["upstream_fixed_anlas"] = snap.FixedAnlas
	updates["upstream_purchased_anlas"] = snap.PurchasedAnlas
	updates["upstream_usage_percent"] = snap.UsagePercent
	updates["upstream_purchased_percent"] = snap.PurchasedPercent
	updates["upstream_is_negative"] = snap.IsNegative
}

// rollNovelAIContributionDay resets daily counters when the Asia/Shanghai day rolls over.
func rollNovelAIContributionDay(k *NovelAIContributedKey, now time.Time) (int, bool) {
	day := PoolDayKey(now)
	if k.DailyResetDay == day {
		return day, false
	}
	k.DailyResetDay = day
	k.DailyUsagePercentUsed = 0
	k.DailyAnlasUsed = 0
	k.DailyImageUsed = 0
	k.DailyRequestUsed = 0
	return day, true
}

// NovelAIContributionCumulativeExhausted reports whether the contributor's
// cumulative allocated budget (never daily caps or transient balance dips) is
// completely spent for every enabled capability.
func NovelAIContributionCumulativeExhausted(k *NovelAIContributedKey) bool {
	if k == nil {
		return true
	}
	usageAvailable := k.AllowUsageQuota && (k.ShareAllUsage || k.UsedUsagePercent < k.AllocatedUsagePercent)
	anlasAvailable := k.AllowAnlas && (k.AllocatedAnlas == 0 || k.UsedAnlas < k.AllocatedAnlas)
	return !usageAvailable && !anlasAvailable
}

// CountNonRevokedNovelAIContributionsByDiscordID counts active/paused/exhausted/invalid
// keys owned by a Discord user so per-user caps stay bounded.
func CountNonRevokedNovelAIContributionsByDiscordID(discordID string) (int64, error) {
	var count int64
	err := DB.Model(&NovelAIContributedKey{}).
		Where("discord_id = ? AND status <> ?", discordID, NovelAIContributionStatusRevoked).
		Count(&count).Error
	return count, err
}

func CreateNovelAIContributedKey(k *NovelAIContributedKey) error {
	now := common.GetTimestamp()
	if k.CreatedAt == 0 {
		k.CreatedAt = now
	}
	k.UpdatedAt = now
	if k.DailyResetDay == 0 {
		k.DailyResetDay = PoolDayKey(time.Unix(now, 0))
	}
	if err := DB.Create(k).Error; err != nil {
		if isUniqueViolation(err) {
			return ErrNovelAIContributionConflict
		}
		return err
	}
	return nil
}

func GetNovelAIContributedKeyByID(id int) (*NovelAIContributedKey, error) {
	var k NovelAIContributedKey
	if err := DB.Where("id = ?", id).Take(&k).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, ErrNovelAIContributionNotFound
		}
		return nil, err
	}
	return &k, nil
}

func ListNovelAIContributedKeysByDiscordID(discordID string) ([]NovelAIContributedKey, error) {
	var items []NovelAIContributedKey
	err := DB.Where("discord_id = ? AND status <> ?", discordID, NovelAIContributionStatusRevoked).
		Order("id desc").
		Find(&items).Error
	return items, err
}

func ListActiveNovelAIContributedKeys(nowSec int64) ([]NovelAIContributedKey, error) {
	var items []NovelAIContributedKey
	err := DB.Where("status = ? AND cooldown_until <= ?", NovelAIContributionStatusActive, nowSec).
		Order("last_attempted_at asc, id asc").
		Find(&items).Error
	return items, err
}

func HasAnyActiveNovelAIContributedKey() bool {
	var count int64
	if err := DB.Model(&NovelAIContributedKey{}).
		Where("status = ?", NovelAIContributionStatusActive).
		Count(&count).Error; err != nil {
		return false
	}
	return count > 0
}

func ListNovelAIContributedKeysForRoster() ([]NovelAIContributedKeyWithAuthor, error) {
	var items []NovelAIContributedKey
	if err := DB.Where("status <> ?", NovelAIContributionStatusRevoked).
		Order("served_images desc, id asc").
		Find(&items).Error; err != nil {
		return nil, err
	}
	userIDSet := make(map[int]struct{}, len(items))
	userIDs := make([]int, 0, len(items))
	for i := range items {
		if _, seen := userIDSet[items[i].GalleryUserId]; !seen && items[i].GalleryUserId > 0 {
			userIDSet[items[i].GalleryUserId] = struct{}{}
			userIDs = append(userIDs, items[i].GalleryUserId)
		}
	}
	authors := make(map[int]GalleryUser, len(userIDs))
	if len(userIDs) > 0 {
		var users []GalleryUser
		if err := DB.Select("id", "username", "display_name", "avatar_hash").
			Where("id IN ?", userIDs).
			Find(&users).Error; err != nil {
			return nil, err
		}
		for i := range users {
			authors[users[i].Id] = users[i]
		}
	}
	out := make([]NovelAIContributedKeyWithAuthor, 0, len(items))
	for i := range items {
		row := NovelAIContributedKeyWithAuthor{Key: items[i]}
		if u, ok := authors[items[i].GalleryUserId]; ok {
			name := strings.TrimSpace(u.DisplayName)
			if name == "" {
				name = u.Username
			}
			row.DisplayName = name
			row.AvatarHash = u.AvatarHash
		}
		out = append(out, row)
	}
	return out, nil
}

func ListNovelAIContributedKeysAdmin(offset, limit int) ([]NovelAIContributedKey, int64, error) {
	var total int64
	if err := DB.Model(&NovelAIContributedKey{}).Count(&total).Error; err != nil {
		return nil, 0, err
	}
	var items []NovelAIContributedKey
	err := DB.Order("id desc").Offset(offset).Limit(limit).Find(&items).Error
	return items, total, err
}

func UpdateNovelAIContributionSnapshot(id int, snap *NovelAIContributionSnapshot, syncedAt int64, manual bool) error {
	return withNovelAIPoolRetryTx(func(tx *gorm.DB) error {
		var k NovelAIContributedKey
		if err := lockForUpdate(tx).Where("id = ?", id).Take(&k).Error; err != nil {
			return err
		}
		if k.Status == NovelAIContributionStatusRevoked {
			return ErrNovelAIContributionNotFound
		}
		updates := map[string]any{
			"last_synced_at":  syncedAt,
			"last_error_code": "",
			"updated_at":      syncedAt,
		}
		if manual {
			updates["last_manual_refresh_at"] = syncedAt
		}
		applySnapshotFields(updates, snap)
		return tx.Model(&NovelAIContributedKey{}).Where("id = ?", id).Updates(updates).Error
	})
}

func TouchNovelAIContributionAttempt(id int, nowSec int64) error {
	return DB.Model(&NovelAIContributedKey{}).
		Where("id = ? AND status = ?", id, NovelAIContributionStatusActive).
		Updates(map[string]any{
			"last_attempted_at": nowSec,
			"updated_at":        nowSec,
		}).Error
}

func RecordNovelAIContributionUsage(id int, delta NovelAIContributionUsageDelta, now time.Time) error {
	return withNovelAIPoolRetryTx(func(tx *gorm.DB) error {
		var k NovelAIContributedKey
		if err := lockForUpdate(tx).Where("id = ?", id).Take(&k).Error; err != nil {
			return err
		}
		if k.Status != NovelAIContributionStatusActive {
			return nil
		}
		day, _ := rollNovelAIContributionDay(&k, now)
		if delta.AnlasDelta > 0 {
			k.UsedAnlas += delta.AnlasDelta
			k.DailyAnlasUsed += delta.AnlasDelta
		}
		if delta.UsagePctDelta > 0 {
			k.UsedUsagePercent += delta.UsagePctDelta
			k.DailyUsagePercentUsed += delta.UsagePctDelta
		}
		k.ServedRequests++
		if delta.ImagesServed > 0 {
			k.ServedImages += int64(delta.ImagesServed)
			k.DailyImageUsed += delta.ImagesServed
		}
		k.DailyRequestUsed++
		nowSec := now.Unix()
		updates := map[string]any{
			"used_anlas":                k.UsedAnlas,
			"used_usage_percent":        k.UsedUsagePercent,
			"daily_reset_day":           day,
			"daily_anlas_used":          k.DailyAnlasUsed,
			"daily_usage_percent_used":  k.DailyUsagePercentUsed,
			"daily_image_used":          k.DailyImageUsed,
			"daily_request_used":        k.DailyRequestUsed,
			"served_requests":           k.ServedRequests,
			"served_images":             k.ServedImages,
			"pending_reconcile":         false,
			"last_before_anlas":         nil,
			"last_before_usage_percent": nil,
			"pending_est_anlas":         0,
			"last_synced_at":            delta.SyncedAt,
			"last_ok_at":                nowSec,
			"last_error_code":           "",
			"consecutive_403":           0,
			"updated_at":                nowSec,
		}
		applySnapshotFields(updates, delta.Snapshot)
		if NovelAIContributionCumulativeExhausted(&k) {
			updates["status"] = NovelAIContributionStatusExhausted
		}
		return tx.Model(&NovelAIContributedKey{}).
			Where("id = ? AND status = ?", id, NovelAIContributionStatusActive).
			Updates(updates).Error
	})
}

func RecordNovelAIContributionPending(id int, beforeAnlas *int, beforeUsagePct *float64, estAnlas, imagesServed int, now time.Time) error {
	return withNovelAIPoolRetryTx(func(tx *gorm.DB) error {
		var k NovelAIContributedKey
		if err := lockForUpdate(tx).Where("id = ?", id).Take(&k).Error; err != nil {
			return err
		}
		if k.Status != NovelAIContributionStatusActive {
			return nil
		}
		day, _ := rollNovelAIContributionDay(&k, now)
		k.ServedRequests++
		if imagesServed > 0 {
			k.ServedImages += int64(imagesServed)
			k.DailyImageUsed += imagesServed
		}
		k.DailyRequestUsed++
		nowSec := now.Unix()
		return tx.Model(&NovelAIContributedKey{}).
			Where("id = ? AND status = ?", id, NovelAIContributionStatusActive).
			Updates(map[string]any{
				"daily_reset_day":           day,
				"daily_image_used":          k.DailyImageUsed,
				"daily_request_used":        k.DailyRequestUsed,
				"served_requests":           k.ServedRequests,
				"served_images":             k.ServedImages,
				"pending_reconcile":         true,
				"last_before_anlas":         beforeAnlas,
				"last_before_usage_percent": beforeUsagePct,
				"pending_est_anlas":         max(estAnlas, 0),
				"last_synced_at":            0,
				"last_error_code":           "after_snapshot_failed",
				"updated_at":                nowSec,
			}).Error
	})
}

func RecordNovelAIContributionReconcile(id int, anlasDelta int, usagePctDelta float64, snap *NovelAIContributionSnapshot, now time.Time) error {
	return withNovelAIPoolRetryTx(func(tx *gorm.DB) error {
		var k NovelAIContributedKey
		if err := lockForUpdate(tx).Where("id = ?", id).Take(&k).Error; err != nil {
			return err
		}
		if k.Status == NovelAIContributionStatusRevoked {
			return nil
		}
		day, _ := rollNovelAIContributionDay(&k, now)
		if anlasDelta > 0 {
			k.UsedAnlas += anlasDelta
			k.DailyAnlasUsed += anlasDelta
		}
		if usagePctDelta > 0 {
			k.UsedUsagePercent += usagePctDelta
			k.DailyUsagePercentUsed += usagePctDelta
		}
		nowSec := now.Unix()
		updates := map[string]any{
			"used_anlas":                k.UsedAnlas,
			"used_usage_percent":        k.UsedUsagePercent,
			"daily_reset_day":           day,
			"daily_anlas_used":          k.DailyAnlasUsed,
			"daily_usage_percent_used":  k.DailyUsagePercentUsed,
			"pending_reconcile":         false,
			"last_before_anlas":         nil,
			"last_before_usage_percent": nil,
			"pending_est_anlas":         0,
			"last_synced_at":            nowSec,
			"last_error_code":           "",
			"updated_at":                nowSec,
		}
		applySnapshotFields(updates, snap)
		if k.Status == NovelAIContributionStatusActive && NovelAIContributionCumulativeExhausted(&k) {
			updates["status"] = NovelAIContributionStatusExhausted
		}
		return tx.Model(&NovelAIContributedKey{}).Where("id = ?", id).Updates(updates).Error
	})
}

func MarkNovelAIContributionFailure(id int, errorCode string, cooldownSec int64, markInvalid bool, inc403 bool, nowSec int64) error {
	return withNovelAIPoolRetryTx(func(tx *gorm.DB) error {
		var k NovelAIContributedKey
		if err := lockForUpdate(tx).Where("id = ?", id).Take(&k).Error; err != nil {
			return err
		}
		if k.Status != NovelAIContributionStatusActive {
			return nil
		}
		updates := map[string]any{
			"last_error_code": errorCode,
			"updated_at":      nowSec,
		}
		if cooldownSec > 0 {
			updates["cooldown_until"] = nowSec + cooldownSec
		}
		if inc403 {
			updates["consecutive_403"] = k.Consecutive403 + 1
		}
		if markInvalid {
			updates["status"] = NovelAIContributionStatusInvalid
		}
		return tx.Model(&NovelAIContributedKey{}).
			Where("id = ? AND status = ?", id, NovelAIContributionStatusActive).
			Updates(updates).Error
	})
}

func ApplyNovelAIContributionPolicyUpdate(id int, discordID string, applyFn func(k *NovelAIContributedKey) error) (*NovelAIContributedKey, error) {
	var updated *NovelAIContributedKey
	err := withNovelAIPoolRetryTx(func(tx *gorm.DB) error {
		var k NovelAIContributedKey
		if err := lockForUpdate(tx).Where("id = ? AND discord_id = ?", id, discordID).Take(&k).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrNovelAIContributionNotFound
			}
			return err
		}
		if k.Status == NovelAIContributionStatusRevoked {
			return ErrNovelAIContributionNotFound
		}
		if err := applyFn(&k); err != nil {
			return err
		}
		if k.Status == NovelAIContributionStatusExhausted && !NovelAIContributionCumulativeExhausted(&k) {
			k.Status = NovelAIContributionStatusActive
		}
		k.UpdatedAt = common.GetTimestamp()
		if err := tx.Save(&k).Error; err != nil {
			return err
		}
		copyVal := k
		updated = &copyVal
		return nil
	})
	return updated, err
}

func ResetNovelAIContributionUsage(id int, discordID string) (*NovelAIContributedKey, error) {
	return ApplyNovelAIContributionPolicyUpdate(id, discordID, func(k *NovelAIContributedKey) error {
		k.UsedAnlas = 0
		k.UsedUsagePercent = 0
		k.LastErrorCode = ""
		return nil
	})
}

func RevokeNovelAIContributedKey(id int, discordID string) error {
	now := common.GetTimestamp()
	return withNovelAIPoolRetryTx(func(tx *gorm.DB) error {
		var k NovelAIContributedKey
		if err := lockForUpdate(tx).Where("id = ? AND discord_id = ?", id, discordID).Take(&k).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrNovelAIContributionNotFound
			}
			return err
		}
		if k.Status == NovelAIContributionStatusRevoked {
			return ErrNovelAIContributionNotFound
		}
		// Release active_fingerprint so the owner can re-contribute the same
		// Persistent API Token later without colliding on the unique index.
		releasedFP := fmt.Sprintf("revoked:%d:%d", k.Id, now)
		return tx.Model(&NovelAIContributedKey{}).Where("id = ?", id).Updates(map[string]any{
			"key_ciphertext":     "",
			"active_fingerprint": releasedFP,
			"status":             NovelAIContributionStatusRevoked,
			"revoked_at":         now,
			"updated_at":         now,
			"pending_reconcile":  false,
		}).Error
	})
}

func AdminDisableNovelAIContributedKey(id int) (*NovelAIContributedKey, error) {
	var updated *NovelAIContributedKey
	now := common.GetTimestamp()
	err := withNovelAIPoolRetryTx(func(tx *gorm.DB) error {
		var k NovelAIContributedKey
		if err := lockForUpdate(tx).Where("id = ?", id).Take(&k).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrNovelAIContributionNotFound
			}
			return err
		}
		if k.Status == NovelAIContributionStatusRevoked {
			return ErrNovelAIContributionNotFound
		}
		k.Status = NovelAIContributionStatusPaused
		k.LastErrorCode = "disabled_by_admin"
		k.UpdatedAt = now
		if err := tx.Model(&NovelAIContributedKey{}).Where("id = ?", id).Updates(map[string]any{
			"status":          k.Status,
			"last_error_code": k.LastErrorCode,
			"updated_at":      now,
		}).Error; err != nil {
			return err
		}
		copyVal := k
		updated = &copyVal
		return nil
	})
	return updated, err
}
