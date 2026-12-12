package library

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"mediavault/internal/database"
	"mediavault/internal/media"
	"mediavault/internal/storage"
)

type fakeDiskChecker struct{}

func (fakeDiskChecker) Stat(string) (storage.DiskStats, error) {
	return storage.DiskStats{TotalBytes: 100 << 30, AvailableBytes: 80 << 30}, nil
}

func TestIncrementalScanner(t *testing.T) {
	ctx := context.Background()
	root := t.TempDir()
	db, err := database.Open(ctx, filepath.Join(root, "database", "mv.db"), "WAL")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Migrate(ctx); err != nil {
		t.Fatal(err)
	}

	store, err := storage.NewManager(storage.Options{DataRoot: root, DiskChecker: fakeDiskChecker{}})
	if err != nil {
		t.Fatal(err)
	}
	if err := store.Init(); err != nil {
		t.Fatal(err)
	}

	var enqueued []string
	scanner := NewScanner(db, store, func(_ context.Context, mediaID string) error {
		enqueued = append(enqueued, mediaID)
		return nil
	}, nil, nil)

	// Seed mixed files inside library.
	sub := filepath.Join(store.LibraryDir, "ab", "cd")
	if err := os.MkdirAll(sub, 0o750); err != nil {
		t.Fatal(err)
	}
	vidPath := filepath.Join(sub, "clip1.mp4")
	if err := os.WriteFile(vidPath, []byte("fake-mp4-v1"), 0o640); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(sub, "notes.txt"), []byte("ignore-me"), 0o640); err != nil {
		t.Fatal(err)
	}

	// First scan discovers clip1.mp4 only.
	rep1, err := scanner.Scan(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if rep1.DiscoveredNew != 1 || rep1.SkippedNonVideo != 1 || len(enqueued) != 1 {
		t.Fatalf("unexpected first scan report: %+v (enqueued=%d)", rep1, len(enqueued))
	}

	// Second scan skips unchanged clip1.mp4.
	enqueued = nil
	rep2, err := scanner.Scan(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if rep2.SkippedUnchanged != 1 || rep2.DiscoveredNew != 0 || len(enqueued) != 0 {
		t.Fatalf("unexpected second scan report: %+v", rep2)
	}

	// Modify clip1.mp4 size + mtime -> marks stale and re-enqueues only that file.
	if err := os.WriteFile(vidPath, []byte("fake-mp4-v2-modified"), 0o640); err != nil {
		t.Fatal(err)
	}
	future := time.Now().Add(2 * time.Second)
	_ = os.Chtimes(vidPath, future, future)

	rep3, err := scanner.Scan(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if rep3.MarkedStale != 1 || len(enqueued) != 1 {
		t.Fatalf("unexpected third scan report: %+v (enqueued=%d)", rep3, len(enqueued))
	}

	// Remove file -> marks missing_file while preserving DB row.
	if err := os.Remove(vidPath); err != nil {
		t.Fatal(err)
	}
	rep4, err := scanner.Scan(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if rep4.MarkedMissing != 1 {
		t.Fatalf("expected MarkedMissing=1, got %+v", rep4)
	}

	repo := media.NewRepository(db)
	got, err := repo.GetByID(ctx, enqueued[0])
	if err != nil || got.MediaStatus != media.StatusMissingFile {
		t.Fatalf("expected preserved missing_file record, got %+v (err=%v)", got, err)
	}

	// Verify symlink mode helper explicitly.
	if !isSymlinkMode(os.ModeSymlink | 0o777) {
		t.Fatal("expected isSymlinkMode to detect os.ModeSymlink")
	}
}
