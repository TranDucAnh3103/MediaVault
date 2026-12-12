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

func TestListRelatedAndFindPosition(t *testing.T) {
	ctx := context.Background()
	db := openMediaTestDB(t)
	repo := NewRepository(db)

	base := time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC)
	var ids []string
	titles := []string{
		"Alpha #travel vlog",
		"Beta #travel highlight",
		"Gamma cooking tutorial",
		"Delta sunset cinema",
		"Epsilon #travel uncut",
	}
	for i, title := range titles {
		id, _ := storage.NewOpaqueID()
		ids = append(ids, id)
		insertSeedMedia(t, db, id, title, base.Add(time.Duration(i)*time.Minute))
	}

	col, err := repo.CreateCollection(ctx, "Trips", "", false)
	if err != nil {
		t.Fatal(err)
	}
	if err := repo.AddCollectionItem(ctx, col.ID, ids[0]); err != nil {
		t.Fatal(err)
	}
	if err := repo.AddCollectionItem(ctx, col.ID, ids[1]); err != nil {
		t.Fatal(err)
	}

	// Target ids[0] ("Alpha #travel vlog") shares collection + keyword "#travel" with ids[1],
	// and shares keyword "#travel" with ids[4]. Both must rank ahead of unrelated items.
	related, err := repo.ListRelated(ctx, ids[0], 3)
	if err != nil {
		t.Fatal(err)
	}
	if len(related) != 3 {
		t.Fatalf("expected 3 related items, got %d", len(related))
	}
	if related[0].ID != ids[1] {
		t.Fatalf("expected shared-collection+keyword %s first, got %s", ids[1], related[0].ID)
	}
	if related[1].ID != ids[4] {
		t.Fatalf("expected shared-keyword %s second, got %s", ids[4], related[1].ID)
	}

	// Newest order: ids[4], ids[3], ids[2], ids[1], ids[0]
	posNewest, err := repo.FindPosition(ctx, ids[1], ListFilter{Limit: 2, Sort: "newest"})
	if err != nil {
		t.Fatal(err)
	}
	if !posNewest.Found || posNewest.Index != 3 || posNewest.Page != 2 || posNewest.DefaultPage != 2 || posNewest.TotalPages != 3 {
		t.Fatalf("unexpected newest position: %+v", posNewest)
	}

	// Title ASC order: Alpha(0), Beta(1), Delta(3), Epsilon(4), Gamma(2)
	posAlpha, err := repo.FindPosition(ctx, ids[2], ListFilter{Limit: 2, Sort: "title_asc"})
	if err != nil {
		t.Fatal(err)
	}
	if !posAlpha.Found || posAlpha.Index != 4 || posAlpha.Page != 3 {
		t.Fatalf("unexpected title_asc position for Gamma: %+v", posAlpha)
	}

	// Filtered out by collection -> Found=false, DefaultPage points to unfiltered newest page
	posOutside, err := repo.FindPosition(ctx, ids[2], ListFilter{Limit: 2, Sort: "newest", CollectionID: col.ID})
	if err != nil {
		t.Fatal(err)
	}
	if posOutside.Found || posOutside.Index != -1 || posOutside.DefaultPage != 2 {
		t.Fatalf("expected Found=false and DefaultPage=2 when excluded by collection filter, got %+v", posOutside)
	}
}

func TestRepository_OrientationAndExtendedSort(t *testing.T) {
	ctx := context.Background()
	db := openMediaTestDB(t)
	repo := NewRepository(db)

	base := time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC)
	specs := []struct {
		title      string
		width      int
		height     int
		durationMs int64
		sizeBytes  int64
	}{
		{"Short Vertical", 1080, 1920, 15000, 3000},
		{"Wide Long", 1920, 1080, 120000, 9000},
		{"Wide Quick", 1280, 720, 45000, 5000},
	}

	var ids []string
	for i, sp := range specs {
		id, _ := storage.NewOpaqueID()
		ids = append(ids, id)
		now := base.Add(time.Duration(i) * time.Minute).UTC().Format(time.RFC3339Nano)
		key := "library/" + id[0:2] + "/" + id[2:4] + "/" + id + ".mp4"
		if _, err := db.SQL.Exec(`
			INSERT INTO media (
				id, title, original_filename, storage_key, container, mime_type,
				size_bytes, duration_ms, width, height, metadata_status, thumbnail_status, media_status, created_at, updated_at
			) VALUES (?, ?, ?, ?, 'mp4', 'video/mp4', ?, ?, ?, ?, 'ready', 'ready', 'ready', ?, ?)`,
			id, sp.title, sp.title+".mp4", key, sp.sizeBytes, sp.durationMs, sp.width, sp.height, now, now,
		); err != nil {
			t.Fatal(err)
		}
	}

	portrait, err := repo.List(ctx, ListFilter{Orientation: "portrait"})
	if err != nil || len(portrait.Items) != 1 || portrait.Items[0].ID != ids[0] {
		t.Fatalf("expected 1 portrait item (%s), got %+v (err=%v)", ids[0], portrait, err)
	}

	landscape, err := repo.List(ctx, ListFilter{Orientation: "landscape", Sort: "duration_desc"})
	if err != nil || len(landscape.Items) != 2 || landscape.Items[0].ID != ids[1] || landscape.Items[1].ID != ids[2] {
		t.Fatalf("expected landscape duration_desc [%s, %s], got %+v (err=%v)", ids[1], ids[2], landscape, err)
	}

	bySizeAsc, err := repo.List(ctx, ListFilter{Sort: "size_asc"})
	if err != nil || len(bySizeAsc.Items) != 3 || bySizeAsc.Items[0].ID != ids[0] || bySizeAsc.Items[2].ID != ids[1] {
		t.Fatalf("unexpected size_asc order: %+v (err=%v)", bySizeAsc, err)
	}

	posDur, err := repo.FindPosition(ctx, ids[2], ListFilter{Limit: 1, Sort: "duration_desc"})
	if err != nil || !posDur.Found || posDur.Index != 1 || posDur.Page != 2 {
		t.Fatalf("unexpected duration_desc position for %s: %+v (err=%v)", ids[2], posDur, err)
	}
}
