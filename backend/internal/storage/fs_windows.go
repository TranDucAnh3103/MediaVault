//go:build windows

package storage

import (
	"fmt"
	"path/filepath"
	"strings"
)

// SameFilesystem reports whether staging and library directories share the same Windows volume.
func (m *Manager) SameFilesystem() (bool, error) {
	sAbs, err := filepath.Abs(m.StagingDir)
	if err != nil {
		return false, fmt.Errorf("abs staging dir: %w", err)
	}
	lAbs, err := filepath.Abs(m.LibraryDir)
	if err != nil {
		return false, fmt.Errorf("abs library dir: %w", err)
	}
	return strings.EqualFold(filepath.VolumeName(sAbs), filepath.VolumeName(lAbs)), nil
}
