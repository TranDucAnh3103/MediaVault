package jobs

import (
	"context"
	"errors"
	"log/slog"

	"mediavault/internal/library"
	"mediavault/internal/media"
	"mediavault/internal/playback"
	"mediavault/internal/storage"
	"mediavault/internal/thumbnail"
)

// RegisterMediaPipeline wires the Phase 3 probe, thumbnail, and library-scan handlers onto q.
func RegisterMediaPipeline(
	q *Queue,
	store *storage.Manager,
	repo *media.Repository,
	prober media.Prober,
	thumbGen *thumbnail.Generator,
	scanner *library.Scanner,
	logger *slog.Logger,
) {
	q.Register(JobTypeProbe, func(ctx context.Context, j Job) error {
		m, err := repo.GetByID(ctx, j.MediaID)
		if errors.Is(err, media.ErrNotFound) {
			return nil
		}
		if err != nil {
			return err
		}

		absPath, err := store.ResolveLibraryPath(m.StorageKey)
		if err != nil {
			_ = repo.MarkMetadataError(ctx, m.ID, "invalid_storage_key")
			return MarkPermanent(err, "invalid_storage_key")
		}

		probeRes, err := prober.Probe(ctx, absPath)
		if err != nil {
			code := "probe_failed"
			if errors.Is(err, media.ErrNoVideoStream) {
				code = "no_video_stream"
			}
			if errors.Is(err, media.ErrProbeFailed) || errors.Is(err, media.ErrNoVideoStream) {
				_ = repo.MarkMetadataError(ctx, m.ID, code)
				return MarkPermanent(err, code)
			}
			if j.Attempts >= j.MaxAttempts {
				_ = repo.MarkMetadataError(ctx, m.ID, code)
			}
			return err
		}

		if err := repo.UpdateMetadataFromProbe(ctx, m.ID, probeRes); err != nil {
			return err
		}

		if _, _, err := q.Enqueue(ctx, JobTypeThumbnail, m.ID); err != nil && logger != nil {
			logger.Warn("enqueue thumbnail after probe failed", slog.String("media_id", m.ID), slog.String("error", err.Error()))
		}
		return nil
	})

	q.Register(JobTypeThumbnail, func(ctx context.Context, j Job) error {
		m, err := repo.GetByID(ctx, j.MediaID)
		if errors.Is(err, media.ErrNotFound) {
			return nil
		}
		if err != nil {
			return err
		}

		absPath, err := store.ResolveLibraryPath(m.StorageKey)
		if err != nil {
			_ = repo.MarkThumbnailError(ctx, m.ID, "invalid_storage_key")
			return MarkPermanent(err, "invalid_storage_key")
		}

		res, err := thumbGen.Generate(ctx, m.ID, absPath, m.DurationMs)
		if err != nil {
			code := "thumbnail_failed"
			if errors.Is(err, thumbnail.ErrThumbnailFailed) {
				_ = repo.MarkThumbnailError(ctx, m.ID, code)
				return MarkPermanent(err, code)
			}
			if j.Attempts >= j.MaxAttempts {
				_ = repo.MarkThumbnailError(ctx, m.ID, code)
			}
			return err
		}

		return repo.UpdateThumbnailReady(ctx, m.ID, res.ThumbnailKey, res.MIME, res.Width, res.Height, res.SizeBytes)
	})

	q.Register(JobTypeScan, func(ctx context.Context, j Job) error {
		if scanner == nil {
			return nil
		}
		rep, err := scanner.Scan(ctx)
		if err != nil {
			return err
		}
		if logger != nil {
			logger.Info("library scan completed",
				slog.Int("files_statted", rep.FilesStatted),
				slog.Int("discovered_new", rep.DiscoveredNew),
				slog.Int("skipped_unchanged", rep.SkippedUnchanged),
				slog.Int("marked_stale", rep.MarkedStale),
				slog.Int("marked_missing", rep.MarkedMissing),
				slog.Int64("duration_ms", rep.DurationMs),
			)
		}
		return nil
	})
}

// RegisterRemuxHandler wires optional stream-copy MP4 remuxing onto q.
func RegisterRemuxHandler(
	q *Queue,
	store *storage.Manager,
	repo *media.Repository,
	remuxer *playback.Remuxer,
	logger *slog.Logger,
) {
	q.Register(JobTypeRemux, func(ctx context.Context, j Job) error {
		if remuxer == nil {
			return MarkPermanent(errors.New("remuxer not configured"), "remuxer_unavailable")
		}
		m, err := repo.GetByID(ctx, j.MediaID)
		if errors.Is(err, media.ErrNotFound) {
			return nil
		}
		if err != nil {
			return err
		}
		if !playback.IsRemuxFeasible(m.Container, m.VideoCodec, m.AudioCodec) {
			return MarkPermanent(errors.New("codecs incompatible with MP4 stream copy"), "remux_not_feasible")
		}
		absPath, err := store.ResolveLibraryPath(m.StorageKey)
		if err != nil {
			return MarkPermanent(err, "invalid_storage_key")
		}
		res, err := remuxer.RemuxToMP4(ctx, m.ID, absPath)
		if err != nil {
			if errors.Is(err, playback.ErrRemuxFailed) {
				return MarkPermanent(err, "remux_failed")
			}
			return err
		}
		if logger != nil {
			logger.Info("remux variant ready",
				slog.String("media_id", m.ID),
				slog.String("variant", res.VariantKey),
				slog.Int64("size_bytes", res.SizeBytes),
				slog.Int64("duration_ms", res.DurationMs),
			)
		}
		return nil
	})
}
