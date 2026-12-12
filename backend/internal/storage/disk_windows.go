//go:build windows

package storage

import (
	"golang.org/x/sys/windows"
)

func (osDiskSpaceChecker) Stat(path string) (DiskStats, error) {
	ptr, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return DiskStats{}, err
	}
	var freeBytesAvail, totalBytes, totalFreeBytes uint64
	if err := windows.GetDiskFreeSpaceEx(ptr, &freeBytesAvail, &totalBytes, &totalFreeBytes); err != nil {
		return DiskStats{}, err
	}
	return DiskStats{
		TotalBytes:     totalBytes,
		AvailableBytes: freeBytesAvail,
	}, nil
}
