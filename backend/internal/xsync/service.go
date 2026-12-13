package xsync

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"path"
	"regexp"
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
	JobStatusQueued              = "queued"
	JobStatusRunning             = "running"
	JobStatusCompleted           = "completed"
	JobStatusCompletedWithErrors = "completed_with_errors"
	JobStatusCancelled           = "cancelled"
	JobStatusFailed              = "failed"

	SourceBookmarks = "bookmarks"
	SourceLikes     = "likes"
	SourceBoth      = "both"
	SourceImport    = "import"

	streamBufSize = 32 * 1024
)

var (
	ErrNotConfigured   = errors.New("X OAuth client_id is not configured")
	ErrNotConnected    = errors.New("X account is not connected")
	ErrInvalidInput    = errors.New("invalid X integration input")
	ErrJobNotFound     = errors.New("X sync job not found")
	ErrInvalidOAuth    = errors.New("invalid or expired X OAuth state")
	ErrSessionExpired  = errors.New("phiên đăng nhập X chưa cấu hình hoặc đã hết hạn")
	ErrCatalogNotFound = errors.New("không tìm thấy mục X trong danh sách đã quét")
	reTweetURL         = regexp.MustCompile(`https?://(?:www\.)?(?:x\.com|twitter\.com|fxtwitter\.com|vxtwitter\.com)/(?:[A-Za-z0-9_]+|i/web)/status/(\d+)`)
	reDigitsOnly       = regexp.MustCompile(`^\d{5,25}$`)
)

// Options configures endpoints and HTTP client for X API v2, GraphQL session scan, and public resolvers.
type Options struct {
	AuthorizeURL   string
	TokenURL       string
	APIBaseURL     string
	SyndicationURL string
	WebBaseURL     string
	VerifyCredsURL string
	GraphQLBaseURL string
	HTTPClient     *http.Client
	DownloadClient *http.Client
}

// ConnectionStatus is the safe public view of the persisted X connection (never exposes raw secrets/tokens).
type ConnectionStatus struct {
	Connected               bool       `json:"connected"`
	Configured              bool       `json:"configured"`
	HasClientSecret         bool       `json:"has_client_secret"`
	HasSessionCookie        bool       `json:"has_session_cookie"`
	SessionValid            bool       `json:"session_valid"`
	SessionCheckedAt        *time.Time `json:"session_checked_at,omitempty"`
	AccountHandle           string     `json:"account_handle,omitempty"`
	AccountName             string     `json:"account_name,omitempty"`
	XUserID                 string     `json:"x_user_id,omitempty"`
	ClientID                string     `json:"client_id,omitempty"`
	RedirectURI             string     `json:"redirect_uri,omitempty"`
	AutoSyncEnabled         bool       `json:"auto_sync_enabled"`
	SyncBookmarks           bool       `json:"sync_bookmarks"`
	SyncLikes               bool       `json:"sync_likes"`
	SyncIntervalMinutes     int        `json:"sync_interval_minutes"`
	GroupMultiPhotosAsComic bool       `json:"group_multi_photos_as_comic"`
	LastSyncedAt            *time.Time `json:"last_synced_at,omitempty"`
	LastError               string     `json:"last_error,omitempty"`
	CatalogVideos           int        `json:"catalog_videos"`
	CatalogPhotos           int        `json:"catalog_photos"`
	CatalogLongVideos       int        `json:"catalog_long_videos"`
	CatalogTotal            int        `json:"catalog_total"`
}

// ConfigInput updates X OAuth & sync preferences.
type ConfigInput struct {
	ClientID                *string `json:"client_id"`
	ClientSecret            *string `json:"client_secret"`
	RedirectURI             *string `json:"redirect_uri"`
	AutoSyncEnabled         *bool   `json:"auto_sync_enabled"`
	SyncBookmarks           *bool   `json:"sync_bookmarks"`
	SyncLikes               *bool   `json:"sync_likes"`
	SyncIntervalMinutes     *int    `json:"sync_interval_minutes"`
	GroupMultiPhotosAsComic *bool   `json:"group_multi_photos_as_comic"`
}

// JobStats summarizes active and failed X background jobs.
type JobStats struct {
	Queued  int `json:"queued"`
	Running int `json:"running"`
	Failed  int `json:"failed"`
	Total   int `json:"total"`
}

// SyncJob represents a background X bookmark/like/URL sync execution.
type SyncJob struct {
	ID            string     `json:"id"`
	Source        string     `json:"source"`
	Status        string     `json:"status"`
	TotalItems    int        `json:"total_items"`
	ImportedItems int        `json:"imported_items"`
	SkippedItems  int        `json:"skipped_items"`
	FailedItems   int        `json:"failed_items"`
	CurrentItem   string     `json:"current_item,omitempty"`
	ErrorMessage  string     `json:"error_message,omitempty"`
	CreatedAt     time.Time  `json:"created_at"`
	UpdatedAt     time.Time  `json:"updated_at"`
	FinishedAt    *time.Time `json:"finished_at,omitempty"`
}

// ImportedItem records a media item imported from X.
type ImportedItem struct {
	ID           string    `json:"id"`
	TweetID      string    `json:"tweet_id"`
	MediaKey     string    `json:"media_key"`
	Source       string    `json:"source"`
	AuthorHandle string    `json:"author_handle,omitempty"`
	TweetText    string    `json:"tweet_text,omitempty"`
	MediaType    string    `json:"media_type"`
	TargetID     string    `json:"target_id,omitempty"`
	Status       string    `json:"status"`
	ErrorMessage string    `json:"error_message,omitempty"`
	CreatedAt    time.Time `json:"created_at"`
}

// ImportRequest submits direct X post URLs or exported bookmarks/likes JSON for download.
type ImportRequest struct {
	URLs    []string `json:"urls"`
	RawJSON string   `json:"raw_json"`
	Source  string   `json:"source"`
}

type pendingOAuth struct {
	Verifier    string
	RedirectURI string
	ExpiresAt   time.Time
}

type queuedImportJob struct {
	JobID   string
	TweetIDs []string
	Direct  []resolvedTweetMedia
	Source  string
}

type resolvedTweetMedia struct {
	TweetID      string
	MediaKey     string
	AuthorHandle string
	TweetText    string
	MediaType    string // "video", "animated_gif", "photo"
	DownloadURL  string
	FilenameHint string
}

// Service handles X OAuth 2.0 PKCE, bookmark/like fetching, URL/JSON import, and auto-syncing into MediaVault.
type Service struct {
	db         *database.DB
	storage    *storage.Manager
	comics     *comics.Repository
	images     *images.Repository
	opts       Options
	logger     *slog.Logger
	nowFunc    func() time.Time
	onFinalize func(ctx context.Context, mediaID string)

	wakeCh chan struct{}
	wg     sync.WaitGroup
	cancel context.CancelFunc

	mu                   sync.Mutex
	oauthStates          map[string]pendingOAuth
	manualQueue          map[string]queuedImportJob
	scanQueue            map[string]ScanRequest
	catalogDownloadQueue map[string]CatalogDownloadRequest
	activeJobID          string
	activeCanc           context.CancelFunc
}

// NewService constructs an X sync Service.
func NewService(
	db *database.DB,
	store *storage.Manager,
	comicRepo *comics.Repository,
	imageRepo *images.Repository,
	opts Options,
	logger *slog.Logger,
) *Service {
	if strings.TrimSpace(opts.AuthorizeURL) == "" {
		opts.AuthorizeURL = "https://x.com/i/oauth2/authorize"
	}
	if strings.TrimSpace(opts.TokenURL) == "" {
		opts.TokenURL = "https://api.x.com/2/oauth2/token"
	}
	if strings.TrimSpace(opts.APIBaseURL) == "" {
		opts.APIBaseURL = "https://api.x.com/2"
	}
	if strings.TrimSpace(opts.SyndicationURL) == "" {
		opts.SyndicationURL = "https://cdn.syndication.twimg.com/tweet-result"
	}
	if strings.TrimSpace(opts.WebBaseURL) == "" {
		opts.WebBaseURL = "https://x.com"
	}
	if strings.TrimSpace(opts.VerifyCredsURL) == "" {
		opts.VerifyCredsURL = "https://x.com/i/api/1.1/account/verify_credentials.json?skip_status=true&include_email=false"
	}
	if strings.TrimSpace(opts.GraphQLBaseURL) == "" {
		opts.GraphQLBaseURL = "https://x.com/i/api/graphql"
	}
	if opts.HTTPClient == nil {
		opts.HTTPClient = &http.Client{Timeout: 60 * time.Second}
	}
	if opts.DownloadClient == nil {
		opts.DownloadClient = &http.Client{Timeout: 90 * time.Second}
	}
	if logger == nil {
		logger = slog.New(slog.NewJSONHandler(io.Discard, nil))
	}
	return &Service{
		db:                   db,
		storage:              store,
		comics:               comicRepo,
		images:               imageRepo,
		opts:                 opts,
		logger:               logger,
		nowFunc:              func() time.Time { return time.Now().UTC() },
		wakeCh:               make(chan struct{}, 1),
		oauthStates:          make(map[string]pendingOAuth),
		manualQueue:          make(map[string]queuedImportJob),
		scanQueue:            make(map[string]ScanRequest),
		catalogDownloadQueue: make(map[string]CatalogDownloadRequest),
	}
}

// SetOnFinalize registers a callback invoked after a downloaded X video is added to media.
func (s *Service) SetOnFinalize(fn func(ctx context.Context, mediaID string)) {
	s.onFinalize = fn
}

// Start reconciles interrupted jobs and starts the X background sync worker.
func (s *Service) Start(ctx context.Context) error {
	nowStr := s.nowFunc().Format(time.RFC3339Nano)
	_ = database.RetryBusy(ctx, func() error {
		_, err := s.db.SQL.ExecContext(ctx, `
			UPDATE x_sync_jobs
			SET status = ?, error_message = 'Gián đoạn do khởi động lại máy chủ', updated_at = ?, finished_at = ?
			WHERE status IN (?, ?)`,
			JobStatusFailed, nowStr, nowStr, JobStatusQueued, JobStatusRunning,
		)
		return err
	})

	workerCtx, cancel := context.WithCancel(ctx)
	s.cancel = cancel
	s.wg.Add(1)
	go s.runLoop(workerCtx)
	s.signal()
	return nil
}

// Stop halts the X sync worker cleanly.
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

type connectionRow struct {
	AccountHandle           string
	AccountName             string
	XUserID                 string
	ClientID                string
	ClientSecret            string
	RedirectURI             string
	AccessToken             string
	RefreshToken            string
	TokenExpiresAt          string
	AuthToken               string
	CT0                     string
	SessionValid            bool
	SessionCheckedAt        *time.Time
	BookmarksQueryID        string
	LikesQueryID            string
	AutoSyncEnabled         bool
	SyncBookmarks           bool
	SyncLikes               bool
	SyncIntervalMinutes     int
	GroupMultiPhotosAsComic bool
	LastSyncedAt            *time.Time
	LastError               string
}

func (s *Service) loadConnection(ctx context.Context) (connectionRow, bool, error) {
	var row connectionRow
	var autoInt, bmInt, likeInt, grpInt, sessValidInt int
	var lastSyncStr, sessCheckedStr sql.NullString
	err := s.db.SQL.QueryRowContext(ctx, `
		SELECT account_handle, account_name, x_user_id, client_id, client_secret, redirect_uri,
		       access_token, refresh_token, token_expires_at,
		       auth_token, ct0, session_valid, session_checked_at,
		       bookmarks_query_id, likes_query_id,
		       auto_sync_enabled, sync_bookmarks,
		       sync_likes, sync_interval_minutes, group_multi_photos_as_comic, last_synced_at, last_error
		FROM x_connections WHERE id = 1`,
	).Scan(
		&row.AccountHandle, &row.AccountName, &row.XUserID, &row.ClientID, &row.ClientSecret, &row.RedirectURI,
		&row.AccessToken, &row.RefreshToken, &row.TokenExpiresAt,
		&row.AuthToken, &row.CT0, &sessValidInt, &sessCheckedStr,
		&row.BookmarksQueryID, &row.LikesQueryID,
		&autoInt, &bmInt,
		&likeInt, &row.SyncIntervalMinutes, &grpInt, &lastSyncStr, &row.LastError,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return connectionRow{
			SyncBookmarks:       true,
			SyncLikes:           true,
			SyncIntervalMinutes: 60,
		}, false, nil
	}
	if err != nil {
		return connectionRow{}, false, err
	}
	row.SessionValid = sessValidInt != 0
	row.AutoSyncEnabled = autoInt != 0
	row.SyncBookmarks = bmInt != 0
	row.SyncLikes = likeInt != 0
	row.GroupMultiPhotosAsComic = grpInt != 0
	if row.SyncIntervalMinutes <= 0 {
		row.SyncIntervalMinutes = 60
	}
	if sessCheckedStr.Valid && sessCheckedStr.String != "" {
		if t, perr := time.Parse(time.RFC3339Nano, sessCheckedStr.String); perr == nil {
			row.SessionCheckedAt = &t
		}
	}
	if lastSyncStr.Valid && lastSyncStr.String != "" {
		if t, perr := time.Parse(time.RFC3339Nano, lastSyncStr.String); perr == nil {
			row.LastSyncedAt = &t
		}
	}
	return row, true, nil
}

// GetStatus returns the safe X connection status, catalog summary, recent sync jobs, and recent imported items.
func (s *Service) GetStatus(ctx context.Context) (ConnectionStatus, []SyncJob, []ImportedItem, error) {
	conn, _, err := s.loadConnection(ctx)
	if err != nil {
		return ConnectionStatus{}, nil, nil, err
	}
	counts, _ := s.loadCatalogCounts(ctx)
	st := ConnectionStatus{
		Connected:               conn.AccessToken != "" && conn.XUserID != "",
		Configured:              conn.ClientID != "",
		HasClientSecret:         conn.ClientSecret != "",
		HasSessionCookie:        conn.AuthToken != "" && conn.CT0 != "",
		SessionValid:            conn.SessionValid,
		SessionCheckedAt:        conn.SessionCheckedAt,
		AccountHandle:           conn.AccountHandle,
		AccountName:             conn.AccountName,
		XUserID:                 conn.XUserID,
		ClientID:                conn.ClientID,
		RedirectURI:             conn.RedirectURI,
		AutoSyncEnabled:         conn.AutoSyncEnabled,
		SyncBookmarks:           conn.SyncBookmarks,
		SyncLikes:               conn.SyncLikes,
		SyncIntervalMinutes:     conn.SyncIntervalMinutes,
		GroupMultiPhotosAsComic: conn.GroupMultiPhotosAsComic,
		LastSyncedAt:            conn.LastSyncedAt,
		LastError:               conn.LastError,
		CatalogVideos:           counts.Videos,
		CatalogPhotos:           counts.Photos,
		CatalogLongVideos:       counts.LongVideos,
		CatalogTotal:            counts.Total,
	}
	jobsList, err := s.ListJobs(ctx, 15)
	if err != nil {
		return ConnectionStatus{}, nil, nil, err
	}
	itemsList, err := s.ListImportedItems(ctx, 30)
	if err != nil {
		return ConnectionStatus{}, nil, nil, err
	}
	return st, jobsList, itemsList, nil
}

// UpdateConfig persists X OAuth client settings and sync preferences.
func (s *Service) UpdateConfig(ctx context.Context, in ConfigInput) (ConnectionStatus, error) {
	cur, _, err := s.loadConnection(ctx)
	if err != nil {
		return ConnectionStatus{}, err
	}
	if in.ClientID != nil {
		cur.ClientID = strings.TrimSpace(*in.ClientID)
	}
	if in.ClientSecret != nil && strings.TrimSpace(*in.ClientSecret) != "" {
		cur.ClientSecret = strings.TrimSpace(*in.ClientSecret)
	}
	if in.RedirectURI != nil {
		cur.RedirectURI = strings.TrimSpace(*in.RedirectURI)
	}
	if in.AutoSyncEnabled != nil {
		cur.AutoSyncEnabled = *in.AutoSyncEnabled
	}
	if in.SyncBookmarks != nil {
		cur.SyncBookmarks = *in.SyncBookmarks
	}
	if in.SyncLikes != nil {
		cur.SyncLikes = *in.SyncLikes
	}
	if in.SyncIntervalMinutes != nil {
		v := *in.SyncIntervalMinutes
		if v != 15 && v != 30 && v != 60 && v != 180 && v != 360 && v != 1440 {
			return ConnectionStatus{}, fmt.Errorf("%w: sync_interval_minutes must be 15, 30, 60, 180, 360, or 1440", ErrInvalidInput)
		}
		cur.SyncIntervalMinutes = v
	}
	if in.GroupMultiPhotosAsComic != nil {
		cur.GroupMultiPhotosAsComic = *in.GroupMultiPhotosAsComic
	}

	nowStr := s.nowFunc().Format(time.RFC3339Nano)
	err = database.RetryBusy(ctx, func() error {
		_, err := s.db.SQL.ExecContext(ctx, `
			INSERT INTO x_connections (
				id, account_handle, account_name, x_user_id, client_id, client_secret, redirect_uri,
				access_token, refresh_token, token_expires_at, auto_sync_enabled, sync_bookmarks,
				sync_likes, sync_interval_minutes, group_multi_photos_as_comic, last_error, created_at, updated_at
			) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(id) DO UPDATE SET
				client_id = excluded.client_id,
				client_secret = excluded.client_secret,
				redirect_uri = excluded.redirect_uri,
				auto_sync_enabled = excluded.auto_sync_enabled,
				sync_bookmarks = excluded.sync_bookmarks,
				sync_likes = excluded.sync_likes,
				sync_interval_minutes = excluded.sync_interval_minutes,
				group_multi_photos_as_comic = excluded.group_multi_photos_as_comic,
				updated_at = excluded.updated_at`,
			cur.AccountHandle, cur.AccountName, cur.XUserID, cur.ClientID, cur.ClientSecret, cur.RedirectURI,
			cur.AccessToken, cur.RefreshToken, cur.TokenExpiresAt,
			boolToInt(cur.AutoSyncEnabled), boolToInt(cur.SyncBookmarks), boolToInt(cur.SyncLikes),
			cur.SyncIntervalMinutes, boolToInt(cur.GroupMultiPhotosAsComic), cur.LastError, nowStr, nowStr,
		)
		return err
	})
	if err != nil {
		return ConnectionStatus{}, err
	}
	st, _, _, err := s.GetStatus(ctx)
	return st, err
}

// StartOAuth begins an OAuth 2.0 PKCE flow and returns the X authorization URL + state.
func (s *Service) StartOAuth(ctx context.Context, fallbackRedirectURI string) (authorizeURL string, state string, err error) {
	conn, _, err := s.loadConnection(ctx)
	if err != nil {
		return "", "", err
	}
	if conn.ClientID == "" {
		return "", "", ErrNotConfigured
	}
	redirectURI := conn.RedirectURI
	if redirectURI == "" {
		redirectURI = strings.TrimSpace(fallbackRedirectURI)
	}
	if redirectURI == "" {
		return "", "", fmt.Errorf("%w: redirect_uri is required", ErrInvalidInput)
	}

	verifier := randomURLToken(48)
	state = randomURLToken(24)
	sum := sha256.Sum256([]byte(verifier))
	challenge := base64.RawURLEncoding.EncodeToString(sum[:])

	s.mu.Lock()
	now := s.nowFunc()
	for k, v := range s.oauthStates {
		if now.After(v.ExpiresAt) {
			delete(s.oauthStates, k)
		}
	}
	s.oauthStates[state] = pendingOAuth{
		Verifier:    verifier,
		RedirectURI: redirectURI,
		ExpiresAt:   now.Add(15 * time.Minute),
	}
	s.mu.Unlock()

	u, err := url.Parse(s.opts.AuthorizeURL)
	if err != nil {
		return "", "", err
	}
	q := u.Query()
	q.Set("response_type", "code")
	q.Set("client_id", conn.ClientID)
	q.Set("redirect_uri", redirectURI)
	q.Set("scope", "tweet.read users.read bookmark.read like.read offline.access")
	q.Set("state", state)
	q.Set("code_challenge", challenge)
	q.Set("code_challenge_method", "S256")
	u.RawQuery = q.Encode()
	return u.String(), state, nil
}

// CompleteOAuth exchanges the authorization code for tokens and loads the user's X profile.
func (s *Service) CompleteOAuth(ctx context.Context, state, code string) (ConnectionStatus, error) {
	s.mu.Lock()
	pending, ok := s.oauthStates[strings.TrimSpace(state)]
	if ok {
		delete(s.oauthStates, strings.TrimSpace(state))
	}
	s.mu.Unlock()
	if !ok || s.nowFunc().After(pending.ExpiresAt) || strings.TrimSpace(code) == "" {
		return ConnectionStatus{}, ErrInvalidOAuth
	}

	conn, _, err := s.loadConnection(ctx)
	if err != nil {
		return ConnectionStatus{}, err
	}
	if conn.ClientID == "" {
		return ConnectionStatus{}, ErrNotConfigured
	}

	form := url.Values{}
	form.Set("code", strings.TrimSpace(code))
	form.Set("grant_type", "authorization_code")
	form.Set("client_id", conn.ClientID)
	form.Set("redirect_uri", pending.RedirectURI)
	form.Set("code_verifier", pending.Verifier)

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, s.opts.TokenURL, strings.NewReader(form.Encode()))
	if err != nil {
		return ConnectionStatus{}, err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	if conn.ClientSecret != "" {
		req.SetBasicAuth(conn.ClientID, conn.ClientSecret)
	}

	resp, err := s.opts.HTTPClient.Do(req)
	if err != nil {
		return ConnectionStatus{}, fmt.Errorf("x token request: %w", err)
	}
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 512*1024))
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return ConnectionStatus{}, fmt.Errorf("X OAuth token exchange failed (HTTP %d): %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}

	var tok struct {
		AccessToken  string `json:"access_token"`
		RefreshToken string `json:"refresh_token"`
		ExpiresIn    int    `json:"expires_in"`
	}
	if err := json.Unmarshal(body, &tok); err != nil || tok.AccessToken == "" {
		return ConnectionStatus{}, errors.New("X OAuth token response missing access_token")
	}

	userID, handle, name, err := s.fetchCurrentUser(ctx, tok.AccessToken)
	if err != nil {
		return ConnectionStatus{}, err
	}

	expStr := ""
	if tok.ExpiresIn > 0 {
		expStr = s.nowFunc().Add(time.Duration(tok.ExpiresIn) * time.Second).Format(time.RFC3339Nano)
	}
	nowStr := s.nowFunc().Format(time.RFC3339Nano)

	err = database.RetryBusy(ctx, func() error {
		_, err := s.db.SQL.ExecContext(ctx, `
			UPDATE x_connections
			SET account_handle = ?, account_name = ?, x_user_id = ?,
			    access_token = ?, refresh_token = ?, token_expires_at = ?,
			    last_error = '', updated_at = ?
			WHERE id = 1`,
			handle, name, userID, tok.AccessToken, tok.RefreshToken, expStr, nowStr,
		)
		return err
	})
	if err != nil {
		return ConnectionStatus{}, err
	}
	st, _, _, err := s.GetStatus(ctx)
	return st, err
}

// Disconnect clears stored X OAuth tokens, session cookies, and account identity.
func (s *Service) Disconnect(ctx context.Context) error {
	nowStr := s.nowFunc().Format(time.RFC3339Nano)
	return database.RetryBusy(ctx, func() error {
		_, err := s.db.SQL.ExecContext(ctx, `
			UPDATE x_connections
			SET account_handle = '', account_name = '', x_user_id = '',
			    access_token = '', refresh_token = '', token_expires_at = '',
			    auth_token = '', ct0 = '', session_valid = 0, session_checked_at = NULL,
			    auto_sync_enabled = 0, last_error = '', updated_at = ?
			WHERE id = 1`, nowStr,
		)
		return err
	})
}

// TriggerSync enqueues an X bookmarks/likes sync job using the connected X account.
func (s *Service) TriggerSync(ctx context.Context, source string) (SyncJob, error) {
	conn, _, err := s.loadConnection(ctx)
	if err != nil {
		return SyncJob{}, err
	}
	if conn.AccessToken == "" || conn.XUserID == "" {
		return SyncJob{}, ErrNotConnected
	}
	src := strings.ToLower(strings.TrimSpace(source))
	if src == "" {
		src = SourceBoth
	}
	switch src {
	case SourceBookmarks, SourceLikes, SourceBoth:
	default:
		return SyncJob{}, fmt.Errorf("%w: source must be bookmarks, likes, or both", ErrInvalidInput)
	}

	return s.createJob(ctx, src)
}

// QueueDirectImport parses direct X post URLs or exported JSON and queues a background download job.
func (s *Service) QueueDirectImport(ctx context.Context, req ImportRequest) (SyncJob, error) {
	tweetIDs, directMedia := parseImportInput(req.URLs, req.RawJSON)
	if len(tweetIDs) == 0 && len(directMedia) == 0 {
		return SyncJob{}, fmt.Errorf("%w: không tìm thấy liên kết bài X hoặc dữ liệu JSON hợp lệ", ErrInvalidInput)
	}
	src := strings.ToLower(strings.TrimSpace(req.Source))
	if src == "" {
		src = SourceImport
	}

	job, err := s.createJob(ctx, src)
	if err != nil {
		return SyncJob{}, err
	}

	s.mu.Lock()
	s.manualQueue[job.ID] = queuedImportJob{
		JobID:    job.ID,
		TweetIDs: tweetIDs,
		Direct:   directMedia,
		Source:   src,
	}
	s.mu.Unlock()
	s.signal()
	return job, nil
}

// CancelJob stops a queued or running X sync job.
func (s *Service) CancelJob(ctx context.Context, jobID string) (SyncJob, error) {
	if !storage.IsValidOpaqueID(jobID) {
		return SyncJob{}, ErrJobNotFound
	}
	s.mu.Lock()
	if s.activeJobID == jobID && s.activeCanc != nil {
		s.activeCanc()
	}
	delete(s.manualQueue, jobID)
	delete(s.scanQueue, jobID)
	delete(s.catalogDownloadQueue, jobID)
	s.mu.Unlock()

	nowStr := s.nowFunc().Format(time.RFC3339Nano)
	_ = database.RetryBusy(ctx, func() error {
		_, err := s.db.SQL.ExecContext(ctx, `
			UPDATE x_sync_jobs
			SET status = ?, current_item = '', updated_at = ?, finished_at = ?
			WHERE id = ? AND status IN (?, ?)`,
			JobStatusCancelled, nowStr, nowStr, jobID, JobStatusQueued, JobStatusRunning,
		)
		return err
	})
	return s.GetJob(ctx, jobID)
}

func (s *Service) createJob(ctx context.Context, source string) (SyncJob, error) {
	jobID, err := storage.NewOpaqueID()
	if err != nil {
		return SyncJob{}, err
	}
	now := s.nowFunc()
	nowStr := now.Format(time.RFC3339Nano)
	job := SyncJob{
		ID:        jobID,
		Source:    source,
		Status:    JobStatusQueued,
		CreatedAt: now,
		UpdatedAt: now,
	}
	if err := database.RetryBusy(ctx, func() error {
		_, err := s.db.SQL.ExecContext(ctx, `
			INSERT INTO x_sync_jobs (id, source, status, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?)`,
			job.ID, job.Source, job.Status, nowStr, nowStr,
		)
		return err
	}); err != nil {
		return SyncJob{}, err
	}
	s.signal()
	return job, nil
}

// GetJob loads a single X sync job by ID.
func (s *Service) GetJob(ctx context.Context, id string) (SyncJob, error) {
	row := s.db.SQL.QueryRowContext(ctx, `
		SELECT id, source, status, total_items, imported_items, skipped_items, failed_items,
		       current_item, error_message, created_at, updated_at, finished_at
		FROM x_sync_jobs WHERE id = ?`, id,
	)
	j, err := scanSyncJob(row)
	if errors.Is(err, sql.ErrNoRows) {
		return SyncJob{}, ErrJobNotFound
	}
	return j, err
}

// ListJobs lists recent X sync jobs newest first.
func (s *Service) ListJobs(ctx context.Context, limit int) ([]SyncJob, error) {
	return s.ListJobsFiltered(ctx, limit, "")
}

// GetJobStats counts X jobs by status.
func (s *Service) GetJobStats(ctx context.Context) (JobStats, error) {
	var st JobStats
	err := s.db.SQL.QueryRowContext(ctx, `
		SELECT
			COALESCE(SUM(CASE WHEN status = 'queued' THEN 1 ELSE 0 END), 0),
			COALESCE(SUM(CASE WHEN status = 'running' THEN 1 ELSE 0 END), 0),
			COALESCE(SUM(CASE WHEN status IN ('failed', 'completed_with_errors') THEN 1 ELSE 0 END), 0),
			COUNT(*)
		FROM x_sync_jobs`,
	).Scan(&st.Queued, &st.Running, &st.Failed, &st.Total)
	return st, err
}

// ListJobsFiltered lists recent X sync jobs newest first with optional admin status filter.
func (s *Service) ListJobsFiltered(ctx context.Context, limit int, statusFilter string) ([]SyncJob, error) {
	if limit <= 0 || limit > 100 {
		limit = 20
	}
	var whereSQL string
	var args []any
	switch strings.ToLower(strings.TrimSpace(statusFilter)) {
	case "":
	case "queued":
		whereSQL = " WHERE status = 'queued'"
	case "running":
		whereSQL = " WHERE status = 'running'"
	case "completed":
		whereSQL = " WHERE status IN ('completed', 'completed_with_errors')"
	case "failed":
		whereSQL = " WHERE status IN ('failed', 'cancelled')"
	default:
		whereSQL = " WHERE status = ?"
		args = append(args, strings.TrimSpace(statusFilter))
	}
	args = append(args, limit)
	rows, err := s.db.SQL.QueryContext(ctx, `
		SELECT id, source, status, total_items, imported_items, skipped_items, failed_items,
		       current_item, error_message, created_at, updated_at, finished_at
		FROM x_sync_jobs`+whereSQL+` ORDER BY created_at DESC LIMIT ?`, args...,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]SyncJob, 0)
	for rows.Next() {
		j, err := scanSyncJob(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, j)
	}
	return out, rows.Err()
}

// ClearFinishedJobs removes finished, failed, and cancelled X sync jobs.
func (s *Service) ClearFinishedJobs(ctx context.Context) (int64, error) {
	var deleted int64
	err := database.RetryBusy(ctx, func() error {
		res, err := s.db.SQL.ExecContext(ctx, `
			DELETE FROM x_sync_jobs
			WHERE status IN (?, ?, ?, ?)`,
			JobStatusCompleted, JobStatusCompletedWithErrors, JobStatusFailed, JobStatusCancelled,
		)
		if err != nil {
			return err
		}
		rows, _ := res.RowsAffected()
		deleted = rows
		return nil
	})
	return deleted, err
}

// ListImportedItems lists recent X imported media items newest first.
func (s *Service) ListImportedItems(ctx context.Context, limit int) ([]ImportedItem, error) {
	if limit <= 0 || limit > 100 {
		limit = 30
	}
	rows, err := s.db.SQL.QueryContext(ctx, `
		SELECT id, tweet_id, media_key, source, author_handle, tweet_text,
		       media_type, target_id, status, error_message, created_at
		FROM x_imported_items ORDER BY created_at DESC LIMIT ?`, limit,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]ImportedItem, 0)
	for rows.Next() {
		var it ImportedItem
		var cStr string
		if err := rows.Scan(
			&it.ID, &it.TweetID, &it.MediaKey, &it.Source, &it.AuthorHandle, &it.TweetText,
			&it.MediaType, &it.TargetID, &it.Status, &it.ErrorMessage, &cStr,
		); err != nil {
			return nil, err
		}
		it.CreatedAt, _ = time.Parse(time.RFC3339Nano, cStr)
		out = append(out, it)
	}
	return out, rows.Err()
}

func (s *Service) runLoop(ctx context.Context) {
	defer s.wg.Done()
	ticker := time.NewTicker(15 * time.Second)
	defer ticker.Stop()

	for {
		if ctx.Err() != nil {
			return
		}
		processed, err := s.processNextJob(ctx)
		if err != nil && ctx.Err() == nil && s.logger != nil {
			s.logger.Warn("x sync worker error", slog.String("error", err.Error()))
		}
		if processed {
			continue
		}
		s.maybeEnqueueAutoSync(ctx)
		select {
		case <-ctx.Done():
			return
		case <-s.wakeCh:
		case <-ticker.C:
		}
	}
}

func (s *Service) maybeEnqueueAutoSync(ctx context.Context) {
	conn, ok, err := s.loadConnection(ctx)
	if err != nil || !ok || !conn.AutoSyncEnabled || conn.AccessToken == "" || conn.XUserID == "" {
		return
	}
	interval := time.Duration(conn.SyncIntervalMinutes) * time.Minute
	if conn.LastSyncedAt != nil && s.nowFunc().Sub(*conn.LastSyncedAt) < interval {
		return
	}
	var activeCount int
	if err := s.db.SQL.QueryRowContext(ctx, `SELECT COUNT(*) FROM x_sync_jobs WHERE status IN (?, ?)`, JobStatusQueued, JobStatusRunning).Scan(&activeCount); err != nil || activeCount > 0 {
		return
	}
	src := SourceBoth
	if conn.SyncBookmarks && !conn.SyncLikes {
		src = SourceBookmarks
	} else if !conn.SyncBookmarks && conn.SyncLikes {
		src = SourceLikes
	} else if !conn.SyncBookmarks && !conn.SyncLikes {
		return
	}
	_, _ = s.createJob(ctx, src)
}

func (s *Service) processNextJob(ctx context.Context) (bool, error) {
	var jobID, source string
	err := s.db.SQL.QueryRowContext(ctx, `
		SELECT id, source FROM x_sync_jobs
		WHERE status = ?
		ORDER BY created_at ASC LIMIT 1`, JobStatusQueued,
	).Scan(&jobID, &source)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}

	jobCtx, jobCancel := context.WithCancel(ctx)
	s.mu.Lock()
	s.activeJobID = jobID
	s.activeCanc = jobCancel
	manual, hasManual := s.manualQueue[jobID]
	delete(s.manualQueue, jobID)
	scanReq, hasScan := s.scanQueue[jobID]
	delete(s.scanQueue, jobID)
	dlReq, hasCatalogDL := s.catalogDownloadQueue[jobID]
	delete(s.catalogDownloadQueue, jobID)
	s.mu.Unlock()

	defer func() {
		jobCancel()
		s.mu.Lock()
		if s.activeJobID == jobID {
			s.activeJobID = ""
			s.activeCanc = nil
		}
		s.mu.Unlock()
	}()

	if hasScan {
		s.executeSessionScanJob(jobCtx, ctx, jobID, scanReq)
		return true, nil
	}
	if hasCatalogDL {
		s.executeCatalogDownloadJob(jobCtx, ctx, jobID, dlReq)
		return true, nil
	}

	s.updateJobProgress(ctx, jobID, JobStatusRunning, 0, 0, 0, 0, "Đang lấy danh sách bài viết từ X...", "")

	var mediaList []resolvedTweetMedia
	var resolveErr error
	conn, _, _ := s.loadConnection(ctx)

	if hasManual {
		mediaList = append(mediaList, manual.Direct...)
		for _, tid := range manual.TweetIDs {
			if jobCtx.Err() != nil {
				return true, nil
			}
			fetched, ferr := s.resolveTweetViaSyndication(jobCtx, tid)
			if ferr != nil && s.logger != nil {
				s.logger.Warn("x syndication resolve failed", slog.String("tweet_id", tid), slog.String("error", ferr.Error()))
				continue
			}
			mediaList = append(mediaList, fetched...)
		}
		if len(mediaList) == 0 {
			resolveErr = errors.New("không trích xuất được video hay hình ảnh nào từ các bài X đã nhập")
		}
	} else {
		token, err := s.ensureValidToken(jobCtx, conn)
		if err != nil {
			resolveErr = err
		} else {
			if (source == SourceBookmarks || source == SourceBoth) && conn.SyncBookmarks {
				bm, berr := s.fetchUserTimelineMedia(jobCtx, token, conn.XUserID, "bookmarks")
				if berr != nil {
					resolveErr = berr
				} else {
					mediaList = append(mediaList, bm...)
				}
			}
			if resolveErr == nil && (source == SourceLikes || source == SourceBoth) && conn.SyncLikes {
				lk, lerr := s.fetchUserTimelineMedia(jobCtx, token, conn.XUserID, "liked_tweets")
				if lerr != nil {
					resolveErr = lerr
				} else {
					mediaList = append(mediaList, lk...)
				}
			}
		}
	}

	if resolveErr != nil {
		if jobCtx.Err() != nil {
			return true, nil
		}
		s.finishJob(ctx, jobID, JobStatusFailed, 0, 0, 0, 0, resolveErr.Error())
		s.recordConnectionSyncResult(ctx, resolveErr.Error())
		return true, resolveErr
	}

	total := len(mediaList)
	imported := 0
	skipped := 0
	failed := 0

	// Group multi-photo tweets into comics when enabled
	comicByTweet := make(map[string]string)
	photoCountByTweet := make(map[string]int)
	if conn.GroupMultiPhotosAsComic && s.comics != nil {
		for _, m := range mediaList {
			if m.MediaType == "photo" {
				photoCountByTweet[m.TweetID]++
			}
		}
	}

	for _, item := range mediaList {
		if jobCtx.Err() != nil {
			return true, nil
		}
		var exists int
		if err := s.db.SQL.QueryRowContext(ctx, `
			SELECT COUNT(*) FROM x_imported_items WHERE tweet_id = ? AND media_key = ? AND status = 'completed'`,
			item.TweetID, item.MediaKey,
		).Scan(&exists); err == nil && exists > 0 {
			skipped++
			s.updateJobProgress(ctx, jobID, JobStatusRunning, total, imported, skipped, failed, item.TweetID, "")
			continue
		}

		label := item.TweetID
		if item.AuthorHandle != "" {
			label = "@" + item.AuthorHandle + " · " + item.TweetID
		}
		s.updateJobProgress(ctx, jobID, JobStatusRunning, total, imported, skipped, failed, label, "")

		var targetID string
		var ingestErr error
		if item.MediaType == "photo" {
			if conn.GroupMultiPhotosAsComic && s.comics != nil && photoCountByTweet[item.TweetID] >= 2 {
				targetID, ingestErr = s.ingestPhotoAsComicPage(jobCtx, item, comicByTweet)
			} else if s.images != nil {
				targetID, ingestErr = s.ingestXImage(jobCtx, item)
			} else {
				skipped++
				continue
			}
		} else {
			targetID, ingestErr = s.ingestXVideo(jobCtx, item)
		}

		if ingestErr != nil {
			if jobCtx.Err() != nil {
				return true, nil
			}
			failed++
			s.recordImportedItem(ctx, item, source, "", "failed", ingestErr.Error())
		} else {
			imported++
			s.recordImportedItem(ctx, item, source, targetID, "completed", "")
		}
		s.updateJobProgress(ctx, jobID, JobStatusRunning, total, imported, skipped, failed, label, "")
	}

	finalStatus := JobStatusCompleted
	errMsg := ""
	if failed > 0 && imported == 0 && skipped == 0 {
		finalStatus = JobStatusFailed
		errMsg = fmt.Sprintf("Tất cả %d mục X đều tải thất bại.", failed)
	} else if failed > 0 {
		finalStatus = JobStatusCompletedWithErrors
		errMsg = fmt.Sprintf("Đã nhập %d, bỏ qua trùng %d, lỗi %d.", imported, skipped, failed)
	}
	s.finishJob(ctx, jobID, finalStatus, total, imported, skipped, failed, errMsg)
	if !hasManual {
		s.recordConnectionSyncResult(ctx, errMsg)
	}
	return true, nil
}

func (s *Service) ensureValidToken(ctx context.Context, conn connectionRow) (string, error) {
	if conn.AccessToken == "" {
		return "", ErrNotConnected
	}
	if conn.TokenExpiresAt == "" || conn.RefreshToken == "" {
		return conn.AccessToken, nil
	}
	exp, err := time.Parse(time.RFC3339Nano, conn.TokenExpiresAt)
	if err != nil || s.nowFunc().Add(2*time.Minute).Before(exp) {
		return conn.AccessToken, nil
	}

	form := url.Values{}
	form.Set("grant_type", "refresh_token")
	form.Set("refresh_token", conn.RefreshToken)
	form.Set("client_id", conn.ClientID)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, s.opts.TokenURL, strings.NewReader(form.Encode()))
	if err != nil {
		return conn.AccessToken, nil
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	if conn.ClientSecret != "" {
		req.SetBasicAuth(conn.ClientID, conn.ClientSecret)
	}
	resp, err := s.opts.HTTPClient.Do(req)
	if err != nil {
		return conn.AccessToken, nil
	}
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 256*1024))
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return conn.AccessToken, nil
	}
	var tok struct {
		AccessToken  string `json:"access_token"`
		RefreshToken string `json:"refresh_token"`
		ExpiresIn    int    `json:"expires_in"`
	}
	if json.Unmarshal(body, &tok) != nil || tok.AccessToken == "" {
		return conn.AccessToken, nil
	}
	newRefresh := conn.RefreshToken
	if tok.RefreshToken != "" {
		newRefresh = tok.RefreshToken
	}
	expStr := conn.TokenExpiresAt
	if tok.ExpiresIn > 0 {
		expStr = s.nowFunc().Add(time.Duration(tok.ExpiresIn) * time.Second).Format(time.RFC3339Nano)
	}
	nowStr := s.nowFunc().Format(time.RFC3339Nano)
	_ = database.RetryBusy(ctx, func() error {
		_, err := s.db.SQL.ExecContext(ctx, `
			UPDATE x_connections SET access_token = ?, refresh_token = ?, token_expires_at = ?, updated_at = ? WHERE id = 1`,
			tok.AccessToken, newRefresh, expStr, nowStr,
		)
		return err
	})
	return tok.AccessToken, nil
}

func (s *Service) fetchCurrentUser(ctx context.Context, accessToken string) (id, username, name string, err error) {
	u := strings.TrimRight(s.opts.APIBaseURL, "/") + "/users/me?user.fields=username,name"
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return "", "", "", err
	}
	req.Header.Set("Authorization", "Bearer "+accessToken)
	resp, err := s.opts.HTTPClient.Do(req)
	if err != nil {
		return "", "", "", err
	}
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 256*1024))
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", "", "", fmt.Errorf("X users/me returned HTTP %d", resp.StatusCode)
	}
	var parsed struct {
		Data struct {
			ID       string `json:"id"`
			Username string `json:"username"`
			Name     string `json:"name"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil || parsed.Data.ID == "" {
		return "", "", "", errors.New("invalid X users/me response")
	}
	return parsed.Data.ID, parsed.Data.Username, parsed.Data.Name, nil
}

func (s *Service) fetchUserTimelineMedia(ctx context.Context, accessToken, userID, endpoint string) ([]resolvedTweetMedia, error) {
	var all []resolvedTweetMedia
	paginationToken := ""

	for page := 0; page < 5; page++ {
		u, err := url.Parse(fmt.Sprintf("%s/users/%s/%s", strings.TrimRight(s.opts.APIBaseURL, "/"), url.PathEscape(userID), endpoint))
		if err != nil {
			return nil, err
		}
		q := u.Query()
		q.Set("max_results", "100")
		q.Set("expansions", "attachments.media_keys,author_id")
		q.Set("tweet.fields", "text,author_id,attachments,created_at")
		q.Set("media.fields", "type,url,variants,width,height,preview_image_url")
		q.Set("user.fields", "username")
		if paginationToken != "" {
			q.Set("pagination_token", paginationToken)
		}
		u.RawQuery = q.Encode()

		req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
		if err != nil {
			return nil, err
		}
		req.Header.Set("Authorization", "Bearer "+accessToken)
		resp, err := s.opts.HTTPClient.Do(req)
		if err != nil {
			return nil, err
		}
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 4*1024*1024))
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			return nil, fmt.Errorf("X %s returned HTTP %d", endpoint, resp.StatusCode)
		}

		var payload struct {
			Data []struct {
				ID          string `json:"id"`
				Text        string `json:"text"`
				AuthorID    string `json:"author_id"`
				Attachments struct {
					MediaKeys []string `json:"media_keys"`
				} `json:"attachments"`
			} `json:"data"`
			Includes struct {
				Media []struct {
					MediaKey string `json:"media_key"`
					Type     string `json:"type"`
					URL      string `json:"url"`
					Variants []struct {
						BitRate     int    `json:"bit_rate"`
						ContentType string `json:"content_type"`
						URL         string `json:"url"`
					} `json:"variants"`
				} `json:"media"`
				Users []struct {
					ID       string `json:"id"`
					Username string `json:"username"`
				} `json:"users"`
			} `json:"includes"`
			Meta struct {
				NextToken string `json:"next_token"`
			} `json:"meta"`
		}
		if err := json.Unmarshal(body, &payload); err != nil {
			return nil, err
		}

		userByID := make(map[string]string)
		for _, usr := range payload.Includes.Users {
			userByID[usr.ID] = usr.Username
		}
		mediaByKey := make(map[string]struct {
			Type string
			URL  string
		})
		for _, m := range payload.Includes.Media {
			bestURL := m.URL
			if m.Type == "video" || m.Type == "animated_gif" {
				bestBitrate := -1
				for _, v := range m.Variants {
					if strings.Contains(strings.ToLower(v.ContentType), "mp4") && v.BitRate >= bestBitrate && v.URL != "" {
						bestBitrate = v.BitRate
						bestURL = v.URL
					}
				}
			}
			if bestURL != "" {
				mediaByKey[m.MediaKey] = struct {
					Type string
					URL  string
				}{Type: m.Type, URL: bestURL}
			}
		}

		for _, tw := range payload.Data {
			author := userByID[tw.AuthorID]
			for idx, mk := range tw.Attachments.MediaKeys {
				m, ok := mediaByKey[mk]
				if !ok {
					continue
				}
				ext := ".jpg"
				if m.Type == "video" || m.Type == "animated_gif" {
					ext = ".mp4"
				}
				all = append(all, resolvedTweetMedia{
					TweetID:      tw.ID,
					MediaKey:     mk,
					AuthorHandle: author,
					TweetText:    tw.Text,
					MediaType:    m.Type,
					DownloadURL:  m.URL,
					FilenameHint: fmt.Sprintf("x_%s_%d%s", tw.ID, idx+1, ext),
				})
			}
		}

		if payload.Meta.NextToken == "" {
			break
		}
		paginationToken = payload.Meta.NextToken
	}

	return all, nil
}

func (s *Service) resolveTweetViaSyndication(ctx context.Context, tweetID string) ([]resolvedTweetMedia, error) {
	u := fmt.Sprintf("%s?id=%s&token=1", strings.TrimRight(s.opts.SyndicationURL, "/"), url.QueryEscape(tweetID))
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (compatible; MediaVault/1.0)")
	resp, err := s.opts.HTTPClient.Do(req)
	if err != nil {
		return nil, err
	}
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 2*1024*1024))
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("syndication HTTP %d", resp.StatusCode)
	}

	var parsed struct {
		IDStr string `json:"id_str"`
		Text  string `json:"text"`
		User  struct {
			ScreenName string `json:"screen_name"`
		} `json:"user"`
		MediaDetails []struct {
			MediaKey  string `json:"media_key"`
			Type      string `json:"type"`
			MediaURL  string `json:"media_url_https"`
			VideoInfo struct {
				Variants []struct {
					Bitrate     int    `json:"bitrate"`
					ContentType string `json:"content_type"`
					URL         string `json:"url"`
				} `json:"variants"`
			} `json:"video_info"`
		} `json:"mediaDetails"`
		Photos []struct {
			URL string `json:"url"`
		} `json:"photos"`
		Video struct {
			Variants []struct {
				Type string `json:"type"`
				Src  string `json:"src"`
			} `json:"variants"`
		} `json:"video"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil {
		return nil, err
	}

	var out []resolvedTweetMedia
	for idx, md := range parsed.MediaDetails {
		mk := md.MediaKey
		if mk == "" {
			mk = fmt.Sprintf("%s_%d", tweetID, idx+1)
		}
		if md.Type == "video" || md.Type == "animated_gif" {
			bestURL := ""
			bestBitrate := -1
			for _, v := range md.VideoInfo.Variants {
				if strings.Contains(strings.ToLower(v.ContentType), "mp4") && v.Bitrate >= bestBitrate && v.URL != "" {
					bestBitrate = v.Bitrate
					bestURL = v.URL
				}
			}
			if bestURL != "" {
				out = append(out, resolvedTweetMedia{
					TweetID:      tweetID,
					MediaKey:     mk,
					AuthorHandle: parsed.User.ScreenName,
					TweetText:    parsed.Text,
					MediaType:    md.Type,
					DownloadURL:  bestURL,
					FilenameHint: fmt.Sprintf("x_%s_%d.mp4", tweetID, idx+1),
				})
			}
		} else if md.MediaURL != "" {
			out = append(out, resolvedTweetMedia{
				TweetID:      tweetID,
				MediaKey:     mk,
				AuthorHandle: parsed.User.ScreenName,
				TweetText:    parsed.Text,
				MediaType:    "photo",
				DownloadURL:  md.MediaURL,
				FilenameHint: fmt.Sprintf("x_%s_%d.jpg", tweetID, idx+1),
			})
		}
	}

	if len(out) == 0 {
		for idx, p := range parsed.Photos {
			if p.URL != "" {
				out = append(out, resolvedTweetMedia{
					TweetID:      tweetID,
					MediaKey:     fmt.Sprintf("%s_p%d", tweetID, idx+1),
					AuthorHandle: parsed.User.ScreenName,
					TweetText:    parsed.Text,
					MediaType:    "photo",
					DownloadURL:  p.URL,
					FilenameHint: fmt.Sprintf("x_%s_%d.jpg", tweetID, idx+1),
				})
			}
		}
		for _, v := range parsed.Video.Variants {
			if strings.Contains(strings.ToLower(v.Type), "mp4") && v.Src != "" {
				out = append(out, resolvedTweetMedia{
					TweetID:      tweetID,
					MediaKey:     tweetID + "_v1",
					AuthorHandle: parsed.User.ScreenName,
					TweetText:    parsed.Text,
					MediaType:    "video",
					DownloadURL:  v.Src,
					FilenameHint: fmt.Sprintf("x_%s.mp4", tweetID),
				})
				break
			}
		}
	}
	return out, nil
}

func (s *Service) ingestXVideo(ctx context.Context, item resolvedTweetMedia) (string, error) {
	if _, err := s.storage.CheckSpaceReserve(); err != nil {
		return "", err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, item.DownloadURL, nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (compatible; MediaVault/1.0)")
	resp, err := s.opts.DownloadClient.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("download X video HTTP %d", resp.StatusCode)
	}

	stgID, err := storage.NewOpaqueID()
	if err != nil {
		return "", err
	}
	stgKey, err := s.storage.NewStagingKey(stgID)
	if err != nil {
		return "", err
	}
	f, err := s.storage.CreateStagingFile(stgKey)
	if err != nil {
		return "", err
	}
	cleanup := true
	defer func() {
		if cleanup {
			_ = f.Close()
			_ = s.storage.RemoveStaging(stgKey)
		}
	}()

	h := sha256.New()
	buf := make([]byte, streamBufSize)
	var header [512]byte
	headerLen := 0
	var written int64

	for {
		if ctx.Err() != nil {
			return "", ctx.Err()
		}
		n, rerr := resp.Body.Read(buf)
		if n > 0 {
			if _, werr := f.Write(buf[:n]); werr != nil {
				return "", werr
			}
			_, _ = h.Write(buf[:n])
			if headerLen < len(header) {
				headerLen += copy(header[headerLen:], buf[:n])
			}
			written += int64(n)
		}
		if rerr != nil {
			if errors.Is(rerr, io.EOF) {
				break
			}
			return "", rerr
		}
	}
	if written == 0 {
		return "", errors.New("downloaded X video is 0 bytes")
	}
	if err := f.Sync(); err != nil {
		return "", err
	}
	if err := f.Close(); err != nil {
		return "", err
	}

	mediaID, err := storage.NewOpaqueID()
	if err != nil {
		return "", err
	}
	filename := upload.SanitizeDisplayFilename(item.FilenameHint)
	if filename == "" {
		filename = fmt.Sprintf("x_%s.mp4", item.TweetID)
	}
	libKey, err := s.storage.NewLibraryKey(mediaID, filename)
	if err != nil {
		return "", err
	}
	if err := s.storage.FinalizeStagingToLibrary(stgKey, libKey); err != nil {
		return "", err
	}
	cleanup = false

	libInfo, err := s.storage.StatLibrary(libKey)
	if err != nil {
		return "", err
	}
	container, mimeType := upload.DetectContainerAndMIME(header[:headerLen], filename)
	shaHex := hex.EncodeToString(h.Sum(nil))
	title := buildXTitle(item)

	variantID, err := storage.NewOpaqueID()
	if err != nil {
		return "", err
	}
	nowStr := s.nowFunc().Format(time.RFC3339Nano)
	err = database.RetryBusy(ctx, func() error {
		tx, err := s.db.SQL.BeginTx(ctx, nil)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT OR IGNORE INTO media (
				id, title, description, original_filename, storage_key, container, mime_type,
				size_bytes, sha256, metadata_status, thumbnail_status, media_status,
				file_mtime_ns, created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 'pending', 'processing_metadata', ?, ?, ?)`,
			mediaID, title, strings.TrimSpace(item.TweetText), filename, libKey, container, mimeType,
			libInfo.Size(), shaHex, libInfo.ModTime().UnixNano(), nowStr, nowStr,
		); err != nil {
			_ = tx.Rollback()
			return err
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT OR IGNORE INTO media_variants (
				id, media_id, variant_key, storage_key, container, size_bytes, is_ready, created_at
			) VALUES (?, ?, 'original', ?, ?, ?, 0, ?)`,
			variantID, mediaID, libKey, container, libInfo.Size(), nowStr,
		); err != nil {
			_ = tx.Rollback()
			return err
		}
		return tx.Commit()
	})
	if err != nil {
		return "", err
	}
	if s.onFinalize != nil {
		s.onFinalize(ctx, mediaID)
	}
	return mediaID, nil
}

func (s *Service) ingestXImage(ctx context.Context, item resolvedTweetMedia) (string, error) {
	if _, err := s.storage.CheckSpaceReserve(); err != nil {
		return "", err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, item.DownloadURL, nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (compatible; MediaVault/1.0)")
	resp, err := s.opts.DownloadClient.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("download X image HTTP %d", resp.StatusCode)
	}

	ext := extFromURLOrContentType(item.DownloadURL, resp.Header.Get("Content-Type"))
	imgID, err := storage.NewOpaqueID()
	if err != nil {
		return "", err
	}
	imgKey, err := s.storage.NewImageKey(imgID, ext)
	if err != nil {
		return "", err
	}
	h := sha256.New()
	written, err := s.storage.WriteImage(imgKey, io.TeeReader(resp.Body, h))
	if err != nil {
		_ = s.storage.RemoveImage(imgKey)
		return "", err
	}
	if written == 0 {
		_ = s.storage.RemoveImage(imgKey)
		return "", errors.New("downloaded X image is 0 bytes")
	}

	sumHex := hex.EncodeToString(h.Sum(nil))
	if existing, dup, derr := s.images.FindBySHA256(ctx, sumHex); derr == nil && dup {
		_ = s.storage.RemoveImage(imgKey)
		return existing.ID, nil
	}

	wDim, hDim := 0, 0
	if f, oerr := s.storage.OpenImageForRead(imgKey); oerr == nil {
		if cfg, _, derr := image.DecodeConfig(f); derr == nil {
			wDim, hDim = cfg.Width, cfg.Height
		}
		_ = f.Close()
	}

	filename := upload.SanitizeDisplayFilename(item.FilenameHint)
	if filename == "" {
		filename = fmt.Sprintf("x_%s%s", item.TweetID, ext)
	}
	created, err := s.images.Create(ctx, images.CreateInput{
		ID:               imgID,
		Title:            buildXTitle(item),
		Description:      strings.TrimSpace(item.TweetText),
		OriginalFilename: filename,
		StorageKey:       imgKey,
		MIMEType:         mimeForExt(ext),
		SizeBytes:        written,
		SHA256:           sumHex,
		Width:            wDim,
		Height:           hDim,
		SourceType:       "x",
		SourceRef:        item.TweetID,
	})
	if err != nil {
		_ = s.storage.RemoveImage(imgKey)
		return "", err
	}
	return created.ID, nil
}

func (s *Service) ingestPhotoAsComicPage(ctx context.Context, item resolvedTweetMedia, comicByTweet map[string]string) (string, error) {
	comicID, exists := comicByTweet[item.TweetID]
	if !exists {
		cid, err := storage.NewOpaqueID()
		if err != nil {
			return "", err
		}
		title := buildXTitle(item)
		dirKey, err := s.storage.NewComicDirKey(cid, title)
		if err != nil {
			return "", err
		}
		if _, err := s.storage.EnsureComicDir(dirKey); err != nil {
			return "", err
		}
		if _, err := s.comics.Create(ctx, cid, title, item.TweetText, "X:"+item.TweetID, dirKey); err != nil {
			_ = s.storage.RemoveComicDir(dirKey)
			return "", err
		}
		comicID = cid
		comicByTweet[item.TweetID] = cid
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, item.DownloadURL, nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (compatible; MediaVault/1.0)")
	resp, err := s.opts.DownloadClient.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("download X comic page HTTP %d", resp.StatusCode)
	}

	summary, err := s.comics.GetSummaryByID(ctx, comicID)
	if err != nil {
		return "", err
	}
	ext := extFromURLOrContentType(item.DownloadURL, resp.Header.Get("Content-Type"))
	pageNum := summary.PageCount + 1
	pageKey, err := s.storage.NewComicPageKey(summary.StorageDir, pageNum, ext)
	if err != nil {
		return "", err
	}
	written, err := s.storage.WriteComicPage(pageKey, resp.Body)
	if err != nil {
		return "", err
	}
	wDim, hDim := 0, 0
	if f, oerr := s.storage.OpenComicPageForRead(pageKey); oerr == nil {
		if cfg, _, derr := image.DecodeConfig(f); derr == nil {
			wDim, hDim = cfg.Width, cfg.Height
		}
		_ = f.Close()
	}
	pageID, err := storage.NewOpaqueID()
	if err != nil {
		return "", err
	}
	if _, err := s.comics.AddPages(ctx, comicID, []comics.ComicPage{{
		ID:               pageID,
		ComicID:          comicID,
		PageNumber:       pageNum,
		OriginalFilename: item.FilenameHint,
		StorageKey:       pageKey,
		MimeType:         mimeForExt(ext),
		SizeBytes:        written,
		Width:            wDim,
		Height:           hDim,
	}}); err != nil {
		return "", err
	}
	return comicID, nil
}

func parseImportInput(urls []string, rawJSON string) ([]string, []resolvedTweetMedia) {
	seenTweets := make(map[string]bool)
	var tweetIDs []string
	var direct []resolvedTweetMedia

	addTweetID := func(id string) {
		id = strings.TrimSpace(id)
		if reDigitsOnly.MatchString(id) && !seenTweets[id] {
			seenTweets[id] = true
			tweetIDs = append(tweetIDs, id)
		}
	}

	for _, raw := range urls {
		for _, m := range reTweetURL.FindAllStringSubmatch(raw, -1) {
			addTweetID(m[1])
		}
		if reDigitsOnly.MatchString(strings.TrimSpace(raw)) {
			addTweetID(raw)
		}
	}

	trimmed := strings.TrimSpace(rawJSON)
	if trimmed != "" {
		// Strip X archive wrapper like "window.YTD.like.part0 = "
		if idx := strings.Index(trimmed, "["); idx > 0 && idx < 80 {
			trimmed = trimmed[idx:]
		}
		for _, m := range reTweetURL.FindAllStringSubmatch(trimmed, -1) {
			addTweetID(m[1])
		}
		var arr []map[string]any
		if json.Unmarshal([]byte(trimmed), &arr) == nil {
			for idx, obj := range arr {
				if likeObj, ok := obj["like"].(map[string]any); ok {
					if tid, ok := likeObj["tweetId"].(string); ok {
						addTweetID(tid)
					}
					if fu, ok := likeObj["expandedUrl"].(string); ok {
						for _, m := range reTweetURL.FindAllStringSubmatch(fu, -1) {
							addTweetID(m[1])
						}
					}
				}
				if tid, ok := obj["id_str"].(string); ok {
					addTweetID(tid)
				} else if tid, ok := obj["tweet_id"].(string); ok {
					addTweetID(tid)
				} else if tid, ok := obj["id"].(string); ok {
					addTweetID(tid)
				}
				if mediaURL, ok := obj["media_url"].(string); ok && strings.HasPrefix(mediaURL, "http") {
					tid, _ := obj["tweet_id"].(string)
					if tid == "" {
						tid = fmt.Sprintf("json_%d", idx+1)
					}
					mType, _ := obj["media_type"].(string)
					if mType == "" {
						if strings.Contains(strings.ToLower(mediaURL), ".mp4") {
							mType = "video"
						} else {
							mType = "photo"
						}
					}
					ext := ".jpg"
					if mType == "video" {
						ext = ".mp4"
					}
					direct = append(direct, resolvedTweetMedia{
						TweetID:      tid,
						MediaKey:     fmt.Sprintf("%s_%d", tid, idx+1),
						AuthorHandle: fmt.Sprint(obj["author"]),
						TweetText:    fmt.Sprint(obj["text"]),
						MediaType:    mType,
						DownloadURL:  mediaURL,
						FilenameHint: fmt.Sprintf("x_%s_%d%s", tid, idx+1, ext),
					})
				}
			}
		}
	}

	return tweetIDs, direct
}

func buildXTitle(item resolvedTweetMedia) string {
	txt := strings.TrimSpace(strings.ReplaceAll(item.TweetText, "\n", " "))
	if len([]rune(txt)) > 80 {
		txt = string([]rune(txt)[:80]) + "…"
	}
	if item.AuthorHandle != "" && txt != "" {
		return fmt.Sprintf("@%s — %s", item.AuthorHandle, txt)
	}
	if txt != "" {
		return txt
	}
	if item.AuthorHandle != "" {
		return fmt.Sprintf("@%s (%s)", item.AuthorHandle, item.TweetID)
	}
	return "X_" + item.TweetID
}

func extFromURLOrContentType(rawURL, contentType string) string {
	if u, err := url.Parse(rawURL); err == nil {
		if ext, ok := storage.SanitizeImageExtension(path.Base(u.Path)); ok {
			return ext
		}
	}
	ct := strings.ToLower(strings.TrimSpace(contentType))
	switch {
	case strings.Contains(ct, "png"):
		return ".png"
	case strings.Contains(ct, "webp"):
		return ".webp"
	case strings.Contains(ct, "gif"):
		return ".gif"
	default:
		return ".jpg"
	}
}

func mimeForExt(ext string) string {
	switch strings.ToLower(ext) {
	case ".png":
		return "image/png"
	case ".webp":
		return "image/webp"
	case ".gif":
		return "image/gif"
	case ".avif":
		return "image/avif"
	default:
		return "image/jpeg"
	}
}

func (s *Service) updateJobProgress(ctx context.Context, id, status string, total, imported, skipped, failed int, curItem, errMsg string) {
	nowStr := s.nowFunc().Format(time.RFC3339Nano)
	_ = database.RetryBusy(ctx, func() error {
		_, err := s.db.SQL.ExecContext(ctx, `
			UPDATE x_sync_jobs
			SET status = ?, total_items = ?, imported_items = ?, skipped_items = ?, failed_items = ?,
			    current_item = ?, error_message = ?, updated_at = ?
			WHERE id = ? AND status != ?`,
			status, total, imported, skipped, failed, curItem, errMsg, nowStr, id, JobStatusCancelled,
		)
		return err
	})
}

func (s *Service) finishJob(ctx context.Context, id, status string, total, imported, skipped, failed int, errMsg string) {
	nowStr := s.nowFunc().Format(time.RFC3339Nano)
	_ = database.RetryBusy(ctx, func() error {
		_, err := s.db.SQL.ExecContext(ctx, `
			UPDATE x_sync_jobs
			SET status = ?, total_items = ?, imported_items = ?, skipped_items = ?, failed_items = ?,
			    current_item = '', error_message = ?, updated_at = ?, finished_at = ?
			WHERE id = ? AND status != ?`,
			status, total, imported, skipped, failed, errMsg, nowStr, nowStr, id, JobStatusCancelled,
		)
		return err
	})
}

func (s *Service) recordConnectionSyncResult(ctx context.Context, lastErr string) {
	nowStr := s.nowFunc().Format(time.RFC3339Nano)
	_ = database.RetryBusy(ctx, func() error {
		_, err := s.db.SQL.ExecContext(ctx, `
			UPDATE x_connections SET last_synced_at = ?, last_error = ?, updated_at = ? WHERE id = 1`,
			nowStr, lastErr, nowStr,
		)
		return err
	})
}

func (s *Service) recordImportedItem(ctx context.Context, item resolvedTweetMedia, source, targetID, status, errMsg string) {
	id, err := storage.NewOpaqueID()
	if err != nil {
		return
	}
	nowStr := s.nowFunc().Format(time.RFC3339Nano)
	_ = database.RetryBusy(ctx, func() error {
		_, err := s.db.SQL.ExecContext(ctx, `
			INSERT INTO x_imported_items (
				id, tweet_id, media_key, source, author_handle, tweet_text,
				media_type, target_id, status, error_message, created_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(tweet_id, media_key) DO UPDATE SET
				target_id = CASE WHEN excluded.target_id != '' THEN excluded.target_id ELSE x_imported_items.target_id END,
				status = excluded.status,
				error_message = excluded.error_message`,
			id, item.TweetID, item.MediaKey, source, item.AuthorHandle, item.TweetText,
			item.MediaType, targetID, status, errMsg, nowStr,
		)
		return err
	})
}

func scanSyncJob(row interface{ Scan(dest ...any) error }) (SyncJob, error) {
	var j SyncJob
	var cStr, uStr string
	var fStr sql.NullString
	if err := row.Scan(
		&j.ID, &j.Source, &j.Status, &j.TotalItems, &j.ImportedItems, &j.SkippedItems, &j.FailedItems,
		&j.CurrentItem, &j.ErrorMessage, &cStr, &uStr, &fStr,
	); err != nil {
		return SyncJob{}, err
	}
	j.CreatedAt, _ = time.Parse(time.RFC3339Nano, cStr)
	j.UpdatedAt, _ = time.Parse(time.RFC3339Nano, uStr)
	if fStr.Valid && fStr.String != "" {
		if t, err := time.Parse(time.RFC3339Nano, fStr.String); err == nil {
			j.FinishedAt = &t
		}
	}
	return j, nil
}

func randomURLToken(numBytes int) string {
	b := make([]byte, numBytes)
	_, _ = rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)
}

func boolToInt(v bool) int {
	if v {
		return 1
	}
	return 0
}
