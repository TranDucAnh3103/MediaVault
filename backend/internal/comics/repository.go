package comics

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
	ErrNotFound       = errors.New("comic not found")
	ErrInvalidInput   = errors.New("invalid comic input")
	ErrDuplicateComic = errors.New("duplicate comic already exists")
)

// DuplicateComicError reports that an active comic matches the uploaded folder/pages.
type DuplicateComicError struct {
	ExistingID    string
	ExistingTitle string
	Message       string
}

func (e *DuplicateComicError) Error() string {
	return e.Message
}

func (e *DuplicateComicError) Unwrap() error {
	return ErrDuplicateComic
}

// PageSlot carries lightweight skeleton dimensions for every page in a comic.
type PageSlot struct {
	PageNumber int `json:"page_number"`
	Width      int `json:"width"`
	Height     int `json:"height"`
}

// Comic represents a stored comic/manga volume backed by an isolated folder of pages.
type Comic struct {
	ID             string      `json:"id"`
	Title          string      `json:"title"`
	Description    string      `json:"description"`
	SourceFolder   string      `json:"source_folder"`
	StorageDir     string      `json:"storage_dir"`
	PageCount      int         `json:"page_count"`
	SizeBytes      int64       `json:"size_bytes"`
	CoverPageIndex int         `json:"cover_page_index"`
	CoverURL       string      `json:"cover_url,omitempty"`
	IsFavorite     bool        `json:"is_favorite"`
	LastReadPage   int         `json:"last_read_page"`
	LastReadAt     *time.Time  `json:"last_read_at,omitempty"`
	CreatedAt      time.Time   `json:"created_at"`
	UpdatedAt      time.Time   `json:"updated_at"`
	Pages          []ComicPage `json:"pages,omitempty"`
	PageSlots      []PageSlot  `json:"page_slots,omitempty"`
}

// ComicPosition reports a comic's 0-based index and 1-based page inside a filtered/sorted list.
type ComicPosition struct {
	ComicID     string `json:"comic_id"`
	Found       bool   `json:"found"`
	Index       int    `json:"index"`
	Page        int    `json:"page"`
	DefaultPage int    `json:"default_page"`
	Limit       int    `json:"limit"`
	TotalItems  int    `json:"total_items"`
	TotalPages  int    `json:"total_pages"`
}

// ComicPage represents a single ordered page image inside a comic.
type ComicPage struct {
	ID               string    `json:"id"`
	ComicID          string    `json:"comic_id"`
	PageNumber       int       `json:"page_number"`
	OriginalFilename string    `json:"original_filename"`
	StorageKey       string    `json:"-"`
	MimeType         string    `json:"mime_type"`
	SizeBytes        int64     `json:"size_bytes"`
	Width            int       `json:"width"`
	Height           int       `json:"height"`
	URL              string    `json:"url"`
	CreatedAt        time.Time `json:"created_at"`
}

// ListFilter specifies offset pagination, sorting, and search filtering for comics.
type ListFilter struct {
	Page         int
	Limit        int
	Sort         string
	FavoriteOnly bool
	Query        string
}

// ListResult holds a paginated page of comics.
type ListResult struct {
	Items      []Comic `json:"items"`
	HasMore    bool    `json:"has_more"`
	TotalItems int     `json:"total_items"`
	Page       int     `json:"page"`
	Limit      int     `json:"limit"`
	TotalPages int     `json:"total_pages"`
}

// PatchInput describes editable user metadata for a comic.
type PatchInput struct {
	Title          *string
	Description    *string
	IsFavorite     *bool
	CoverPageIndex *int
}

// ComicCounts summarizes comic inventory counts and total size without walking disk.
type ComicCounts struct {
	TotalComics     int64 `json:"total_comics"`
	TotalPages      int64 `json:"total_pages"`
	TotalComicBytes int64 `json:"total_comic_bytes"`
}

// Repository persists comics and ordered comic pages in SQLite.
type Repository struct {
	db      *database.DB
	nowFunc func() time.Time
}

// NewRepository constructs a comics Repository backed by db.
func NewRepository(db *database.DB) *Repository {
	return &Repository{
		db:      db,
		nowFunc: func() time.Time { return time.Now().UTC() },
	}
}

const comicSelectColumns = `
	SELECT id, title, description, source_folder, storage_dir, page_count, size_bytes,
	       cover_page_index, is_favorite, last_read_page, last_read_at, created_at, updated_at
	FROM comics`

type rowScanner interface {
	Scan(dest ...any) error
}

func scanComicRow(s rowScanner) (Comic, error) {
	var c Comic
	var favInt int
	var lastReadAtStr sql.NullString
	var createdStr, updatedStr string
	if err := s.Scan(
		&c.ID, &c.Title, &c.Description, &c.SourceFolder, &c.StorageDir,
		&c.PageCount, &c.SizeBytes, &c.CoverPageIndex, &favInt,
		&c.LastReadPage, &lastReadAtStr, &createdStr, &updatedStr,
	); err != nil {
		return Comic{}, err
	}
	c.IsFavorite = favInt != 0
	if lastReadAtStr.Valid && lastReadAtStr.String != "" {
		if t, err := time.Parse(time.RFC3339Nano, lastReadAtStr.String); err == nil {
			c.LastReadAt = &t
		}
	}
	c.CreatedAt, _ = time.Parse(time.RFC3339Nano, createdStr)
	c.UpdatedAt, _ = time.Parse(time.RFC3339Nano, updatedStr)
	if c.PageCount > 0 {
		c.CoverURL = fmt.Sprintf("/api/v1/comics/%s/cover?v=%d", c.ID, c.CoverPageIndex)
	}
	return c, nil
}

// Create inserts a new comic record.
func (r *Repository) Create(ctx context.Context, id, title, description, sourceFolder, storageDir string) (Comic, error) {
	trimmedTitle := strings.TrimSpace(title)
	if strings.TrimSpace(id) == "" || trimmedTitle == "" || strings.TrimSpace(storageDir) == "" {
		return Comic{}, fmt.Errorf("%w: id, title, and storage_dir are required", ErrInvalidInput)
	}
	nowStr := r.nowFunc().UTC().Format(time.RFC3339Nano)
	err := database.RetryBusy(ctx, func() error {
		_, err := r.db.SQL.ExecContext(ctx, `
			INSERT INTO comics (
				id, title, description, source_folder, storage_dir,
				page_count, size_bytes, cover_page_index, is_favorite, last_read_page,
				created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, 0, 0, 1, 0, 0, ?, ?)`,
			id, trimmedTitle, strings.TrimSpace(description), strings.TrimSpace(sourceFolder), storageDir, nowStr, nowStr,
		)
		return err
	})
	if err != nil {
		return Comic{}, fmt.Errorf("insert comic: %w", err)
	}
	return r.GetByID(ctx, id)
}

// AddPage upserts an ordered page row and updates the parent comic's page_count and size_bytes.
func (r *Repository) AddPage(ctx context.Context, page ComicPage) (ComicPage, error) {
	pages, err := r.AddPages(ctx, page.ComicID, []ComicPage{page})
	if err != nil {
		return ComicPage{}, err
	}
	return pages[0], nil
}

// AddPages upserts a batch of ordered comic pages inside a single SQLite transaction.
func (r *Repository) AddPages(ctx context.Context, comicID string, pages []ComicPage) ([]ComicPage, error) {
	if strings.TrimSpace(comicID) == "" || len(pages) == 0 {
		return nil, fmt.Errorf("%w: comic_id and pages are required", ErrInvalidInput)
	}
	for _, page := range pages {
		if strings.TrimSpace(page.ID) == "" || page.PageNumber < 1 || strings.TrimSpace(page.StorageKey) == "" {
			return nil, fmt.Errorf("%w: invalid comic page fields", ErrInvalidInput)
		}
	}

	nowStr := r.nowFunc().UTC().Format(time.RFC3339Nano)
	out := make([]ComicPage, len(pages))
	copy(out, pages)

	err := database.RetryBusy(ctx, func() error {
		tx, err := r.db.SQL.BeginTx(ctx, nil)
		if err != nil {
			return err
		}
		defer func() { _ = tx.Rollback() }()

		var exists int
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM comics WHERE id = ? AND deleted_at IS NULL`, comicID).Scan(&exists); err != nil {
			return err
		}
		if exists == 0 {
			return ErrNotFound
		}

		stmt, err := tx.PrepareContext(ctx, `
			INSERT INTO comic_pages (
				id, comic_id, page_number, original_filename, storage_key,
				mime_type, size_bytes, width, height, created_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(comic_id, page_number) DO UPDATE SET
				original_filename = excluded.original_filename,
				storage_key = excluded.storage_key,
				mime_type = excluded.mime_type,
				size_bytes = excluded.size_bytes,
				width = excluded.width,
				height = excluded.height`)
		if err != nil {
			return err
		}
		defer stmt.Close()

		for i, page := range pages {
			if _, err := stmt.ExecContext(ctx,
				page.ID, comicID, page.PageNumber, page.OriginalFilename, page.StorageKey,
				page.MimeType, page.SizeBytes, page.Width, page.Height, nowStr,
			); err != nil {
				return err
			}
			out[i].ComicID = comicID
			out[i].CreatedAt, _ = time.Parse(time.RFC3339Nano, nowStr)
			out[i].URL = fmt.Sprintf("/api/v1/comics/%s/pages/%d", comicID, page.PageNumber)
		}

		if _, err := tx.ExecContext(ctx, `
			UPDATE comics
			SET page_count = (SELECT COUNT(*) FROM comic_pages WHERE comic_id = ?),
			    size_bytes = (SELECT COALESCE(SUM(size_bytes), 0) FROM comic_pages WHERE comic_id = ?),
			    updated_at = ?
			WHERE id = ?`,
			comicID, comicID, nowStr, comicID,
		); err != nil {
			return err
		}
		return tx.Commit()
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

func normalizeSort(raw string) (string, error) {
	mode := strings.ToLower(strings.TrimSpace(raw))
	if mode == "" {
		mode = "newest"
	}
	switch mode {
	case "newest", "oldest", "title_asc", "title_desc", "pages_desc", "pages_asc", "size_desc", "size_asc":
		return mode, nil
	default:
		return "", fmt.Errorf("%w: unsupported sort %q", ErrInvalidInput, raw)
	}
}

func escapeLike(s string) string {
	r := strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)
	return r.Replace(s)
}

// List returns paginated comics matching f.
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

	where := []string{"deleted_at IS NULL"}
	var args []any
	if f.FavoriteOnly {
		where = append(where, "is_favorite = 1")
	}
	if q := strings.TrimSpace(f.Query); q != "" {
		like := "%" + escapeLike(strings.ToLower(q)) + "%"
		where = append(where, `(LOWER(title) LIKE ? ESCAPE '\' OR LOWER(description) LIKE ? ESCAPE '\' OR LOWER(source_folder) LIKE ? ESCAPE '\')`)
		args = append(args, like, like, like)
	}
	whereSQL := strings.Join(where, " AND ")

	var totalItems int
	if err := r.db.SQL.QueryRowContext(ctx, "SELECT COUNT(*) FROM comics WHERE "+whereSQL, args...).Scan(&totalItems); err != nil {
		return ListResult{}, fmt.Errorf("count comics: %w", err)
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
	case "pages_desc":
		orderBy = "ORDER BY page_count DESC, id DESC"
	case "pages_asc":
		orderBy = "ORDER BY page_count ASC, id ASC"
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
	query := comicSelectColumns + " WHERE " + whereSQL + " " + orderBy + " LIMIT ? OFFSET ?"
	queryArgs := append(append([]any{}, args...), limit, offset)

	rows, err := r.db.SQL.QueryContext(ctx, query, queryArgs...)
	if err != nil {
		return ListResult{}, fmt.Errorf("list comics: %w", err)
	}
	defer rows.Close()

	items := make([]Comic, 0, limit)
	for rows.Next() {
		c, err := scanComicRow(rows)
		if err != nil {
			return ListResult{}, err
		}
		items = append(items, c)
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

// PagesWindow represents a paginated slice of comic pages.
type PagesWindow struct {
	Pages      []ComicPage `json:"pages"`
	TotalPages int         `json:"total_pages"`
	Offset     int         `json:"offset"`
	Limit      int         `json:"limit"`
	HasMore    bool        `json:"has_more"`
}

// GetSummaryByID returns comic metadata without querying every page row.
func (r *Repository) GetSummaryByID(ctx context.Context, id string) (Comic, error) {
	if strings.TrimSpace(id) == "" {
		return Comic{}, ErrNotFound
	}
	row := r.db.SQL.QueryRowContext(ctx, comicSelectColumns+` WHERE id = ? AND deleted_at IS NULL`, id)
	c, err := scanComicRow(row)
	if errors.Is(err, sql.ErrNoRows) {
		return Comic{}, ErrNotFound
	}
	if err != nil {
		return Comic{}, fmt.Errorf("get comic %s: %w", id, err)
	}
	return c, nil
}

// GetByID returns a comic and its ordered pages (all pages when limit <= 0, or a paginated window when limit > 0).
func (r *Repository) GetByID(ctx context.Context, id string) (Comic, error) {
	return r.GetByIDWindow(ctx, id, 0, 0)
}

// GetByIDWindow returns comic metadata plus an ordered page window starting at offset (or all pages if limit <= 0).
func (r *Repository) GetByIDWindow(ctx context.Context, id string, offset, limit int) (Comic, error) {
	c, err := r.GetSummaryByID(ctx, id)
	if err != nil {
		return Comic{}, err
	}
	slots, slotErr := r.listPageSlots(ctx, id)
	if slotErr == nil && len(slots) > 0 {
		c.PageSlots = slots
	}
	if limit > 0 {
		win, err := r.ListPagesWindow(ctx, id, offset, limit)
		if err != nil {
			return Comic{}, err
		}
		c.Pages = win.Pages
		return c, nil
	}
	pages, err := r.listPages(ctx, id)
	if err != nil {
		return Comic{}, err
	}
	c.Pages = pages
	return c, nil
}

func (r *Repository) listPageSlots(ctx context.Context, comicID string) ([]PageSlot, error) {
	rows, err := r.db.SQL.QueryContext(ctx, `
		SELECT page_number, width, height
		FROM comic_pages
		WHERE comic_id = ?
		ORDER BY page_number ASC`,
		comicID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	slots := make([]PageSlot, 0)
	for rows.Next() {
		var s PageSlot
		if err := rows.Scan(&s.PageNumber, &s.Width, &s.Height); err != nil {
			return nil, err
		}
		slots = append(slots, s)
	}
	return slots, rows.Err()
}

// FindPosition resolves the 0-based index and 1-based page of comicID within filtered List parameters.
func (r *Repository) FindPosition(ctx context.Context, comicID string, f ListFilter) (ComicPosition, error) {
	if strings.TrimSpace(comicID) == "" {
		return ComicPosition{}, ErrNotFound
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
		return ComicPosition{}, err
	}

	var targetCreated, targetTitle string
	var targetPageCount int
	var targetSize int64
	err = r.db.SQL.QueryRowContext(ctx, `
		SELECT created_at, title, page_count, size_bytes
		FROM comics
		WHERE id = ? AND deleted_at IS NULL`,
		comicID,
	).Scan(&targetCreated, &targetTitle, &targetPageCount, &targetSize)
	if errors.Is(err, sql.ErrNoRows) {
		return ComicPosition{}, ErrNotFound
	}
	if err != nil {
		return ComicPosition{}, fmt.Errorf("lookup comic position %s: %w", comicID, err)
	}

	var defaultBefore int
	if err := r.db.SQL.QueryRowContext(ctx, `
		SELECT COUNT(*)
		FROM comics
		WHERE deleted_at IS NULL AND (created_at > ? OR (created_at = ? AND id > ?))`,
		targetCreated, targetCreated, comicID,
	).Scan(&defaultBefore); err != nil {
		return ComicPosition{}, fmt.Errorf("count default comic position: %w", err)
	}
	defaultPage := (defaultBefore / limit) + 1

	where := []string{"deleted_at IS NULL"}
	var args []any
	if f.FavoriteOnly {
		where = append(where, "is_favorite = 1")
	}
	if q := strings.TrimSpace(f.Query); q != "" {
		like := "%" + escapeLike(strings.ToLower(q)) + "%"
		where = append(where, `(LOWER(title) LIKE ? ESCAPE '\' OR LOWER(description) LIKE ? ESCAPE '\' OR LOWER(source_folder) LIKE ? ESCAPE '\')`)
		args = append(args, like, like, like)
	}
	whereSQL := strings.Join(where, " AND ")

	var totalItems int
	if err := r.db.SQL.QueryRowContext(ctx, "SELECT COUNT(*) FROM comics WHERE "+whereSQL, args...).Scan(&totalItems); err != nil {
		return ComicPosition{}, fmt.Errorf("count filtered comics: %w", err)
	}
	totalPages := 1
	if totalItems > 0 {
		totalPages = (totalItems + limit - 1) / limit
	}

	var matchCount int
	matchArgs := append(append([]any{}, args...), comicID)
	if err := r.db.SQL.QueryRowContext(ctx, "SELECT COUNT(*) FROM comics WHERE "+whereSQL+" AND id = ?", matchArgs...).Scan(&matchCount); err != nil {
		return ComicPosition{}, fmt.Errorf("check comic match: %w", err)
	}
	if matchCount == 0 {
		return ComicPosition{
			ComicID:     comicID,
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
		beforeArgs = []any{targetCreated, targetCreated, comicID}
	case "oldest":
		beforeCond = "(created_at < ? OR (created_at = ? AND id < ?))"
		beforeArgs = []any{targetCreated, targetCreated, comicID}
	case "title_asc":
		beforeCond = "(LOWER(title) < LOWER(?) OR (LOWER(title) = LOWER(?) AND id < ?))"
		beforeArgs = []any{targetTitle, targetTitle, comicID}
	case "title_desc":
		beforeCond = "(LOWER(title) > LOWER(?) OR (LOWER(title) = LOWER(?) AND id > ?))"
		beforeArgs = []any{targetTitle, targetTitle, comicID}
	case "pages_desc":
		beforeCond = "(page_count > ? OR (page_count = ? AND id > ?))"
		beforeArgs = []any{targetPageCount, targetPageCount, comicID}
	case "pages_asc":
		beforeCond = "(page_count < ? OR (page_count = ? AND id < ?))"
		beforeArgs = []any{targetPageCount, targetPageCount, comicID}
	case "size_desc":
		beforeCond = "(size_bytes > ? OR (size_bytes = ? AND id > ?))"
		beforeArgs = []any{targetSize, targetSize, comicID}
	case "size_asc":
		beforeCond = "(size_bytes < ? OR (size_bytes = ? AND id < ?))"
		beforeArgs = []any{targetSize, targetSize, comicID}
	}

	countArgs := append(append([]any{}, args...), beforeArgs...)
	var beforeCount int
	if err := r.db.SQL.QueryRowContext(ctx, "SELECT COUNT(*) FROM comics WHERE "+whereSQL+" AND "+beforeCond, countArgs...).Scan(&beforeCount); err != nil {
		return ComicPosition{}, fmt.Errorf("count comics before target: %w", err)
	}

	return ComicPosition{
		ComicID:     comicID,
		Found:       true,
		Index:       beforeCount,
		Page:        (beforeCount / limit) + 1,
		DefaultPage: defaultPage,
		Limit:       limit,
		TotalItems:  totalItems,
		TotalPages:  totalPages,
	}, nil
}

// ListPagesWindow returns an ordered window of comic pages for incremental lazy viewing/editing.
func (r *Repository) ListPagesWindow(ctx context.Context, comicID string, offset, limit int) (PagesWindow, error) {
	if strings.TrimSpace(comicID) == "" {
		return PagesWindow{}, ErrNotFound
	}
	if offset < 0 {
		offset = 0
	}
	if limit <= 0 {
		limit = 10
	}
	if limit > 100 {
		limit = 100
	}

	var pageCount int
	err := r.db.SQL.QueryRowContext(ctx, `SELECT page_count FROM comics WHERE id = ? AND deleted_at IS NULL`, comicID).Scan(&pageCount)
	if errors.Is(err, sql.ErrNoRows) {
		return PagesWindow{}, ErrNotFound
	}
	if err != nil {
		return PagesWindow{}, fmt.Errorf("load comic page_count: %w", err)
	}

	rows, err := r.db.SQL.QueryContext(ctx, `
		SELECT id, comic_id, page_number, original_filename, storage_key, mime_type, size_bytes, width, height, created_at
		FROM comic_pages
		WHERE comic_id = ?
		ORDER BY page_number ASC
		LIMIT ? OFFSET ?`,
		comicID, limit, offset,
	)
	if err != nil {
		return PagesWindow{}, fmt.Errorf("list comic pages window: %w", err)
	}
	defer rows.Close()

	pages := []ComicPage{}
	for rows.Next() {
		var p ComicPage
		var createdStr string
		if err := rows.Scan(
			&p.ID, &p.ComicID, &p.PageNumber, &p.OriginalFilename, &p.StorageKey,
			&p.MimeType, &p.SizeBytes, &p.Width, &p.Height, &createdStr,
		); err != nil {
			return PagesWindow{}, err
		}
		p.CreatedAt, _ = time.Parse(time.RFC3339Nano, createdStr)
		p.URL = fmt.Sprintf("/api/v1/comics/%s/pages/%d", p.ComicID, p.PageNumber)
		pages = append(pages, p)
	}
	if err := rows.Err(); err != nil {
		return PagesWindow{}, err
	}

	return PagesWindow{
		Pages:      pages,
		TotalPages: pageCount,
		Offset:     offset,
		Limit:      limit,
		HasMore:    offset+len(pages) < pageCount,
	}, nil
}

func (r *Repository) listPages(ctx context.Context, comicID string) ([]ComicPage, error) {
	rows, err := r.db.SQL.QueryContext(ctx, `
		SELECT id, comic_id, page_number, original_filename, storage_key, mime_type, size_bytes, width, height, created_at
		FROM comic_pages
		WHERE comic_id = ?
		ORDER BY page_number ASC`,
		comicID,
	)
	if err != nil {
		return nil, fmt.Errorf("list comic pages: %w", err)
	}
	defer rows.Close()

	pages := []ComicPage{}
	for rows.Next() {
		var p ComicPage
		var createdStr string
		if err := rows.Scan(
			&p.ID, &p.ComicID, &p.PageNumber, &p.OriginalFilename, &p.StorageKey,
			&p.MimeType, &p.SizeBytes, &p.Width, &p.Height, &createdStr,
		); err != nil {
			return nil, err
		}
		p.CreatedAt, _ = time.Parse(time.RFC3339Nano, createdStr)
		p.URL = fmt.Sprintf("/api/v1/comics/%s/pages/%d", p.ComicID, p.PageNumber)
		pages = append(pages, p)
	}
	return pages, rows.Err()
}

// GetPage returns a single page for comicID by 1-based pageNumber.
func (r *Repository) GetPage(ctx context.Context, comicID string, pageNumber int) (ComicPage, error) {
	var p ComicPage
	var createdStr string
	err := r.db.SQL.QueryRowContext(ctx, `
		SELECT cp.id, cp.comic_id, cp.page_number, cp.original_filename, cp.storage_key,
		       cp.mime_type, cp.size_bytes, cp.width, cp.height, cp.created_at
		FROM comic_pages cp
		INNER JOIN comics c ON c.id = cp.comic_id
		WHERE cp.comic_id = ? AND cp.page_number = ? AND c.deleted_at IS NULL`,
		comicID, pageNumber,
	).Scan(
		&p.ID, &p.ComicID, &p.PageNumber, &p.OriginalFilename, &p.StorageKey,
		&p.MimeType, &p.SizeBytes, &p.Width, &p.Height, &createdStr,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return ComicPage{}, ErrNotFound
	}
	if err != nil {
		return ComicPage{}, fmt.Errorf("get comic page: %w", err)
	}
	p.CreatedAt, _ = time.Parse(time.RFC3339Nano, createdStr)
	p.URL = fmt.Sprintf("/api/v1/comics/%s/pages/%d", p.ComicID, p.PageNumber)
	return p, nil
}

// GetCoverPage returns the selected cover page or falls back to the first available page.
func (r *Repository) GetCoverPage(ctx context.Context, comicID string) (ComicPage, error) {
	var coverIdx int
	err := r.db.SQL.QueryRowContext(ctx, `
		SELECT cover_page_index FROM comics WHERE id = ? AND deleted_at IS NULL`,
		comicID,
	).Scan(&coverIdx)
	if errors.Is(err, sql.ErrNoRows) {
		return ComicPage{}, ErrNotFound
	}
	if err != nil {
		return ComicPage{}, err
	}

	if p, err := r.GetPage(ctx, comicID, coverIdx); err == nil {
		return p, nil
	}
	var p ComicPage
	var createdStr string
	err = r.db.SQL.QueryRowContext(ctx, `
		SELECT id, comic_id, page_number, original_filename, storage_key, mime_type, size_bytes, width, height, created_at
		FROM comic_pages
		WHERE comic_id = ?
		ORDER BY page_number ASC
		LIMIT 1`,
		comicID,
	).Scan(
		&p.ID, &p.ComicID, &p.PageNumber, &p.OriginalFilename, &p.StorageKey,
		&p.MimeType, &p.SizeBytes, &p.Width, &p.Height, &createdStr,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return ComicPage{}, ErrNotFound
	}
	if err != nil {
		return ComicPage{}, err
	}
	p.CreatedAt, _ = time.Parse(time.RFC3339Nano, createdStr)
	p.URL = fmt.Sprintf("/api/v1/comics/%s/pages/%d", p.ComicID, p.PageNumber)
	return p, nil
}

// Patch updates user metadata on a comic.
func (r *Repository) Patch(ctx context.Context, id string, in PatchInput) (Comic, error) {
	if _, err := r.GetByID(ctx, id); err != nil {
		return Comic{}, err
	}

	var sets []string
	var args []any
	if in.Title != nil {
		trimmed := strings.TrimSpace(*in.Title)
		if trimmed == "" {
			return Comic{}, fmt.Errorf("%w: title must not be empty", ErrInvalidInput)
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
	if in.CoverPageIndex != nil {
		if *in.CoverPageIndex < 1 {
			return Comic{}, fmt.Errorf("%w: cover_page_index must be >= 1", ErrInvalidInput)
		}
		sets = append(sets, "cover_page_index = ?")
		args = append(args, *in.CoverPageIndex)
	}
	if len(sets) == 0 {
		return r.GetSummaryByID(ctx, id)
	}
	nowStr := r.nowFunc().UTC().Format(time.RFC3339Nano)
	sets = append(sets, "updated_at = ?")
	args = append(args, nowStr, id)

	query := "UPDATE comics SET " + strings.Join(sets, ", ") + " WHERE id = ? AND deleted_at IS NULL"
	if err := database.RetryBusy(ctx, func() error {
		_, err := r.db.SQL.ExecContext(ctx, query, args...)
		return err
	}); err != nil {
		return Comic{}, fmt.Errorf("patch comic: %w", err)
	}
	return r.GetSummaryByID(ctx, id)
}

// UpdateProgress records the last read page for a comic.
func (r *Repository) UpdateProgress(ctx context.Context, id string, lastReadPage int) (Comic, error) {
	if lastReadPage < 0 {
		return Comic{}, fmt.Errorf("%w: last_read_page must be non-negative", ErrInvalidInput)
	}
	nowStr := r.nowFunc().UTC().Format(time.RFC3339Nano)
	var affected int64
	err := database.RetryBusy(ctx, func() error {
		res, err := r.db.SQL.ExecContext(ctx, `
			UPDATE comics
			SET last_read_page = ?, last_read_at = ?, updated_at = ?
			WHERE id = ? AND deleted_at IS NULL`,
			lastReadPage, nowStr, nowStr, id,
		)
		if err != nil {
			return err
		}
		affected, _ = res.RowsAffected()
		return nil
	})
	if err != nil {
		return Comic{}, fmt.Errorf("update comic progress: %w", err)
	}
	if affected == 0 {
		return Comic{}, ErrNotFound
	}
	return r.GetSummaryByID(ctx, id)
}

// DeletePage removes a single page record and returns its storage key so the caller can remove the file.
func (r *Repository) DeletePage(ctx context.Context, comicID string, pageNumber int) (string, error) {
	var storageKey string
	nowStr := r.nowFunc().UTC().Format(time.RFC3339Nano)
	err := database.RetryBusy(ctx, func() error {
		tx, err := r.db.SQL.BeginTx(ctx, nil)
		if err != nil {
			return err
		}
		defer func() { _ = tx.Rollback() }()

		err = tx.QueryRowContext(ctx, `
			SELECT cp.storage_key
			FROM comic_pages cp
			INNER JOIN comics c ON c.id = cp.comic_id
			WHERE cp.comic_id = ? AND cp.page_number = ? AND c.deleted_at IS NULL`,
			comicID, pageNumber,
		).Scan(&storageKey)
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}

		if _, err := tx.ExecContext(ctx, `DELETE FROM comic_pages WHERE comic_id = ? AND page_number = ?`, comicID, pageNumber); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `
			UPDATE comics
			SET page_count = (SELECT COUNT(*) FROM comic_pages WHERE comic_id = ?),
			    size_bytes = (SELECT COALESCE(SUM(size_bytes), 0) FROM comic_pages WHERE comic_id = ?),
			    cover_page_index = CASE
			        WHEN cover_page_index = ? THEN COALESCE((SELECT MIN(page_number) FROM comic_pages WHERE comic_id = ?), 1)
			        ELSE cover_page_index
			    END,
			    updated_at = ?
			WHERE id = ?`,
			comicID, comicID, pageNumber, comicID, nowStr, comicID,
		); err != nil {
			return err
		}
		return tx.Commit()
	})
	if err != nil {
		return "", err
	}
	return storageKey, nil
}

// DeleteComic hard-deletes the comic DB row (cascading comic_pages) and returns its storage_dir for disk cleanup.
func (r *Repository) DeleteComic(ctx context.Context, id string) (string, error) {
	var storageDir string
	err := database.RetryBusy(ctx, func() error {
		tx, err := r.db.SQL.BeginTx(ctx, nil)
		if err != nil {
			return err
		}
		defer func() { _ = tx.Rollback() }()

		err = tx.QueryRowContext(ctx, `SELECT storage_dir FROM comics WHERE id = ? AND deleted_at IS NULL`, id).Scan(&storageDir)
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}

		if _, err := tx.ExecContext(ctx, `DELETE FROM comics WHERE id = ?`, id); err != nil {
			return err
		}
		return tx.Commit()
	})
	if err != nil {
		return "", err
	}
	return storageDir, nil
}

// Counts returns total comics, pages, and byte size from SQLite.
func (r *Repository) Counts(ctx context.Context) (ComicCounts, error) {
	var c ComicCounts
	err := r.db.SQL.QueryRowContext(ctx, `
		SELECT COUNT(*), COALESCE(SUM(page_count), 0), COALESCE(SUM(size_bytes), 0)
		FROM comics
		WHERE deleted_at IS NULL`,
	).Scan(&c.TotalComics, &c.TotalPages, &c.TotalComicBytes)
	if err != nil {
		return ComicCounts{}, fmt.Errorf("count comic inventory: %w", err)
	}
	return c, nil
}

// FindDuplicate checks whether an active comic already matches title, page count, total size, or ordered page manifest.
func (r *Repository) FindDuplicate(
	ctx context.Context,
	title string,
	pageCount int,
	totalSizeBytes int64,
	pageManifest []string,
) error {
	trimmedTitle := strings.TrimSpace(title)
	normManifest := make([]string, 0, len(pageManifest))
	for _, entry := range pageManifest {
		norm := strings.ToLower(strings.TrimSpace(entry))
		if norm != "" {
			normManifest = append(normManifest, norm)
		}
	}

	effectivePages := pageCount
	if effectivePages <= 0 {
		effectivePages = len(normManifest)
	}
	if effectivePages <= 0 {
		return nil
	}

	rows, err := r.db.SQL.QueryContext(ctx, `
		SELECT id, title, size_bytes
		FROM comics
		WHERE deleted_at IS NULL
		  AND page_count = ?
		  AND (LOWER(TRIM(title)) = LOWER(TRIM(?)) OR (? > 0 AND size_bytes = ?))`,
		effectivePages, trimmedTitle, totalSizeBytes, totalSizeBytes,
	)
	if err != nil {
		return fmt.Errorf("query candidate duplicate comics: %w", err)
	}
	type candidate struct {
		id        string
		title     string
		sizeBytes int64
	}
	var candidates []candidate
	for rows.Next() {
		var c candidate
		if err := rows.Scan(&c.id, &c.title, &c.sizeBytes); err != nil {
			_ = rows.Close()
			return fmt.Errorf("scan candidate comic: %w", err)
		}
		candidates = append(candidates, c)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return fmt.Errorf("iterate candidate comics: %w", err)
	}
	_ = rows.Close()

	for _, cand := range candidates {
		sameTitle := trimmedTitle != "" && strings.EqualFold(strings.TrimSpace(cand.title), trimmedTitle)
		sameSize := totalSizeBytes > 0 && cand.sizeBytes == totalSizeBytes

		if len(normManifest) == 0 {
			if sameTitle && sameSize {
				return &DuplicateComicError{
					ExistingID:    cand.id,
					ExistingTitle: cand.title,
					Message:       fmt.Sprintf("Truyện %q đã tồn tại trong thư viện (trùng tên, số trang và dung lượng).", cand.title),
				}
			}
			continue
		}

		if !sameSize && !sameTitle {
			continue
		}

		pageRows, err := r.db.SQL.QueryContext(ctx, `
			SELECT LOWER(TRIM(original_filename)) || ':' || size_bytes
			FROM comic_pages
			WHERE comic_id = ?
			ORDER BY page_number ASC`,
			cand.id,
		)
		if err != nil {
			return fmt.Errorf("query comic page manifest: %w", err)
		}
		var existingManifest []string
		for pageRows.Next() {
			var sig string
			if err := pageRows.Scan(&sig); err != nil {
				_ = pageRows.Close()
				return fmt.Errorf("scan comic page manifest: %w", err)
			}
			existingManifest = append(existingManifest, sig)
		}
		_ = pageRows.Close()

		if len(existingManifest) != len(normManifest) {
			continue
		}
		allMatch := true
		for i := range existingManifest {
			if existingManifest[i] != normManifest[i] {
				allMatch = false
				break
			}
		}
		if allMatch {
			return &DuplicateComicError{
				ExistingID:    cand.id,
				ExistingTitle: cand.title,
				Message:       fmt.Sprintf("Truyện %q đã tồn tại trong thư viện (trùng tên hoặc toàn bộ ảnh bên trong).", cand.title),
			}
		}
	}

	return nil
}
