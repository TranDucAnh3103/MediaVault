package playback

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

func TestProgressContinueWatchingAndHistory(t *testing.T) {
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

	store, err := storage.NewManager(storage.Options{DataRoot: root})
	if err != nil {
		t.Fatal(err)
	}
	if err := store.Init(); err != nil {
		t.Fatal(err)
	}

	repo := media.NewRepository(db)
	svc := NewService(db, store, repo, 95.0)

	id, _ := storage.NewOpaqueID()
	key, _ := store.NewLibraryKey(id, "show.mp4")
	abs, _ := store.EnsureLibraryParentDir(key)
	_ = os.WriteFile(abs, []byte("mp4bytes"), 0o640)

	nowStr := time.Now().UTC().Format(time.RFC3339Nano)
	_, err = db.SQL.Exec(`
		INSERT INTO media (id, title, original_filename, storage_key, container, video_codec, audio_codec, duration_ms, metadata_status, media_status, created_at, updated_at)
		VALUES (?, 'Show', 'show.mp4', ?, 'mp4', 'h264', 'aac', 100000, 'ready', 'ready', ?, ?)`,
		id, key, nowStr, nowStr,
	)
	if err != nil {
		t.Fatal(err)
	}

	// Partial progress -> appears in Continue Watching.
	pr, err := svc.UpsertProgress(ctx, id, ProgressInput{PositionMs: 40000, WatchedDeltaMs: 10000, Event: "progress"})
	if err != nil || !pr.ShouldResume || pr.Completed {
		t.Fatalf("unexpected progress state: %+v (err=%v)", pr, err)
	}
	cw, err := svc.ContinueWatching(ctx, 10)
	if err != nil || len(cw) != 1 || cw[0].MediaID != id {
		t.Fatalf("expected 1 continue watching item, got %+v (err=%v)", cw, err)
	}

	// Near end (96%) -> completed and removed from Continue Watching.
	pr2, err := svc.UpsertProgress(ctx, id, ProgressInput{PositionMs: 96000, WatchedDeltaMs: 5000, Event: "progress"})
	if err != nil || !pr2.Completed || pr2.ShouldResume {
		t.Fatalf("expected completion at 96%%, got %+v (err=%v)", pr2, err)
	}
	cw2, err := svc.ContinueWatching(ctx, 10)
	if err != nil || len(cw2) != 0 {
		t.Fatalf("expected empty continue watching after completion, got %+v", cw2)
	}

	hist, err := svc.History(ctx, "", 10)
	if err != nil || len(hist.Items) != 1 || hist.Items[0].WatchedMs != 15000 {
		t.Fatalf("expected coalesced watch history 15000ms, got %+v (err=%v)", hist, err)
	}
}
