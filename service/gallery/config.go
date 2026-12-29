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
	DefaultPrivateQuotaBytes  = int64(1) << 30 // 1 GiB per user (actual usage cap, not pre-allocated)
	DefaultSafetyReserveBytes = int64(2) << 30 // 2 GiB OS/DB safety reserve
	DefaultMaxFileBytes       = int64(20) << 20
	DefaultMaxArchiveBytes    = int64(100) << 20
	DefaultMaxArchiveEntries  = 200
	DefaultMaxExtractedBytes  = int64(500) << 20
	DefaultMaxImagePixels     = 40_000_000
	DefaultMaxImageEdge       = 8192
	DefaultThumbMaxEdge       = 720
	DefaultSignedURLTTLSec    = int64(600)
	MaxCompressionRatio       = 100
)

type Config struct {
	StorageDir         string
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
	return Config{
		StorageDir:         dir,
		PrivateQuotaBytes:  privateQuota,
		MaxTotalBytes:      envInt64("GALLERY_MAX_TOTAL_BYTES", 0),
		SafetyReserveBytes: envInt64("GALLERY_SAFETY_RESERVE_BYTES", DefaultSafetyReserveBytes),
		MaxFileBytes:       maxFile,
		MaxArchiveBytes:    maxArchive,
		MaxArchiveEntries:  maxEntries,
		MaxExtractedBytes:  maxExtracted,
		MaxImagePixels:     maxPixels,
		MaxImageEdge:       DefaultMaxImageEdge,
	}
}
