package upload

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"mediavault/internal/database"
	"mediavault/internal/storage"
)

const (
	StatusUploading  = "uploading"
	StatusFinalizing = "finalizing"
	StatusCompleted  = "completed"
	StatusCancelled  = "cancelled"
	StatusFailed     = "failed"

	appendBufferSize   = 64 * 1024
	checksumBufferSize = 256 * 1024
)

var (
	ErrInvalidInput     = errors.New("invalid upload input")
	ErrTooLarge         = errors.New("upload exceeds size limit")
	ErrTooManyUploads   = errors.New("maximum concurrent uploads reached")
	ErrSessionNotFound  = errors.New("upload session not found")
	ErrSessionExpired   = errors.New("upload session expired")
	ErrConflict         = errors.New("upload state conflict")
	ErrIncompleteUpload = errors.New("upload is incomplete")
	ErrChecksumMismatch = errors.New("upload checksum mismatch")
	ErrDuplicateMedia   = errors.New("duplicate media already exists")
)

// DuplicateMediaError reports that an active library video matches the uploaded file.
type DuplicateMediaError struct {
	ExistingID    string
	ExistingTitle string
	Message       string
}

func (e *DuplicateMediaError) Error() string {
	return e.Message
}

func (e *DuplicateMediaError) Unwrap() error {
	return ErrDuplicateMedia
}

// OffsetMismatchError reports that the client's Upload-Offset does not match server state.
type OffsetMismatchError struct {
	ExpectedOffset int64
}

func (e *OffsetMismatchError) Error() string {
	return fmt.Sprintf("upload offset mismatch: expected %d", e.ExpectedOffset)
}

// Options configures the upload Service.
type Options struct {
	ChunkSize     int64
	MaxFileSize   int64
	MaxConcurrent int
	SessionTTL    time.Duration
	FsyncMode     string
}

// CreateInput holds validated parameters for creating an upload session.
type CreateInput struct {
	OriginalFilename string
	Title            string
	DeclaredMIME     string
	ExpectedSize     int64
	DurationMs       int64
	ChecksumSHA256   string
}

// Session represents a persisted resumable upload session.
type Session struct {
	ID               string    `json:"id"`
	OriginalFilename string    `json:"original_filename"`
	Title            string    `json:"title"`
	DeclaredMIME     string    `json:"declared_mime,omitempty"`
	ExpectedSize     int64     `json:"expected_size"`
	ReceivedOffset   int64     `json:"offset"`
	ChunkSize        int64     `json:"chunk_size"`
	ChecksumExpected string    `json:"checksum_expected,omitempty"`
	ChecksumActual   string    `json:"checksum_actual,omitempty"`
	StagingKey       string    `json:"-"`
	TargetMediaID    string    `json:"media_id,omitempty"`
	TargetStorageKey string    `json:"-"`
	Status           string    `json:"status"`
	ExpiresAt        time.Time `json:"expires_at"`
	CreatedAt        time.Time `json:"created_at"`
	UpdatedAt        time.Time `json:"updated_at"`
}

// CompleteResult summarizes a finalized media item.
type CompleteResult struct {
	MediaID          string `json:"media_id"`
	Title            string `json:"title"`
	OriginalFilename string `json:"original_filename"`
	SizeBytes        int64  `json:"size_bytes"`
	SHA256           string `json:"sha256"`
	MIME             string `json:"mime_type"`
	Container        string `json:"container"`
	MediaStatus      string `json:"media_status"`
	MetadataStatus   string `json:"metadata_status"`
	ThumbnailStatus  string `json:"thumbnail_status"`
	AlreadyCompleted bool   `json:"already_completed,omitempty"`
}

// Service manages resumable sequential uploads, finalization, and crash recovery.
type Service struct {
	db        *database.DB
	storage   *storage.Manager
	opts      Options
	chunkSize atomic.Int64
	logger    *slog.Logger
	nowFunc   func() time.Time

	createMu sync.Mutex
	locksMu  sync.Mutex
	locks    map[string]*sync.Mutex

	// Optional callback invoked after a media item is committed to DB.
	onFinalize func(ctx context.Context, mediaID string)

	// Test-only fault injection hook executed between atomic rename and DB commit.
	afterRenameHook func() error
}

// SetOnFinalize registers a callback invoked after media finalization commits.
func (s *Service) SetOnFinalize(fn func(ctx context.Context, mediaID string)) {
	s.onFinalize = fn
}

// SetAfterRenameHookForTest registers a hook invoked between atomic rename and DB commit in CompleteSession.
func (s *Service) SetAfterRenameHookForTest(fn func() error) {
	s.afterRenameHook = fn
}

// NewService constructs an upload Service.
func NewService(db *database.DB, store *storage.Manager, opts Options, logger *slog.Logger) *Service {
	if opts.ChunkSize <= 0 {
		opts.ChunkSize = 8 * 1024 * 1024
	}
	if opts.MaxFileSize <= 0 {
		opts.MaxFileSize = 20 * 1024 * 1024 * 1024
	}
	if opts.MaxConcurrent < 1 {
		opts.MaxConcurrent = 1
	}
	if opts.SessionTTL <= 0 {
		opts.SessionTTL = 24 * time.Hour
	}
	if opts.FsyncMode == "" {
		opts.FsyncMode = "finalize"
	}
	if logger == nil {
		logger = slog.New(slog.NewJSONHandler(io.Discard, nil))
	}
	svc := &Service{
		db:      db,
		storage: store,
		opts:    opts,
		logger:  logger,
		nowFunc: func() time.Time { return time.Now().UTC() },
		locks:   make(map[string]*sync.Mutex),
	}
	svc.chunkSize.Store(opts.ChunkSize)
	return svc
}

// SetChunkSize updates the chunk size used for newly created upload sessions.
func (s *Service) SetChunkSize(chunkSizeBytes int64) {
	if chunkSizeBytes >= 64*1024 && chunkSizeBytes <= 64*1024*1024 {
		s.chunkSize.Store(chunkSizeBytes)
	}
}

func (s *Service) sessionLock(id string) *sync.Mutex {
	s.locksMu.Lock()
	defer s.locksMu.Unlock()
	m, ok := s.locks[id]
	if !ok {
		m = &sync.Mutex{}
		s.locks[id] = m
	}
	return m
}

// CreateSession creates a new sequential upload session and allocates its staging file.
func (s *Service) CreateSession(ctx context.Context, in CreateInput) (Session, error) {
	filename := sanitizeDisplayFilename(in.OriginalFilename)
	if filename == "" {
		return Session{}, fmt.Errorf("%w: filename is required", ErrInvalidInput)
	}
	if in.ExpectedSize <= 0 {
		return Session{}, fmt.Errorf("%w: expected_size must be positive", ErrInvalidInput)
	}
	if in.ExpectedSize > s.opts.MaxFileSize {
		return Session{}, ErrTooLarge
	}

	checksum := strings.ToLower(strings.TrimSpace(in.ChecksumSHA256))
	if checksum != "" && !isValidSHA256Hex(checksum) {
		return Session{}, fmt.Errorf("%w: checksum_sha256 must be 64 hex characters", ErrInvalidInput)
	}

	title := strings.TrimSpace(in.Title)
	if title == "" {
		title = strings.TrimSuffix(filename, filepath.Ext(filename))
		if title == "" {
			title = filename
		}
	}
	if len(title) > 255 {
		title = title[:255]
	}

	s.createMu.Lock()
	defer s.createMu.Unlock()

	now := s.nowFunc()
	nowStr := now.Format(time.RFC3339Nano)

	var activeCount int
	err := s.db.SQL.QueryRowContext(ctx,
		`SELECT COUNT(*) FROM upload_sessions WHERE status IN (?, ?) AND expires_at > ?`,
		StatusUploading, StatusFinalizing, nowStr,
	).Scan(&activeCount)
	if err != nil {
		return Session{}, fmt.Errorf("count active uploads: %w", err)
	}
	if activeCount >= s.opts.MaxConcurrent {
		return Session{}, ErrTooManyUploads
	}

	if _, err := s.storage.CheckSpaceForUpload(in.ExpectedSize); err != nil {
		return Session{}, err
	}

	if dupErr, err := s.findDuplicateMedia(ctx, filename, title, checksum, in.ExpectedSize, in.DurationMs); err != nil {
		return Session{}, err
	} else if dupErr != nil {
		return Session{}, dupErr
	}

	id, err := storage.NewOpaqueID()
	if err != nil {
		return Session{}, fmt.Errorf("generate upload id: %w", err)
	}
	stagingKey, err := s.storage.NewStagingKey(id)
	if err != nil {
		return Session{}, err
	}

	f, err := s.storage.CreateStagingFile(stagingKey)
	if err != nil {
		if isDiskFullErr(err) {
			return Session{}, storage.ErrInsufficientStorage
		}
		return Session{}, fmt.Errorf("create staging file: %w", err)
	}
	_ = f.Close()

	expiresAt := now.Add(s.opts.SessionTTL)
	sess := Session{
		ID:               id,
		OriginalFilename: filename,
		Title:            title,
		DeclaredMIME:     strings.TrimSpace(in.DeclaredMIME),
		ExpectedSize:     in.ExpectedSize,
		ReceivedOffset:   0,
		ChunkSize:        s.chunkSize.Load(),
		ChecksumExpected: checksum,
		StagingKey:       stagingKey,
		Status:           StatusUploading,
		ExpiresAt:        expiresAt,
		CreatedAt:        now,
		UpdatedAt:        now,
	}

	err = database.RetryBusy(ctx, func() error {
		_, err := s.db.SQL.ExecContext(ctx, `
			INSERT INTO upload_sessions (
				id, original_filename, title, declared_mime, expected_size, received_offset,
				chunk_size, checksum_expected, checksum_actual, staging_key,
				target_media_id, target_storage_key, status, expires_at, created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', ?, '', '', ?, ?, ?, ?)`,
			sess.ID, sess.OriginalFilename, sess.Title, sess.DeclaredMIME, sess.ExpectedSize, sess.ReceivedOffset,
			sess.ChunkSize, sess.ChecksumExpected, sess.StagingKey,
			sess.Status, sess.ExpiresAt.Format(time.RFC3339Nano), sess.CreatedAt.Format(time.RFC3339Nano), sess.UpdatedAt.Format(time.RFC3339Nano),
		)
		return err
	})
	if err != nil {
		_ = s.storage.RemoveStaging(stagingKey)
		return Session{}, fmt.Errorf("insert upload session: %w", err)
	}

	return sess, nil
}

// ListActiveSessions returns non-expired active upload sessions ordered newest first.
func (s *Service) ListActiveSessions(ctx context.Context) ([]Session, error) {
	nowStr := s.nowFunc().Format(time.RFC3339Nano)
	rows, err := s.db.SQL.QueryContext(ctx, `
		SELECT id, original_filename, title, declared_mime, expected_size, received_offset,
			chunk_size, checksum_expected, checksum_actual, staging_key,
			target_media_id, target_storage_key, status, expires_at, created_at, updated_at
		FROM upload_sessions
		WHERE status IN (?, ?) AND expires_at > ?
		ORDER BY created_at DESC`,
		StatusUploading, StatusFinalizing, nowStr,
	)
	if err != nil {
		return nil, fmt.Errorf("list active upload sessions: %w", err)
	}
	defer rows.Close()

	sessions := make([]Session, 0)
	for rows.Next() {
		var sess Session
		var expStr, createdStr, updatedStr string
		if err := rows.Scan(
			&sess.ID, &sess.OriginalFilename, &sess.Title, &sess.DeclaredMIME,
			&sess.ExpectedSize, &sess.ReceivedOffset, &sess.ChunkSize,
			&sess.ChecksumExpected, &sess.ChecksumActual, &sess.StagingKey,
			&sess.TargetMediaID, &sess.TargetStorageKey, &sess.Status,
			&expStr, &createdStr, &updatedStr,
		); err != nil {
			return nil, fmt.Errorf("scan upload session: %w", err)
		}
		sess.ExpiresAt, _ = time.Parse(time.RFC3339Nano, expStr)
		sess.CreatedAt, _ = time.Parse(time.RFC3339Nano, createdStr)
		sess.UpdatedAt, _ = time.Parse(time.RFC3339Nano, updatedStr)
		sessions = append(sessions, sess)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return sessions, nil
}

// GetSession returns the persisted state for an upload session.
func (s *Service) GetSession(ctx context.Context, id string) (Session, error) {
	if !storage.IsValidOpaqueID(id) {
		return Session{}, ErrSessionNotFound
	}
	return s.loadSession(ctx, id)
}

func (s *Service) loadSession(ctx context.Context, id string) (Session, error) {
	var sess Session
	var expStr, createdStr, updatedStr string
	err := s.db.SQL.QueryRowContext(ctx, `
		SELECT id, original_filename, title, declared_mime, expected_size, received_offset,
			chunk_size, checksum_expected, checksum_actual, staging_key,
			target_media_id, target_storage_key, status, expires_at, created_at, updated_at
		FROM upload_sessions WHERE id = ?`, id,
	).Scan(
		&sess.ID, &sess.OriginalFilename, &sess.Title, &sess.DeclaredMIME,
		&sess.ExpectedSize, &sess.ReceivedOffset, &sess.ChunkSize,
		&sess.ChecksumExpected, &sess.ChecksumActual, &sess.StagingKey,
		&sess.TargetMediaID, &sess.TargetStorageKey, &sess.Status,
		&expStr, &createdStr, &updatedStr,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return Session{}, ErrSessionNotFound
	}
	if err != nil {
		return Session{}, fmt.Errorf("load upload session: %w", err)
	}
	sess.ExpiresAt, _ = time.Parse(time.RFC3339Nano, expStr)
	sess.CreatedAt, _ = time.Parse(time.RFC3339Nano, createdStr)
	sess.UpdatedAt, _ = time.Parse(time.RFC3339Nano, updatedStr)
	return sess, nil
}

// AppendChunk streams sequential bytes from body starting at reqOffset into the session's staging file.
func (s *Service) AppendChunk(ctx context.Context, id string, reqOffset int64, body io.Reader, contentLength int64) (Session, error) {
	if !storage.IsValidOpaqueID(id) {
		return Session{}, ErrSessionNotFound
	}
	if reqOffset < 0 {
		return Session{}, fmt.Errorf("%w: Upload-Offset must be non-negative", ErrInvalidInput)
	}

	mu := s.sessionLock(id)
	mu.Lock()
	defer mu.Unlock()

	sess, err := s.loadSession(ctx, id)
	if err != nil {
		return Session{}, err
	}
	if sess.Status != StatusUploading {
		return Session{}, fmt.Errorf("%w: session status is %s", ErrConflict, sess.Status)
	}
	now := s.nowFunc()
	if !sess.ExpiresAt.After(now) {
		return Session{}, ErrSessionExpired
	}

	if reqOffset != sess.ReceivedOffset {
		return Session{}, &OffsetMismatchError{ExpectedOffset: sess.ReceivedOffset}
	}

	remaining := sess.ExpectedSize - sess.ReceivedOffset
	if remaining < 0 {
		return Session{}, ErrConflict
	}
	if contentLength >= 0 && contentLength > remaining {
		return Session{}, ErrTooLarge
	}

	neededCheck := int64(0)
	if contentLength > 0 {
		neededCheck = contentLength
	}
	if _, err := s.storage.CheckSpaceForUpload(neededCheck); err != nil {
		return Session{}, err
	}

	f, err := s.storage.OpenStagingForWrite(sess.StagingKey)
	if err != nil {
		return Session{}, fmt.Errorf("open staging file: %w", err)
	}

	cleanupFile := func(closeErr error) (Session, error) {
		_ = f.Truncate(sess.ReceivedOffset)
		_ = f.Close()
		return Session{}, closeErr
	}

	info, err := f.Stat()
	if err != nil {
		_ = f.Close()
		return Session{}, fmt.Errorf("stat staging file: %w", err)
	}
	if info.Size() != sess.ReceivedOffset {
		_ = f.Close()
		return Session{}, fmt.Errorf("%w: staging file size (%d) differs from DB offset (%d)", ErrConflict, info.Size(), sess.ReceivedOffset)
	}
	if _, err := f.Seek(sess.ReceivedOffset, io.SeekStart); err != nil {
		_ = f.Close()
		return Session{}, fmt.Errorf("seek staging file: %w", err)
	}

	buf := make([]byte, appendBufferSize)
	limited := io.LimitReader(body, remaining+1)
	var written int64
	for {
		if err := ctx.Err(); err != nil {
			return cleanupFile(err)
		}
		n, rerr := limited.Read(buf)
		if n > 0 {
			if written+int64(n) > remaining {
				return cleanupFile(ErrTooLarge)
			}
			nw, werr := f.Write(buf[:n])
			written += int64(nw)
			if werr != nil {
				if isDiskFullErr(werr) {
					return cleanupFile(storage.ErrInsufficientStorage)
				}
				return cleanupFile(fmt.Errorf("write staging chunk: %w", werr))
			}
			if nw != n {
				return cleanupFile(io.ErrShortWrite)
			}
		}
		if rerr != nil {
			if errors.Is(rerr, io.EOF) {
				break
			}
			return cleanupFile(fmt.Errorf("read upload chunk: %w", rerr))
		}
	}

	if s.opts.FsyncMode == "chunk" {
		if err := f.Sync(); err != nil {
			if isDiskFullErr(err) {
				return cleanupFile(storage.ErrInsufficientStorage)
			}
			return cleanupFile(fmt.Errorf("sync staging chunk: %w", err))
		}
	}
	if err := f.Close(); err != nil {
		if isDiskFullErr(err) {
			return Session{}, storage.ErrInsufficientStorage
		}
		return Session{}, fmt.Errorf("close staging file: %w", err)
	}

	newOffset := sess.ReceivedOffset + written
	updatedAt := s.nowFunc()
	err = database.RetryBusy(ctx, func() error {
		res, err := s.db.SQL.ExecContext(ctx,
			`UPDATE upload_sessions SET received_offset = ?, updated_at = ? WHERE id = ? AND status = ? AND received_offset = ?`,
			newOffset, updatedAt.Format(time.RFC3339Nano), sess.ID, StatusUploading, sess.ReceivedOffset,
		)
		if err != nil {
			return err
		}
		rows, err := res.RowsAffected()
		if err != nil {
			return err
		}
		if rows != 1 {
			return ErrConflict
		}
		return nil
	})
	if err != nil {
		// Roll back staging file tail so disk and DB remain consistent.
		if rf, rerr := s.storage.OpenStagingForWrite(sess.StagingKey); rerr == nil {
			_ = rf.Truncate(sess.ReceivedOffset)
			_ = rf.Close()
		}
		return Session{}, err
	}

	sess.ReceivedOffset = newOffset
	sess.UpdatedAt = updatedAt
	return sess, nil
}

// CompleteSession verifies size and SHA-256 checksum, moves staging atomically to library, and records media.
func (s *Service) CompleteSession(ctx context.Context, id string, expectedSHA256 string) (CompleteResult, error) {
	if !storage.IsValidOpaqueID(id) {
		return CompleteResult{}, ErrSessionNotFound
	}
	reqChecksum := strings.ToLower(strings.TrimSpace(expectedSHA256))
	if reqChecksum != "" && !isValidSHA256Hex(reqChecksum) {
		return CompleteResult{}, fmt.Errorf("%w: checksum_sha256 must be 64 hex characters", ErrInvalidInput)
	}

	mu := s.sessionLock(id)
	mu.Lock()
	defer mu.Unlock()

	sess, err := s.loadSession(ctx, id)
	if err != nil {
		return CompleteResult{}, err
	}
	if sess.Status == StatusCompleted && sess.TargetMediaID != "" {
		res, err := s.loadCompletedMedia(ctx, sess.TargetMediaID)
		if err == nil {
			res.AlreadyCompleted = true
			return res, nil
		}
		return CompleteResult{}, err
	}
	if sess.Status != StatusUploading {
		return CompleteResult{}, fmt.Errorf("%w: cannot complete session in status %s", ErrConflict, sess.Status)
	}
	if sess.ReceivedOffset != sess.ExpectedSize {
		return CompleteResult{}, fmt.Errorf("%w: received %d of %d bytes", ErrIncompleteUpload, sess.ReceivedOffset, sess.ExpectedSize)
	}

	if sess.ChecksumExpected != "" && reqChecksum != "" && sess.ChecksumExpected != reqChecksum {
		return CompleteResult{}, fmt.Errorf("%w: conflicting checksum_sha256 values", ErrInvalidInput)
	}
	expectedHash := sess.ChecksumExpected
	if expectedHash == "" {
		expectedHash = reqChecksum
	}

	if _, err := s.storage.CheckSpaceReserve(); err != nil {
		return CompleteResult{}, err
	}

	info, err := s.storage.StatStaging(sess.StagingKey)
	if err != nil {
		return CompleteResult{}, fmt.Errorf("stat staging file: %w", err)
	}
	if info.Size() != sess.ExpectedSize {
		return CompleteResult{}, fmt.Errorf("%w: staging file size (%d) != expected (%d)", ErrIncompleteUpload, info.Size(), sess.ExpectedSize)
	}

	actualHash, headerBytes, err := s.hashAndSniffStaging(ctx, sess.StagingKey)
	if err != nil {
		return CompleteResult{}, err
	}
	if expectedHash != "" && !strings.EqualFold(actualHash, expectedHash) {
		return CompleteResult{}, ErrChecksumMismatch
	}
	if dupErr, err := s.findDuplicateMediaBySHA256(ctx, actualHash, sess.OriginalFilename, sess.Title); err != nil {
		return CompleteResult{}, err
	} else if dupErr != nil {
		_ = s.storage.RemoveStaging(sess.StagingKey)
		_ = database.RetryBusy(ctx, func() error {
			_, uerr := s.db.SQL.ExecContext(ctx,
				`UPDATE upload_sessions SET status = ?, updated_at = ? WHERE id = ?`,
				StatusCancelled, s.nowFunc().Format(time.RFC3339Nano), sess.ID,
			)
			return uerr
		})
		return CompleteResult{}, dupErr
	}

	if s.opts.FsyncMode == "finalize" || s.opts.FsyncMode == "chunk" {
		wf, err := s.storage.OpenStagingForWrite(sess.StagingKey)
		if err != nil {
			return CompleteResult{}, fmt.Errorf("open staging for sync: %w", err)
		}
		syncErr := wf.Sync()
		_ = wf.Close()
		if syncErr != nil {
			if isDiskFullErr(syncErr) {
				return CompleteResult{}, storage.ErrInsufficientStorage
			}
			return CompleteResult{}, fmt.Errorf("sync staging before finalize: %w", syncErr)
		}
	}

	mediaID, err := storage.NewOpaqueID()
	if err != nil {
		return CompleteResult{}, fmt.Errorf("generate media id: %w", err)
	}
	libraryKey, err := s.storage.NewLibraryKey(mediaID, sess.OriginalFilename)
	if err != nil {
		return CompleteResult{}, err
	}

	nowStr := s.nowFunc().Format(time.RFC3339Nano)
	// Saga step 1: persist finalizing intent before touching filesystem rename.
	err = database.RetryBusy(ctx, func() error {
		res, err := s.db.SQL.ExecContext(ctx, `
			UPDATE upload_sessions
			SET status = ?, checksum_actual = ?, target_media_id = ?, target_storage_key = ?, updated_at = ?
			WHERE id = ? AND status = ?`,
			StatusFinalizing, actualHash, mediaID, libraryKey, nowStr, sess.ID, StatusUploading,
		)
		if err != nil {
			return err
		}
		rows, err := res.RowsAffected()
		if err != nil {
			return err
		}
		if rows != 1 {
			return ErrConflict
		}
		return nil
	})
	if err != nil {
		return CompleteResult{}, err
	}

	// Saga step 2: atomic move from staging/ to library/.
	if err := s.storage.FinalizeStagingToLibrary(sess.StagingKey, libraryKey); err != nil {
		if isDiskFullErr(err) {
			return CompleteResult{}, storage.ErrInsufficientStorage
		}
		return CompleteResult{}, err
	}

	if s.afterRenameHook != nil {
		if err := s.afterRenameHook(); err != nil {
			return CompleteResult{}, err
		}
	}

	libInfo, err := s.storage.StatLibrary(libraryKey)
	if err != nil {
		return CompleteResult{}, fmt.Errorf("stat finalized media: %w", err)
	}
	container, mimeType := detectContainerAndMIME(headerBytes, sess.OriginalFilename)
	mtimeNs := libInfo.ModTime().UnixNano()

	// Saga step 3: commit media record and mark upload session completed.
	if err := s.commitFinalizedMedia(ctx, sess.ID, mediaID, libraryKey, sess.Title, sess.OriginalFilename, container, mimeType, libInfo.Size(), actualHash, mtimeNs); err != nil {
		return CompleteResult{}, err
	}
	if s.onFinalize != nil {
		s.onFinalize(ctx, mediaID)
	}

	return CompleteResult{
		MediaID:          mediaID,
		Title:            sess.Title,
		OriginalFilename: sess.OriginalFilename,
		SizeBytes:        libInfo.Size(),
		SHA256:           actualHash,
		MIME:             mimeType,
		Container:        container,
		MediaStatus:      "processing_metadata",
		MetadataStatus:   "pending",
		ThumbnailStatus:  "pending",
	}, nil
}

func (s *Service) commitFinalizedMedia(ctx context.Context, uploadID, mediaID, libraryKey, title, originalFilename, container, mimeType string, sizeBytes int64, shaHex string, mtimeNs int64) error {
	variantID, err := storage.NewOpaqueID()
	if err != nil {
		return fmt.Errorf("generate variant id: %w", err)
	}
	nowStr := s.nowFunc().Format(time.RFC3339Nano)

	return database.RetryBusy(ctx, func() error {
		tx, err := s.db.SQL.BeginTx(ctx, nil)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT OR IGNORE INTO media (
				id, title, original_filename, storage_key, container, mime_type,
				size_bytes, sha256, metadata_status, thumbnail_status, media_status,
				file_mtime_ns, created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', 'pending', 'processing_metadata', ?, ?, ?)`,
			mediaID, title, originalFilename, libraryKey, container, mimeType,
			sizeBytes, shaHex, mtimeNs, nowStr, nowStr,
		); err != nil {
			_ = tx.Rollback()
			return err
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT OR IGNORE INTO media_variants (
				id, media_id, variant_key, storage_key, container, size_bytes, is_ready, created_at
			) VALUES (?, ?, 'original', ?, ?, ?, 0, ?)`,
			variantID, mediaID, libraryKey, container, sizeBytes, nowStr,
		); err != nil {
			_ = tx.Rollback()
			return err
		}
		if _, err := tx.ExecContext(ctx, `
			UPDATE upload_sessions SET status = ?, updated_at = ? WHERE id = ?`,
			StatusCompleted, nowStr, uploadID,
		); err != nil {
			_ = tx.Rollback()
			return err
		}
		return tx.Commit()
	})
}

func (s *Service) loadCompletedMedia(ctx context.Context, mediaID string) (CompleteResult, error) {
	var res CompleteResult
	err := s.db.SQL.QueryRowContext(ctx, `
		SELECT id, title, original_filename, size_bytes, sha256, mime_type, container, media_status, metadata_status, thumbnail_status
		FROM media WHERE id = ?`, mediaID,
	).Scan(
		&res.MediaID, &res.Title, &res.OriginalFilename, &res.SizeBytes,
		&res.SHA256, &res.MIME, &res.Container, &res.MediaStatus,
		&res.MetadataStatus, &res.ThumbnailStatus,
	)
	return res, err
}

// CancelSession cancels an in-progress upload and removes only its staging file.
func (s *Service) CancelSession(ctx context.Context, id string) error {
	if !storage.IsValidOpaqueID(id) {
		return ErrSessionNotFound
	}
	mu := s.sessionLock(id)
	mu.Lock()
	defer mu.Unlock()

	sess, err := s.loadSession(ctx, id)
	if err != nil {
		return err
	}
	if sess.Status == StatusCompleted || sess.Status == StatusFinalizing {
		return fmt.Errorf("%w: cannot cancel session in status %s", ErrConflict, sess.Status)
	}
	if err := s.storage.RemoveStaging(sess.StagingKey); err != nil {
		return fmt.Errorf("remove staging file: %w", err)
	}
	nowStr := s.nowFunc().Format(time.RFC3339Nano)
	return database.RetryBusy(ctx, func() error {
		_, err := s.db.SQL.ExecContext(ctx,
			`UPDATE upload_sessions SET status = ?, updated_at = ? WHERE id = ?`,
			StatusCancelled, nowStr, sess.ID,
		)
		return err
	})
}

func (s *Service) hashAndSniffStaging(ctx context.Context, stagingKey string) (string, []byte, error) {
	f, err := s.storage.OpenStagingForRead(stagingKey)
	if err != nil {
		return "", nil, fmt.Errorf("open staging for verify: %w", err)
	}
	defer f.Close()

	h := sha256.New()
	buf := make([]byte, checksumBufferSize)
	var header [512]byte
	headerLen := 0

	for {
		if err := ctx.Err(); err != nil {
			return "", nil, err
		}
		n, rerr := f.Read(buf)
		if n > 0 {
			if headerLen < len(header) {
				copied := copy(header[headerLen:], buf[:n])
				headerLen += copied
			}
			_, _ = h.Write(buf[:n])
		}
		if rerr != nil {
			if errors.Is(rerr, io.EOF) {
				break
			}
			return "", nil, fmt.Errorf("read staging for checksum: %w", rerr)
		}
	}
	return hex.EncodeToString(h.Sum(nil)), header[:headerLen], nil
}

// DetectContainerAndMIME sniffs container and MIME from leading file bytes and filename.
func DetectContainerAndMIME(header []byte, filename string) (container string, mimeType string) {
	return detectContainerAndMIME(header, filename)
}

// SanitizeDisplayFilename strips unsafe path characters from an incoming filename.
func SanitizeDisplayFilename(name string) string {
	return sanitizeDisplayFilename(name)
}

func detectContainerAndMIME(header []byte, filename string) (container string, mimeType string) {
	if len(header) >= 12 && bytes.Equal(header[4:8], []byte("ftyp")) {
		brand := string(header[8:12])
		if brand == "qt  " {
			return "mov", "video/quicktime"
		}
		return "mp4", "video/mp4"
	}
	if len(header) >= 4 && bytes.Equal(header[:4], []byte{0x1A, 0x45, 0xDF, 0xA3}) {
		if bytes.Contains(header, []byte("webm")) {
			return "webm", "video/webm"
		}
		return "matroska", "video/x-matroska"
	}
	if len(header) >= 12 && bytes.Equal(header[:4], []byte("RIFF")) && bytes.Equal(header[8:12], []byte("AVI ")) {
		return "avi", "video/x-msvideo"
	}
	if len(header) >= 3 && bytes.Equal(header[:3], []byte("FLV")) {
		return "flv", "video/x-flv"
	}

	ext := storage.SanitizeExtension(filename)
	detected := http.DetectContentType(header)
	switch ext {
	case ".mp4", ".m4v":
		return "mp4", "video/mp4"
	case ".mkv":
		return "matroska", "video/x-matroska"
	case ".webm":
		return "webm", "video/webm"
	case ".mov":
		return "mov", "video/quicktime"
	default:
		return strings.TrimPrefix(ext, "."), detected
	}
}

func sanitizeDisplayFilename(name string) string {
	normalized := strings.ReplaceAll(strings.TrimSpace(name), "\\", "/")
	base := filepath.Base(normalized)
	if base == "" || base == "." || base == ".." || base == "/" {
		return ""
	}
	var b strings.Builder
	for _, r := range base {
		if r < 0x20 || r == 0x7f || r == '/' || r == '\\' {
			continue
		}
		b.WriteRune(r)
	}
	out := strings.TrimSpace(b.String())
	if out == "" || out == "." || out == ".." {
		return ""
	}
	if len(out) > 255 {
		out = out[:255]
	}
	return out
}

func isValidSHA256Hex(s string) bool {
	if len(s) != 64 {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')) {
			return false
		}
	}
	return true
}

func isDiskFullErr(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, storage.ErrInsufficientStorage) || errors.Is(err, syscall.ENOSPC) {
		return true
	}
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "no space left on device") || strings.Contains(msg, "not enough space on the disk")
}

func (s *Service) findDuplicateMediaBySHA256(ctx context.Context, shaHex, originalFilename, title string) (*DuplicateMediaError, error) {
	if strings.TrimSpace(shaHex) == "" {
		return nil, nil
	}
	var existingID, existingTitle string
	err := s.db.SQL.QueryRowContext(ctx,
		`SELECT id, title FROM media
		 WHERE deleted_at IS NULL
		   AND sha256 = ?
		   AND (LOWER(original_filename) = LOWER(?) OR (TRIM(?) != '' AND LOWER(TRIM(title)) = LOWER(TRIM(?))))
		 LIMIT 1`,
		strings.ToLower(strings.TrimSpace(shaHex)), originalFilename, title, title,
	).Scan(&existingID, &existingTitle)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("check duplicate media by sha256: %w", err)
	}
	return &DuplicateMediaError{
		ExistingID:    existingID,
		ExistingTitle: existingTitle,
		Message:       fmt.Sprintf("Video có nội dung và tên giống %q đã tồn tại trong thư viện.", existingTitle),
	}, nil
}

func (s *Service) findDuplicateMedia(ctx context.Context, originalFilename, title, checksum string, sizeBytes, durationMs int64) (*DuplicateMediaError, error) {
	if checksum != "" {
		if dup, err := s.findDuplicateMediaBySHA256(ctx, checksum, originalFilename, title); err != nil || dup != nil {
			return dup, err
		}
	}
	if strings.TrimSpace(originalFilename) != "" && sizeBytes > 0 {
		var existingID, existingTitle string
		err := s.db.SQL.QueryRowContext(ctx,
			`SELECT id, title FROM media
			 WHERE deleted_at IS NULL
			   AND size_bytes = ?
			   AND (LOWER(original_filename) = LOWER(?) OR (TRIM(?) != '' AND LOWER(TRIM(title)) = LOWER(TRIM(?))))
			 LIMIT 1`,
			sizeBytes, originalFilename, title, title,
		).Scan(&existingID, &existingTitle)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Errorf("check duplicate media by name and size: %w", err)
		}
		if err == nil {
			return &DuplicateMediaError{
				ExistingID:    existingID,
				ExistingTitle: existingTitle,
				Message:       fmt.Sprintf("Video %q đã tồn tại trong thư viện (trùng tên và dung lượng).", originalFilename),
			}, nil
		}
	}
	if durationMs > 0 && (strings.TrimSpace(originalFilename) != "" || strings.TrimSpace(title) != "") {
		var existingID, existingTitle string
		err := s.db.SQL.QueryRowContext(ctx,
			`SELECT id, title FROM media
			 WHERE deleted_at IS NULL
			   AND duration_ms > 0
			   AND ABS(duration_ms - ?) <= 500
			   AND (LOWER(original_filename) = LOWER(?) OR (TRIM(?) != '' AND LOWER(TRIM(title)) = LOWER(TRIM(?))))
			 LIMIT 1`,
			durationMs, originalFilename, title, title,
		).Scan(&existingID, &existingTitle)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Errorf("check duplicate media by name and duration: %w", err)
		}
		if err == nil {
			return &DuplicateMediaError{
				ExistingID:    existingID,
				ExistingTitle: existingTitle,
				Message:       fmt.Sprintf("Video %q đã tồn tại trong thư viện (trùng tên và thời lượng).", existingTitle),
			}, nil
		}
	}
	return nil, nil
}
