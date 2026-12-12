//go:build !windows

package storage

import (
	"fmt"
	"os"
	"syscall"
)

// SameFilesystem reports whether staging and library directories reside on the same filesystem.
func (m *Manager) SameFilesystem() (bool, error) {
	sInfo, err := os.Stat(m.StagingDir)
	if err != nil {
		return false, fmt.Errorf("stat staging dir: %w", err)
	}
	lInfo, err := os.Stat(m.LibraryDir)
	if err != nil {
		return false, fmt.Errorf("stat library dir: %w", err)
	}
	sStat, ok1 := sInfo.Sys().(*syscall.Stat_t)
	lStat, ok2 := lInfo.Sys().(*syscall.Stat_t)
	if !ok1 || !ok2 {
		return false, fmt.Errorf("unexpected stat type")
	}
	return sStat.Dev == lStat.Dev, nil
}
