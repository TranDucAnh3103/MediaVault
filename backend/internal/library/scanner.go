package library

import (
	"context"
	"fmt"
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"time"

	"mediavault/internal/database"
	"mediavault/internal/media"
	"mediavault/internal/storage"
)

// ScanReport summarizes one incremental scan pass over LibraryDir.
type ScanReport struct {
	FilesStatted     int   `json:"files_statted"`
	DiscoveredNew    int   `json:"discovered_new"`
	SkippedUnchanged int   `json:"skipped_unchanged"`
	SkippedNonVideo  int   `json:"skipped_non_video"`
	SkippedSymlinks  int   `json:"skipped_symlinks"`
	MarkedStale      int   `json:"marked_stale"`
	MarkedMissing    int   `json:"marked_missing"`
	DurationMs       int64 `json:"duration_ms"`
}

// Scanner performs incremental, symlink-safe library reconciliation using path + size + mtime.
type Scanner struct {
	db               *database.DB
	storage          *storage.Manager
	enqueueProbe     func(ctx context.Context, mediaID string) error
	activePlaybackFn func() int32
	logger           *slog.Logger
	nowFunc          func() time.Time
}

// NewScanner constructs an incremental library Scanner.
func NewScanner(
	db *database.DB,
	store *storage.Manager,
	enqueueProbe func(ctx context.Context, mediaID string) error,
	activePlaybackFn func() int32,
	logger *slog.Logger,
) *Scanner {
	return &Scanner{
		db:               db,
		storage:          store,
		enqueueProbe:     enqueueProbe,
		activePlaybackFn: activePlaybackFn,
		logger:           logger,
		nowFunc:          func() time.Time { return time.Now().UTC() },
	}
}

type existingMediaRow struct {
	id              string
	storageKey      string
	sizeBytes       int64
	fileMtimeNs     int64
	mediaStatus     string
	metadataStatus  string
	thumbnailStatus string
}

// Scan reconciles LibraryDir against SQLite without re-probing unchanged files or following symlinks.
func (s *Scanner) Scan(ctx context.Context) (ScanReport, error) {
	start := time.Now()
	var report ScanReport

	// Purge legacy soft-deleted rows and their disk assets first so deleted storage keys never block rescans
	// and disk quota is always reclaimed accurately.
	repo := media.NewRepository(s.db)
	if purged, err := repo.PurgeSoftDeleted(ctx); err != nil {
		return report, fmt.Errorf("purge soft-deleted media before scan: %w", err)
	} else {
		for _, assets := range purged {
			for _, k := range assets.StorageKeys {
				if strings.HasPrefix(k, "external://") {
					continue
				}
				_ = s.storage.RemoveLibraryFile(k)
			}
			if assets.ThumbnailKey != "" {
				_ = s.storage.RemoveThumbnail(assets.ThumbnailKey)
			}
		}
	}

	existing, err := s.loadExistingMedia(ctx)
	if err != nil {
		return report, err
	}
	seenIDs := make(map[string]struct{}, len(existing))

	libraryAbs, err := filepath.Abs(s.storage.LibraryDir)
	if err != nil {
		return report, fmt.Errorf("abs library dir: %w", err)
	}

	err = s.walkNoSymlinks(ctx, libraryAbs, libraryAbs, func(fullPath string, info os.FileInfo) error {
		report.FilesStatted++
		if !storage.IsAllowedVideoFilename(info.Name()) {
			report.SkippedNonVideo++
			return nil
		}

		rel, err := filepath.Rel(libraryAbs, fullPath)
		if err != nil || rel == "." || strings.HasPrefix(rel, "..") {
			return nil
		}
		storageKey := "library/" + filepath.ToSlash(rel)
		sizeBytes := info.Size()
		mtimeNs := info.ModTime().UnixNano()

		if row, ok := existing[storageKey]; ok {
			seenIDs[row.id] = struct{}{}
			if row.sizeBytes == sizeBytes && row.fileMtimeNs == mtimeNs {
				if row.mediaStatus == media.StatusMissingFile {
					if err := s.restoreMissingStatus(ctx, row); err != nil {
						return err
					}
				} else {
					report.SkippedUnchanged++
				}
				return nil
			}

			if err := s.markFileChanged(ctx, row.id, sizeBytes, mtimeNs); err != nil {
				return err
			}
			if s.enqueueProbe != nil {
				if err := s.enqueueProbe(ctx, row.id); err != nil {
					return err
				}
			}
			report.MarkedStale++
			return nil
		}

		mediaID, err := s.insertDiscoveredMedia(ctx, info.Name(), storageKey, sizeBytes, mtimeNs)
		if err != nil {
			return err
		}
		seenIDs[mediaID] = struct{}{}
		if s.enqueueProbe != nil {
			if err := s.enqueueProbe(ctx, mediaID); err != nil {
				return err
			}
		}
		report.DiscoveredNew++
		return nil
	}, &report)
	if err != nil {
		report.DurationMs = time.Since(start).Milliseconds()
		return report, err
	}

	// Mark records whose files disappeared from disk as missing_file without deleting DB rows.
	nowStr := s.nowFunc().Format(time.RFC3339Nano)
	for _, row := range existing {
		if strings.HasPrefix(row.storageKey, "external://") {
			continue
		}
		if _, ok := seenIDs[row.id]; ok {
			continue
		}
		if row.mediaStatus == media.StatusMissingFile {
			continue
		}
		if err := database.RetryBusy(ctx, func() error {
			_, err := s.db.SQL.ExecContext(ctx,
				`UPDATE media SET media_status = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL`,
				media.StatusMissingFile, nowStr, row.id,
			)
			return err
		}); err != nil {
			report.DurationMs = time.Since(start).Milliseconds()
			return report, err
		}
		report.MarkedMissing++
	}

	report.DurationMs = time.Since(start).Milliseconds()
	return report, nil
}

func (s *Scanner) walkNoSymlinks(
	ctx context.Context,
	libraryAbs string,
	dirAbs string,
	onFile func(fullPath string, info os.FileInfo) error,
	report *ScanReport,
) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if s.activePlaybackFn != nil && s.activePlaybackFn() > 0 {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(10 * time.Millisecond):
		}
	}

	entries, err := os.ReadDir(dirAbs)
	if err != nil {
		return fmt.Errorf("read dir %q: %w", dirAbs, err)
	}

	variantsRoot := filepath.Join(libraryAbs, "variants")
	for _, entry := range entries {
		if err := ctx.Err(); err != nil {
			return err
		}
		fullPath := filepath.Join(dirAbs, entry.Name())
		if fullPath == variantsRoot {
			continue
		}
		info, err := os.Lstat(fullPath)
		if err != nil {
			continue
		}
		if isSymlinkMode(info.Mode()) {
			report.SkippedSymlinks++
			continue
		}
		if info.IsDir() {
			if err := s.walkNoSymlinks(ctx, libraryAbs, fullPath, onFile, report); err != nil {
				return err
			}
			continue
		}
		if !info.Mode().IsRegular() {
			continue
		}
		if err := onFile(fullPath, info); err != nil {
			return err
		}
	}
	return nil
}

func isSymlinkMode(mode fs.FileMode) bool {
	return mode&os.ModeSymlink != 0
}

func (s *Scanner) loadExistingMedia(ctx context.Context) (map[string]existingMediaRow, error) {
	rows, err := s.db.SQL.QueryContext(ctx, `
		SELECT id, storage_key, size_bytes, file_mtime_ns, media_status, metadata_status, thumbnail_status
		FROM media WHERE deleted_at IS NULL`,
	)
	if err != nil {
		return nil, fmt.Errorf("load existing media for scan: %w", err)
	}
	defer rows.Close()

	out := make(map[string]existingMediaRow)
	for rows.Next() {
		var r existingMediaRow
		if err := rows.Scan(&r.id, &r.storageKey, &r.sizeBytes, &r.fileMtimeNs, &r.mediaStatus, &r.metadataStatus, &r.thumbnailStatus); err != nil {
			return nil, err
		}
		out[r.storageKey] = r
	}
	return out, rows.Err()
}

func (s *Scanner) restoreMissingStatus(ctx context.Context, row existingMediaRow) error {
	restored := media.StatusProcessingMetadata
	if row.metadataStatus == media.MetaReady {
		restored = media.StatusReady
	} else if row.metadataStatus == media.MetaError {
		restored = media.StatusMetadataError
	}
	nowStr := s.nowFunc().Format(time.RFC3339Nano)
	return database.RetryBusy(ctx, func() error {
		_, err := s.db.SQL.ExecContext(ctx,
			`UPDATE media SET media_status = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL`,
			restored, nowStr, row.id,
		)
		return err
	})
}

func (s *Scanner) markFileChanged(ctx context.Context, mediaID string, sizeBytes, mtimeNs int64) error {
	nowStr := s.nowFunc().Format(time.RFC3339Nano)
	return database.RetryBusy(ctx, func() error {
		_, err := s.db.SQL.ExecContext(ctx, `
			UPDATE media
			SET size_bytes = ?, file_mtime_ns = ?, metadata_status = ?, media_status = ?, updated_at = ?
			WHERE id = ? AND deleted_at IS NULL`,
			sizeBytes, mtimeNs, media.MetaPending, media.StatusProcessingMetadata, nowStr, mediaID,
		)
		return err
	})
}

func (s *Scanner) insertDiscoveredMedia(ctx context.Context, filename, storageKey string, sizeBytes, mtimeNs int64) (string, error) {
	mediaID, err := storage.NewOpaqueID()
	if err != nil {
		return "", err
	}
	variantID, err := storage.NewOpaqueID()
	if err != nil {
		return "", err
	}
	title := strings.TrimSuffix(filename, filepath.Ext(filename))
	if strings.TrimSpace(title) == "" {
		title = filename
	}
	nowStr := s.nowFunc().Format(time.RFC3339Nano)

	err = database.RetryBusy(ctx, func() error {
		tx, err := s.db.SQL.BeginTx(ctx, nil)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO media (
				id, title, original_filename, storage_key, container, mime_type,
				size_bytes, metadata_status, thumbnail_status, media_status,
				file_mtime_ns, created_at, updated_at
			) VALUES (?, ?, ?, ?, '', '', ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(storage_key) DO NOTHING`,
			mediaID, title, filename, storageKey, sizeBytes,
			media.MetaPending, media.ThumbPending, media.StatusProcessingMetadata,
			mtimeNs, nowStr, nowStr,
		); err != nil {
			_ = tx.Rollback()
			return err
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO media_variants (
				id, media_id, variant_key, storage_key, size_bytes, is_ready, created_at
			) VALUES (?, ?, 'original', ?, ?, 0, ?)
			ON CONFLICT(storage_key) DO NOTHING`,
			variantID, mediaID, storageKey, sizeBytes, nowStr,
		); err != nil {
			_ = tx.Rollback()
			return err
		}
		return tx.Commit()
	})
	if err != nil {
		return "", err
	}
	return mediaID, nil
}
