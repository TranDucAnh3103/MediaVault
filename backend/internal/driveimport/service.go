package driveimport

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"log/slog"
	"mime"
	"net/http"
	"net/http/cookiejar"
	"net/url"
	"path"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	_ "golang.org/x/image/webp"

	"mediavault/internal/comics"
	"mediavault/internal/database"
	"mediavault/internal/images"
	"mediavault/internal/storage"
	"mediavault/internal/upload"
)

const (
	SourceKindFolder = "folder"
	SourceKindFile   = "file"

	BatchStatusQueued              = "queued"
	BatchStatusListing             = "listing"
	BatchStatusRunning             = "running"
	BatchStatusCompleted           = "completed"
	BatchStatusCompletedWithErrors = "completed_with_errors"
	BatchStatusCancelled           = "cancelled"
	BatchStatusFailed              = "failed"

	ItemStatusPending     = "pending"
	ItemStatusDownloading = "downloading"
	ItemStatusFinalizing  = "finalizing"
	ItemStatusCompleted   = "completed"
	ItemStatusFailed      = "failed"
	ItemStatusCancelled   = "cancelled"

	ItemKindVideo     = "video"
	ItemKindComicPage = "comic_page"
	ItemKindImage     = "image"

	streamBufSize      = 32 * 1024
	progressFlushEvery = 800 * time.Millisecond
)

var (
	ErrInvalidDriveURL = errors.New("invalid Google Drive URL")
	ErrBatchNotFound   = errors.New("drive import batch not found")
	ErrBatchConflict   = errors.New("drive import batch state conflict")
)

var videoExtensions = map[string]bool{
	".mp4":  true,
	".mkv":  true,
	".webm": true,
	".mov":  true,
	".m4v":  true,
	".avi":  true,
	".ts":   true,
	".mts":  true,
	".flv":  true,
	".wmv":  true,
	".mpeg": true,
	".mpg":  true,
	".3gp":  true,
}

var (
	reFolderPath     = regexp.MustCompile(`/folders/([A-Za-z0-9_-]{10,})`)
	reFilePath       = regexp.MustCompile(`/file/d/([A-Za-z0-9_-]{10,})`)
	reEmbeddedEntry  = regexp.MustCompile(`(?is)id=["']entry-([A-Za-z0-9_-]{10,})["'].*?<div[^>]*class=["'][^"']*flip-entry-title[^"']*["'][^>]*>(.*?)</div>`)
	reAnchorFileLink = regexp.MustCompile(`(?is)<a[^>]+href=["'][^"']*/file/d/([A-Za-z0-9_-]{10,})[^"']*["'][^>]*>(.*?)</a>`)
	reFormAction     = regexp.MustCompile(`(?is)<form[^>]*id=["']download-form["'][^>]*action=["']([^"']+)["']`)
	reHiddenInput    = regexp.MustCompile(`(?is)<input[^>]*type=["']hidden["'][^>]*>`)
	reAttrName       = regexp.MustCompile(`(?is)\bname=["']([^"']+)["']`)
	reAttrValue      = regexp.MustCompile(`(?is)\bvalue=["']([^"']*)["']`)
	reHTMLTags       = regexp.MustCompile(`(?is)<[^>]+>`)
)

// Options configures the background Google Drive sequential importer.
type Options struct {
	DefaultAPIKey string
	DriveBaseURL  string // optional test override (default https://drive.google.com)
	DownloadURL   string // optional test override (default https://drive.usercontent.google.com/download)
	APIBaseURL    string // optional test override (default https://www.googleapis.com/drive/v3)
	HTTPClient    *http.Client
}

// CreateInput holds parameters to queue a Google Drive import batch.
type CreateInput struct {
	FolderURL    string `json:"folder_url"`
	CollectionID string `json:"collection_id"`
	APIKey       string `json:"api_key"`
}

// Batch represents a persisted Drive import batch.
type Batch struct {
	ID               string     `json:"id"`
	FolderURL        string     `json:"folder_url"`
	FolderID         string     `json:"folder_id"`
	SourceKind       string     `json:"source_kind"`
	CollectionID     string     `json:"collection_id,omitempty"`
	Status           string     `json:"status"`
	TotalFiles       int        `json:"total_files"`
	CompletedFiles   int        `json:"completed_files"`
	FailedFiles      int        `json:"failed_files"`
	CurrentFileName  string     `json:"current_file_name,omitempty"`
	CurrentFileBytes int64      `json:"current_file_bytes"`
	CurrentFileTotal int64      `json:"current_file_total"`
	ErrorMessage     string     `json:"error_message,omitempty"`
	CreatedAt        time.Time  `json:"created_at"`
	UpdatedAt        time.Time  `json:"updated_at"`
	FinishedAt       *time.Time `json:"finished_at,omitempty"`
	Items            []Item     `json:"items,omitempty"`
}

// Item represents one queued or imported Drive file inside a Batch.
type Item struct {
	ID              string    `json:"id"`
	BatchID         string    `json:"batch_id"`
	DriveFileID     string    `json:"drive_file_id"`
	FileName        string    `json:"file_name"`
	MimeType        string    `json:"mime_type,omitempty"`
	ExpectedSize    int64     `json:"expected_size"`
	DownloadedBytes int64     `json:"downloaded_bytes"`
	Status          string    `json:"status"`
	ItemKind        string    `json:"item_kind"`
	MediaID         string    `json:"media_id,omitempty"`
	TargetComicID   string    `json:"target_comic_id,omitempty"`
	TargetImageID   string    `json:"target_image_id,omitempty"`
	GroupName       string    `json:"group_name,omitempty"`
	ErrorMessage    string    `json:"error_message,omitempty"`
	SortOrder       int       `json:"sort_order"`
	UpdatedAt       time.Time `json:"updated_at"`
}

// Service manages durable, sequential background downloads from Google Drive folders/files.
type Service struct {
	db         *database.DB
	storage    *storage.Manager
	comics     *comics.Repository
	images     *images.Repository
	opts       Options
	logger     *slog.Logger
	nowFunc    func() time.Time
	onFinalize func(ctx context.Context, mediaID string)

	allowTestHosts bool

	wakeCh chan struct{}
	wg     sync.WaitGroup
	cancel context.CancelFunc

	mu          sync.Mutex
	activeBatch string
	activeCanc  context.CancelFunc
	batchKeys   map[string]string // ephemeral API key kept only in memory
}

// NewService constructs a Google Drive background import Service.
func NewService(db *database.DB, store *storage.Manager, opts Options, logger *slog.Logger) *Service {
	allowTest := false
	if strings.TrimSpace(opts.DriveBaseURL) == "" {
		opts.DriveBaseURL = "https://drive.google.com"
	} else {
		allowTest = true
	}
	if strings.TrimSpace(opts.DownloadURL) == "" {
		opts.DownloadURL = "https://drive.usercontent.google.com/download"
	} else {
		allowTest = true
	}
	if strings.TrimSpace(opts.APIBaseURL) == "" {
		opts.APIBaseURL = "https://www.googleapis.com/drive/v3"
	} else {
		allowTest = true
	}
	if logger == nil {
		logger = slog.New(slog.NewJSONHandler(io.Discard, nil))
	}
	return &Service{
		db:             db,
		storage:        store,
		opts:           opts,
		logger:         logger,
		nowFunc:        func() time.Time { return time.Now().UTC() },
		allowTestHosts: allowTest,
		wakeCh:         make(chan struct{}, 1),
		batchKeys:      make(map[string]string),
	}
}

// SetOnFinalize registers a callback invoked after each downloaded video is saved to media/library.
func (s *Service) SetOnFinalize(fn func(ctx context.Context, mediaID string)) {
	s.onFinalize = fn
}

// SetComicsRepo enables smart classification of multi-image Drive folders into Comics.
func (s *Service) SetComicsRepo(repo *comics.Repository) {
	s.comics = repo
}

// SetImagesRepo enables smart classification of loose Drive images into the Images gallery.
func (s *Service) SetImagesRepo(repo *images.Repository) {
	s.images = repo
}

// Start reconciles interrupted batches from previous runs and launches the sequential background worker.
func (s *Service) Start(ctx context.Context) error {
	if err := s.reconcileInterrupted(ctx); err != nil {
		return err
	}
	workerCtx, cancel := context.WithCancel(ctx)
	s.cancel = cancel
	s.wg.Add(1)
	go s.runLoop(workerCtx)
	s.signal()
	return nil
}

// Stop halts the background worker cleanly and waits for active HTTP streams to close.
func (s *Service) Stop() {
	if s.cancel != nil {
		s.cancel()
	}
	s.wg.Wait()
}

func (s *Service) signal() {
	select {
	case s.wakeCh <- struct{}{}:
	default:
	}
}

// ParseDriveLink extracts source kind (folder or file) and Drive ID from a Google Drive URL.
func ParseDriveLink(rawURL string, allowAnyHost bool) (kind string, id string, cleanURL string, err error) {
	trimmed := strings.TrimSpace(rawURL)
	if trimmed == "" {
		return "", "", "", fmt.Errorf("%w: URL cannot be empty", ErrInvalidDriveURL)
	}
	u, err := url.Parse(trimmed)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") {
		return "", "", "", fmt.Errorf("%w: must be an http/https Google Drive link", ErrInvalidDriveURL)
	}
	host := strings.ToLower(u.Hostname())
	if !allowAnyHost {
		if host != "drive.google.com" && host != "docs.google.com" && host != "drive.usercontent.google.com" {
			return "", "", "", fmt.Errorf("%w: unsupported host %q", ErrInvalidDriveURL, host)
		}
	}

	if m := reFolderPath.FindStringSubmatch(u.Path); len(m) == 2 {
		return SourceKindFolder, m[1], trimmed, nil
	}
	if strings.Contains(u.Path, "folderview") {
		if fid := strings.TrimSpace(u.Query().Get("id")); isValidDriveID(fid) {
			return SourceKindFolder, fid, trimmed, nil
		}
	}
	if m := reFilePath.FindStringSubmatch(u.Path); len(m) == 2 {
		return SourceKindFile, m[1], trimmed, nil
	}
	if qid := strings.TrimSpace(u.Query().Get("id")); isValidDriveID(qid) {
		return SourceKindFile, qid, trimmed, nil
	}

	return "", "", "", fmt.Errorf("%w: could not find Google Drive folder or file ID", ErrInvalidDriveURL)
}

func isValidDriveID(id string) bool {
	if len(id) < 10 || len(id) > 128 {
		return false
	}
	for i := 0; i < len(id); i++ {
		c := id[i]
		if !((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-' || c == '_') {
			return false
		}
	}
	return true
}

// CreateBatch validates the Drive URL, persists a queued batch in SQLite, and wakes the background worker.
func (s *Service) CreateBatch(ctx context.Context, in CreateInput) (Batch, error) {
	kind, driveID, cleanURL, err := ParseDriveLink(in.FolderURL, s.allowTestHosts)
	if err != nil {
		return Batch{}, err
	}

	colID := strings.TrimSpace(in.CollectionID)
	if colID != "" {
		if !storage.IsValidOpaqueID(colID) {
			return Batch{}, fmt.Errorf("%w: invalid collection_id", ErrInvalidDriveURL)
		}
		var exists int
		if err := s.db.SQL.QueryRowContext(ctx, `SELECT COUNT(*) FROM collections WHERE id = ?`, colID).Scan(&exists); err != nil {
			return Batch{}, err
		}
		if exists == 0 {
			return Batch{}, fmt.Errorf("%w: collection not found", ErrInvalidDriveURL)
		}
	}

	batchID, err := storage.NewOpaqueID()
	if err != nil {
		return Batch{}, fmt.Errorf("generate batch id: %w", err)
	}
	now := s.nowFunc()
	nowStr := now.Format(time.RFC3339Nano)

	batch := Batch{
		ID:           batchID,
		FolderURL:    cleanURL,
		FolderID:     driveID,
		SourceKind:   kind,
		CollectionID: colID,
		Status:       BatchStatusQueued,
		CreatedAt:    now,
		UpdatedAt:    now,
	}

	err = database.RetryBusy(ctx, func() error {
		_, err := s.db.SQL.ExecContext(ctx, `
			INSERT INTO drive_import_batches (
				id, folder_url, folder_id, source_kind, collection_id, status,
				total_files, completed_files, failed_files,
				current_file_name, current_file_bytes, current_file_total, error_message,
				created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, 0, 0, 0, '', 0, 0, '', ?, ?)`,
			batch.ID, batch.FolderURL, batch.FolderID, batch.SourceKind, batch.CollectionID,
			batch.Status, nowStr, nowStr,
		)
		return err
	})
	if err != nil {
		return Batch{}, fmt.Errorf("insert drive import batch: %w", err)
	}

	if apiKey := strings.TrimSpace(in.APIKey); apiKey != "" {
		s.mu.Lock()
		s.batchKeys[batch.ID] = apiKey
		s.mu.Unlock()
	}

	s.signal()
	return batch, nil
}

// ListBatches lists recent Google Drive import batches (newest first).
func (s *Service) ListBatches(ctx context.Context, limit int) ([]Batch, error) {
	if limit <= 0 || limit > 100 {
		limit = 20
	}
	rows, err := s.db.SQL.QueryContext(ctx, `
		SELECT id, folder_url, folder_id, source_kind, collection_id, status,
			total_files, completed_files, failed_files,
			current_file_name, current_file_bytes, current_file_total, error_message,
			created_at, updated_at, finished_at
		FROM drive_import_batches
		ORDER BY created_at DESC
		LIMIT ?`, limit,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []Batch
	for rows.Next() {
		b, err := scanBatch(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, b)
	}
	if out == nil {
		out = []Batch{}
	}
	return out, rows.Err()
}

// GetBatch returns one batch along with all its items.
func (s *Service) GetBatch(ctx context.Context, id string) (Batch, error) {
	if !storage.IsValidOpaqueID(id) {
		return Batch{}, ErrBatchNotFound
	}
	row := s.db.SQL.QueryRowContext(ctx, `
		SELECT id, folder_url, folder_id, source_kind, collection_id, status,
			total_files, completed_files, failed_files,
			current_file_name, current_file_bytes, current_file_total, error_message,
			created_at, updated_at, finished_at
		FROM drive_import_batches WHERE id = ?`, id,
	)
	b, err := scanBatch(row)
	if errors.Is(err, sql.ErrNoRows) {
		return Batch{}, ErrBatchNotFound
	}
	if err != nil {
		return Batch{}, err
	}

	itemRows, err := s.db.SQL.QueryContext(ctx, `
		SELECT id, batch_id, drive_file_id, file_name, mime_type,
			expected_size, downloaded_bytes, status, item_kind, media_id,
			target_comic_id, target_image_id, group_name,
			error_message, sort_order, updated_at
		FROM drive_import_items
		WHERE batch_id = ?
		ORDER BY sort_order ASC`, id,
	)
	if err != nil {
		return Batch{}, err
	}
	defer itemRows.Close()

	var items []Item
	for itemRows.Next() {
		var it Item
		var upStr string
		if err := itemRows.Scan(
			&it.ID, &it.BatchID, &it.DriveFileID, &it.FileName, &it.MimeType,
			&it.ExpectedSize, &it.DownloadedBytes, &it.Status, &it.ItemKind, &it.MediaID,
			&it.TargetComicID, &it.TargetImageID, &it.GroupName,
			&it.ErrorMessage, &it.SortOrder, &upStr,
		); err != nil {
			return Batch{}, err
		}
		if it.ItemKind == "" {
			it.ItemKind = ItemKindVideo
		}
		it.UpdatedAt, _ = time.Parse(time.RFC3339Nano, upStr)
		items = append(items, it)
	}
	if items == nil {
		items = []Item{}
	}
	b.Items = items
	return b, itemRows.Err()
}

// CancelBatch stops an active or queued batch and cancels pending items without deleting completed videos.
func (s *Service) CancelBatch(ctx context.Context, id string) (Batch, error) {
	b, err := s.GetBatch(ctx, id)
	if err != nil {
		return Batch{}, err
	}
	switch b.Status {
	case BatchStatusCompleted, BatchStatusCompletedWithErrors, BatchStatusCancelled, BatchStatusFailed:
		return b, nil
	}

	s.mu.Lock()
	if s.activeBatch == id && s.activeCanc != nil {
		s.activeCanc()
	}
	delete(s.batchKeys, id)
	s.mu.Unlock()

	nowStr := s.nowFunc().Format(time.RFC3339Nano)
	err = database.RetryBusy(ctx, func() error {
		tx, err := s.db.SQL.BeginTx(ctx, nil)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `
			UPDATE drive_import_items
			SET status = ?, error_message = CASE WHEN status IN (?, ?, ?) THEN 'Đã hủy' ELSE error_message END, updated_at = ?
			WHERE batch_id = ? AND status IN (?, ?, ?)`,
			ItemStatusCancelled, ItemStatusPending, ItemStatusDownloading, ItemStatusFinalizing, nowStr,
			id, ItemStatusPending, ItemStatusDownloading, ItemStatusFinalizing,
		); err != nil {
			_ = tx.Rollback()
			return err
		}
		if _, err := tx.ExecContext(ctx, `
			UPDATE drive_import_batches
			SET status = ?, current_file_name = '', updated_at = ?, finished_at = ?
			WHERE id = ?`,
			BatchStatusCancelled, nowStr, nowStr, id,
		); err != nil {
			_ = tx.Rollback()
			return err
		}
		return tx.Commit()
	})
	if err != nil {
		return Batch{}, err
	}

	for _, it := range b.Items {
		if key, err := s.storage.NewStagingKey(it.ID); err == nil {
			_ = s.storage.RemoveStaging(key)
		}
	}

	return s.GetBatch(ctx, id)
}

// RetryBatch requeues failed/cancelled items (or a failed listing batch) and wakes the worker.
func (s *Service) RetryBatch(ctx context.Context, id string) (Batch, error) {
	b, err := s.GetBatch(ctx, id)
	if err != nil {
		return Batch{}, err
	}
	if b.Status == BatchStatusQueued || b.Status == BatchStatusListing || b.Status == BatchStatusRunning {
		return b, nil
	}

	nowStr := s.nowFunc().Format(time.RFC3339Nano)
	err = database.RetryBusy(ctx, func() error {
		tx, err := s.db.SQL.BeginTx(ctx, nil)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `
			UPDATE drive_import_items
			SET status = ?, downloaded_bytes = 0, error_message = '', updated_at = ?
			WHERE batch_id = ? AND status IN (?, ?)`,
			ItemStatusPending, nowStr, id, ItemStatusFailed, ItemStatusCancelled,
		); err != nil {
			_ = tx.Rollback()
			return err
		}
		if _, err := tx.ExecContext(ctx, `
			UPDATE drive_import_batches
			SET status = ?, failed_files = 0, error_message = '', current_file_name = '',
				current_file_bytes = 0, current_file_total = 0, updated_at = ?, finished_at = NULL
			WHERE id = ?`,
			BatchStatusQueued, nowStr, id,
		); err != nil {
			_ = tx.Rollback()
			return err
		}
		return tx.Commit()
	})
	if err != nil {
		return Batch{}, err
	}

	s.signal()
	return s.GetBatch(ctx, id)
}

func (s *Service) reconcileInterrupted(ctx context.Context) error {
	nowStr := s.nowFunc().Format(time.RFC3339Nano)
	rows, err := s.db.SQL.QueryContext(ctx, `
		SELECT id FROM drive_import_items WHERE status IN (?, ?)`,
		ItemStatusDownloading, ItemStatusFinalizing,
	)
	if err == nil {
		var ids []string
		for rows.Next() {
			var id string
			if rows.Scan(&id) == nil {
				ids = append(ids, id)
			}
		}
		_ = rows.Close()
		for _, id := range ids {
			if key, kerr := s.storage.NewStagingKey(id); kerr == nil {
				_ = s.storage.RemoveStaging(key)
			}
		}
	}

	return database.RetryBusy(ctx, func() error {
		if _, err := s.db.SQL.ExecContext(ctx, `
			UPDATE drive_import_items
			SET status = ?, downloaded_bytes = 0, updated_at = ?
			WHERE status IN (?, ?)`,
			ItemStatusPending, nowStr, ItemStatusDownloading, ItemStatusFinalizing,
		); err != nil {
			return err
		}
		_, err := s.db.SQL.ExecContext(ctx, `
			UPDATE drive_import_batches
			SET status = ?, current_file_name = '', current_file_bytes = 0, updated_at = ?
			WHERE status IN (?, ?)`,
			BatchStatusQueued, nowStr, BatchStatusListing, BatchStatusRunning,
		)
		return err
	})
}

func (s *Service) runLoop(ctx context.Context) {
	defer s.wg.Done()
	ticker := time.NewTicker(5 * time.Second)
	defer ticker.Stop()

	for {
		if ctx.Err() != nil {
			return
		}
		processed, err := s.processNextBatch(ctx)
		if err != nil && ctx.Err() == nil && s.logger != nil {
			s.logger.Warn("drive import worker error", slog.String("error", err.Error()))
		}
		if processed {
			continue
		}
		select {
		case <-ctx.Done():
			return
		case <-s.wakeCh:
		case <-ticker.C:
		}
	}
}

func (s *Service) processNextBatch(ctx context.Context) (bool, error) {
	var batchID string
	err := s.db.SQL.QueryRowContext(ctx, `
		SELECT id FROM drive_import_batches
		WHERE status = ?
		ORDER BY created_at ASC
		LIMIT 1`, BatchStatusQueued,
	).Scan(&batchID)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}

	batchCtx, batchCancel := context.WithCancel(ctx)
	s.mu.Lock()
	s.activeBatch = batchID
	s.activeCanc = batchCancel
	apiKey := s.batchKeys[batchID]
	s.mu.Unlock()

	defer func() {
		batchCancel()
		s.mu.Lock()
		if s.activeBatch == batchID {
			s.activeBatch = ""
			s.activeCanc = nil
		}
		delete(s.batchKeys, batchID)
		s.mu.Unlock()
	}()

	if apiKey == "" {
		apiKey = s.opts.DefaultAPIKey
	}

	b, err := s.GetBatch(batchCtx, batchID)
	if err != nil {
		return true, err
	}
	if b.Status == BatchStatusCancelled {
		return true, nil
	}

	// Step 1: discover items if not populated yet
	if len(b.Items) == 0 {
		s.updateBatchState(ctx, batchID, BatchStatusListing, "", 0, 0, "", 0, 0)
		discovered, err := s.discoverVideos(batchCtx, b, apiKey)
		if err != nil {
			if batchCtx.Err() != nil {
				return true, nil
			}
			s.failBatch(ctx, batchID, err.Error())
			return true, err
		}
		if len(discovered) == 0 {
			s.failBatch(ctx, batchID, "Không tìm thấy video hoặc hình ảnh hợp lệ nào trong liên kết Google Drive (kiểm tra quyền chia sẻ công khai).")
			return true, nil
		}
		if err := s.insertBatchItems(ctx, batchID, discovered); err != nil {
			s.failBatch(ctx, batchID, err.Error())
			return true, err
		}
		b, err = s.GetBatch(batchCtx, batchID)
		if err != nil {
			return true, err
		}
	}

	// Step 2: download pending items sequentially one by one
	s.updateBatchState(ctx, batchID, BatchStatusRunning, "", b.CompletedFiles, b.FailedFiles, "", 0, 0)

	completedCount := 0
	failedCount := 0
	for _, it := range b.Items {
		if it.Status == ItemStatusCompleted {
			completedCount++
			continue
		}
		if it.Status == ItemStatusCancelled {
			continue
		}
		if it.Status != ItemStatusPending {
			if it.Status == ItemStatusFailed {
				failedCount++
			}
			continue
		}

		// Re-check cancellation before each file
		cur, gerr := s.GetBatch(ctx, batchID)
		if gerr != nil || cur.Status == BatchStatusCancelled || batchCtx.Err() != nil {
			return true, nil
		}

		s.updateBatchState(ctx, batchID, BatchStatusRunning, "", completedCount, failedCount, it.FileName, 0, it.ExpectedSize)

		if err := s.processSingleItem(batchCtx, b, it, apiKey); err != nil {
			if batchCtx.Err() != nil {
				return true, nil
			}
			failedCount++
			s.markItemError(ctx, it.ID, err.Error())
			s.updateBatchState(ctx, batchID, BatchStatusRunning, "", completedCount, failedCount, "", 0, 0)
			if s.logger != nil {
				s.logger.Warn("drive import item failed",
					slog.String("batch_id", batchID),
					slog.String("file_id", it.DriveFileID),
					slog.String("file_name", it.FileName),
					slog.String("error", err.Error()),
				)
			}
			continue
		}

		completedCount++
		s.updateBatchState(ctx, batchID, BatchStatusRunning, "", completedCount, failedCount, "", 0, 0)
	}

	cur, gerr := s.GetBatch(ctx, batchID)
	if gerr == nil && cur.Status == BatchStatusCancelled {
		return true, nil
	}

	finalStatus := BatchStatusCompleted
	errMsg := ""
	if failedCount > 0 && completedCount == 0 {
		finalStatus = BatchStatusFailed
		errMsg = fmt.Sprintf("Tất cả %d video đều tải thất bại.", failedCount)
	} else if failedCount > 0 {
		finalStatus = BatchStatusCompletedWithErrors
		errMsg = fmt.Sprintf("Hoàn tất %d/%d video (%d video lỗi).", completedCount, completedCount+failedCount, failedCount)
	}
	s.finishBatch(ctx, batchID, finalStatus, completedCount, failedCount, errMsg)
	return true, nil
}

type discoveredVideo struct {
	DriveFileID string
	FileName    string
	MimeType    string
	Size        int64
	ItemKind    string
	GroupName   string
}

func (s *Service) discoverVideos(ctx context.Context, b Batch, apiKey string) ([]discoveredVideo, error) {
	if b.SourceKind == SourceKindFile {
		if apiKey != "" {
			if dv, err := s.fetchFileMetaAPI(ctx, b.FolderID, apiKey); err == nil {
				if isImageCandidate(dv.FileName, dv.MimeType) && s.images != nil {
					dv.ItemKind = ItemKindImage
				} else {
					dv.ItemKind = ItemKindVideo
				}
				return []discoveredVideo{dv}, nil
			}
		}
		return []discoveredVideo{{
			DriveFileID: b.FolderID,
			FileName:    "drive-" + b.FolderID + ".mp4",
			ItemKind:    ItemKindVideo,
		}}, nil
	}

	if apiKey != "" {
		items, err := s.listFolderAPI(ctx, b.FolderID, apiKey)
		if err == nil {
			return items, nil
		}
		if s.logger != nil {
			s.logger.Warn("drive api v3 listing failed, falling back to public folder view", slog.String("error", err.Error()))
		}
	}
	return s.listFolderPublicHTML(ctx, b.FolderID)
}

func (s *Service) newClient(withJar bool) *http.Client {
	if s.opts.HTTPClient != nil && !withJar {
		return s.opts.HTTPClient
	}
	var tr http.RoundTripper
	if s.opts.HTTPClient != nil && s.opts.HTTPClient.Transport != nil {
		tr = s.opts.HTTPClient.Transport
	}
	var jar http.CookieJar
	if withJar {
		jar, _ = cookiejar.New(nil)
	}
	return &http.Client{
		Transport: tr,
		Jar:       jar,
		Timeout:   0, // controlled by context per batch/cancel
	}
}

type driveAPIEntry struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	MimeType string `json:"mimeType"`
	Size     string `json:"size"`
}

func (s *Service) listFolderEntriesAPI(ctx context.Context, folderID, apiKey string) ([]driveAPIEntry, error) {
	client := s.newClient(false)
	var entries []driveAPIEntry
	pageToken := ""

	for {
		u, err := url.Parse(strings.TrimRight(s.opts.APIBaseURL, "/") + "/files")
		if err != nil {
			return nil, err
		}
		q := u.Query()
		q.Set("q", fmt.Sprintf("'%s' in parents and trashed = false", folderID))
		q.Set("fields", "nextPageToken,files(id,name,mimeType,size)")
		q.Set("pageSize", "100")
		q.Set("orderBy", "name_natural")
		q.Set("supportsAllDrives", "true")
		q.Set("includeItemsFromAllDrives", "true")
		q.Set("key", apiKey)
		if pageToken != "" {
			q.Set("pageToken", pageToken)
		}
		u.RawQuery = q.Encode()

		req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
		if err != nil {
			return nil, err
		}
		resp, err := client.Do(req)
		if err != nil {
			return nil, err
		}
		body, readErr := io.ReadAll(io.LimitReader(resp.Body, 4*1024*1024))
		_ = resp.Body.Close()
		if readErr != nil {
			return nil, readErr
		}
		if resp.StatusCode != http.StatusOK {
			return nil, fmt.Errorf("drive API returned HTTP %d", resp.StatusCode)
		}

		var parsed struct {
			NextPageToken string          `json:"nextPageToken"`
			Files         []driveAPIEntry `json:"files"`
		}
		if err := json.Unmarshal(body, &parsed); err != nil {
			return nil, err
		}
		entries = append(entries, parsed.Files...)
		if parsed.NextPageToken == "" {
			break
		}
		pageToken = parsed.NextPageToken
	}
	return entries, nil
}

func (s *Service) listFolderAPI(ctx context.Context, folderID, apiKey string) ([]discoveredVideo, error) {
	rootEntries, err := s.listFolderEntriesAPI(ctx, folderID, apiKey)
	if err != nil {
		return nil, err
	}

	var videos []discoveredVideo
	var rootImages []discoveredVideo
	var subfolders []driveAPIEntry

	for _, f := range rootEntries {
		if f.MimeType == "application/vnd.google-apps.folder" {
			subfolders = append(subfolders, f)
			continue
		}
		var sz int64
		_, _ = fmt.Sscan(f.Size, &sz)
		safeName := upload.SanitizeDisplayFilename(f.Name)
		if isVideoCandidate(f.Name, f.MimeType) {
			if safeName == "" {
				safeName = f.ID + ".mp4"
			}
			videos = append(videos, discoveredVideo{
				DriveFileID: f.ID,
				FileName:    safeName,
				MimeType:    f.MimeType,
				Size:        sz,
				ItemKind:    ItemKindVideo,
			})
		} else if isImageCandidate(f.Name, f.MimeType) {
			if safeName == "" {
				safeName = f.ID + ".jpg"
			}
			rootImages = append(rootImages, discoveredVideo{
				DriveFileID: f.ID,
				FileName:    safeName,
				MimeType:    f.MimeType,
				Size:        sz,
				ItemKind:    ItemKindImage,
			})
		}
	}

	var out []discoveredVideo
	out = append(out, videos...)

	if len(rootImages) > 0 {
		sort.SliceStable(rootImages, func(i, j int) bool { return rootImages[i].FileName < rootImages[j].FileName })
		if s.comics != nil && len(rootImages) >= 3 && len(videos) == 0 && len(subfolders) == 0 {
			groupName := "Truyện Drive " + shortIDPrefix(folderID)
			for i := range rootImages {
				rootImages[i].ItemKind = ItemKindComicPage
				rootImages[i].GroupName = groupName
			}
			out = append(out, rootImages...)
		} else if s.images != nil {
			out = append(out, rootImages...)
		}
	}

	// Inspect 1-level subfolders for comic chapters or nested videos/images.
	for _, sub := range subfolders {
		subEntries, subErr := s.listFolderEntriesAPI(ctx, sub.ID, apiKey)
		if subErr != nil {
			continue
		}
		var subImages []discoveredVideo
		for _, f := range subEntries {
			if f.MimeType == "application/vnd.google-apps.folder" {
				continue
			}
			var sz int64
			_, _ = fmt.Sscan(f.Size, &sz)
			safeName := upload.SanitizeDisplayFilename(f.Name)
			if isVideoCandidate(f.Name, f.MimeType) {
				if safeName == "" {
					safeName = f.ID + ".mp4"
				}
				out = append(out, discoveredVideo{
					DriveFileID: f.ID,
					FileName:    safeName,
					MimeType:    f.MimeType,
					Size:        sz,
					ItemKind:    ItemKindVideo,
				})
			} else if isImageCandidate(f.Name, f.MimeType) {
				if safeName == "" {
					safeName = f.ID + ".jpg"
				}
				subImages = append(subImages, discoveredVideo{
					DriveFileID: f.ID,
					FileName:    safeName,
					MimeType:    f.MimeType,
					Size:        sz,
				})
			}
		}
		if len(subImages) > 0 {
			sort.SliceStable(subImages, func(i, j int) bool { return subImages[i].FileName < subImages[j].FileName })
			if s.comics != nil && len(subImages) >= 2 {
				groupName := strings.TrimSpace(sub.Name)
				if groupName == "" {
					groupName = "Truyện Drive " + shortIDPrefix(sub.ID)
				}
				for i := range subImages {
					subImages[i].ItemKind = ItemKindComicPage
					subImages[i].GroupName = groupName
				}
				out = append(out, subImages...)
			} else if s.images != nil {
				for i := range subImages {
					subImages[i].ItemKind = ItemKindImage
				}
				out = append(out, subImages...)
			}
		}
	}

	return out, nil
}

func (s *Service) fetchFileMetaAPI(ctx context.Context, fileID, apiKey string) (discoveredVideo, error) {
	client := s.newClient(false)
	u := fmt.Sprintf("%s/files/%s?fields=id,name,mimeType,size&supportsAllDrives=true&key=%s",
		strings.TrimRight(s.opts.APIBaseURL, "/"), url.PathEscape(fileID), url.QueryEscape(apiKey))
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return discoveredVideo{}, err
	}
	resp, err := client.Do(req)
	if err != nil {
		return discoveredVideo{}, err
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 512*1024))
	_ = resp.Body.Close()
	if err != nil || resp.StatusCode != http.StatusOK {
		return discoveredVideo{}, fmt.Errorf("drive file metadata failed (%d)", resp.StatusCode)
	}
	var parsed struct {
		ID       string `json:"id"`
		Name     string `json:"name"`
		MimeType string `json:"mimeType"`
		Size     string `json:"size"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil {
		return discoveredVideo{}, err
	}
	var sz int64
	_, _ = fmt.Sscan(parsed.Size, &sz)
	safeName := upload.SanitizeDisplayFilename(parsed.Name)
	if safeName == "" {
		safeName = fileID + ".mp4"
	}
	return discoveredVideo{
		DriveFileID: fileID,
		FileName:    safeName,
		MimeType:    parsed.MimeType,
		Size:        sz,
	}, nil
}

func (s *Service) listFolderPublicHTML(ctx context.Context, folderID string) ([]discoveredVideo, error) {
	client := s.newClient(false)
	target := fmt.Sprintf("%s/embeddedfolderview?id=%s#list",
		strings.TrimRight(s.opts.DriveBaseURL, "/"), url.QueryEscape(folderID))

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (compatible; MediaVault/1.0)")

	resp, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("fetch folder page: %w", err)
	}
	bodyBytes, err := io.ReadAll(io.LimitReader(resp.Body, 4*1024*1024))
	_ = resp.Body.Close()
	if err != nil {
		return nil, err
	}
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("Google Drive trả về HTTP %d (thư mục có thể đang ở chế độ riêng tư)", resp.StatusCode)
	}

	rawHTML := string(bodyBytes)
	if strings.Contains(strings.ToLower(rawHTML), "accounts.google.com/servicelogin") {
		return nil, errors.New("thư mục Google Drive đang ở chế độ riêng tư, hãy bật 'Bất kỳ ai có đường liên kết'")
	}

	seen := make(map[string]bool)
	var videos []discoveredVideo
	var imgs []discoveredVideo

	addMatch := func(fileID, rawTitle string) {
		if !isValidDriveID(fileID) || seen[fileID] {
			return
		}
		cleanTitle := strings.TrimSpace(html.UnescapeString(reHTMLTags.ReplaceAllString(rawTitle, "")))
		safeName := upload.SanitizeDisplayFilename(cleanTitle)
		if safeName == "" {
			return
		}
		if isVideoCandidate(cleanTitle, "") {
			seen[fileID] = true
			videos = append(videos, discoveredVideo{
				DriveFileID: fileID,
				FileName:    safeName,
				ItemKind:    ItemKindVideo,
			})
		} else if isImageCandidate(cleanTitle, "") {
			seen[fileID] = true
			imgs = append(imgs, discoveredVideo{
				DriveFileID: fileID,
				FileName:    safeName,
				ItemKind:    ItemKindImage,
			})
		}
	}

	for _, m := range reEmbeddedEntry.FindAllStringSubmatch(rawHTML, -1) {
		addMatch(m[1], m[2])
	}
	if len(videos) == 0 && len(imgs) == 0 {
		for _, m := range reAnchorFileLink.FindAllStringSubmatch(rawHTML, -1) {
			addMatch(m[1], m[2])
		}
	}

	out := append([]discoveredVideo(nil), videos...)
	if len(imgs) > 0 {
		sort.SliceStable(imgs, func(i, j int) bool { return imgs[i].FileName < imgs[j].FileName })
		if s.comics != nil && len(imgs) >= 3 && len(videos) == 0 {
			groupName := "Truyện Drive " + shortIDPrefix(folderID)
			for i := range imgs {
				imgs[i].ItemKind = ItemKindComicPage
				imgs[i].GroupName = groupName
			}
			out = append(out, imgs...)
		} else if s.images != nil {
			out = append(out, imgs...)
		}
	}

	return out, nil
}

func isVideoCandidate(filename, mimeType string) bool {
	if strings.HasPrefix(strings.ToLower(strings.TrimSpace(mimeType)), "video/") {
		return true
	}
	ext := strings.ToLower(filepath.Ext(strings.TrimSpace(filename)))
	return videoExtensions[ext]
}

func isImageCandidate(filename, mimeType string) bool {
	if strings.HasPrefix(strings.ToLower(strings.TrimSpace(mimeType)), "image/") {
		return true
	}
	_, ok := storage.SanitizeImageExtension(filename)
	return ok
}

func shortIDPrefix(id string) string {
	if len(id) > 6 {
		return id[:6]
	}
	return id
}

func (s *Service) processSingleItem(ctx context.Context, b Batch, it Item, apiKey string) error {
	if _, err := s.storage.CheckSpaceReserve(); err != nil {
		return fmt.Errorf("không đủ dung lượng trống an toàn trên máy chủ: %w", err)
	}

	s.markItemStatus(ctx, it.ID, ItemStatusDownloading)
	stagingKey, err := s.storage.NewStagingKey(it.ID)
	if err != nil {
		return err
	}
	_ = s.storage.RemoveStaging(stagingKey)

	resp, resolvedName, totalSize, err := s.openDriveDownloadStream(ctx, it.DriveFileID, apiKey)
	if err != nil {
		return err
	}
	defer resp.Body.Close()

	displayFilename := it.FileName
	if resolvedName != "" {
		if safe := upload.SanitizeDisplayFilename(resolvedName); safe != "" {
			displayFilename = safe
		}
	}
	if totalSize > 0 {
		if _, err := s.storage.CheckSpaceForUpload(totalSize); err != nil {
			return fmt.Errorf("không đủ dung lượng đĩa cho tệp %s: %w", displayFilename, err)
		}
	}

	// Route single-file Drive links or classified images/comics cleanly when repositories are configured.
	effectiveKind := it.ItemKind
	if effectiveKind == "" || (b.SourceKind == SourceKindFile && isImageCandidate(displayFilename, resp.Header.Get("Content-Type"))) {
		if isImageCandidate(displayFilename, resp.Header.Get("Content-Type")) && s.images != nil {
			effectiveKind = ItemKindImage
		} else {
			effectiveKind = ItemKindVideo
		}
	}

	if effectiveKind == ItemKindComicPage && s.comics != nil {
		return s.ingestDriveComicPage(ctx, b, it, displayFilename, totalSize, resp.Body)
	}
	if effectiveKind == ItemKindImage && s.images != nil {
		return s.ingestDriveImage(ctx, b, it, displayFilename, totalSize, resp.Body)
	}

	f, err := s.storage.CreateStagingFile(stagingKey)
	if err != nil {
		return fmt.Errorf("create staging file: %w", err)
	}
	cleanupStaging := true
	defer func() {
		if cleanupStaging {
			_ = f.Close()
			_ = s.storage.RemoveStaging(stagingKey)
		}
	}()

	h := sha256.New()
	buf := make([]byte, streamBufSize)
	var header [512]byte
	headerLen := 0
	var written int64
	lastFlush := time.Now()

	for {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		n, rerr := resp.Body.Read(buf)
		if n > 0 {
			if _, werr := f.Write(buf[:n]); werr != nil {
				return fmt.Errorf("write staging file: %w", werr)
			}
			_, _ = h.Write(buf[:n])
			if headerLen < len(header) {
				copied := copy(header[headerLen:], buf[:n])
				headerLen += copied
			}
			written += int64(n)
			if time.Since(lastFlush) >= progressFlushEvery {
				if _, qerr := s.storage.CheckSpaceReserve(); qerr != nil {
					return fmt.Errorf("vượt quá hạn mức dung lượng lưu trữ: %w", qerr)
				}
				s.updateItemProgress(ctx, b.ID, it.ID, displayFilename, written, totalSize)
				lastFlush = time.Now()
			}
		}
		if rerr != nil {
			if errors.Is(rerr, io.EOF) {
				break
			}
			return fmt.Errorf("download stream interrupted: %w", rerr)
		}
	}

	if written == 0 {
		return errors.New("tệp tải về có kích thước 0 byte")
	}
	if err := f.Sync(); err != nil {
		return fmt.Errorf("sync downloaded file: %w", err)
	}
	if err := f.Close(); err != nil {
		return fmt.Errorf("close staging file: %w", err)
	}

	s.markItemStatus(ctx, it.ID, ItemStatusFinalizing)
	s.updateItemProgress(ctx, b.ID, it.ID, displayFilename, written, written)

	mediaID, err := storage.NewOpaqueID()
	if err != nil {
		return err
	}
	libraryKey, err := s.storage.NewLibraryKey(mediaID, displayFilename)
	if err != nil {
		return err
	}

	if err := s.storage.FinalizeStagingToLibrary(stagingKey, libraryKey); err != nil {
		return err
	}
	cleanupStaging = false

	libInfo, err := s.storage.StatLibrary(libraryKey)
	if err != nil {
		return err
	}
	container, mimeType := upload.DetectContainerAndMIME(header[:headerLen], displayFilename)
	shaHex := hex.EncodeToString(h.Sum(nil))
	title := strings.TrimSuffix(displayFilename, path.Ext(displayFilename))
	if strings.TrimSpace(title) == "" {
		title = displayFilename
	}

	if err := s.commitImportedMedia(ctx, b.CollectionID, it.ID, mediaID, libraryKey, title, displayFilename, container, mimeType, libInfo.Size(), shaHex, libInfo.ModTime().UnixNano()); err != nil {
		return err
	}

	if s.onFinalize != nil {
		s.onFinalize(ctx, mediaID)
	}
	return nil
}

func (s *Service) ingestDriveComicPage(ctx context.Context, b Batch, it Item, displayFilename string, totalSize int64, body io.Reader) error {
	ext, ok := storage.SanitizeImageExtension(displayFilename)
	if !ok {
		ext = ".jpg"
	}
	groupTitle := strings.TrimSpace(it.GroupName)
	if groupTitle == "" {
		groupTitle = "Truyện Drive " + shortIDPrefix(b.FolderID)
	}

	comicID, err := s.ensureDriveComicForGroup(ctx, b.ID, groupTitle)
	if err != nil {
		return err
	}
	comicSummary, err := s.comics.GetSummaryByID(ctx, comicID)
	if err != nil {
		return err
	}
	pageNum := comicSummary.PageCount + 1
	pageKey, err := s.storage.NewComicPageKey(comicSummary.StorageDir, pageNum, ext)
	if err != nil {
		return err
	}
	written, err := s.storage.WriteComicPage(pageKey, body)
	if err != nil {
		return err
	}
	if written == 0 {
		_ = s.storage.RemoveComicPage(pageKey)
		return errors.New("tệp ảnh tải về có kích thước 0 byte")
	}

	s.markItemStatus(ctx, it.ID, ItemStatusFinalizing)
	s.updateItemProgress(ctx, b.ID, it.ID, displayFilename, written, written)

	wDim, hDim := probeImageDimFromComic(s.storage, pageKey)
	pageID, err := storage.NewOpaqueID()
	if err != nil {
		_ = s.storage.RemoveComicPage(pageKey)
		return err
	}
	if _, err := s.comics.AddPages(ctx, comicID, []comics.ComicPage{{
		ID:               pageID,
		ComicID:          comicID,
		PageNumber:       pageNum,
		OriginalFilename: displayFilename,
		StorageKey:       pageKey,
		MimeType:         mimeForImageExt(ext),
		SizeBytes:        written,
		Width:            wDim,
		Height:           hDim,
	}}); err != nil {
		_ = s.storage.RemoveComicPage(pageKey)
		return err
	}

	nowStr := s.nowFunc().Format(time.RFC3339Nano)
	return database.RetryBusy(ctx, func() error {
		_, err := s.db.SQL.ExecContext(ctx, `
			UPDATE drive_import_items
			SET status = ?, item_kind = ?, target_comic_id = ?, file_name = ?, mime_type = ?,
			    expected_size = ?, downloaded_bytes = ?, updated_at = ?
			WHERE id = ?`,
			ItemStatusCompleted, ItemKindComicPage, comicID, displayFilename, mimeForImageExt(ext),
			written, written, nowStr, it.ID,
		)
		return err
	})
}

func (s *Service) ensureDriveComicForGroup(ctx context.Context, batchID, groupTitle string) (string, error) {
	var existingID string
	err := s.db.SQL.QueryRowContext(ctx, `
		SELECT target_comic_id FROM drive_import_items
		WHERE batch_id = ? AND group_name = ? AND target_comic_id != ''
		LIMIT 1`, batchID, groupTitle,
	).Scan(&existingID)
	if err == nil && existingID != "" {
		return existingID, nil
	}

	comicID, err := storage.NewOpaqueID()
	if err != nil {
		return "", err
	}
	dirKey, err := s.storage.NewComicDirKey(comicID, groupTitle)
	if err != nil {
		return "", err
	}
	if _, err := s.storage.EnsureComicDir(dirKey); err != nil {
		return "", err
	}
	if _, err := s.comics.Create(ctx, comicID, groupTitle, "Nhập tự động từ Google Drive", groupTitle, dirKey); err != nil {
		_ = s.storage.RemoveComicDir(dirKey)
		return "", err
	}
	return comicID, nil
}

func (s *Service) ingestDriveImage(ctx context.Context, b Batch, it Item, displayFilename string, totalSize int64, body io.Reader) error {
	ext, ok := storage.SanitizeImageExtension(displayFilename)
	if !ok {
		ext = ".jpg"
	}
	imgID, err := storage.NewOpaqueID()
	if err != nil {
		return err
	}
	imgKey, err := s.storage.NewImageKey(imgID, ext)
	if err != nil {
		return err
	}
	h := sha256.New()
	written, err := s.storage.WriteImage(imgKey, io.TeeReader(body, h))
	if err != nil {
		_ = s.storage.RemoveImage(imgKey)
		return err
	}
	if written == 0 {
		_ = s.storage.RemoveImage(imgKey)
		return errors.New("tệp ảnh tải về có kích thước 0 byte")
	}

	s.markItemStatus(ctx, it.ID, ItemStatusFinalizing)
	s.updateItemProgress(ctx, b.ID, it.ID, displayFilename, written, written)

	sumHex := hex.EncodeToString(h.Sum(nil))
	finalImageID := ""
	if existing, dup, derr := s.images.FindBySHA256(ctx, sumHex); derr == nil && dup {
		_ = s.storage.RemoveImage(imgKey)
		finalImageID = existing.ID
	} else {
		wDim, hDim := probeImageDimFromImages(s.storage, imgKey)
		title := strings.TrimSpace(strings.TrimSuffix(displayFilename, path.Ext(displayFilename)))
		if title == "" {
			title = displayFilename
		}
		created, cerr := s.images.Create(ctx, images.CreateInput{
			ID:               imgID,
			Title:            title,
			OriginalFilename: displayFilename,
			StorageKey:       imgKey,
			MIMEType:         mimeForImageExt(ext),
			SizeBytes:        written,
			SHA256:           sumHex,
			Width:            wDim,
			Height:           hDim,
			SourceType:       "drive",
			SourceRef:        it.DriveFileID,
		})
		if cerr != nil {
			_ = s.storage.RemoveImage(imgKey)
			return cerr
		}
		finalImageID = created.ID
	}

	nowStr := s.nowFunc().Format(time.RFC3339Nano)
	return database.RetryBusy(ctx, func() error {
		_, err := s.db.SQL.ExecContext(ctx, `
			UPDATE drive_import_items
			SET status = ?, item_kind = ?, target_image_id = ?, file_name = ?, mime_type = ?,
			    expected_size = ?, downloaded_bytes = ?, updated_at = ?
			WHERE id = ?`,
			ItemStatusCompleted, ItemKindImage, finalImageID, displayFilename, mimeForImageExt(ext),
			written, written, nowStr, it.ID,
		)
		return err
	})
}

func probeImageDimFromComic(store *storage.Manager, key string) (int, int) {
	f, err := store.OpenComicPageForRead(key)
	if err != nil {
		return 0, 0
	}
	defer f.Close()
	cfg, _, err := image.DecodeConfig(f)
	if err != nil {
		return 0, 0
	}
	return cfg.Width, cfg.Height
}

func probeImageDimFromImages(store *storage.Manager, key string) (int, int) {
	f, err := store.OpenImageForRead(key)
	if err != nil {
		return 0, 0
	}
	defer f.Close()
	cfg, _, err := image.DecodeConfig(f)
	if err != nil {
		return 0, 0
	}
	return cfg.Width, cfg.Height
}

func mimeForImageExt(ext string) string {
	switch strings.ToLower(ext) {
	case ".jpg", ".jpeg":
		return "image/jpeg"
	case ".png":
		return "image/png"
	case ".webp":
		return "image/webp"
	case ".gif":
		return "image/gif"
	case ".avif":
		return "image/avif"
	default:
		return "application/octet-stream"
	}
}

func (s *Service) openDriveDownloadStream(ctx context.Context, fileID, apiKey string) (*http.Response, string, int64, error) {
	client := s.newClient(true)

	var targetURL string
	if apiKey != "" {
		targetURL = fmt.Sprintf("%s/files/%s?alt=media&supportsAllDrives=true&key=%s",
			strings.TrimRight(s.opts.APIBaseURL, "/"), url.PathEscape(fileID), url.QueryEscape(apiKey))
	} else {
		base := strings.TrimRight(s.opts.DownloadURL, "/")
		targetURL = fmt.Sprintf("%s?id=%s&export=download&confirm=t", base, url.QueryEscape(fileID))
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, targetURL, nil)
	if err != nil {
		return nil, "", 0, err
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (compatible; MediaVault/1.0)")

	resp, err := client.Do(req)
	if err != nil {
		return nil, "", 0, err
	}

	if resp.StatusCode == http.StatusOK && strings.Contains(strings.ToLower(resp.Header.Get("Content-Type")), "text/html") {
		htmlBytes, _ := io.ReadAll(io.LimitReader(resp.Body, 512*1024))
		_ = resp.Body.Close()

		confirmURL, ok := parseConfirmDownloadForm(string(htmlBytes), targetURL)
		if !ok {
			return nil, "", 0, errors.New("Google Drive yêu cầu đăng nhập hoặc tệp đã vượt giới hạn lượt tải")
		}
		req2, err := http.NewRequestWithContext(ctx, http.MethodGet, confirmURL, nil)
		if err != nil {
			return nil, "", 0, err
		}
		req2.Header.Set("User-Agent", "Mozilla/5.0 (compatible; MediaVault/1.0)")
		resp, err = client.Do(req2)
		if err != nil {
			return nil, "", 0, err
		}
		if strings.Contains(strings.ToLower(resp.Header.Get("Content-Type")), "text/html") {
			_ = resp.Body.Close()
			return nil, "", 0, errors.New("không thể vượt qua trang xác nhận tải của Google Drive (quá giới hạn tải hoặc tệp riêng tư)")
		}
	}

	if resp.StatusCode != http.StatusOK {
		_ = resp.Body.Close()
		return nil, "", 0, fmt.Errorf("tải tệp Google Drive thất bại (HTTP %d)", resp.StatusCode)
	}

	resolvedName := ""
	if cd := resp.Header.Get("Content-Disposition"); cd != "" {
		if _, params, err := mime.ParseMediaType(cd); err == nil {
			if fn := strings.TrimSpace(params["filename"]); fn != "" {
				resolvedName = fn
			}
		}
	}

	return resp, resolvedName, resp.ContentLength, nil
}

func parseConfirmDownloadForm(rawHTML, baseURL string) (string, bool) {
	m := reFormAction.FindStringSubmatch(rawHTML)
	if len(m) != 2 {
		return "", false
	}
	action := html.UnescapeString(m[1])
	u, err := url.Parse(action)
	if err != nil {
		return "", false
	}
	if !u.IsAbs() {
		if base, berr := url.Parse(baseURL); berr == nil {
			u = base.ResolveReference(u)
		}
	}
	q := u.Query()
	for _, inp := range reHiddenInput.FindAllString(rawHTML, -1) {
		nm := reAttrName.FindStringSubmatch(inp)
		vm := reAttrValue.FindStringSubmatch(inp)
		if len(nm) == 2 && len(vm) == 2 {
			q.Set(html.UnescapeString(nm[1]), html.UnescapeString(vm[1]))
		}
	}
	u.RawQuery = q.Encode()
	return u.String(), true
}

func (s *Service) commitImportedMedia(
	ctx context.Context,
	collectionID, itemID, mediaID, libraryKey, title, originalFilename, container, mimeType string,
	sizeBytes int64,
	shaHex string,
	mtimeNs int64,
) error {
	variantID, err := storage.NewOpaqueID()
	if err != nil {
		return err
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
		if collectionID != "" {
			if _, err := tx.ExecContext(ctx, `
				INSERT OR IGNORE INTO collection_items (collection_id, media_id, position, added_at)
				VALUES (?, ?, 0, ?)`,
				collectionID, mediaID, nowStr,
			); err != nil {
				_ = tx.Rollback()
				return err
			}
		}
		if _, err := tx.ExecContext(ctx, `
			UPDATE drive_import_items
			SET status = ?, media_id = ?, file_name = ?, mime_type = ?, expected_size = ?, downloaded_bytes = ?, updated_at = ?
			WHERE id = ?`,
			ItemStatusCompleted, mediaID, originalFilename, mimeType, sizeBytes, sizeBytes, nowStr, itemID,
		); err != nil {
			_ = tx.Rollback()
			return err
		}
		return tx.Commit()
	})
}

func (s *Service) insertBatchItems(ctx context.Context, batchID string, items []discoveredVideo) error {
	nowStr := s.nowFunc().Format(time.RFC3339Nano)
	return database.RetryBusy(ctx, func() error {
		tx, err := s.db.SQL.BeginTx(ctx, nil)
		if err != nil {
			return err
		}
		for idx, it := range items {
			itemID, err := storage.NewOpaqueID()
			if err != nil {
				_ = tx.Rollback()
				return err
			}
			kind := it.ItemKind
			if kind == "" {
				kind = ItemKindVideo
			}
			if _, err := tx.ExecContext(ctx, `
				INSERT INTO drive_import_items (
					id, batch_id, drive_file_id, file_name, mime_type,
					expected_size, downloaded_bytes, status, item_kind, media_id,
					target_comic_id, target_image_id, group_name,
					error_message, sort_order, updated_at
				) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, '', '', '', ?, '', ?, ?)`,
				itemID, batchID, it.DriveFileID, it.FileName, it.MimeType,
				it.Size, ItemStatusPending, kind, it.GroupName, idx+1, nowStr,
			); err != nil {
				_ = tx.Rollback()
				return err
			}
		}
		if _, err := tx.ExecContext(ctx, `
			UPDATE drive_import_batches SET total_files = ?, updated_at = ? WHERE id = ?`,
			len(items), nowStr, batchID,
		); err != nil {
			_ = tx.Rollback()
			return err
		}
		return tx.Commit()
	})
}

func (s *Service) updateBatchState(ctx context.Context, batchID, status, errMsg string, completed, failed int, curFile string, curBytes, curTotal int64) {
	nowStr := s.nowFunc().Format(time.RFC3339Nano)
	_ = database.RetryBusy(ctx, func() error {
		_, err := s.db.SQL.ExecContext(ctx, `
			UPDATE drive_import_batches
			SET status = ?, completed_files = ?, failed_files = ?,
				current_file_name = ?, current_file_bytes = ?, current_file_total = ?,
				error_message = ?, updated_at = ?
			WHERE id = ? AND status != ?`,
			status, completed, failed, curFile, curBytes, curTotal, errMsg, nowStr, batchID, BatchStatusCancelled,
		)
		return err
	})
}

func (s *Service) failBatch(ctx context.Context, batchID, errMsg string) {
	nowStr := s.nowFunc().Format(time.RFC3339Nano)
	_ = database.RetryBusy(ctx, func() error {
		_, err := s.db.SQL.ExecContext(ctx, `
			UPDATE drive_import_batches
			SET status = ?, error_message = ?, current_file_name = '', updated_at = ?, finished_at = ?
			WHERE id = ? AND status != ?`,
			BatchStatusFailed, errMsg, nowStr, nowStr, batchID, BatchStatusCancelled,
		)
		return err
	})
}

func (s *Service) finishBatch(ctx context.Context, batchID, status string, completed, failed int, errMsg string) {
	nowStr := s.nowFunc().Format(time.RFC3339Nano)
	_ = database.RetryBusy(ctx, func() error {
		_, err := s.db.SQL.ExecContext(ctx, `
			UPDATE drive_import_batches
			SET status = ?, completed_files = ?, failed_files = ?,
				current_file_name = '', current_file_bytes = 0, current_file_total = 0,
				error_message = ?, updated_at = ?, finished_at = ?
			WHERE id = ? AND status != ?`,
			status, completed, failed, errMsg, nowStr, nowStr, batchID, BatchStatusCancelled,
		)
		return err
	})
}

func (s *Service) markItemStatus(ctx context.Context, itemID, status string) {
	nowStr := s.nowFunc().Format(time.RFC3339Nano)
	_ = database.RetryBusy(ctx, func() error {
		_, err := s.db.SQL.ExecContext(ctx, `
			UPDATE drive_import_items SET status = ?, updated_at = ? WHERE id = ?`,
			status, nowStr, itemID,
		)
		return err
	})
}

func (s *Service) markItemError(ctx context.Context, itemID, errMsg string) {
	nowStr := s.nowFunc().Format(time.RFC3339Nano)
	_ = database.RetryBusy(ctx, func() error {
		_, err := s.db.SQL.ExecContext(ctx, `
			UPDATE drive_import_items SET status = ?, error_message = ?, updated_at = ? WHERE id = ?`,
			ItemStatusFailed, errMsg, nowStr, itemID,
		)
		return err
	})
}

func (s *Service) updateItemProgress(ctx context.Context, batchID, itemID, fileName string, bytesDone, totalBytes int64) {
	nowStr := s.nowFunc().Format(time.RFC3339Nano)
	_ = database.RetryBusy(ctx, func() error {
		_, _ = s.db.SQL.ExecContext(ctx, `
			UPDATE drive_import_items SET downloaded_bytes = ?, expected_size = ?, updated_at = ? WHERE id = ?`,
			bytesDone, totalBytes, nowStr, itemID,
		)
		_, err := s.db.SQL.ExecContext(ctx, `
			UPDATE drive_import_batches
			SET current_file_name = ?, current_file_bytes = ?, current_file_total = ?, updated_at = ?
			WHERE id = ?`,
			fileName, bytesDone, totalBytes, nowStr, batchID,
		)
		return err
	})
}

type scanner interface {
	Scan(dest ...any) error
}

func scanBatch(row scanner) (Batch, error) {
	var b Batch
	var createdStr, updatedStr string
	var finishedStr sql.NullString
	if err := row.Scan(
		&b.ID, &b.FolderURL, &b.FolderID, &b.SourceKind, &b.CollectionID, &b.Status,
		&b.TotalFiles, &b.CompletedFiles, &b.FailedFiles,
		&b.CurrentFileName, &b.CurrentFileBytes, &b.CurrentFileTotal, &b.ErrorMessage,
		&createdStr, &updatedStr, &finishedStr,
	); err != nil {
		return Batch{}, err
	}
	b.CreatedAt, _ = time.Parse(time.RFC3339Nano, createdStr)
	b.UpdatedAt, _ = time.Parse(time.RFC3339Nano, updatedStr)
	if finishedStr.Valid && finishedStr.String != "" {
		t, err := time.Parse(time.RFC3339Nano, finishedStr.String)
		if err == nil {
			b.FinishedAt = &t
		}
	}
	return b, nil
}
