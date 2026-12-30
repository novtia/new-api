package gallery

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/QuantumNous/new-api/common"
)

const (
	DefaultStorageDir         = "./data/gallery"
	DefaultExtensionDir       = "./data/gallery-extension"
	DefaultPrivateQuotaBytes  = int64(1) << 30 // 1 GiB per user (actual usage cap, not pre-allocated)
	DefaultSafetyReserveBytes = int64(2) << 30 // 2 GiB OS/DB safety reserve
	DefaultMaxFileBytes       = int64(20) << 20
	DefaultMaxArchiveBytes    = int64(100) << 20
	DefaultMaxArchiveEntries  = 2000
	DefaultMaxExtractedBytes  = int64(500) << 20
	DefaultMaxImagePixels     = 40_000_000
	DefaultMaxImageEdge       = 8192
	DefaultThumbMaxEdge       = 720
	DefaultSignedURLTTLSec    = int64(600)
	DefaultDragURLTTLSec      = int64(300)
	DefaultS3MaxTotalBytes    = int64(100) << 30
	MaxCompressionRatio       = 100
)

const (
	OptionStorageBackend = "GalleryStorageBackend"
	OptionS3Endpoint     = "GalleryS3Endpoint"
	OptionS3Region       = "GalleryS3Region"
	OptionS3Bucket       = "GalleryS3Bucket"
	OptionS3Prefix       = "GalleryS3Prefix"
	OptionS3AccessKeyId  = "GalleryS3AccessKeyId"
	OptionS3SecretKey    = "GalleryS3SecretKey"
	OptionMaxTotalBytes  = "GalleryMaxTotalBytes"
)

type Config struct {
	StorageBackend     string
	StorageDir         string
	ExtensionDir       string
	S3                 S3Config
	Mounts             []StorageMount
	ActiveMount        *StorageMount
	PrivateQuotaBytes  int64
	MaxTotalBytes      int64
	SafetyReserveBytes int64
	MaxFileBytes       int64
	MaxArchiveBytes    int64
	MaxArchiveEntries  int
	MaxExtractedBytes  int64
	MaxImagePixels     int
	MaxImageEdge       int
}

func (c Config) UseS3() bool {
	return c.ActiveMount != nil && c.ActiveMount.Backend == "s3"
}

func (c Config) UseLocalDisk() bool {
	return c.ActiveMount != nil && c.ActiveMount.Backend == "local"
}

func (c Config) StorageSignature() string {
	return StorageMountsSignature(c.StorageDir, c.Mounts)
}

func optionOrEnv(optionKey, envKey string) string {
	common.OptionMapRWMutex.RLock()
	val := strings.TrimSpace(common.OptionMap[optionKey])
	common.OptionMapRWMutex.RUnlock()
	if val != "" {
		return val
	}
	return strings.TrimSpace(os.Getenv(envKey))
}

func envInt64(key string, fallback int64) int64 {
	raw := strings.TrimSpace(os.Getenv(key))
	if raw == "" {
		return fallback
	}
	v, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || v < 0 {
		return fallback
	}
	return v
}

func LoadConfig() Config {
	dir := strings.TrimSpace(common.GetEnvOrDefaultString("GALLERY_STORAGE_DIR", DefaultStorageDir))
	if dir == "" {
		dir = DefaultStorageDir
	}
	if abs, err := filepath.Abs(dir); err == nil {
		dir = abs
	}
	extDir := strings.TrimSpace(common.GetEnvOrDefaultString("GALLERY_EXTENSION_DIR", DefaultExtensionDir))
	if extDir == "" {
		extDir = DefaultExtensionDir
	}
	if abs, err := filepath.Abs(extDir); err == nil {
		extDir = abs
	}
	privateQuota := envInt64("GALLERY_PRIVATE_QUOTA_BYTES", DefaultPrivateQuotaBytes)
	if privateQuota <= 0 {
		privateQuota = DefaultPrivateQuotaBytes
	}
	maxFile := envInt64("GALLERY_MAX_FILE_BYTES", DefaultMaxFileBytes)
	if maxFile <= 0 {
		maxFile = DefaultMaxFileBytes
	}
	maxArchive := envInt64("GALLERY_MAX_ARCHIVE_BYTES", DefaultMaxArchiveBytes)
	if maxArchive <= 0 {
		maxArchive = DefaultMaxArchiveBytes
	}
	maxEntries := common.GetEnvOrDefault("GALLERY_MAX_ARCHIVE_ENTRIES", DefaultMaxArchiveEntries)
	if maxEntries <= 0 {
		maxEntries = DefaultMaxArchiveEntries
	}
	maxExtracted := envInt64("GALLERY_MAX_ARCHIVE_EXTRACTED_BYTES", DefaultMaxExtractedBytes)
	if maxExtracted <= 0 {
		maxExtracted = DefaultMaxExtractedBytes
	}
	maxPixels := common.GetEnvOrDefault("GALLERY_MAX_IMAGE_PIXELS", DefaultMaxImagePixels)
	if maxPixels <= 0 {
		maxPixels = DefaultMaxImagePixels
	}
	mounts := LoadStorageMounts()
	active := ActiveStorageMount(mounts)
	var s3Cfg S3Config
	backend := ""
	var maxTotal int64
	if active != nil {
		backend = active.Backend
		maxTotal = active.MaxTotalBytes
		if active.Backend == "s3" {
			s3Cfg = active.S3Config()
			if maxTotal <= 0 {
				maxTotal = DefaultS3MaxTotalBytes
			}
		}
	}
	return Config{
		StorageBackend:     backend,
		StorageDir:         dir,
		ExtensionDir:       extDir,
		S3:                 s3Cfg,
		Mounts:             mounts,
		ActiveMount:        active,
		PrivateQuotaBytes:  privateQuota,
		MaxTotalBytes:      maxTotal,
		SafetyReserveBytes: envInt64("GALLERY_SAFETY_RESERVE_BYTES", DefaultSafetyReserveBytes),
		MaxFileBytes:       maxFile,
		MaxArchiveBytes:    maxArchive,
		MaxArchiveEntries:  maxEntries,
		MaxExtractedBytes:  maxExtracted,
		MaxImagePixels:     maxPixels,
		MaxImageEdge:       DefaultMaxImageEdge,
	}
}
