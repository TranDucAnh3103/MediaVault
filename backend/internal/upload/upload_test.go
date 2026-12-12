package upload

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"mediavault/internal/database"
	"mediavault/internal/storage"
)

type fakeDiskChecker struct {
	stats storage.DiskStats
	err   error
}

func (f fakeDiskChecker) Stat(string) (storage.DiskStats, error) {
	return f.stats, f.err
}

func newTestUploadEnv(t *testing.T, checker storage.DiskSpaceChecker) (*database.DB, *storage.Manager, *Service) {
	t.Helper()
	ctx := context.Background()
	root := t.TempDir()

	db, err := database.Open(ctx, filepath.Join(root, "database", "mv.db"), "WAL")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if _, err := db.Migrate(ctx); err != nil {
		t.Fatal(err)
	}

	if checker == nil {
		checker = fakeDiskChecker{stats: storage.DiskStats{TotalBytes: 100 << 30, AvailableBytes: 80 << 30}}
	}
	store, err := storage.NewManager(storage.Options{
		DataRoot:       root,
		MinFreePercent: 10,
		MinFreeBytes:   1 << 20,
		DiskChecker:    checker,
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := store.Init(); err != nil {
		t.Fatal(err)
	}

	svc := NewService(db, store, Options{
		ChunkSize:     1024,
		MaxFileSize:   100 << 20,
		MaxConcurrent: 1,
		SessionTTL:    time.Hour,
		FsyncMode:     "finalize",
	}, nil)
	return db, store, svc
}

func TestSequentialUploadAndReconcile(t *testing.T) {
	ctx := context.Background()
	db, store, svc := newTestUploadEnv(t, nil)

	payload := bytes.Repeat([]byte("MEDIAVAULT-TEST-CHUNK-"), 200)
	sum := sha256.Sum256(payload)
	sumHex := hex.EncodeToString(sum[:])

	sess, err := svc.CreateSession(ctx, CreateInput{
		OriginalFilename: "clip.mp4",
		ExpectedSize:     int64(len(payload)),
		ChecksumSHA256:   sumHex,
	})
	if err != nil {
		t.Fatal(err)
	}

	// Wrong offset rejected without corrupting staging.
	if _, err := svc.AppendChunk(ctx, sess.ID, 10, bytes.NewReader(payload[:10]), 10); err == nil {
		t.Fatal("expected OffsetMismatchError")
	}

	mid := len(payload) / 2
	sess, err = svc.AppendChunk(ctx, sess.ID, 0, bytes.NewReader(payload[:mid]), int64(mid))
	if err != nil {
		t.Fatal(err)
	}
	if sess.ReceivedOffset != int64(mid) {
		t.Fatalf("expected offset %d, got %d", mid, sess.ReceivedOffset)
	}

	// Simulate crash tail written to staging beyond DB offset.
	sf, err := store.OpenStagingForWrite(sess.StagingKey)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = sf.Seek(0, 2)
	_, _ = sf.WriteString("uncommitted-crash-tail")
	_ = sf.Close()

	rep, err := svc.Reconcile(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if rep.TruncatedStaging != 1 {
		t.Fatalf("expected 1 truncated staging file, got %+v", rep)
	}

	// Resume remaining bytes after reconcile.
	sess, err = svc.AppendChunk(ctx, sess.ID, int64(mid), bytes.NewReader(payload[mid:]), int64(len(payload)-mid))
	if err != nil {
		t.Fatal(err)
	}

	res, err := svc.CompleteSession(ctx, sess.ID, "")
	if err != nil {
		t.Fatal(err)
	}
	if res.SHA256 != sumHex || res.SizeBytes != int64(len(payload)) {
		t.Fatalf("unexpected complete result: %+v", res)
	}

	// Idempotent complete.
	res2, err := svc.CompleteSession(ctx, sess.ID, "")
	if err != nil || !res2.AlreadyCompleted || res2.MediaID != res.MediaID {
		t.Fatalf("expected idempotent completion, got %+v (err=%v)", res2, err)
	}

	var count int
	if err := db.SQL.QueryRowContext(ctx, `SELECT COUNT(*) FROM media WHERE id = ?`, res.MediaID).Scan(&count); err != nil || count != 1 {
		t.Fatalf("expected 1 media row, got %d (err=%v)", count, err)
	}
}

func TestReconcileCrashBetweenRenameAndDBCommit(t *testing.T) {
	ctx := context.Background()
	db, _, svc := newTestUploadEnv(t, nil)

	payload := []byte("ftypisom-crash-boundary-payload")
	sess, err := svc.CreateSession(ctx, CreateInput{
		OriginalFilename: "boundary.mp4",
		ExpectedSize:     int64(len(payload)),
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.AppendChunk(ctx, sess.ID, 0, bytes.NewReader(payload), int64(len(payload))); err != nil {
		t.Fatal(err)
	}

	svc.afterRenameHook = func() error {
		return errors.New("simulated process crash before DB commit")
	}
	if _, err := svc.CompleteSession(ctx, sess.ID, ""); err == nil {
		t.Fatal("expected simulated crash error")
	}

	var mediaCount int
	if err := db.SQL.QueryRowContext(ctx, `SELECT COUNT(*) FROM media`).Scan(&mediaCount); err != nil {
		t.Fatal(err)
	}
	if mediaCount != 0 {
		t.Fatalf("expected 0 media rows before reconcile, got %d", mediaCount)
	}

	svc.afterRenameHook = nil
	rep, err := svc.Reconcile(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if rep.FinalizedRecovered != 1 {
		t.Fatalf("expected FinalizedRecovered=1, got %+v", rep)
	}

	if err := db.SQL.QueryRowContext(ctx, `SELECT COUNT(*) FROM media`).Scan(&mediaCount); err != nil || mediaCount != 1 {
		t.Fatalf("expected 1 media row after reconcile, got %d (err=%v)", mediaCount, err)
	}

	reloaded, err := svc.GetSession(ctx, sess.ID)
	if err != nil {
		t.Fatal(err)
	}
	if reloaded.Status != StatusCompleted || reloaded.TargetMediaID == "" {
		t.Fatalf("expected session completed after reconcile, got %+v", reloaded)
	}
}

func TestListActiveSessions(t *testing.T) {
	ctx := context.Background()
	db, store, _ := newTestUploadEnv(t, nil)
	svc := NewService(db, store, Options{ChunkSize: 64 * 1024, MaxConcurrent: 2}, nil)

	s1, err := svc.CreateSession(ctx, CreateInput{
		OriginalFilename: "one.mp4",
		ExpectedSize:     100,
	})
	if err != nil {
		t.Fatal(err)
	}
	s2, err := svc.CreateSession(ctx, CreateInput{
		OriginalFilename: "two.mp4",
		ExpectedSize:     100,
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := svc.CancelSession(ctx, s1.ID); err != nil {
		t.Fatal(err)
	}

	active, err := svc.ListActiveSessions(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(active) != 1 || active[0].ID != s2.ID {
		t.Fatalf("expected only active session %s, got %+v", s2.ID, active)
	}
}
