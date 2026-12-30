package controller

import (
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/service/gallery"
	"github.com/gin-gonic/gin"
)

const (
	galleryBotCheckMaxItems    = 200
	galleryBotCheckMaxBodySize = 256 << 10
	galleryBotSourcePrefix     = "discord:"
	discordEpochUnixSec        = int64(1420070400) // 2015-01-01T00:00:00Z
)

func isSafeAvatarHash(s string) bool {
	if s == "" {
		return true
	}
	if len(s) > 128 {
		return false
	}
	for i := range len(s) {
		ch := s[i]
		if !((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') || ch == '_' || ch == '-') {
			return false
		}
	}
	return true
}

func truncateRunes(s string, maxLen int) string {
	s = strings.TrimSpace(s)
	if utf8.RuneCountInString(s) <= maxLen {
		return s
	}
	r := []rune(s)
	return strings.TrimSpace(string(r[:maxLen]))
}

// GalleryBotAuth protects machine-to-machine gallery ingestion endpoints with a
// constant-time Bearer token check against the SHA-256 hash stored in the
// database option GalleryBotTokenHash (fail-closed).
func GalleryBotAuth() gin.HandlerFunc {
	return func(c *gin.Context) {
		expectedHex := gallery.LoadGalleryBotTokenHash()
		expectedSum, hexErr := hex.DecodeString(expectedHex)
		if hexErr != nil || len(expectedSum) != sha256.Size {
			common.ApiErrorStatus(c, http.StatusServiceUnavailable, common.NewMessage("Gallery bot ingest is not configured."))
			c.Abort()
			return
		}
		ip := publicKeyClientIP(c)
		scheme, provided, ok := strings.Cut(strings.TrimSpace(c.GetHeader("Authorization")), " ")
		provided = strings.TrimSpace(provided)
		if !ok || !strings.EqualFold(scheme, "Bearer") || provided == "" {
			if !galleryLimiter.Request("gal-bot-auth-fail:"+ip, 20, 60) {
				common.ApiErrorStatus(c, http.StatusTooManyRequests, common.NewMessage("Too many requests. Please try again later."))
				c.Abort()
				return
			}
			common.SysLog(fmt.Sprintf("gallery bot: rejected unauthorized request (ip %s)", ip))
			common.ApiErrorStatus(c, http.StatusUnauthorized, common.NewMessage("Invalid bot token."))
			c.Abort()
			return
		}
		providedSum := sha256.Sum256([]byte(provided))
		if subtle.ConstantTimeCompare(expectedSum, providedSum[:]) != 1 {
			if !galleryLimiter.Request("gal-bot-auth-fail:"+ip, 20, 60) {
				common.ApiErrorStatus(c, http.StatusTooManyRequests, common.NewMessage("Too many requests. Please try again later."))
				c.Abort()
				return
			}
			common.SysLog(fmt.Sprintf("gallery bot: rejected invalid token (ip %s)", ip))
			common.ApiErrorStatus(c, http.StatusUnauthorized, common.NewMessage("Invalid bot token."))
			c.Abort()
			return
		}
		c.Next()
	}
}

func ingestGalleryBotPayload(cfg gallery.Config, store gallery.GalleryStorage, meta gallery.DiscordIngestMeta, galleryID *int, data []byte) (uploadResultItem, error) {
	sourcePath := strings.TrimSpace(meta.SourcePath)
	if !strings.HasPrefix(sourcePath, galleryBotSourcePrefix) || len(sourcePath) > 500 {
		return uploadResultItem{}, errors.New("Invalid source path")
	}
	discordUserID := strings.TrimSpace(meta.DiscordUserID)
	if !gallery.IsValidDiscordSnowflake(discordUserID) {
		return uploadResultItem{}, errors.New("Invalid Discord user ID")
	}
	avatarHash := strings.TrimSpace(meta.AvatarHash)
	if !isSafeAvatarHash(avatarHash) {
		avatarHash = ""
	}
	username := truncateRunes(meta.Username, 64)
	if username == "" {
		username = "discord_" + discordUserID
	}
	displayName := truncateRunes(meta.DisplayName, 128)
	if displayName == "" {
		displayName = username
	}

	author, err := model.UpsertGalleryAuthorProfile(model.DB, discordUserID, username, displayName, avatarHash)
	if err != nil {
		return uploadResultItem{}, err
	}

	colOwnerID := author.Id
	if rawOwnerDC := strings.TrimSpace(meta.CollectionOwnerDiscordID); gallery.IsValidDiscordSnowflake(rawOwnerDC) {
		var colOwner model.GalleryUser
		if findErr := model.DB.Where("discord_id = ?", rawOwnerDC).Take(&colOwner).Error; findErr == nil {
			colOwnerID = colOwner.Id
		}
	}

	galleryName := truncateRunes(meta.GalleryName, 40)
	vis := model.NormalizeGalleryVisibility(meta.Visibility)

	dedup := true
	dedupPublic := true
	switch strings.ToLower(strings.TrimSpace(meta.DedupScope)) {
	case "owner":
		dedupPublic = false
	case "none":
		dedup = false
	}

	var createdAt int64
	if meta.PostedAtUnix >= discordEpochUnixSec && meta.PostedAtUnix <= common.GetTimestamp()+60 {
		createdAt = meta.PostedAtUnix
	}

	res := saveGalleryArtwork(cfg, store, saveArtworkParams{
		UserID:            author.Id,
		CollectionOwnerID: colOwnerID,
		SharedCollection:  vis == model.GalleryVisibilityPublic && galleryID == nil && galleryName != "",
		IsAdmin:           false,
		Filename:          meta.Filename,
		SourcePath:        sourcePath,
		AutoGallery:       galleryName,
		GalleryID:         galleryID,
		Visibility:        vis,
		ForceR18:          meta.IsR18,
		RequireMetadata:   meta.RequireMetadata,
		Dedup:             dedup,
		DedupPublic:       dedupPublic,
		CheckSourcePath:   true,
		CreatedAt:         createdAt,
		Data:              data,
	})
	return res, nil
}

func CheckGalleryBotSources(c *gin.Context) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, galleryBotCheckMaxBodySize)
	var req struct {
		SourcePaths []string `json:"source_paths"`
	}
	if err := common.DecodeJson(c.Request.Body, &req); err != nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid parameters"))
		return
	}
	if len(req.SourcePaths) == 0 {
		common.ApiSuccess(c, gin.H{"existing": []string{}})
		return
	}
	if len(req.SourcePaths) > galleryBotCheckMaxItems {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Too many source paths (max 200)"))
		return
	}
	filtered := make([]string, 0, len(req.SourcePaths))
	for _, raw := range req.SourcePaths {
		p := strings.TrimSpace(raw)
		if strings.HasPrefix(p, galleryBotSourcePrefix) && len(p) <= 500 {
			filtered = append(filtered, p)
		}
	}
	existing, err := model.ExistingGallerySourcePaths(model.DB, filtered)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	common.ApiSuccess(c, gin.H{"existing": existing})
}

func IngestGalleryBotArtwork(c *gin.Context) {
	if !galleryLimiter.Request("gal-bot-ingest", 300, 60) {
		common.ApiErrorStatus(c, http.StatusTooManyRequests, common.NewMessage("Too many uploads. Please wait a moment."))
		return
	}
	cfg := gallery.LoadConfig()
	store, err := GetGalleryStorage()
	if err != nil {
		common.ApiError(c, err)
		return
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, cfg.MaxFileBytes+(2<<20))
	if err := c.Request.ParseMultipartForm(4 << 20); err != nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid upload payload"))
		return
	}

	sourcePath := strings.TrimSpace(c.PostForm("source_path"))
	if !strings.HasPrefix(sourcePath, galleryBotSourcePrefix) || len(sourcePath) > 500 {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid source path"))
		return
	}
	discordUserID := strings.TrimSpace(c.PostForm("discord_user_id"))
	if !gallery.IsValidDiscordSnowflake(discordUserID) {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid Discord user ID"))
		return
	}

	fh, err := c.FormFile("file")
	if err != nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("No image file provided"))
		return
	}
	data, err := readMultipartFileBounded(fh, cfg.MaxFileBytes)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage(err.Error()))
		return
	}

	var galleryID *int
	if raw := strings.TrimSpace(c.PostForm("gallery_id")); raw != "" {
		if gid, convErr := strconv.Atoi(raw); convErr == nil && gid > 0 {
			galleryID = &gid
		}
	}
	var postedAt int64
	if rawPosted := strings.TrimSpace(c.PostForm("posted_at")); rawPosted != "" {
		if ts, convErr := strconv.ParseInt(rawPosted, 10, 64); convErr == nil {
			postedAt = ts
		}
	}

	rawReqMeta := strings.ToLower(strings.TrimSpace(c.PostForm("require_metadata")))
	requireMetadata := rawReqMeta != "false" && rawReqMeta != "0"

	res, err := ingestGalleryBotPayload(cfg, store, gallery.DiscordIngestMeta{
		SourcePath:               sourcePath,
		Filename:                 fh.Filename,
		DiscordUserID:            discordUserID,
		Username:                 c.PostForm("discord_username"),
		DisplayName:              c.PostForm("discord_display_name"),
		AvatarHash:               c.PostForm("discord_avatar_hash"),
		CollectionOwnerDiscordID: c.PostForm("collection_owner_discord_id"),
		GalleryName:              c.PostForm("gallery_name"),
		Visibility:               c.PostForm("visibility"),
		IsR18:                    c.PostForm("is_r18") == "true" || c.PostForm("is_r18") == "1",
		DedupScope:               c.DefaultPostForm("dedup_scope", "public"),
		RequireMetadata:          requireMetadata,
		PostedAtUnix:             postedAt,
	}, galleryID, data)
	if err != nil {
		if errors.Is(err, model.ErrGalleryUserBanned) {
			common.ApiErrorStatus(c, http.StatusForbidden, common.NewMessage("Author is banned"))
			return
		}
		common.ApiError(c, err)
		return
	}
	if title := truncateRunes(c.PostForm("title"), 120); title != "" && res.Artwork != nil && res.Status == "created" {
		if updateErr := model.DB.Model(&model.GalleryArtwork{}).Where("id = ?", res.Artwork.Id).Update("title", title).Error; updateErr == nil {
			res.Artwork.Title = title
		}
	}
	common.ApiSuccess(c, gin.H{"result": res})
}
