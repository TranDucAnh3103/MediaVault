package storage

import (
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

var (
	ErrInvalidStorageKey   = errors.New("invalid storage key")
	ErrPathEscape          = errors.New("path escapes storage root")
	ErrSymlinkNotAllowed   = errors.New("symlink is not allowed inside storage root")
	ErrInsufficientStorage = errors.New("insufficient disk space")
	ErrQuotaExceeded       = fmt.Errorf("%w: media vault storage quota exceeded", ErrInsufficientStorage)
	ErrTargetAlreadyExists = errors.New("target library file already exists")
)

// Options configures a storage Manager.
type Options struct {
	DataRoot       string
	LibraryDir     string
	ComicsDir      string
	ImagesDir      string
	StagingDir     string
	ThumbnailsDir  string
	BackupsDir     string
	MinFreePercent float64
	MinFreeBytes   uint64
	QuotaBytes     uint64
	DiskChecker    DiskSpaceChecker
}

// VaultUsage breaks down disk usage isolated to MediaVault's own directories.
type VaultUsage struct {
	LibraryBytes    uint64 `json:"library_bytes"`
	ComicsBytes     uint64 `json:"comics_bytes"`
	ImagesBytes     uint64 `json:"images_bytes"`
	StagingBytes    uint64 `json:"staging_bytes"`
	ThumbnailsBytes uint64 `json:"thumbnails_bytes"`
	TotalBytes      uint64 `json:"total_bytes"`
}

// Manager safely manages MediaVault directories, key resolution, capacity checks, and atomic finalization.
type Manager struct {
	DataRoot       string
	LibraryDir     string
	ComicsDir      string
	ImagesDir      string
	StagingDir     string
	ThumbnailsDir  string
	BackupsDir     string
	MinFreePercent float64
	MinFreeBytes   uint64
	quotaBytes     atomic.Uint64
	diskChecker    DiskSpaceChecker

	usageMu       sync.Mutex
	cachedUsage   VaultUsage
	cachedUsageAt time.Time
	hasUsageCache bool
}

// NewManager creates a Manager with the provided storage options.
func NewManager(opts Options) (*Manager, error) {
	if strings.TrimSpace(opts.DataRoot) == "" {
		return nil, errors.New("data root is required")
	}
	root := filepath.Clean(opts.DataRoot)
	lib := opts.LibraryDir
	if lib == "" {
		lib = filepath.Join(root, "library")
	}
	comicsDir := opts.ComicsDir
	if comicsDir == "" {
		comicsDir = filepath.Join(root, "comics")
	}
	imagesDir := opts.ImagesDir
	if imagesDir == "" {
		imagesDir = filepath.Join(root, "images")
	}
	stg := opts.StagingDir
	if stg == "" {
		stg = filepath.Join(root, "staging")
	}
	thumbs := opts.ThumbnailsDir
	if thumbs == "" {
		thumbs = filepath.Join(root, "thumbnails")
	}
	backups := opts.BackupsDir
	if backups == "" {
		backups = filepath.Join(root, "backups")
	}
	checker := opts.DiskChecker
	if checker == nil {
		checker = osDiskSpaceChecker{}
	}

	mgr := &Manager{
		DataRoot:       filepath.Clean(root),
		LibraryDir:     filepath.Clean(lib),
		ComicsDir:      filepath.Clean(comicsDir),
		ImagesDir:      filepath.Clean(imagesDir),
		StagingDir:     filepath.Clean(stg),
		ThumbnailsDir:  filepath.Clean(thumbs),
		BackupsDir:     filepath.Clean(backups),
		MinFreePercent: opts.MinFreePercent,
		MinFreeBytes:   opts.MinFreeBytes,
		diskChecker:    checker,
	}
	mgr.quotaBytes.Store(opts.QuotaBytes)
	return mgr, nil
}

// Init creates required storage directories and validates they are non-symlink directories.
func (m *Manager) Init() error {
	dirs := []string{
		m.DataRoot,
		m.LibraryDir,
		m.ComicsDir,
		m.ImagesDir,
		m.StagingDir,
		m.ThumbnailsDir,
		m.BackupsDir,
	}
	for _, d := range dirs {
		if err := os.MkdirAll(d, 0o750); err != nil {
			return fmt.Errorf("create storage dir %q: %w", d, err)
		}
		info, err := os.Lstat(d)
		if err != nil {
			return fmt.Errorf("stat storage dir %q: %w", d, err)
		}
		if info.Mode()&os.ModeSymlink != 0 {
			return fmt.Errorf("%w: %s", ErrSymlinkNotAllowed, d)
		}
		if !info.IsDir() {
			return fmt.Errorf("storage path %q is not a directory", d)
		}
	}
	return nil
}

// NewStagingKey builds a server-generated staging storage key for uploadID.
func (m *Manager) NewStagingKey(uploadID string) (string, error) {
	if !IsValidOpaqueID(uploadID) {
		return "", ErrInvalidStorageKey
	}
	return "staging/" + uploadID + ".part", nil
}

// NewLibraryKey builds a sharded server-generated library storage key for mediaID and original filename.
func (m *Manager) NewLibraryKey(mediaID, originalFilename string) (string, error) {
	if !IsValidOpaqueID(mediaID) {
		return "", ErrInvalidStorageKey
	}
	ext := SanitizeExtension(originalFilename)
	return fmt.Sprintf("library/%s/%s/%s%s", mediaID[0:2], mediaID[2:4], mediaID, ext), nil
}

// ResolveStagingPath resolves a staging storage key to an absolute path strictly contained in StagingDir.
func (m *Manager) ResolveStagingPath(key string) (string, error) {
	return resolveUnderRoot(m.StagingDir, "staging/", key)
}

// ResolveLibraryPath resolves a library storage key to an absolute path strictly contained in LibraryDir.
func (m *Manager) ResolveLibraryPath(key string) (string, error) {
	return resolveUnderRoot(m.LibraryDir, "library/", key)
}

// NewThumbnailKey builds a sharded server-generated thumbnail key (.webp or .jpg).
func (m *Manager) NewThumbnailKey(mediaID, ext string) (string, error) {
	if !IsValidOpaqueID(mediaID) {
		return "", ErrInvalidStorageKey
	}
	if ext != ".webp" && ext != ".jpg" {
		return "", ErrInvalidStorageKey
	}
	return fmt.Sprintf("thumbnails/%s/%s/%s%s", mediaID[0:2], mediaID[2:4], mediaID, ext), nil
}

// NewThumbnailTempKey builds a sharded temporary thumbnail key inside ThumbnailsDir.
func (m *Manager) NewThumbnailTempKey(mediaID, ext string) (string, error) {
	if !IsValidOpaqueID(mediaID) {
		return "", ErrInvalidStorageKey
	}
	if ext != ".webp" && ext != ".jpg" {
		return "", ErrInvalidStorageKey
	}
	return fmt.Sprintf("thumbnails/%s/%s/%s.tmp%s", mediaID[0:2], mediaID[2:4], mediaID, ext), nil
}

// ResolveThumbnailPath resolves a thumbnail storage key strictly under ThumbnailsDir.
func (m *Manager) ResolveThumbnailPath(key string) (string, error) {
	return resolveUnderRoot(m.ThumbnailsDir, "thumbnails/", key)
}

// EnsureThumbnailParentDir creates the sharded parent directory for a thumbnail key and returns the resolved path.
func (m *Manager) EnsureThumbnailParentDir(key string) (string, error) {
	abs, err := m.ResolveThumbnailPath(key)
	if err != nil {
		return "", err
	}
	if err := os.MkdirAll(filepath.Dir(abs), 0o750); err != nil {
		return "", fmt.Errorf("create thumbnail shard dir: %w", err)
	}
	return m.ResolveThumbnailPath(key)
}

// CommitThumbnailTemp atomically renames a verified temporary thumbnail to its final key.
func (m *Manager) CommitThumbnailTemp(tempKey, finalKey string) error {
	tempAbs, err := m.ResolveThumbnailPath(tempKey)
	if err != nil {
		return err
	}
	finalAbs, err := m.EnsureThumbnailParentDir(finalKey)
	if err != nil {
		return err
	}
	if err := os.Rename(tempAbs, finalAbs); err != nil {
		return fmt.Errorf("atomic rename thumbnail: %w", err)
	}
	m.InvalidateUsageCache()
	return nil
}

// RemoveThumbnail deletes a thumbnail or temporary thumbnail file safely and prunes empty shard directories.
func (m *Manager) RemoveThumbnail(key string) error {
	abs, err := m.ResolveThumbnailPath(key)
	if err != nil {
		return err
	}
	err = removeFileAndPruneEmptyParents(abs, m.ThumbnailsDir)
	m.InvalidateUsageCache()
	return err
}

// RemoveLibraryFile deletes a library or variant file safely and prunes empty shard directories.
func (m *Manager) RemoveLibraryFile(key string) error {
	abs, err := m.ResolveLibraryPath(key)
	if err != nil {
		return err
	}
	err = removeFileAndPruneEmptyParents(abs, m.LibraryDir)
	m.InvalidateUsageCache()
	return err
}

func removeFileAndPruneEmptyParents(absFile, stopRoot string) error {
	if err := os.Remove(absFile); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	cleanStop := filepath.Clean(stopRoot)
	for dir := filepath.Dir(absFile); dir != cleanStop && strings.HasPrefix(dir, cleanStop+string(filepath.Separator)); dir = filepath.Dir(dir) {
		if err := os.Remove(dir); err != nil {
			break
		}
	}
	return nil
}

// OpenThumbnailForRead opens a thumbnail file strictly under ThumbnailsDir.
func (m *Manager) OpenThumbnailForRead(key string) (*os.File, error) {
	abs, err := m.ResolveThumbnailPath(key)
	if err != nil {
		return nil, err
	}
	info, err := os.Lstat(abs)
	if err != nil {
		return nil, err
	}
	if info.Mode()&os.ModeSymlink != 0 {
		return nil, ErrSymlinkNotAllowed
	}
	return os.Open(abs)
}

func resolveUnderRoot(rootDir, requiredPrefix, key string) (string, error) {
	if key == "" || !strings.HasPrefix(key, requiredPrefix) {
		return "", ErrInvalidStorageKey
	}
	relKey := strings.TrimPrefix(key, requiredPrefix)
	if err := validateRelativeKey(relKey); err != nil {
		return "", err
	}

	absRoot, err := filepath.Abs(rootDir)
	if err != nil {
		return "", fmt.Errorf("abs root: %w", err)
	}
	realRoot, err := filepath.EvalSymlinks(absRoot)
	if err != nil {
		return "", fmt.Errorf("resolve root symlinks: %w", err)
	}

	parts := strings.Split(relKey, "/")
	target := absRoot
	curRealCheck := absRoot
	for i, part := range parts {
		target = filepath.Join(target, part)
		curRealCheck = filepath.Join(curRealCheck, part)

		rel, err := filepath.Rel(absRoot, target)
		if err != nil || rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
			return "", ErrPathEscape
		}

		info, lerr := os.Lstat(curRealCheck)
		if lerr == nil {
			if info.Mode()&os.ModeSymlink != 0 {
				return "", ErrSymlinkNotAllowed
			}
			// Intermediate path components must be directories.
			if i < len(parts)-1 && !info.IsDir() {
				return "", ErrInvalidStorageKey
			}
		} else if !errors.Is(lerr, os.ErrNotExist) {
			return "", fmt.Errorf("lstat %q: %w", curRealCheck, lerr)
		}
	}

	// Verify deepest existing ancestor stays inside realRoot after symlink resolution.
	ancestor := filepath.Dir(target)
	for {
		if _, err := os.Lstat(ancestor); err == nil {
			resolvedAncestor, err := filepath.EvalSymlinks(ancestor)
			if err != nil {
				return "", fmt.Errorf("eval symlinks on ancestor: %w", err)
			}
			rel, err := filepath.Rel(realRoot, resolvedAncestor)
			if err != nil || (rel != "." && (rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)))) {
				return "", ErrPathEscape
			}
			break
		}
		next := filepath.Dir(ancestor)
		if next == ancestor {
			return "", ErrPathEscape
		}
		ancestor = next
	}

	return target, nil
}

func validateRelativeKey(rel string) error {
	if rel == "" || strings.HasPrefix(rel, "/") || strings.HasSuffix(rel, "/") {
		return ErrInvalidStorageKey
	}
	if strings.ContainsRune(rel, '\\') || strings.ContainsRune(rel, '\x00') || strings.ContainsRune(rel, '%') || strings.ContainsRune(rel, ':') {
		return ErrInvalidStorageKey
	}
	for i := 0; i < len(rel); i++ {
		if rel[i] < 0x20 || rel[i] == 0x7f {
			return ErrInvalidStorageKey
		}
	}
	segments := strings.Split(rel, "/")
	for _, seg := range segments {
		if seg == "" || seg == "." || seg == ".." || strings.Contains(seg, "..") {
			return ErrPathEscape
		}
	}
	return nil
}

// DiskStats returns current filesystem capacity stats for StagingDir.
func (m *Manager) DiskStats() (DiskStats, error) {
	return m.diskChecker.Stat(m.StagingDir)
}

// ComputeReserveBytes returns the configured free-space reserve threshold.
func (m *Manager) ComputeReserveBytes(totalBytes uint64) uint64 {
	pctReserve := uint64(float64(totalBytes) * (m.MinFreePercent / 100.0))
	if pctReserve > m.MinFreeBytes {
		return pctReserve
	}
	return m.MinFreeBytes
}

// CheckSpaceReserve ensures available space exceeds the configured low-space reserve.
func (m *Manager) CheckSpaceReserve() (DiskStats, error) {
	return m.CheckSpaceForUpload(0)
}

// QuotaBytes returns the configured MediaVault isolated storage quota (0 = unlimited).
func (m *Manager) QuotaBytes() uint64 {
	return m.quotaBytes.Load()
}

// SetQuotaBytes updates the MediaVault isolated storage quota atomically at runtime.
func (m *Manager) SetQuotaBytes(q uint64) {
	m.quotaBytes.Store(q)
}

const usageCacheTTL = 15 * time.Second

// InvalidateUsageCache clears the cached vault usage measurement.
func (m *Manager) InvalidateUsageCache() {
	m.usageMu.Lock()
	m.hasUsageCache = false
	m.usageMu.Unlock()
}

// AddUsageDelta adjusts the cached vault usage by delta bytes to avoid repeated HDD walks during large multi-file uploads.
func (m *Manager) AddUsageDelta(bucket string, delta int64) {
	if delta == 0 {
		return
	}
	m.usageMu.Lock()
	defer m.usageMu.Unlock()
	if !m.hasUsageCache {
		return
	}
	applyDelta := func(cur uint64, d int64) uint64 {
		if d >= 0 {
			return cur + uint64(d)
		}
		abs := uint64(-d)
		if abs >= cur {
			return 0
		}
		return cur - abs
	}
	switch bucket {
	case "library":
		m.cachedUsage.LibraryBytes = applyDelta(m.cachedUsage.LibraryBytes, delta)
	case "comics":
		m.cachedUsage.ComicsBytes = applyDelta(m.cachedUsage.ComicsBytes, delta)
	case "images":
		m.cachedUsage.ImagesBytes = applyDelta(m.cachedUsage.ImagesBytes, delta)
	case "staging":
		m.cachedUsage.StagingBytes = applyDelta(m.cachedUsage.StagingBytes, delta)
	case "thumbnails":
		m.cachedUsage.ThumbnailsBytes = applyDelta(m.cachedUsage.ThumbnailsBytes, delta)
	}
	m.cachedUsage.TotalBytes = m.cachedUsage.LibraryBytes +
		m.cachedUsage.ComicsBytes +
		m.cachedUsage.ImagesBytes +
		m.cachedUsage.StagingBytes +
		m.cachedUsage.ThumbnailsBytes
}

// MeasureVaultUsage computes actual bytes currently stored inside MediaVault's library, comics, images, staging, and thumbnails dirs.
// Results are cached briefly to avoid walking the full disk tree on every page/chunk batch.
func (m *Manager) MeasureVaultUsage() (VaultUsage, error) {
	m.usageMu.Lock()
	if m.hasUsageCache && time.Since(m.cachedUsageAt) < usageCacheTTL {
		u := m.cachedUsage
		m.usageMu.Unlock()
		return u, nil
	}
	m.usageMu.Unlock()

	lib := sumDirRegularBytes(m.LibraryDir)
	com := sumDirRegularBytes(m.ComicsDir)
	img := sumDirRegularBytes(m.ImagesDir)
	stg := sumDirRegularBytes(m.StagingDir)
	thb := sumDirRegularBytes(m.ThumbnailsDir)
	u := VaultUsage{
		LibraryBytes:    lib,
		ComicsBytes:     com,
		ImagesBytes:     img,
		StagingBytes:    stg,
		ThumbnailsBytes: thb,
		TotalBytes:      lib + com + img + stg + thb,
	}

	m.usageMu.Lock()
	m.cachedUsage = u
	m.cachedUsageAt = time.Now()
	m.hasUsageCache = true
	m.usageMu.Unlock()
	return u, nil
}

func sumDirRegularBytes(root string) uint64 {
	var total uint64
	_ = filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if d.Type()&os.ModeSymlink != 0 {
			if d.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		if d.IsDir() {
			return nil
		}
		if info, ierr := d.Info(); ierr == nil && info.Mode().IsRegular() && info.Size() > 0 {
			total += uint64(info.Size())
		}
		return nil
	})
	return total
}

// CheckSpaceForUpload ensures available disk space and MediaVault's isolated vault quota can hold neededBytes.
func (m *Manager) CheckSpaceForUpload(neededBytes int64) (DiskStats, error) {
	if neededBytes < 0 {
		return DiskStats{}, errors.New("neededBytes must be non-negative")
	}
	stats, err := m.diskChecker.Stat(m.StagingDir)
	if err != nil {
		return DiskStats{}, fmt.Errorf("check disk space: %w", err)
	}
	reserve := m.ComputeReserveBytes(stats.TotalBytes)
	need := uint64(neededBytes)
	if stats.AvailableBytes < reserve || stats.AvailableBytes-reserve < need {
		return stats, ErrInsufficientStorage
	}
	if quota := m.QuotaBytes(); quota > 0 {
		usage, _ := m.MeasureVaultUsage()
		if usage.TotalBytes >= quota || quota-usage.TotalBytes < need {
			return stats, ErrQuotaExceeded
		}
	}
	return stats, nil
}

// CreateStagingFile creates a brand new staging file exclusively.
func (m *Manager) CreateStagingFile(key string) (*os.File, error) {
	abs, err := m.ResolveStagingPath(key)
	if err != nil {
		return nil, err
	}
	return os.OpenFile(abs, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o640)
}

// OpenStagingForWrite opens an existing regular staging file for writing.
func (m *Manager) OpenStagingForWrite(key string) (*os.File, error) {
	abs, err := m.ResolveStagingPath(key)
	if err != nil {
		return nil, err
	}
	info, err := os.Lstat(abs)
	if err != nil {
		return nil, err
	}
	if info.Mode()&os.ModeSymlink != 0 {
		return nil, ErrSymlinkNotAllowed
	}
	if !info.Mode().IsRegular() {
		return nil, ErrInvalidStorageKey
	}
	return os.OpenFile(abs, os.O_WRONLY, 0o640)
}

// OpenStagingForRead opens an existing regular staging file for reading.
func (m *Manager) OpenStagingForRead(key string) (*os.File, error) {
	abs, err := m.ResolveStagingPath(key)
	if err != nil {
		return nil, err
	}
	info, err := os.Lstat(abs)
	if err != nil {
		return nil, err
	}
	if info.Mode()&os.ModeSymlink != 0 {
		return nil, ErrSymlinkNotAllowed
	}
	return os.Open(abs)
}

// StatStaging stats a staging file safely.
func (m *Manager) StatStaging(key string) (os.FileInfo, error) {
	abs, err := m.ResolveStagingPath(key)
	if err != nil {
		return nil, err
	}
	return os.Lstat(abs)
}

// RemoveStaging deletes a staging file belonging to a session.
func (m *Manager) RemoveStaging(key string) error {
	abs, err := m.ResolveStagingPath(key)
	if err != nil {
		return err
	}
	err = os.Remove(abs)
	m.InvalidateUsageCache()
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
}

// StatLibrary stats a finalized library file safely.
func (m *Manager) StatLibrary(key string) (os.FileInfo, error) {
	abs, err := m.ResolveLibraryPath(key)
	if err != nil {
		return nil, err
	}
	return os.Lstat(abs)
}

// OpenLibraryForRead opens a finalized regular library file for reading.
func (m *Manager) OpenLibraryForRead(key string) (*os.File, error) {
	abs, err := m.ResolveLibraryPath(key)
	if err != nil {
		return nil, err
	}
	info, err := os.Lstat(abs)
	if err != nil {
		return nil, err
	}
	if info.Mode()&os.ModeSymlink != 0 {
		return nil, ErrSymlinkNotAllowed
	}
	return os.Open(abs)
}

// NewRemuxVariantKey builds a server-generated library key for a remuxed MP4 variant.
func (m *Manager) NewRemuxVariantKey(mediaID string) (string, error) {
	if !IsValidOpaqueID(mediaID) {
		return "", ErrInvalidStorageKey
	}
	return fmt.Sprintf("library/variants/%s/%s/%s.remux.mp4", mediaID[0:2], mediaID[2:4], mediaID), nil
}

// NewRemuxTempKey builds a temporary library key for an in-progress remux output.
func (m *Manager) NewRemuxTempKey(mediaID string) (string, error) {
	if !IsValidOpaqueID(mediaID) {
		return "", ErrInvalidStorageKey
	}
	return fmt.Sprintf("library/variants/%s/%s/%s.remux.tmp.mp4", mediaID[0:2], mediaID[2:4], mediaID), nil
}

// EnsureLibraryParentDir creates parent shard directories under LibraryDir and returns the resolved path.
func (m *Manager) EnsureLibraryParentDir(key string) (string, error) {
	abs, err := m.ResolveLibraryPath(key)
	if err != nil {
		return "", err
	}
	if err := os.MkdirAll(filepath.Dir(abs), 0o750); err != nil {
		return "", fmt.Errorf("create library shard dir: %w", err)
	}
	return m.ResolveLibraryPath(key)
}

// CommitLibraryTemp atomically renames a verified temporary variant to its final variant key.
func (m *Manager) CommitLibraryTemp(tempKey, finalKey string) error {
	if !strings.Contains(tempKey, ".tmp.") {
		return ErrInvalidStorageKey
	}
	tempAbs, err := m.ResolveLibraryPath(tempKey)
	if err != nil {
		return err
	}
	finalAbs, err := m.EnsureLibraryParentDir(finalKey)
	if err != nil {
		return err
	}
	if err := os.Rename(tempAbs, finalAbs); err != nil {
		return fmt.Errorf("atomic rename library variant: %w", err)
	}
	return nil
}

// RemoveLibraryTemp deletes ONLY temporary variant files (containing ".tmp."); original media cannot be removed via this helper.
func (m *Manager) RemoveLibraryTemp(tempKey string) error {
	if !strings.Contains(tempKey, ".tmp.") {
		return ErrInvalidStorageKey
	}
	abs, err := m.ResolveLibraryPath(tempKey)
	if err != nil {
		return err
	}
	err = os.Remove(abs)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
}

// FinalizeStagingToLibrary atomically moves stagingKey into libraryKey without overwriting existing files.
func (m *Manager) FinalizeStagingToLibrary(stagingKey, libraryKey string) error {
	stagingAbs, err := m.ResolveStagingPath(stagingKey)
	if err != nil {
		return err
	}
	libraryAbs, err := m.ResolveLibraryPath(libraryKey)
	if err != nil {
		return err
	}

	parent := filepath.Dir(libraryAbs)
	if err := os.MkdirAll(parent, 0o750); err != nil {
		return fmt.Errorf("create library shard dir: %w", err)
	}
	// Re-verify parent containment after creating sharded subdirectories.
	if _, err := m.ResolveLibraryPath(libraryKey); err != nil {
		return err
	}

	if _, err := os.Lstat(libraryAbs); err == nil {
		return ErrTargetAlreadyExists
	} else if !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("stat target library path: %w", err)
	}

	if err := os.Rename(stagingAbs, libraryAbs); err != nil {
		return fmt.Errorf("atomic rename to library: %w", err)
	}
	m.InvalidateUsageCache()
	return nil
}

// NewComicDirKey builds an isolated readable directory key under comics/ for comicID and title.
func (m *Manager) NewComicDirKey(comicID, title string) (string, error) {
	if !IsValidOpaqueID(comicID) {
		return "", ErrInvalidStorageKey
	}
	slug := SanitizeComicFolderSlug(title)
	return fmt.Sprintf("comics/%s__%s", slug, comicID), nil
}

// NewComicPageKey builds a zero-padded page storage key inside comicDirKey.
func (m *Manager) NewComicPageKey(comicDirKey string, pageNumber int, ext string) (string, error) {
	if pageNumber < 1 || pageNumber > 99999 {
		return "", ErrInvalidStorageKey
	}
	if _, ok := allowedImageExtensions[strings.ToLower(ext)]; !ok {
		return "", ErrInvalidStorageKey
	}
	if !strings.HasPrefix(comicDirKey, "comics/") || strings.Contains(strings.TrimPrefix(comicDirKey, "comics/"), "/") {
		return "", ErrInvalidStorageKey
	}
	return fmt.Sprintf("%s/%04d%s", comicDirKey, pageNumber, strings.ToLower(ext)), nil
}

// ResolveComicPath resolves a comic directory or page storage key strictly inside ComicsDir.
func (m *Manager) ResolveComicPath(key string) (string, error) {
	return resolveUnderRoot(m.ComicsDir, "comics/", key)
}

// EnsureComicDir creates the isolated comic directory under ComicsDir.
func (m *Manager) EnsureComicDir(comicDirKey string) (string, error) {
	abs, err := m.ResolveComicPath(comicDirKey)
	if err != nil {
		return "", err
	}
	if err := os.MkdirAll(abs, 0o750); err != nil {
		return "", fmt.Errorf("create comic dir: %w", err)
	}
	return m.ResolveComicPath(comicDirKey)
}

// WriteComicPage streams r to a temporary file inside the comic directory using a 32 KiB buffer and atomically renames it.
func (m *Manager) WriteComicPage(pageKey string, r io.Reader) (int64, error) {
	abs, err := m.ResolveComicPath(pageKey)
	if err != nil {
		return 0, err
	}
	parent := filepath.Dir(abs)
	if err := os.MkdirAll(parent, 0o750); err != nil {
		return 0, fmt.Errorf("create comic parent dir: %w", err)
	}
	if _, err := m.ResolveComicPath(pageKey); err != nil {
		return 0, err
	}

	tmp, err := os.CreateTemp(parent, ".page-*.tmp")
	if err != nil {
		return 0, fmt.Errorf("create temp comic page: %w", err)
	}
	tmpPath := tmp.Name()
	cleanupTmp := true
	defer func() {
		_ = tmp.Close()
		if cleanupTmp {
			_ = os.Remove(tmpPath)
		}
	}()

	buf := make([]byte, 32*1024)
	written, err := io.CopyBuffer(tmp, r, buf)
	if err != nil {
		return 0, fmt.Errorf("write comic page: %w", err)
	}
	if err := tmp.Close(); err != nil {
		return 0, fmt.Errorf("close comic page: %w", err)
	}
	if err := os.Rename(tmpPath, abs); err != nil {
		return 0, fmt.Errorf("commit comic page: %w", err)
	}
	cleanupTmp = false
	m.AddUsageDelta("comics", written)
	return written, nil
}

// OpenComicPageForRead opens a stored comic page safely under ComicsDir.
func (m *Manager) OpenComicPageForRead(key string) (*os.File, error) {
	abs, err := m.ResolveComicPath(key)
	if err != nil {
		return nil, err
	}
	info, err := os.Lstat(abs)
	if err != nil {
		return nil, err
	}
	if info.Mode()&os.ModeSymlink != 0 {
		return nil, ErrSymlinkNotAllowed
	}
	return os.Open(abs)
}

// RemoveComicPage deletes a single comic page file safely under ComicsDir.
func (m *Manager) RemoveComicPage(key string) error {
	abs, err := m.ResolveComicPath(key)
	if err != nil {
		return err
	}
	err = os.Remove(abs)
	m.InvalidateUsageCache()
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
}

// RemoveComicDir deletes an entire comic folder strictly contained inside ComicsDir.
func (m *Manager) RemoveComicDir(comicDirKey string) error {
	abs, err := m.ResolveComicPath(comicDirKey)
	if err != nil {
		return err
	}
	if filepath.Clean(abs) == filepath.Clean(m.ComicsDir) {
		return ErrPathEscape
	}
	err = os.RemoveAll(abs)
	m.InvalidateUsageCache()
	return err
}

// NewImageKey builds a sharded storage key under images/ for imageID and extension.
func (m *Manager) NewImageKey(imageID, ext string) (string, error) {
	if !IsValidOpaqueID(imageID) {
		return "", ErrInvalidStorageKey
	}
	lowExt := strings.ToLower(ext)
	if _, ok := allowedImageExtensions[lowExt]; !ok {
		return "", ErrInvalidStorageKey
	}
	return fmt.Sprintf("images/%s/%s/%s%s", imageID[0:2], imageID[2:4], imageID, lowExt), nil
}

// ResolveImagePath resolves an image storage key strictly inside ImagesDir.
func (m *Manager) ResolveImagePath(key string) (string, error) {
	return resolveUnderRoot(m.ImagesDir, "images/", key)
}

// WriteImage streams r to a temp file inside ImagesDir and atomically renames it to imageKey.
func (m *Manager) WriteImage(imageKey string, r io.Reader) (int64, error) {
	abs, err := m.ResolveImagePath(imageKey)
	if err != nil {
		return 0, err
	}
	parent := filepath.Dir(abs)
	if err := os.MkdirAll(parent, 0o750); err != nil {
		return 0, fmt.Errorf("create image parent dir: %w", err)
	}
	if _, err := m.ResolveImagePath(imageKey); err != nil {
		return 0, err
	}

	tmp, err := os.CreateTemp(parent, ".img-*.tmp")
	if err != nil {
		return 0, fmt.Errorf("create temp image: %w", err)
	}
	tmpPath := tmp.Name()
	cleanupTmp := true
	defer func() {
		_ = tmp.Close()
		if cleanupTmp {
			_ = os.Remove(tmpPath)
		}
	}()

	buf := make([]byte, 32*1024)
	written, err := io.CopyBuffer(tmp, r, buf)
	if err != nil {
		return 0, fmt.Errorf("write image: %w", err)
	}
	if err := tmp.Close(); err != nil {
		return 0, fmt.Errorf("close image: %w", err)
	}
	if err := os.Rename(tmpPath, abs); err != nil {
		return 0, fmt.Errorf("commit image: %w", err)
	}
	cleanupTmp = false
	m.AddUsageDelta("images", written)
	return written, nil
}

// OpenImageForRead opens an image file strictly inside ImagesDir.
func (m *Manager) OpenImageForRead(key string) (*os.File, error) {
	abs, err := m.ResolveImagePath(key)
	if err != nil {
		return nil, err
	}
	info, err := os.Lstat(abs)
	if err != nil {
		return nil, err
	}
	if info.Mode()&os.ModeSymlink != 0 {
		return nil, ErrSymlinkNotAllowed
	}
	return os.Open(abs)
}

// RemoveImage deletes a stored image file and prunes empty shard directories.
func (m *Manager) RemoveImage(key string) error {
	abs, err := m.ResolveImagePath(key)
	if err != nil {
		return err
	}
	err = removeFileAndPruneEmptyParents(abs, m.ImagesDir)
	m.InvalidateUsageCache()
	return err
}

// NewNamespacedThumbKey builds a safe thumbnail key under thumbnails/<namespace>/<filename>.
func (m *Manager) NewNamespacedThumbKey(namespace, filename string) (string, error) {
	ns := strings.Trim(strings.ToLower(strings.TrimSpace(namespace)), "/")
	if ns == "" || strings.ContainsAny(ns, "/\\.") {
		return "", ErrInvalidStorageKey
	}
	name := strings.TrimSpace(filename)
	if name == "" || strings.ContainsAny(name, "/\\") {
		return "", ErrInvalidStorageKey
	}
	return fmt.Sprintf("thumbnails/%s/%s", ns, name), nil
}

// RemoveThumbNamespace deletes a cached thumbnail subdirectory (e.g. "covers" or "images") safely.
func (m *Manager) RemoveThumbNamespace(namespace string) error {
	ns := strings.Trim(strings.ToLower(strings.TrimSpace(namespace)), "/")
	if ns == "" || strings.ContainsAny(ns, "/\\.") {
		return ErrInvalidStorageKey
	}
	target := filepath.Join(m.ThumbnailsDir, ns)
	if filepath.Clean(target) == filepath.Clean(m.ThumbnailsDir) {
		return ErrPathEscape
	}
	err := os.RemoveAll(target)
	m.InvalidateUsageCache()
	return err
}
