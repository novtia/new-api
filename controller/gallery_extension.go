package controller

import (
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/service/gallery"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

const (
	galleryExtensionTokenPrefix     = "mgext_"
	galleryExtensionTokenRandomByte = 32
	galleryExtensionTokenHexLen     = galleryExtensionTokenRandomByte * 2
	galleryExtensionTokenPrefixLen  = len(galleryExtensionTokenPrefix) + 8
	galleryExtensionTokenTTLSec     = int64(90 * 24 * 60 * 60)
	galleryExtensionMaxActiveTokens = 5
	galleryExtensionCheckMaxItems   = 20
	galleryExtensionCheckMaxBody    = 16 << 10
	galleryExtensionMetaMaxBytes    = 64 << 10
)

type galleryExtensionArtifactMeta struct {
	Filename  string `json:"filename"`
	SizeBytes int64  `json:"size_bytes"`
	Sha256    string `json:"sha256"`
	Signed    *bool  `json:"signed,omitempty"`
}

type galleryExtensionMetaFile struct {
	Version string                                  `json:"version"`
	BuiltAt string                                  `json:"built_at"`
	Targets map[string]galleryExtensionArtifactMeta `json:"targets"`
}

type galleryExtensionTargetDTO struct {
	Available   bool   `json:"available"`
	Filename    string `json:"filename,omitempty"`
	SizeBytes   int64  `json:"size_bytes,omitempty"`
	Sha256      string `json:"sha256,omitempty"`
	Signed      *bool  `json:"signed,omitempty"`
	DownloadURL string `json:"download_url,omitempty"`
}

type galleryExtensionTargetSpec struct {
	filename     string
	downloadName string
	contentType  string
}

var galleryExtensionTargetSpecs = map[string]galleryExtensionTargetSpec{
	"chromium": {
		filename:     "chromium.zip",
		downloadName: "moyan-gallery-extension-chromium.zip",
		contentType:  "application/zip",
	},
	"firefox": {
		filename:     "firefox.xpi",
		downloadName: "moyan-gallery-extension-firefox.xpi",
		contentType:  "application/x-xpinstall",
	},
}

func isLowerOrMixedHex64(s string) bool {
	if len(s) != 64 {
		return false
	}
	for i := range len(s) {
		ch := s[i]
		if !((ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'f') || (ch >= 'A' && ch <= 'F')) {
			return false
		}
	}
	return true
}

func resolveExtensionArtifactPath(extDir, filename string) (string, os.FileInfo, error) {
	if extDir == "" || filename == "" || filepath.Base(filename) != filename {
		return "", nil, os.ErrNotExist
	}
	baseReal, err := filepath.EvalSymlinks(extDir)
	if err != nil {
		return "", nil, err
	}
	candidate := filepath.Join(baseReal, filename)
	realPath, err := filepath.EvalSymlinks(candidate)
	if err != nil {
		return "", nil, err
	}
	rel, err := filepath.Rel(baseReal, realPath)
	if err != nil || rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) || filepath.Dir(rel) != "." {
		return "", nil, os.ErrNotExist
	}
	fi, err := os.Stat(realPath)
	if err != nil {
		return "", nil, err
	}
	if !fi.Mode().IsRegular() {
		return "", nil, os.ErrNotExist
	}
	return realPath, fi, nil
}

func parseDedupScope(raw string) (string, bool) {
	scope := strings.ToLower(strings.TrimSpace(raw))
	if scope == "" || scope == "owner" {
		return "owner", true
	}
	if scope == "public" {
		return "public", true
	}
	return "", false
}

// GalleryExtensionAuth authenticates browser extension API requests solely via
// Authorization: Bearer mgext_<token>. Cookies and query parameters are ignored.
// Note: galleryLimiter is process-local; multi-instance deployments should back
// auth-failure throttling with Redis.
func GalleryExtensionAuth() gin.HandlerFunc {
	return func(c *gin.Context) {
		ip := publicKeyClientIP(c)
		scheme, provided, ok := strings.Cut(strings.TrimSpace(c.GetHeader("Authorization")), " ")
		provided = strings.TrimSpace(provided)
		if !ok || !strings.EqualFold(scheme, "Bearer") ||
			!strings.HasPrefix(provided, galleryExtensionTokenPrefix) ||
			len(provided) != len(galleryExtensionTokenPrefix)+galleryExtensionTokenHexLen {
			if !galleryLimiter.Request("gal-ext-auth-fail:"+ip, 20, 60) {
				common.ApiErrorStatus(c, http.StatusTooManyRequests, common.NewMessage("Too many requests. Please try again later."))
				c.Abort()
				return
			}
			common.SysLog(fmt.Sprintf("gallery ext: rejected missing or malformed bearer token (ip %s)", ip))
			common.ApiErrorStatus(c, http.StatusUnauthorized, common.NewMessage("Invalid extension token."))
			c.Abort()
			return
		}

		// Security relies on 256-bit token entropy + SHA-256 unique index lookup + uniform 401/rate-limit.
		_, user, err := model.GetActiveGalleryExtensionTokenWithUser(model.DB, sha256Hex(provided), common.GetTimestamp())
		if err != nil {
			if errors.Is(err, model.ErrGalleryUserBanned) {
				common.SysLog(fmt.Sprintf("gallery ext: rejected banned account token (ip %s)", ip))
				common.ApiErrorStatus(c, http.StatusForbidden, common.NewMessage("This Discord account has been banned from community services."))
				c.Abort()
				return
			}
			if !errors.Is(err, gorm.ErrRecordNotFound) {
				common.ApiError(c, err)
				c.Abort()
				return
			}
			if !galleryLimiter.Request("gal-ext-auth-fail:"+ip, 20, 60) {
				common.ApiErrorStatus(c, http.StatusTooManyRequests, common.NewMessage("Too many requests. Please try again later."))
				c.Abort()
				return
			}
			common.SysLog(fmt.Sprintf("gallery ext: rejected invalid, expired, or revoked token (ip %s)", ip))
			common.ApiErrorStatus(c, http.StatusUnauthorized, common.NewMessage("Invalid extension token."))
			c.Abort()
			return
		}

		c.Set(galleryUserIDContextKey, user.Id)
		c.Set(galleryDiscordIDContextKey, user.DiscordId)
		c.Set(galleryIsAdminContextKey, isGalleryDiscordAdmin(user.DiscordId))
		c.Set(galleryUserContextKey, user)
		c.Next()
	}
}

func GetGalleryExtensionMeta(c *gin.Context) {
	cfg := gallery.LoadConfig()
	metaPath, _, err := resolveExtensionArtifactPath(cfg.ExtensionDir, "meta.json")
	if err != nil {
		common.ApiSuccess(c, gin.H{
			"available": false,
			"targets":   gin.H{},
		})
		return
	}
	f, err := os.Open(metaPath)
	if err != nil {
		common.ApiSuccess(c, gin.H{
			"available": false,
			"targets":   gin.H{},
		})
		return
	}
	defer f.Close()
	raw, err := io.ReadAll(io.LimitReader(f, galleryExtensionMetaMaxBytes+1))
	if err != nil || len(raw) > galleryExtensionMetaMaxBytes {
		common.ApiSuccess(c, gin.H{
			"available": false,
			"targets":   gin.H{},
		})
		return
	}
	var parsed galleryExtensionMetaFile
	if err := common.Unmarshal(raw, &parsed); err != nil {
		common.ApiSuccess(c, gin.H{
			"available": false,
			"targets":   gin.H{},
		})
		return
	}

	targets := make(map[string]galleryExtensionTargetDTO, len(galleryExtensionTargetSpecs))
	anyAvailable := false
	for key, spec := range galleryExtensionTargetSpecs {
		dto := galleryExtensionTargetDTO{Available: false}
		if entry, exists := parsed.Targets[key]; exists {
			if _, fi, pathErr := resolveExtensionArtifactPath(cfg.ExtensionDir, spec.filename); pathErr == nil {
				size := entry.SizeBytes
				if size <= 0 {
					size = fi.Size()
				}
				dto = galleryExtensionTargetDTO{
					Available:   true,
					Filename:    spec.downloadName,
					SizeBytes:   size,
					Sha256:      entry.Sha256,
					Signed:      entry.Signed,
					DownloadURL: "/api/gallery/extension/download?target=" + key,
				}
				anyAvailable = true
			}
		}
		targets[key] = dto
	}

	common.ApiSuccess(c, gin.H{
		"available": anyAvailable,
		"version":   parsed.Version,
		"built_at":  parsed.BuiltAt,
		"targets":   targets,
		"limits": gin.H{
			"max_file_bytes":   cfg.MaxFileBytes,
			"max_image_pixels": cfg.MaxImagePixels,
			"max_image_edge":   cfg.MaxImageEdge,
		},
	})
}

// DownloadGalleryExtension streams prebuilt extension archives outside the API
// gzip middleware so Content-Length stays exact and zip/xpi files are not re-compressed.
func DownloadGalleryExtension(c *gin.Context) {
	userID, _ := galleryViewer(c)
	if !galleryLimiter.Request("gal-ext-dl:"+strconv.Itoa(userID), 30, 60) {
		common.ApiErrorStatus(c, http.StatusTooManyRequests, common.NewMessage("Too many requests. Please try again later."))
		return
	}
	target := strings.ToLower(strings.TrimSpace(c.Query("target")))
	spec, ok := galleryExtensionTargetSpecs[target]
	if !ok {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid download target"))
		return
	}
	cfg := gallery.LoadConfig()
	filePath, fi, err := resolveExtensionArtifactPath(cfg.ExtensionDir, spec.filename)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusNotFound, common.NewMessage("Extension package not found"))
		return
	}
	f, err := os.Open(filePath)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusNotFound, common.NewMessage("Extension package not found"))
		return
	}
	defer f.Close()

	c.Header("Content-Type", spec.contentType)
	c.Header("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"`, spec.downloadName))
	c.Header("X-Content-Type-Options", "nosniff")
	c.Header("Cache-Control", "no-store")
	http.ServeContent(c.Writer, c.Request, spec.downloadName, fi.ModTime(), f)
}

func ListGalleryExtensionTokens(c *gin.Context) {
	userID, _ := galleryViewer(c)
	tokens, err := model.ListActiveGalleryExtensionTokens(model.DB, userID, common.GetTimestamp())
	if err != nil {
		common.ApiError(c, err)
		return
	}
	common.ApiSuccess(c, gin.H{
		"items":      tokens,
		"max_active": galleryExtensionMaxActiveTokens,
	})
}

func CreateGalleryExtensionToken(c *gin.Context) {
	userID, _ := galleryViewer(c)
	if !galleryLimiter.Request("gal-ext-tok:"+strconv.Itoa(userID), 20, 60) {
		common.ApiErrorStatus(c, http.StatusTooManyRequests, common.NewMessage("Too many requests. Please try again later."))
		return
	}
	var req struct {
		Name string `json:"name"`
	}
	if err := common.DecodeJson(c.Request.Body, &req); err != nil {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	name := strings.TrimSpace(req.Name)
	runeLen := utf8.RuneCountInString(name)
	if runeLen < 1 || runeLen > 64 {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Token name must be between 1 and 64 characters"))
		return
	}
	randHex, ok := randomHexToken(galleryExtensionTokenRandomByte)
	if !ok {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to generate token"))
		return
	}
	plaintext := galleryExtensionTokenPrefix + randHex
	prefix := plaintext[:galleryExtensionTokenPrefixLen]
	tok, err := model.CreateGalleryExtensionToken(
		model.DB,
		userID,
		name,
		prefix,
		sha256Hex(plaintext),
		galleryExtensionTokenTTLSec,
		galleryExtensionMaxActiveTokens,
	)
	if err != nil {
		switch {
		case errors.Is(err, model.ErrGalleryExtensionTokenLimit):
			common.ApiErrorStatus(c, http.StatusConflict, common.NewMessage("Maximum active extension tokens (5) reached"))
		case errors.Is(err, model.ErrGalleryUserBanned):
			common.ApiErrorStatus(c, http.StatusForbidden, common.NewMessage("This Discord account has been banned from community services."))
		default:
			common.ApiError(c, err)
		}
		return
	}
	common.SysLog(fmt.Sprintf("gallery ext: user %d created extension token %d (%s)", userID, tok.Id, prefix))
	common.ApiSuccess(c, gin.H{
		"token": plaintext,
		"item":  tok,
	})
}

func RevokeGalleryExtensionToken(c *gin.Context) {
	userID, _ := galleryViewer(c)
	id, err := strconv.Atoi(c.Param("id"))
	if err != nil || id <= 0 {
		common.ApiErrorStatus(c, http.StatusNotFound, common.NewMessage("Extension token not found"))
		return
	}
	if err := model.RevokeGalleryExtensionTokenByID(model.DB, id, userID, common.GetTimestamp()); err != nil {
		if errors.Is(err, model.ErrGalleryExtensionTokenNotFound) {
			common.ApiErrorStatus(c, http.StatusNotFound, common.NewMessage("Extension token not found"))
			return
		}
		common.ApiError(c, err)
		return
	}
	common.SysLog(fmt.Sprintf("gallery ext: user %d revoked extension token %d", userID, id))
	common.ApiSuccess(c, gin.H{"revoked": id})
}

func RevokeAllGalleryExtensionTokens(c *gin.Context) {
	userID, _ := galleryViewer(c)
	count, err := model.RevokeAllGalleryExtensionTokens(model.DB, userID, common.GetTimestamp())
	if err != nil {
		common.ApiError(c, err)
		return
	}
	common.SysLog(fmt.Sprintf("gallery ext: user %d revoked %d active extension tokens", userID, count))
	common.ApiSuccess(c, gin.H{"revoked": count})
}

func GetGalleryExtensionMe(c *gin.Context) {
	userID, _ := galleryViewer(c)
	var userDTO *GallerySessionDTO
	if raw, exists := c.Get(galleryUserContextKey); exists {
		if u, ok := raw.(*model.GalleryUser); ok {
			userDTO = toGallerySessionDTO(u)
		}
	}
	cfg := gallery.LoadConfig()
	usage, err := model.GetGalleryQuotaUsage(model.DB, userID)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	var disk gallery.DiskStats
	if cfg.UseLocalDisk() {
		disk = gallery.StatDisk(cfg.StorageDir)
	}
	snap := gallery.BuildQuotaSnapshot(cfg, usage, disk)
	scheme := "http"
	if c.Request.TLS != nil || common.SessionCookieSecure {
		scheme = "https"
	}
	siteOrigin := ""
	if normalized, normErr := common.NormalizeOrigin(scheme + "://" + c.Request.Host); normErr == nil {
		siteOrigin = normalized
	}
	common.ApiSuccess(c, gin.H{
		"user":        userDTO,
		"quota":       snap,
		"site_origin": siteOrigin,
		"limits": gin.H{
			"max_file_bytes":   cfg.MaxFileBytes,
			"max_image_pixels": cfg.MaxImagePixels,
			"max_image_edge":   cfg.MaxImageEdge,
		},
	})
}

func ListGalleryExtensionCollections(c *gin.Context) {
	userID, _ := galleryViewer(c)
	var cols []model.GalleryCollection
	if err := model.DB.Select("id", "name", "visibility").
		Where("owner_id = ?", userID).
		Order("sort_order asc, id desc").
		Find(&cols).Error; err != nil {
		common.ApiError(c, err)
		return
	}
	type extCollectionItem struct {
		Id         int    `json:"id"`
		Name       string `json:"name"`
		Visibility string `json:"visibility"`
	}
	items := make([]extCollectionItem, 0, len(cols))
	for _, col := range cols {
		items = append(items, extCollectionItem{
			Id:         col.Id,
			Name:       col.Name,
			Visibility: col.Visibility,
		})
	}
	common.ApiSuccess(c, gin.H{"items": items})
}

func CheckGalleryExtensionHashes(c *gin.Context) {
	userID, _ := galleryViewer(c)
	if !galleryLimiter.Request("gal-ext-chk:"+strconv.Itoa(userID), 180, 60) {
		common.ApiErrorStatus(c, http.StatusTooManyRequests, common.NewMessage("Too many requests. Please try again later."))
		return
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, galleryExtensionCheckMaxBody)
	var req struct {
		Hashes     []string `json:"hashes"`
		DedupScope string   `json:"dedup_scope"`
	}
	if err := common.DecodeJson(c.Request.Body, &req); err != nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid parameters"))
		return
	}
	scope, ok := parseDedupScope(req.DedupScope)
	if !ok {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid dedup scope"))
		return
	}
	if len(req.Hashes) == 0 {
		common.ApiSuccess(c, gin.H{"existing": []model.GalleryArtworkHashMatch{}})
		return
	}
	if len(req.Hashes) > galleryExtensionCheckMaxItems {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Too many hashes (max 20)"))
		return
	}
	normalized := make([]string, 0, len(req.Hashes))
	seen := make(map[string]bool, len(req.Hashes))
	for _, raw := range req.Hashes {
		h := strings.ToLower(strings.TrimSpace(raw))
		if !isLowerOrMixedHex64(h) {
			common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid SHA-256 hash"))
			return
		}
		if seen[h] {
			continue
		}
		seen[h] = true
		normalized = append(normalized, h)
	}
	matches, err := model.ExistingGalleryArtworkMatches(model.DB, userID, normalized, scope)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	common.ApiSuccess(c, gin.H{"existing": matches})
}

func UploadGalleryExtensionArtwork(c *gin.Context) {
	userID, isAdmin := galleryViewer(c)
	if !galleryLimiter.Request("gal-ext-up:"+strconv.Itoa(userID), 120, 60) {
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
	dedupScope, ok := parseDedupScope(c.PostForm("dedup_scope"))
	if !ok {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid dedup scope"))
		return
	}
	var galleryID *int
	if raw := strings.TrimSpace(c.PostForm("gallery_id")); raw != "" {
		gid, convErr := strconv.Atoi(raw)
		if convErr != nil || gid <= 0 {
			common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid gallery ID"))
			return
		}
		col, colErr := model.GetGalleryCollectionByID(model.DB, gid)
		if colErr != nil || col.OwnerId != userID {
			common.ApiErrorStatus(c, http.StatusNotFound, common.NewMessage("Gallery not found"))
			return
		}
		galleryID = &gid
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
	vis := model.NormalizeGalleryVisibility(c.PostForm("visibility"))
	forceR18 := c.PostForm("is_r18") == "true" || c.PostForm("is_r18") == "1"
	dedup := c.DefaultPostForm("dedup", "true") != "false"
	title := truncateRunes(c.PostForm("title"), 120)
	sourcePath := strings.TrimSpace(c.PostForm("source_path"))
	if len(sourcePath) > 500 {
		sourcePath = sourcePath[:500]
	}

	res := saveGalleryArtwork(cfg, store, saveArtworkParams{
		UserID:         userID,
		IsAdmin:        isAdmin,
		Title:          title,
		Filename:       fh.Filename,
		SourcePath:     sourcePath,
		GalleryID:      galleryID,
		Visibility:     vis,
		ForceR18:       forceR18,
		RequireNovelAI: true,
		StripMetadata:  false,
		Dedup:          dedup,
		DedupPublic:    dedupScope == model.GalleryVisibilityPublic,
		Data:           data,
	})
	common.ApiSuccess(c, gin.H{"result": res})
}
