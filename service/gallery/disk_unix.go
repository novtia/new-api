//go:build !windows

package gallery

import (
	"os"

	"golang.org/x/sys/unix"
)

type DiskStats struct {
	Total uint64
	Free  uint64
}

func StatDisk(dir string) DiskStats {
	_ = os.MkdirAll(dir, 0o750)
	var stat unix.Statfs_t
	if err := unix.Statfs(dir, &stat); err != nil {
		return DiskStats{}
	}
	bsize := uint64(stat.Bsize)
	return DiskStats{
		Total: uint64(stat.Blocks) * bsize,
		Free:  uint64(stat.Bavail) * bsize,
	}
}
