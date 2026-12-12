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

func TestRemuxer_MKVToMP4StreamCopy(t *testing.T) {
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

	id, _ := storage.NewOpaqueID()
	origKey, _ := store.NewLibraryKey(id, "clip.mkv")
	origAbs, err := store.EnsureLibraryParentDir(origKey)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(filepath.Join("..", "..", "..", "tests", "fixtures", "sample_h264_aac.mkv"))
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(origAbs, raw, 0o640); err != nil {
		t.Fatal(err)
	}

	nowStr := time.Now().UTC().Format(time.RFC3339Nano)
	_, err = db.SQL.Exec(`
		INSERT INTO media (id, title, original_filename, storage_key, container, video_codec, audio_codec, metadata_status, media_status, created_at, updated_at)
		VALUES (?, 'MKV Clip', 'clip.mkv', ?, 'matroska', 'h264', 'aac', 'ready', 'ready', ?, ?)`,
		id, origKey, nowStr, nowStr,
	)
	if err != nil {
		t.Fatal(err)
	}

	remuxer := NewRemuxer(db, store, media.NewFFprobeRunner("ffprobe"), "ffmpeg")
	res, err := remuxer.RemuxToMP4(ctx, id, origAbs)
	if err != nil {
		t.Fatalf("RemuxToMP4 failed: %v", err)
	}
	if res.VariantKey != "remux-mp4" || res.SizeBytes <= 0 {
		t.Fatalf("unexpected remux result: %+v", res)
	}

	// Original MKV must remain untouched.
	origInfo, err := store.StatLibrary(origKey)
	if err != nil || origInfo.Size() != int64(len(raw)) {
		t.Fatalf("original file altered or missing: size=%d err=%v", origInfo.Size(), err)
	}
}
