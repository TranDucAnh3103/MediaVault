package jobs

import (
	"context"
	"errors"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"mediavault/internal/database"
	"mediavault/internal/storage"
)

func openJobsTestDB(t *testing.T) *database.DB {
	t.Helper()
	ctx := context.Background()
	db, err := database.Open(ctx, filepath.Join(t.TempDir(), "jobs.db"), "WAL")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if _, err := db.Migrate(ctx); err != nil {
		t.Fatal(err)
	}
	return db
}

func TestQueue_BoundedPendingAndConcurrencyLimit(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	db := openJobsTestDB(t)
	q := NewQueue(db, Options{
		MaxPending:           3,
		ProbeConcurrency:     1,
		ThumbnailConcurrency: 1,
		ScanConcurrency:      1,
		JobTimeout:           10 * time.Second,
	}, nil)

	var activeThumbs atomic.Int32
	var maxObserved atomic.Int32
	var doneCount atomic.Int32

	q.Register(JobTypeThumbnail, func(ctx context.Context, j Job) error {
		cur := activeThumbs.Add(1)
		for {
			prev := maxObserved.Load()
			if cur <= prev || maxObserved.CompareAndSwap(prev, cur) {
				break
			}
		}
		time.Sleep(15 * time.Millisecond)
		activeThumbs.Add(-1)
		doneCount.Add(1)
		return nil
	})

	// Seed 6 media rows and enqueue 6 thumbnail jobs while queue MaxPending=3.
	for i := 0; i < 6; i++ {
		id, _ := storage.NewOpaqueID()
		now := time.Now().UTC().Format(time.RFC3339Nano)
		_, err := db.SQL.Exec(`
			INSERT INTO media (id, title, original_filename, storage_key, created_at, updated_at)
			VALUES (?, 't', 't.mp4', ?, ?, ?)`, id, "library/a/b/"+id+".mp4", now, now)
		if err != nil {
			t.Fatal(err)
		}
		j, created, err := q.Enqueue(ctx, JobTypeThumbnail, id)
		if err != nil || !created {
			t.Fatalf("enqueue %d failed: created=%v err=%v", i, created, err)
		}
		if i >= 3 && j.Status != StatusDeferred {
			t.Fatalf("expected job %d to be deferred when MaxPending=3, got %s", i, j.Status)
		}
	}

	if err := q.Start(ctx); err != nil {
		t.Fatal(err)
	}
	defer q.Stop()

	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if doneCount.Load() == 6 {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if doneCount.Load() != 6 {
		t.Fatalf("expected all 6 jobs completed, got %d", doneCount.Load())
	}
	if maxObserved.Load() != 1 {
		t.Fatalf("expected max concurrent thumbnail jobs = 1, observed %d", maxObserved.Load())
	}
}

func TestQueue_PermanentErrorStopsRetryAndManualRetryWorks(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	db := openJobsTestDB(t)
	q := NewQueue(db, Options{MaxPending: 10, ProbeConcurrency: 1, JobTimeout: 5 * time.Second}, nil)

	id, _ := storage.NewOpaqueID()
	now := time.Now().UTC().Format(time.RFC3339Nano)
	_, err := db.SQL.Exec(`INSERT INTO media (id, title, original_filename, storage_key, created_at, updated_at) VALUES (?, 'c', 'c.mp4', 'library/00/00/c.mp4', ?, ?)`, id, now, now)
	if err != nil {
		t.Fatal(err)
	}

	var runs atomic.Int32
	shouldFail := atomic.Bool{}
	shouldFail.Store(true)
	q.Register(JobTypeProbe, func(ctx context.Context, j Job) error {
		runs.Add(1)
		if shouldFail.Load() {
			return MarkPermanent(errors.New("corrupt"), "corrupt_media")
		}
		return nil
	})

	j, _, err := q.Enqueue(ctx, JobTypeProbe, id)
	if err != nil {
		t.Fatal(err)
	}
	if err := q.Start(ctx); err != nil {
		t.Fatal(err)
	}
	defer q.Stop()

	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		st, _ := q.Stats(ctx)
		if st.Failed == 1 {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}
	if runs.Load() != 1 {
		t.Fatalf("expected permanent error to stop after 1 run, got %d", runs.Load())
	}

	shouldFail.Store(false)
	if _, err := q.RetryJob(ctx, j.ID); err != nil {
		t.Fatal(err)
	}
	deadline = time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		st, _ := q.Stats(ctx)
		if st.Failed == 0 && st.Queued == 0 && st.Running == 0 {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}
	if runs.Load() != 2 {
		t.Fatalf("expected manual retry to run job again, runs=%d", runs.Load())
	}
}

func TestQueue_ThumbnailAndRemuxShareSingleFFmpegSlot(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	db := openJobsTestDB(t)
	q := NewQueue(db, Options{MaxPending: 10, ThumbnailConcurrency: 1, JobTimeout: 5 * time.Second}, nil)

	var activeFFmpeg atomic.Int32
	var maxObserved atomic.Int32
	var totalDone atomic.Int32

	record := func() {
		cur := activeFFmpeg.Add(1)
		for {
			prev := maxObserved.Load()
			if cur <= prev || maxObserved.CompareAndSwap(prev, cur) {
				break
			}
		}
		time.Sleep(25 * time.Millisecond)
		activeFFmpeg.Add(-1)
		totalDone.Add(1)
	}

	q.Register(JobTypeThumbnail, func(context.Context, Job) error { record(); return nil })
	q.Register(JobTypeRemux, func(context.Context, Job) error { record(); return nil })

	for i := 0; i < 2; i++ {
		id, _ := storage.NewOpaqueID()
		now := time.Now().UTC().Format(time.RFC3339Nano)
		_, _ = db.SQL.Exec(`INSERT INTO media (id, title, original_filename, storage_key, created_at, updated_at) VALUES (?, 'x', 'x.mkv', ?, ?, ?)`,
			id, "library/00/00/"+id+".mkv", now, now)
		_, _, _ = q.Enqueue(ctx, JobTypeThumbnail, id)
		_, _, _ = q.Enqueue(ctx, JobTypeRemux, id)
	}

	if err := q.Start(ctx); err != nil {
		t.Fatal(err)
	}
	defer q.Stop()

	deadline := time.Now().Add(4 * time.Second)
	for time.Now().Before(deadline) {
		if totalDone.Load() == 4 {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}
	if totalDone.Load() != 4 {
		t.Fatalf("expected 4 jobs completed, got %d", totalDone.Load())
	}
	if maxObserved.Load() != 1 {
		t.Fatalf("thumbnail and remux ran concurrently (maxObserved=%d)", maxObserved.Load())
	}
}
