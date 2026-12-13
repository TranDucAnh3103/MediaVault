package images

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"mediavault/internal/database"
)

func openImagesTestDB(t *testing.T) *database.DB {
	t.Helper()
	ctx := context.Background()
	db, err := database.Open(ctx, filepath.Join(t.TempDir(), "images.db"), "WAL")
	if err != nil {
		t.Fatalf("database.Open: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if _, err := db.Migrate(ctx); err != nil {
		t.Fatalf("db.Migrate: %v", err)
	}
	return db
}

func TestRepositoryLifecycleAndPosition(t *testing.T) {
	ctx := context.Background()
	db := openImagesTestDB(t)
	repo := NewRepository(db)

	base := time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC)
	for i := 0; i < 5; i++ {
		ts := base.Add(time.Duration(i) * time.Minute)
		repo.nowFunc = func() time.Time { return ts }
		_, err := repo.Create(ctx, CreateInput{
			ID:               "img-" + string(rune('1'+i)),
			Title:            "Poster " + string(rune('A'+i)),
			OriginalFilename: "poster.png",
			StorageKey:       "images/img-" + string(rune('1'+i)) + ".png",
			MIMEType:         "image/png",
			SizeBytes:        int64(1000 + i*100),
			SHA256:           "hash-" + string(rune('1'+i)),
			Width:            800,
			Height:           1200,
		})
		if err != nil {
			t.Fatalf("Create %d: %v", i, err)
		}
	}

	list, err := repo.List(ctx, ListFilter{Page: 1, Limit: 2, Sort: "newest"})
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	if list.TotalItems != 5 || list.TotalPages != 3 || !list.HasMore || len(list.Items) != 2 {
		t.Fatalf("unexpected list page: %+v", list)
	}
	// Newest first -> img-5, img-4
	if list.Items[0].ID != "img-5" {
		t.Fatalf("expected newest img-5 first, got %s", list.Items[0].ID)
	}

	// Position of img-2 (4th newest -> index 3 -> page 2 at limit 2)
	pos, err := repo.FindPosition(ctx, "img-2", ListFilter{Limit: 2, Sort: "newest"})
	if err != nil {
		t.Fatalf("FindPosition: %v", err)
	}
	if !pos.Found || pos.Index != 3 || pos.Page != 2 {
		t.Fatalf("unexpected position for img-2: %+v", pos)
	}

	// Patch favorite & title
	fav := true
	newTitle := "Hero Artwork"
	patched, err := repo.Patch(ctx, "img-2", PatchInput{Title: &newTitle, IsFavorite: &fav})
	if err != nil || !patched.IsFavorite || patched.Title != "Hero Artwork" {
		t.Fatalf("Patch failed: item=%+v err=%v", patched, err)
	}

	// Search by query
	qRes, err := repo.List(ctx, ListFilter{Query: "Hero"})
	if err != nil || qRes.TotalItems != 1 || qRes.Items[0].ID != "img-2" {
		t.Fatalf("Query filter failed: res=%+v err=%v", qRes, err)
	}

	// Delete
	if _, _, err := repo.Delete(ctx, "img-2"); err != nil {
		t.Fatalf("Delete: %v", err)
	}
	if _, err := repo.GetByID(ctx, "img-2"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected ErrNotFound after Delete, got %v", err)
	}

	counts, err := repo.Counts(ctx)
	if err != nil || counts.TotalImages != 4 {
		t.Fatalf("unexpected counts after delete: counts=%+v err=%v", counts, err)
	}
}
