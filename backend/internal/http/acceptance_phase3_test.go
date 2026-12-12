package httpapi_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"image/jpeg"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"golang.org/x/image/webp"

	"mediavault/internal/auth"
	"mediavault/internal/config"
	"mediavault/internal/database"
	httpapi "mediavault/internal/http"
	"mediavault/internal/jobs"
	"mediavault/internal/library"
	"mediavault/internal/media"
	"mediavault/internal/observability"
	"mediavault/internal/playback"
	"mediavault/internal/storage"
	"mediavault/internal/streaming"
	"mediavault/internal/thumbnail"
	"mediavault/internal/upload"
)

type phase3Harness struct {
	*testHarness
	repo     *media.Repository
	prober   media.Prober
	thumbGen *thumbnail.Generator
	scanner  *library.Scanner
	jobs     *jobs.Queue
	cancel   context.CancelFunc
}

type phase3Opts struct {
	cfgMod   func(*config.Config)
	prober   media.Prober
	thumbOpt func(*thumbnail.Options)
}

func newPhase3Harness(t *testing.T, opts phase3Opts) *phase3Harness {
	t.Helper()
	root := t.TempDir()
	cfg, err := config.LoadFromEnv(func(k string) string {
		if k == "MEDIAVAULT_DATA_ROOT" {
			return root
		}
		return ""
	})
	if err != nil {
		t.Fatal(err)
	}
	if opts.cfgMod != nil {
		opts.cfgMod(&cfg)
	}

	var logBuf bytes.Buffer
	logger := observability.NewLogger(&logBuf, slog.LevelDebug)
	disk := &mutableDiskChecker{
		stats: storage.DiskStats{TotalBytes: 500 << 30, AvailableBytes: 400 << 30},
	}

	store, err := storage.NewManager(storage.Options{
		DataRoot:       cfg.DataRoot,
		LibraryDir:     cfg.LibraryDir,
		StagingDir:     cfg.StagingDir,
		ThumbnailsDir:  cfg.ThumbnailsDir,
		BackupsDir:     cfg.BackupsDir,
		MinFreePercent: cfg.MinFreePercent,
		MinFreeBytes:   cfg.MinFreeBytes,
		DiskChecker:    disk,
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := store.Init(); err != nil {
		t.Fatal(err)
	}

	ctx, cancel := context.WithCancel(context.Background())
	db, err := database.Open(ctx, cfg.DBPath, cfg.SQLiteJournalMode)
	if err != nil {
		cancel()
		t.Fatal(err)
	}
	if _, err := db.Migrate(ctx); err != nil {
		cancel()
		_ = db.Close()
		t.Fatal(err)
	}

	authSvc := auth.NewService(db, cfg.SessionTTL)
	repo := media.NewRepository(db)

	prober := opts.prober
	if prober == nil {
		prober = media.NewFFprobeRunner(cfg.FFprobePath)
	}

	thumbOpts := thumbnail.Options{
		FFmpegPath:  cfg.FFmpegPath,
		MaxWidth:    cfg.ThumbnailMaxWidth,
		MaxHeight:   cfg.ThumbnailMaxHeight,
		WebPQuality: cfg.ThumbnailWebPQuality,
	}
	if opts.thumbOpt != nil {
		opts.thumbOpt(&thumbOpts)
	}
	thumbGen := thumbnail.NewGenerator(store, thumbOpts)

	jobQueue := jobs.NewQueue(db, jobs.Options{
		MaxPending:           cfg.JobQueueMaxPending,
		ProbeConcurrency:     cfg.ProbeConcurrency,
		ThumbnailConcurrency: cfg.ThumbnailConcurrency,
		ScanConcurrency:      1,
		JobTimeout:           cfg.JobTimeout,
	}, logger)

	scanner := library.NewScanner(db, store, func(scanCtx context.Context, mediaID string) error {
		_, _, err := jobQueue.Enqueue(scanCtx, jobs.JobTypeProbe, mediaID)
		return err
	}, jobQueue.ActivePlayback, logger)

	jobs.RegisterMediaPipeline(jobQueue, store, repo, prober, thumbGen, scanner, logger)
	remuxer := playback.NewRemuxer(db, store, prober, cfg.FFmpegPath)
	jobs.RegisterRemuxHandler(jobQueue, store, repo, remuxer, logger)

	playbackSvc := playback.NewService(db, store, repo, cfg.CompletionThresholdPct)
	streamDeliverer := streaming.NewDeliverer(cfg.StreamDeliveryMode, cfg.NginxInternalPrefix, store, jobQueue.AddActivePlayback)

	upSvc := upload.NewService(db, store, upload.Options{
		ChunkSize:     cfg.UploadChunkSize,
		MaxFileSize:   cfg.UploadMaxFileSize,
		MaxConcurrent: cfg.UploadMaxConcurrent,
		SessionTTL:    cfg.UploadSessionTTL,
		FsyncMode:     cfg.UploadFsyncMode,
	}, logger)
	upSvc.SetOnFinalize(func(finCtx context.Context, mediaID string) {
		_, _, _ = jobQueue.Enqueue(finCtx, jobs.JobTypeProbe, mediaID)
	})

	apiSrv := httpapi.NewServer(httpapi.Deps{
		Config:   cfg,
		DB:       db,
		Storage:  store,
		Auth:     authSvc,
		Upload:   upSvc,
		Media:    repo,
		Jobs:     jobQueue,
		Playback: playbackSvc,
		Stream:   streamDeliverer,
		Logger:   logger,
	})
	ts := httptest.NewServer(apiSrv.Handler())

	if err := jobQueue.Start(ctx); err != nil {
		cancel()
		ts.Close()
		_ = db.Close()
		t.Fatal(err)
	}

	t.Cleanup(func() {
		cancel()
		jobQueue.Stop()
		ts.Close()
		_ = db.Close()
	})

	return &phase3Harness{
		testHarness: &testHarness{
			cfg:     cfg,
			db:      db,
			store:   store,
			authSvc: authSvc,
			upSvc:   upSvc,
			apiSrv:  apiSrv,
			httpSrv: ts,
			logBuf:  &logBuf,
			disk:    disk,
		},
		repo:     repo,
		prober:   prober,
		thumbGen: thumbGen,
		scanner:  scanner,
		jobs:     jobQueue,
		cancel:   cancel,
	}
}

func uploadFixtureHTTP(t *testing.T, h *testHarness, client *http.Client, fixtureName, uploadName string) string {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("..", "..", "..", "tests", "fixtures", fixtureName))
	if err != nil {
		t.Fatal(err)
	}
	sess := createUploadHTTP(t, client, h.httpSrv.URL, map[string]any{
		"original_filename": uploadName,
		"expected_size":     len(raw),
	})
	patchChunkHTTP(t, client, h.httpSrv.URL, sess.ID, 0, raw, http.StatusOK)
	res := completeUploadHTTP(t, client, h.httpSrv.URL, sess.ID, "")
	return res.MediaID
}

func waitForMediaCondition(t *testing.T, client *http.Client, baseURL, mediaID string, pred func(media.Media) bool) media.Media {
	t.Helper()
	deadline := time.Now().Add(15 * time.Second)
	for time.Now().Before(deadline) {
		resp, err := client.Get(baseURL + "/api/v1/media/" + mediaID)
		if err == nil {
			var m media.Media
			if decErr := json.NewDecoder(resp.Body).Decode(&m); decErr == nil && resp.StatusCode == http.StatusOK {
				_ = resp.Body.Close()
				if pred(m) {
					return m
				}
			} else {
				_ = resp.Body.Close()
			}
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for media %s condition", mediaID)
	return media.Media{}
}

func waitForJobsIdle(t *testing.T, q *jobs.Queue) {
	t.Helper()
	deadline := time.Now().Add(15 * time.Second)
	for time.Now().Before(deadline) {
		st, err := q.Stats(context.Background())
		if err == nil && st.Queued == 0 && st.Deferred == 0 && st.Running == 0 {
			return
		}
		time.Sleep(40 * time.Millisecond)
	}
	t.Fatal("timed out waiting for job queue to go idle")
}

func TestAC03_01_FFprobeMetadata(t *testing.T) {
	h := newPhase3Harness(t, phase3Opts{})
	client := newCookieClient(t)
	bootstrapAndLogin(t, h.testHarness, client, "correct-horse-battery-staple")

	mp4ID := uploadFixtureHTTP(t, h.testHarness, client, "sample_hd_landscape.mp4", "hd.mp4")
	mkvID := uploadFixtureHTTP(t, h.testHarness, client, "sample_h264_aac.mkv", "clip.mkv")

	m1 := waitForMediaCondition(t, client, h.httpSrv.URL, mp4ID, func(m media.Media) bool {
		return m.MetadataStatus == media.MetaReady
	})
	if m1.Container != "mp4" || m1.Width != 1280 || m1.Height != 720 || m1.VideoCodec != "h264" || m1.AudioCodec != "aac" || len(m1.Streams) < 2 {
		t.Fatalf("unexpected mp4 metadata: %+v", m1)
	}

	m2 := waitForMediaCondition(t, client, h.httpSrv.URL, mkvID, func(m media.Media) bool {
		return m.MetadataStatus == media.MetaReady
	})
	if m2.Container != "matroska" || m2.Width != 640 || m2.Height != 360 || m2.VideoCodec != "h264" || m2.AudioCodec != "aac" {
		t.Fatalf("unexpected mkv metadata: %+v", m2)
	}
}

func TestAC03_02_WebPStandard(t *testing.T) {
	h := newPhase3Harness(t, phase3Opts{})
	client := newCookieClient(t)
	bootstrapAndLogin(t, h.testHarness, client, "correct-horse-battery-staple")

	id := uploadFixtureHTTP(t, h.testHarness, client, "sample_hd_landscape.mp4", "landscape.mp4")
	m := waitForMediaCondition(t, client, h.httpSrv.URL, id, func(m media.Media) bool {
		return m.ThumbnailStatus == media.ThumbReady
	})
	if m.ThumbnailMime != "image/webp" || m.ThumbnailWidth != 640 || m.ThumbnailHeight != 360 || m.PosterURL == "" {
		t.Fatalf("unexpected poster metadata: %+v", m)
	}

	resp, err := client.Get(h.httpSrv.URL + m.PosterURL)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("poster status = %d", resp.StatusCode)
	}
	if resp.Header.Get("Content-Type") != "image/webp" {
		t.Fatalf("expected image/webp Content-Type, got %q", resp.Header.Get("Content-Type"))
	}
	if resp.Header.Get("Cache-Control") != "private, max-age=2592000, immutable" {
		t.Fatalf("unexpected Cache-Control: %q", resp.Header.Get("Cache-Control"))
	}
	img, err := webp.Decode(resp.Body)
	if err != nil {
		t.Fatalf("decode webp failed: %v", err)
	}
	if img.Bounds().Dx() != 640 || img.Bounds().Dy() != 360 {
		t.Fatalf("unexpected decoded poster dimensions: %dx%d", img.Bounds().Dx(), img.Bounds().Dy())
	}
}

func TestAC03_03_PortraitAnd4x3(t *testing.T) {
	h := newPhase3Harness(t, phase3Opts{})
	client := newCookieClient(t)
	bootstrapAndLogin(t, h.testHarness, client, "correct-horse-battery-staple")

	pID := uploadFixtureHTTP(t, h.testHarness, client, "sample_portrait.mp4", "portrait.mp4")
	fID := uploadFixtureHTTP(t, h.testHarness, client, "sample_4x3.mp4", "classic.mp4")

	mp := waitForMediaCondition(t, client, h.httpSrv.URL, pID, func(m media.Media) bool {
		return m.ThumbnailStatus == media.ThumbReady
	})
	if mp.ThumbnailHeight != 360 || mp.ThumbnailWidth < 200 || mp.ThumbnailWidth > 205 {
		t.Fatalf("expected portrait poster ~203x360 without distortion, got %dx%d", mp.ThumbnailWidth, mp.ThumbnailHeight)
	}

	mf := waitForMediaCondition(t, client, h.httpSrv.URL, fID, func(m media.Media) bool {
		return m.ThumbnailStatus == media.ThumbReady
	})
	if mf.ThumbnailWidth != 480 || mf.ThumbnailHeight != 360 {
		t.Fatalf("expected 4:3 poster 480x360, got %dx%d", mf.ThumbnailWidth, mf.ThumbnailHeight)
	}
}

func TestAC03_04_WebPUnsupportedFallback(t *testing.T) {
	h := newPhase3Harness(t, phase3Opts{
		thumbOpt: func(o *thumbnail.Options) {
			o.ForceDisableWebP = true
		},
	})
	client := newCookieClient(t)
	bootstrapAndLogin(t, h.testHarness, client, "correct-horse-battery-staple")

	id := uploadFixtureHTTP(t, h.testHarness, client, "sample_hd_landscape.mp4", "fallback.mp4")
	m := waitForMediaCondition(t, client, h.httpSrv.URL, id, func(m media.Media) bool {
		return m.ThumbnailStatus == media.ThumbReady
	})
	if m.ThumbnailMime != "image/jpeg" || m.MediaStatus != media.StatusReady {
		t.Fatalf("expected jpeg fallback with ready media, got %+v", m)
	}

	resp, err := client.Get(h.httpSrv.URL + m.PosterURL)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.Header.Get("Content-Type") != "image/jpeg" {
		t.Fatalf("expected image/jpeg Content-Type, got %q", resp.Header.Get("Content-Type"))
	}
	img, err := jpeg.Decode(resp.Body)
	if err != nil || img.Bounds().Dx() != 640 || img.Bounds().Dy() != 360 {
		t.Fatalf("expected valid 640x360 jpeg, err=%v bounds=%v", err, img.Bounds())
	}
}

func TestAC03_05_ShortAndCorruptVideo(t *testing.T) {
	h := newPhase3Harness(t, phase3Opts{})
	client := newCookieClient(t)
	bootstrapAndLogin(t, h.testHarness, client, "correct-horse-battery-staple")

	shortID := uploadFixtureHTTP(t, h.testHarness, client, "sample_short.mp4", "short.mp4")
	ms := waitForMediaCondition(t, client, h.httpSrv.URL, shortID, func(m media.Media) bool {
		return m.MetadataStatus == media.MetaReady && m.ThumbnailStatus == media.ThumbReady
	})
	if ms.ThumbnailWidth != 320 || ms.ThumbnailHeight != 240 {
		t.Fatalf("expected short 320x240 without upscale, got %dx%d", ms.ThumbnailWidth, ms.ThumbnailHeight)
	}

	corruptID := uploadFixtureHTTP(t, h.testHarness, client, "sample_corrupt.mp4", "corrupt.mp4")
	mc := waitForMediaCondition(t, client, h.httpSrv.URL, corruptID, func(m media.Media) bool {
		return m.MetadataStatus == media.MetaError
	})
	if mc.MediaStatus != media.StatusMetadataError || mc.MetadataError == "" {
		t.Fatalf("expected metadata_error on corrupt upload, got %+v", mc)
	}

	waitForJobsIdle(t, h.jobs)
	jobList, err := h.jobs.ListJobs(context.Background(), 20)
	if err != nil {
		t.Fatal(err)
	}
	for _, j := range jobList {
		if j.MediaID == corruptID && j.JobType == jobs.JobTypeProbe {
			if j.Status != jobs.StatusFailed || j.Attempts != 1 {
				t.Fatalf("expected permanent probe failure with 1 attempt (no infinite retry), got %+v", j)
			}
		}
	}

	// Verify original corrupt file is retained on disk.
	stored, err := h.repo.GetByID(context.Background(), corruptID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := h.store.StatLibrary(stored.StorageKey); err != nil {
		t.Fatalf("expected corrupt original file retained on disk, got %v", err)
	}
}

func TestAC03_06_ThumbnailIndependent(t *testing.T) {
	h := newPhase3Harness(t, phase3Opts{
		thumbOpt: func(o *thumbnail.Options) {
			o.FFmpegPath = "nonexistent-ffmpeg-binary-for-test"
		},
	})
	client := newCookieClient(t)
	bootstrapAndLogin(t, h.testHarness, client, "correct-horse-battery-staple")

	id := uploadFixtureHTTP(t, h.testHarness, client, "sample_hd_landscape.mp4", "thumb_fail.mp4")
	m := waitForMediaCondition(t, client, h.httpSrv.URL, id, func(m media.Media) bool {
		return m.MetadataStatus == media.MetaReady && m.ThumbnailStatus == media.ThumbError
	})
	if m.MediaStatus != media.StatusReady {
		t.Fatalf("media_status must remain ready when thumbnail fails, got %q", m.MediaStatus)
	}

	// Poster returns 404 cleanly.
	resp, err := client.Get(h.httpSrv.URL + "/api/v1/media/" + id + "/poster")
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusNotFound {
		t.Fatalf("expected 404 when poster error, got %d", resp.StatusCode)
	}
}

func TestAC03_07_NoThumbnailOnListRequest(t *testing.T) {
	h := newPhase3Harness(t, phase3Opts{})
	client := newCookieClient(t)
	bootstrapAndLogin(t, h.testHarness, client, "correct-horse-battery-staple")

	h.jobs.Pause()
	now := time.Now().UTC().Format(time.RFC3339Nano)
	id, _ := storage.NewOpaqueID()
	if _, err := h.db.SQL.Exec(`
		INSERT INTO media (id, title, original_filename, storage_key, metadata_status, thumbnail_status, media_status, created_at, updated_at)
		VALUES (?, 'PendingItem', 'p.mp4', 'library/00/00/p.mp4', 'ready', 'pending', 'ready', ?, ?)`,
		id, now, now,
	); err != nil {
		t.Fatal(err)
	}

	for i := 0; i < 5; i++ {
		resp, err := client.Get(h.httpSrv.URL + "/api/v1/media?limit=10")
		if err != nil {
			t.Fatal(err)
		}
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("list media status = %d", resp.StatusCode)
		}
	}

	jobList, err := h.jobs.ListJobs(context.Background(), 50)
	if err != nil {
		t.Fatal(err)
	}
	if len(jobList) != 0 {
		t.Fatalf("expected 0 jobs created by GET /media, got %d", len(jobList))
	}
}

func TestAC03_08_JobConcurrency(t *testing.T) {
	h := newPhase3Harness(t, phase3Opts{
		cfgMod: func(c *config.Config) {
			c.ThumbnailConcurrency = 1
			c.JobQueueMaxPending = 4
		},
	})
	// Replace thumbnail handler with a concurrency-measuring wrapper.
	var active atomic.Int32
	var maxSeen atomic.Int32
	var completed atomic.Int32
	h.jobs.Register(jobs.JobTypeThumbnail, func(ctx context.Context, j jobs.Job) error {
		cur := active.Add(1)
		for {
			prev := maxSeen.Load()
			if cur <= prev || maxSeen.CompareAndSwap(prev, cur) {
				break
			}
		}
		time.Sleep(25 * time.Millisecond)
		active.Add(-1)
		completed.Add(1)
		return nil
	})

	for i := 0; i < 8; i++ {
		id, _ := storage.NewOpaqueID()
		now := time.Now().UTC().Format(time.RFC3339Nano)
		if _, err := h.db.SQL.Exec(`
			INSERT INTO media (id, title, original_filename, storage_key, metadata_status, thumbnail_status, media_status, created_at, updated_at)
			VALUES (?, 'JobItem', 'j.mp4', ?, 'ready', 'pending', 'ready', ?, ?)`,
			id, "library/00/00/"+id+".mp4", now, now,
		); err != nil {
			t.Fatal(err)
		}
		if _, _, err := h.jobs.Enqueue(context.Background(), jobs.JobTypeThumbnail, id); err != nil {
			t.Fatal(err)
		}
	}

	waitForJobsIdle(t, h.jobs)
	if completed.Load() != 8 {
		t.Fatalf("expected 8 completed jobs, got %d", completed.Load())
	}
	if maxSeen.Load() != 1 {
		t.Fatalf("expected max concurrent thumbnail jobs = 1, observed %d", maxSeen.Load())
	}
}

func TestAC03_09_OutputAtomicity(t *testing.T) {
	h := newPhase3Harness(t, phase3Opts{})
	h.thumbGen.SetBeforeRenameHookForTest(func() error {
		return errors.New("simulated kill before poster rename")
	})

	client := newCookieClient(t)
	bootstrapAndLogin(t, h.testHarness, client, "correct-horse-battery-staple")

	id := uploadFixtureHTTP(t, h.testHarness, client, "sample_hd_landscape.mp4", "atomic_poster.mp4")
	m := waitForMediaCondition(t, client, h.httpSrv.URL, id, func(m media.Media) bool {
		return m.MetadataStatus == media.MetaReady && m.ThumbnailStatus == media.ThumbError
	})
	if m.PosterURL != "" {
		t.Fatalf("expected empty poster_url on aborted rename, got %q", m.PosterURL)
	}

	// Simulate an orphan .tmp.webp file and verify startup cleanup removes it.
	orphanKey, _ := h.store.NewThumbnailTempKey(id, ".webp")
	orphanAbs, err := h.store.EnsureThumbnailParentDir(orphanKey)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(orphanAbs, []byte("partial"), 0o640); err != nil {
		t.Fatal(err)
	}
	removed, err := h.thumbGen.CleanupStaleTempFiles()
	if err != nil || removed != 1 {
		t.Fatalf("expected 1 stale temp file removed, got %d (err=%v)", removed, err)
	}
}

type spyProber struct {
	inner media.Prober
	calls atomic.Int32
}

func (s *spyProber) Probe(ctx context.Context, absPath string) (media.ProbeResult, error) {
	s.calls.Add(1)
	return s.inner.Probe(ctx, absPath)
}

func copyFixtureToLibrary(t *testing.T, libDir, relPath, fixtureName string) string {
	t.Helper()
	src := filepath.Join("..", "..", "..", "tests", "fixtures", fixtureName)
	raw, err := os.ReadFile(src)
	if err != nil {
		t.Fatal(err)
	}
	dst := filepath.Join(libDir, filepath.FromSlash(relPath))
	if err := os.MkdirAll(filepath.Dir(dst), 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(dst, raw, 0o640); err != nil {
		t.Fatal(err)
	}
	return dst
}

func TestAC04_01_to_04_ScannerLifecycle(t *testing.T) {
	spy := &spyProber{inner: media.NewFFprobeRunner("ffprobe")}
	h := newPhase3Harness(t, phase3Opts{prober: spy})
	client := newCookieClient(t)
	bootstrapAndLogin(t, h.testHarness, client, "correct-horse-battery-staple")

	// AC-04-01: mixed files in library dir
	mp4Path := copyFixtureToLibrary(t, h.store.LibraryDir, "inbox/clip.mp4", "sample_h264_aac.mp4")
	_ = copyFixtureToLibrary(t, h.store.LibraryDir, "inbox/movie.mkv", "sample_h264_aac.mkv")
	if err := os.WriteFile(filepath.Join(h.store.LibraryDir, "inbox", "readme.txt"), []byte("text"), 0o640); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(h.store.LibraryDir, "inbox", "cover.jpg"), []byte("img"), 0o640); err != nil {
		t.Fatal(err)
	}

	resp, err := client.Post(h.httpSrv.URL+"/api/v1/admin/scan", "application/json", nil)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusAccepted {
		t.Fatalf("admin scan status = %d, want 202", resp.StatusCode)
	}
	waitForJobsIdle(t, h.jobs)

	listRes, err := h.repo.List(context.Background(), media.ListFilter{Limit: 20})
	if err != nil || len(listRes.Items) != 2 {
		t.Fatalf("expected 2 video media items imported, got %d (err=%v)", len(listRes.Items), err)
	}
	for _, it := range listRes.Items {
		if it.MediaStatus != media.StatusReady {
			t.Fatalf("expected imported item ready, got %+v", it)
		}
	}
	if spy.calls.Load() != 2 {
		t.Fatalf("expected 2 probe calls after first import, got %d", spy.calls.Load())
	}

	// AC-04-02: second scan skips unchanged files without probing
	rep2, err := h.scanner.Scan(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if rep2.SkippedUnchanged != 2 || rep2.DiscoveredNew != 0 || spy.calls.Load() != 2 {
		t.Fatalf("expected second scan to skip unchanged without probing, got rep=%+v probes=%d", rep2, spy.calls.Load())
	}

	// AC-04-03: changing size/mtime re-probes only that file
	altBytes, err := os.ReadFile(filepath.Join("..", "..", "..", "tests", "fixtures", "sample_hd_landscape.mp4"))
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(mp4Path, altBytes, 0o640); err != nil {
		t.Fatal(err)
	}
	future := time.Now().Add(3 * time.Second)
	_ = os.Chtimes(mp4Path, future, future)

	rep3, err := h.scanner.Scan(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	waitForJobsIdle(t, h.jobs)
	if rep3.MarkedStale != 1 || spy.calls.Load() != 3 {
		t.Fatalf("expected 1 stale file re-probed (total 3), got rep=%+v probes=%d", rep3, spy.calls.Load())
	}

	// AC-04-04: removing file marks missing_file while preserving DB record & collection relation
	col, err := h.repo.CreateCollection(context.Background(), "KeepHistory", "", false)
	if err != nil {
		t.Fatal(err)
	}
	var targetID string
	for _, it := range listRes.Items {
		if it.OriginalFilename == "clip.mp4" {
			targetID = it.ID
		}
	}
	if err := h.repo.AddCollectionItem(context.Background(), col.ID, targetID); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(mp4Path); err != nil {
		t.Fatal(err)
	}

	rep4, err := h.scanner.Scan(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if rep4.MarkedMissing != 1 {
		t.Fatalf("expected MarkedMissing=1, got %+v", rep4)
	}
	gotMissing, err := h.repo.GetByID(context.Background(), targetID)
	if err != nil || gotMissing.MediaStatus != media.StatusMissingFile || len(gotMissing.Collections) != 1 {
		t.Fatalf("expected preserved missing_file with collection link, got %+v (err=%v)", gotMissing, err)
	}
	if _, err := os.Stat(mp4Path); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("expected deleted file not to be recreated")
	}
}

func TestAC04_05_SymlinkEscape(t *testing.T) {
	h := newPhase3Harness(t, phase3Opts{})
	outside := t.TempDir()
	outsideFile := filepath.Join(outside, "secret.mp4")
	if err := os.WriteFile(outsideFile, []byte("outside-video"), 0o640); err != nil {
		t.Fatal(err)
	}

	linkPath := filepath.Join(h.store.LibraryDir, "escape.mp4")
	if err := os.Symlink(outsideFile, linkPath); err != nil {
		t.Skipf("symlink creation not permitted in this environment: %v", err)
	}

	rep, err := h.scanner.Scan(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if rep.SkippedSymlinks != 1 || rep.DiscoveredNew != 0 {
		t.Fatalf("expected symlink skipped and 0 discovered, got %+v", rep)
	}
}

func TestAC04_06_LargeDirectoryAndAC04_07_ConcurrentPlayback(t *testing.T) {
	spy := &spyProber{inner: media.NewFFprobeRunner("ffprobe")}
	h := newPhase3Harness(t, phase3Opts{
		cfgMod: func(c *config.Config) {
			c.JobQueueMaxPending = 15
		},
		prober: spy,
	})
	h.jobs.Pause()

	client := newCookieClient(t)
	bootstrapAndLogin(t, h.testHarness, client, "correct-horse-battery-staple")

	// Seed 120 video files in subdirectories.
	for i := 0; i < 120; i++ {
		p := filepath.Join(h.store.LibraryDir, fmt.Sprintf("dir_%02d", i/20), fmt.Sprintf("vid_%03d.mp4", i))
		if err := os.MkdirAll(filepath.Dir(p), 0o750); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte("placeholder-mp4"), 0o640); err != nil {
			t.Fatal(err)
		}
	}

	// Simulate active playback during scan (AC-04-07).
	h.jobs.AddActivePlayback(1)
	rep, err := h.scanner.Scan(context.Background())
	h.jobs.AddActivePlayback(-1)
	if err != nil {
		t.Fatal(err)
	}
	if rep.DiscoveredNew != 120 {
		t.Fatalf("expected 120 discovered files, got %+v", rep)
	}

	// Verify active queued count is bounded at MaxPending=15 while overflow is deferred.
	st, err := h.jobs.Stats(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if st.Queued != 15 || st.Deferred != 105 {
		t.Fatalf("expected bounded Queued=15 and Deferred=105, got %+v", st)
	}

	// Verify GET /api/v1/media returns paginated page immediately without blocking or probing.
	resp, err := client.Get(h.httpSrv.URL + "/api/v1/media?limit=20")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		raw, _ := io.ReadAll(resp.Body)
		t.Fatalf("GET /media status = %d, body = %s", resp.StatusCode, string(raw))
	}
	var page media.ListResult
	if err := json.NewDecoder(resp.Body).Decode(&page); err != nil {
		t.Fatal(err)
	}
	if len(page.Items) != 20 || !page.HasMore || page.NextCursor == "" {
		t.Fatalf("unexpected paginated list response: len=%d hasMore=%v", len(page.Items), page.HasMore)
	}
}
