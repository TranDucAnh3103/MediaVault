//go:build !windows

package storage

import "golang.org/x/sys/unix"

func (osDiskSpaceChecker) Stat(path string) (DiskStats, error) {
	var st unix.Statfs_t
	if err := unix.Statfs(path, &st); err != nil {
		return DiskStats{}, err
	}
	bsize := uint64(st.Bsize)
	return DiskStats{
		TotalBytes:     st.Blocks * bsize,
		AvailableBytes: st.Bavail * bsize,
	}, nil
}
