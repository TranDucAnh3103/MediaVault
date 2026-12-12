package media

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"mediavault/internal/database"
	"mediavault/internal/storage"
)

func openMediaTestDB(t *testing.T) *database.DB {
	t.Helper()
	ctx := context.Background()
	db, err := database.Open(ctx, filepath.Join(t.TempDir(), "mv.db"), "WAL")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if _, err := db.Migrate(ctx); err != nil {
		t.Fatal(err)
	}
	return db
}

func insertSeedMedia(t *testing.T, db *database.DB, id, title string, createdAt time.Time) {
	t.Helper()
	now := createdAt.UTC().Format(time.RFC3339Nano)
	key := "library/" + id[0:2] + "/" + id[2:4] + "/" + id + ".mp4"
	if _, err := db.SQL.Exec(`
		INSERT INTO media (
			id, title, original_filename, storage_key, container, mime_type,
			size_bytes, metadata_status, thumbnail_status, media_status, created_at, updated_at
		) VALUES (?, ?, ?, ?, 'mp4', 'video/mp4', 1024, 'pending', 'pending', 'processing_metadata', ?, ?)`,
		id, title, title+".mp4", key, now, now,
	); err != nil {
		t.Fatal(err)
	}
}

func TestRepository_PaginationCollectionsTags(t *testing.T) {
	ctx := context.Background()
	db := openMediaTestDB(t)
	repo := NewRepository(db)

	base := time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC)
	var ids []string
	for i := 0; i < 5; i++ {
		id, _ := storage.NewOpaqueID()
		ids = append(ids, id)
		insertSeedMedia(t, db, id, "Video "+string(rune('A'+i)), base.Add(time.Duration(i)*time.Minute))
	}

	if err := repo.UpdateMetadataFromProbe(ctx, ids[0], ProbeResult{
		Container:  "mp4",
		DurationMs: 3000,
		Width:      1280,
		Height:     720,
		VideoCodec: "h264",
		AudioCodec: "aac",
		Streams: []StreamInfo{
			{Index: 0, Type: "video", Codec: "h264", Width: 1280, Height: 720, IsDefault: true},
		},
	}); err != nil {
		t.Fatal(err)
	}

	// Verify pagination across 2 pages (limit 3 then 2).
	p1, err := repo.List(ctx, ListFilter{Limit: 3, Sort: "newest"})
	if err != nil || len(p1.Items) != 3 || !p1.HasMore || p1.NextCursor == "" {
		t.Fatalf("unexpected page 1: %+v (err=%v)", p1, err)
	}
	p2, err := repo.List(ctx, ListFilter{Limit: 3, Sort: "newest", Cursor: p1.NextCursor})
	if err != nil || len(p2.Items) != 2 || p2.HasMore {
		t.Fatalf("unexpected page 2: %+v (err=%v)", p2, err)
	}

	// Collections & tags
	col, err := repo.CreateCollection(ctx, "Favorites", "Top clips", true)
	if err != nil {
		t.Fatal(err)
	}
	if err := repo.AddCollectionItem(ctx, col.ID, ids[0]); err != nil {
		t.Fatal(err)
	}
	tag, err := repo.CreateTag(ctx, "nature")
	if err != nil {
		t.Fatal(err)
	}
	if err := repo.AddMediaTag(ctx, ids[0], tag.ID); err != nil {
		t.Fatal(err)
	}

	filtered, err := repo.List(ctx, ListFilter{CollectionID: col.ID, TagID: tag.ID})
	if err != nil || len(filtered.Items) != 1 || filtered.Items[0].ID != ids[0] {
		t.Fatalf("expected 1 filtered item, got %+v (err=%v)", filtered, err)
	}

	detail, err := repo.GetByID(ctx, ids[0])
	if err != nil {
		t.Fatal(err)
	}
	if detail.MediaStatus != StatusReady || detail.ThumbnailStatus != ThumbPending || len(detail.Streams) != 1 || len(detail.Tags) != 1 || len(detail.Collections) != 1 {
		t.Fatalf("unexpected detail: %+v", detail)
	}
}
