package storage

// DiskStats describes total and available bytes on the filesystem containing a storage directory.
type DiskStats struct {
	TotalBytes     uint64 `json:"total_bytes"`
	AvailableBytes uint64 `json:"available_bytes"`
}

// DiskSpaceChecker abstracts filesystem capacity queries for testability.
type DiskSpaceChecker interface {
	Stat(path string) (DiskStats, error)
}

type osDiskSpaceChecker struct{}
