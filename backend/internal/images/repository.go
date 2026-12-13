package images

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"

	"mediavault/internal/database"
)

var (
	ErrNotFound     = errors.New("image not found")
	ErrInvalidInput = errors.New("invalid image input")
)

// ImageItem represents an uploaded or imported standalone photo/artwork.
type ImageItem struct {
	ID               string    `json:"id"`
	Title            string    `json:"title"`
	Description      string    `json:"description"`
	OriginalFilename string    `json:"original_filename"`
	StorageKey       string    `json:"-"`
	ThumbKey         string    `json:"-"`
	MIMEType         string    `json:"mime_type"`
	SizeBytes        int64     `json:"size_bytes"`
	SHA256           string    `json:"sha256,omitempty"`
	Width            int       `json:"width"`
	Height           int       `json:"height"`
	IsFavorite       bool      `json:"is_favorite"`
	SourceType       string    `json:"source_type"`
	SourceRef        string    `json:"source_ref,omitempty"`
	FileURL          string    `json:"file_url"`
	ThumbURL         string    `json:"thumb_url"`
	CreatedAt        time.Time `json:"created_at"`
	UpdatedAt        time.Time `json:"updated_at"`
}

// CreateInput holds fields to insert a new image record.
type CreateInput struct {
	ID               string
	Title            string
	Description      string
	OriginalFilename string
	StorageKey       string
	ThumbKey         string
	MIMEType         string
	SizeBytes        int64
	SHA256           string
	Width            int
	Height           int
	SourceType       string
	SourceRef        string
}

// ListFilter specifies offset pagination, sorting, and filtering for images.
type ListFilter struct {
	Page         int
	Limit        int
	Sort         string
	FavoriteOnly bool
	Query        string
}

// ListResult holds a paginated page of images.
type ListResult struct {
	Items      []ImageItem `json:"items"`
	HasMore    bool        `json:"has_more"`
	TotalItems int         `json:"total_items"`
	Page       int         `json:"page"`
	Limit      int         `json:"limit"`
	TotalPages int         `json:"total_pages"`
}

// ImagePosition reports an image's 0-based index and 1-based page inside a filtered list.
type ImagePosition struct {
	ImageID     string `json:"image_id"`
	Found       bool   `json:"found"`
	Index       int    `json:"index"`
	Page        int    `json:"page"`
	DefaultPage int    `json:"default_page"`
	Limit       int    `json:"limit"`
	TotalItems  int    `json:"total_items"`
	TotalPages  int    `json:"total_pages"`
}

// PatchInput holds editable fields for an image.
type PatchInput struct {
	Title       *string
	Description *string
	IsFavorite  *bool
}

// ImageCounts summarizes image count and byte total.
type ImageCounts struct {
	TotalImages     int64 `json:"total_images"`
	TotalImageBytes int64 `json:"total_image_bytes"`
}

// Repository persists standalone images in SQLite.
type Repository struct {
	db      *database.DB
	nowFunc func() time.Time
}

// NewRepository creates an images Repository backed by db.
func NewRepository(db *database.DB) *Repository {
	return &Repository{
		db:      db,
		nowFunc: func() time.Time { return time.Now().UTC() },
	}
}

const selectImageCols = `
	SELECT id, title, description, original_filename, storage_key, thumb_key,
	       mime_type, size_bytes, sha256, width, height, is_favorite,
	       source_type, source_ref, created_at, updated_at
	FROM images`

type rowScanner interface {
	Scan(dest ...any) error
}

func scanImageRow(s rowScanner) (ImageItem, error) {
	var it ImageItem
	var favInt int
	var createdStr, updatedStr string
	if err := s.Scan(
		&it.ID, &it.Title, &it.Description, &it.OriginalFilename, &it.StorageKey, &it.ThumbKey,
		&it.MIMEType, &it.SizeBytes, &it.SHA256, &it.Width, &it.Height, &favInt,
		&it.SourceType, &it.SourceRef, &createdStr, &updatedStr,
	); err != nil {
		return ImageItem{}, err
	}
	it.IsFavorite = favInt != 0
	it.CreatedAt, _ = time.Parse(time.RFC3339Nano, createdStr)
	it.UpdatedAt, _ = time.Parse(time.RFC3339Nano, updatedStr)
	it.FileURL = fmt.Sprintf("/api/v1/images/%s/file", it.ID)
	it.ThumbURL = fmt.Sprintf("/api/v1/images/%s/thumb", it.ID)
	return it, nil
}

// Create inserts a new image row and returns the persisted ImageItem.
func (r *Repository) Create(ctx context.Context, in CreateInput) (ImageItem, error) {
	title := strings.TrimSpace(in.Title)
	if strings.TrimSpace(in.ID) == "" || title == "" || strings.TrimSpace(in.StorageKey) == "" {
		return ImageItem{}, fmt.Errorf("%w: id, title, and storage_key are required", ErrInvalidInput)
	}
	sourceType := strings.TrimSpace(in.SourceType)
	if sourceType == "" {
		sourceType = "upload"
	}
	nowStr := r.nowFunc().UTC().Format(time.RFC3339Nano)
	err := database.RetryBusy(ctx, func() error {
		_, err := r.db.SQL.ExecContext(ctx, `
			INSERT INTO images (
				id, title, description, original_filename, storage_key, thumb_key,
				mime_type, size_bytes, sha256, width, height, is_favorite,
				source_type, source_ref, created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
			in.ID, title, strings.TrimSpace(in.Description), strings.TrimSpace(in.OriginalFilename),
			in.StorageKey, in.ThumbKey, in.MIMEType, in.SizeBytes, in.SHA256,
			in.Width, in.Height, sourceType, strings.TrimSpace(in.SourceRef), nowStr, nowStr,
		)
		return err
	})
	if err != nil {
		return ImageItem{}, fmt.Errorf("insert image: %w", err)
	}
	return r.GetByID(ctx, in.ID)
}

// FindBySHA256 looks up an active image with matching sha256 digest.
func (r *Repository) FindBySHA256(ctx context.Context, sha256Hex string) (ImageItem, bool, error) {
	clean := strings.ToLower(strings.TrimSpace(sha256Hex))
	if clean == "" {
		return ImageItem{}, false, nil
	}
	row := r.db.SQL.QueryRowContext(ctx, selectImageCols+` WHERE sha256 = ? AND deleted_at IS NULL LIMIT 1`, clean)
	it, err := scanImageRow(row)
	if errors.Is(err, sql.ErrNoRows) {
		return ImageItem{}, false, nil
	}
	if err != nil {
		return ImageItem{}, false, err
	}
	return it, true, nil
}

// GetByID returns a single active image by ID.
func (r *Repository) GetByID(ctx context.Context, id string) (ImageItem, error) {
	if strings.TrimSpace(id) == "" {
		return ImageItem{}, ErrNotFound
	}
	row := r.db.SQL.QueryRowContext(ctx, selectImageCols+` WHERE id = ? AND deleted_at IS NULL`, id)
	it, err := scanImageRow(row)
	if errors.Is(err, sql.ErrNoRows) {
		return ImageItem{}, ErrNotFound
	}
	if err != nil {
		return ImageItem{}, fmt.Errorf("get image %s: %w", id, err)
	}
	return it, nil
}

func normalizeSort(raw string) (string, error) {
	mode := strings.ToLower(strings.TrimSpace(raw))
	if mode == "" {
		mode = "newest"
	}
	switch mode {
	case "newest", "oldest", "title_asc", "title_desc", "size_desc", "size_asc":
		return mode, nil
	default:
		return "", fmt.Errorf("%w: unsupported sort %q", ErrInvalidInput, raw)
	}
}

func escapeLike(s string) string {
	return strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(s)
}

func buildWhere(f ListFilter) (string, []any) {
	where := []string{"deleted_at IS NULL"}
	var args []any
	if f.FavoriteOnly {
		where = append(where, "is_favorite = 1")
	}
	if q := strings.TrimSpace(f.Query); q != "" {
		like := "%" + escapeLike(strings.ToLower(q)) + "%"
		where = append(where, `(LOWER(title) LIKE ? ESCAPE '\' OR LOWER(description) LIKE ? ESCAPE '\' OR LOWER(original_filename) LIKE ? ESCAPE '\')`)
		args = append(args, like, like, like)
	}
	return strings.Join(where, " AND "), args
}

// List returns paginated images matching f.
func (r *Repository) List(ctx context.Context, f ListFilter) (ListResult, error) {
	limit := f.Limit
	if limit <= 0 {
		limit = 24
	}
	if limit > 100 {
		limit = 100
	}
	page := f.Page
	if page < 1 {
		page = 1
	}
	sortMode, err := normalizeSort(f.Sort)
	if err != nil {
		return ListResult{}, err
	}

	whereSQL, args := buildWhere(f)
	var totalItems int
	if err := r.db.SQL.QueryRowContext(ctx, "SELECT COUNT(*) FROM images WHERE "+whereSQL, args...).Scan(&totalItems); err != nil {
		return ListResult{}, fmt.Errorf("count images: %w", err)
	}

	var orderBy string
	switch sortMode {
	case "newest":
		orderBy = "ORDER BY created_at DESC, id DESC"
	case "oldest":
		orderBy = "ORDER BY created_at ASC, id ASC"
	case "title_asc":
		orderBy = "ORDER BY LOWER(title) ASC, id ASC"
	case "title_desc":
		orderBy = "ORDER BY LOWER(title) DESC, id DESC"
	case "size_desc":
		orderBy = "ORDER BY size_bytes DESC, id DESC"
	case "size_asc":
		orderBy = "ORDER BY size_bytes ASC, id ASC"
	}

	totalPages := 0
	if totalItems > 0 {
		totalPages = (totalItems + limit - 1) / limit
	}
	offset := (page - 1) * limit
	query := selectImageCols + " WHERE " + whereSQL + " " + orderBy + " LIMIT ? OFFSET ?"
	queryArgs := append(append([]any{}, args...), limit, offset)

	rows, err := r.db.SQL.QueryContext(ctx, query, queryArgs...)
	if err != nil {
		return ListResult{}, fmt.Errorf("list images: %w", err)
	}
	defer rows.Close()

	items := make([]ImageItem, 0, limit)
	for rows.Next() {
		it, err := scanImageRow(rows)
		if err != nil {
			return ListResult{}, err
		}
		items = append(items, it)
	}
	if err := rows.Err(); err != nil {
		return ListResult{}, err
	}

	return ListResult{
		Items:      items,
		HasMore:    offset+len(items) < totalItems,
		TotalItems: totalItems,
		Page:       page,
		Limit:      limit,
		TotalPages: totalPages,
	}, nil
}

// FindPosition resolves the 0-based index and 1-based page of imageID inside filtered List parameters.
func (r *Repository) FindPosition(ctx context.Context, imageID string, f ListFilter) (ImagePosition, error) {
	if strings.TrimSpace(imageID) == "" {
		return ImagePosition{}, ErrNotFound
	}
	limit := f.Limit
	if limit <= 0 {
		limit = 24
	}
	if limit > 100 {
		limit = 100
	}
	sortMode, err := normalizeSort(f.Sort)
	if err != nil {
		return ImagePosition{}, err
	}

	var targetCreated, targetTitle string
	var targetSize int64
	err = r.db.SQL.QueryRowContext(ctx, `
		SELECT created_at, title, size_bytes
		FROM images
		WHERE id = ? AND deleted_at IS NULL`,
		imageID,
	).Scan(&targetCreated, &targetTitle, &targetSize)
	if errors.Is(err, sql.ErrNoRows) {
		return ImagePosition{}, ErrNotFound
	}
	if err != nil {
		return ImagePosition{}, fmt.Errorf("lookup image position %s: %w", imageID, err)
	}

	var defaultBefore int
	if err := r.db.SQL.QueryRowContext(ctx, `
		SELECT COUNT(*)
		FROM images
		WHERE deleted_at IS NULL AND (created_at > ? OR (created_at = ? AND id > ?))`,
		targetCreated, targetCreated, imageID,
	).Scan(&defaultBefore); err != nil {
		return ImagePosition{}, fmt.Errorf("count default image position: %w", err)
	}
	defaultPage := (defaultBefore / limit) + 1

	whereSQL, args := buildWhere(f)
	var totalItems int
	if err := r.db.SQL.QueryRowContext(ctx, "SELECT COUNT(*) FROM images WHERE "+whereSQL, args...).Scan(&totalItems); err != nil {
		return ImagePosition{}, fmt.Errorf("count filtered images: %w", err)
	}
	totalPages := 1
	if totalItems > 0 {
		totalPages = (totalItems + limit - 1) / limit
	}

	var matchCount int
	matchArgs := append(append([]any{}, args...), imageID)
	if err := r.db.SQL.QueryRowContext(ctx, "SELECT COUNT(*) FROM images WHERE "+whereSQL+" AND id = ?", matchArgs...).Scan(&matchCount); err != nil {
		return ImagePosition{}, fmt.Errorf("check image match: %w", err)
	}
	if matchCount == 0 {
		return ImagePosition{
			ImageID:     imageID,
			Found:       false,
			Index:       -1,
			Page:        defaultPage,
			DefaultPage: defaultPage,
			Limit:       limit,
			TotalItems:  totalItems,
			TotalPages:  totalPages,
		}, nil
	}

	var beforeCond string
	var beforeArgs []any
	switch sortMode {
	case "newest":
		beforeCond = "(created_at > ? OR (created_at = ? AND id > ?))"
		beforeArgs = []any{targetCreated, targetCreated, imageID}
	case "oldest":
		beforeCond = "(created_at < ? OR (created_at = ? AND id < ?))"
		beforeArgs = []any{targetCreated, targetCreated, imageID}
	case "title_asc":
		beforeCond = "(LOWER(title) < LOWER(?) OR (LOWER(title) = LOWER(?) AND id < ?))"
		beforeArgs = []any{targetTitle, targetTitle, imageID}
	case "title_desc":
		beforeCond = "(LOWER(title) > LOWER(?) OR (LOWER(title) = LOWER(?) AND id > ?))"
		beforeArgs = []any{targetTitle, targetTitle, imageID}
	case "size_desc":
		beforeCond = "(size_bytes > ? OR (size_bytes = ? AND id > ?))"
		beforeArgs = []any{targetSize, targetSize, imageID}
	case "size_asc":
		beforeCond = "(size_bytes < ? OR (size_bytes = ? AND id < ?))"
		beforeArgs = []any{targetSize, targetSize, imageID}
	}

	countArgs := append(append([]any{}, args...), beforeArgs...)
	var beforeCount int
	if err := r.db.SQL.QueryRowContext(ctx, "SELECT COUNT(*) FROM images WHERE "+whereSQL+" AND "+beforeCond, countArgs...).Scan(&beforeCount); err != nil {
		return ImagePosition{}, fmt.Errorf("count images before target: %w", err)
	}

	return ImagePosition{
		ImageID:     imageID,
		Found:       true,
		Index:       beforeCount,
		Page:        (beforeCount / limit) + 1,
		DefaultPage: defaultPage,
		Limit:       limit,
		TotalItems:  totalItems,
		TotalPages:  totalPages,
	}, nil
}

// Patch updates editable fields of an image.
func (r *Repository) Patch(ctx context.Context, id string, in PatchInput) (ImageItem, error) {
	if _, err := r.GetByID(ctx, id); err != nil {
		return ImageItem{}, err
	}

	var sets []string
	var args []any
	if in.Title != nil {
		trimmed := strings.TrimSpace(*in.Title)
		if trimmed == "" {
			return ImageItem{}, fmt.Errorf("%w: title must not be empty", ErrInvalidInput)
		}
		sets = append(sets, "title = ?")
		args = append(args, trimmed)
	}
	if in.Description != nil {
		sets = append(sets, "description = ?")
		args = append(args, strings.TrimSpace(*in.Description))
	}
	if in.IsFavorite != nil {
		fav := 0
		if *in.IsFavorite {
			fav = 1
		}
		sets = append(sets, "is_favorite = ?")
		args = append(args, fav)
	}
	if len(sets) == 0 {
		return r.GetByID(ctx, id)
	}
	nowStr := r.nowFunc().UTC().Format(time.RFC3339Nano)
	sets = append(sets, "updated_at = ?")
	args = append(args, nowStr, id)

	query := "UPDATE images SET " + strings.Join(sets, ", ") + " WHERE id = ? AND deleted_at IS NULL"
	if err := database.RetryBusy(ctx, func() error {
		_, err := r.db.SQL.ExecContext(ctx, query, args...)
		return err
	}); err != nil {
		return ImageItem{}, fmt.Errorf("patch image: %w", err)
	}
	return r.GetByID(ctx, id)
}

// Delete hard-deletes the image row and returns its storage_key and thumb_key for cleanup.
func (r *Repository) Delete(ctx context.Context, id string) (storageKey string, thumbKey string, err error) {
	err = database.RetryBusy(ctx, func() error {
		tx, err := r.db.SQL.BeginTx(ctx, nil)
		if err != nil {
			return err
		}
		defer func() { _ = tx.Rollback() }()

		err = tx.QueryRowContext(ctx, `SELECT storage_key, thumb_key FROM images WHERE id = ? AND deleted_at IS NULL`, id).Scan(&storageKey, &thumbKey)
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM images WHERE id = ?`, id); err != nil {
			return err
		}
		return tx.Commit()
	})
	return storageKey, thumbKey, err
}

// Counts returns total active image count and byte total.
func (r *Repository) Counts(ctx context.Context) (ImageCounts, error) {
	var c ImageCounts
	err := r.db.SQL.QueryRowContext(ctx, `
		SELECT COUNT(*), COALESCE(SUM(size_bytes), 0)
		FROM images
		WHERE deleted_at IS NULL`,
	).Scan(&c.TotalImages, &c.TotalImageBytes)
	if err != nil {
		return ImageCounts{}, fmt.Errorf("count images: %w", err)
	}
	return c, nil
}
