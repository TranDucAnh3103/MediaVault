package settings

import (
	"context"
	"errors"
	"path/filepath"
	"testing"

	"mediavault/internal/database"
)

func openTestDB(t *testing.T) *database.DB {
	t.Helper()
	ctx := context.Background()
	db, err := database.Open(ctx, filepath.Join(t.TempDir(), "settings.db"), "WAL")
	if err != nil {
		t.Fatalf("database.Open: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if _, err := db.Migrate(ctx); err != nil {
		t.Fatalf("db.Migrate: %v", err)
	}
	return db
}

func TestValidateAndPersistence(t *testing.T) {
	ctx := context.Background()
	db := openTestDB(t)

	svc := NewService(db)
	var appliedCount int
	var lastApplied RuntimeSettings
	svc.SetOnApply(func(st RuntimeSettings) {
		appliedCount++
		lastApplied = st
	})

	loaded, err := svc.Load(ctx)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if loaded.ThumbnailPreset != "balanced" || loaded.StreamChunkMB != 4 {
		t.Fatalf("unexpected defaults: %+v", loaded)
	}
	if appliedCount != 2 {
		t.Fatalf("expected onApply on SetOnApply + Load, got %d", appliedCount)
	}

	// Reject out-of-allowlist value
	bad := loaded
	bad.StreamChunkMB = 999
	if _, err := svc.Update(ctx, bad); !errors.Is(err, ErrInvalidSetting) {
		t.Fatalf("expected ErrInvalidSetting for stream_chunk_mb=999, got %v", err)
	}

	// Reject invalid thumbnail preset
	bad2 := loaded
	bad2.ThumbnailPreset = "ultra_custom"
	if _, err := svc.Update(ctx, bad2); !errors.Is(err, ErrInvalidSetting) {
		t.Fatalf("expected ErrInvalidSetting for bad preset, got %v", err)
	}

	// Valid update persists and triggers onApply
	next := loaded
	next.StreamChunkMB = 8
	next.X2BoostMultiplier = 2.0
	next.DefaultPlaybackRate = 1.5
	next.ThumbnailPreset = "low"
	next.ComicWindowSize = 14
	next.ImagesPageSize = 36

	updated, err := svc.Update(ctx, next)
	if err != nil {
		t.Fatalf("Update: %v", err)
	}
	if updated.StreamChunkMB != 8 || lastApplied.ThumbnailPreset != "low" || appliedCount != 3 {
		t.Fatalf("unexpected update state: updated=%+v applied=%+v count=%d", updated, lastApplied, appliedCount)
	}

	// Reload in a fresh service instance
	svc2 := NewService(db)
	reloaded, err := svc2.Load(ctx)
	if err != nil {
		t.Fatalf("svc2.Load: %v", err)
	}
	if reloaded.StreamChunkMB != 8 || reloaded.X2BoostMultiplier != 2.0 || reloaded.ComicWindowSize != 14 {
		t.Fatalf("expected persisted settings on reload, got %+v", reloaded)
	}
	if cv := svc2.ClientView(); cv.ImagesPageSize != 36 || cv.DefaultPlaybackRate != 1.5 {
		t.Fatalf("unexpected client view: %+v", cv)
	}
}
