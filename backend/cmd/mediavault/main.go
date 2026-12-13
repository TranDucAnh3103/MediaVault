package main

import (
	"bufio"
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"mediavault/internal/auth"
	"mediavault/internal/comics"
	"mediavault/internal/config"
	"mediavault/internal/database"
	"mediavault/internal/driveimport"
	httpapi "mediavault/internal/http"
	"mediavault/internal/images"
	"mediavault/internal/jobs"
	"mediavault/internal/library"
	"mediavault/internal/media"
	"mediavault/internal/observability"
	"mediavault/internal/playback"
	"mediavault/internal/settings"
	"mediavault/internal/storage"
	"mediavault/internal/streaming"
	"mediavault/internal/thumbnail"
	"mediavault/internal/upload"
	"mediavault/internal/xsync"
)

func main() {
	if err := run(os.Args[1:], os.Stdin, os.Stdout, os.Stderr); err != nil {
		fmt.Fprintf(os.Stderr, "mediavault: %v\n", err)
		os.Exit(1)
	}
}

func run(args []string, stdin io.Reader, stdout, stderr io.Writer) error {
	subcmd := "serve"
	subArgs := args
	if len(args) > 0 && !strings.HasPrefix(args[0], "-") {
		subcmd = args[0]
		subArgs = args[1:]
	}

	cfg, err := config.Load()
	if err != nil {
		return err
	}
	level, err := observability.ParseLogLevel(cfg.LogLevel)
	if err != nil {
		return err
	}
	logger := observability.NewLogger(stderr, level)

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	store, err := storage.NewManager(storage.Options{
		DataRoot:       cfg.DataRoot,
		LibraryDir:     cfg.LibraryDir,
		ComicsDir:      cfg.ComicsDir,
		ImagesDir:      cfg.ImagesDir,
		StagingDir:     cfg.StagingDir,
		ThumbnailsDir:  cfg.ThumbnailsDir,
		BackupsDir:     cfg.BackupsDir,
		MinFreePercent: cfg.MinFreePercent,
		MinFreeBytes:   cfg.MinFreeBytes,
		QuotaBytes:     cfg.StorageQuotaBytes,
	})
	if err != nil {
		return err
	}
	if err := store.Init(); err != nil {
		return err
	}

	db, err := database.Open(ctx, cfg.DBPath, cfg.SQLiteJournalMode)
	if err != nil {
		return err
	}
	defer db.Close()

	migVer, err := db.Migrate(ctx)
	if err != nil {
		return err
	}

	var savedQuotaStr string
	if qerr := db.SQL.QueryRowContext(ctx, `SELECT value FROM app_settings WHERE key = 'storage_quota_bytes'`).Scan(&savedQuotaStr); qerr == nil {
		if qval, perr := strconv.ParseUint(strings.TrimSpace(savedQuotaStr), 10, 64); perr == nil && qval >= config.MinStorageQuotaBytes {
			store.SetQuotaBytes(qval)
		}
	}

	authSvc := auth.NewService(db, cfg.SessionTTL)
	if cfg.OTPEnabled() {
		authSvc.ConfigureOTP(auth.OTPConfig{
			AllowedEmails:  cfg.OwnerEmails,
			TTL:            cfg.OTPTTL,
			ResendCooldown: cfg.OTPResendCooldown,
			MaxAttempts:    cfg.OTPMaxAttempts,
			Mailer: auth.NewSMTPMailer(auth.SMTPConfig{
				Host:      cfg.SMTPHost,
				Port:      cfg.SMTPPort,
				Username:  cfg.SMTPUser,
				Password:  cfg.SMTPPass,
				FromEmail: cfg.SMTPFromEmail,
				FromName:  cfg.SMTPFromName,
			}),
		})
	}

	switch subcmd {
	case "bootstrap-owner":
		fs := flag.NewFlagSet("bootstrap-owner", flag.ContinueOnError)
		fs.SetOutput(stderr)
		fromStdin := fs.Bool("password-stdin", false, "Read owner password from stdin")
		if err := fs.Parse(subArgs); err != nil {
			return err
		}
		var pw string
		if *fromStdin {
			reader := bufio.NewReader(stdin)
			line, err := reader.ReadString('\n')
			if err != nil && !errors.Is(err, io.EOF) {
				return fmt.Errorf("read password from stdin: %w", err)
			}
			pw = strings.TrimRight(line, "\r\n")
		} else {
			pw = os.Getenv("MEDIAVAULT_OWNER_PASSWORD")
		}
		if pw == "" {
			return errors.New("owner password required via --password-stdin or MEDIAVAULT_OWNER_PASSWORD")
		}
		if err := authSvc.BootstrapOwner(ctx, pw); err != nil {
			return err
		}
		fmt.Fprintln(stdout, "owner credentials created")
		return nil

	case "serve":
		sameFS, err := store.SameFilesystem()
		if err != nil {
			return fmt.Errorf("verify staging/library filesystem: %w", err)
		}
		if !sameFS {
			logger.Warn("staging and library directories are on different filesystems; atomic rename is not guaranteed")
		}

		mediaRepo := media.NewRepository(db)
		comicRepo := comics.NewRepository(db)
		imageRepo := images.NewRepository(db)
		prober := media.NewFFprobeRunner(cfg.FFprobePath)
		thumbGen := thumbnail.NewGenerator(store, thumbnail.Options{
			FFmpegPath:  cfg.FFmpegPath,
			MaxWidth:    cfg.ThumbnailMaxWidth,
			MaxHeight:   cfg.ThumbnailMaxHeight,
			WebPQuality: cfg.ThumbnailWebPQuality,
		})

		if removed, cerr := thumbGen.CleanupStaleTempFiles(); cerr != nil {
			logger.Warn("cleanup stale thumbnail temp files", slog.String("error", cerr.Error()))
		} else if removed > 0 {
			logger.Info("cleaned stale thumbnail temp files", slog.Int("count", removed))
		}

		ffprobeVer, probeErr := prober.CheckAvailable(ctx)
		if probeErr != nil {
			logger.Warn("ffprobe check failed", slog.String("error", probeErr.Error()))
		}
		ffmpegVer, webpSupported, ffmpegErr := thumbGen.CheckAvailable(ctx)
		if ffmpegErr != nil {
			logger.Warn("ffmpeg check failed", slog.String("error", ffmpegErr.Error()))
		}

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

		jobs.RegisterMediaPipeline(jobQueue, store, mediaRepo, prober, thumbGen, scanner, logger)
		remuxer := playback.NewRemuxer(db, store, prober, cfg.FFmpegPath)
		jobs.RegisterRemuxHandler(jobQueue, store, mediaRepo, remuxer, logger)

		playbackSvc := playback.NewService(db, store, mediaRepo, cfg.CompletionThresholdPct)
		streamDeliverer := streaming.NewDeliverer(cfg.StreamDeliveryMode, cfg.NginxInternalPrefix, store, jobQueue.AddActivePlayback)

		uploadSvc := upload.NewService(db, store, upload.Options{
			ChunkSize:     cfg.UploadChunkSize,
			MaxFileSize:   cfg.UploadMaxFileSize,
			MaxConcurrent: cfg.UploadMaxConcurrent,
			SessionTTL:    cfg.UploadSessionTTL,
			FsyncMode:     cfg.UploadFsyncMode,
		}, logger)
		uploadSvc.SetOnFinalize(func(finCtx context.Context, mediaID string) {
			if _, _, err := jobQueue.Enqueue(finCtx, jobs.JobTypeProbe, mediaID); err != nil {
				logger.Warn("enqueue probe after finalize failed", slog.String("media_id", mediaID), slog.String("error", err.Error()))
			}
		})

		driveSvc := driveimport.NewService(db, store, driveimport.Options{
			DefaultAPIKey: cfg.GoogleDriveAPIKey,
		}, logger)
		driveSvc.SetComicsRepo(comicRepo)
		driveSvc.SetImagesRepo(imageRepo)
		driveSvc.SetOnFinalize(func(finCtx context.Context, mediaID string) {
			if _, _, err := jobQueue.Enqueue(finCtx, jobs.JobTypeProbe, mediaID); err != nil {
				logger.Warn("enqueue probe after drive import failed", slog.String("media_id", mediaID), slog.String("error", err.Error()))
			}
		})

		xSyncSvc := xsync.NewService(db, store, comicRepo, imageRepo, xsync.Options{}, logger)
		xSyncSvc.SetOnFinalize(func(finCtx context.Context, mediaID string) {
			if _, _, err := jobQueue.Enqueue(finCtx, jobs.JobTypeProbe, mediaID); err != nil {
				logger.Warn("enqueue probe after X import failed", slog.String("media_id", mediaID), slog.String("error", err.Error()))
			}
		})

		settingsSvc := settings.NewService(db)
		settingsSvc.SetOnApply(func(st settings.RuntimeSettings) {
			streamDeliverer.SetChunkBytes(int64(st.StreamChunkMB) << 20)
			streamDeliverer.SetBoostMultiplier(st.X2BoostMultiplier)
			spec := settings.ThumbnailSpecFor(st.ThumbnailPreset)
			thumbGen.SetPreset(spec.MaxWidth, spec.MaxHeight, spec.Quality)
			uploadSvc.SetChunkSize(int64(st.UploadChunkMB) << 20)
			playbackSvc.SetCompletionThreshold(float64(st.CompletionThresholdPct))
			jobQueue.SetJobTimeout(time.Duration(st.JobTimeoutSeconds) * time.Second)
		})
		if _, err := settingsSvc.Load(ctx); err != nil {
			logger.Warn("load runtime settings failed, using defaults", slog.String("error", err.Error()))
		}

		rep, err := uploadSvc.Reconcile(ctx)
		if err != nil {
			return fmt.Errorf("startup upload reconciliation: %w", err)
		}
		cleaned, err := uploadSvc.CleanupExpired(ctx)
		if err != nil {
			logger.Warn("expired upload cleanup error", slog.String("error", err.Error()))
		} else {
			rep.ExpiredCleaned = cleaned
		}
		_, _ = authSvc.CleanupExpiredSessions(ctx)
		_, _ = authSvc.CleanupExpiredOTPs(ctx)

		logger.Info("mediavault starting",
			slog.String("listen_addr", cfg.ListenAddr),
			slog.String("sqlite_version", db.RuntimeVersion),
			slog.String("journal_mode", db.JournalMode),
			slog.Int("migration_version", migVer),
			slog.Bool("otp_enabled", cfg.OTPEnabled()),
			slog.String("ffprobe_version", ffprobeVer),
			slog.String("ffmpeg_version", ffmpegVer),
			slog.Bool("webp_supported", webpSupported),
			slog.Int("reconciled_finalized", rep.FinalizedRecovered),
			slog.Int("reconciled_truncated", rep.TruncatedStaging),
		)

		apiSrv := httpapi.NewServer(httpapi.Deps{
			Config:      cfg,
			DB:          db,
			Storage:     store,
			Auth:        authSvc,
			Upload:      uploadSvc,
			Media:       mediaRepo,
			Comics:      comicRepo,
			Images:      imageRepo,
			Jobs:        jobQueue,
			Playback:    playbackSvc,
			Stream:      streamDeliverer,
			DriveImport: driveSvc,
			Settings:    settingsSvc,
			XSync:       xSyncSvc,
			Logger:      logger,
		})
		httpSrv := httpapi.NewHTTPServer(cfg.ListenAddr, apiSrv)

		errCh := make(chan error, 1)
		go func() {
			if err := httpSrv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
				errCh <- err
			}
			close(errCh)
		}()

		if err := jobQueue.Start(ctx); err != nil {
			return err
		}
		if err := driveSvc.Start(ctx); err != nil {
			return err
		}
		if err := xSyncSvc.Start(ctx); err != nil {
			return err
		}
		if cfg.ScanOnStart {
			if _, _, err := jobQueue.Enqueue(ctx, jobs.JobTypeScan, ""); err != nil {
				logger.Warn("enqueue startup scan failed", slog.String("error", err.Error()))
			}
		}

		select {
		case err := <-errCh:
			xSyncSvc.Stop()
			driveSvc.Stop()
			jobQueue.Stop()
			return err
		case <-ctx.Done():
			shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			httpErr := httpSrv.Shutdown(shutdownCtx)
			xSyncSvc.Stop()
			driveSvc.Stop()
			jobQueue.Stop()
			return httpErr
		}

	case "backup":
		fs := flag.NewFlagSet("backup", flag.ContinueOnError)
		fs.SetOutput(stderr)
		defaultOut := filepath.Join(cfg.BackupsDir, fmt.Sprintf("mediavault-%s.db", time.Now().UTC().Format("20060102T150405Z")))
		outFlag := fs.String("out", defaultOut, "Output path for consistent SQLite backup")
		if err := fs.Parse(subArgs); err != nil {
			return err
		}
		if err := db.BackupTo(ctx, *outFlag); err != nil {
			return err
		}
		fmt.Fprintln(stdout, filepath.Clean(*outFlag))
		return nil

	default:
		return fmt.Errorf("unknown subcommand %q (supported: serve, bootstrap-owner, backup)", subcmd)
	}
}
