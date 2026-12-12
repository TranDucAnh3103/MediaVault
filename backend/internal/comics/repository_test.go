package comics

import (
	"context"
	"path/filepath"
	"testing"

	"mediavault/internal/database"
	"mediavault/internal/storage"
)

func openComicTestDB(t *testing.T) *database.DB {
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

func TestRepository_ComicCRUDAndPages(t *testing.T) {
	ctx := context.Background()
	db := openComicTestDB(t)
	repo := NewRepository(db)

	c1, err := repo.Create(ctx, "comic000000000000000000001", "Alpha Comic", "First volume", "Alpha Comic", "comics/Alpha_Comic__comic000000000000000000001")
	if err != nil {
		t.Fatal(err)
	}
	c2, err := repo.Create(ctx, "comic000000000000000000002", "Beta Story", "", "Beta Story", "comics/Beta_Story__comic000000000000000000002")
	if err != nil {
		t.Fatal(err)
	}

	p1ID, _ := storage.NewOpaqueID()
	p2ID, _ := storage.NewOpaqueID()
	if _, err := repo.AddPage(ctx, ComicPage{
		ID:               p2ID,
		ComicID:          c1.ID,
		PageNumber:       2,
		OriginalFilename: "2.jpg",
		StorageKey:       c1.StorageDir + "/0002.jpg",
		MimeType:         "image/jpeg",
		SizeBytes:        2048,
		Width:            800,
		Height:           1200,
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := repo.AddPage(ctx, ComicPage{
		ID:               p1ID,
		ComicID:          c1.ID,
		PageNumber:       1,
		OriginalFilename: "1.jpg",
		StorageKey:       c1.StorageDir + "/0001.jpg",
		MimeType:         "image/jpeg",
		SizeBytes:        1024,
		Width:            800,
		Height:           1200,
	}); err != nil {
		t.Fatal(err)
	}

	got, err := repo.GetByID(ctx, c1.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.PageCount != 2 || got.SizeBytes != 3072 || len(got.Pages) != 2 {
		t.Fatalf("unexpected comic stats: %+v", got)
	}
	if got.Pages[0].PageNumber != 1 || got.Pages[1].PageNumber != 2 {
		t.Fatalf("expected pages ordered 1, 2; got %+v", got.Pages)
	}

	cover, err := repo.GetCoverPage(ctx, c1.ID)
	if err != nil || cover.PageNumber != 1 {
		t.Fatalf("expected cover page 1, got %+v (err=%v)", cover, err)
	}

	fav := true
	coverIdx := 2
	updated, err := repo.Patch(ctx, c1.ID, PatchInput{IsFavorite: &fav, CoverPageIndex: &coverIdx})
	if err != nil || !updated.IsFavorite || updated.CoverPageIndex != 2 {
		t.Fatalf("unexpected patched comic: %+v (err=%v)", updated, err)
	}

	prog, err := repo.UpdateProgress(ctx, c1.ID, 2)
	if err != nil || prog.LastReadPage != 2 || prog.LastReadAt == nil {
		t.Fatalf("unexpected progress update: %+v (err=%v)", prog, err)
	}

	listPagesDesc, err := repo.List(ctx, ListFilter{Sort: "pages_desc", FavoriteOnly: true})
	if err != nil || len(listPagesDesc.Items) != 1 || listPagesDesc.Items[0].ID != c1.ID {
		t.Fatalf("unexpected favorite pages_desc list: %+v (err=%v)", listPagesDesc, err)
	}

	searchRes, err := repo.List(ctx, ListFilter{Query: "Beta"})
	if err != nil || len(searchRes.Items) != 1 || searchRes.Items[0].ID != c2.ID {
		t.Fatalf("unexpected search result: %+v (err=%v)", searchRes, err)
	}

	delKey, err := repo.DeletePage(ctx, c1.ID, 2)
	if err != nil || delKey != c1.StorageDir+"/0002.jpg" {
		t.Fatalf("unexpected delete page key=%q err=%v", delKey, err)
	}
	afterPageDel, err := repo.GetByID(ctx, c1.ID)
	if err != nil || afterPageDel.PageCount != 1 || afterPageDel.CoverPageIndex != 1 {
		t.Fatalf("expected cover fallback to 1 after deleting page 2, got %+v (err=%v)", afterPageDel, err)
	}

	delDir, err := repo.DeleteComic(ctx, c1.ID)
	if err != nil || delDir != c1.StorageDir {
		t.Fatalf("unexpected deleted storage_dir %q (err=%v)", delDir, err)
	}
}
