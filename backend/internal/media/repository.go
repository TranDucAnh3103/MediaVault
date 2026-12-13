package media

import (
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"mediavault/internal/database"
	"mediavault/internal/storage"
)

const (
	StatusProcessingMetadata = "processing_metadata"
	StatusReady              = "ready"
	StatusMetadataError      = "metadata_error"
	StatusMissingFile        = "missing_file"

	MetaPending = "pending"
	MetaReady   = "ready"
	MetaError   = "error"

	ThumbPending = "pending"
	ThumbReady   = "ready"
	ThumbError   = "error"
)

var (
	ErrNotFound     = errors.New("not found")
	ErrInvalidInput = errors.New("invalid input")
	ErrConflict     = errors.New("conflict")
)

// Media represents a library video record without leaking internal filesystem paths.
type Media struct {
	ID                 string       `json:"id"`
	Title              string       `json:"title"`
	Description        string       `json:"description"`
	OriginalFilename   string       `json:"original_filename"`
	StorageKey         string       `json:"-"`
	Container          string       `json:"container"`
	MimeType           string       `json:"mime_type"`
	SizeBytes          int64        `json:"size_bytes"`
	SHA256             string       `json:"sha256,omitempty"`
	DurationMs         int64        `json:"duration_ms"`
	Width              int          `json:"width"`
	Height             int          `json:"height"`
	VideoCodec         string       `json:"video_codec"`
	VideoProfile       string       `json:"video_profile,omitempty"`
	VideoBitrate       int64        `json:"video_bitrate"`
	AudioCodec         string       `json:"audio_codec"`
	AudioChannels      int          `json:"audio_channels"`
	AudioBitrate       int64        `json:"audio_bitrate"`
	MetadataStatus     string       `json:"metadata_status"`
	ThumbnailStatus    string       `json:"thumbnail_status"`
	MediaStatus        string       `json:"media_status"`
	IsFavorite         bool         `json:"is_favorite"`
	ThumbnailKey       string       `json:"-"`
	ThumbnailMime      string       `json:"thumbnail_mime,omitempty"`
	ThumbnailWidth     int          `json:"thumbnail_width,omitempty"`
	ThumbnailHeight    int          `json:"thumbnail_height,omitempty"`
	ThumbnailSizeBytes int64        `json:"thumbnail_size_bytes,omitempty"`
	ThumbnailVersion   int          `json:"thumbnail_version"`
	PosterURL          string       `json:"poster_url,omitempty"`
	MetadataError      string       `json:"metadata_error,omitempty"`
	ThumbnailError     string       `json:"thumbnail_error,omitempty"`
	FileMtimeNs        int64        `json:"-"`
	SourceType         string       `json:"source_type,omitempty"`
	ExternalStreamURL  string       `json:"external_stream_url,omitempty"`
	ExternalPosterURL  string       `json:"-"`
	CreatedAt          time.Time    `json:"created_at"`
	UpdatedAt          time.Time    `json:"updated_at"`
	Streams            []StreamInfo `json:"streams,omitempty"`
	Tags               []Tag        `json:"tags,omitempty"`
	Collections        []Collection `json:"collections,omitempty"`
}

// Collection groups media items.
type Collection struct {
	ID          string    `json:"id"`
	Name        string    `json:"name"`
	Description string    `json:"description"`
	Pinned      bool      `json:"pinned"`
	ItemCount   int       `json:"item_count,omitempty"`
	CreatedAt   time.Time `json:"created_at"`
	UpdatedAt   time.Time `json:"updated_at"`
}

// Tag is a lightweight label attached to media items.
type Tag struct {
	ID        string    `json:"id"`
	Name      string    `json:"name"`
	CreatedAt time.Time `json:"created_at"`
}

// ListFilter specifies cursor or offset pagination, sorting, and filtering for library queries.
type ListFilter struct {
	Cursor          string
	Page            int
	Limit           int
	Sort            string
	Orientation     string
	CollectionID    string
	TagID           string
	Status          string
	ThumbnailStatus string
	FavoriteOnly    bool
	Query           string
}

// ListResult returns a page of media items and pagination metadata.
type ListResult struct {
	Items      []Media `json:"items"`
	NextCursor string  `json:"next_cursor,omitempty"`
	HasMore    bool    `json:"has_more"`
	TotalItems int     `json:"total_items"`
	Page       int     `json:"page"`
	Limit      int     `json:"limit"`
	TotalPages int     `json:"total_pages"`
}

// MediaPosition reports the 0-based index and 1-based page of a media item within a filtered library query.
type MediaPosition struct {
	MediaID     string `json:"media_id"`
	Found       bool   `json:"found"`
	Index       int    `json:"index"`
	Page        int    `json:"page"`
	DefaultPage int    `json:"default_page"`
	Limit       int    `json:"limit"`
	TotalItems  int    `json:"total_items"`
	TotalPages  int    `json:"total_pages"`
}

// DeletedMediaAssets holds storage keys that must be removed from disk after deleting media DB rows.
type DeletedMediaAssets struct {
	MediaID      string
	StorageKeys  []string
	ThumbnailKey string
}

// PatchInput describes user-editable metadata updates (never mutates original files).
type PatchInput struct {
	Title       *string
	Description *string
	IsFavorite  *bool
}

// MediaCounts summarizes DB inventory counts without touching disk.
type MediaCounts struct {
	TotalMedia     int64 `json:"total_media"`
	ReadyMedia     int64 `json:"ready_media"`
	MissingMedia   int64 `json:"missing_media"`
	ReadyPosters   int64 `json:"ready_posters"`
	TotalMediaSize int64 `json:"total_media_bytes"`
	TotalThumbSize int64 `json:"total_thumbnail_bytes"`
}

// Repository manages SQLite persistence for media, streams, collections, and tags.
type Repository struct {
	db      *database.DB
	nowFunc func() time.Time
}

// NewRepository constructs a Repository backed by SQLite.
func NewRepository(db *database.DB) *Repository {
	return &Repository{
		db:      db,
		nowFunc: func() time.Time { return time.Now().UTC() },
	}
}

type listCursor struct {
	CreatedAt  string `json:"c,omitempty"`
	Title      string `json:"t,omitempty"`
	DurationMs int64  `json:"d,omitempty"`
	SizeBytes  int64  `json:"s,omitempty"`
	ID         string `json:"i"`
}

func encodeCursor(c listCursor) string {
	b, _ := json.Marshal(c)
	return base64.RawURLEncoding.EncodeToString(b)
}

func decodeCursor(raw string) (listCursor, error) {
	b, err := base64.RawURLEncoding.DecodeString(strings.TrimSpace(raw))
	if err != nil {
		return listCursor{}, ErrInvalidInput
	}
	var c listCursor
	if err := json.Unmarshal(b, &c); err != nil || c.ID == "" {
		return listCursor{}, ErrInvalidInput
	}
	return c, nil
}

// GetByID fetches a single non-deleted media item along with streams, tags, and collections.
func (r *Repository) GetByID(ctx context.Context, id string) (Media, error) {
	if strings.TrimSpace(id) == "" {
		return Media{}, ErrNotFound
	}
	row := r.db.SQL.QueryRowContext(ctx, mediaSelectColumns+` WHERE m.id = ? AND m.deleted_at IS NULL`, id)
	m, err := scanMediaRow(row)
	if errors.Is(err, sql.ErrNoRows) {
		return Media{}, ErrNotFound
	}
	if err != nil {
		return Media{}, fmt.Errorf("get media %s: %w", id, err)
	}

	streams, err := r.listStreams(ctx, id)
	if err != nil {
		return Media{}, err
	}
	m.Streams = streams

	tags, err := r.listMediaTags(ctx, id)
	if err != nil {
		return Media{}, err
	}
	m.Tags = tags

	cols, err := r.listMediaCollections(ctx, id)
	if err != nil {
		return Media{}, err
	}
	m.Collections = cols

	return m, nil
}

func normalizeSort(raw string) (string, error) {
	sortMode := strings.ToLower(strings.TrimSpace(raw))
	if sortMode == "" {
		sortMode = "newest"
	}
	switch sortMode {
	case "newest", "oldest", "title_asc", "title_desc", "duration_desc", "duration_asc", "size_desc", "size_asc":
		return sortMode, nil
	default:
		return "", fmt.Errorf("%w: unsupported sort %q", ErrInvalidInput, raw)
	}
}

func normalizeOrientation(raw string) (string, error) {
	mode := strings.ToLower(strings.TrimSpace(raw))
	if mode == "" || mode == "all" {
		return "", nil
	}
	switch mode {
	case "landscape", "portrait":
		return mode, nil
	default:
		return "", fmt.Errorf("%w: unsupported orientation %q", ErrInvalidInput, raw)
	}
}

func buildListWhere(f ListFilter, orientation string) ([]string, []any) {
	var args []any
	where := []string{"m.deleted_at IS NULL"}

	switch orientation {
	case "portrait":
		where = append(where, "m.width > 0 AND m.height > 0 AND m.height > m.width")
	case "landscape":
		where = append(where, "(m.width >= m.height OR m.width = 0 OR m.height = 0)")
	}

	if f.CollectionID != "" {
		where = append(where, "EXISTS (SELECT 1 FROM collection_items ci WHERE ci.media_id = m.id AND ci.collection_id = ?)")
		args = append(args, f.CollectionID)
	}
	if f.TagID != "" {
		where = append(where, "EXISTS (SELECT 1 FROM media_tags mt WHERE mt.media_id = m.id AND mt.tag_id = ?)")
		args = append(args, f.TagID)
	}
	if f.Status != "" {
		where = append(where, "m.media_status = ?")
		args = append(args, f.Status)
	}
	if thumb := strings.ToLower(strings.TrimSpace(f.ThumbnailStatus)); thumb != "" && thumb != "all" {
		switch thumb {
		case "missing", "not_ready":
			where = append(where, "m.thumbnail_status <> ?")
			args = append(args, ThumbReady)
		default:
			where = append(where, "m.thumbnail_status = ?")
			args = append(args, thumb)
		}
	}
	if f.FavoriteOnly {
		where = append(where, "m.is_favorite = 1")
	}
	if q := strings.TrimSpace(f.Query); q != "" {
		escaped := escapeLike(strings.ToLower(q))
		like := "%" + escaped + "%"
		where = append(where, "(LOWER(m.title) LIKE ? ESCAPE '\\' OR LOWER(m.description) LIKE ? ESCAPE '\\' OR LOWER(m.original_filename) LIKE ? ESCAPE '\\')")
		args = append(args, like, like, like)
	}
	return where, args
}

// List returns paginated media rows strictly from SQLite (zero filesystem stat/ffprobe).
func (r *Repository) List(ctx context.Context, f ListFilter) (ListResult, error) {
	limit := f.Limit
	if limit <= 0 {
		limit = 24
	}
	if limit > 100 {
		limit = 100
	}

	sortMode, err := normalizeSort(f.Sort)
	if err != nil {
		return ListResult{}, err
	}
	orientationMode, err := normalizeOrientation(f.Orientation)
	if err != nil {
		return ListResult{}, err
	}

	where, args := buildListWhere(f, orientationMode)

	var totalItems int
	countSQL := "SELECT COUNT(*) FROM media m WHERE " + strings.Join(where, " AND ")
	if err := r.db.SQL.QueryRowContext(ctx, countSQL, args...).Scan(&totalItems); err != nil {
		return ListResult{}, fmt.Errorf("count media: %w", err)
	}

	var orderBy string
	switch sortMode {
	case "newest":
		orderBy = "ORDER BY m.created_at DESC, m.id DESC"
	case "oldest":
		orderBy = "ORDER BY m.created_at ASC, m.id ASC"
	case "title_asc":
		orderBy = "ORDER BY LOWER(m.title) ASC, m.id ASC"
	case "title_desc":
		orderBy = "ORDER BY LOWER(m.title) DESC, m.id DESC"
	case "duration_desc":
		orderBy = "ORDER BY m.duration_ms DESC, m.id DESC"
	case "duration_asc":
		orderBy = "ORDER BY m.duration_ms ASC, m.id ASC"
	case "size_desc":
		orderBy = "ORDER BY m.size_bytes DESC, m.id DESC"
	case "size_asc":
		orderBy = "ORDER BY m.size_bytes ASC, m.id ASC"
	}

	totalPages := 0
	if totalItems > 0 {
		totalPages = (totalItems + limit - 1) / limit
	}

	if f.Page > 0 && f.Cursor == "" {
		offset := (f.Page - 1) * limit
		query := mediaSelectColumns + " WHERE " + strings.Join(where, " AND ") + " " + orderBy + " LIMIT ? OFFSET ?"
		pageArgs := append(append([]any{}, args...), limit, offset)
		rows, err := r.db.SQL.QueryContext(ctx, query, pageArgs...)
		if err != nil {
			return ListResult{}, fmt.Errorf("list media page: %w", err)
		}
		defer rows.Close()

		items := make([]Media, 0, limit)
		for rows.Next() {
			m, err := scanMediaRow(rows)
			if err != nil {
				return ListResult{}, err
			}
			items = append(items, m)
		}
		if err := rows.Err(); err != nil {
			return ListResult{}, err
		}
		return ListResult{
			Items:      items,
			HasMore:    offset+len(items) < totalItems,
			TotalItems: totalItems,
			Page:       f.Page,
			Limit:      limit,
			TotalPages: totalPages,
		}, nil
	}

	if f.Cursor != "" {
		cur, err := decodeCursor(f.Cursor)
		if err != nil {
			return ListResult{}, fmt.Errorf("%w: invalid cursor", ErrInvalidInput)
		}
		switch sortMode {
		case "newest":
			where = append(where, "(m.created_at < ? OR (m.created_at = ? AND m.id < ?))")
			args = append(args, cur.CreatedAt, cur.CreatedAt, cur.ID)
		case "oldest":
			where = append(where, "(m.created_at > ? OR (m.created_at = ? AND m.id > ?))")
			args = append(args, cur.CreatedAt, cur.CreatedAt, cur.ID)
		case "title_asc":
			where = append(where, "(LOWER(m.title) > LOWER(?) OR (LOWER(m.title) = LOWER(?) AND m.id > ?))")
			args = append(args, cur.Title, cur.Title, cur.ID)
		case "title_desc":
			where = append(where, "(LOWER(m.title) < LOWER(?) OR (LOWER(m.title) = LOWER(?) AND m.id < ?))")
			args = append(args, cur.Title, cur.Title, cur.ID)
		case "duration_desc":
			where = append(where, "(m.duration_ms < ? OR (m.duration_ms = ? AND m.id < ?))")
			args = append(args, cur.DurationMs, cur.DurationMs, cur.ID)
		case "duration_asc":
			where = append(where, "(m.duration_ms > ? OR (m.duration_ms = ? AND m.id > ?))")
			args = append(args, cur.DurationMs, cur.DurationMs, cur.ID)
		case "size_desc":
			where = append(where, "(m.size_bytes < ? OR (m.size_bytes = ? AND m.id < ?))")
			args = append(args, cur.SizeBytes, cur.SizeBytes, cur.ID)
		case "size_asc":
			where = append(where, "(m.size_bytes > ? OR (m.size_bytes = ? AND m.id > ?))")
			args = append(args, cur.SizeBytes, cur.SizeBytes, cur.ID)
		}
	}

	query := mediaSelectColumns + " WHERE " + strings.Join(where, " AND ") + " " + orderBy + " LIMIT ?"
	args = append(args, limit+1)

	rows, err := r.db.SQL.QueryContext(ctx, query, args...)
	if err != nil {
		return ListResult{}, fmt.Errorf("list media: %w", err)
	}
	defer rows.Close()

	items := make([]Media, 0, limit)
	for rows.Next() {
		m, err := scanMediaRow(rows)
		if err != nil {
			return ListResult{}, err
		}
		items = append(items, m)
	}
	if err := rows.Err(); err != nil {
		return ListResult{}, err
	}

	res := ListResult{
		Items:      items,
		TotalItems: totalItems,
		Page:       1,
		Limit:      limit,
		TotalPages: totalPages,
	}
	if len(items) > limit {
		res.HasMore = true
		items = items[:limit]
		res.Items = items
		last := items[len(items)-1]
		res.NextCursor = encodeCursor(listCursor{
			CreatedAt:  last.CreatedAt.UTC().Format(time.RFC3339Nano),
			Title:      last.Title,
			DurationMs: last.DurationMs,
			SizeBytes:  last.SizeBytes,
			ID:         last.ID,
		})
	}
	return res, nil
}

// ListRelated returns up to limit media items related by shared collections, tags, keywords, and status.
func (r *Repository) ListRelated(ctx context.Context, mediaID string, limit int) ([]Media, error) {
	if limit <= 0 {
		limit = 8
	}
	if limit > 24 {
		limit = 24
	}

	current, err := r.GetByID(ctx, mediaID)
	if err != nil {
		return nil, err
	}

	keywords := extractRelatedKeywords(current.Title, 5)
	favInt := 0
	if current.IsFavorite {
		favInt = 1
	}

	scoreParts := []string{
		"(SELECT COUNT(*) FROM collection_items ci1 JOIN collection_items ci2 ON ci1.collection_id = ci2.collection_id WHERE ci1.media_id = m.id AND ci2.media_id = ?) * 40",
		"(SELECT COUNT(*) FROM media_tags mt1 JOIN media_tags mt2 ON mt1.tag_id = mt2.tag_id WHERE mt1.media_id = m.id AND mt2.media_id = ?) * 30",
		"CASE WHEN m.media_status = 'ready' THEN 10 ELSE 0 END",
		"CASE WHEN ? = 1 AND m.is_favorite = 1 THEN 5 ELSE 0 END",
	}
	args := []any{mediaID, mediaID, favInt}
	for _, kw := range keywords {
		scoreParts = append(scoreParts, "CASE WHEN LOWER(m.title) LIKE ? ESCAPE '\\' THEN 15 ELSE 0 END")
		args = append(args, "%"+escapeLike(kw)+"%")
	}

	args = append(args, mediaID, limit)
	query := mediaSelectColumns + `
		WHERE m.deleted_at IS NULL AND m.id <> ?
		ORDER BY (` + strings.Join(scoreParts, " + ") + `) DESC, m.created_at DESC, m.id DESC
		LIMIT ?`

	rows, err := r.db.SQL.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("list related media: %w", err)
	}
	defer rows.Close()

	items := make([]Media, 0, limit)
	for rows.Next() {
		m, err := scanMediaRow(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, m)
	}
	return items, rows.Err()
}

// FindPosition resolves the 0-based index and 1-based page of mediaID within filtered List parameters.
func (r *Repository) FindPosition(ctx context.Context, mediaID string, f ListFilter) (MediaPosition, error) {
	if strings.TrimSpace(mediaID) == "" {
		return MediaPosition{}, ErrNotFound
	}
	limit := f.Limit
	if limit <= 0 {
		limit = 12
	}
	if limit > 100 {
		limit = 100
	}
	sortMode, err := normalizeSort(f.Sort)
	if err != nil {
		return MediaPosition{}, err
	}
	orientationMode, err := normalizeOrientation(f.Orientation)
	if err != nil {
		return MediaPosition{}, err
	}

	var targetCreated, targetTitle string
	var targetDuration, targetSize int64
	err = r.db.SQL.QueryRowContext(ctx, `
		SELECT created_at, title, duration_ms, size_bytes
		FROM media
		WHERE id = ? AND deleted_at IS NULL`,
		mediaID,
	).Scan(&targetCreated, &targetTitle, &targetDuration, &targetSize)
	if errors.Is(err, sql.ErrNoRows) {
		return MediaPosition{}, ErrNotFound
	}
	if err != nil {
		return MediaPosition{}, fmt.Errorf("lookup media position %s: %w", mediaID, err)
	}

	var defaultBefore int
	if err := r.db.SQL.QueryRowContext(ctx, `
		SELECT COUNT(*)
		FROM media
		WHERE deleted_at IS NULL AND (created_at > ? OR (created_at = ? AND id > ?))`,
		targetCreated, targetCreated, mediaID,
	).Scan(&defaultBefore); err != nil {
		return MediaPosition{}, fmt.Errorf("count default position: %w", err)
	}
	defaultPage := (defaultBefore / limit) + 1

	where, args := buildListWhere(f, orientationMode)
	whereSQL := strings.Join(where, " AND ")

	var totalItems int
	if err := r.db.SQL.QueryRowContext(ctx, "SELECT COUNT(*) FROM media m WHERE "+whereSQL, args...).Scan(&totalItems); err != nil {
		return MediaPosition{}, fmt.Errorf("count filtered media: %w", err)
	}
	totalPages := 1
	if totalItems > 0 {
		totalPages = (totalItems + limit - 1) / limit
	}

	var matchCount int
	matchArgs := append(append([]any{}, args...), mediaID)
	if err := r.db.SQL.QueryRowContext(ctx, "SELECT COUNT(*) FROM media m WHERE "+whereSQL+" AND m.id = ?", matchArgs...).Scan(&matchCount); err != nil {
		return MediaPosition{}, fmt.Errorf("check media match: %w", err)
	}
	if matchCount == 0 {
		return MediaPosition{
			MediaID:     mediaID,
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
		beforeCond = "(m.created_at > ? OR (m.created_at = ? AND m.id > ?))"
		beforeArgs = []any{targetCreated, targetCreated, mediaID}
	case "oldest":
		beforeCond = "(m.created_at < ? OR (m.created_at = ? AND m.id < ?))"
		beforeArgs = []any{targetCreated, targetCreated, mediaID}
	case "title_asc":
		beforeCond = "(LOWER(m.title) < LOWER(?) OR (LOWER(m.title) = LOWER(?) AND m.id < ?))"
		beforeArgs = []any{targetTitle, targetTitle, mediaID}
	case "title_desc":
		beforeCond = "(LOWER(m.title) > LOWER(?) OR (LOWER(m.title) = LOWER(?) AND m.id > ?))"
		beforeArgs = []any{targetTitle, targetTitle, mediaID}
	case "duration_desc":
		beforeCond = "(m.duration_ms > ? OR (m.duration_ms = ? AND m.id > ?))"
		beforeArgs = []any{targetDuration, targetDuration, mediaID}
	case "duration_asc":
		beforeCond = "(m.duration_ms < ? OR (m.duration_ms = ? AND m.id < ?))"
		beforeArgs = []any{targetDuration, targetDuration, mediaID}
	case "size_desc":
		beforeCond = "(m.size_bytes > ? OR (m.size_bytes = ? AND m.id > ?))"
		beforeArgs = []any{targetSize, targetSize, mediaID}
	case "size_asc":
		beforeCond = "(m.size_bytes < ? OR (m.size_bytes = ? AND m.id < ?))"
		beforeArgs = []any{targetSize, targetSize, mediaID}
	}

	countArgs := append(append([]any{}, args...), beforeArgs...)
	var beforeCount int
	if err := r.db.SQL.QueryRowContext(ctx, "SELECT COUNT(*) FROM media m WHERE "+whereSQL+" AND "+beforeCond, countArgs...).Scan(&beforeCount); err != nil {
		return MediaPosition{}, fmt.Errorf("count media before target: %w", err)
	}

	return MediaPosition{
		MediaID:     mediaID,
		Found:       true,
		Index:       beforeCount,
		Page:        (beforeCount / limit) + 1,
		DefaultPage: defaultPage,
		Limit:       limit,
		TotalItems:  totalItems,
		TotalPages:  totalPages,
	}, nil
}

func extractRelatedKeywords(title string, max int) []string {
	if max <= 0 {
		return nil
	}
	stopWords := map[string]bool{
		"mp4": true, "mkv": true, "webm": true, "mov": true, "avi": true,
		"video": true, "clip": true, "the": true, "and": true, "with": true,
		"for": true, "from": true, "this": true, "that": true,
		"cua": true, "cho": true, "voi": true, "mot": true, "nhung": true,
	}
	rawTokens := strings.FieldsFunc(strings.ToLower(title), func(r rune) bool {
		switch r {
		case ' ', '\t', '\n', '\r', '_', '-', '.', ',', '/', '\\', '|', ':', ';', '(', ')', '[', ']', '{', '}', '"', '\'':
			return true
		default:
			return false
		}
	})
	seen := make(map[string]bool)
	var out []string
	for _, raw := range rawTokens {
		cleaned := strings.Trim(raw, ".,!?;:\"'()[]{}<>|/\\-_+=~`")
		if len([]rune(cleaned)) < 3 || stopWords[cleaned] || seen[cleaned] {
			continue
		}
		seen[cleaned] = true
		out = append(out, cleaned)
		if len(out) >= max {
			break
		}
	}
	return out
}

// UpdateMetadataFromProbe persists FFprobe results and marks metadata/media ready.
// Thumbnail status remains completely independent.
func (r *Repository) UpdateMetadataFromProbe(ctx context.Context, mediaID string, p ProbeResult) error {
	nowStr := r.nowFunc().Format(time.RFC3339Nano)
	return database.RetryBusy(ctx, func() error {
		tx, err := r.db.SQL.BeginTx(ctx, nil)
		if err != nil {
			return err
		}

		res, err := tx.ExecContext(ctx, `
			UPDATE media
			SET container = CASE WHEN ? <> '' THEN ? ELSE container END,
				duration_ms = ?,
				width = ?,
				height = ?,
				video_codec = ?,
				video_profile = ?,
				video_bitrate = ?,
				audio_codec = ?,
				audio_channels = ?,
				audio_bitrate = ?,
				metadata_status = ?,
				metadata_error = '',
				media_status = CASE WHEN media_status = ? THEN ? ELSE ? END,
				updated_at = ?
			WHERE id = ? AND deleted_at IS NULL`,
			p.Container, p.Container,
			p.DurationMs, p.Width, p.Height,
			p.VideoCodec, p.VideoProfile, p.VideoBitrate,
			p.AudioCodec, p.AudioChannels, p.AudioBitrate,
			MetaReady,
			StatusMissingFile, StatusReady, StatusReady,
			nowStr, mediaID,
		)
		if err != nil {
			_ = tx.Rollback()
			return err
		}
		rows, err := res.RowsAffected()
		if err != nil {
			_ = tx.Rollback()
			return err
		}
		if rows == 0 {
			_ = tx.Rollback()
			return ErrNotFound
		}

		if _, err := tx.ExecContext(ctx, `DELETE FROM media_streams WHERE media_id = ?`, mediaID); err != nil {
			_ = tx.Rollback()
			return err
		}
		for _, st := range p.Streams {
			sid, err := storage.NewOpaqueID()
			if err != nil {
				_ = tx.Rollback()
				return err
			}
			isDef := 0
			if st.IsDefault {
				isDef = 1
			}
			if _, err := tx.ExecContext(ctx, `
				INSERT INTO media_streams (
					id, media_id, stream_index, stream_type, codec, profile, language, channels, width, height, bitrate, is_default
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				sid, mediaID, st.Index, st.Type, st.Codec, st.Profile, st.Language,
				st.Channels, st.Width, st.Height, st.Bitrate, isDef,
			); err != nil {
				_ = tx.Rollback()
				return err
			}
		}

		if _, err := tx.ExecContext(ctx, `
			UPDATE media_variants
			SET container = CASE WHEN ? <> '' THEN ? ELSE container END,
				video_codec = ?,
				audio_codec = ?,
				width = ?,
				height = ?,
				bitrate = ?,
				is_ready = 1
			WHERE media_id = ? AND variant_key = 'original'`,
			p.Container, p.Container, p.VideoCodec, p.AudioCodec, p.Width, p.Height, p.VideoBitrate, mediaID,
		); err != nil {
			_ = tx.Rollback()
			return err
		}

		return tx.Commit()
	})
}

// MarkMetadataError records metadata extraction failure while preserving the original file.
func (r *Repository) MarkMetadataError(ctx context.Context, mediaID, errCode string) error {
	nowStr := r.nowFunc().Format(time.RFC3339Nano)
	return database.RetryBusy(ctx, func() error {
		_, err := r.db.SQL.ExecContext(ctx, `
			UPDATE media
			SET metadata_status = ?, metadata_error = ?, media_status = ?, updated_at = ?
			WHERE id = ? AND deleted_at IS NULL`,
			MetaError, errCode, StatusMetadataError, nowStr, mediaID,
		)
		return err
	})
}

// UpdateThumbnailReady saves the generated poster metadata without altering media_status.
func (r *Repository) UpdateThumbnailReady(ctx context.Context, mediaID, thumbKey, mimeType string, width, height int, sizeBytes int64) error {
	nowStr := r.nowFunc().Format(time.RFC3339Nano)
	return database.RetryBusy(ctx, func() error {
		res, err := r.db.SQL.ExecContext(ctx, `
			UPDATE media
			SET thumbnail_key = ?,
				thumbnail_mime = ?,
				thumbnail_width = ?,
				thumbnail_height = ?,
				thumbnail_size_bytes = ?,
				thumbnail_version = thumbnail_version + 1,
				thumbnail_status = ?,
				thumbnail_error = '',
				updated_at = ?
			WHERE id = ? AND deleted_at IS NULL`,
			thumbKey, mimeType, width, height, sizeBytes, ThumbReady, nowStr, mediaID,
		)
		if err != nil {
			return err
		}
		rows, err := res.RowsAffected()
		if err != nil {
			return err
		}
		if rows == 0 {
			return ErrNotFound
		}
		return nil
	})
}

// MarkThumbnailError marks thumbnail generation as failed while keeping playable media intact.
func (r *Repository) MarkThumbnailError(ctx context.Context, mediaID, errCode string) error {
	nowStr := r.nowFunc().Format(time.RFC3339Nano)
	return database.RetryBusy(ctx, func() error {
		_, err := r.db.SQL.ExecContext(ctx, `
			UPDATE media
			SET thumbnail_status = ?, thumbnail_error = ?, updated_at = ?
			WHERE id = ? AND deleted_at IS NULL`,
			ThumbError, errCode, nowStr, mediaID,
		)
		return err
	})
}

// PatchUserMetadata updates user-editable DB fields without modifying the media file on disk.
func (r *Repository) PatchUserMetadata(ctx context.Context, mediaID string, in PatchInput) (Media, error) {
	if in.Title == nil && in.Description == nil && in.IsFavorite == nil {
		return r.GetByID(ctx, mediaID)
	}
	if in.Title != nil {
		trimmed := strings.TrimSpace(*in.Title)
		if trimmed == "" || len(trimmed) > 255 {
			return Media{}, fmt.Errorf("%w: title must be 1..255 chars", ErrInvalidInput)
		}
		in.Title = &trimmed
	}

	nowStr := r.nowFunc().Format(time.RFC3339Nano)
	err := database.RetryBusy(ctx, func() error {
		var sets []string
		var args []any
		if in.Title != nil {
			sets = append(sets, "title = ?")
			args = append(args, *in.Title)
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
		sets = append(sets, "updated_at = ?")
		args = append(args, nowStr, mediaID)

		res, err := r.db.SQL.ExecContext(ctx,
			"UPDATE media SET "+strings.Join(sets, ", ")+" WHERE id = ? AND deleted_at IS NULL",
			args...,
		)
		if err != nil {
			return err
		}
		rows, err := res.RowsAffected()
		if err != nil {
			return err
		}
		if rows == 0 {
			return ErrNotFound
		}
		return nil
	})
	if err != nil {
		return Media{}, err
	}
	return r.GetByID(ctx, mediaID)
}

// SoftDelete marks a media record as deleted (trash) without removing the original file.
func (r *Repository) SoftDelete(ctx context.Context, mediaID string) error {
	nowStr := r.nowFunc().Format(time.RFC3339Nano)
	return database.RetryBusy(ctx, func() error {
		res, err := r.db.SQL.ExecContext(ctx,
			`UPDATE media SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL`,
			nowStr, nowStr, mediaID,
		)
		if err != nil {
			return err
		}
		rows, err := res.RowsAffected()
		if err != nil {
			return err
		}
		if rows == 0 {
			return ErrNotFound
		}
		return nil
	})
}

// DeleteRecord permanently removes a media record (and cascaded metadata/jobs/variants) and returns its disk asset keys.
func (r *Repository) DeleteRecord(ctx context.Context, mediaID string) (DeletedMediaAssets, error) {
	if strings.TrimSpace(mediaID) == "" {
		return DeletedMediaAssets{}, ErrNotFound
	}
	var out DeletedMediaAssets
	err := database.RetryBusy(ctx, func() error {
		tx, err := r.db.SQL.BeginTx(ctx, nil)
		if err != nil {
			return err
		}
		var primaryKey, thumbKey string
		err = tx.QueryRowContext(ctx,
			`SELECT storage_key, thumbnail_key FROM media WHERE id = ?`,
			mediaID,
		).Scan(&primaryKey, &thumbKey)
		if errors.Is(err, sql.ErrNoRows) {
			_ = tx.Rollback()
			return ErrNotFound
		}
		if err != nil {
			_ = tx.Rollback()
			return err
		}

		keys, err := collectVariantKeysTx(ctx, tx, mediaID, primaryKey)
		if err != nil {
			_ = tx.Rollback()
			return err
		}
		res, err := tx.ExecContext(ctx, `DELETE FROM media WHERE id = ?`, mediaID)
		if err != nil {
			_ = tx.Rollback()
			return err
		}
		if rows, _ := res.RowsAffected(); rows == 0 {
			_ = tx.Rollback()
			return ErrNotFound
		}
		if err := tx.Commit(); err != nil {
			return err
		}
		out = DeletedMediaAssets{
			MediaID:      mediaID,
			StorageKeys:  keys,
			ThumbnailKey: thumbKey,
		}
		return nil
	})
	return out, err
}

// PurgeSoftDeleted deletes all rows with deleted_at IS NOT NULL and returns their disk asset keys for removal.
func (r *Repository) PurgeSoftDeleted(ctx context.Context) ([]DeletedMediaAssets, error) {
	var out []DeletedMediaAssets
	err := database.RetryBusy(ctx, func() error {
		tx, err := r.db.SQL.BeginTx(ctx, nil)
		if err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, `SELECT id, storage_key, thumbnail_key FROM media WHERE deleted_at IS NOT NULL`)
		if err != nil {
			_ = tx.Rollback()
			return err
		}
		type target struct {
			id, key, thumb string
		}
		var targets []target
		for rows.Next() {
			var t target
			if err := rows.Scan(&t.id, &t.key, &t.thumb); err != nil {
				_ = rows.Close()
				_ = tx.Rollback()
				return err
			}
			targets = append(targets, t)
		}
		if err := rows.Err(); err != nil {
			_ = rows.Close()
			_ = tx.Rollback()
			return err
		}
		_ = rows.Close()

		collected := make([]DeletedMediaAssets, 0, len(targets))
		for _, t := range targets {
			keys, err := collectVariantKeysTx(ctx, tx, t.id, t.key)
			if err != nil {
				_ = tx.Rollback()
				return err
			}
			collected = append(collected, DeletedMediaAssets{
				MediaID:      t.id,
				StorageKeys:  keys,
				ThumbnailKey: t.thumb,
			})
		}

		if len(targets) > 0 {
			if _, err := tx.ExecContext(ctx, `DELETE FROM media WHERE deleted_at IS NOT NULL`); err != nil {
				_ = tx.Rollback()
				return err
			}
		}
		if err := tx.Commit(); err != nil {
			return err
		}
		out = collected
		return nil
	})
	return out, err
}

func collectVariantKeysTx(ctx context.Context, tx *sql.Tx, mediaID, primaryKey string) ([]string, error) {
	seen := make(map[string]struct{})
	var keys []string
	if primaryKey != "" {
		seen[primaryKey] = struct{}{}
		keys = append(keys, primaryKey)
	}
	rows, err := tx.QueryContext(ctx, `SELECT storage_key FROM media_variants WHERE media_id = ?`, mediaID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var k string
		if err := rows.Scan(&k); err != nil {
			return nil, err
		}
		if k != "" {
			if _, ok := seen[k]; !ok {
				seen[k] = struct{}{}
				keys = append(keys, k)
			}
		}
	}
	return keys, rows.Err()
}

// Counts returns aggregate inventory statistics from SQLite.
func (r *Repository) Counts(ctx context.Context) (MediaCounts, error) {
	var c MediaCounts
	err := r.db.SQL.QueryRowContext(ctx, `
		SELECT
			COUNT(*),
			COALESCE(SUM(CASE WHEN media_status = 'ready' THEN 1 ELSE 0 END), 0),
			COALESCE(SUM(CASE WHEN media_status = 'missing_file' THEN 1 ELSE 0 END), 0),
			COALESCE(SUM(CASE WHEN thumbnail_status = 'ready' THEN 1 ELSE 0 END), 0),
			COALESCE(SUM(size_bytes), 0),
			COALESCE(SUM(thumbnail_size_bytes), 0)
		FROM media WHERE deleted_at IS NULL`).Scan(
		&c.TotalMedia, &c.ReadyMedia, &c.MissingMedia, &c.ReadyPosters, &c.TotalMediaSize, &c.TotalThumbSize,
	)
	return c, err
}

// --- Collections ---

func (r *Repository) ListCollections(ctx context.Context) ([]Collection, error) {
	rows, err := r.db.SQL.QueryContext(ctx, `
		SELECT c.id, c.name, c.description, c.pinned, c.created_at, c.updated_at,
			(SELECT COUNT(*) FROM collection_items ci JOIN media m ON m.id = ci.media_id WHERE ci.collection_id = c.id AND m.deleted_at IS NULL)
		FROM collections c
		ORDER BY c.pinned DESC, LOWER(c.name) ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]Collection, 0)
	for rows.Next() {
		var c Collection
		var pinnedInt int
		var createdStr, updatedStr string
		if err := rows.Scan(&c.ID, &c.Name, &c.Description, &pinnedInt, &createdStr, &updatedStr, &c.ItemCount); err != nil {
			return nil, err
		}
		c.Pinned = pinnedInt == 1
		c.CreatedAt, _ = time.Parse(time.RFC3339Nano, createdStr)
		c.UpdatedAt, _ = time.Parse(time.RFC3339Nano, updatedStr)
		out = append(out, c)
	}
	return out, rows.Err()
}

func (r *Repository) CreateCollection(ctx context.Context, name, description string, pinned bool) (Collection, error) {
	cleanName := strings.TrimSpace(name)
	if cleanName == "" || len(cleanName) > 120 {
		return Collection{}, fmt.Errorf("%w: collection name must be 1..120 chars", ErrInvalidInput)
	}
	id, err := storage.NewOpaqueID()
	if err != nil {
		return Collection{}, err
	}
	now := r.nowFunc()
	nowStr := now.Format(time.RFC3339Nano)
	pinInt := 0
	if pinned {
		pinInt = 1
	}

	err = database.RetryBusy(ctx, func() error {
		_, err := r.db.SQL.ExecContext(ctx,
			`INSERT INTO collections (id, name, description, pinned, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
			id, cleanName, strings.TrimSpace(description), pinInt, nowStr, nowStr,
		)
		if err != nil && strings.Contains(strings.ToUpper(err.Error()), "UNIQUE") {
			return ErrConflict
		}
		return err
	})
	if err != nil {
		return Collection{}, err
	}
	return Collection{
		ID:          id,
		Name:        cleanName,
		Description: strings.TrimSpace(description),
		Pinned:      pinned,
		CreatedAt:   now,
		UpdatedAt:   now,
	}, nil
}

func (r *Repository) UpdateCollection(ctx context.Context, id string, name, description *string, pinned *bool) (Collection, error) {
	var sets []string
	var args []any
	if name != nil {
		clean := strings.TrimSpace(*name)
		if clean == "" || len(clean) > 120 {
			return Collection{}, fmt.Errorf("%w: collection name must be 1..120 chars", ErrInvalidInput)
		}
		sets = append(sets, "name = ?")
		args = append(args, clean)
	}
	if description != nil {
		sets = append(sets, "description = ?")
		args = append(args, strings.TrimSpace(*description))
	}
	if pinned != nil {
		p := 0
		if *pinned {
			p = 1
		}
		sets = append(sets, "pinned = ?")
		args = append(args, p)
	}
	if len(sets) > 0 {
		nowStr := r.nowFunc().Format(time.RFC3339Nano)
		sets = append(sets, "updated_at = ?")
		args = append(args, nowStr, id)
		err := database.RetryBusy(ctx, func() error {
			res, err := r.db.SQL.ExecContext(ctx, "UPDATE collections SET "+strings.Join(sets, ", ")+" WHERE id = ?", args...)
			if err != nil {
				if strings.Contains(strings.ToUpper(err.Error()), "UNIQUE") {
					return ErrConflict
				}
				return err
			}
			rows, _ := res.RowsAffected()
			if rows == 0 {
				return ErrNotFound
			}
			return nil
		})
		if err != nil {
			return Collection{}, err
		}
	}

	var c Collection
	var pinInt int
	var createdStr, updatedStr string
	err := r.db.SQL.QueryRowContext(ctx,
		`SELECT id, name, description, pinned, created_at, updated_at FROM collections WHERE id = ?`, id,
	).Scan(&c.ID, &c.Name, &c.Description, &pinInt, &createdStr, &updatedStr)
	if errors.Is(err, sql.ErrNoRows) {
		return Collection{}, ErrNotFound
	}
	if err != nil {
		return Collection{}, err
	}
	c.Pinned = pinInt == 1
	c.CreatedAt, _ = time.Parse(time.RFC3339Nano, createdStr)
	c.UpdatedAt, _ = time.Parse(time.RFC3339Nano, updatedStr)
	return c, nil
}

func (r *Repository) DeleteCollection(ctx context.Context, id string) error {
	return database.RetryBusy(ctx, func() error {
		res, err := r.db.SQL.ExecContext(ctx, `DELETE FROM collections WHERE id = ?`, id)
		if err != nil {
			return err
		}
		rows, _ := res.RowsAffected()
		if rows == 0 {
			return ErrNotFound
		}
		return nil
	})
}

func (r *Repository) AddCollectionItem(ctx context.Context, collectionID, mediaID string) error {
	nowStr := r.nowFunc().Format(time.RFC3339Nano)
	return database.RetryBusy(ctx, func() error {
		var exists int
		if err := r.db.SQL.QueryRowContext(ctx, `SELECT COUNT(*) FROM collections WHERE id = ?`, collectionID).Scan(&exists); err != nil {
			return err
		}
		if exists == 0 {
			return ErrNotFound
		}
		if err := r.db.SQL.QueryRowContext(ctx, `SELECT COUNT(*) FROM media WHERE id = ? AND deleted_at IS NULL`, mediaID).Scan(&exists); err != nil {
			return err
		}
		if exists == 0 {
			return ErrNotFound
		}
		_, err := r.db.SQL.ExecContext(ctx,
			`INSERT OR IGNORE INTO collection_items (collection_id, media_id, sort_order, added_at) VALUES (?, ?, 0, ?)`,
			collectionID, mediaID, nowStr,
		)
		return err
	})
}

func (r *Repository) RemoveCollectionItem(ctx context.Context, collectionID, mediaID string) error {
	return database.RetryBusy(ctx, func() error {
		_, err := r.db.SQL.ExecContext(ctx,
			`DELETE FROM collection_items WHERE collection_id = ? AND media_id = ?`,
			collectionID, mediaID,
		)
		return err
	})
}

// --- Tags ---

func (r *Repository) ListTags(ctx context.Context) ([]Tag, error) {
	rows, err := r.db.SQL.QueryContext(ctx, `SELECT id, name, created_at FROM tags ORDER BY LOWER(name) ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]Tag, 0)
	for rows.Next() {
		var t Tag
		var createdStr string
		if err := rows.Scan(&t.ID, &t.Name, &createdStr); err != nil {
			return nil, err
		}
		t.CreatedAt, _ = time.Parse(time.RFC3339Nano, createdStr)
		out = append(out, t)
	}
	return out, rows.Err()
}

func (r *Repository) CreateTag(ctx context.Context, name string) (Tag, error) {
	clean := strings.TrimSpace(name)
	if clean == "" || len(clean) > 64 {
		return Tag{}, fmt.Errorf("%w: tag name must be 1..64 chars", ErrInvalidInput)
	}
	id, err := storage.NewOpaqueID()
	if err != nil {
		return Tag{}, err
	}
	now := r.nowFunc()
	nowStr := now.Format(time.RFC3339Nano)
	err = database.RetryBusy(ctx, func() error {
		_, err := r.db.SQL.ExecContext(ctx, `INSERT INTO tags (id, name, created_at) VALUES (?, ?, ?)`, id, clean, nowStr)
		if err != nil && strings.Contains(strings.ToUpper(err.Error()), "UNIQUE") {
			return ErrConflict
		}
		return err
	})
	if err != nil {
		return Tag{}, err
	}
	return Tag{ID: id, Name: clean, CreatedAt: now}, nil
}

func (r *Repository) AddMediaTag(ctx context.Context, mediaID, tagID string) error {
	return database.RetryBusy(ctx, func() error {
		var exists int
		if err := r.db.SQL.QueryRowContext(ctx, `SELECT COUNT(*) FROM media WHERE id = ? AND deleted_at IS NULL`, mediaID).Scan(&exists); err != nil {
			return err
		}
		if exists == 0 {
			return ErrNotFound
		}
		if err := r.db.SQL.QueryRowContext(ctx, `SELECT COUNT(*) FROM tags WHERE id = ?`, tagID).Scan(&exists); err != nil {
			return err
		}
		if exists == 0 {
			return ErrNotFound
		}
		_, err := r.db.SQL.ExecContext(ctx, `INSERT OR IGNORE INTO media_tags (media_id, tag_id) VALUES (?, ?)`, mediaID, tagID)
		return err
	})
}

func (r *Repository) RemoveMediaTag(ctx context.Context, mediaID, tagID string) error {
	return database.RetryBusy(ctx, func() error {
		_, err := r.db.SQL.ExecContext(ctx, `DELETE FROM media_tags WHERE media_id = ? AND tag_id = ?`, mediaID, tagID)
		return err
	})
}

// --- Internal query helpers ---

const mediaSelectColumns = `
SELECT
	m.id, m.title, m.description, m.original_filename, m.storage_key,
	m.container, m.mime_type, m.size_bytes, m.sha256,
	m.duration_ms, m.width, m.height,
	m.video_codec, m.video_profile, m.video_bitrate,
	m.audio_codec, m.audio_channels, m.audio_bitrate,
	m.metadata_status, m.thumbnail_status, m.media_status,
	m.is_favorite, m.thumbnail_key, m.thumbnail_mime,
	m.thumbnail_width, m.thumbnail_height, m.thumbnail_size_bytes, m.thumbnail_version,
	m.metadata_error, m.thumbnail_error, m.file_mtime_ns,
	m.source_type, m.external_stream_url, m.external_poster_url,
	m.created_at, m.updated_at
FROM media m`

type rowScanner interface {
	Scan(dest ...any) error
}

func scanMediaRow(sc rowScanner) (Media, error) {
	var m Media
	var favInt int
	var createdStr, updatedStr string
	err := sc.Scan(
		&m.ID, &m.Title, &m.Description, &m.OriginalFilename, &m.StorageKey,
		&m.Container, &m.MimeType, &m.SizeBytes, &m.SHA256,
		&m.DurationMs, &m.Width, &m.Height,
		&m.VideoCodec, &m.VideoProfile, &m.VideoBitrate,
		&m.AudioCodec, &m.AudioChannels, &m.AudioBitrate,
		&m.MetadataStatus, &m.ThumbnailStatus, &m.MediaStatus,
		&favInt, &m.ThumbnailKey, &m.ThumbnailMime,
		&m.ThumbnailWidth, &m.ThumbnailHeight, &m.ThumbnailSizeBytes, &m.ThumbnailVersion,
		&m.MetadataError, &m.ThumbnailError, &m.FileMtimeNs,
		&m.SourceType, &m.ExternalStreamURL, &m.ExternalPosterURL,
		&createdStr, &updatedStr,
	)
	if err != nil {
		return Media{}, err
	}
	m.IsFavorite = favInt == 1
	m.CreatedAt, _ = time.Parse(time.RFC3339Nano, createdStr)
	m.UpdatedAt, _ = time.Parse(time.RFC3339Nano, updatedStr)
	if m.ThumbnailStatus == ThumbReady && (m.ThumbnailVersion > 0 || m.ExternalPosterURL != "") {
		ver := m.ThumbnailVersion
		if ver <= 0 {
			ver = 1
		}
		m.PosterURL = fmt.Sprintf("/api/v1/media/%s/poster?v=%d", m.ID, ver)
	}
	return m, nil
}

func (r *Repository) listStreams(ctx context.Context, mediaID string) ([]StreamInfo, error) {
	rows, err := r.db.SQL.QueryContext(ctx, `
		SELECT stream_index, stream_type, codec, profile, language, channels, width, height, bitrate, is_default
		FROM media_streams WHERE media_id = ? ORDER BY stream_index ASC`, mediaID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []StreamInfo
	for rows.Next() {
		var st StreamInfo
		var defInt int
		if err := rows.Scan(&st.Index, &st.Type, &st.Codec, &st.Profile, &st.Language, &st.Channels, &st.Width, &st.Height, &st.Bitrate, &defInt); err != nil {
			return nil, err
		}
		st.IsDefault = defInt == 1
		out = append(out, st)
	}
	return out, rows.Err()
}

func (r *Repository) listMediaTags(ctx context.Context, mediaID string) ([]Tag, error) {
	rows, err := r.db.SQL.QueryContext(ctx, `
		SELECT t.id, t.name, t.created_at
		FROM tags t
		JOIN media_tags mt ON mt.tag_id = t.id
		WHERE mt.media_id = ?
		ORDER BY LOWER(t.name) ASC`, mediaID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []Tag
	for rows.Next() {
		var tg Tag
		var createdStr string
		if err := rows.Scan(&tg.ID, &tg.Name, &createdStr); err != nil {
			return nil, err
		}
		tg.CreatedAt, _ = time.Parse(time.RFC3339Nano, createdStr)
		out = append(out, tg)
	}
	return out, rows.Err()
}

func (r *Repository) listMediaCollections(ctx context.Context, mediaID string) ([]Collection, error) {
	rows, err := r.db.SQL.QueryContext(ctx, `
		SELECT c.id, c.name, c.description, c.pinned, c.created_at, c.updated_at
		FROM collections c
		JOIN collection_items ci ON ci.collection_id = c.id
		WHERE ci.media_id = ?
		ORDER BY LOWER(c.name) ASC`, mediaID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []Collection
	for rows.Next() {
		var c Collection
		var pinInt int
		var createdStr, updatedStr string
		if err := rows.Scan(&c.ID, &c.Name, &c.Description, &pinInt, &createdStr, &updatedStr); err != nil {
			return nil, err
		}
		c.Pinned = pinInt == 1
		c.CreatedAt, _ = time.Parse(time.RFC3339Nano, createdStr)
		c.UpdatedAt, _ = time.Parse(time.RFC3339Nano, updatedStr)
		out = append(out, c)
	}
	return out, rows.Err()
}

func escapeLike(s string) string {
	s = strings.ReplaceAll(s, `\`, `\\`)
	s = strings.ReplaceAll(s, `%`, `\%`)
	s = strings.ReplaceAll(s, `_`, `\_`)
	return s
}
