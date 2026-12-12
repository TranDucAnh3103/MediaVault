package upload

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"time"

	"mediavault/internal/database"
)

// ReconcileReport summarizes crash-recovery actions performed at startup.
type ReconcileReport struct {
	FinalizedRecovered int
	RevertedFinalizing int
	TruncatedStaging   int
	AdjustedOffsets    int
	MarkedFailed       int
	ExpiredCleaned     int
}

// Reconcile repairs incomplete upload states left by an abrupt server crash or kill.
func (s *Service) Reconcile(ctx context.Context) (ReconcileReport, error) {
	var report ReconcileReport

	rows, err := s.db.SQL.QueryContext(ctx, `
		SELECT id, original_filename, title, expected_size, received_offset, checksum_actual, staging_key, target_media_id, target_storage_key, status
		FROM upload_sessions
		WHERE status IN (?, ?)`,
		StatusUploading, StatusFinalizing,
	)
	if err != nil {
		return report, fmt.Errorf("query incomplete upload sessions: %w", err)
	}

	type rowItem struct {
		id               string
		originalFilename string
		title            string
		expectedSize     int64
		receivedOffset   int64
		checksumActual   string
		stagingKey       string
		targetMediaID    string
		targetStorageKey string
		status           string
	}
	var items []rowItem
	for rows.Next() {
		var it rowItem
		if err := rows.Scan(&it.id, &it.originalFilename, &it.title, &it.expectedSize, &it.receivedOffset, &it.checksumActual, &it.stagingKey, &it.targetMediaID, &it.targetStorageKey, &it.status); err != nil {
			_ = rows.Close()
			return report, err
		}
		items = append(items, it)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return report, err
	}
	_ = rows.Close()

	nowStr := s.nowFunc().Format(time.RFC3339Nano)

	for _, it := range items {
		if it.status == StatusFinalizing {
			if it.targetStorageKey != "" && it.targetMediaID != "" {
				libInfo, lerr := s.storage.StatLibrary(it.targetStorageKey)
				if lerr == nil && libInfo.Size() == it.expectedSize {
					var header [512]byte
					headerLen := 0
					if lf, ferr := s.storage.OpenLibraryForRead(it.targetStorageKey); ferr == nil {
						n, _ := lf.Read(header[:])
						headerLen = n
						_ = lf.Close()
					}
					container, mimeType := detectContainerAndMIME(header[:headerLen], it.originalFilename)
					if err := s.commitFinalizedMedia(ctx, it.id, it.targetMediaID, it.targetStorageKey, it.title, it.originalFilename, container, mimeType, libInfo.Size(), it.checksumActual, libInfo.ModTime().UnixNano()); err != nil {
						return report, fmt.Errorf("reconcile finalizing session %s: %w", it.id, err)
					}
					if s.onFinalize != nil {
						s.onFinalize(ctx, it.targetMediaID)
					}
					report.FinalizedRecovered++
					s.logger.Info("reconciled finalized upload after crash", slog.String("upload_id", it.id), slog.String("media_id", it.targetMediaID))
					continue
				}
			}

			// File was not yet moved to library; check if staging still exists.
			if stgInfo, serr := s.storage.StatStaging(it.stagingKey); serr == nil {
				newOffset := it.receivedOffset
				if stgInfo.Size() < newOffset {
					newOffset = stgInfo.Size()
				}
				err := database.RetryBusy(ctx, func() error {
					_, err := s.db.SQL.ExecContext(ctx,
						`UPDATE upload_sessions SET status = ?, received_offset = ?, updated_at = ? WHERE id = ?`,
						StatusUploading, newOffset, nowStr, it.id,
					)
					return err
				})
				if err != nil {
					return report, err
				}
				report.RevertedFinalizing++
				continue
			}

			err := database.RetryBusy(ctx, func() error {
				_, err := s.db.SQL.ExecContext(ctx,
					`UPDATE upload_sessions SET status = ?, updated_at = ? WHERE id = ?`,
					StatusFailed, nowStr, it.id,
				)
				return err
			})
			if err != nil {
				return report, err
			}
			report.MarkedFailed++
			continue
		}

		// StatusUploading reconciliation
		stgInfo, serr := s.storage.StatStaging(it.stagingKey)
		if errors.Is(serr, os.ErrNotExist) {
			err := database.RetryBusy(ctx, func() error {
				_, err := s.db.SQL.ExecContext(ctx,
					`UPDATE upload_sessions SET status = ?, updated_at = ? WHERE id = ?`,
					StatusFailed, nowStr, it.id,
				)
				return err
			})
			if err != nil {
				return report, err
			}
			report.MarkedFailed++
			continue
		}
		if serr != nil {
			return report, fmt.Errorf("stat staging during reconcile (%s): %w", it.id, serr)
		}

		diskSize := stgInfo.Size()
		if diskSize > it.receivedOffset {
			f, ferr := s.storage.OpenStagingForWrite(it.stagingKey)
			if ferr != nil {
				return report, fmt.Errorf("open staging for truncate (%s): %w", it.id, ferr)
			}
			terr := f.Truncate(it.receivedOffset)
			_ = f.Close()
			if terr != nil {
				return report, fmt.Errorf("truncate staging (%s): %w", it.id, terr)
			}
			report.TruncatedStaging++
			s.logger.Info("truncated uncommitted staging tail after crash", slog.String("upload_id", it.id), slog.Int64("offset", it.receivedOffset))
		} else if diskSize < it.receivedOffset {
			err := database.RetryBusy(ctx, func() error {
				_, err := s.db.SQL.ExecContext(ctx,
					`UPDATE upload_sessions SET received_offset = ?, updated_at = ? WHERE id = ?`,
					diskSize, nowStr, it.id,
				)
				return err
			})
			if err != nil {
				return report, err
			}
			report.AdjustedOffsets++
		}
	}

	return report, nil
}

// CleanupExpired removes staging files only for expired non-completed upload sessions.
func (s *Service) CleanupExpired(ctx context.Context) (int, error) {
	nowStr := s.nowFunc().Format(time.RFC3339Nano)
	rows, err := s.db.SQL.QueryContext(ctx, `
		SELECT id, staging_key
		FROM upload_sessions
		WHERE status IN (?, ?, ?) AND expires_at <= ?`,
		StatusUploading, StatusCancelled, StatusFailed, nowStr,
	)
	if err != nil {
		return 0, fmt.Errorf("query expired upload sessions: %w", err)
	}
	type expiredRow struct {
		id         string
		stagingKey string
	}
	var expired []expiredRow
	for rows.Next() {
		var r expiredRow
		if err := rows.Scan(&r.id, &r.stagingKey); err != nil {
			_ = rows.Close()
			return 0, err
		}
		expired = append(expired, r)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return 0, err
	}
	_ = rows.Close()

	cleaned := 0
	for _, r := range expired {
		if err := s.storage.RemoveStaging(r.stagingKey); err != nil {
			return cleaned, fmt.Errorf("remove expired staging %s: %w", r.id, err)
		}
		err := database.RetryBusy(ctx, func() error {
			_, err := s.db.SQL.ExecContext(ctx,
				`UPDATE upload_sessions SET status = ?, updated_at = ? WHERE id = ? AND status = ?`,
				StatusFailed, nowStr, r.id, StatusUploading,
			)
			return err
		})
		if err != nil {
			return cleaned, err
		}
		cleaned++
	}
	return cleaned, nil
}
