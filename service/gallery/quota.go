package gallery

import (
	"github.com/QuantumNous/new-api/model"
)

type QuotaSnapshot struct {
	PrivateLimitBytes     int64 `json:"private_limit_bytes"`
	PrivateUsedBytes      int64 `json:"private_used_bytes"`
	PrivateRemainingBytes int64 `json:"private_remaining_bytes"`
	TotalPrivateUsedBytes int64 `json:"total_private_used_bytes"`
	PublicUsedBytes       int64 `json:"public_used_bytes"`
	PublicRemainingBytes  int64 `json:"public_remaining_bytes"`
	ReserveBytes          int64 `json:"reserve_bytes"`
	DiskTotalBytes        int64 `json:"disk_total_bytes"`
	DiskFreeBytes         int64 `json:"disk_free_bytes"`
}

func ComputeEffectiveReserve(cfg Config, diskTotal uint64) int64 {
	if diskTotal == 0 {
		return 0
	}
	reserve := cfg.SafetyReserveBytes
	fivePct := int64(diskTotal / 20)
	if fivePct > reserve {
		reserve = fivePct
	}
	return reserve
}

// BuildQuotaSnapshot computes thin-provisioned private caps and remaining shared public space.
// Private capacity is NOT pre-allocated; only actual bytes stored reduce remaining disk space.
func BuildQuotaSnapshot(cfg Config, usage model.GalleryQuotaUsage, disk DiskStats) QuotaSnapshot {
	reserve := ComputeEffectiveReserve(cfg, disk.Total)
	diskFree := int64(disk.Free)
	diskTotal := int64(disk.Total)

	galleryUsed := usage.TotalPrivateUsed + usage.TotalPublicUsed
	effectiveBudget := diskFree + galleryUsed - reserve
	if cfg.MaxTotalBytes > 0 && (disk.Total == 0 || cfg.MaxTotalBytes < effectiveBudget) {
		effectiveBudget = cfg.MaxTotalBytes
	}
	if effectiveBudget < 0 {
		effectiveBudget = 0
	}

	publicRemaining := effectiveBudget - usage.TotalPrivateUsed - usage.TotalPublicUsed
	if disk.Total > 0 {
		freeAfterReserve := max(int64(0), diskFree-reserve)
		publicRemaining = min(publicRemaining, freeAfterReserve)
	}
	if publicRemaining < 0 {
		publicRemaining = 0
	}

	privateRemaining := max(int64(0), cfg.PrivateQuotaBytes-usage.PrivateUsedUser)

	return QuotaSnapshot{
		PrivateLimitBytes:     cfg.PrivateQuotaBytes,
		PrivateUsedBytes:      usage.PrivateUsedUser,
		PrivateRemainingBytes: privateRemaining,
		TotalPrivateUsedBytes: usage.TotalPrivateUsed,
		PublicUsedBytes:       usage.TotalPublicUsed,
		PublicRemainingBytes:  publicRemaining,
		ReserveBytes:          reserve,
		DiskTotalBytes:        diskTotal,
		DiskFreeBytes:         diskFree,
	}
}

func CheckUploadQuota(cfg Config, usage model.GalleryQuotaUsage, disk DiskStats, visibility string, deltaBytes int64) error {
	if deltaBytes <= 0 {
		return nil
	}
	snap := BuildQuotaSnapshot(cfg, usage, disk)
	if disk.Total > 0 && snap.DiskFreeBytes-snap.ReserveBytes < deltaBytes {
		return model.ErrGalleryDiskFull
	}
	if cfg.MaxTotalBytes > 0 && usage.TotalPrivateUsed+usage.TotalPublicUsed+deltaBytes > cfg.MaxTotalBytes {
		if model.NormalizeGalleryVisibility(visibility) == model.GalleryVisibilityPrivate {
			return model.ErrGalleryDiskFull
		}
		return model.ErrGalleryPublicQuotaExceed
	}
	if model.NormalizeGalleryVisibility(visibility) == model.GalleryVisibilityPrivate {
		if usage.PrivateUsedUser+deltaBytes > cfg.PrivateQuotaBytes {
			return model.ErrGalleryPrivateQuotaExceed
		}
		return nil
	}
	if deltaBytes > snap.PublicRemainingBytes {
		return model.ErrGalleryPublicQuotaExceed
	}
	return nil
}

// CheckVisibilityChangeQuota checks quota when moving existing bytes between public and private.
// Moving private -> public always succeeds (net disk delta is 0 and frees private cap).
// Moving public -> private consumes the user's 1 GiB private cap without requiring new disk space.
func CheckVisibilityChangeQuota(cfg Config, usage model.GalleryQuotaUsage, fromVis, toVis string, movingBytes int64) error {
	if movingBytes <= 0 {
		return nil
	}
	from := model.NormalizeGalleryVisibility(fromVis)
	to := model.NormalizeGalleryVisibility(toVis)
	if from == to || to == model.GalleryVisibilityPublic {
		return nil
	}
	if usage.PrivateUsedUser+movingBytes > cfg.PrivateQuotaBytes {
		return model.ErrGalleryPrivateQuotaExceed
	}
	return nil
}
