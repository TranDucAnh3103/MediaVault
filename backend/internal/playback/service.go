package playback

import (
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"sync"
	"time"

	"mediavault/internal/database"
	"mediavault/internal/media"
	"mediavault/internal/storage"
)

var (
	ErrNotFound      = errors.New("media not found")
	ErrMediaNotReady = errors.New("media is not ready for playback")
	ErrFileMissing   = errors.New("media file is missing on disk")
	ErrInvalidInput  = errors.New("invalid playback input")
)

// StreamSummary summarizes the primary video/audio metadata for playback.
type StreamSummary struct {
	Container     string `json:"container"`
	VideoCodec    string `json:"video_codec"`
	VideoProfile  string `json:"video_profile,omitempty"`
	AudioCodec    string `json:"audio_codec"`
	AudioChannels int    `json:"audio_channels,omitempty"`
	Width         int    `json:"width"`
	Height        int    `json:"height"`
	Bitrate       int64  `json:"bitrate"`
}

// ProgressSummary represents stored resume state for a media item.
type ProgressSummary struct {
	PositionMs   int64      `json:"position_ms"`
	DurationMs   int64      `json:"duration_ms"`
	Completed    bool       `json:"completed"`
	ShouldResume bool       `json:"should_resume"`
	CompletedAt  *time.Time `json:"completed_at,omitempty"`
	UpdatedAt    *time.Time `json:"updated_at,omitempty"`
}

// PlaybackDescriptor is returned by GET /api/v1/media/{id}/playback.
type PlaybackDescriptor struct {
	MediaID           string            `json:"media_id"`
	Title             string            `json:"title"`
	DurationMs        int64             `json:"duration_ms"`
	Streams           StreamSummary     `json:"streams"`
	AvailableVariants []VariantInfo     `json:"available_variants"`
	Compatibility     CompatibilityInfo `json:"compatibility"`
	Progress          ProgressSummary   `json:"progress"`
}

// StreamTarget resolves an authorized variant file without exposing internal keys to clients.
type StreamTarget struct {
	MediaID     string
	VariantKey  string
	StorageKey  string
	ExternalURL string
	MIMEType    string
	Filename    string
}

// SubtitleTrack describes an embedded subtitle stream discovered by FFprobe.
type SubtitleTrack struct {
	StreamIndex int    `json:"stream_index"`
	Codec       string `json:"codec"`
	Language    string `json:"language,omitempty"`
	IsDefault   bool   `json:"is_default"`
}

// ProgressInput describes an incoming playback progress update.
type ProgressInput struct {
	PositionMs     int64  `json:"position_ms"`
	DurationMs     int64  `json:"duration_ms"`
	WatchedDeltaMs int64  `json:"watched_delta_ms"`
	Event          string `json:"event"` // "progress", "pause", "ended", "restart"
}

// ProgressRecord is returned by PUT /api/v1/media/{id}/progress.
type ProgressRecord struct {
	MediaID      string     `json:"media_id"`
	PositionMs   int64      `json:"position_ms"`
	DurationMs   int64      `json:"duration_ms"`
	Completed    bool       `json:"completed"`
	ShouldResume bool       `json:"should_resume"`
	CompletedAt  *time.Time `json:"completed_at,omitempty"`
	UpdatedAt    time.Time  `json:"updated_at"`
}

// ContinueWatchingItem represents an in-progress media entry for Home Continue Watching.
type ContinueWatchingItem struct {
	MediaID         string    `json:"media_id"`
	Title           string    `json:"title"`
	PosterURL       string    `json:"poster_url,omitempty"`
	ThumbnailStatus string    `json:"thumbnail_status"`
	Width           int       `json:"width"`
	Height          int       `json:"height"`
	PositionMs      int64     `json:"position_ms"`
	DurationMs      int64     `json:"duration_ms"`
	UpdatedAt       time.Time `json:"updated_at"`
}

// RecordViewInput describes a unified view-history event across videos, shorts, comics, and images.
type RecordViewInput struct {
	ItemType   string `json:"item_type"`
	ItemID     string `json:"item_id"`
	Title      string `json:"title,omitempty"`
	PosterURL  string `json:"poster_url,omitempty"`
	DurationMs int64  `json:"duration_ms,omitempty"`
	WatchedMs  int64  `json:"watched_ms,omitempty"`
	LastPage   int    `json:"last_page,omitempty"`
	TotalPages int    `json:"total_pages,omitempty"`
}

// HistoryItem represents one unified view history entry across video, short, comic, and image.
type HistoryItem struct {
	ID              string    `json:"id"`
	ItemType        string    `json:"item_type"`
	ItemID          string    `json:"item_id"`
	MediaID         string    `json:"media_id"`
	Title           string    `json:"title"`
	PosterURL       string    `json:"poster_url,omitempty"`
	ThumbnailStatus string    `json:"thumbnail_status"`
	DurationMs      int64     `json:"duration_ms"`
	WatchedMs       int64     `json:"watched_ms"`
	LastPage        int       `json:"last_page,omitempty"`
	TotalPages      int       `json:"total_pages,omitempty"`
	StartedAt       time.Time `json:"started_at"`
	EndedAt         time.Time `json:"ended_at"`
}

// HistoryPage holds cursor or offset paginated watch history.
type HistoryPage struct {
	Items      []HistoryItem `json:"items"`
	NextCursor string        `json:"next_cursor,omitempty"`
	HasMore    bool          `json:"has_more"`
	Page       int           `json:"page"`
	Limit      int           `json:"limit"`
	TotalItems int           `json:"total_items"`
	TotalPages int           `json:"total_pages"`
}

// Service manages playback descriptors, variant authorization, progress, and watch history.
type Service struct {
	db                     *database.DB
	store                  *storage.Manager
	repo                   *media.Repository
	threshMu               sync.RWMutex
	completionThresholdPct float64
	nowFunc                func() time.Time
}

// NewService constructs a playback Service.
func NewService(db *database.DB, store *storage.Manager, repo *media.Repository, completionThresholdPct float64) *Service {
	if completionThresholdPct < 50 || completionThresholdPct > 100 {
		completionThresholdPct = 95.0
	}
	return &Service{
		db:                     db,
		store:                  store,
		repo:                   repo,
		completionThresholdPct: completionThresholdPct,
		nowFunc:                func() time.Time { return time.Now().UTC() },
	}
}

// SetCompletionThreshold updates the percentage watched threshold for completion at runtime.
func (s *Service) SetCompletionThreshold(pct float64) {
	if pct >= 50 && pct <= 100 {
		s.threshMu.Lock()
		s.completionThresholdPct = pct
		s.threshMu.Unlock()
	}
}

func (s *Service) getCompletionThreshold() float64 {
	s.threshMu.RLock()
	defer s.threshMu.RUnlock()
	return s.completionThresholdPct
}

// GetPlaybackDescriptor returns metadata, compatibility, real ready variants, and resume progress.
func (s *Service) GetPlaybackDescriptor(ctx context.Context, mediaID string) (PlaybackDescriptor, error) {
	m, err := s.repo.GetByID(ctx, mediaID)
	if errors.Is(err, media.ErrNotFound) {
		return PlaybackDescriptor{}, ErrNotFound
	}
	if err != nil {
		return PlaybackDescriptor{}, err
	}
	if m.MediaStatus == media.StatusMissingFile {
		return PlaybackDescriptor{}, ErrFileMissing
	}
	if m.MediaStatus != media.StatusReady {
		return PlaybackDescriptor{}, ErrMediaNotReady
	}

	if m.ExternalStreamURL != "" {
		mimeType := strings.TrimSpace(m.MimeType)
		if mimeType == "" {
			mimeType = "video/mp4"
		}
		container := strings.TrimSpace(m.Container)
		if container == "" {
			container = "mp4"
		}
		prog, err := s.loadProgressSummary(ctx, m.ID, m.DurationMs)
		if err != nil {
			return PlaybackDescriptor{}, err
		}
		return PlaybackDescriptor{
			MediaID:    m.ID,
			Title:      m.Title,
			DurationMs: m.DurationMs,
			Streams: StreamSummary{
				Container:  container,
				VideoCodec: m.VideoCodec,
				AudioCodec: m.AudioCodec,
				Width:      m.Width,
				Height:     m.Height,
				Bitrate:    m.VideoBitrate,
			},
			AvailableVariants: []VariantInfo{
				{
					Key:        "original",
					Label:      "Phát trực tiếp qua liên kết",
					Container:  container,
					VideoCodec: m.VideoCodec,
					AudioCodec: m.AudioCodec,
					Width:      m.Width,
					Height:     m.Height,
					Bitrate:    m.VideoBitrate,
					SizeBytes:  m.SizeBytes,
					MIMEType:   mimeType,
					StreamURL:  fmt.Sprintf("/api/v1/media/%s/stream?variant=original", m.ID),
					DirectURL:  m.ExternalStreamURL,
				},
			},
			Compatibility: CompatibilityInfo{
				Status:     "direct_play",
				DirectPlay: true,
				CanRemux:   false,
				Reason:     "Phát trực tiếp qua liên kết CDN",
			},
			Progress: prog,
		}, nil
	}

	if _, serr := s.store.StatLibrary(m.StorageKey); serr != nil {
		if errors.Is(serr, os.ErrNotExist) {
			s.markMissingFile(ctx, m.ID)
			return PlaybackDescriptor{}, ErrFileMissing
		}
		return PlaybackDescriptor{}, serr
	}

	variants, err := s.loadReadyVariants(ctx, m)
	if err != nil {
		return PlaybackDescriptor{}, err
	}

	available := make([]VariantInfo, 0, len(variants))
	for _, v := range variants {
		mimeType, codecHint := BuildCodecMIME(v.Container, v.VideoCodec, v.AudioCodec)
		available = append(available, VariantInfo{
			Key:        v.VariantKey,
			Label:      BuildVariantLabel(v.VariantKey, v.Width, v.Height, v.VideoCodec),
			Container:  v.Container,
			VideoCodec: v.VideoCodec,
			AudioCodec: v.AudioCodec,
			Width:      v.Width,
			Height:     v.Height,
			Bitrate:    v.Bitrate,
			SizeBytes:  v.SizeBytes,
			MIMEType:   mimeType,
			CodecHint:  codecHint,
			StreamURL:  fmt.Sprintf("/api/v1/media/%s/stream?variant=%s", m.ID, v.VariantKey),
		})
	}

	prog, err := s.loadProgressSummary(ctx, m.ID, m.DurationMs)
	if err != nil {
		return PlaybackDescriptor{}, err
	}

	return PlaybackDescriptor{
		MediaID:    m.ID,
		Title:      m.Title,
		DurationMs: m.DurationMs,
		Streams: StreamSummary{
			Container:     m.Container,
			VideoCodec:    m.VideoCodec,
			VideoProfile:  m.VideoProfile,
			AudioCodec:    m.AudioCodec,
			AudioChannels: m.AudioChannels,
			Width:         m.Width,
			Height:        m.Height,
			Bitrate:       m.VideoBitrate,
		},
		AvailableVariants: available,
		Compatibility:     EvaluateCompatibility(m, variants),
		Progress:          prog,
	}, nil
}

// ResolveStreamTarget authorizes access and verifies the requested ready variant file exists on disk.
func (s *Service) ResolveStreamTarget(ctx context.Context, mediaID, variantKey string) (StreamTarget, error) {
	if strings.TrimSpace(variantKey) == "" {
		variantKey = "original"
	}
	m, err := s.repo.GetByID(ctx, mediaID)
	if errors.Is(err, media.ErrNotFound) {
		return StreamTarget{}, ErrNotFound
	}
	if err != nil {
		return StreamTarget{}, err
	}
	if m.MediaStatus == media.StatusMissingFile {
		return StreamTarget{}, ErrFileMissing
	}
	if m.MediaStatus != media.StatusReady {
		return StreamTarget{}, ErrMediaNotReady
	}

	if m.ExternalStreamURL != "" {
		mimeType := strings.TrimSpace(m.MimeType)
		if mimeType == "" {
			mimeType = "video/mp4"
		}
		return StreamTarget{
			MediaID:     m.ID,
			VariantKey:  "original",
			ExternalURL: m.ExternalStreamURL,
			MIMEType:    mimeType,
			Filename:    m.OriginalFilename,
		}, nil
	}

	variants, err := s.loadReadyVariants(ctx, m)
	if err != nil {
		return StreamTarget{}, err
	}
	var chosen *VariantRow
	for i := range variants {
		if variants[i].VariantKey == variantKey {
			chosen = &variants[i]
			break
		}
	}
	if chosen == nil {
		return StreamTarget{}, ErrNotFound
	}

	if _, serr := s.store.StatLibrary(chosen.StorageKey); serr != nil {
		if errors.Is(serr, os.ErrNotExist) {
			if chosen.VariantKey == "original" {
				s.markMissingFile(ctx, m.ID)
			}
			return StreamTarget{}, ErrFileMissing
		}
		return StreamTarget{}, serr
	}

	mimeType, _ := BuildCodecMIME(chosen.Container, chosen.VideoCodec, chosen.AudioCodec)
	return StreamTarget{
		MediaID:    m.ID,
		VariantKey: chosen.VariantKey,
		StorageKey: chosen.StorageKey,
		MIMEType:   mimeType,
		Filename:   m.OriginalFilename,
	}, nil
}

// ListSubtitles returns embedded subtitle tracks recorded by FFprobe.
func (s *Service) ListSubtitles(ctx context.Context, mediaID string) ([]SubtitleTrack, error) {
	if _, err := s.repo.GetByID(ctx, mediaID); err != nil {
		if errors.Is(err, media.ErrNotFound) {
			return nil, ErrNotFound
		}
		return nil, err
	}

	rows, err := s.db.SQL.QueryContext(ctx, `
		SELECT stream_index, codec, language, is_default
		FROM media_streams
		WHERE media_id = ? AND stream_type = 'subtitle'
		ORDER BY stream_index ASC`, mediaID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]SubtitleTrack, 0)
	for rows.Next() {
		var tr SubtitleTrack
		var defInt int
		if err := rows.Scan(&tr.StreamIndex, &tr.Codec, &tr.Language, &defInt); err != nil {
			return nil, err
		}
		tr.IsDefault = defInt == 1
		out = append(out, tr)
	}
	return out, rows.Err()
}

// CanRemuxMedia checks whether a media item exists, is ready, and is eligible for stream-copy MP4 remux.
func (s *Service) CanRemuxMedia(ctx context.Context, mediaID string) (bool, string, error) {
	m, err := s.repo.GetByID(ctx, mediaID)
	if errors.Is(err, media.ErrNotFound) {
		return false, "", ErrNotFound
	}
	if err != nil {
		return false, "", err
	}
	if m.MediaStatus == media.StatusMissingFile {
		return false, "", ErrFileMissing
	}
	if m.MediaStatus != media.StatusReady {
		return false, "", ErrMediaNotReady
	}
	if !IsRemuxFeasible(m.Container, m.VideoCodec, m.AudioCodec) {
		return false, fmt.Sprintf("container=%s video=%s audio=%s cannot be losslessly remuxed to MP4", m.Container, m.VideoCodec, m.AudioCodec), nil
	}
	return true, "", nil
}

// UpsertProgress persists playback position, evaluates completion, and updates watch history.
func (s *Service) UpsertProgress(ctx context.Context, mediaID string, in ProgressInput) (ProgressRecord, error) {
	m, err := s.repo.GetByID(ctx, mediaID)
	if errors.Is(err, media.ErrNotFound) {
		return ProgressRecord{}, ErrNotFound
	}
	if err != nil {
		return ProgressRecord{}, err
	}

	event := strings.ToLower(strings.TrimSpace(in.Event))
	switch event {
	case "", "progress", "pause", "ended", "restart":
	default:
		return ProgressRecord{}, fmt.Errorf("%w: unsupported progress event %q", ErrInvalidInput, in.Event)
	}

	durMs := m.DurationMs
	if in.DurationMs > 0 && durMs <= 0 {
		durMs = in.DurationMs
	}
	posMs := in.PositionMs
	if posMs < 0 {
		posMs = 0
	}
	if durMs > 0 && posMs > durMs {
		posMs = durMs
	}
	if event == "restart" {
		posMs = 0
	}

	now := s.nowFunc()
	nowStr := now.Format(time.RFC3339Nano)

	var completedAt *time.Time
	var completedArg any
	isCompleted := false
	if event != "restart" {
		if event == "ended" {
			isCompleted = true
		} else if durMs > 0 && (float64(posMs)*100.0/float64(durMs)) >= s.getCompletionThreshold() {
			isCompleted = true
		}
	}
	if isCompleted {
		completedAt = &now
		completedArg = nowStr
	}

	watchedDelta := in.WatchedDeltaMs
	if watchedDelta < 0 {
		watchedDelta = 0
	}

	err = database.RetryBusy(ctx, func() error {
		tx, err := s.db.SQL.BeginTx(ctx, nil)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO playback_progress (media_id, position_ms, duration_ms, updated_at, completed_at)
			VALUES (?, ?, ?, ?, ?)
			ON CONFLICT(media_id) DO UPDATE SET
				position_ms = excluded.position_ms,
				duration_ms = CASE WHEN excluded.duration_ms > 0 THEN excluded.duration_ms ELSE playback_progress.duration_ms END,
				updated_at = excluded.updated_at,
				completed_at = excluded.completed_at`,
			mediaID, posMs, durMs, nowStr, completedArg,
		); err != nil {
			_ = tx.Rollback()
			return err
		}

		if watchedDelta > 0 || event == "ended" {
			if err := s.recordWatchHistoryTx(ctx, tx, mediaID, watchedDelta, now); err != nil {
				_ = tx.Rollback()
				return err
			}
		}
		if watchedDelta > 0 || event == "ended" || (posMs > 0 && (event == "progress" || event == "pause")) {
			itemType := "video"
			if m.Height > m.Width && m.Width > 0 {
				itemType = "short"
			}
			posterURL := ""
			if m.ThumbnailStatus == media.ThumbReady && (m.ThumbnailVersion > 0 || m.ExternalPosterURL != "") {
				ver := m.ThumbnailVersion
				if ver <= 0 {
					ver = 1
				}
				posterURL = fmt.Sprintf("/api/v1/media/%s/poster?v=%d", m.ID, ver)
			}
			if err := s.recordViewHistoryTx(ctx, tx, RecordViewInput{
				ItemType:   itemType,
				ItemID:     mediaID,
				Title:      m.Title,
				PosterURL:  posterURL,
				DurationMs: durMs,
				WatchedMs:  watchedDelta,
			}, now); err != nil {
				_ = tx.Rollback()
				return err
			}
		}
		return tx.Commit()
	})
	if err != nil {
		return ProgressRecord{}, err
	}

	return ProgressRecord{
		MediaID:      mediaID,
		PositionMs:   posMs,
		DurationMs:   durMs,
		Completed:    isCompleted,
		ShouldResume: posMs > 0 && !isCompleted,
		CompletedAt:  completedAt,
		UpdatedAt:    now,
	}, nil
}

func (s *Service) recordWatchHistoryTx(ctx context.Context, tx *sql.Tx, mediaID string, deltaMs int64, now time.Time) error {
	nowStr := now.Format(time.RFC3339Nano)
	var latestID, endedStr string
	err := tx.QueryRowContext(ctx, `
		SELECT id, ended_at FROM watch_history WHERE media_id = ? ORDER BY ended_at DESC, id DESC LIMIT 1`,
		mediaID,
	).Scan(&latestID, &endedStr)
	if err == nil {
		if prevEnd, perr := time.Parse(time.RFC3339Nano, endedStr); perr == nil && now.Sub(prevEnd) <= 30*time.Minute {
			_, uerr := tx.ExecContext(ctx, `
				UPDATE watch_history SET ended_at = ?, watched_ms = watched_ms + ? WHERE id = ?`,
				nowStr, deltaMs, latestID,
			)
			return uerr
		}
	} else if !errors.Is(err, sql.ErrNoRows) {
		return err
	}

	hid, err := storage.NewOpaqueID()
	if err != nil {
		return err
	}
	startedAt := now.Add(-time.Duration(deltaMs) * time.Millisecond).Format(time.RFC3339Nano)
	_, err = tx.ExecContext(ctx, `
		INSERT INTO watch_history (id, media_id, started_at, ended_at, watched_ms) VALUES (?, ?, ?, ?, ?)`,
		hid, mediaID, startedAt, nowStr, deltaMs,
	)
	return err
}

func normalizeHistoryItemType(raw string) (string, error) {
	t := strings.ToLower(strings.TrimSpace(raw))
	switch t {
	case "", "all":
		return "", nil
	case "video", "short", "comic", "image":
		return t, nil
	default:
		return "", fmt.Errorf("%w: invalid history type %q", ErrInvalidInput, raw)
	}
}

// RecordView records or updates a unified view_history entry across video, short, comic, and image.
func (s *Service) RecordView(ctx context.Context, in RecordViewInput) error {
	itemType, err := normalizeHistoryItemType(in.ItemType)
	if err != nil || itemType == "" {
		return fmt.Errorf("%w: item_type must be video, short, comic, or image", ErrInvalidInput)
	}
	if strings.TrimSpace(in.ItemID) == "" {
		return fmt.Errorf("%w: item_id is required", ErrInvalidInput)
	}
	now := s.nowFunc()
	return database.RetryBusy(ctx, func() error {
		tx, err := s.db.SQL.BeginTx(ctx, nil)
		if err != nil {
			return err
		}
		if err := s.recordViewHistoryTx(ctx, tx, RecordViewInput{
			ItemType:   itemType,
			ItemID:     in.ItemID,
			Title:      in.Title,
			PosterURL:  in.PosterURL,
			DurationMs: in.DurationMs,
			WatchedMs:  in.WatchedMs,
			LastPage:   in.LastPage,
			TotalPages: in.TotalPages,
		}, now); err != nil {
			_ = tx.Rollback()
			return err
		}
		return tx.Commit()
	})
}

func (s *Service) recordViewHistoryTx(ctx context.Context, tx *sql.Tx, in RecordViewInput, now time.Time) error {
	nowStr := now.Format(time.RFC3339Nano)
	watchedDelta := in.WatchedMs
	if watchedDelta < 0 {
		watchedDelta = 0
	}
	if in.ItemType == "comic" {
		hid, err := storage.NewOpaqueID()
		if err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, `
			INSERT INTO view_history (
				id, item_type, item_id, title, poster_url, duration_ms, watched_ms,
				last_page, total_pages, started_at, ended_at
			) VALUES (?, 'comic', ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT (item_id) WHERE item_type = 'comic' AND superseded = 0 DO UPDATE SET
				ended_at = excluded.ended_at,
				title = COALESCE(NULLIF(excluded.title, ''), view_history.title),
				poster_url = COALESCE(NULLIF(excluded.poster_url, ''), view_history.poster_url),
				watched_ms = view_history.watched_ms + excluded.watched_ms,
				duration_ms = CASE WHEN excluded.duration_ms > 0 THEN excluded.duration_ms ELSE view_history.duration_ms END,
				last_page = CASE WHEN excluded.last_page > 0 THEN excluded.last_page ELSE view_history.last_page END,
				total_pages = CASE WHEN excluded.total_pages > 0 THEN excluded.total_pages ELSE view_history.total_pages END`,
			hid, in.ItemID, in.Title, in.PosterURL, in.DurationMs, watchedDelta,
			in.LastPage, in.TotalPages, nowStr, nowStr,
		)
		return err
	}
	var latestID, endedStr string
	err := tx.QueryRowContext(ctx, `
		SELECT id, ended_at FROM view_history
		WHERE item_type = ? AND item_id = ?
		ORDER BY ended_at DESC, id DESC LIMIT 1`,
		in.ItemType, in.ItemID,
	).Scan(&latestID, &endedStr)
	if err == nil {
		if prevEnd, perr := time.Parse(time.RFC3339Nano, endedStr); perr == nil && now.Sub(prevEnd) <= 30*time.Minute {
			_, uerr := tx.ExecContext(ctx, `
				UPDATE view_history
				SET ended_at = ?,
					watched_ms = watched_ms + ?,
					title = CASE WHEN ? != '' THEN ? ELSE title END,
					poster_url = CASE WHEN ? != '' THEN ? ELSE poster_url END,
					duration_ms = CASE WHEN ? > 0 THEN ? ELSE duration_ms END,
					last_page = CASE WHEN ? > 0 THEN ? ELSE last_page END,
					total_pages = CASE WHEN ? > 0 THEN ? ELSE total_pages END
				WHERE id = ?`,
				nowStr, watchedDelta,
				in.Title, in.Title,
				in.PosterURL, in.PosterURL,
				in.DurationMs, in.DurationMs,
				in.LastPage, in.LastPage,
				in.TotalPages, in.TotalPages,
				latestID,
			)
			return uerr
		}
	} else if !errors.Is(err, sql.ErrNoRows) {
		return err
	}

	hid, err := storage.NewOpaqueID()
	if err != nil {
		return err
	}
	startedAt := now.Add(-time.Duration(watchedDelta) * time.Millisecond).Format(time.RFC3339Nano)
	_, err = tx.ExecContext(ctx, `
		INSERT INTO view_history (
			id, item_type, item_id, title, poster_url, duration_ms, watched_ms,
			last_page, total_pages, started_at, ended_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		hid, in.ItemType, in.ItemID, in.Title, in.PosterURL, in.DurationMs, watchedDelta,
		in.LastPage, in.TotalPages, startedAt, nowStr,
	)
	return err
}

// ClearHistory deletes view history entries (for a single item type or all types).
func (s *Service) ClearHistory(ctx context.Context, rawType string) (int64, error) {
	itemType, err := normalizeHistoryItemType(rawType)
	if err != nil {
		return 0, err
	}
	var affected int64
	err = database.RetryBusy(ctx, func() error {
		tx, err := s.db.SQL.BeginTx(ctx, nil)
		if err != nil {
			return err
		}
		if itemType == "" {
			res, err := tx.ExecContext(ctx, `DELETE FROM view_history`)
			if err != nil {
				_ = tx.Rollback()
				return err
			}
			affected, _ = res.RowsAffected()
			if _, err := tx.ExecContext(ctx, `DELETE FROM watch_history`); err != nil {
				_ = tx.Rollback()
				return err
			}
		} else {
			res, err := tx.ExecContext(ctx, `DELETE FROM view_history WHERE item_type = ?`, itemType)
			if err != nil {
				_ = tx.Rollback()
				return err
			}
			affected, _ = res.RowsAffected()
			if itemType == "video" {
				_, _ = tx.ExecContext(ctx, `DELETE FROM watch_history WHERE media_id IN (SELECT id FROM media WHERE NOT (height > width AND width > 0))`)
			} else if itemType == "short" {
				_, _ = tx.ExecContext(ctx, `DELETE FROM watch_history WHERE media_id IN (SELECT id FROM media WHERE height > width AND width > 0)`)
			}
		}
		return tx.Commit()
	})
	return affected, err
}

// DeleteHistoryItem removes one unified history entry by ID.
func (s *Service) DeleteHistoryItem(ctx context.Context, id string) error {
	cleanID := strings.TrimSpace(id)
	if cleanID == "" {
		return ErrNotFound
	}
	return database.RetryBusy(ctx, func() error {
		res, err := s.db.SQL.ExecContext(ctx, `DELETE FROM view_history WHERE id = ?`, cleanID)
		if err != nil {
			return err
		}
		rows, _ := res.RowsAffected()
		_, _ = s.db.SQL.ExecContext(ctx, `DELETE FROM watch_history WHERE id = ?`, cleanID)
		if rows == 0 {
			return ErrNotFound
		}
		return nil
	})
}

// ContinueWatching returns incomplete, ready media items ordered by most recently watched.
func (s *Service) ContinueWatching(ctx context.Context, limit int) ([]ContinueWatchingItem, error) {
	if limit <= 0 || limit > 50 {
		limit = 12
	}
	rows, err := s.db.SQL.QueryContext(ctx, `
		SELECT m.id, m.title, m.thumbnail_status, m.thumbnail_version, m.width, m.height,
			p.position_ms, CASE WHEN p.duration_ms > 0 THEN p.duration_ms ELSE m.duration_ms END, p.updated_at
		FROM playback_progress p
		JOIN media m ON m.id = p.media_id
		WHERE m.deleted_at IS NULL
			AND m.media_status = ?
			AND p.completed_at IS NULL
			AND p.position_ms > 0
		ORDER BY p.updated_at DESC
		LIMIT ?`,
		media.StatusReady, limit,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]ContinueWatchingItem, 0)
	for rows.Next() {
		var it ContinueWatchingItem
		var thumbVer int
		var updatedStr string
		if err := rows.Scan(&it.MediaID, &it.Title, &it.ThumbnailStatus, &thumbVer, &it.Width, &it.Height, &it.PositionMs, &it.DurationMs, &updatedStr); err != nil {
			return nil, err
		}
		if it.ThumbnailStatus == media.ThumbReady && thumbVer > 0 {
			it.PosterURL = fmt.Sprintf("/api/v1/media/%s/poster?v=%d", it.MediaID, thumbVer)
		}
		it.UpdatedAt, _ = time.Parse(time.RFC3339Nano, updatedStr)
		out = append(out, it)
	}
	return out, rows.Err()
}

type historyCursor struct {
	EndedAt string `json:"e"`
	ID      string `json:"i"`
}

const unifiedHistoryAliveFilter = `(
	((h.item_type = 'video' OR h.item_type = 'short') AND m.id IS NOT NULL AND m.deleted_at IS NULL)
	OR (h.item_type = 'comic' AND h.superseded = 0 AND c.id IS NOT NULL AND c.deleted_at IS NULL)
	OR (h.item_type = 'image' AND img.id IS NOT NULL AND img.deleted_at IS NULL)
)`

const unifiedHistorySelect = `
SELECT
	h.id, h.item_type, h.item_id,
	CASE
		WHEN (h.item_type = 'video' OR h.item_type = 'short') AND m.title IS NOT NULL AND m.title != '' THEN m.title
		WHEN h.item_type = 'comic' AND c.title IS NOT NULL AND c.title != '' THEN c.title
		WHEN h.item_type = 'image' AND img.title IS NOT NULL AND img.title != '' THEN img.title
		ELSE h.title
	END AS resolved_title,
	CASE
		WHEN (h.item_type = 'video' OR h.item_type = 'short') AND m.thumbnail_status = 'ready' AND (m.thumbnail_version > 0 OR m.external_poster_url != '')
			THEN '/api/v1/media/' || m.id || '/poster?v=' || (CASE WHEN m.thumbnail_version > 0 THEN m.thumbnail_version ELSE 1 END)
		WHEN h.item_type = 'comic' AND c.id IS NOT NULL
			THEN '/api/v1/comics/' || c.id || '/cover'
		WHEN h.item_type = 'image' AND img.id IS NOT NULL
			THEN '/api/v1/images/' || img.id || '/thumb'
		ELSE h.poster_url
	END AS resolved_poster,
	CASE
		WHEN (h.item_type = 'video' OR h.item_type = 'short') AND m.duration_ms > 0 THEN m.duration_ms
		ELSE h.duration_ms
	END AS resolved_duration_ms,
	h.watched_ms,
	CASE
		WHEN h.item_type = 'comic' AND c.last_read_page > 0 THEN c.last_read_page
		ELSE h.last_page
	END AS resolved_last_page,
	CASE
		WHEN h.item_type = 'comic' AND c.id IS NOT NULL THEN (SELECT COUNT(*) FROM comic_pages cp WHERE cp.comic_id = c.id)
		ELSE h.total_pages
	END AS resolved_total_pages,
	h.started_at, h.ended_at
FROM view_history h
LEFT JOIN media m ON (h.item_type = 'video' OR h.item_type = 'short') AND m.id = h.item_id
LEFT JOIN comics c ON h.item_type = 'comic' AND c.id = h.item_id
LEFT JOIN images img ON h.item_type = 'image' AND img.id = h.item_id`

// History returns cursor-paginated unified history ordered newest first.
func (s *Service) History(ctx context.Context, cursor string, limit int) (HistoryPage, error) {
	return s.HistoryFiltered(ctx, cursor, limit, "")
}

// HistoryFiltered returns cursor-paginated unified history filtered by optional itemType.
func (s *Service) HistoryFiltered(ctx context.Context, cursor string, limit int, rawType string) (HistoryPage, error) {
	itemType, err := normalizeHistoryItemType(rawType)
	if err != nil {
		return HistoryPage{}, err
	}
	if limit <= 0 || limit > 100 {
		limit = 24
	}
	where := []string{unifiedHistoryAliveFilter}
	var args []any
	if itemType != "" {
		where = append(where, "h.item_type = ?")
		args = append(args, itemType)
	}
	if strings.TrimSpace(cursor) != "" {
		raw, err := base64.RawURLEncoding.DecodeString(strings.TrimSpace(cursor))
		if err != nil {
			return HistoryPage{}, fmt.Errorf("%w: invalid cursor", ErrInvalidInput)
		}
		var hc historyCursor
		if err := json.Unmarshal(raw, &hc); err != nil || hc.ID == "" {
			return HistoryPage{}, fmt.Errorf("%w: invalid cursor", ErrInvalidInput)
		}
		where = append(where, "(h.ended_at < ? OR (h.ended_at = ? AND h.id < ?))")
		args = append(args, hc.EndedAt, hc.EndedAt, hc.ID)
	}
	args = append(args, limit+1)

	rows, err := s.db.SQL.QueryContext(ctx,
		unifiedHistorySelect+` WHERE `+strings.Join(where, " AND ")+` ORDER BY h.ended_at DESC, h.id DESC LIMIT ?`,
		args...,
	)
	if err != nil {
		return HistoryPage{}, err
	}
	defer rows.Close()

	items := make([]HistoryItem, 0, limit)
	for rows.Next() {
		var it HistoryItem
		var startedStr, endedStr string
		if err := rows.Scan(
			&it.ID, &it.ItemType, &it.ItemID, &it.Title, &it.PosterURL,
			&it.DurationMs, &it.WatchedMs, &it.LastPage, &it.TotalPages,
			&startedStr, &endedStr,
		); err != nil {
			return HistoryPage{}, err
		}
		it.MediaID = it.ItemID
		if it.PosterURL != "" {
			it.ThumbnailStatus = media.ThumbReady
		} else {
			it.ThumbnailStatus = media.ThumbPending
		}
		it.StartedAt, _ = time.Parse(time.RFC3339Nano, startedStr)
		it.EndedAt, _ = time.Parse(time.RFC3339Nano, endedStr)
		items = append(items, it)
	}
	if err := rows.Err(); err != nil {
		return HistoryPage{}, err
	}

	page := HistoryPage{Items: items}
	if len(items) > limit {
		page.HasMore = true
		items = items[:limit]
		page.Items = items
		last := items[len(items)-1]
		b, _ := json.Marshal(historyCursor{EndedAt: last.EndedAt.UTC().Format(time.RFC3339Nano), ID: last.ID})
		page.NextCursor = base64.RawURLEncoding.EncodeToString(b)
	}
	return page, nil
}

// HistoryByPage returns 1-based offset-paginated unified view history ordered newest first.
func (s *Service) HistoryByPage(ctx context.Context, pageNum, limit int) (HistoryPage, error) {
	return s.HistoryByPageFiltered(ctx, pageNum, limit, "")
}

// HistoryByPageFiltered returns 1-based offset-paginated unified view history filtered by optional itemType.
func (s *Service) HistoryByPageFiltered(ctx context.Context, pageNum, limit int, rawType string) (HistoryPage, error) {
	itemType, err := normalizeHistoryItemType(rawType)
	if err != nil {
		return HistoryPage{}, err
	}
	if pageNum < 1 {
		pageNum = 1
	}
	if limit <= 0 || limit > 100 {
		limit = 24
	}

	where := []string{unifiedHistoryAliveFilter}
	var args []any
	if itemType != "" {
		where = append(where, "h.item_type = ?")
		args = append(args, itemType)
	}
	whereSQL := strings.Join(where, " AND ")

	var totalItems int
	if err := s.db.SQL.QueryRowContext(ctx, `
		SELECT COUNT(*)
		FROM view_history h
		LEFT JOIN media m ON (h.item_type = 'video' OR h.item_type = 'short') AND m.id = h.item_id
		LEFT JOIN comics c ON h.item_type = 'comic' AND c.id = h.item_id
		LEFT JOIN images img ON h.item_type = 'image' AND img.id = h.item_id
		WHERE `+whereSQL,
		args...,
	).Scan(&totalItems); err != nil {
		return HistoryPage{}, err
	}

	offset := (pageNum - 1) * limit
	pageArgs := append(append([]any{}, args...), limit, offset)
	rows, err := s.db.SQL.QueryContext(ctx,
		unifiedHistorySelect+` WHERE `+whereSQL+` ORDER BY h.ended_at DESC, h.id DESC LIMIT ? OFFSET ?`,
		pageArgs...,
	)
	if err != nil {
		return HistoryPage{}, err
	}
	defer rows.Close()

	items := make([]HistoryItem, 0, limit)
	for rows.Next() {
		var it HistoryItem
		var startedStr, endedStr string
		if err := rows.Scan(
			&it.ID, &it.ItemType, &it.ItemID, &it.Title, &it.PosterURL,
			&it.DurationMs, &it.WatchedMs, &it.LastPage, &it.TotalPages,
			&startedStr, &endedStr,
		); err != nil {
			return HistoryPage{}, err
		}
		it.MediaID = it.ItemID
		if it.PosterURL != "" {
			it.ThumbnailStatus = media.ThumbReady
		} else {
			it.ThumbnailStatus = media.ThumbPending
		}
		it.StartedAt, _ = time.Parse(time.RFC3339Nano, startedStr)
		it.EndedAt, _ = time.Parse(time.RFC3339Nano, endedStr)
		items = append(items, it)
	}
	if err := rows.Err(); err != nil {
		return HistoryPage{}, err
	}

	totalPages := 0
	if totalItems > 0 {
		totalPages = (totalItems + limit - 1) / limit
	}
	return HistoryPage{
		Items:      items,
		HasMore:    offset+len(items) < totalItems,
		Page:       pageNum,
		Limit:      limit,
		TotalItems: totalItems,
		TotalPages: totalPages,
	}, nil
}

func (s *Service) loadReadyVariants(ctx context.Context, m media.Media) ([]VariantRow, error) {
	rows, err := s.db.SQL.QueryContext(ctx, `
		SELECT id, media_id, variant_key, storage_key, container, video_codec, audio_codec, width, height, bitrate, size_bytes, is_ready
		FROM media_variants
		WHERE media_id = ? AND is_ready = 1
		ORDER BY CASE WHEN variant_key = 'original' THEN 0 ELSE 1 END, created_at ASC`,
		m.ID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []VariantRow
	for rows.Next() {
		var v VariantRow
		var readyInt int
		if err := rows.Scan(&v.ID, &v.MediaID, &v.VariantKey, &v.StorageKey, &v.Container, &v.VideoCodec, &v.AudioCodec, &v.Width, &v.Height, &v.Bitrate, &v.SizeBytes, &readyInt); err != nil {
			return nil, err
		}
		v.IsReady = readyInt == 1
		out = append(out, v)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if len(out) == 0 && m.StorageKey != "" {
		out = append(out, VariantRow{
			MediaID:    m.ID,
			VariantKey: "original",
			StorageKey: m.StorageKey,
			Container:  m.Container,
			VideoCodec: m.VideoCodec,
			AudioCodec: m.AudioCodec,
			Width:      m.Width,
			Height:     m.Height,
			Bitrate:    m.VideoBitrate,
			SizeBytes:  m.SizeBytes,
			IsReady:    true,
		})
	}
	return out, nil
}

func (s *Service) loadProgressSummary(ctx context.Context, mediaID string, defaultDurationMs int64) (ProgressSummary, error) {
	var posMs, durMs int64
	var updatedStr string
	var completedStr sql.NullString
	err := s.db.SQL.QueryRowContext(ctx, `
		SELECT position_ms, duration_ms, updated_at, completed_at
		FROM playback_progress WHERE media_id = ?`, mediaID,
	).Scan(&posMs, &durMs, &updatedStr, &completedStr)
	if errors.Is(err, sql.ErrNoRows) {
		return ProgressSummary{DurationMs: defaultDurationMs}, nil
	}
	if err != nil {
		return ProgressSummary{}, err
	}
	if durMs <= 0 {
		durMs = defaultDurationMs
	}
	var updatedAtPtr, completedAtPtr *time.Time
	if t, perr := time.Parse(time.RFC3339Nano, updatedStr); perr == nil {
		updatedAtPtr = &t
	}
	completed := false
	if completedStr.Valid && completedStr.String != "" {
		completed = true
		if t, perr := time.Parse(time.RFC3339Nano, completedStr.String); perr == nil {
			completedAtPtr = &t
		}
	}
	return ProgressSummary{
		PositionMs:   posMs,
		DurationMs:   durMs,
		Completed:    completed,
		ShouldResume: posMs > 0 && !completed,
		CompletedAt:  completedAtPtr,
		UpdatedAt:    updatedAtPtr,
	}, nil
}

func (s *Service) markMissingFile(ctx context.Context, mediaID string) {
	nowStr := s.nowFunc().Format(time.RFC3339Nano)
	_ = database.RetryBusy(ctx, func() error {
		_, err := s.db.SQL.ExecContext(ctx,
			`UPDATE media SET media_status = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL`,
			media.StatusMissingFile, nowStr, mediaID,
		)
		return err
	})
}
