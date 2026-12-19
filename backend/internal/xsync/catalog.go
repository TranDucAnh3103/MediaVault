package xsync

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"mediavault/internal/database"
	"mediavault/internal/media"
	"mediavault/internal/storage"
)

const LongVideoDurationMs = 3600000 // 1 hour

// CatalogItem represents a media entry discovered from X Bookmarks/Likes and stored in SQLite.
type CatalogItem struct {
	ID              string     `json:"id"`
	TweetID         string     `json:"tweet_id"`
	MediaKey        string     `json:"media_key"`
	Source          string     `json:"source"`
	AuthorHandle    string     `json:"author_handle,omitempty"`
	AuthorName      string     `json:"author_name,omitempty"`
	Title           string     `json:"title"`
	TweetText       string     `json:"tweet_text,omitempty"`
	TweetURL        string     `json:"tweet_url,omitempty"`
	MediaType       string     `json:"media_type"` // "video", "animated_gif", "photo"
	DurationMs      int64      `json:"duration_ms"`
	Width           int        `json:"width"`
	Height          int        `json:"height"`
	ThumbnailURL    string     `json:"thumbnail_url,omitempty"`
	MediaURL        string     `json:"media_url,omitempty"`
	HLSURL          string     `json:"hls_url,omitempty"`
	Status          string     `json:"status"` // "listed", "downloaded", "linked", "failed"
	LocalTargetType string     `json:"local_target_type,omitempty"`
	LocalTargetID   string     `json:"local_target_id,omitempty"`
	ErrorMessage    string     `json:"error_message,omitempty"`
	IsLongVideo     bool       `json:"is_long_video"`
	TweetCreatedAt  string     `json:"tweet_created_at,omitempty"`
	ScannedAt       time.Time  `json:"scanned_at"`
	CreatedAt       time.Time  `json:"created_at"`
	UpdatedAt       time.Time  `json:"updated_at"`
}

// CatalogCounts summarizes SQLite catalog counts by type and status.
type CatalogCounts struct {
	Total      int `json:"total"`
	Videos     int `json:"videos"`
	Photos     int `json:"photos"`
	LongVideos int `json:"long_videos"`
	Downloaded int `json:"downloaded"`
	Linked     int `json:"linked"`
}

// CatalogFilter specifies pagination and filtering when listing X catalog items.
type CatalogFilter struct {
	MediaType string // "all", "video", "photo"
	Source    string // "all", "bookmarks", "likes", "import"
	Status    string // "all", "listed", "downloaded", "linked"
	LongOnly  bool
	Query     string
	Page      int
	Limit     int
}

// CatalogListResponse returns a paginated page of X catalog items plus summary counts.
type CatalogListResponse struct {
	Items      []CatalogItem `json:"items"`
	Counts     CatalogCounts `json:"counts"`
	Page       int           `json:"page"`
	Limit      int           `json:"limit"`
	TotalItems int           `json:"total_items"`
	TotalPages int           `json:"total_pages"`
	HasMore    bool          `json:"has_more"`
}

// CatalogBulkLinkRequest saves selected or all unfetched X catalog videos as zero-disk CDN link items.
type CatalogBulkLinkRequest struct {
	IDs       []string `json:"ids"`
	AllListed bool     `json:"all_listed"`
}

// CatalogBulkLinkResult summarizes a batch link-to-library operation.
type CatalogBulkLinkResult struct {
	Linked   int      `json:"linked"`
	Skipped  int      `json:"skipped"`
	Failed   int      `json:"failed"`
	MediaIDs []string `json:"media_ids"`
}

func normalizeTwimgHTTPS(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if strings.HasPrefix(strings.ToLower(trimmed), "http://") && strings.Contains(strings.ToLower(trimmed), "twimg.com/") {
		return "https://" + trimmed[len("http://"):]
	}
	return trimmed
}
// CatalogDownloadRequest triggers background no-cookie CDN download for selected or matching catalog items.
type CatalogDownloadRequest struct {
	IDs       []string `json:"ids"`
	MediaType string   `json:"media_type"` // optional bulk mode: "all", "video", "photo"
	AllListed bool     `json:"all_listed"`
}

// CatalogJSONImportResult summarizes JSON catalog import counts.
type CatalogJSONImportResult struct {
	Imported int `json:"imported"`
	Skipped  int `json:"skipped"`
	Total    int `json:"total"`
}

func (s *Service) loadCatalogCounts(ctx context.Context) (CatalogCounts, error) {
	var c CatalogCounts
	err := s.db.SQL.QueryRowContext(ctx, `
		SELECT
			COUNT(*),
			COALESCE(SUM(CASE WHEN media_type IN ('video', 'animated_gif') THEN 1 ELSE 0 END), 0),
			COALESCE(SUM(CASE WHEN media_type = 'photo' THEN 1 ELSE 0 END), 0),
			COALESCE(SUM(CASE WHEN media_type IN ('video', 'animated_gif') AND duration_ms >= ? THEN 1 ELSE 0 END), 0),
			COALESCE(SUM(CASE WHEN status = 'downloaded' THEN 1 ELSE 0 END), 0),
			COALESCE(SUM(CASE WHEN status = 'linked' THEN 1 ELSE 0 END), 0)
		FROM x_catalog_items`, LongVideoDurationMs,
	).Scan(&c.Total, &c.Videos, &c.Photos, &c.LongVideos, &c.Downloaded, &c.Linked)
	return c, err
}

func (s *Service) upsertCatalogItem(ctx context.Context, m scannedMediaItem) (bool, error) {
	id := stableCatalogID(m.TweetID, m.MediaKey)
	nowStr := s.nowFunc().Format(time.RFC3339Nano)
	var inserted bool
	err := database.RetryBusy(ctx, func() error {
		res, err := s.db.SQL.ExecContext(ctx, `
			INSERT OR IGNORE INTO x_catalog_items (
				id, tweet_id, media_key, source, author_handle, author_name, title,
				tweet_text, tweet_url, media_type, duration_ms, width, height,
				thumbnail_url, media_url, hls_url, status,
				tweet_created_at, scanned_at, created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'listed', ?, ?, ?, ?)`,
			id, m.TweetID, m.MediaKey, m.Source, m.AuthorHandle, m.AuthorName, m.Title,
			m.TweetText, m.TweetURL, m.MediaType, m.DurationMs, m.Width, m.Height,
			m.ThumbnailURL, m.MediaURL, m.HLSURL,
			m.TweetCreatedAt, nowStr, nowStr, nowStr,
		)
		if err != nil {
			return err
		}
		rows, _ := res.RowsAffected()
		inserted = rows > 0
		return nil
	})
	return inserted, err
}

// ImportCatalogJSON ingests exported X media catalog JSON into SQLite, skipping duplicates and inserting new items.
func (s *Service) ImportCatalogJSON(ctx context.Context, rawJSON string) (CatalogJSONImportResult, error) {
	trimmed := strings.TrimSpace(rawJSON)
	if trimmed == "" {
		return CatalogJSONImportResult{}, fmt.Errorf("%w: dữ liệu JSON trống", ErrInvalidInput)
	}

	type rawEntry struct {
		TweetID        string `json:"tweet_id"`
		MediaKey       string `json:"media_key"`
		Source         string `json:"source"`
		AuthorHandle   string `json:"author_handle"`
		AuthorName     string `json:"author_name"`
		Title          string `json:"title"`
		TweetText      string `json:"tweet_text"`
		TweetURL       string `json:"tweet_url"`
		MediaType      string `json:"media_type"`
		DurationMs     int64  `json:"duration_ms"`
		Width          int    `json:"width"`
		Height         int    `json:"height"`
		ThumbnailURL   string `json:"thumbnail_url"`
		MediaURL       string `json:"media_url"`
		HLSURL         string `json:"hls_url"`
		TweetCreatedAt string `json:"tweet_created_at"`
	}

	var entries []rawEntry
	var wrapper struct {
		Source string     `json:"source"`
		Items  []rawEntry `json:"items"`
	}
	if strings.HasPrefix(trimmed, "{") {
		if err := json.Unmarshal([]byte(trimmed), &wrapper); err != nil {
			return CatalogJSONImportResult{}, fmt.Errorf("%w: JSON không đúng định dạng (%v)", ErrInvalidInput, err)
		}
		entries = wrapper.Items
	} else {
		if err := json.Unmarshal([]byte(trimmed), &entries); err != nil {
			return CatalogJSONImportResult{}, fmt.Errorf("%w: JSON không đúng định dạng (%v)", ErrInvalidInput, err)
		}
	}

	if len(entries) == 0 {
		return CatalogJSONImportResult{}, fmt.Errorf("%w: không tìm thấy mục ảnh hay video nào trong JSON", ErrInvalidInput)
	}

	var res CatalogJSONImportResult
	for idx, it := range entries {
		mType := strings.ToLower(strings.TrimSpace(it.MediaType))
		if mType != "video" && mType != "animated_gif" && mType != "photo" {
			continue
		}
		if strings.TrimSpace(it.MediaURL) == "" && strings.TrimSpace(it.HLSURL) == "" {
			continue
		}
		tid := strings.TrimSpace(it.TweetID)
		if tid == "" {
			tid = fmt.Sprintf("imp_%d", idx+1)
		}
		mk := strings.TrimSpace(it.MediaKey)
		if mk == "" {
			mk = fmt.Sprintf("%s_%d", tid, idx+1)
		}
		src := strings.ToLower(strings.TrimSpace(it.Source))
		if src == "" {
			src = strings.ToLower(strings.TrimSpace(wrapper.Source))
		}
		if src != SourceBookmarks && src != SourceLikes {
			src = SourceImport
		}
		title := strings.TrimSpace(it.Title)
		if title == "" {
			title = buildXTitle(resolvedTweetMedia{
				TweetID:      tid,
				AuthorHandle: strings.TrimPrefix(strings.TrimSpace(it.AuthorHandle), "@"),
				TweetText:    it.TweetText,
			})
		}
		tURL := strings.TrimSpace(it.TweetURL)
		if tURL == "" && reDigitsOnly.MatchString(tid) {
			if it.AuthorHandle != "" {
				tURL = fmt.Sprintf("https://x.com/%s/status/%s", strings.TrimPrefix(it.AuthorHandle, "@"), tid)
			} else {
				tURL = fmt.Sprintf("https://x.com/i/web/status/%s", tid)
			}
		}

		res.Total++
		inserted, err := s.upsertCatalogItem(ctx, scannedMediaItem{
			TweetID:        tid,
			MediaKey:       mk,
			Source:         src,
			AuthorHandle:   strings.TrimPrefix(strings.TrimSpace(it.AuthorHandle), "@"),
			AuthorName:     strings.TrimSpace(it.AuthorName),
			Title:          title,
			TweetText:      strings.TrimSpace(it.TweetText),
			TweetURL:       tURL,
			MediaType:      mType,
			DurationMs:     it.DurationMs,
			Width:          it.Width,
			Height:         it.Height,
			ThumbnailURL:   normalizeTwimgHTTPS(it.ThumbnailURL),
			MediaURL:       normalizeTwimgHTTPS(it.MediaURL),
			HLSURL:         normalizeTwimgHTTPS(it.HLSURL),
			TweetCreatedAt: strings.TrimSpace(it.TweetCreatedAt),
		})
		if err != nil {
			return res, fmt.Errorf("import X catalog item %d: %w", idx+1, err)
		}
		if inserted {
			res.Imported++
		} else {
			res.Skipped++
		}
		if err := s.markTweetScanned(ctx, src, tid); err != nil {
			return res, fmt.Errorf("record source for X catalog item %d: %w", idx+1, err)
		}
	}

	if res.Total == 0 {
		return res, fmt.Errorf("%w: JSON không chứa link ảnh hoặc video hợp lệ", ErrInvalidInput)
	}
	return res, nil
}

// ListCatalog queries SQLite x_catalog_items with filtering and pagination.
func (s *Service) ListCatalog(ctx context.Context, f CatalogFilter) (CatalogListResponse, error) {
	page := f.Page
	if page < 1 {
		page = 1
	}
	limit := f.Limit
	if limit <= 0 || limit > 100 {
		limit = 24
	}

	var where []string
	var args []any

	switch strings.ToLower(strings.TrimSpace(f.MediaType)) {
	case "video":
		where = append(where, "media_type IN ('video', 'animated_gif')")
	case "photo":
		where = append(where, "media_type = 'photo'")
	}

	switch strings.ToLower(strings.TrimSpace(f.Source)) {
	case SourceBookmarks, SourceLikes:
		source := strings.ToLower(strings.TrimSpace(f.Source))
		where = append(where, `(source = ? OR EXISTS (
			SELECT 1 FROM x_scanned_tweets
			WHERE x_scanned_tweets.source = ? AND x_scanned_tweets.tweet_id = x_catalog_items.tweet_id
		))`)
		args = append(args, source, source)
	case SourceImport:
		where = append(where, "source = ?")
		args = append(args, SourceImport)
	}

	switch strings.ToLower(strings.TrimSpace(f.Status)) {
	case "listed", "downloaded", "linked", "failed":
		where = append(where, "status = ?")
		args = append(args, strings.ToLower(strings.TrimSpace(f.Status)))
	}

	if f.LongOnly {
		where = append(where, "media_type IN ('video', 'animated_gif') AND duration_ms >= ?")
		args = append(args, LongVideoDurationMs)
	}

	if q := strings.TrimSpace(f.Query); q != "" {
		like := "%" + q + "%"
		where = append(where, "(title LIKE ? OR author_handle LIKE ? OR tweet_text LIKE ? OR tweet_id LIKE ?)")
		args = append(args, like, like, like, like)
	}

	whereSQL := ""
	if len(where) > 0 {
		whereSQL = " WHERE " + strings.Join(where, " AND ")
	}

	var totalItems int
	if err := s.db.SQL.QueryRowContext(ctx, `SELECT COUNT(*) FROM x_catalog_items`+whereSQL, args...).Scan(&totalItems); err != nil {
		return CatalogListResponse{}, err
	}

	offset := (page - 1) * limit
	qArgs := append(append([]any{}, args...), limit, offset)
	rows, err := s.db.SQL.QueryContext(ctx, `
		SELECT id, tweet_id, media_key, source, author_handle, author_name, title,
		       tweet_text, tweet_url, media_type, duration_ms, width, height,
		       thumbnail_url, media_url, hls_url, status, local_target_type,
		       local_target_id, error_message, tweet_created_at, scanned_at, created_at, updated_at
		FROM x_catalog_items`+whereSQL+`
		ORDER BY scanned_at DESC, id DESC
		LIMIT ? OFFSET ?`, qArgs...,
	)
	if err != nil {
		return CatalogListResponse{}, err
	}
	defer rows.Close()

	items := make([]CatalogItem, 0, limit)
	for rows.Next() {
		it, serr := scanCatalogItem(rows)
		if serr != nil {
			return CatalogListResponse{}, serr
		}
		items = append(items, it)
	}
	if err := rows.Err(); err != nil {
		return CatalogListResponse{}, err
	}

	counts, _ := s.loadCatalogCounts(ctx)
	totalPages := 1
	if totalItems > 0 {
		totalPages = (totalItems + limit - 1) / limit
	}

	return CatalogListResponse{
		Items:      items,
		Counts:     counts,
		Page:       page,
		Limit:      limit,
		TotalItems: totalItems,
		TotalPages: totalPages,
		HasMore:    offset+len(items) < totalItems,
	}, nil
}

// GetCatalogItem loads one catalog record by ID.
func (s *Service) GetCatalogItem(ctx context.Context, id string) (CatalogItem, error) {
	row := s.db.SQL.QueryRowContext(ctx, `
		SELECT id, tweet_id, media_key, source, author_handle, author_name, title,
		       tweet_text, tweet_url, media_type, duration_ms, width, height,
		       thumbnail_url, media_url, hls_url, status, local_target_type,
		       local_target_id, error_message, tweet_created_at, scanned_at, created_at, updated_at
		FROM x_catalog_items WHERE id = ?`, strings.TrimSpace(id),
	)
	it, err := scanCatalogItem(row)
	if errors.Is(err, sql.ErrNoRows) {
		return CatalogItem{}, ErrCatalogNotFound
	}
	return it, err
}

func scanCatalogItem(row interface{ Scan(dest ...any) error }) (CatalogItem, error) {
	var it CatalogItem
	var scanStr, cStr, uStr string
	if err := row.Scan(
		&it.ID, &it.TweetID, &it.MediaKey, &it.Source, &it.AuthorHandle, &it.AuthorName, &it.Title,
		&it.TweetText, &it.TweetURL, &it.MediaType, &it.DurationMs, &it.Width, &it.Height,
		&it.ThumbnailURL, &it.MediaURL, &it.HLSURL, &it.Status, &it.LocalTargetType,
		&it.LocalTargetID, &it.ErrorMessage, &it.TweetCreatedAt, &scanStr, &cStr, &uStr,
	); err != nil {
		return CatalogItem{}, err
	}
	it.IsLongVideo = (it.MediaType == "video" || it.MediaType == "animated_gif") && it.DurationMs >= LongVideoDurationMs
	it.ScannedAt, _ = time.Parse(time.RFC3339Nano, scanStr)
	it.CreatedAt, _ = time.Parse(time.RFC3339Nano, cStr)
	it.UpdatedAt, _ = time.Parse(time.RFC3339Nano, uStr)
	return it, nil
}

// QueueCatalogDownload schedules background downloads for selected catalog items (or all unfetched items).
func (s *Service) QueueCatalogDownload(ctx context.Context, req CatalogDownloadRequest) (SyncJob, error) {
	if len(req.IDs) == 0 && !req.AllListed {
		return SyncJob{}, fmt.Errorf("%w: cần chọn ít nhất 1 mục hoặc bật tải hàng loạt", ErrInvalidInput)
	}
	job, err := s.createJob(ctx, "catalog_download")
	if err != nil {
		return SyncJob{}, err
	}
	s.mu.Lock()
	s.catalogDownloadQueue[job.ID] = req
	s.mu.Unlock()
	s.signal()
	return job, nil
}

func (s *Service) executeCatalogDownloadJob(jobCtx, dbCtx context.Context, jobID string, req CatalogDownloadRequest) {
	var targets []CatalogItem
	if len(req.IDs) > 0 {
		for _, id := range req.IDs {
			it, err := s.GetCatalogItem(dbCtx, id)
			if err == nil {
				targets = append(targets, it)
			}
		}
	} else {
		var queryWhere string
		switch strings.ToLower(strings.TrimSpace(req.MediaType)) {
		case "video":
			queryWhere = "status = 'listed' AND media_type IN ('video', 'animated_gif')"
		case "photo":
			queryWhere = "status = 'listed' AND media_type = 'photo'"
		default:
			queryWhere = "status = 'listed'"
		}
		rows, err := s.db.SQL.QueryContext(dbCtx, `
			SELECT id, tweet_id, media_key, source, author_handle, author_name, title,
			       tweet_text, tweet_url, media_type, duration_ms, width, height,
			       thumbnail_url, media_url, hls_url, status, local_target_type,
			       local_target_id, error_message, tweet_created_at, scanned_at, created_at, updated_at
			FROM x_catalog_items
			WHERE `+queryWhere+`
			ORDER BY scanned_at DESC, id DESC LIMIT 1000`,
		)
		if err == nil {
			for rows.Next() {
				if it, scanErr := scanCatalogItem(rows); scanErr == nil {
					targets = append(targets, it)
				}
			}
			_ = rows.Close()
		}
	}

	if len(targets) == 0 {
		s.finishJob(dbCtx, jobID, JobStatusCompleted, 0, 0, 0, 0, "Không có mục mới nào cần tải.")
		return
	}

	total := len(targets)
	firstLabel := targets[0].Title
	if firstLabel == "" {
		firstLabel = "@" + targets[0].AuthorHandle
	}
	s.updateJobProgress(dbCtx, jobID, JobStatusRunning, total, 0, 0, 0, fmt.Sprintf("[1/%d] Đang chuẩn bị: %s", total, firstLabel), "")

	conn, _, _ := s.loadConnection(dbCtx)
	comicByTweet := make(map[string]string)
	photoCountByTweet := make(map[string]int)
	if conn.GroupMultiPhotosAsComic && s.comics != nil {
		for _, t := range targets {
			if t.MediaType == "photo" {
				photoCountByTweet[t.TweetID]++
			}
		}
	}

	imported := 0
	skipped := 0
	failed := 0

	for idx, it := range targets {
		if jobCtx.Err() != nil {
			return
		}
		label := it.Title
		if label == "" {
			label = "@" + it.AuthorHandle
		}
		itemProgress := fmt.Sprintf("[%d/%d] %s", idx+1, total, label)

		if it.Status == "downloaded" && it.LocalTargetID != "" {
			skipped++
			s.updateJobProgress(dbCtx, jobID, JobStatusRunning, total, imported, skipped, failed, itemProgress, "")
			continue
		}
		dlURL := it.MediaURL
		if dlURL == "" {
			dlURL = it.HLSURL
		}
		if dlURL == "" {
			failed++
			s.updateCatalogItemStatus(dbCtx, it.ID, "failed", "", "", "Thiếu URL tải media")
			s.updateJobProgress(dbCtx, jobID, JobStatusRunning, total, imported, skipped, failed, itemProgress, "")
			continue
		}

		s.updateJobProgress(dbCtx, jobID, JobStatusRunning, total, imported, skipped, failed, itemProgress, "")

		ext := ".jpg"
		if it.MediaType != "photo" {
			ext = ".mp4"
		}
		resolved := resolvedTweetMedia{
			TweetID:      it.TweetID,
			MediaKey:     it.MediaKey,
			AuthorHandle: it.AuthorHandle,
			TweetText:    it.TweetText,
			MediaType:    it.MediaType,
			DownloadURL:  dlURL,
			FilenameHint: fmt.Sprintf("x_%s_%s%s", it.TweetID, it.MediaKey, ext),
		}

		var targetID, targetType string
		var ingestErr error
		if it.MediaType == "photo" {
			if conn.GroupMultiPhotosAsComic && s.comics != nil && photoCountByTweet[it.TweetID] >= 2 {
				targetID, ingestErr = s.ingestPhotoAsComicPage(jobCtx, resolved, comicByTweet)
				targetType = "comic"
			} else if s.images != nil {
				targetID, ingestErr = s.ingestXImage(jobCtx, resolved)
				targetType = "image"
			} else {
				skipped++
				continue
			}
		} else {
			targetID, ingestErr = s.ingestXVideo(jobCtx, resolved)
			targetType = "video"
			if it.Height > it.Width && it.Width > 0 {
				targetType = "short"
			}
		}

		if ingestErr != nil {
			if jobCtx.Err() != nil {
				return
			}
			failed++
			s.updateCatalogItemStatus(dbCtx, it.ID, "failed", "", "", ingestErr.Error())
			s.recordImportedItem(dbCtx, resolved, it.Source, "", "failed", ingestErr.Error())
		} else {
			imported++
			s.updateCatalogItemStatus(dbCtx, it.ID, "downloaded", targetType, targetID, "")
			s.recordImportedItem(dbCtx, resolved, it.Source, targetID, "completed", "")
		}
		s.updateJobProgress(dbCtx, jobID, JobStatusRunning, total, imported, skipped, failed, itemProgress, "")
	}

	finalStatus := JobStatusCompleted
	errMsg := ""
	if failed > 0 && imported == 0 && skipped == 0 {
		finalStatus = JobStatusFailed
		errMsg = fmt.Sprintf("Tất cả %d mục tải thất bại.", failed)
	} else if failed > 0 {
		finalStatus = JobStatusCompletedWithErrors
		errMsg = fmt.Sprintf("Đã tải %d, bỏ qua %d, lỗi %d.", imported, skipped, failed)
	}
	s.finishJob(dbCtx, jobID, finalStatus, total, imported, skipped, failed, errMsg)
}

func (s *Service) updateCatalogItemStatus(ctx context.Context, id, status, targetType, targetID, errMsg string) {
	nowStr := s.nowFunc().Format(time.RFC3339Nano)
	_ = database.RetryBusy(ctx, func() error {
		_, err := s.db.SQL.ExecContext(ctx, `
			UPDATE x_catalog_items
			SET status = ?, local_target_type = ?, local_target_id = ?, error_message = ?, updated_at = ?
			WHERE id = ?`,
			status, targetType, targetID, errMsg, nowStr, id,
		)
		return err
	})
}

// LinkCatalogVideo saves an X catalog video into MediaVault's library as a zero-disk external_x link stream.
func (s *Service) LinkCatalogVideo(ctx context.Context, catalogID string) (mediaID string, watchType string, err error) {
	it, err := s.GetCatalogItem(ctx, catalogID)
	if err != nil {
		return "", "", err
	}
	if it.MediaType == "photo" {
		return "", "", fmt.Errorf("%w: chỉ hỗ trợ lưu phát qua link cho video", ErrInvalidInput)
	}
	streamURL := strings.TrimSpace(it.MediaURL)
	if streamURL == "" {
		streamURL = strings.TrimSpace(it.HLSURL)
	}
	if streamURL == "" {
		return "", "", fmt.Errorf("%w: video không có liên kết phát hợp lệ", ErrInvalidInput)
	}
	if it.Status == "linked" && it.LocalTargetID != "" {
		return it.LocalTargetID, it.LocalTargetType, nil
	}

	newID, err := storage.NewOpaqueID()
	if err != nil {
		return "", "", err
	}
	variantID, err := storage.NewOpaqueID()
	if err != nil {
		return "", "", err
	}

	title := strings.TrimSpace(it.Title)
	if title == "" {
		title = fmt.Sprintf("@%s (%s)", it.AuthorHandle, it.TweetID)
	}
	storageKey := "external://x/" + newID
	mimeType := "video/mp4"
	container := "mp4"
	if strings.Contains(strings.ToLower(streamURL), ".m3u8") {
		mimeType = "application/vnd.apple.mpegurl"
		container = "hls"
	}
	thumbStatus := media.ThumbPending
	thumbVer := 0
	if it.ThumbnailURL != "" {
		thumbStatus = media.ThumbReady
		thumbVer = 1
	}
	nowStr := s.nowFunc().Format(time.RFC3339Nano)

	err = database.RetryBusy(ctx, func() error {
		tx, err := s.db.SQL.BeginTx(ctx, nil)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO media (
				id, title, description, original_filename, storage_key, container, mime_type,
				size_bytes, sha256, duration_ms, width, height,
				video_codec, audio_codec,
				metadata_status, thumbnail_status, media_status, thumbnail_version,
				source_type, external_stream_url, external_poster_url,
				created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, 0, '', ?, ?, ?, 'h264', 'aac', 'ready', ?, 'ready', ?, 'external_x', ?, ?, ?, ?)`,
			newID, title, it.TweetText, fmt.Sprintf("x_%s.mp4", it.TweetID), storageKey, container, mimeType,
			it.DurationMs, it.Width, it.Height,
			thumbStatus, thumbVer, streamURL, it.ThumbnailURL,
			nowStr, nowStr,
		); err != nil {
			_ = tx.Rollback()
			return err
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO media_variants (
				id, media_id, variant_key, storage_key, container, video_codec, audio_codec,
				width, height, size_bytes, is_ready, created_at
			) VALUES (?, ?, 'original', ?, ?, 'h264', 'aac', ?, ?, 0, 1, ?)`,
			variantID, newID, storageKey, container, it.Width, it.Height, nowStr,
		); err != nil {
			_ = tx.Rollback()
			return err
		}
		return tx.Commit()
	})
	if err != nil {
		return "", "", err
	}

	watchType = "video"
	if it.Height > it.Width && it.Width > 0 {
		watchType = "short"
	}
	s.updateCatalogItemStatus(ctx, it.ID, "linked", watchType, newID, "")
	return newID, watchType, nil
}

// LinkCatalogVideosBulk links selected or all eligible X catalog videos into the MediaVault library with 0 disk usage.
func (s *Service) LinkCatalogVideosBulk(ctx context.Context, req CatalogBulkLinkRequest) (CatalogBulkLinkResult, error) {
	if len(req.IDs) == 0 && !req.AllListed {
		return CatalogBulkLinkResult{}, fmt.Errorf("%w: cần chọn ít nhất 1 video hoặc chọn lưu tất cả video", ErrInvalidInput)
	}
	var targetIDs []string
	if len(req.IDs) > 0 {
		targetIDs = req.IDs
	} else {
		rows, err := s.db.SQL.QueryContext(ctx, `
			SELECT id FROM x_catalog_items
			WHERE media_type IN ('video', 'animated_gif') AND status != 'linked'
			ORDER BY scanned_at DESC, id DESC LIMIT 1000`,
		)
		if err != nil {
			return CatalogBulkLinkResult{}, err
		}
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err == nil {
				targetIDs = append(targetIDs, id)
			}
		}
		_ = rows.Close()
	}

	res := CatalogBulkLinkResult{MediaIDs: make([]string, 0)}
	for _, cid := range targetIDs {
		it, err := s.GetCatalogItem(ctx, cid)
		if err != nil || it.MediaType == "photo" {
			res.Skipped++
			continue
		}
		if it.Status == "linked" && it.LocalTargetID != "" {
			res.Skipped++
			res.MediaIDs = append(res.MediaIDs, it.LocalTargetID)
			continue
		}
		mid, _, lerr := s.LinkCatalogVideo(ctx, cid)
		if lerr != nil {
			res.Failed++
			continue
		}
		res.Linked++
		res.MediaIDs = append(res.MediaIDs, mid)
	}
	return res, nil
}

// DeleteCatalogItemsBulk deletes multiple X catalog items by ID.
func (s *Service) DeleteCatalogItemsBulk(ctx context.Context, ids []string) (int, error) {
	if len(ids) == 0 {
		return 0, fmt.Errorf("%w: cần chọn ít nhất 1 mục để xóa", ErrInvalidInput)
	}
	deleted := 0
	for _, rawID := range ids {
		if err := s.DeleteCatalogItem(ctx, rawID); err == nil {
			deleted++
		}
	}
	return deleted, nil
}

// DeleteCatalogItem removes one catalog item by ID.
func (s *Service) DeleteCatalogItem(ctx context.Context, id string) error {
	cleanID := strings.TrimSpace(id)
	if cleanID == "" {
		return ErrCatalogNotFound
	}
	return database.RetryBusy(ctx, func() error {
		res, err := s.db.SQL.ExecContext(ctx, `DELETE FROM x_catalog_items WHERE id = ?`, cleanID)
		if err != nil {
			return err
		}
		if rows, _ := res.RowsAffected(); rows == 0 {
			return ErrCatalogNotFound
		}
		return nil
	})
}

// ClearCatalog removes all catalog items and optionally clears x_scanned_tweets dedup memory.
func (s *Service) ClearCatalog(ctx context.Context, resetSeen bool) error {
	return database.RetryBusy(ctx, func() error {
		tx, err := s.db.SQL.BeginTx(ctx, nil)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM x_catalog_items`); err != nil {
			_ = tx.Rollback()
			return err
		}
		if resetSeen {
			if _, err := tx.ExecContext(ctx, `DELETE FROM x_scanned_tweets`); err != nil {
				_ = tx.Rollback()
				return err
			}
		}
		return tx.Commit()
	})
}
