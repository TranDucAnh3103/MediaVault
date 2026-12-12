package storage

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

type fakeDiskChecker struct {
	stats DiskStats
	err   error
}

func (f fakeDiskChecker) Stat(string) (DiskStats, error) {
	return f.stats, f.err
}

func TestKeyGenerationAndPathSafety(t *testing.T) {
	root := t.TempDir()
	mgr, err := NewManager(Options{
		DataRoot:       root,
		MinFreePercent: 10,
		MinFreeBytes:   1024,
		DiskChecker:    fakeDiskChecker{stats: DiskStats{TotalBytes: 100000, AvailableBytes: 80000}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := mgr.Init(); err != nil {
		t.Fatal(err)
	}

	id1, err := NewOpaqueID()
	if err != nil {
		t.Fatal(err)
	}
	id2, err := NewOpaqueID()
	if err != nil {
		t.Fatal(err)
	}
	if id1 == id2 {
		t.Fatal("expected distinct opaque IDs")
	}

	libKey, err := mgr.NewLibraryKey(id1, "../../etc/passwd")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasSuffix(libKey, ".bin") || strings.Contains(libKey, "passwd") {
		t.Fatalf("unexpected library key sanitization: %q", libKey)
	}

	badKeys := []string{
		"",
		"staging/../secret.part",
		"staging/..\\secret.part",
		"staging/%2e%2e/secret.part",
		"staging/foo\x00.part",
		"library/../../etc/passwd",
		"/etc/passwd",
		"C:\\Windows\\win.ini",
		"other/0123456789abcdef.part",
	}
	for _, k := range badKeys {
		if _, err := mgr.ResolveStagingPath(k); err == nil {
			t.Fatalf("expected staging rejection for %q", k)
		}
		if _, err := mgr.ResolveLibraryPath(k); err == nil {
			t.Fatalf("expected library rejection for %q", k)
		}
	}
}

func TestDiskCapacityCheck(t *testing.T) {
	root := t.TempDir()
	mgr, err := NewManager(Options{
		DataRoot:       root,
		MinFreePercent: 15,
		MinFreeBytes:   1000,
		DiskChecker:    fakeDiskChecker{stats: DiskStats{TotalBytes: 10000, AvailableBytes: 2000}},
	})
	if err != nil {
		t.Fatal(err)
	}
	// Reserve is max(1500, 1000) = 1500, leaving 500 bytes usable.
	if _, err := mgr.CheckSpaceForUpload(400); err != nil {
		t.Fatalf("expected 400 bytes to fit: %v", err)
	}
	if _, err := mgr.CheckSpaceForUpload(600); !errors.Is(err, ErrInsufficientStorage) {
		t.Fatalf("expected ErrInsufficientStorage for 600 bytes, got %v", err)
	}
}

func TestSymlinkEscapeRejected(t *testing.T) {
	root := t.TempDir()
	outside := t.TempDir()
	mgr, err := NewManager(Options{
		DataRoot:    root,
		DiskChecker: fakeDiskChecker{stats: DiskStats{TotalBytes: 100000, AvailableBytes: 90000}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := mgr.Init(); err != nil {
		t.Fatal(err)
	}

	symlinkPath := filepath.Join(mgr.StagingDir, "escape.part")
	outsideTarget := filepath.Join(outside, "target.txt")
	if err := os.WriteFile(outsideTarget, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outsideTarget, symlinkPath); err != nil {
		t.Skipf("symlink creation not permitted in this environment: %v", err)
	}

	if _, err := mgr.ResolveStagingPath("staging/escape.part"); !errors.Is(err, ErrSymlinkNotAllowed) {
		t.Fatalf("expected ErrSymlinkNotAllowed, got %v", err)
	}
}

func TestFinalizeStagingToLibrary(t *testing.T) {
	root := t.TempDir()
	mgr, err := NewManager(Options{
		DataRoot:    root,
		DiskChecker: fakeDiskChecker{stats: DiskStats{TotalBytes: 100000, AvailableBytes: 90000}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := mgr.Init(); err != nil {
		t.Fatal(err)
	}

	sameFS, err := mgr.SameFilesystem()
	if err != nil {
		t.Fatalf("SameFilesystem error: %v", err)
	}
	if !sameFS {
		t.Fatal("expected staging and library under TempDir to share filesystem")
	}

	upID, _ := NewOpaqueID()
	stgKey, _ := mgr.NewStagingKey(upID)
	f, err := mgr.CreateStagingFile(stgKey)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.WriteString("payload"); err != nil {
		t.Fatal(err)
	}
	_ = f.Close()

	medID, _ := NewOpaqueID()
	libKey, _ := mgr.NewLibraryKey(medID, "movie.mp4")
	if err := mgr.FinalizeStagingToLibrary(stgKey, libKey); err != nil {
		t.Fatalf("FinalizeStagingToLibrary failed: %v", err)
	}

	if _, err := mgr.StatStaging(stgKey); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("expected staging file moved, got %v", err)
	}
	info, err := mgr.StatLibrary(libKey)
	if err != nil || info.Size() != 7 {
		t.Fatalf("expected finalized library file size 7, got info=%v err=%v", info, err)
	}
}

func TestThumbnailKeysAndAtomicCommit(t *testing.T) {
	root := t.TempDir()
	mgr, err := NewManager(Options{
		DataRoot:    root,
		DiskChecker: fakeDiskChecker{stats: DiskStats{TotalBytes: 100000, AvailableBytes: 90000}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := mgr.Init(); err != nil {
		t.Fatal(err)
	}

	id, _ := NewOpaqueID()
	if _, err := mgr.NewThumbnailKey(id, ".png"); err == nil {
		t.Fatal("expected unsupported extension .png to be rejected")
	}
	tmpKey, err := mgr.NewThumbnailTempKey(id, ".webp")
	if err != nil {
		t.Fatal(err)
	}
	finalKey, err := mgr.NewThumbnailKey(id, ".webp")
	if err != nil {
		t.Fatal(err)
	}
	tmpAbs, err := mgr.EnsureThumbnailParentDir(tmpKey)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(tmpAbs, []byte("RIFFxxxxWEBP"), 0o640); err != nil {
		t.Fatal(err)
	}
	if err := mgr.CommitThumbnailTemp(tmpKey, finalKey); err != nil {
		t.Fatal(err)
	}
	f, err := mgr.OpenThumbnailForRead(finalKey)
	if err != nil {
		t.Fatal(err)
	}
	_ = f.Close()
}

func TestVaultQuotaAndUsageMeasurement(t *testing.T) {
	root := t.TempDir()
	mgr, err := NewManager(Options{
		DataRoot:       root,
		MinFreePercent: 10,
		MinFreeBytes:   100,
		QuotaBytes:     1000,
		DiskChecker:    fakeDiskChecker{stats: DiskStats{TotalBytes: 100000, AvailableBytes: 90000}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := mgr.Init(); err != nil {
		t.Fatal(err)
	}

	id, _ := NewOpaqueID()
	libKey, _ := mgr.NewLibraryKey(id, "sample.mp4")
	abs, err := mgr.EnsureLibraryParentDir(libKey)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(abs, make([]byte, 700), 0o640); err != nil {
		t.Fatal(err)
	}

	usage, err := mgr.MeasureVaultUsage()
	if err != nil {
		t.Fatal(err)
	}
	if usage.LibraryBytes != 700 || usage.TotalBytes != 700 {
		t.Fatalf("unexpected usage: %+v", usage)
	}

	// 200 bytes fits (700 + 200 <= 1000); 400 bytes exceeds quota (700 + 400 > 1000).
	if _, err := mgr.CheckSpaceForUpload(200); err != nil {
		t.Fatalf("expected 200 bytes to fit within 1000 quota, got %v", err)
	}
	if _, err := mgr.CheckSpaceForUpload(400); !errors.Is(err, ErrQuotaExceeded) {
		t.Fatalf("expected ErrQuotaExceeded for 400 bytes, got %v", err)
	}

	// Expanding quota dynamically lifts the block.
	mgr.SetQuotaBytes(2000)
	if _, err := mgr.CheckSpaceForUpload(400); err != nil {
		t.Fatalf("expected 400 bytes to fit after quota raise, got %v", err)
	}
}
