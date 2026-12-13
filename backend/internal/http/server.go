package httpapi

import (
	"encoding/json"
	"log/slog"
	"net/http"
	"time"

	"mediavault/internal/auth"
	"mediavault/internal/comics"
	"mediavault/internal/config"
	"mediavault/internal/database"
	"mediavault/internal/driveimport"
	"mediavault/internal/images"
	"mediavault/internal/jobs"
	"mediavault/internal/media"
	"mediavault/internal/observability"
	"mediavault/internal/playback"
	"mediavault/internal/settings"
	"mediavault/internal/storage"
	"mediavault/internal/streaming"
	"mediavault/internal/upload"
	"mediavault/internal/xsync"
)

// Deps bundles the dependencies required by Server.
type Deps struct {
	Config      config.Config
	DB          *database.DB
	Storage     *storage.Manager
	Auth        *auth.Service
	Upload      *upload.Service
	Media       *media.Repository
	Comics      *comics.Repository
	Images      *images.Repository
	Jobs        *jobs.Queue
	Playback    *playback.Service
	Stream      *streaming.Deliverer
	DriveImport *driveimport.Service
	Settings    *settings.Service
	XSync       *xsync.Service
	Logger      *slog.Logger
}

// Server wires all HTTP routes and middlewares.
type Server struct {
	cfg         config.Config
	db          *database.DB
	storage     *storage.Manager
	auth        *auth.Service
	limiter     *auth.RateLimiter
	otpLimiter  *auth.RateLimiter
	upload      *upload.Service
	media       *media.Repository
	comics      *comics.Repository
	images      *images.Repository
	jobs        *jobs.Queue
	playback    *playback.Service
	stream      *streaming.Deliverer
	driveImport *driveimport.Service
	settings    *settings.Service
	xsync       *xsync.Service
	logger      *slog.Logger
	mux         *http.ServeMux
}

// NewServer constructs an HTTP API Server.
func NewServer(d Deps) *Server {
	comicRepo := d.Comics
	if comicRepo == nil && d.DB != nil {
		comicRepo = comics.NewRepository(d.DB)
	}
	imageRepo := d.Images
	if imageRepo == nil && d.DB != nil {
		imageRepo = images.NewRepository(d.DB)
	}
	settingsSvc := d.Settings
	if settingsSvc == nil {
		settingsSvc = settings.NewService(d.DB)
	}
	s := &Server{
		cfg:         d.Config,
		db:          d.DB,
		storage:     d.Storage,
		auth:        d.Auth,
		limiter:     auth.NewRateLimiter(d.Config.LoginRateMax, d.Config.LoginRateWindow),
		otpLimiter:  auth.NewRateLimiter(d.Config.LoginRateMax, d.Config.LoginRateWindow),
		upload:      d.Upload,
		media:       d.Media,
		comics:      comicRepo,
		images:      imageRepo,
		jobs:        d.Jobs,
		playback:    d.Playback,
		stream:      d.Stream,
		driveImport: d.DriveImport,
		settings:    settingsSvc,
		xsync:       d.XSync,
		logger:      d.Logger,
		mux:         http.NewServeMux(),
	}
	s.registerRoutes()
	return s
}

func (s *Server) registerRoutes() {
	// Health
	s.mux.HandleFunc("GET /api/v1/health/live", s.handleHealthLive)
	s.mux.HandleFunc("GET /api/v1/health/ready", s.handleHealthReady)

	// Owner Auth (single owner: passwordless Gmail OTP and legacy password fallback)
	s.mux.HandleFunc("GET /api/v1/auth/methods", s.handleAuthMethods)
	s.mux.HandleFunc("POST /api/v1/auth/otp/request", s.handleRequestOTP)
	s.mux.HandleFunc("POST /api/v1/auth/otp/verify", s.handleVerifyOTP)
	s.mux.HandleFunc("POST /api/v1/auth/bootstrap", s.handleBootstrap)
	s.mux.HandleFunc("POST /api/v1/auth/login", s.handleLogin)
	s.mux.Handle("POST /api/v1/auth/logout", s.requireAuth(http.HandlerFunc(s.handleLogout)))
	s.mux.Handle("GET /api/v1/auth/session", s.requireAuth(http.HandlerFunc(s.handleGetSession)))

	// Resumable Sequential Uploads
	s.mux.Handle("GET /api/v1/uploads", s.requireAuth(http.HandlerFunc(s.handleListUploads)))
	s.mux.Handle("POST /api/v1/uploads", s.requireAuth(http.HandlerFunc(s.handleCreateUpload)))
	s.mux.Handle("GET /api/v1/uploads/{id}", s.requireAuth(http.HandlerFunc(s.handleGetUpload)))
	s.mux.Handle("PATCH /api/v1/uploads/{id}", s.requireAuth(http.HandlerFunc(s.handlePatchUpload)))
	s.mux.Handle("POST /api/v1/uploads/{id}/complete", s.requireAuth(http.HandlerFunc(s.handleCompleteUpload)))
	s.mux.Handle("DELETE /api/v1/uploads/{id}", s.requireAuth(http.HandlerFunc(s.handleDeleteUpload)))

	// Google Drive Sequential Folder Imports
	s.mux.Handle("POST /api/v1/imports/drive", s.requireAuth(http.HandlerFunc(s.handleCreateDriveImport)))
	s.mux.Handle("GET /api/v1/imports/drive", s.requireAuth(http.HandlerFunc(s.handleListDriveImports)))
	s.mux.Handle("GET /api/v1/imports/drive/{id}", s.requireAuth(http.HandlerFunc(s.handleGetDriveImport)))
	s.mux.Handle("POST /api/v1/imports/drive/{id}/cancel", s.requireAuth(http.HandlerFunc(s.handleCancelDriveImport)))
	s.mux.Handle("POST /api/v1/imports/drive/{id}/retry", s.requireAuth(http.HandlerFunc(s.handleRetryDriveImport)))

	// Media Library, Posters, Collections, Tags & Search
	s.mux.Handle("GET /api/v1/media", s.requireAuth(http.HandlerFunc(s.handleListMedia)))
	s.mux.Handle("POST /api/v1/media/bulk-delete", s.requireAuth(http.HandlerFunc(s.handleBulkDeleteMedia)))
	s.mux.Handle("GET /api/v1/media/{id}", s.requireAuth(http.HandlerFunc(s.handleGetMedia)))
	s.mux.Handle("GET /api/v1/media/{id}/related", s.requireAuth(http.HandlerFunc(s.handleRelatedMedia)))
	s.mux.Handle("GET /api/v1/media/{id}/position", s.requireAuth(http.HandlerFunc(s.handleMediaPosition)))
	s.mux.Handle("PATCH /api/v1/media/{id}", s.requireAuth(http.HandlerFunc(s.handlePatchMedia)))
	s.mux.Handle("DELETE /api/v1/media/{id}", s.requireAuth(http.HandlerFunc(s.handleDeleteMedia)))
	s.mux.Handle("GET /api/v1/media/{id}/poster", s.requireAuth(http.HandlerFunc(s.handleGetPoster)))
	s.mux.Handle("GET /api/v1/media/{id}/playback", s.requireAuth(http.HandlerFunc(s.handleGetPlayback)))
	s.mux.Handle("GET /api/v1/media/{id}/stream", s.requireAuth(http.HandlerFunc(s.handleStreamMedia)))
	s.mux.Handle("GET /api/v1/media/{id}/subtitles", s.requireAuth(http.HandlerFunc(s.handleListSubtitles)))
	s.mux.Handle("POST /api/v1/media/{id}/remux", s.requireAuth(http.HandlerFunc(s.handleRemuxMedia)))
	s.mux.Handle("PUT /api/v1/media/{id}/progress", s.requireAuth(http.HandlerFunc(s.handleUpsertProgress)))
	s.mux.Handle("GET /api/v1/progress/continue-watching", s.requireAuth(http.HandlerFunc(s.handleContinueWatching)))
	s.mux.Handle("GET /api/v1/history", s.requireAuth(http.HandlerFunc(s.handleHistory)))
	s.mux.Handle("POST /api/v1/history/record", s.requireAuth(http.HandlerFunc(s.handleRecordHistory)))
	s.mux.Handle("DELETE /api/v1/history", s.requireAuth(http.HandlerFunc(s.handleClearHistory)))
	s.mux.Handle("DELETE /api/v1/history/{id}", s.requireAuth(http.HandlerFunc(s.handleDeleteHistoryItem)))
	s.mux.Handle("GET /api/v1/search", s.requireAuth(http.HandlerFunc(s.handleSearchMedia)))
	s.mux.Handle("GET /api/v1/search/all", s.requireAuth(http.HandlerFunc(s.handleUnifiedSearch)))

	s.mux.Handle("GET /api/v1/collections", s.requireAuth(http.HandlerFunc(s.handleListCollections)))
	s.mux.Handle("POST /api/v1/collections", s.requireAuth(http.HandlerFunc(s.handleCreateCollection)))
	s.mux.Handle("PATCH /api/v1/collections/{id}", s.requireAuth(http.HandlerFunc(s.handlePatchCollection)))
	s.mux.Handle("DELETE /api/v1/collections/{id}", s.requireAuth(http.HandlerFunc(s.handleDeleteCollection)))
	s.mux.Handle("PUT /api/v1/collections/{id}/items/{mediaId}", s.requireAuth(http.HandlerFunc(s.handleAddCollectionItem)))
	s.mux.Handle("DELETE /api/v1/collections/{id}/items/{mediaId}", s.requireAuth(http.HandlerFunc(s.handleRemoveCollectionItem)))

	s.mux.Handle("GET /api/v1/tags", s.requireAuth(http.HandlerFunc(s.handleListTags)))
	s.mux.Handle("POST /api/v1/tags", s.requireAuth(http.HandlerFunc(s.handleCreateTag)))
	s.mux.Handle("PUT /api/v1/media/{id}/tags/{tagId}", s.requireAuth(http.HandlerFunc(s.handleAddMediaTag)))
	s.mux.Handle("DELETE /api/v1/media/{id}/tags/{tagId}", s.requireAuth(http.HandlerFunc(s.handleRemoveMediaTag)))

	// Comics / Manga Isolated Storage & Reader API
	s.mux.Handle("GET /api/v1/comics", s.requireAuth(http.HandlerFunc(s.handleListComics)))
	s.mux.Handle("POST /api/v1/comics", s.requireAuth(http.HandlerFunc(s.handleCreateComic)))
	s.mux.Handle("POST /api/v1/comics/bulk-delete", s.requireAuth(http.HandlerFunc(s.handleBulkDeleteComics)))
	s.mux.Handle("GET /api/v1/comics/{id}", s.requireAuth(http.HandlerFunc(s.handleGetComic)))
	s.mux.Handle("GET /api/v1/comics/{id}/position", s.requireAuth(http.HandlerFunc(s.handleComicPosition)))
	s.mux.Handle("GET /api/v1/comics/{id}/pages", s.requireAuth(http.HandlerFunc(s.handleListComicPages)))
	s.mux.Handle("PATCH /api/v1/comics/{id}", s.requireAuth(http.HandlerFunc(s.handlePatchComic)))
	s.mux.Handle("DELETE /api/v1/comics/{id}", s.requireAuth(http.HandlerFunc(s.handleDeleteComic)))
	s.mux.Handle("POST /api/v1/comics/{id}/pages", s.requireAuth(http.HandlerFunc(s.handleUploadComicPages)))
	s.mux.Handle("DELETE /api/v1/comics/{id}/pages/{pageNumber}", s.requireAuth(http.HandlerFunc(s.handleDeleteComicPage)))
	s.mux.Handle("PUT /api/v1/comics/{id}/progress", s.requireAuth(http.HandlerFunc(s.handleUpdateComicProgress)))
	s.mux.Handle("GET /api/v1/comics/{id}/cover", s.requireAuth(http.HandlerFunc(s.handleGetComicCover)))
	s.mux.Handle("GET /api/v1/comics/{id}/pages/{pageNumber}", s.requireAuth(http.HandlerFunc(s.handleGetComicPage)))

	// Standalone Images & Shorts-style Viewer API
	s.mux.Handle("GET /api/v1/images", s.requireAuth(http.HandlerFunc(s.handleListImages)))
	s.mux.Handle("POST /api/v1/images", s.requireAuth(http.HandlerFunc(s.handleUploadImages)))
	s.mux.Handle("POST /api/v1/images/bulk-delete", s.requireAuth(http.HandlerFunc(s.handleBulkDeleteImages)))
	s.mux.Handle("GET /api/v1/images/{id}", s.requireAuth(http.HandlerFunc(s.handleGetImage)))
	s.mux.Handle("GET /api/v1/images/{id}/position", s.requireAuth(http.HandlerFunc(s.handleImagePosition)))
	s.mux.Handle("PATCH /api/v1/images/{id}", s.requireAuth(http.HandlerFunc(s.handlePatchImage)))
	s.mux.Handle("DELETE /api/v1/images/{id}", s.requireAuth(http.HandlerFunc(s.handleDeleteImage)))
	s.mux.Handle("GET /api/v1/images/{id}/file", s.requireAuth(http.HandlerFunc(s.handleGetImageFile)))
	s.mux.Handle("GET /api/v1/images/{id}/thumb", s.requireAuth(http.HandlerFunc(s.handleGetImageThumb)))

	// X (Twitter) OAuth 2.0 PKCE + Bookmarks / Likes Sync & Import
	s.mux.Handle("GET /api/v1/integrations/x/status", s.requireAuth(http.HandlerFunc(s.handleXStatus)))
	s.mux.Handle("PUT /api/v1/integrations/x/config", s.requireAuth(http.HandlerFunc(s.handleXConfig)))
	s.mux.Handle("POST /api/v1/integrations/x/oauth/start", s.requireAuth(http.HandlerFunc(s.handleXOAuthStart)))
	s.mux.HandleFunc("GET /api/v1/integrations/x/oauth/callback", s.handleXOAuthCallback)
	s.mux.Handle("POST /api/v1/integrations/x/disconnect", s.requireAuth(http.HandlerFunc(s.handleXDisconnect)))
	s.mux.Handle("POST /api/v1/integrations/x/sync", s.requireAuth(http.HandlerFunc(s.handleXSync)))
	s.mux.Handle("POST /api/v1/integrations/x/import", s.requireAuth(http.HandlerFunc(s.handleXImport)))
	s.mux.Handle("POST /api/v1/integrations/x/jobs/{id}/cancel", s.requireAuth(http.HandlerFunc(s.handleXCancelJob)))
	s.mux.Handle("POST /api/v1/integrations/x/session/import", s.requireAuth(http.HandlerFunc(s.handleXSessionImport)))
	s.mux.Handle("POST /api/v1/integrations/x/session/verify", s.requireAuth(http.HandlerFunc(s.handleXSessionVerify)))
	s.mux.Handle("POST /api/v1/integrations/x/scan", s.requireAuth(http.HandlerFunc(s.handleXScan)))
	s.mux.Handle("POST /api/v1/integrations/x/catalog/import-json", s.requireAuth(http.HandlerFunc(s.handleXCatalogImportJSON)))
	s.mux.Handle("GET /api/v1/integrations/x/catalog", s.requireAuth(http.HandlerFunc(s.handleXListCatalog)))
	s.mux.Handle("POST /api/v1/integrations/x/catalog/download", s.requireAuth(http.HandlerFunc(s.handleXCatalogDownload)))
	s.mux.Handle("POST /api/v1/integrations/x/catalog/link-bulk", s.requireAuth(http.HandlerFunc(s.handleXCatalogLinkBulk)))
	s.mux.Handle("POST /api/v1/integrations/x/catalog/delete-bulk", s.requireAuth(http.HandlerFunc(s.handleXCatalogDeleteBulk)))
	s.mux.Handle("POST /api/v1/integrations/x/catalog/{id}/link", s.requireAuth(http.HandlerFunc(s.handleXCatalogLink)))
	s.mux.Handle("GET /api/v1/integrations/x/catalog/{id}/stream", s.requireAuth(http.HandlerFunc(s.handleXCatalogStream)))
	s.mux.Handle("GET /api/v1/integrations/x/catalog/{id}/thumb", s.requireAuth(http.HandlerFunc(s.handleXCatalogThumb)))
	s.mux.Handle("DELETE /api/v1/integrations/x/catalog/{id}", s.requireAuth(http.HandlerFunc(s.handleXCatalogDelete)))
	s.mux.Handle("POST /api/v1/integrations/x/catalog/clear", s.requireAuth(http.HandlerFunc(s.handleXCatalogClear)))

	// Runtime Settings & Admin / Background Operations
	s.mux.Handle("GET /api/v1/settings/client", s.requireAuth(http.HandlerFunc(s.handleGetClientSettings)))
	s.mux.Handle("POST /api/v1/admin/scan", s.requireAuth(http.HandlerFunc(s.handleAdminScan)))
	s.mux.Handle("GET /api/v1/admin/jobs", s.requireAuth(http.HandlerFunc(s.handleAdminJobs)))
	s.mux.Handle("DELETE /api/v1/admin/jobs", s.requireAuth(http.HandlerFunc(s.handleAdminClearJobs)))
	s.mux.Handle("POST /api/v1/admin/jobs/{id}/retry", s.requireAuth(http.HandlerFunc(s.handleAdminRetryJob)))
	s.mux.Handle("POST /api/v1/admin/jobs/pause", s.requireAuth(http.HandlerFunc(s.handleAdminPauseJobs)))
	s.mux.Handle("POST /api/v1/admin/jobs/resume", s.requireAuth(http.HandlerFunc(s.handleAdminResumeJobs)))
	s.mux.Handle("GET /api/v1/admin/storage", s.requireAuth(http.HandlerFunc(s.handleAdminStorage)))
	s.mux.Handle("PUT /api/v1/admin/storage/quota", s.requireAuth(http.HandlerFunc(s.handleUpdateStorageQuota)))
	s.mux.Handle("GET /api/v1/admin/settings", s.requireAuth(http.HandlerFunc(s.handleAdminGetSettings)))
	s.mux.Handle("PUT /api/v1/admin/settings", s.requireAuth(http.HandlerFunc(s.handleAdminUpdateSettings)))
	s.mux.Handle("POST /api/v1/admin/thumbnails/regenerate", s.requireAuth(http.HandlerFunc(s.handleAdminRegenerateThumbnails)))
}

// Handler returns the root http.Handler wrapped with security and observability middlewares.
func (s *Server) Handler() http.Handler {
	var h http.Handler = s.mux
	h = s.csrfMiddleware(h)
	h = s.corsMiddleware(h)
	h = s.loggingMiddleware(h)
	h = s.recoveryMiddleware(h)
	h = s.requestIDMiddleware(h)
	return h
}

type errorEnvelope struct {
	Error errorBody `json:"error"`
}

type errorBody struct {
	Code      string `json:"code"`
	Message   string `json:"message"`
	RequestID string `json:"request_id"`
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func writeError(w http.ResponseWriter, r *http.Request, status int, code, message string) {
	reqID := observability.RequestIDFromContext(r.Context())
	writeJSON(w, status, errorEnvelope{
		Error: errorBody{
			Code:      code,
			Message:   message,
			RequestID: reqID,
		},
	})
}

func newHTTPServer(addr string, handler http.Handler) *http.Server {
	return &http.Server{
		Addr:              addr,
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       60 * time.Second,
	}
}

// NewHTTPServer builds a configured net/http Server ready for ListenAndServe.
func NewHTTPServer(addr string, s *Server) *http.Server {
	return newHTTPServer(addr, s.Handler())
}
