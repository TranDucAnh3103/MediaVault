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

func TestUnifiedHistoryTypesFilterAndClear(t *testing.T) {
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
	_ = store.Init()
	repo := media.NewRepository(db)
	svc := NewService(db, store, repo, 95.0)

	nowStr := time.Now().UTC().Format(time.RFC3339Nano)
	_, err = db.SQL.Exec(`
		INSERT INTO media (id, title, original_filename, storage_key, container, video_codec, audio_codec, width, height, duration_ms, metadata_status, media_status, created_at, updated_at)
		VALUES
			('v1', 'Landscape Video', 'v1.mp4', 'library/v1.mp4', 'mp4', 'h264', 'aac', 1920, 1080, 60000, 'ready', 'ready', ?, ?),
			('s1', 'Vertical Short', 's1.mp4', 'library/s1.mp4', 'mp4', 'h264', 'aac', 1080, 1920, 18000, 'ready', 'ready', ?, ?)`,
		nowStr, nowStr, nowStr, nowStr,
	)
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.SQL.Exec(`
		INSERT INTO comics (id, title, storage_dir, created_at, updated_at)
		VALUES ('c1', 'Manga Ch1', 'comics/c1', ?, ?)`,
		nowStr, nowStr,
	)
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.SQL.Exec(`
		INSERT INTO images (id, title, original_filename, storage_key, created_at, updated_at)
		VALUES ('i1', 'Wallpaper', 'wall.jpg', 'images/i1.jpg', ?, ?)`,
		nowStr, nowStr,
	)
	if err != nil {
		t.Fatal(err)
	}

	for _, rec := range []RecordViewInput{
		{ItemType: "video", ItemID: "v1", Title: "Landscape Video", DurationMs: 60000, WatchedMs: 12000},
		{ItemType: "short", ItemID: "s1", Title: "Vertical Short", DurationMs: 18000, WatchedMs: 4000},
		{ItemType: "comic", ItemID: "c1", Title: "Manga Ch1", LastPage: 14, TotalPages: 40},
		{ItemType: "image", ItemID: "i1", Title: "Wallpaper"},
	} {
		if err := svc.RecordView(ctx, rec); err != nil {
			t.Fatalf("RecordView %s failed: %v", rec.ItemType, err)
		}
	}

	all, err := svc.HistoryByPageFiltered(ctx, 1, 20, "all")
	if err != nil || all.TotalItems != 4 {
		t.Fatalf("expected 4 unified history items, got %+v (err=%v)", all, err)
	}
	comicsOnly, err := svc.HistoryByPageFiltered(ctx, 1, 20, "comic")
	if err != nil || len(comicsOnly.Items) != 1 || comicsOnly.Items[0].LastPage != 14 {
		t.Fatalf("expected 1 comic history item at page 14, got %+v (err=%v)", comicsOnly, err)
	}

	// Reopening a comic after the playback session has expired updates the same entry.
	comicHistoryID := comicsOnly.Items[0].ID
	svc.nowFunc = func() time.Time { return time.Now().UTC().Add(time.Hour) }
	if err := svc.RecordView(ctx, RecordViewInput{ItemType: "comic", ItemID: "c1", LastPage: 6}); err != nil {
		t.Fatal(err)
	}
	comicsOnly, err = svc.HistoryByPageFiltered(ctx, 1, 20, "comic")
	if err != nil || comicsOnly.TotalItems != 1 || len(comicsOnly.Items) != 1 ||
		comicsOnly.Items[0].ID != comicHistoryID || comicsOnly.Items[0].LastPage != 6 {
		t.Fatalf("expected original comic entry with updated page 6, got %+v (err=%v)", comicsOnly, err)
	}

	// Delete one image history item
	imgOnly, _ := svc.HistoryByPageFiltered(ctx, 1, 20, "image")
	if len(imgOnly.Items) != 1 {
		t.Fatalf("expected 1 image history item")
	}
	if err := svc.DeleteHistoryItem(ctx, imgOnly.Items[0].ID); err != nil {
		t.Fatalf("DeleteHistoryItem failed: %v", err)
	}
	afterDel, _ := svc.HistoryByPageFiltered(ctx, 1, 20, "all")
	if afterDel.TotalItems != 3 {
		t.Fatalf("expected 3 items after deleting image item, got %d", afterDel.TotalItems)
	}

	// Clear comic type only
	if _, err := svc.ClearHistory(ctx, "comic"); err != nil {
		t.Fatalf("ClearHistory comic failed: %v", err)
	}
	afterClearComic, _ := svc.HistoryByPageFiltered(ctx, 1, 20, "all")
	if afterClearComic.TotalItems != 2 {
		t.Fatalf("expected 2 items after clearing comics, got %d", afterClearComic.TotalItems)
	}

	// Clear all
	if _, err := svc.ClearHistory(ctx, ""); err != nil {
		t.Fatalf("ClearHistory all failed: %v", err)
	}
	empty, _ := svc.HistoryByPageFiltered(ctx, 1, 20, "all")
	if empty.TotalItems != 0 {
		t.Fatalf("expected 0 items after clearing all, got %d", empty.TotalItems)
	}
}
