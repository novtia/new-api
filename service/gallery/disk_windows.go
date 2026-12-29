//go:build windows

package gallery

import (
	"os"
	"syscall"
	"unsafe"
)

type DiskStats struct {
	Total uint64
	Free  uint64
}

func StatDisk(dir string) DiskStats {
	_ = os.MkdirAll(dir, 0o750)
	kernel32 := syscall.NewLazyDLL("kernel32.dll")
	getDiskFreeSpaceEx := kernel32.NewProc("GetDiskFreeSpaceExW")
	pathPtr, err := syscall.UTF16PtrFromString(dir)
	if err != nil {
		return DiskStats{}
	}
	var freeAvail, total, totalFree uint64
	ret, _, _ := getDiskFreeSpaceEx.Call(
		uintptr(unsafe.Pointer(pathPtr)),
		uintptr(unsafe.Pointer(&freeAvail)),
		uintptr(unsafe.Pointer(&total)),
		uintptr(unsafe.Pointer(&totalFree)),
	)
	if ret == 0 {
		return DiskStats{}
	}
	return DiskStats{
		Total: total,
		Free:  freeAvail,
	}
}
