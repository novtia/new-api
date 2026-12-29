package controller

import (
	"net/http"
	"strings"
	"sync"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/service/gallery"
	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
)

var galleryMountsMu sync.Mutex

type galleryStorageMountPayload struct {
	Name          string `json:"name"`
	Backend       string `json:"backend"`
	Enabled       *bool  `json:"enabled"`
	IsActive      *bool  `json:"is_active"`
	Endpoint      string `json:"endpoint"`
	Region        string `json:"region"`
	Bucket        string `json:"bucket"`
	Prefix        string `json:"prefix"`
	AccessKeyID   string `json:"access_key_id"`
	SecretKey     string `json:"secret_key"`
	MaxTotalBytes int64  `json:"max_total_bytes"`
}

func respondGalleryStorageMounts(c *gin.Context, mounts []gallery.StorageMount, extra gin.H) {
	body := gin.H{
		"mounts":          gallery.ToStorageMountDTOs(mounts),
		"active_mount_id": gallery.ActiveStorageMountID(mounts),
	}
	for k, v := range extra {
		body[k] = v
	}
	common.ApiSuccess(c, body)
}

func saveGalleryStorageMounts(mounts []gallery.StorageMount) ([]gallery.StorageMount, error) {
	normalized := gallery.NormalizeStorageMounts(mounts)
	encoded, err := gallery.MarshalStorageMounts(normalized)
	if err != nil {
		return nil, err
	}
	if err := model.UpdateOption(gallery.OptionStorageMounts, encoded); err != nil {
		return nil, err
	}
	return normalized, nil
}

func ListGalleryStorageMounts(c *gin.Context) {
	mounts := gallery.LoadStorageMounts()
	respondGalleryStorageMounts(c, mounts, nil)
}

func CreateGalleryStorageMount(c *gin.Context) {
	var req galleryStorageMountPayload
	if err := common.DecodeJson(c.Request.Body, &req); err != nil {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	backend := strings.ToLower(strings.TrimSpace(req.Backend))
	if backend == "" {
		backend = "s3"
	}
	if backend != "s3" {
		common.ApiErrorT(c, "Only S3-compatible mounts can be added")
		return
	}

	enabled := true
	if req.Enabled != nil {
		enabled = *req.Enabled
	}
	setActive := req.IsActive != nil && *req.IsActive
	if setActive {
		enabled = true
	}

	mount := gallery.StorageMount{
		ID:              uuid.NewString(),
		Name:            strings.TrimSpace(req.Name),
		Backend:         "s3",
		Enabled:         enabled,
		IsActive:        setActive,
		Endpoint:        strings.TrimRight(strings.TrimSpace(req.Endpoint), "/"),
		Region:          strings.TrimSpace(req.Region),
		Bucket:          strings.Trim(strings.TrimSpace(req.Bucket), "/"),
		Prefix:          strings.Trim(strings.TrimSpace(req.Prefix), "/"),
		AccessKeyID:     strings.TrimSpace(req.AccessKeyID),
		SecretAccessKey: strings.TrimSpace(req.SecretKey),
		MaxTotalBytes:   req.MaxTotalBytes,
		UpdatedAt:       common.GetTimestamp(),
	}
	if err := gallery.ValidateStorageMount(mount); err != nil {
		common.ApiError(c, err)
		return
	}

	galleryMountsMu.Lock()
	defer galleryMountsMu.Unlock()

	mounts := gallery.LoadStorageMounts()
	if setActive {
		for i := range mounts {
			mounts[i].IsActive = false
		}
	}
	mounts = append(mounts, mount)
	saved, err := saveGalleryStorageMounts(mounts)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	recordManageAudit(c, "gallery_storage_mount.create", map[string]any{
		"mount_id": mount.ID,
		"backend":  mount.Backend,
	})
	respondGalleryStorageMounts(c, saved, gin.H{"mount": mount.ToDTO()})
}

func UpdateGalleryStorageMount(c *gin.Context) {
	id := strings.TrimSpace(c.Param("id"))
	if id == "" {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid storage mount ID"))
		return
	}
	var req galleryStorageMountPayload
	if err := common.DecodeJson(c.Request.Body, &req); err != nil {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}

	galleryMountsMu.Lock()
	defer galleryMountsMu.Unlock()

	mounts := gallery.LoadStorageMounts()
	idx := gallery.FindStorageMountIndex(mounts, id)
	if idx < 0 {
		common.ApiErrorStatus(c, http.StatusNotFound, common.NewMessage("Storage mount not found"))
		return
	}

	next := mounts[idx]
	if name := strings.TrimSpace(req.Name); name != "" {
		next.Name = name
	}
	next.MaxTotalBytes = req.MaxTotalBytes
	if next.Backend == "s3" {
		next.Endpoint = strings.TrimRight(strings.TrimSpace(req.Endpoint), "/")
		next.Region = strings.TrimSpace(req.Region)
		next.Bucket = strings.Trim(strings.TrimSpace(req.Bucket), "/")
		next.Prefix = strings.Trim(strings.TrimSpace(req.Prefix), "/")
		next.AccessKeyID = strings.TrimSpace(req.AccessKeyID)
		if secret := strings.TrimSpace(req.SecretKey); secret != "" {
			next.SecretAccessKey = secret
		}
	}
	if req.Enabled != nil {
		next.Enabled = *req.Enabled
	}
	if req.IsActive != nil {
		if *req.IsActive {
			next.Enabled = true
			next.IsActive = true
		} else {
			next.IsActive = false
		}
	}
	if !next.Enabled {
		next.IsActive = false
	}
	next.UpdatedAt = common.GetTimestamp()

	if err := gallery.ValidateStorageMount(next); err != nil {
		common.ApiError(c, err)
		return
	}

	if next.IsActive {
		for i := range mounts {
			mounts[i].IsActive = false
		}
	}
	mounts[idx] = next
	saved, err := saveGalleryStorageMounts(mounts)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	recordManageAudit(c, "gallery_storage_mount.update", map[string]any{
		"mount_id": next.ID,
		"backend":  next.Backend,
	})
	respondGalleryStorageMounts(c, saved, gin.H{"mount": next.ToDTO()})
}

func ToggleGalleryStorageMount(c *gin.Context) {
	id := strings.TrimSpace(c.Param("id"))
	var req struct {
		Enabled bool `json:"enabled"`
	}
	if err := common.DecodeJson(c.Request.Body, &req); err != nil {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}

	galleryMountsMu.Lock()
	defer galleryMountsMu.Unlock()

	mounts := gallery.LoadStorageMounts()
	idx := gallery.FindStorageMountIndex(mounts, id)
	if idx < 0 {
		common.ApiErrorStatus(c, http.StatusNotFound, common.NewMessage("Storage mount not found"))
		return
	}
	mounts[idx].Enabled = req.Enabled
	if !req.Enabled {
		mounts[idx].IsActive = false
	}
	mounts[idx].UpdatedAt = common.GetTimestamp()
	saved, err := saveGalleryStorageMounts(mounts)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	recordManageAudit(c, "gallery_storage_mount.toggle", map[string]any{
		"mount_id": id,
		"enabled":  req.Enabled,
	})
	respondGalleryStorageMounts(c, saved, nil)
}

func ActivateGalleryStorageMount(c *gin.Context) {
	id := strings.TrimSpace(c.Param("id"))

	galleryMountsMu.Lock()
	defer galleryMountsMu.Unlock()

	mounts := gallery.LoadStorageMounts()
	idx := gallery.FindStorageMountIndex(mounts, id)
	if idx < 0 {
		common.ApiErrorStatus(c, http.StatusNotFound, common.NewMessage("Storage mount not found"))
		return
	}
	if err := gallery.ValidateStorageMount(mounts[idx]); err != nil {
		common.ApiError(c, err)
		return
	}
	now := common.GetTimestamp()
	for i := range mounts {
		mounts[i].IsActive = i == idx
		if i == idx {
			mounts[i].Enabled = true
			mounts[i].UpdatedAt = now
		}
	}
	saved, err := saveGalleryStorageMounts(mounts)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	recordManageAudit(c, "gallery_storage_mount.activate", map[string]any{
		"mount_id": id,
	})
	respondGalleryStorageMounts(c, saved, nil)
}

func DeleteGalleryStorageMount(c *gin.Context) {
	id := strings.TrimSpace(c.Param("id"))
	if id == gallery.LocalMountID {
		common.ApiErrorT(c, "Built-in local disk mount cannot be deleted")
		return
	}

	galleryMountsMu.Lock()
	defer galleryMountsMu.Unlock()

	mounts := gallery.LoadStorageMounts()
	idx := gallery.FindStorageMountIndex(mounts, id)
	if idx < 0 {
		common.ApiErrorStatus(c, http.StatusNotFound, common.NewMessage("Storage mount not found"))
		return
	}
	next := make([]gallery.StorageMount, 0, len(mounts)-1)
	next = append(next, mounts[:idx]...)
	next = append(next, mounts[idx+1:]...)
	saved, err := saveGalleryStorageMounts(next)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	recordManageAudit(c, "gallery_storage_mount.delete", map[string]any{
		"mount_id": id,
	})
	respondGalleryStorageMounts(c, saved, nil)
}

// TestGalleryStorageConnection checks connectivity and read/write/delete permissions
// against the submitted (or saved) S3-compatible configuration without exposing secrets.
func TestGalleryStorageConnection(c *gin.Context) {
	var req struct {
		MountID     string `json:"mount_id"`
		Endpoint    string `json:"endpoint"`
		Region      string `json:"region"`
		Bucket      string `json:"bucket"`
		Prefix      string `json:"prefix"`
		AccessKeyID string `json:"access_key_id"`
		SecretKey   string `json:"secret_key"`
	}
	if err := common.DecodeJson(c.Request.Body, &req); err != nil {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}

	s3Cfg := gallery.S3Config{
		Endpoint:        strings.TrimSpace(req.Endpoint),
		Region:          strings.TrimSpace(req.Region),
		Bucket:          strings.TrimSpace(req.Bucket),
		Prefix:          strings.TrimSpace(req.Prefix),
		AccessKeyID:     strings.TrimSpace(req.AccessKeyID),
		SecretAccessKey: strings.TrimSpace(req.SecretKey),
	}

	if mountID := strings.TrimSpace(req.MountID); mountID != "" {
		mounts := gallery.LoadStorageMounts()
		idx := gallery.FindStorageMountIndex(mounts, mountID)
		if idx < 0 {
			common.ApiErrorStatus(c, http.StatusNotFound, common.NewMessage("Storage mount not found"))
			return
		}
		saved := mounts[idx]
		if saved.Backend != "s3" {
			common.ApiErrorT(c, "Only S3-compatible mounts support connection tests")
			return
		}
		if s3Cfg.Endpoint == "" {
			s3Cfg.Endpoint = saved.Endpoint
		}
		if s3Cfg.Region == "" {
			s3Cfg.Region = saved.Region
		}
		if s3Cfg.Bucket == "" {
			s3Cfg.Bucket = saved.Bucket
		}
		if req.Prefix == "" && req.Endpoint == "" {
			s3Cfg.Prefix = saved.Prefix
		}
		if s3Cfg.AccessKeyID == "" {
			s3Cfg.AccessKeyID = saved.AccessKeyID
		}
		if s3Cfg.SecretAccessKey == "" {
			s3Cfg.SecretAccessKey = saved.SecretAccessKey
		}
	} else if s3Cfg.SecretAccessKey == "" {
		s3Cfg.SecretAccessKey = gallery.LoadConfig().S3.SecretAccessKey
	}

	store, err := gallery.NewS3Storage(s3Cfg, nil)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	if err := store.TestConnection(c.Request.Context()); err != nil {
		common.ApiError(c, err)
		return
	}
	common.ApiSuccess(c, gin.H{"ok": true})
}
