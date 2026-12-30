package model

import (
	"errors"
	"strings"

	"github.com/QuantumNous/new-api/common"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

const (
	GalleryVisibilityPublic  = "public"
	GalleryVisibilityPrivate = "private"
	GalleryQuotaLockID       = 1
)

var (
	ErrGalleryNotFound               = errors.New("gallery not found")
	ErrGalleryArtworkNotFound        = errors.New("artwork not found")
	ErrGalleryForbidden              = errors.New("gallery access denied")
	ErrGalleryUserBanned             = errors.New("gallery user banned")
	ErrGalleryPrivateQuotaExceed     = errors.New("private storage quota exceeded")
	ErrGalleryPublicQuotaExceed      = errors.New("public storage space exhausted")
	ErrGalleryDiskFull               = errors.New("storage disk free space exhausted")
	ErrGalleryExtensionTokenLimit    = errors.New("maximum active extension tokens reached")
	ErrGalleryExtensionTokenNotFound = errors.New("extension token not found")
)

// GalleryUser represents a Discord community member authenticated specifically
// for the standalone community gallery, completely separate from New API users.
type GalleryUser struct {
	Id          int    `json:"id" gorm:"primaryKey"`
	DiscordId   string `json:"discord_id" gorm:"type:varchar(32);uniqueIndex;not null"`
	Username    string `json:"username" gorm:"type:varchar(64);not null"`
	DisplayName string `json:"display_name" gorm:"type:varchar(128);not null"`
	AvatarHash  string `json:"avatar_hash" gorm:"type:varchar(128)"`
	Banned      bool   `json:"banned" gorm:"not null"`
	CreatedAt   int64  `json:"created_at" gorm:"type:bigint;not null"`
	UpdatedAt   int64  `json:"updated_at" gorm:"type:bigint;not null"`
	LastLoginAt int64  `json:"last_login_at" gorm:"type:bigint;not null"`
}

// GallerySession stores SHA-256 hashes of opaque gallery session cookies so
// sessions can be immediately revoked on logout, ban, or rotation.
type GallerySession struct {
	Id            int    `json:"id" gorm:"primaryKey"`
	TokenHash     string `json:"-" gorm:"type:char(64);uniqueIndex;not null"`
	GalleryUserId int    `json:"gallery_user_id" gorm:"not null;index"`
	CreatedAt     int64  `json:"created_at" gorm:"type:bigint;not null"`
	LastSeenAt    int64  `json:"last_seen_at" gorm:"type:bigint;not null"`
	ExpiresAt     int64  `json:"expires_at" gorm:"type:bigint;not null;index"`
	RevokedAt     int64  `json:"revoked_at" gorm:"type:bigint;not null"`
}

// GalleryExtensionToken stores SHA-256 hashes of scoped mgext_ Bearer tokens
// used by the browser extension to check duplicates and upload NovelAI artworks.
type GalleryExtensionToken struct {
	Id            int    `json:"id" gorm:"primaryKey"`
	GalleryUserId int    `json:"gallery_user_id" gorm:"not null;index:idx_gallery_ext_tokens_user_active,priority:1"`
	Name          string `json:"name" gorm:"type:varchar(64);not null"`
	TokenPrefix   string `json:"token_prefix" gorm:"type:varchar(16);not null"`
	TokenHash     string `json:"-" gorm:"type:char(64);uniqueIndex;not null"`
	CreatedAt     int64  `json:"created_at" gorm:"type:bigint;not null"`
	LastUsedAt    int64  `json:"last_used_at" gorm:"type:bigint;not null"`
	ExpiresAt     int64  `json:"expires_at" gorm:"type:bigint;not null;index:idx_gallery_ext_tokens_user_active,priority:3;index"`
	RevokedAt     int64  `json:"revoked_at" gorm:"type:bigint;not null;index:idx_gallery_ext_tokens_user_active,priority:2"`
}

type GalleryArtworkHashMatch struct {
	Sha256     string `json:"sha256"`
	ArtworkID  int    `json:"artwork_id"`
	Visibility string `json:"visibility"`
}

type GalleryCharacter struct {
	Name   string `json:"name"`
	Pos    string `json:"pos,omitempty"`
	Prompt string `json:"prompt"`
}

type GalleryCollection struct {
	Id          int    `json:"id" gorm:"primaryKey"`
	OwnerId     int    `json:"owner_id" gorm:"not null;index"`
	Name        string `json:"name" gorm:"type:varchar(64);not null"`
	Description string `json:"description" gorm:"type:varchar(280)"`
	Visibility  string `json:"visibility" gorm:"type:varchar(16);not null;index"`
	SortOrder   int    `json:"sort_order" gorm:"not null;index"`
	CreatedAt   int64  `json:"created_at" gorm:"type:bigint;not null"`
	UpdatedAt   int64  `json:"updated_at" gorm:"type:bigint;not null"`
}

type GalleryArtwork struct {
	Id                  int      `json:"id" gorm:"primaryKey"`
	OwnerId             int      `json:"owner_id" gorm:"not null;index:idx_gallery_owner_sha256,priority:1;index"`
	GalleryId           *int     `json:"gallery_id" gorm:"index"`
	Title               string   `json:"title" gorm:"type:varchar(128);not null"`
	OriginalFilename    string   `json:"original_filename" gorm:"type:varchar(255);not null"`
	SourcePath          string   `json:"source_path" gorm:"type:varchar(512)"`
	Visibility          string   `json:"visibility" gorm:"type:varchar(16);not null;index"`
	EffectiveVisibility string   `json:"effective_visibility" gorm:"type:varchar(16);not null;index"`
	IsR18               bool     `json:"is_r18" gorm:"not null;index"`
	Width               int      `json:"width" gorm:"not null"`
	Height              int      `json:"height" gorm:"not null"`
	MimeType            string   `json:"mime_type" gorm:"type:varchar(32);not null"`
	SizeBytes           int64    `json:"size_bytes" gorm:"type:bigint;not null"`
	ThumbBytes          int64    `json:"thumb_bytes" gorm:"type:bigint;not null"`
	StorageKey          string   `json:"-" gorm:"type:varchar(128);not null;uniqueIndex"`
	ThumbKey            string   `json:"-" gorm:"type:varchar(128)"`
	Sha256              string   `json:"sha256" gorm:"type:char(64);not null;index:idx_gallery_owner_sha256,priority:2"`
	Model               string   `json:"model" gorm:"type:varchar(64);index"`
	Steps               *int     `json:"steps"`
	Scale               *float64 `json:"scale"`
	CfgRescale          *float64 `json:"cfg_rescale"`
	Sampler             string   `json:"sampler" gorm:"type:varchar(64)"`
	NoiseSchedule       string   `json:"noise_schedule" gorm:"type:varchar(64)"`
	Seed                string   `json:"seed" gorm:"type:varchar(64);index"`
	ArtistsJSON         string   `json:"-" gorm:"type:text"`
	Prompt              string   `json:"prompt" gorm:"type:text"`
	Undesired           string   `json:"undesired" gorm:"type:text"`
	CharactersJSON      string   `json:"-" gorm:"type:text"`
	HasMetadata         bool     `json:"has_metadata" gorm:"not null"`
	LikesCount          int      `json:"likes_count" gorm:"not null"`
	SortOrder           int      `json:"sort_order" gorm:"not null;index"`
	CreatedAt           int64    `json:"created_at" gorm:"type:bigint;not null;index"`
	UpdatedAt           int64    `json:"updated_at" gorm:"type:bigint;not null"`
}

type GalleryFavorite struct {
	UserId    int   `json:"user_id" gorm:"primaryKey;autoIncrement:false"`
	ArtworkId int   `json:"artwork_id" gorm:"primaryKey;autoIncrement:false;index"`
	CreatedAt int64 `json:"created_at" gorm:"type:bigint;not null"`
}

// GalleryQuotaLock holds a single sentinel row locked via SELECT ... FOR UPDATE
// so concurrent gallery uploads and visibility changes serialize quota checks
// consistently across MySQL, PostgreSQL, and SQLite.
type GalleryQuotaLock struct {
	Id        int   `json:"id" gorm:"primaryKey;autoIncrement:false"`
	UpdatedAt int64 `json:"updated_at" gorm:"type:bigint;not null"`
}

// GalleryDiscordSyncState stores per-channel/thread sync cursors in the primary
// database so Discord backfill and incremental polling survive restarts across
// SQLite, MySQL, and PostgreSQL without local state files.
type GalleryDiscordSyncState struct {
	StreamId         string `json:"stream_id" gorm:"type:varchar(32);primaryKey"`
	BackfillDone     bool   `json:"backfill_done" gorm:"not null"`
	BackfillBeforeId string `json:"backfill_before_id" gorm:"type:varchar(32)"`
	PendingNewestId  string `json:"pending_newest_id" gorm:"type:varchar(32)"`
	LastMessageId    string `json:"last_message_id" gorm:"type:varchar(32)"`
	UpdatedAt        int64  `json:"updated_at" gorm:"type:bigint;not null"`
}

type GalleryQuotaUsage struct {
	PrivateUsedUser  int64
	TotalPrivateUsed int64
	TotalPublicUsed  int64
}

type GalleryArtworkFilter struct {
	ViewerID  int
	IsAdmin   bool
	Scope     string // "all", "fav", "recent", or numeric collection ID
	Search    string
	Models    []string
	Ratios    []string
	Meta      []string // has_artist, has_char, sfw_only, r18_only
	Artists   []string
	Sort      string // custom, newest, likes, resolution, random
	Offset    int
	Limit     int
	SinceUnix int64
}

type GalleryAuthorSummary struct {
	Id          int
	DiscordId   string
	Username    string
	DisplayName string
	AvatarHash  string
}

type GalleryCollectionSummary struct {
	GalleryCollection
	Count         int64  `json:"count"`
	CoverArtID    int    `json:"cover_art_id"`
	CoverIsR18    bool   `json:"cover_is_r18"`
	CoverIsPriv   bool   `json:"cover_is_private"`
	CoverThumbKey string `json:"-"`
	AuthorName    string `json:"author_name"`
}

func NormalizeGalleryVisibility(v string) string {
	if strings.EqualFold(strings.TrimSpace(v), GalleryVisibilityPrivate) {
		return GalleryVisibilityPrivate
	}
	return GalleryVisibilityPublic
}

func ResolveEffectiveVisibility(artworkVis, galleryVis string) string {
	if NormalizeGalleryVisibility(artworkVis) == GalleryVisibilityPrivate ||
		NormalizeGalleryVisibility(galleryVis) == GalleryVisibilityPrivate {
		return GalleryVisibilityPrivate
	}
	return GalleryVisibilityPublic
}

func (a *GalleryArtwork) TotalBytes() int64 {
	return a.SizeBytes + a.ThumbBytes
}

func (a *GalleryArtwork) GetArtists() []string {
	if strings.TrimSpace(a.ArtistsJSON) == "" {
		return []string{}
	}
	var out []string
	if err := common.Unmarshal([]byte(a.ArtistsJSON), &out); err != nil {
		return []string{}
	}
	return out
}

func (a *GalleryArtwork) SetArtists(artists []string) {
	if len(artists) == 0 {
		a.ArtistsJSON = "[]"
		return
	}
	raw, err := common.Marshal(artists)
	if err != nil {
		a.ArtistsJSON = "[]"
		return
	}
	a.ArtistsJSON = string(raw)
}

func (a *GalleryArtwork) GetCharacters() []GalleryCharacter {
	if strings.TrimSpace(a.CharactersJSON) == "" {
		return []GalleryCharacter{}
	}
	var out []GalleryCharacter
	if err := common.Unmarshal([]byte(a.CharactersJSON), &out); err != nil {
		return []GalleryCharacter{}
	}
	return out
}

func (a *GalleryArtwork) SetCharacters(chars []GalleryCharacter) {
	if len(chars) == 0 {
		a.CharactersJSON = "[]"
		return
	}
	raw, err := common.Marshal(chars)
	if err != nil {
		a.CharactersJSON = "[]"
		return
	}
	a.CharactersJSON = string(raw)
}

func EnsureGalleryQuotaLockRow(db *gorm.DB) error {
	if db == nil {
		return nil
	}
	return db.Clauses(clause.OnConflict{DoNothing: true}).Create(&GalleryQuotaLock{
		Id:        GalleryQuotaLockID,
		UpdatedAt: common.GetTimestamp(),
	}).Error
}

func LockGalleryQuota(tx *gorm.DB) error {
	var row GalleryQuotaLock
	err := lockForUpdate(tx).Where("id = ?", GalleryQuotaLockID).Take(&row).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		if createErr := EnsureGalleryQuotaLockRow(tx); createErr != nil {
			return createErr
		}
		return lockForUpdate(tx).Where("id = ?", GalleryQuotaLockID).Take(&row).Error
	}
	return err
}

func GetGalleryQuotaUsage(db *gorm.DB, userID int) (GalleryQuotaUsage, error) {
	var usage GalleryQuotaUsage
	type sumRow struct {
		Total int64 `gorm:"column:total"`
	}
	var pubSum sumRow
	if err := db.Model(&GalleryArtwork{}).
		Select("COALESCE(SUM(size_bytes + thumb_bytes), 0) AS total").
		Where("effective_visibility = ?", GalleryVisibilityPublic).
		Scan(&pubSum).Error; err != nil {
		return usage, err
	}
	var privTotal sumRow
	if err := db.Model(&GalleryArtwork{}).
		Select("COALESCE(SUM(size_bytes + thumb_bytes), 0) AS total").
		Where("effective_visibility = ?", GalleryVisibilityPrivate).
		Scan(&privTotal).Error; err != nil {
		return usage, err
	}
	usage.TotalPublicUsed = pubSum.Total
	usage.TotalPrivateUsed = privTotal.Total
	if userID > 0 {
		var privUser sumRow
		if err := db.Model(&GalleryArtwork{}).
			Select("COALESCE(SUM(size_bytes + thumb_bytes), 0) AS total").
			Where("effective_visibility = ? AND owner_id = ?", GalleryVisibilityPrivate, userID).
			Scan(&privUser).Error; err != nil {
			return usage, err
		}
		usage.PrivateUsedUser = privUser.Total
	}
	return usage, nil
}

func HasUserGalleryArtworkSha256(db *gorm.DB, ownerID int, sha256Hex string) (bool, error) {
	if ownerID <= 0 || sha256Hex == "" {
		return false, nil
	}
	var count int64
	err := db.Model(&GalleryArtwork{}).
		Where("owner_id = ? AND sha256 = ?", ownerID, sha256Hex).
		Count(&count).Error
	return count > 0, err
}

func HasPublicGalleryArtworkSha256(db *gorm.DB, sha256Hex string) (bool, error) {
	if sha256Hex == "" {
		return false, nil
	}
	var count int64
	err := db.Model(&GalleryArtwork{}).
		Where("effective_visibility = ? AND sha256 = ?", GalleryVisibilityPublic, sha256Hex).
		Count(&count).Error
	return count > 0, err
}

func HasGalleryArtworkSourcePath(db *gorm.DB, sourcePath string) (bool, error) {
	if sourcePath == "" {
		return false, nil
	}
	var count int64
	err := db.Model(&GalleryArtwork{}).
		Where("source_path = ?", sourcePath).
		Count(&count).Error
	return count > 0, err
}

func ExistingGallerySourcePaths(db *gorm.DB, paths []string) ([]string, error) {
	if len(paths) == 0 {
		return []string{}, nil
	}
	var rows []string
	err := db.Model(&GalleryArtwork{}).
		Where("source_path IN ?", paths).
		Pluck("source_path", &rows).Error
	return rows, err
}

func FindPublicGalleryCollectionByName(db *gorm.DB, name string) (*GalleryCollection, error) {
	var col GalleryCollection
	if err := db.Where("visibility = ? AND name = ?", GalleryVisibilityPublic, name).
		Order("id asc").
		Take(&col).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, ErrGalleryNotFound
		}
		return nil, err
	}
	return &col, nil
}

func GetGalleryCollectionByID(db *gorm.DB, id int) (*GalleryCollection, error) {
	var col GalleryCollection
	if err := db.Where("id = ?", id).Take(&col).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, ErrGalleryNotFound
		}
		return nil, err
	}
	return &col, nil
}

func GetGalleryArtworkByID(db *gorm.DB, id int) (*GalleryArtwork, error) {
	var art GalleryArtwork
	if err := db.Where("id = ?", id).Take(&art).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, ErrGalleryArtworkNotFound
		}
		return nil, err
	}
	return &art, nil
}

func CanViewGalleryArtwork(art *GalleryArtwork, viewerID int) bool {
	if art == nil {
		return false
	}
	if art.EffectiveVisibility == GalleryVisibilityPublic {
		return true
	}
	return viewerID > 0 && art.OwnerId == viewerID
}

func IsDiscordBannedInClaims(db *gorm.DB, discordID string) (bool, error) {
	if db == nil || strings.TrimSpace(discordID) == "" || !db.Migrator().HasTable(&PublicKeyClaim{}) {
		return false, nil
	}
	var count int64
	if err := db.Model(&PublicKeyClaim{}).
		Where("discord_id = ? AND banned = ?", discordID, true).
		Count(&count).Error; err != nil {
		return false, err
	}
	return count > 0, nil
}

func upsertGalleryDiscordProfile(db *gorm.DB, discordID, username, displayName, avatarHash string, updateLastLogin bool) (*GalleryUser, error) {
	bannedInClaims, err := IsDiscordBannedInClaims(db, discordID)
	if err != nil {
		return nil, err
	}
	if bannedInClaims {
		return nil, ErrGalleryUserBanned
	}
	now := common.GetTimestamp()
	var user GalleryUser
	findErr := db.Where("discord_id = ?", discordID).Take(&user).Error
	if findErr == nil {
		if user.Banned {
			return nil, ErrGalleryUserBanned
		}
		user.Username = username
		user.DisplayName = displayName
		user.AvatarHash = avatarHash
		user.UpdatedAt = now
		if updateLastLogin {
			user.LastLoginAt = now
		}
		if err := db.Save(&user).Error; err != nil {
			return nil, err
		}
		return &user, nil
	}
	if !errors.Is(findErr, gorm.ErrRecordNotFound) {
		return nil, findErr
	}
	var lastLogin int64
	if updateLastLogin {
		lastLogin = now
	}
	user = GalleryUser{
		DiscordId:   discordID,
		Username:    username,
		DisplayName: displayName,
		AvatarHash:  avatarHash,
		Banned:      false,
		CreatedAt:   now,
		UpdatedAt:   now,
		LastLoginAt: lastLogin,
	}
	if err := db.Create(&user).Error; err != nil {
		if isUniqueViolation(err) {
			if retryErr := db.Where("discord_id = ?", discordID).Take(&user).Error; retryErr == nil {
				if user.Banned {
					return nil, ErrGalleryUserBanned
				}
				return &user, nil
			}
		}
		return nil, err
	}
	return &user, nil
}

func UpsertGalleryDiscordUser(db *gorm.DB, discordID, username, displayName, avatarHash string) (*GalleryUser, error) {
	return upsertGalleryDiscordProfile(db, discordID, username, displayName, avatarHash, true)
}

// UpsertGalleryAuthorProfile records Discord author metadata for bot-ingested
// artworks without modifying LastLoginAt.
func UpsertGalleryAuthorProfile(db *gorm.DB, discordID, username, displayName, avatarHash string) (*GalleryUser, error) {
	return upsertGalleryDiscordProfile(db, discordID, username, displayName, avatarHash, false)
}

func CreateGallerySession(db *gorm.DB, galleryUserID int, tokenHash string, ttlSeconds int64) (*GallerySession, error) {
	now := common.GetTimestamp()
	sess := &GallerySession{
		TokenHash:     tokenHash,
		GalleryUserId: galleryUserID,
		CreatedAt:     now,
		LastSeenAt:    now,
		ExpiresAt:     now + ttlSeconds,
		RevokedAt:     0,
	}
	if err := db.Create(sess).Error; err != nil {
		return nil, err
	}
	return sess, nil
}

func GetActiveGallerySessionWithUser(db *gorm.DB, tokenHash string, now int64) (*GallerySession, *GalleryUser, error) {
	if tokenHash == "" {
		return nil, nil, gorm.ErrRecordNotFound
	}
	var sess GallerySession
	if err := db.Where("token_hash = ? AND revoked_at = 0 AND expires_at > ?", tokenHash, now).Take(&sess).Error; err != nil {
		return nil, nil, err
	}
	var user GalleryUser
	if err := db.Where("id = ?", sess.GalleryUserId).Take(&user).Error; err != nil {
		return nil, nil, err
	}
	if user.Banned {
		return nil, nil, ErrGalleryUserBanned
	}
	bannedInClaims, err := IsDiscordBannedInClaims(db, user.DiscordId)
	if err != nil {
		return nil, nil, err
	}
	if bannedInClaims {
		return nil, nil, ErrGalleryUserBanned
	}
	if now-sess.LastSeenAt >= 600 {
		_ = db.Model(&GallerySession{}).Where("id = ?", sess.Id).Update("last_seen_at", now).Error
		sess.LastSeenAt = now
	}
	return &sess, &user, nil
}

func RevokeGallerySession(db *gorm.DB, tokenHash string, now int64) error {
	if tokenHash == "" {
		return nil
	}
	return db.Model(&GallerySession{}).
		Where("token_hash = ? AND revoked_at = 0", tokenHash).
		Update("revoked_at", now).Error
}

func CreateGalleryExtensionToken(db *gorm.DB, userID int, name, prefix, tokenHash string, ttlSeconds int64, maxActive int) (*GalleryExtensionToken, error) {
	if db == nil || userID <= 0 || tokenHash == "" {
		return nil, errors.New("invalid extension token parameters")
	}
	now := common.GetTimestamp()
	var created *GalleryExtensionToken
	err := db.Transaction(func(tx *gorm.DB) error {
		var user GalleryUser
		if err := lockForUpdate(tx).Where("id = ?", userID).Take(&user).Error; err != nil {
			return err
		}
		if user.Banned {
			return ErrGalleryUserBanned
		}
		bannedInClaims, err := IsDiscordBannedInClaims(tx, user.DiscordId)
		if err != nil {
			return err
		}
		if bannedInClaims {
			return ErrGalleryUserBanned
		}
		var activeCount int64
		if err := tx.Model(&GalleryExtensionToken{}).
			Where("gallery_user_id = ? AND revoked_at = 0 AND expires_at > ?", userID, now).
			Count(&activeCount).Error; err != nil {
			return err
		}
		if maxActive > 0 && activeCount >= int64(maxActive) {
			return ErrGalleryExtensionTokenLimit
		}
		tok := &GalleryExtensionToken{
			GalleryUserId: userID,
			Name:          name,
			TokenPrefix:   prefix,
			TokenHash:     tokenHash,
			CreatedAt:     now,
			LastUsedAt:    0,
			ExpiresAt:     now + ttlSeconds,
			RevokedAt:     0,
		}
		if err := tx.Create(tok).Error; err != nil {
			return err
		}
		created = tok
		return nil
	})
	if err != nil {
		return nil, err
	}
	return created, nil
}

func ListActiveGalleryExtensionTokens(db *gorm.DB, userID int, now int64) ([]GalleryExtensionToken, error) {
	if userID <= 0 {
		return []GalleryExtensionToken{}, nil
	}
	var tokens []GalleryExtensionToken
	err := db.Select("id", "gallery_user_id", "name", "token_prefix", "created_at", "last_used_at", "expires_at", "revoked_at").
		Where("gallery_user_id = ? AND revoked_at = 0 AND expires_at > ?", userID, now).
		Order("id desc").
		Find(&tokens).Error
	if err != nil {
		return nil, err
	}
	return tokens, nil
}

func GetActiveGalleryExtensionTokenWithUser(db *gorm.DB, tokenHash string, now int64) (*GalleryExtensionToken, *GalleryUser, error) {
	if tokenHash == "" {
		return nil, nil, gorm.ErrRecordNotFound
	}
	var tok GalleryExtensionToken
	if err := db.Where("token_hash = ? AND revoked_at = 0 AND expires_at > ?", tokenHash, now).Take(&tok).Error; err != nil {
		return nil, nil, err
	}
	var user GalleryUser
	if err := db.Where("id = ?", tok.GalleryUserId).Take(&user).Error; err != nil {
		return nil, nil, err
	}
	if user.Banned {
		return nil, nil, ErrGalleryUserBanned
	}
	bannedInClaims, err := IsDiscordBannedInClaims(db, user.DiscordId)
	if err != nil {
		return nil, nil, err
	}
	if bannedInClaims {
		return nil, nil, ErrGalleryUserBanned
	}
	if now-tok.LastUsedAt >= 600 {
		_ = db.Model(&GalleryExtensionToken{}).Where("id = ?", tok.Id).Update("last_used_at", now).Error
		tok.LastUsedAt = now
	}
	return &tok, &user, nil
}

func RevokeGalleryExtensionTokenByID(db *gorm.DB, id, userID int, now int64) error {
	if id <= 0 || userID <= 0 {
		return ErrGalleryExtensionTokenNotFound
	}
	res := db.Model(&GalleryExtensionToken{}).
		Where("id = ? AND gallery_user_id = ? AND revoked_at = 0", id, userID).
		Update("revoked_at", now)
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected == 0 {
		return ErrGalleryExtensionTokenNotFound
	}
	return nil
}

func RevokeAllGalleryExtensionTokens(db *gorm.DB, userID int, now int64) (int64, error) {
	if userID <= 0 {
		return 0, nil
	}
	res := db.Model(&GalleryExtensionToken{}).
		Where("gallery_user_id = ? AND revoked_at = 0", userID).
		Update("revoked_at", now)
	return res.RowsAffected, res.Error
}

func ExistingGalleryArtworkMatches(db *gorm.DB, ownerID int, hashes []string, scope string) ([]GalleryArtworkHashMatch, error) {
	if len(hashes) == 0 {
		return []GalleryArtworkHashMatch{}, nil
	}
	var rows []struct {
		Id                  int    `gorm:"column:id"`
		Sha256              string `gorm:"column:sha256"`
		EffectiveVisibility string `gorm:"column:effective_visibility"`
	}
	q := db.Model(&GalleryArtwork{}).Select("id", "sha256", "effective_visibility")
	if scope == GalleryVisibilityPublic {
		q = q.Where("effective_visibility = ? AND sha256 IN ?", GalleryVisibilityPublic, hashes)
	} else {
		if ownerID <= 0 {
			return []GalleryArtworkHashMatch{}, nil
		}
		q = q.Where("owner_id = ? AND sha256 IN ?", ownerID, hashes)
	}
	if err := q.Order("id desc").Scan(&rows).Error; err != nil {
		return nil, err
	}
	seen := make(map[string]bool, len(rows))
	out := make([]GalleryArtworkHashMatch, 0, len(rows))
	for _, r := range rows {
		if seen[r.Sha256] {
			continue
		}
		seen[r.Sha256] = true
		out = append(out, GalleryArtworkHashMatch{
			Sha256:     r.Sha256,
			ArtworkID:  r.Id,
			Visibility: r.EffectiveVisibility,
		})
	}
	return out, nil
}

func GalleryAuthorsByIDs(db *gorm.DB, userIDs []int) (map[int]GalleryAuthorSummary, error) {
	result := make(map[int]GalleryAuthorSummary, len(userIDs))
	if len(userIDs) == 0 {
		return result, nil
	}
	var users []GalleryUser
	if err := db.Select("id", "discord_id", "username", "display_name", "avatar_hash").Where("id IN ?", userIDs).Find(&users).Error; err != nil {
		return nil, err
	}
	for _, u := range users {
		result[u.Id] = GalleryAuthorSummary{
			Id:          u.Id,
			DiscordId:   u.DiscordId,
			Username:    u.Username,
			DisplayName: u.DisplayName,
			AvatarHash:  u.AvatarHash,
		}
	}
	return result, nil
}

func UserFavoritedArtworkIDs(db *gorm.DB, userID int, artworkIDs []int) (map[int]bool, error) {
	favs := make(map[int]bool)
	if userID <= 0 || len(artworkIDs) == 0 {
		return favs, nil
	}
	var rows []GalleryFavorite
	if err := db.Where("user_id = ? AND artwork_id IN ?", userID, artworkIDs).Find(&rows).Error; err != nil {
		return nil, err
	}
	for _, row := range rows {
		favs[row.ArtworkId] = true
	}
	return favs, nil
}

func MinGalleryArtworkSortOrder(db *gorm.DB) (int, error) {
	type minRow struct {
		MinVal int `gorm:"column:min_val"`
	}
	var row minRow
	if err := db.Model(&GalleryArtwork{}).
		Select("COALESCE(MIN(sort_order), 0) AS min_val").
		Scan(&row).Error; err != nil {
		return 0, err
	}
	return row.MinVal, nil
}

func ListVisibleGalleryCollections(db *gorm.DB, viewerID int) ([]GalleryCollectionSummary, error) {
	var cols []GalleryCollection
	query := db.Model(&GalleryCollection{})
	if viewerID > 0 {
		query = query.Where("visibility = ? OR owner_id = ?", GalleryVisibilityPublic, viewerID)
	} else {
		query = query.Where("visibility = ?", GalleryVisibilityPublic)
	}
	if err := query.Order("sort_order asc, id desc").Find(&cols).Error; err != nil {
		return nil, err
	}
	ownerIDs := make([]int, 0, len(cols))
	seen := make(map[int]bool, len(cols))
	for _, c := range cols {
		if !seen[c.OwnerId] {
			seen[c.OwnerId] = true
			ownerIDs = append(ownerIDs, c.OwnerId)
		}
	}
	authors, err := GalleryAuthorsByIDs(db, ownerIDs)
	if err != nil {
		return nil, err
	}
	summaries := make([]GalleryCollectionSummary, 0, len(cols))
	for _, col := range cols {
		artQuery := db.Model(&GalleryArtwork{}).Where("gallery_id = ?", col.Id)
		if viewerID > 0 {
			artQuery = artQuery.Where("effective_visibility = ? OR owner_id = ?", GalleryVisibilityPublic, viewerID)
		} else {
			artQuery = artQuery.Where("effective_visibility = ?", GalleryVisibilityPublic)
		}
		var cnt int64
		if err := artQuery.Count(&cnt).Error; err != nil {
			return nil, err
		}
		var cover GalleryArtwork
		coverErr := artQuery.Select("id", "is_r18", "effective_visibility", "thumb_key").
			Order("sort_order asc, id desc").Take(&cover).Error
		author := authors[col.OwnerId]
		name := author.DisplayName
		if name == "" {
			name = author.Username
		}
		s := GalleryCollectionSummary{
			GalleryCollection: col,
			Count:             cnt,
			AuthorName:        name,
		}
		if coverErr == nil {
			s.CoverArtID = cover.Id
			s.CoverIsR18 = cover.IsR18
			s.CoverIsPriv = cover.EffectiveVisibility == GalleryVisibilityPrivate
			s.CoverThumbKey = cover.ThumbKey
		}
		summaries = append(summaries, s)
	}
	return summaries, nil
}

func GalleryVisibleArtworkCounts(db *gorm.DB, viewerID int, recentSince int64) (allCount, favCount, recentCount int64, err error) {
	base := func() *gorm.DB {
		q := db.Model(&GalleryArtwork{})
		if viewerID > 0 {
			return q.Where("effective_visibility = ? OR owner_id = ?", GalleryVisibilityPublic, viewerID)
		}
		return q.Where("effective_visibility = ?", GalleryVisibilityPublic)
	}
	if err = base().Count(&allCount).Error; err != nil {
		return
	}
	if err = base().Where("created_at >= ?", recentSince).Count(&recentCount).Error; err != nil {
		return
	}
	if viewerID > 0 {
		err = base().
			Joins("JOIN gallery_favorites ON gallery_favorites.artwork_id = gallery_artworks.id AND gallery_favorites.user_id = ?", viewerID).
			Count(&favCount).Error
	}
	return
}

func BuildVisibleArtworkQuery(db *gorm.DB, viewerID int) *gorm.DB {
	q := db.Model(&GalleryArtwork{})
	if viewerID > 0 {
		return q.Where("gallery_artworks.effective_visibility = ? OR gallery_artworks.owner_id = ?", GalleryVisibilityPublic, viewerID)
	}
	return q.Where("gallery_artworks.effective_visibility = ?", GalleryVisibilityPublic)
}

func ToggleGalleryFavorite(userID, artworkID int) (liked bool, likesCount int, err error) {
	err = DB.Transaction(func(tx *gorm.DB) error {
		var art GalleryArtwork
		if err := lockForUpdate(tx).Where("id = ?", artworkID).Take(&art).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrGalleryArtworkNotFound
			}
			return err
		}
		if !CanViewGalleryArtwork(&art, userID) {
			return ErrGalleryArtworkNotFound
		}
		var fav GalleryFavorite
		findErr := tx.Where("user_id = ? AND artwork_id = ?", userID, artworkID).Take(&fav).Error
		if errors.Is(findErr, gorm.ErrRecordNotFound) {
			if err := tx.Create(&GalleryFavorite{
				UserId:    userID,
				ArtworkId: artworkID,
				CreatedAt: common.GetTimestamp(),
			}).Error; err != nil {
				return err
			}
			liked = true
			likesCount = art.LikesCount + 1
		} else if findErr != nil {
			return findErr
		} else {
			if err := tx.Where("user_id = ? AND artwork_id = ?", userID, artworkID).Delete(&GalleryFavorite{}).Error; err != nil {
				return err
			}
			liked = false
			likesCount = max(0, art.LikesCount-1)
		}
		return tx.Model(&GalleryArtwork{}).Where("id = ?", artworkID).Update("likes_count", likesCount).Error
	})
	return liked, likesCount, err
}

func GalleryCollectionArtworksTotalBytes(tx *gorm.DB, galleryID int, visibilityFilter string) (int64, error) {
	type sumRow struct {
		Total int64 `gorm:"column:total"`
	}
	var row sumRow
	q := tx.Model(&GalleryArtwork{}).
		Select("COALESCE(SUM(size_bytes + thumb_bytes), 0) AS total").
		Where("gallery_id = ?", galleryID)
	if visibilityFilter != "" {
		q = q.Where("effective_visibility = ?", visibilityFilter)
	}
	if err := q.Scan(&row).Error; err != nil {
		return 0, err
	}
	return row.Total, nil
}

func GetGalleryDiscordSyncState(db *gorm.DB, streamID string) (*GalleryDiscordSyncState, error) {
	var st GalleryDiscordSyncState
	err := db.Where("stream_id = ?", streamID).Take(&st).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return &GalleryDiscordSyncState{StreamId: streamID}, nil
	}
	if err != nil {
		return nil, err
	}
	return &st, nil
}

func SaveGalleryDiscordSyncState(db *gorm.DB, st *GalleryDiscordSyncState) error {
	if st == nil || strings.TrimSpace(st.StreamId) == "" {
		return nil
	}
	row := *st
	row.UpdatedAt = common.GetTimestamp()
	return db.Clauses(clause.OnConflict{
		Columns: []clause.Column{{Name: "stream_id"}},
		DoUpdates: clause.AssignmentColumns([]string{
			"backfill_done",
			"backfill_before_id",
			"pending_newest_id",
			"last_message_id",
			"updated_at",
		}),
	}).Create(&row).Error
}
