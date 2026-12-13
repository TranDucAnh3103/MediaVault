package httpapi_test

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"testing"

	"mediavault/internal/auth"
	"mediavault/internal/comics"
	"mediavault/internal/config"
	"mediavault/internal/database"
	httpapi "mediavault/internal/http"
	"mediavault/internal/images"
	"mediavault/internal/jobs"
	"mediavault/internal/media"
	"mediavault/internal/playback"
	"mediavault/internal/storage"
	"mediavault/internal/streaming"
	"mediavault/internal/upload"
	"mediavault/internal/xsync"
)

func TestAdminJobsIncludesAndClearsXSyncJobs(t *testing.T) {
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

	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	store, err := storage.NewManager(storage.Options{
		DataRoot:      cfg.DataRoot,
		LibraryDir:    cfg.LibraryDir,
		StagingDir:    cfg.StagingDir,
		ThumbnailsDir: cfg.ThumbnailsDir,
		BackupsDir:    cfg.BackupsDir,
		QuotaBytes:    cfg.StorageQuotaBytes,
		DiskChecker: &mutableDiskChecker{
			stats: storage.DiskStats{TotalBytes: 500 << 30, AvailableBytes: 400 << 30},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := store.Init(); err != nil {
		t.Fatal(err)
	}

	ctx := context.Background()
	db, err := database.Open(ctx, cfg.DBPath, cfg.SQLiteJournalMode)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Migrate(ctx); err != nil {
		t.Fatal(err)
	}

	authSvc := auth.NewService(db, cfg.SessionTTL)
	mediaRepo := media.NewRepository(db)
	comicRepo := comics.NewRepository(db)
	imageRepo := images.NewRepository(db)
	jobQueue := jobs.NewQueue(db, jobs.Options{MaxPending: cfg.JobQueueMaxPending}, logger)
	upSvc := upload.NewService(db, store, upload.Options{
		ChunkSize:     cfg.UploadChunkSize,
		MaxFileSize:   cfg.UploadMaxFileSize,
		MaxConcurrent: cfg.UploadMaxConcurrent,
		SessionTTL:    cfg.UploadSessionTTL,
	}, logger)
	playbackSvc := playback.NewService(db, store, mediaRepo, cfg.CompletionThresholdPct)
	streamDeliverer := streaming.NewDeliverer(cfg.StreamDeliveryMode, cfg.NginxInternalPrefix, store, nil)
	xSvc := xsync.NewService(db, store, comicRepo, imageRepo, xsync.Options{}, logger)

	srv := httpapi.NewServer(httpapi.Deps{
		Config:   cfg,
		DB:       db,
		Storage:  store,
		Auth:     authSvc,
		Upload:   upSvc,
		Media:    mediaRepo,
		Comics:   comicRepo,
		Images:   imageRepo,
		Jobs:     jobQueue,
		Playback: playbackSvc,
		Stream:   streamDeliverer,
		XSync:    xSvc,
		Logger:   logger,
	})
	httpSrv := httptest.NewServer(srv.Handler())
	defer httpSrv.Close()

	h := &testHarness{authSvc: authSvc, httpSrv: httpSrv}
	client := newCookieClient(t)
	bootstrapAndLogin(t, h, client, "correct-owner-passphrase-123")

	nowStr := "2026-12-13T00:00:00Z"
	if _, err := db.SQL.ExecContext(ctx, `
		INSERT INTO x_sync_jobs (id, source, status, total_items, imported_items, skipped_items, failed_items, current_item, created_at, updated_at)
		VALUES
		('xjob_run_1', 'catalog_download', 'running', 10, 3, 1, 0, '[5/10] @creator — Sample', ?, ?),
		('xjob_done_1', 'catalog_download', 'completed', 2, 2, 0, 0, '', ?, ?)`,
		nowStr, nowStr, nowStr, nowStr,
	); err != nil {
		t.Fatal(err)
	}

	resp, err := client.Get(httpSrv.URL + "/api/v1/admin/jobs")
	if err != nil {
		t.Fatal(err)
	}
	var payload struct {
		XJobs  []xsync.SyncJob `json:"x_jobs"`
		XStats xsync.JobStats  `json:"x_stats"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()

	if payload.XStats.Running != 1 || payload.XStats.Total != 2 || len(payload.XJobs) != 2 {
		t.Fatalf("expected x_stats running=1 total=2 and 2 x_jobs, got stats=%+v len=%d", payload.XStats, len(payload.XJobs))
	}

	delReq, _ := http.NewRequest(http.MethodDelete, httpSrv.URL+"/api/v1/admin/jobs", nil)
	delResp, err := client.Do(delReq)
	if err != nil {
		t.Fatal(err)
	}
	_ = delResp.Body.Close()
	if delResp.StatusCode != http.StatusOK {
		t.Fatalf("DELETE /api/v1/admin/jobs status = %d", delResp.StatusCode)
	}

	afterStats, err := xSvc.GetJobStats(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if afterStats.Total != 1 || afterStats.Running != 1 {
		t.Fatalf("expected only running x job to remain after clear, got %+v", afterStats)
	}
}
