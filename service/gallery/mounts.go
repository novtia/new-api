package gallery

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"slices"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/google/uuid"
)

const (
	OptionStorageMounts = "GalleryStorageMounts"
	LocalMountID        = "local"
	LegacyS3MountID     = "default-s3"
)

type StorageMount struct {
	ID              string `json:"id"`
	Name            string `json:"name"`
	Backend         string `json:"backend"` // "local" | "s3"
	Enabled         bool   `json:"enabled"`
	IsActive        bool   `json:"is_active"`
	Endpoint        string `json:"endpoint,omitempty"`
	Region          string `json:"region,omitempty"`
	Bucket          string `json:"bucket,omitempty"`
	Prefix          string `json:"prefix,omitempty"`
	AccessKeyID     string `json:"access_key_id,omitempty"`
	SecretAccessKey string `json:"secret_access_key,omitempty"`
	MaxTotalBytes   int64  `json:"max_total_bytes"`
	UpdatedAt       int64  `json:"updated_at"`
}

type StorageMountDTO struct {
	ID               string `json:"id"`
	Name             string `json:"name"`
	Backend          string `json:"backend"`
	Enabled          bool   `json:"enabled"`
	IsActive         bool   `json:"is_active"`
	Endpoint         string `json:"endpoint,omitempty"`
	Region           string `json:"region,omitempty"`
	Bucket           string `json:"bucket,omitempty"`
	Prefix           string `json:"prefix,omitempty"`
	AccessKeyID      string `json:"access_key_id,omitempty"`
	SecretConfigured bool   `json:"secret_configured"`
	MaxTotalBytes    int64  `json:"max_total_bytes"`
	UpdatedAt        int64  `json:"updated_at"`
}

func (m StorageMount) ToDTO() StorageMountDTO {
	return StorageMountDTO{
		ID:               m.ID,
		Name:             m.Name,
		Backend:          m.Backend,
		Enabled:          m.Enabled,
		IsActive:         m.IsActive,
		Endpoint:         m.Endpoint,
		Region:           m.Region,
		Bucket:           m.Bucket,
		Prefix:           m.Prefix,
		AccessKeyID:      m.AccessKeyID,
		SecretConfigured: strings.TrimSpace(m.SecretAccessKey) != "",
		MaxTotalBytes:    m.MaxTotalBytes,
		UpdatedAt:        m.UpdatedAt,
	}
}

func (m StorageMount) S3Config() S3Config {
	return S3Config{
		Endpoint:        m.Endpoint,
		Region:          m.Region,
		Bucket:          m.Bucket,
		Prefix:          m.Prefix,
		AccessKeyID:     m.AccessKeyID,
		SecretAccessKey: m.SecretAccessKey,
	}
}

func ToStorageMountDTOs(mounts []StorageMount) []StorageMountDTO {
	out := make([]StorageMountDTO, 0, len(mounts))
	for i := range mounts {
		out = append(out, mounts[i].ToDTO())
	}
	return out
}

func ActiveStorageMount(mounts []StorageMount) *StorageMount {
	for i := range mounts {
		if mounts[i].Enabled && mounts[i].IsActive {
			copyMount := mounts[i]
			return &copyMount
		}
	}
	return nil
}

func ActiveStorageMountID(mounts []StorageMount) string {
	if active := ActiveStorageMount(mounts); active != nil {
		return active.ID
	}
	return ""
}

func defaultLegacyS3Name(bucket, endpoint string) string {
	bucket = strings.TrimSpace(bucket)
	host := ""
	if u, err := url.Parse(strings.TrimSpace(endpoint)); err == nil {
		host = u.Host
	}
	if bucket != "" && host != "" {
		return fmt.Sprintf("%s (%s)", bucket, host)
	}
	if bucket != "" {
		return bucket
	}
	if host != "" {
		return host
	}
	return "S3 Object Storage"
}

func NormalizeStorageMounts(mounts []StorageMount) []StorageMount {
	out := make([]StorageMount, 0, len(mounts)+1)
	seenID := make(map[string]bool, len(mounts))
	activeSeen := false
	hasLocal := false

	for _, m := range mounts {
		m.ID = strings.TrimSpace(m.ID)
		if m.ID == "" {
			m.ID = uuid.NewString()
		}
		if seenID[m.ID] {
			continue
		}
		seenID[m.ID] = true
		m.Backend = strings.ToLower(strings.TrimSpace(m.Backend))
		if m.Backend != "local" && m.Backend != "s3" {
			continue
		}
		if m.Backend == "local" {
			if hasLocal {
				continue
			}
			hasLocal = true
			m.ID = LocalMountID
			m.Endpoint = ""
			m.Region = ""
			m.Bucket = ""
			m.Prefix = ""
			m.AccessKeyID = ""
			m.SecretAccessKey = ""
		} else {
			m.Endpoint = strings.TrimRight(strings.TrimSpace(m.Endpoint), "/")
			m.Region = strings.TrimSpace(m.Region)
			m.Bucket = strings.Trim(strings.TrimSpace(m.Bucket), "/")
			m.Prefix = strings.Trim(strings.TrimSpace(m.Prefix), "/")
			m.AccessKeyID = strings.TrimSpace(m.AccessKeyID)
			m.SecretAccessKey = strings.TrimSpace(m.SecretAccessKey)
		}
		m.Name = strings.TrimSpace(m.Name)
		if m.Name == "" {
			if m.Backend == "local" {
				m.Name = "Local Disk"
			} else {
				m.Name = defaultLegacyS3Name(m.Bucket, m.Endpoint)
			}
		}
		if m.MaxTotalBytes < 0 {
			m.MaxTotalBytes = 0
		}
		if !m.Enabled {
			m.IsActive = false
		} else if m.IsActive {
			if activeSeen {
				m.IsActive = false
			} else {
				activeSeen = true
			}
		}
		out = append(out, m)
	}

	if !hasLocal {
		out = append(out, StorageMount{
			ID:        LocalMountID,
			Name:      "Local Disk",
			Backend:   "local",
			Enabled:   true,
			IsActive:  false,
			UpdatedAt: common.GetTimestamp(),
		})
	}
	return out
}

func hydrateLegacyMounts() []StorageMount {
	backend := strings.ToLower(optionOrEnv(OptionStorageBackend, "GALLERY_STORAGE_BACKEND"))
	endpoint := strings.TrimRight(optionOrEnv(OptionS3Endpoint, "GALLERY_S3_ENDPOINT"), "/")
	region := optionOrEnv(OptionS3Region, "GALLERY_S3_REGION")
	bucket := strings.Trim(optionOrEnv(OptionS3Bucket, "GALLERY_S3_BUCKET"), "/")
	prefix := strings.Trim(optionOrEnv(OptionS3Prefix, "GALLERY_S3_PREFIX"), "/")
	accessKey := optionOrEnv(OptionS3AccessKeyId, "GALLERY_S3_ACCESS_KEY_ID")
	secretKey := optionOrEnv(OptionS3SecretKey, "GALLERY_S3_SECRET_ACCESS_KEY")
	maxTotal := envInt64("GALLERY_MAX_TOTAL_BYTES", 0)
	if rawOpt := optionOrEnv(OptionMaxTotalBytes, ""); rawOpt != "" {
		if parsed, err := parseNonNegInt64(rawOpt); err == nil {
			maxTotal = parsed
		}
	}

	hasS3 := endpoint != "" || bucket != "" || backend == "s3"
	s3Active := backend == "s3" && hasS3

	mounts := make([]StorageMount, 0, 2)
	if hasS3 {
		s3Max := maxTotal
		if s3Max <= 0 {
			s3Max = DefaultS3MaxTotalBytes
		}
		mounts = append(mounts, StorageMount{
			ID:              LegacyS3MountID,
			Name:            defaultLegacyS3Name(bucket, endpoint),
			Backend:         "s3",
			Enabled:         true,
			IsActive:        s3Active,
			Endpoint:        endpoint,
			Region:          region,
			Bucket:          bucket,
			Prefix:          prefix,
			AccessKeyID:     accessKey,
			SecretAccessKey: secretKey,
			MaxTotalBytes:   s3Max,
		})
	}
	localMax := int64(0)
	if !s3Active {
		localMax = maxTotal
	}
	mounts = append(mounts, StorageMount{
		ID:            LocalMountID,
		Name:          "Local Disk",
		Backend:       "local",
		Enabled:       true,
		IsActive:      !s3Active,
		MaxTotalBytes: localMax,
	})
	return NormalizeStorageMounts(mounts)
}

func parseNonNegInt64(raw string) (int64, error) {
	var v int64
	_, err := fmt.Sscanf(strings.TrimSpace(raw), "%d", &v)
	if err != nil || v < 0 {
		return 0, errors.New("invalid non-negative integer")
	}
	return v, nil
}

func LoadStorageMounts() []StorageMount {
	common.OptionMapRWMutex.RLock()
	raw := strings.TrimSpace(common.OptionMap[OptionStorageMounts])
	common.OptionMapRWMutex.RUnlock()
	if raw != "" {
		var parsed []StorageMount
		if err := common.Unmarshal([]byte(raw), &parsed); err == nil {
			return NormalizeStorageMounts(parsed)
		}
	}
	return hydrateLegacyMounts()
}

func MarshalStorageMounts(mounts []StorageMount) (string, error) {
	normalized := NormalizeStorageMounts(mounts)
	encoded, err := common.Marshal(normalized)
	if err != nil {
		return "", err
	}
	return string(encoded), nil
}

func ValidateStorageMount(m StorageMount) error {
	name := strings.TrimSpace(m.Name)
	if name == "" || len([]rune(name)) > 80 {
		return errors.New("storage mount name must be between 1 and 80 characters")
	}
	if m.MaxTotalBytes < 0 {
		return errors.New("storage budget must be non-negative")
	}
	switch strings.ToLower(strings.TrimSpace(m.Backend)) {
	case "local":
		return nil
	case "s3":
		endpoint := strings.TrimSpace(m.Endpoint)
		if endpoint == "" {
			return errors.New("gallery s3 endpoint is required")
		}
		if !strings.HasPrefix(endpoint, "http://") && !strings.HasPrefix(endpoint, "https://") {
			return errors.New("gallery s3 endpoint must start with http:// or https://")
		}
		u, err := url.Parse(strings.TrimRight(endpoint, "/"))
		if err != nil || u.Host == "" {
			return errors.New("invalid gallery s3 endpoint")
		}
		if strings.Trim(strings.TrimSpace(m.Bucket), "/") == "" {
			return errors.New("gallery s3 bucket is required")
		}
		if strings.TrimSpace(m.AccessKeyID) == "" || strings.TrimSpace(m.SecretAccessKey) == "" {
			return errors.New("gallery s3 credentials are required")
		}
		return nil
	default:
		return errors.New("invalid gallery storage backend")
	}
}

func StorageMountsSignature(storageDir string, mounts []StorageMount) string {
	var b strings.Builder
	b.WriteString(storageDir)
	for i := range mounts {
		m := mounts[i]
		b.WriteByte('\x00')
		b.WriteString(m.ID)
		b.WriteByte('\x01')
		b.WriteString(m.Backend)
		b.WriteByte('\x01')
		if m.Enabled {
			b.WriteByte('1')
		} else {
			b.WriteByte('0')
		}
		b.WriteByte('\x01')
		if m.IsActive {
			b.WriteByte('1')
		} else {
			b.WriteByte('0')
		}
		b.WriteByte('\x01')
		b.WriteString(m.Endpoint)
		b.WriteByte('\x01')
		b.WriteString(m.Region)
		b.WriteByte('\x01')
		b.WriteString(m.Bucket)
		b.WriteByte('\x01')
		b.WriteString(m.Prefix)
		b.WriteByte('\x01')
		b.WriteString(m.AccessKeyID)
		b.WriteByte('\x01')
		b.WriteString(m.SecretAccessKey)
	}
	return b.String()
}

type MultiGalleryStorage struct {
	active  GalleryStorage
	readers []GalleryStorage
}

func NewMultiGalleryStorage(storageDir string, mounts []StorageMount) (*MultiGalleryStorage, error) {
	normalized := NormalizeStorageMounts(mounts)
	ordered := make([]StorageMount, 0, len(normalized))
	for i := range normalized {
		if normalized[i].Enabled && normalized[i].IsActive {
			ordered = append(ordered, normalized[i])
		}
	}
	for i := range normalized {
		if normalized[i].Enabled && !normalized[i].IsActive && normalized[i].Backend == "s3" {
			ordered = append(ordered, normalized[i])
		}
	}
	for i := range normalized {
		if normalized[i].Enabled && !normalized[i].IsActive && normalized[i].Backend == "local" {
			ordered = append(ordered, normalized[i])
		}
	}

	readers := make([]GalleryStorage, 0, len(ordered))
	var activeStore GalleryStorage
	var activeErr error
	for _, m := range ordered {
		var store GalleryStorage
		var err error
		if m.Backend == "local" {
			store, err = NewLocalDiskStorage(storageDir)
		} else {
			store, err = NewS3Storage(m.S3Config(), nil)
		}
		if err != nil {
			if m.IsActive {
				activeErr = err
			}
			continue
		}
		readers = append(readers, store)
		if m.IsActive {
			activeStore = store
		}
	}
	if activeErr != nil && activeStore == nil {
		return nil, activeErr
	}
	return &MultiGalleryStorage{
		active:  activeStore,
		readers: readers,
	}, nil
}

func (m *MultiGalleryStorage) RootDir() string {
	for _, r := range m.readers {
		if root := r.RootDir(); root != "" {
			return root
		}
	}
	return ""
}

func (m *MultiGalleryStorage) PutOriginal(ext string, data []byte) (string, error) {
	if m.active == nil {
		return "", ErrNoActiveStore
	}
	return m.active.PutOriginal(ext, data)
}

func (m *MultiGalleryStorage) PutThumb(data []byte) (string, error) {
	if m.active == nil {
		return "", ErrNoActiveStore
	}
	return m.active.PutThumb(data)
}

func isGalleryNotFoundErr(err error) bool {
	return errors.Is(err, ErrObjectNotFound) || errors.Is(err, os.ErrNotExist)
}

func (m *MultiGalleryStorage) OpenOriginal(ctx context.Context, key string) (io.ReadCloser, int64, time.Time, error) {
	var lastErr error
	for _, r := range m.readers {
		rc, size, modTime, err := r.OpenOriginal(ctx, key)
		if err == nil {
			return rc, size, modTime, nil
		}
		if !isGalleryNotFoundErr(err) {
			lastErr = err
		}
	}
	if lastErr != nil {
		return nil, 0, time.Time{}, lastErr
	}
	return nil, 0, time.Time{}, ErrObjectNotFound
}

func (m *MultiGalleryStorage) OpenThumb(ctx context.Context, key string) (io.ReadCloser, int64, time.Time, error) {
	var lastErr error
	for _, r := range m.readers {
		rc, size, modTime, err := r.OpenThumb(ctx, key)
		if err == nil {
			return rc, size, modTime, nil
		}
		if !isGalleryNotFoundErr(err) {
			lastErr = err
		}
	}
	if lastErr != nil {
		return nil, 0, time.Time{}, lastErr
	}
	return nil, 0, time.Time{}, ErrObjectNotFound
}

func (m *MultiGalleryStorage) DeleteOriginal(key string) error {
	var firstErr error
	for _, r := range m.readers {
		if err := r.DeleteOriginal(key); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	return firstErr
}

func (m *MultiGalleryStorage) DeleteThumb(key string) error {
	RemoveCachedThumbs(m.RootDir(), key)
	var firstErr error
	for _, r := range m.readers {
		if err := r.DeleteThumb(key); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	return firstErr
}

func FindStorageMountIndex(mounts []StorageMount, id string) int {
	id = strings.TrimSpace(id)
	return slices.IndexFunc(mounts, func(m StorageMount) bool {
		return m.ID == id
	})
}
