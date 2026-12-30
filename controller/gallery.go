package controller

import (
	"context"
	"errors"
	"fmt"
	"io"
	"math/rand/v2"
	"mime/multipart"
	"net/http"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/service/gallery"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

var (
	galleryStorageMu   sync.RWMutex
	galleryStorageSig  string
	galleryStorageInst gallery.GalleryStorage
	galleryLimiter     common.InMemoryRateLimiter
)

func init() {
	galleryLimiter.Init(15 * time.Minute)
}

func GetGalleryStorage() (gallery.GalleryStorage, error) {
	cfg := gallery.LoadConfig()
	sig := cfg.StorageSignature()

	galleryStorageMu.RLock()
	if galleryStorageInst != nil && galleryStorageSig == sig {
		inst := galleryStorageInst
		galleryStorageMu.RUnlock()
		return inst, nil
	}
	galleryStorageMu.RUnlock()

	galleryStorageMu.Lock()
	defer galleryStorageMu.Unlock()
	if galleryStorageInst != nil && galleryStorageSig == sig {
		return galleryStorageInst, nil
	}

	next, err := gallery.NewMultiGalleryStorage(cfg.StorageDir, cfg.Mounts)
	if err != nil {
		return nil, err
	}
	galleryStorageInst = next
	galleryStorageSig = sig
	return next, nil
}

// StartGalleryThumbWarmup fills the VPS-local thumbnail cache (full and grid sizes)
// in the background so first-time grid scrolling never waits on object storage.
func StartGalleryThumbWarmup() {
	if !common.IsMasterNode {
		return
	}
	go func() {
		store, err := GetGalleryStorage()
		if err != nil || store.RootDir() == "" {
			return
		}
		var keys []string
		if err := model.DB.Model(&model.GalleryArtwork{}).
			Where("thumb_key <> ?", "").
			Order("id desc").
			Pluck("thumb_key", &keys).Error; err != nil {
			common.SysError(fmt.Sprintf("gallery: thumb warmup query failed: %v", err))
			return
		}
		started := time.Now()
		sem := make(chan struct{}, 3)
		var wg sync.WaitGroup
		var failed atomic.Int64
		for _, key := range keys {
			sem <- struct{}{}
			wg.Go(func() {
				defer func() { <-sem }()
				rc, _, err := gallery.OpenCachedThumb(context.Background(), store, key, gallery.GridThumbMaxEdge)
				if err != nil {
					failed.Add(1)
					return
				}
				_ = rc.Close()
			})
		}
		wg.Wait()
		common.SysLog(fmt.Sprintf("gallery: thumb cache warmed %d thumbnails (%d failed) in %s", len(keys), failed.Load(), time.Since(started).Round(time.Second)))
	}()
}

type GalleryArtworkDTO struct {
	Id                  int                      `json:"id"`
	OwnerId             int                      `json:"owner_id"`
	GalleryId           *int                     `json:"gallery_id"`
	Title               string                   `json:"title"`
	OriginalFilename    string                   `json:"original_filename"`
	SourcePath          string                   `json:"source_path"`
	Visibility          string                   `json:"visibility"`
	EffectiveVisibility string                   `json:"effective_visibility"`
	IsR18               bool                     `json:"is_r18"`
	Width               int                      `json:"width"`
	Height              int                      `json:"height"`
	MimeType            string                   `json:"mime_type"`
	SizeBytes           int64                    `json:"size_bytes"`
	ThumbBytes          int64                    `json:"thumb_bytes"`
	Sha256              string                   `json:"sha256"`
	Model               string                   `json:"model"`
	Steps               *int                     `json:"steps"`
	Scale               *float64                 `json:"scale"`
	CfgRescale          *float64                 `json:"cfg_rescale"`
	Sampler             string                   `json:"sampler"`
	NoiseSchedule       string                   `json:"noise_schedule"`
	Seed                string                   `json:"seed"`
	Artists             []string                 `json:"artists"`
	Prompt              string                   `json:"prompt"`
	Undesired           string                   `json:"undesired"`
	Characters          []model.GalleryCharacter `json:"characters"`
	HasMetadata         bool                     `json:"has_metadata"`
	LikesCount          int                      `json:"likes_count"`
	Liked               bool                     `json:"liked"`
	SortOrder           int                      `json:"sort_order"`
	CreatedAt           int64                    `json:"created_at"`
	UpdatedAt           int64                    `json:"updated_at"`
	AuthorName          string                   `json:"author_name"`
	AuthorAvatarURL     string                   `json:"author_avatar_url"`
	ThumbURL            string                   `json:"thumb_url"`
	FileURL             string                   `json:"file_url"`
	DownloadURL         string                   `json:"download_url"`
	DragURL             string                   `json:"drag_url"`
	CanEdit             bool                     `json:"can_edit"`
}

type GalleryCollectionDTO struct {
	Id          int    `json:"id"`
	OwnerId     int    `json:"owner_id"`
	Name        string `json:"name"`
	Description string `json:"description"`
	Visibility  string `json:"visibility"`
	SortOrder   int    `json:"sort_order"`
	CreatedAt   int64  `json:"created_at"`
	UpdatedAt   int64  `json:"updated_at"`
	Count       int64  `json:"count"`
	CoverURL    string `json:"cover_url"`
	CoverIsR18  bool   `json:"cover_is_r18"`
	AuthorName  string `json:"author_name"`
	Editable    bool   `json:"editable"`
}

func galleryViewer(c *gin.Context) (userID int, isAdmin bool) {
	userID = c.GetInt(galleryUserIDContextKey)
	isAdmin = c.GetBool(galleryIsAdminContextKey)
	return userID, isAdmin
}

func galleryAuthorDisplayName(a model.GalleryAuthorSummary) string {
	if strings.TrimSpace(a.DisplayName) != "" {
		return a.DisplayName
	}
	if strings.TrimSpace(a.Username) != "" {
		return a.Username
	}
	return "user"
}

func toArtworkDTO(a *model.GalleryArtwork, author model.GalleryAuthorSummary, liked bool, viewerID int, isAdmin bool) GalleryArtworkDTO {
	isPrivate := a.EffectiveVisibility == model.GalleryVisibilityPrivate
	thumbURL := gallery.SignMediaURL(a.Id, "thumb", isPrivate)
	fileURL := gallery.SignMediaURL(a.Id, "file", isPrivate)
	if a.UpdatedAt > 0 {
		revSep := "?"
		if strings.Contains(fileURL, "?") {
			revSep = "&"
		}
		fileURL = fmt.Sprintf("%s%sv=%d", fileURL, revSep, a.UpdatedAt)
	}
	downloadSep := "?"
	if strings.Contains(fileURL, "?") {
		downloadSep = "&"
	}
	return GalleryArtworkDTO{
		Id:                  a.Id,
		OwnerId:             a.OwnerId,
		GalleryId:           a.GalleryId,
		Title:               a.Title,
		OriginalFilename:    a.OriginalFilename,
		SourcePath:          a.SourcePath,
		Visibility:          a.Visibility,
		EffectiveVisibility: a.EffectiveVisibility,
		IsR18:               a.IsR18,
		Width:               a.Width,
		Height:              a.Height,
		MimeType:            a.MimeType,
		SizeBytes:           a.SizeBytes,
		ThumbBytes:          a.ThumbBytes,
		Sha256:              a.Sha256,
		Model:               a.Model,
		Steps:               a.Steps,
		Scale:               a.Scale,
		CfgRescale:          a.CfgRescale,
		Sampler:             a.Sampler,
		NoiseSchedule:       a.NoiseSchedule,
		Seed:                a.Seed,
		Artists:             a.GetArtists(),
		Prompt:              a.Prompt,
		Undesired:           a.Undesired,
		Characters:          a.GetCharacters(),
		HasMetadata:         a.HasMetadata,
		LikesCount:          a.LikesCount,
		Liked:               liked,
		SortOrder:           a.SortOrder,
		CreatedAt:           a.CreatedAt,
		UpdatedAt:           a.UpdatedAt,
		AuthorName:          galleryAuthorDisplayName(author),
		AuthorAvatarURL:     DiscordAvatarURL(author.DiscordId, author.AvatarHash),
		ThumbURL:            thumbURL,
		FileURL:             fileURL,
		DownloadURL:         fileURL + downloadSep + "download=1",
		DragURL:             gallery.SignDragFileURL(a.Id, a.OwnerId, a.EffectiveVisibility),
		CanEdit:             viewerID > 0 && (a.OwnerId == viewerID || (isAdmin && !isPrivate)),
	}
}

func splitQueryList(c *gin.Context, key string) []string {
	var out []string
	for _, raw := range c.QueryArray(key) {
		for part := range strings.SplitSeq(raw, ",") {
			trimmed := strings.TrimSpace(part)
			if trimmed != "" && !slices.Contains(out, trimmed) {
				out = append(out, trimmed)
			}
		}
	}
	return out
}

func escapeLikeTerm(s string) string {
	r := strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)
	return r.Replace(strings.ToLower(s))
}

func escapeLikeBang(s string) string {
	r := strings.NewReplacer(`!`, `!!`, `%`, `!%`, `_`, `!_`)
	return r.Replace(strings.ToLower(s))
}

func parseBlockedTagParams(c *gin.Context) []string {
	const (
		maxBlockedTags   = 100
		maxBlockedTagLen = 64
	)
	var out []string
	seen := make(map[string]struct{})
	for _, raw := range c.QueryArray("exclude") {
		trimmed := strings.TrimSpace(raw)
		if trimmed == "" || len([]rune(trimmed)) > maxBlockedTagLen {
			continue
		}
		key := strings.ToLower(trimmed)
		if _, exists := seen[key]; exists {
			continue
		}
		seen[key] = struct{}{}
		out = append(out, trimmed)
		if len(out) >= maxBlockedTags {
			break
		}
	}
	return out
}

func hashSortScore(id int, salt string) uint32 {
	var h uint32 = 2166136261
	key := strconv.Itoa(id) + ":" + salt
	for i := range len(key) {
		h ^= uint32(key[i])
		h *= 16777619
	}
	return h
}

func galleryQuotaError(c *gin.Context, err error) {
	switch {
	case errors.Is(err, model.ErrGalleryPrivateQuotaExceed):
		common.ApiErrorStatus(c, http.StatusInsufficientStorage, common.NewMessage("Private storage quota (1 GB) exceeded"))
	case errors.Is(err, model.ErrGalleryPublicQuotaExceed):
		common.ApiErrorStatus(c, http.StatusInsufficientStorage, common.NewMessage("Shared public storage space is full"))
	case errors.Is(err, model.ErrGalleryDiskFull):
		common.ApiErrorStatus(c, http.StatusInsufficientStorage, common.NewMessage("Server storage disk space is nearly full"))
	case errors.Is(err, model.ErrGalleryNotFound):
		common.ApiErrorStatus(c, http.StatusNotFound, common.NewMessage("Gallery not found"))
	case errors.Is(err, model.ErrGalleryArtworkNotFound):
		common.ApiErrorStatus(c, http.StatusNotFound, common.NewMessage("Artwork not found"))
	case errors.Is(err, model.ErrGalleryForbidden):
		common.ApiErrorStatus(c, http.StatusForbidden, common.NewMessage("Permission denied"))
	default:
		common.ApiError(c, err)
	}
}

// GetGalleryShowcase returns randomized public SFW thumbnail URLs strictly for
// the pre-login mosaic wall, with no prompts, filenames, authors, or R18/private items.
func GetGalleryShowcase(c *gin.Context) {
	ip := publicKeyClientIP(c)
	if !galleryLimiter.Request("gal-showcase:"+ip, 60, 60) {
		common.ApiErrorStatus(c, http.StatusTooManyRequests, common.NewMessage("Too many requests. Please try again later."))
		return
	}
	limit, _ := strconv.Atoi(c.DefaultQuery("limit", "60"))
	if limit <= 0 {
		limit = 60
	}
	if limit > 80 {
		limit = 80
	}
	var rows []struct {
		Id     int `gorm:"column:id"`
		Width  int `gorm:"column:width"`
		Height int `gorm:"column:height"`
	}
	if err := model.DB.Model(&model.GalleryArtwork{}).
		Select("id", "width", "height").
		Where("effective_visibility = ? AND is_r18 = ? AND thumb_key <> ''", model.GalleryVisibilityPublic, false).
		Order("id desc").
		Limit(1000).
		Scan(&rows).Error; err != nil {
		common.ApiError(c, err)
		return
	}
	rand.Shuffle(len(rows), func(i, j int) {
		rows[i], rows[j] = rows[j], rows[i]
	})
	if len(rows) > limit {
		rows = rows[:limit]
	}
	type showcaseItem struct {
		Id       int    `json:"id"`
		ThumbURL string `json:"thumb_url"`
		Width    int    `json:"width"`
		Height   int    `json:"height"`
	}
	items := make([]showcaseItem, 0, len(rows))
	for _, r := range rows {
		items = append(items, showcaseItem{
			Id:       r.Id,
			ThumbURL: gallery.SignShowcaseThumbURL(r.Id),
			Width:    r.Width,
			Height:   r.Height,
		})
	}
	common.ApiSuccess(c, gin.H{"items": items})
}

func GetGalleryQuota(c *gin.Context) {
	viewerID, _ := galleryViewer(c)
	cfg := gallery.LoadConfig()
	usage, err := model.GetGalleryQuotaUsage(model.DB, viewerID)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	var disk gallery.DiskStats
	if cfg.UseLocalDisk() {
		disk = gallery.StatDisk(cfg.StorageDir)
	}
	snap := gallery.BuildQuotaSnapshot(cfg, usage, disk)
	common.ApiSuccess(c, snap)
}

func ListGalleryCollections(c *gin.Context) {
	viewerID, _ := galleryViewer(c)
	recentSince := common.GetTimestamp() - 86400*2
	summaries, err := model.ListVisibleGalleryCollections(model.DB, viewerID)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	allCnt, favCnt, recentCnt, err := model.GalleryVisibleArtworkCounts(model.DB, viewerID, recentSince)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	items := make([]GalleryCollectionDTO, 0, len(summaries))
	for _, s := range summaries {
		coverURL := ""
		if s.CoverArtID > 0 {
			coverURL = gallery.SignMediaURL(s.CoverArtID, "thumb", s.CoverIsPriv)
		}
		items = append(items, GalleryCollectionDTO{
			Id:          s.Id,
			OwnerId:     s.OwnerId,
			Name:        s.Name,
			Description: s.Description,
			Visibility:  s.Visibility,
			SortOrder:   s.SortOrder,
			CreatedAt:   s.CreatedAt,
			UpdatedAt:   s.UpdatedAt,
			Count:       s.Count,
			CoverURL:    coverURL,
			CoverIsR18:  s.CoverIsR18,
			AuthorName:  s.AuthorName,
			Editable:    viewerID > 0 && s.OwnerId == viewerID,
		})
	}
	common.ApiSuccess(c, gin.H{
		"items": items,
		"counts": gin.H{
			"all":    allCnt,
			"fav":    favCnt,
			"recent": recentCnt,
		},
	})
}

func ListGalleryArtists(c *gin.Context) {
	viewerID, _ := galleryViewer(c)
	var rows []model.GalleryArtwork
	if err := model.BuildVisibleArtworkQuery(model.DB, viewerID).
		Select("artists_json").
		Where("artists_json <> '' AND artists_json <> '[]'").
		Order("id desc").
		Limit(1000).
		Find(&rows).Error; err != nil {
		common.ApiError(c, err)
		return
	}
	counts := make(map[string]int)
	for i := range rows {
		for _, a := range rows[i].GetArtists() {
			counts[a]++
		}
	}
	type artistItem struct {
		Name  string `json:"name"`
		Count int    `json:"count"`
	}
	list := make([]artistItem, 0, len(counts))
	for name, cnt := range counts {
		list = append(list, artistItem{Name: name, Count: cnt})
	}
	slices.SortFunc(list, func(a, b artistItem) int {
		if a.Count != b.Count {
			return b.Count - a.Count
		}
		return strings.Compare(a.Name, b.Name)
	})
	if len(list) > 24 {
		list = list[:24]
	}
	common.ApiSuccess(c, list)
}

func ListGalleryArtworks(c *gin.Context) {
	viewerID, isAdmin := galleryViewer(c)
	scope := strings.TrimSpace(c.DefaultQuery("scope", "all"))
	search := strings.TrimSpace(c.Query("q"))
	sortMode := strings.TrimSpace(c.DefaultQuery("sort", "custom"))
	salt := c.DefaultQuery("salt", "nai")
	page, _ := strconv.Atoi(c.DefaultQuery("page", "1"))
	pageSize, _ := strconv.Atoi(c.DefaultQuery("page_size", "60"))
	if page < 1 {
		page = 1
	}
	if pageSize < 1 || pageSize > 120 {
		pageSize = 60
	}

	models := splitQueryList(c, "model")
	ratios := splitQueryList(c, "ratio")
	meta := splitQueryList(c, "meta")
	artists := splitQueryList(c, "artist")
	blockedTags := parseBlockedTagParams(c)

	q := model.BuildVisibleArtworkQuery(model.DB, viewerID)
	switch scope {
	case "", "all":
	case "fav":
		if viewerID <= 0 {
			common.ApiSuccess(c, gin.H{"items": []GalleryArtworkDTO{}, "total": 0, "page": page, "page_size": pageSize})
			return
		}
		q = q.Joins("JOIN gallery_favorites ON gallery_favorites.artwork_id = gallery_artworks.id AND gallery_favorites.user_id = ?", viewerID)
	case "recent":
		q = q.Where("gallery_artworks.created_at >= ?", common.GetTimestamp()-86400*2)
	default:
		gid, err := strconv.Atoi(scope)
		if err != nil || gid <= 0 {
			common.ApiSuccess(c, gin.H{"items": []GalleryArtworkDTO{}, "total": 0, "page": page, "page_size": pageSize})
			return
		}
		col, err := model.GetGalleryCollectionByID(model.DB, gid)
		if err != nil || (col.Visibility == model.GalleryVisibilityPrivate && col.OwnerId != viewerID) {
			common.ApiSuccess(c, gin.H{"items": []GalleryArtworkDTO{}, "total": 0, "page": page, "page_size": pageSize})
			return
		}
		q = q.Where("gallery_artworks.gallery_id = ?", gid)
	}

	if len(models) > 0 {
		q = q.Where("gallery_artworks.model IN ?", models)
	}
	if len(ratios) > 0 {
		clauses := make([]string, 0, len(ratios))
		for _, r := range ratios {
			switch r {
			case "portrait":
				clauses = append(clauses, "gallery_artworks.width < gallery_artworks.height")
			case "landscape":
				clauses = append(clauses, "gallery_artworks.width * 100 > gallery_artworks.height * 108")
			case "square":
				clauses = append(clauses, "ABS(gallery_artworks.width - gallery_artworks.height) * 100 <= gallery_artworks.height * 8")
			case "ultrawide":
				clauses = append(clauses, "gallery_artworks.width * 100 >= gallery_artworks.height * 170")
			}
		}
		if len(clauses) > 0 {
			q = q.Where("(" + strings.Join(clauses, " OR ") + ")")
		}
	}
	for _, m := range meta {
		switch m {
		case "has_artist":
			q = q.Where("gallery_artworks.artists_json <> '' AND gallery_artworks.artists_json <> '[]'")
		case "has_char":
			q = q.Where("gallery_artworks.characters_json <> '' AND gallery_artworks.characters_json <> '[]'")
		case "sfw_only":
			q = q.Where("gallery_artworks.is_r18 = ?", false)
		case "r18_only":
			q = q.Where("gallery_artworks.is_r18 = ?", true)
		}
	}
	if search != "" {
		for term := range strings.FieldsSeq(search) {
			pat := "%" + escapeLikeTerm(term) + "%"
			q = q.Where(
				`(LOWER(gallery_artworks.title) LIKE ? ESCAPE '\' OR LOWER(gallery_artworks.original_filename) LIKE ? ESCAPE '\' OR LOWER(gallery_artworks.model) LIKE ? ESCAPE '\' OR LOWER(gallery_artworks.seed) LIKE ? ESCAPE '\' OR LOWER(gallery_artworks.prompt) LIKE ? ESCAPE '\' OR LOWER(gallery_artworks.undesired) LIKE ? ESCAPE '\' OR LOWER(gallery_artworks.artists_json) LIKE ? ESCAPE '\')`,
				pat, pat, pat, pat, pat, pat, pat,
			)
		}
	}
	for _, tag := range blockedTags {
		pat := "%" + escapeLikeBang(tag) + "%"
		q = q.Where(
			`NOT (LOWER(COALESCE(gallery_artworks.title, '')) LIKE ? ESCAPE '!' OR LOWER(COALESCE(gallery_artworks.prompt, '')) LIKE ? ESCAPE '!' OR LOWER(COALESCE(gallery_artworks.artists_json, '')) LIKE ? ESCAPE '!' OR LOWER(COALESCE(gallery_artworks.characters_json, '')) LIKE ? ESCAPE '!')`,
			pat, pat, pat, pat,
		)
	}

	switch sortMode {
	case "newest":
		q = q.Order("gallery_artworks.created_at desc, gallery_artworks.id desc")
	case "likes":
		q = q.Order("gallery_artworks.likes_count desc, gallery_artworks.id desc")
	case "resolution":
		q = q.Order("(gallery_artworks.width * gallery_artworks.height) desc, gallery_artworks.id desc")
	default:
		q = q.Order("gallery_artworks.sort_order asc, gallery_artworks.id desc")
	}

	var rows []model.GalleryArtwork
	var total int64
	if len(artists) > 0 || sortMode == "random" {
		if err := q.Limit(2000).Find(&rows).Error; err != nil {
			common.ApiError(c, err)
			return
		}
		if len(artists) > 0 {
			lowerNeedles := make([]string, len(artists))
			for i, a := range artists {
				lowerNeedles[i] = strings.ToLower(a)
			}
			filtered := make([]model.GalleryArtwork, 0, len(rows))
			for _, row := range rows {
				itemArtists := row.GetArtists()
				lowerHas := make([]string, len(itemArtists))
				for i, ia := range itemArtists {
					lowerHas[i] = strings.ToLower(ia)
				}
				matched := true
				for _, needle := range lowerNeedles {
					if !slices.Contains(lowerHas, needle) {
						matched = false
						break
					}
				}
				if matched {
					filtered = append(filtered, row)
				}
			}
			rows = filtered
		}
		if sortMode == "random" {
			slices.SortFunc(rows, func(a, b model.GalleryArtwork) int {
				ha, hb := hashSortScore(a.Id, salt), hashSortScore(b.Id, salt)
				if ha < hb {
					return -1
				}
				if ha > hb {
					return 1
				}
				return 0
			})
		}
		total = int64(len(rows))
		start := min((page-1)*pageSize, len(rows))
		end := min(start+pageSize, len(rows))
		rows = rows[start:end]
	} else {
		if err := q.Count(&total).Error; err != nil {
			common.ApiError(c, err)
			return
		}
		if err := q.Offset((page - 1) * pageSize).Limit(pageSize).Find(&rows).Error; err != nil {
			common.ApiError(c, err)
			return
		}
	}

	items, err := hydrateArtworkDTOs(rows, viewerID, isAdmin)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	common.ApiSuccess(c, gin.H{
		"items":     items,
		"total":     total,
		"page":      page,
		"page_size": pageSize,
	})
}

func hydrateArtworkDTOs(rows []model.GalleryArtwork, viewerID int, isAdmin bool) ([]GalleryArtworkDTO, error) {
	authorIDs := make([]int, 0, len(rows))
	artIDs := make([]int, 0, len(rows))
	seen := make(map[int]bool, len(rows))
	for i := range rows {
		artIDs = append(artIDs, rows[i].Id)
		if !seen[rows[i].OwnerId] {
			seen[rows[i].OwnerId] = true
			authorIDs = append(authorIDs, rows[i].OwnerId)
		}
	}
	authors, err := model.GalleryAuthorsByIDs(model.DB, authorIDs)
	if err != nil {
		return nil, err
	}
	favs, err := model.UserFavoritedArtworkIDs(model.DB, viewerID, artIDs)
	if err != nil {
		return nil, err
	}
	items := make([]GalleryArtworkDTO, 0, len(rows))
	for i := range rows {
		items = append(items, toArtworkDTO(&rows[i], authors[rows[i].OwnerId], favs[rows[i].Id], viewerID, isAdmin))
	}
	return items, nil
}

func GetGalleryArtwork(c *gin.Context) {
	viewerID, isAdmin := galleryViewer(c)
	id, err := strconv.Atoi(c.Param("id"))
	if err != nil || id <= 0 {
		common.ApiErrorStatus(c, http.StatusNotFound, common.NewMessage("Artwork not found"))
		return
	}
	art, err := model.GetGalleryArtworkByID(model.DB, id)
	if err != nil || !model.CanViewGalleryArtwork(art, viewerID) {
		common.ApiErrorStatus(c, http.StatusNotFound, common.NewMessage("Artwork not found"))
		return
	}
	items, err := hydrateArtworkDTOs([]model.GalleryArtwork{*art}, viewerID, isAdmin)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	common.ApiSuccess(c, items[0])
}

type galleryCollectionPayload struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	Visibility  string `json:"visibility"`
}

func CreateGalleryCollection(c *gin.Context) {
	userID, _ := galleryViewer(c)
	if !galleryLimiter.Request("gal-mut:"+strconv.Itoa(userID), 120, 60) {
		common.ApiErrorStatus(c, http.StatusTooManyRequests, common.NewMessage("Too many requests. Please try again later."))
		return
	}
	var req galleryCollectionPayload
	if err := common.DecodeJson(c.Request.Body, &req); err != nil {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	name := strings.TrimSpace(req.Name)
	if name == "" || len([]rune(name)) > 40 {
		common.ApiErrorT(c, "Gallery name must be between 1 and 40 characters")
		return
	}
	desc := strings.TrimSpace(req.Description)
	if len([]rune(desc)) > 200 {
		desc = string([]rune(desc)[:200])
	}
	now := common.GetTimestamp()
	col := &model.GalleryCollection{
		OwnerId:     userID,
		Name:        name,
		Description: desc,
		Visibility:  model.NormalizeGalleryVisibility(req.Visibility),
		SortOrder:   0,
		CreatedAt:   now,
		UpdatedAt:   now,
	}
	if err := model.DB.Create(col).Error; err != nil {
		common.ApiError(c, err)
		return
	}
	common.ApiSuccess(c, col)
}

func UpdateGalleryCollection(c *gin.Context) {
	userID, _ := galleryViewer(c)
	id, err := strconv.Atoi(c.Param("id"))
	if err != nil || id <= 0 {
		common.ApiErrorStatus(c, http.StatusNotFound, common.NewMessage("Gallery not found"))
		return
	}
	var req galleryCollectionPayload
	if err := common.DecodeJson(c.Request.Body, &req); err != nil {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	name := strings.TrimSpace(req.Name)
	if name == "" || len([]rune(name)) > 40 {
		common.ApiErrorT(c, "Gallery name must be between 1 and 40 characters")
		return
	}
	desc := strings.TrimSpace(req.Description)
	if len([]rune(desc)) > 200 {
		desc = string([]rune(desc)[:200])
	}
	newVis := model.NormalizeGalleryVisibility(req.Visibility)
	cfg := gallery.LoadConfig()

	var updated *model.GalleryCollection
	txErr := model.DB.Transaction(func(tx *gorm.DB) error {
		if err := model.LockGalleryQuota(tx); err != nil {
			return err
		}
		col, err := model.GetGalleryCollectionByID(tx, id)
		if err != nil {
			return err
		}
		if col.OwnerId != userID {
			if col.Visibility == model.GalleryVisibilityPrivate {
				return model.ErrGalleryNotFound
			}
			return model.ErrGalleryForbidden
		}
		oldVis := col.Visibility
		if oldVis != newVis && newVis == model.GalleryVisibilityPrivate {
			movingBytes, err := model.GalleryCollectionArtworksTotalBytes(tx, col.Id, model.GalleryVisibilityPublic)
			if err != nil {
				return err
			}
			usage, err := model.GetGalleryQuotaUsage(tx, userID)
			if err != nil {
				return err
			}
			if err := gallery.CheckVisibilityChangeQuota(cfg, usage, oldVis, newVis, movingBytes); err != nil {
				return err
			}
		}
		col.Name = name
		col.Description = desc
		col.Visibility = newVis
		col.UpdatedAt = common.GetTimestamp()
		if err := tx.Save(col).Error; err != nil {
			return err
		}
		if oldVis != newVis {
			if newVis == model.GalleryVisibilityPrivate {
				if err := tx.Model(&model.GalleryArtwork{}).
					Where("gallery_id = ?", col.Id).
					Update("effective_visibility", model.GalleryVisibilityPrivate).Error; err != nil {
					return err
				}
			} else {
				// Restore each artwork's effective visibility to its own visibility setting.
				if err := tx.Model(&model.GalleryArtwork{}).
					Where("gallery_id = ? AND visibility = ?", col.Id, model.GalleryVisibilityPublic).
					Update("effective_visibility", model.GalleryVisibilityPublic).Error; err != nil {
					return err
				}
			}
		}
		updated = col
		return nil
	})
	if txErr != nil {
		galleryQuotaError(c, txErr)
		return
	}
	common.ApiSuccess(c, updated)
}

func DeleteGalleryCollection(c *gin.Context) {
	userID, _ := galleryViewer(c)
	id, err := strconv.Atoi(c.Param("id"))
	if err != nil || id <= 0 {
		common.ApiErrorStatus(c, http.StatusNotFound, common.NewMessage("Gallery not found"))
		return
	}
	txErr := model.DB.Transaction(func(tx *gorm.DB) error {
		col, err := model.GetGalleryCollectionByID(tx, id)
		if err != nil {
			return err
		}
		if col.OwnerId != userID {
			if col.Visibility == model.GalleryVisibilityPrivate {
				return model.ErrGalleryNotFound
			}
			return model.ErrGalleryForbidden
		}
		// Preserve each artwork's effective visibility so deleting a private gallery
		// never accidentally exposes private items as public.
		if col.Visibility == model.GalleryVisibilityPrivate {
			if err := tx.Model(&model.GalleryArtwork{}).
				Where("gallery_id = ?", col.Id).
				Updates(map[string]any{
					"gallery_id":           nil,
					"visibility":           model.GalleryVisibilityPrivate,
					"effective_visibility": model.GalleryVisibilityPrivate,
				}).Error; err != nil {
				return err
			}
		} else {
			if err := tx.Model(&model.GalleryArtwork{}).
				Where("gallery_id = ?", col.Id).
				Update("gallery_id", nil).Error; err != nil {
				return err
			}
		}
		return tx.Delete(&model.GalleryCollection{}, col.Id).Error
	})
	if txErr != nil {
		galleryQuotaError(c, txErr)
		return
	}
	common.ApiSuccess(c, gin.H{"deleted": id})
}

type uploadResultItem struct {
	Filename  string             `json:"filename"`
	Status    string             `json:"status"` // created | dup | skipped | quota_exceeded | invalid_file | error
	Message   string             `json:"message,omitempty"`
	Artwork   *GalleryArtworkDTO `json:"artwork,omitempty"`
	GalleryID *int               `json:"gallery_id,omitempty"`
}

func resolveOrCreateUserCollection(tx *gorm.DB, userID int, galleryID *int, autoName, vis string) (*model.GalleryCollection, error) {
	if galleryID != nil && *galleryID > 0 {
		col, err := model.GetGalleryCollectionByID(tx, *galleryID)
		if err != nil {
			return nil, err
		}
		if col.OwnerId != userID {
			if col.Visibility == model.GalleryVisibilityPrivate {
				return nil, model.ErrGalleryNotFound
			}
			return nil, model.ErrGalleryForbidden
		}
		return col, nil
	}
	name := strings.TrimSpace(autoName)
	if name == "" {
		return nil, nil
	}
	if len([]rune(name)) > 40 {
		name = string([]rune(name)[:40])
	}
	var existing model.GalleryCollection
	if err := tx.Where("owner_id = ? AND name = ?", userID, name).Take(&existing).Error; err == nil {
		return &existing, nil
	}
	now := common.GetTimestamp()
	created := &model.GalleryCollection{
		OwnerId:    userID,
		Name:       name,
		Visibility: model.NormalizeGalleryVisibility(vis),
		SortOrder:  0,
		CreatedAt:  now,
		UpdatedAt:  now,
	}
	if err := tx.Create(created).Error; err != nil {
		return nil, err
	}
	return created, nil
}

type saveArtworkParams struct {
	UserID            int
	CollectionOwnerID int
	SharedCollection  bool
	IsAdmin           bool
	Title             string
	Filename          string
	SourcePath        string
	AutoGallery       string
	GalleryID         *int
	Visibility        string
	ForceR18          bool
	RequireMetadata   bool
	RequireNovelAI    bool
	StripMetadata     bool
	Dedup             bool
	DedupPublic       bool
	CheckSourcePath   bool
	CreatedAt         int64
	Data              []byte
}

func resolveArtworkCollection(tx *gorm.DB, p saveArtworkParams) (*model.GalleryCollection, error) {
	if !p.SharedCollection || (p.GalleryID != nil && *p.GalleryID > 0) {
		return resolveOrCreateUserCollection(tx, p.UserID, p.GalleryID, p.AutoGallery, p.Visibility)
	}
	name := strings.TrimSpace(p.AutoGallery)
	if name == "" {
		return nil, nil
	}
	if len([]rune(name)) > 40 {
		name = string([]rune(name)[:40])
	}
	vis := model.NormalizeGalleryVisibility(p.Visibility)
	if vis == model.GalleryVisibilityPublic {
		if existing, err := model.FindPublicGalleryCollectionByName(tx, name); err == nil {
			return existing, nil
		}
	}
	ownerID := p.CollectionOwnerID
	if ownerID <= 0 {
		ownerID = p.UserID
	}
	return resolveOrCreateUserCollection(tx, ownerID, nil, name, vis)
}

func saveGalleryArtwork(cfg gallery.Config, store gallery.GalleryStorage, p saveArtworkParams) uploadResultItem {
	displayName := filepath.Base(strings.ReplaceAll(p.Filename, "\\", "/"))
	if displayName == "." || displayName == "/" || displayName == "" {
		displayName = "artwork.png"
	}
	srcPath := strings.TrimSpace(p.SourcePath)
	if len(srcPath) > 500 {
		srcPath = srcPath[:500]
	}
	if p.CheckSourcePath && srcPath != "" {
		if exists, err := model.HasGalleryArtworkSourcePath(model.DB, srcPath); err == nil && exists {
			return uploadResultItem{Filename: displayName, Status: "dup", Message: "Source already imported"}
		}
	}

	rawBytes := p.Data
	meta := gallery.ParsedMetadata{}
	if p.RequireNovelAI {
		parsed, ok := gallery.ParseStrictNovelAIMetadata(rawBytes, displayName)
		if !ok {
			return uploadResultItem{Filename: displayName, Status: "skipped", Message: "Not a NovelAI metadata image"}
		}
		meta = parsed
	} else if p.StripMetadata {
		rawBytes = gallery.StripPNGMetadata(rawBytes)
		meta.AutoR18Hint = gallery.DetectR18Hint("", displayName)
	} else {
		meta = gallery.ParseImageMetadata(rawBytes, displayName)
	}
	if p.RequireMetadata && !meta.HasMetadata {
		return uploadResultItem{Filename: displayName, Status: "skipped", Message: "Missing image metadata"}
	}

	validated, err := gallery.ValidateAndBuildThumb(cfg, rawBytes)
	if err != nil {
		return uploadResultItem{Filename: displayName, Status: "invalid_file", Message: err.Error()}
	}

	if p.Dedup {
		var dup bool
		if p.DedupPublic {
			dup, err = model.HasPublicGalleryArtworkSha256(model.DB, validated.Sha256)
		} else {
			dup, err = model.HasUserGalleryArtworkSha256(model.DB, p.UserID, validated.Sha256)
		}
		if err == nil && dup {
			return uploadResultItem{Filename: displayName, Status: "dup", Message: "Duplicate image skipped"}
		}
	}

	storedExt := validated.Ext
	storedMime := validated.MimeType
	shouldStrip := p.StripMetadata && !p.RequireNovelAI
	if !shouldStrip && meta.HasMetadata {
		switch validated.Ext {
		case "webp":
			if !gallery.HasStandardNovelAIWebPExif(rawBytes) {
				if washed, washErr := gallery.InjectOfficialNovelAIWebPExif(rawBytes, validated.Width, validated.Height, meta); washErr == nil {
					rawBytes = washed
				}
			}
		case "png":
			if !gallery.HasStandardNovelAIPNGChunks(rawBytes) {
				if washed, washErr := gallery.EncodeOfficialNovelAIPNG(rawBytes, validated.Width, validated.Height, meta); washErr == nil {
					rawBytes = washed
				}
			}
		}
	}

	origKey, err := store.PutOriginal(storedExt, rawBytes)
	if err != nil {
		return uploadResultItem{Filename: displayName, Status: "error", Message: err.Error()}
	}
	thumbKey, err := store.PutThumb(validated.ThumbData)
	if err != nil {
		_ = store.DeleteOriginal(origKey)
		return uploadResultItem{Filename: displayName, Status: "error", Message: err.Error()}
	}

	totalBytes := int64(len(rawBytes)) + int64(len(validated.ThumbData))
	var disk gallery.DiskStats
	if cfg.UseLocalDisk() {
		disk = gallery.StatDisk(cfg.StorageDir)
	}
	title := strings.TrimSpace(p.Title)
	if title == "" {
		title = strings.TrimSuffix(displayName, filepath.Ext(displayName))
	}
	if len([]rune(title)) > 120 {
		title = string([]rune(title)[:120])
	}
	if title == "" {
		title = "Untitled"
	}

	var saved *model.GalleryArtwork
	txErr := model.DB.Transaction(func(tx *gorm.DB) error {
		if err := model.LockGalleryQuota(tx); err != nil {
			return err
		}
		if p.CheckSourcePath && srcPath != "" {
			exists, err := model.HasGalleryArtworkSourcePath(tx, srcPath)
			if err != nil {
				return err
			}
			if exists {
				return errors.New("dup")
			}
		}
		if p.Dedup {
			var dup bool
			var err error
			if p.DedupPublic {
				dup, err = model.HasPublicGalleryArtworkSha256(tx, validated.Sha256)
			} else {
				dup, err = model.HasUserGalleryArtworkSha256(tx, p.UserID, validated.Sha256)
			}
			if err != nil {
				return err
			}
			if dup {
				return errors.New("dup")
			}
		}
		col, err := resolveArtworkCollection(tx, p)
		if err != nil {
			return err
		}
		artVis := model.NormalizeGalleryVisibility(p.Visibility)
		galVis := model.GalleryVisibilityPublic
		var gid *int
		if col != nil {
			galVis = col.Visibility
			idCopy := col.Id
			gid = &idCopy
		}
		effectiveVis := model.ResolveEffectiveVisibility(artVis, galVis)
		usage, err := model.GetGalleryQuotaUsage(tx, p.UserID)
		if err != nil {
			return err
		}
		if err := gallery.CheckUploadQuota(cfg, usage, disk, effectiveVis, totalBytes); err != nil {
			return err
		}
		minOrder, err := model.MinGalleryArtworkSortOrder(tx)
		if err != nil {
			return err
		}
		now := common.GetTimestamp()
		createdAt := now
		if p.CreatedAt > 0 {
			createdAt = p.CreatedAt
		}
		art := &model.GalleryArtwork{
			OwnerId:             p.UserID,
			GalleryId:           gid,
			Title:               title,
			OriginalFilename:    displayName,
			SourcePath:          srcPath,
			Visibility:          artVis,
			EffectiveVisibility: effectiveVis,
			IsR18:               p.ForceR18 || meta.AutoR18Hint,
			Width:               validated.Width,
			Height:              validated.Height,
			MimeType:            storedMime,
			SizeBytes:           int64(len(rawBytes)),
			ThumbBytes:          int64(len(validated.ThumbData)),
			StorageKey:          origKey,
			ThumbKey:            thumbKey,
			Sha256:              validated.Sha256,
			Model:               meta.Model,
			Steps:               meta.Steps,
			Scale:               meta.Scale,
			CfgRescale:          meta.CfgRescale,
			Sampler:             meta.Sampler,
			NoiseSchedule:       meta.NoiseSchedule,
			Seed:                meta.Seed,
			Prompt:              meta.Prompt,
			Undesired:           meta.Undesired,
			HasMetadata:         meta.HasMetadata,
			LikesCount:          0,
			SortOrder:           minOrder - 1,
			CreatedAt:           createdAt,
			UpdatedAt:           now,
		}
		art.SetArtists(meta.Artists)
		art.SetCharacters(meta.Characters)
		if err := tx.Create(art).Error; err != nil {
			return err
		}
		saved = art
		return nil
	})
	if txErr != nil {
		_ = store.DeleteOriginal(origKey)
		_ = store.DeleteThumb(thumbKey)
		switch {
		case txErr.Error() == "dup":
			return uploadResultItem{Filename: displayName, Status: "dup", Message: "Duplicate image skipped"}
		case errors.Is(txErr, model.ErrGalleryPrivateQuotaExceed),
			errors.Is(txErr, model.ErrGalleryPublicQuotaExceed),
			errors.Is(txErr, model.ErrGalleryDiskFull):
			return uploadResultItem{Filename: displayName, Status: "quota_exceeded", Message: txErr.Error()}
		default:
			return uploadResultItem{Filename: displayName, Status: "error", Message: txErr.Error()}
		}
	}

	authors, _ := model.GalleryAuthorsByIDs(model.DB, []int{p.UserID})
	dto := toArtworkDTO(saved, authors[p.UserID], false, p.UserID, p.IsAdmin)
	return uploadResultItem{
		Filename:  displayName,
		Status:    "created",
		Artwork:   &dto,
		GalleryID: saved.GalleryId,
	}
}

func readMultipartFileBounded(fh *multipart.FileHeader, maxBytes int64) ([]byte, error) {
	if fh.Size > maxBytes {
		return nil, gallery.ErrFileTooLarge
	}
	f, err := fh.Open()
	if err != nil {
		return nil, err
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, maxBytes+1))
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > maxBytes {
		return nil, gallery.ErrFileTooLarge
	}
	return data, nil
}

func UploadGalleryArtworks(c *gin.Context) {
	userID, isAdmin := galleryViewer(c)
	if !galleryLimiter.Request("gal-up:"+strconv.Itoa(userID), 120, 60) {
		common.ApiErrorStatus(c, http.StatusTooManyRequests, common.NewMessage("Too many uploads. Please wait a moment."))
		return
	}
	cfg := gallery.LoadConfig()
	store, err := GetGalleryStorage()
	if err != nil {
		common.ApiError(c, err)
		return
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, cfg.MaxArchiveBytes+(4<<20))
	form, err := c.MultipartForm()
	if err != nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid upload payload"))
		return
	}
	files := form.File["files"]
	if len(files) == 0 {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("No image files provided"))
		return
	}
	if len(files) > 50 {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Too many files in a single request (max 50)"))
		return
	}

	var galleryID *int
	if raw := strings.TrimSpace(c.PostForm("gallery_id")); raw != "" {
		if gid, err := strconv.Atoi(raw); err == nil && gid > 0 {
			galleryID = &gid
		}
	}
	vis := model.NormalizeGalleryVisibility(c.PostForm("visibility"))
	forceR18 := c.PostForm("is_r18") == "true" || c.PostForm("is_r18") == "1"
	stripMeta := c.PostForm("strip_metadata") == "true" || c.PostForm("strip_metadata") == "1"
	dedup := c.DefaultPostForm("dedup", "true") != "false"
	autoGallery := strings.TrimSpace(c.PostForm("auto_gallery_name"))
	sourcePath := strings.TrimSpace(c.PostForm("source_path"))
	autoGalleryNames := form.Value["auto_gallery_names"]
	sourcePaths := form.Value["source_paths"]
	isR18List := form.Value["is_r18_list"]

	results := make([]uploadResultItem, 0, len(files))
	for i, fh := range files {
		data, readErr := readMultipartFileBounded(fh, cfg.MaxFileBytes)
		if readErr != nil {
			results = append(results, uploadResultItem{Filename: fh.Filename, Status: "invalid_file", Message: readErr.Error()})
			continue
		}
		itemAutoGallery := autoGallery
		if i < len(autoGalleryNames) {
			itemAutoGallery = strings.TrimSpace(autoGalleryNames[i])
		}
		itemSourcePath := sourcePath
		if i < len(sourcePaths) {
			itemSourcePath = strings.TrimSpace(sourcePaths[i])
		}
		itemForceR18 := forceR18
		if i < len(isR18List) {
			itemForceR18 = isR18List[i] == "true" || isR18List[i] == "1"
		}
		res := saveGalleryArtwork(cfg, store, saveArtworkParams{
			UserID:        userID,
			IsAdmin:       isAdmin,
			Filename:      fh.Filename,
			SourcePath:    itemSourcePath,
			AutoGallery:   itemAutoGallery,
			GalleryID:     galleryID,
			Visibility:    vis,
			ForceR18:      itemForceR18,
			StripMetadata: stripMeta,
			Dedup:         dedup,
			Data:          data,
		})
		results = append(results, res)
	}
	common.ApiSuccess(c, gin.H{"results": results})
}

func UploadGalleryArchive(c *gin.Context) {
	userID, isAdmin := galleryViewer(c)
	if !galleryLimiter.Request("gal-arc:"+strconv.Itoa(userID), 10, 600) {
		common.ApiErrorStatus(c, http.StatusTooManyRequests, common.NewMessage("Too many archive imports. Please wait a moment."))
		return
	}
	cfg := gallery.LoadConfig()
	store, err := GetGalleryStorage()
	if err != nil {
		common.ApiError(c, err)
		return
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, cfg.MaxArchiveBytes+(2<<20))
	fh, err := c.FormFile("archive")
	if err != nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("No archive file provided"))
		return
	}
	archiveBytes, err := readMultipartFileBounded(fh, cfg.MaxArchiveBytes)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Archive exceeds size limit"))
		return
	}
	entries, err := gallery.ExtractArchiveImages(cfg, fh.Filename, archiveBytes)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage(err.Error()))
		return
	}
	var galleryID *int
	if raw := strings.TrimSpace(c.PostForm("gallery_id")); raw != "" {
		if gid, err := strconv.Atoi(raw); err == nil && gid > 0 {
			galleryID = &gid
		}
	}
	vis := model.NormalizeGalleryVisibility(c.PostForm("visibility"))
	forceR18 := c.PostForm("is_r18") == "true" || c.PostForm("is_r18") == "1"
	stripMeta := c.PostForm("strip_metadata") == "true" || c.PostForm("strip_metadata") == "1"
	dedup := c.DefaultPostForm("dedup", "true") != "false"
	autoCreate := c.DefaultPostForm("auto_gallery", "true") != "false"

	results := make([]uploadResultItem, 0, len(entries))
	for _, entry := range entries {
		autoName := ""
		if autoCreate && galleryID == nil {
			autoName = entry.SuggestedGallery
		}
		res := saveGalleryArtwork(cfg, store, saveArtworkParams{
			UserID:        userID,
			IsAdmin:       isAdmin,
			Filename:      entry.Filename,
			SourcePath:    entry.SourcePath,
			AutoGallery:   autoName,
			GalleryID:     galleryID,
			Visibility:    vis,
			ForceR18:      forceR18,
			StripMetadata: stripMeta,
			Dedup:         dedup,
			Data:          entry.Data,
		})
		results = append(results, res)
	}
	common.ApiSuccess(c, gin.H{"results": results})
}

func UpdateGalleryArtwork(c *gin.Context) {
	userID, isAdmin := galleryViewer(c)
	id, err := strconv.Atoi(c.Param("id"))
	if err != nil || id <= 0 {
		common.ApiErrorStatus(c, http.StatusNotFound, common.NewMessage("Artwork not found"))
		return
	}
	var req struct {
		Title      *string `json:"title"`
		GalleryId  *int    `json:"gallery_id"`
		ClearGal   bool    `json:"clear_gallery"`
		Visibility *string `json:"visibility"`
		IsR18      *bool   `json:"is_r18"`
	}
	if err := common.DecodeJson(c.Request.Body, &req); err != nil {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	cfg := gallery.LoadConfig()
	var updated *model.GalleryArtwork
	txErr := model.DB.Transaction(func(tx *gorm.DB) error {
		if err := model.LockGalleryQuota(tx); err != nil {
			return err
		}
		art, err := model.GetGalleryArtworkByID(tx, id)
		if err != nil {
			return err
		}
		isOwner := art.OwnerId == userID
		if !isOwner {
			if art.EffectiveVisibility == model.GalleryVisibilityPrivate {
				return model.ErrGalleryNotFound
			}
			// Admins may only toggle R18 rating on public artworks.
			if !isAdmin || req.Title != nil || req.GalleryId != nil || req.ClearGal || req.Visibility != nil {
				return model.ErrGalleryForbidden
			}
		}
		if req.Title != nil {
			t := strings.TrimSpace(*req.Title)
			if t == "" || len([]rune(t)) > 120 {
				return common.NewMessage("Title must be between 1 and 120 characters")
			}
			art.Title = t
		}
		if req.IsR18 != nil {
			art.IsR18 = *req.IsR18
		}
		oldEff := art.EffectiveVisibility
		newVis := art.Visibility
		if req.Visibility != nil {
			newVis = model.NormalizeGalleryVisibility(*req.Visibility)
		}
		newGalleryID := art.GalleryId
		if req.ClearGal {
			newGalleryID = nil
		} else if req.GalleryId != nil && *req.GalleryId > 0 {
			newGalleryID = req.GalleryId
		}
		galVis := model.GalleryVisibilityPublic
		if newGalleryID != nil {
			col, err := model.GetGalleryCollectionByID(tx, *newGalleryID)
			if err != nil {
				return err
			}
			if col.OwnerId != art.OwnerId {
				return model.ErrGalleryForbidden
			}
			galVis = col.Visibility
		}
		newEff := model.ResolveEffectiveVisibility(newVis, galVis)
		if oldEff != newEff {
			usage, err := model.GetGalleryQuotaUsage(tx, art.OwnerId)
			if err != nil {
				return err
			}
			if err := gallery.CheckVisibilityChangeQuota(cfg, usage, oldEff, newEff, art.TotalBytes()); err != nil {
				return err
			}
		}
		art.GalleryId = newGalleryID
		art.Visibility = newVis
		art.EffectiveVisibility = newEff
		art.UpdatedAt = common.GetTimestamp()
		if err := tx.Save(art).Error; err != nil {
			return err
		}
		updated = art
		return nil
	})
	if txErr != nil {
		galleryQuotaError(c, txErr)
		return
	}
	items, err := hydrateArtworkDTOs([]model.GalleryArtwork{*updated}, userID, isAdmin)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	common.ApiSuccess(c, items[0])
}

func BatchMoveGalleryArtworks(c *gin.Context) {
	userID, _ := galleryViewer(c)
	var req struct {
		IDs       []int `json:"ids"`
		GalleryId *int  `json:"gallery_id"`
	}
	if err := common.DecodeJson(c.Request.Body, &req); err != nil || len(req.IDs) == 0 || len(req.IDs) > 200 {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	cfg := gallery.LoadConfig()
	txErr := model.DB.Transaction(func(tx *gorm.DB) error {
		if err := model.LockGalleryQuota(tx); err != nil {
			return err
		}
		galVis := model.GalleryVisibilityPublic
		var targetID *int
		if req.GalleryId != nil && *req.GalleryId > 0 {
			col, err := model.GetGalleryCollectionByID(tx, *req.GalleryId)
			if err != nil {
				return err
			}
			if col.OwnerId != userID {
				if col.Visibility == model.GalleryVisibilityPrivate {
					return model.ErrGalleryNotFound
				}
				return model.ErrGalleryForbidden
			}
			galVis = col.Visibility
			idCopy := col.Id
			targetID = &idCopy
		}
		var arts []model.GalleryArtwork
		if err := tx.Where("id IN ? AND owner_id = ?", req.IDs, userID).Find(&arts).Error; err != nil {
			return err
		}
		var extraPrivate int64
		for i := range arts {
			newEff := model.ResolveEffectiveVisibility(arts[i].Visibility, galVis)
			if arts[i].EffectiveVisibility == model.GalleryVisibilityPublic && newEff == model.GalleryVisibilityPrivate {
				extraPrivate += arts[i].TotalBytes()
			}
		}
		if extraPrivate > 0 {
			usage, err := model.GetGalleryQuotaUsage(tx, userID)
			if err != nil {
				return err
			}
			if err := gallery.CheckVisibilityChangeQuota(cfg, usage, model.GalleryVisibilityPublic, model.GalleryVisibilityPrivate, extraPrivate); err != nil {
				return err
			}
		}
		now := common.GetTimestamp()
		for i := range arts {
			newEff := model.ResolveEffectiveVisibility(arts[i].Visibility, galVis)
			if err := tx.Model(&model.GalleryArtwork{}).Where("id = ?", arts[i].Id).Updates(map[string]any{
				"gallery_id":           targetID,
				"effective_visibility": newEff,
				"updated_at":           now,
			}).Error; err != nil {
				return err
			}
		}
		return nil
	})
	if txErr != nil {
		galleryQuotaError(c, txErr)
		return
	}
	common.ApiSuccess(c, gin.H{"moved": len(req.IDs)})
}

func BatchDeleteGalleryArtworks(c *gin.Context) {
	userID, isAdmin := galleryViewer(c)
	var req struct {
		IDs []int `json:"ids"`
	}
	if err := common.DecodeJson(c.Request.Body, &req); err != nil || len(req.IDs) == 0 || len(req.IDs) > 200 {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	store, err := GetGalleryStorage()
	if err != nil {
		common.ApiError(c, err)
		return
	}
	var toDelete []model.GalleryArtwork
	txErr := model.DB.Transaction(func(tx *gorm.DB) error {
		var rows []model.GalleryArtwork
		if err := tx.Where("id IN ?", req.IDs).Find(&rows).Error; err != nil {
			return err
		}
		ids := make([]int, 0, len(rows))
		for i := range rows {
			canDelete := rows[i].OwnerId == userID || (isAdmin && rows[i].EffectiveVisibility == model.GalleryVisibilityPublic)
			if !canDelete {
				continue
			}
			ids = append(ids, rows[i].Id)
			toDelete = append(toDelete, rows[i])
		}
		if len(ids) == 0 {
			return nil
		}
		if err := tx.Where("artwork_id IN ?", ids).Delete(&model.GalleryFavorite{}).Error; err != nil {
			return err
		}
		return tx.Where("id IN ?", ids).Delete(&model.GalleryArtwork{}).Error
	})
	if txErr != nil {
		common.ApiError(c, txErr)
		return
	}
	for i := range toDelete {
		if err := store.DeleteOriginal(toDelete[i].StorageKey); err != nil {
			common.SysError(fmt.Sprintf("gallery: failed to remove orig %s: %v", toDelete[i].StorageKey, err))
		}
		if err := store.DeleteThumb(toDelete[i].ThumbKey); err != nil {
			common.SysError(fmt.Sprintf("gallery: failed to remove thumb %s: %v", toDelete[i].ThumbKey, err))
		}
	}
	common.ApiSuccess(c, gin.H{"deleted": len(toDelete)})
}

func ReorderGalleryArtworks(c *gin.Context) {
	userID, isAdmin := galleryViewer(c)
	var req struct {
		IDs []int `json:"ids"`
	}
	if err := common.DecodeJson(c.Request.Body, &req); err != nil || len(req.IDs) == 0 || len(req.IDs) > 500 {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	txErr := model.DB.Transaction(func(tx *gorm.DB) error {
		for idx, id := range req.IDs {
			q := tx.Model(&model.GalleryArtwork{}).Where("id = ?", id)
			if !isAdmin {
				q = q.Where("owner_id = ?", userID)
			}
			if err := q.Update("sort_order", idx).Error; err != nil {
				return err
			}
		}
		return nil
	})
	if txErr != nil {
		common.ApiError(c, txErr)
		return
	}
	common.ApiSuccess(c, gin.H{"ok": true})
}

func ToggleGalleryArtworkFavorite(c *gin.Context) {
	userID, _ := galleryViewer(c)
	id, err := strconv.Atoi(c.Param("id"))
	if err != nil || id <= 0 {
		common.ApiErrorStatus(c, http.StatusNotFound, common.NewMessage("Artwork not found"))
		return
	}
	liked, likesCount, err := model.ToggleGalleryFavorite(userID, id)
	if err != nil {
		galleryQuotaError(c, err)
		return
	}
	common.ApiSuccess(c, gin.H{"liked": liked, "likes_count": likesCount})
}
