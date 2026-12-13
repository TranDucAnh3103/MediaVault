package config

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

const (
	DefaultListenAddr          = "127.0.0.1:8092"
	DefaultSQLiteJournalMode   = "WAL"
	DefaultCookieSecure        = "auto"
	DefaultSessionTTL          = 168 * time.Hour
	DefaultLoginRateMax        = 5
	DefaultLoginRateWindow     = 15 * time.Minute
	DefaultUploadChunkSize     = 4 * 1024 * 1024        // 4 MiB
	DefaultUploadMaxFileSize   = 20 * 1024 * 1024 * 1024 // 20 GiB
	DefaultUploadMaxConcurrent = 1
	DefaultUploadSessionTTL    = 24 * time.Hour
	DefaultUploadFsyncMode     = "finalize"
	DefaultMinFreePercent      = 15.0
	DefaultMinFreeBytes        = uint64(10 * 1024 * 1024 * 1024) // 10 GiB
	DefaultStorageQuotaBytes   = uint64(100) * 1024 * 1024 * 1024 // 100 GiB
	MinStorageQuotaBytes       = uint64(1) * 1024 * 1024 * 1024   // 1 GiB
	DefaultLogLevel            = "info"
	DefaultFFmpegPath          = "ffmpeg"
	DefaultFFprobePath         = "ffprobe"
	DefaultJobQueueMaxPending  = 50
	DefaultProbeConcurrency    = 1
	DefaultThumbnailConcurrency = 1
	DefaultThumbnailMaxWidth   = 640
	DefaultThumbnailMaxHeight  = 360
	DefaultThumbnailWebPQuality = 78
	DefaultJobTimeout           = 60 * time.Second
	DefaultScanOnStart          = false
	DefaultStreamDeliveryMode   = "go"
	DefaultNginxInternalPrefix  = "/_media_internal"
	DefaultCompletionThreshold  = 95.0
	DefaultSMTPPort             = 587
	DefaultSMTPFromName         = "MediaVault"
	DefaultOTPTTL               = 5 * time.Minute
	DefaultOTPResendCooldown    = 60 * time.Second
	DefaultOTPMaxAttempts       = 5

	MinChunkSize = 64 * 1024        // 64 KiB
	MaxChunkSize = 64 * 1024 * 1024 // 64 MiB
)

// Config holds validated runtime configuration for the MediaVault server.
type Config struct {
	ListenAddr string

	DataRoot      string
	DBPath        string
	LibraryDir    string
	ComicsDir     string
	ImagesDir     string
	StagingDir    string
	ThumbnailsDir string
	BackupsDir    string

	SQLiteJournalMode string

	CookieSecure    string
	CookieDomain    string
	AllowedOrigins  []string
	SessionTTL      time.Duration
	LoginRateMax    int
	LoginRateWindow time.Duration

	UploadChunkSize     int64
	UploadMaxFileSize   int64
	UploadMaxConcurrent int
	UploadSessionTTL    time.Duration
	UploadFsyncMode     string

	MinFreePercent    float64
	MinFreeBytes      uint64
	StorageQuotaBytes uint64

	FFmpegPath           string
	FFprobePath          string
	JobQueueMaxPending   int
	ProbeConcurrency     int
	ThumbnailConcurrency int
	ThumbnailMaxWidth    int
	ThumbnailMaxHeight   int
	ThumbnailWebPQuality int
	JobTimeout           time.Duration
	ScanOnStart          bool

	StreamDeliveryMode     string
	NginxInternalPrefix    string
	CompletionThresholdPct float64

	GoogleDriveAPIKey string

	OwnerEmails       []string
	SMTPHost          string
	SMTPPort          int
	SMTPUser          string
	SMTPPass          string
	SMTPFromEmail     string
	SMTPFromName      string
	OTPTTL            time.Duration
	OTPResendCooldown time.Duration
	OTPMaxAttempts    int

	LogLevel string
}

// OTPEnabled reports whether passwordless Gmail OTP delivery via SMTP is configured.
func (c Config) OTPEnabled() bool {
	return len(c.OwnerEmails) > 0 && c.SMTPHost != "" && c.SMTPUser != "" && c.SMTPPass != ""
}

// Load reads configuration from process environment variables.
func Load() (Config, error) {
	return LoadFromEnv(os.Getenv)
}

// LoadFromEnv reads and validates configuration using the supplied lookup function.
func LoadFromEnv(getenv func(string) string) (Config, error) {
	cfg := Config{
		ListenAddr:          envOrDefault(getenv, "MEDIAVAULT_LISTEN_ADDR", DefaultListenAddr),
		DataRoot:            strings.TrimSpace(getenv("MEDIAVAULT_DATA_ROOT")),
		DBPath:              strings.TrimSpace(getenv("MEDIAVAULT_DB_PATH")),
		LibraryDir:          strings.TrimSpace(getenv("MEDIAVAULT_LIBRARY_DIR")),
		ComicsDir:           strings.TrimSpace(getenv("MEDIAVAULT_COMICS_DIR")),
		ImagesDir:           strings.TrimSpace(getenv("MEDIAVAULT_IMAGES_DIR")),
		StagingDir:          strings.TrimSpace(getenv("MEDIAVAULT_STAGING_DIR")),
		ThumbnailsDir:       strings.TrimSpace(getenv("MEDIAVAULT_THUMBNAILS_DIR")),
		BackupsDir:          strings.TrimSpace(getenv("MEDIAVAULT_BACKUPS_DIR")),
		SQLiteJournalMode:   strings.ToUpper(envOrDefault(getenv, "MEDIAVAULT_SQLITE_JOURNAL_MODE", DefaultSQLiteJournalMode)),
		CookieSecure:        strings.ToLower(envOrDefault(getenv, "MEDIAVAULT_COOKIE_SECURE", DefaultCookieSecure)),
		CookieDomain:        strings.TrimSpace(getenv("MEDIAVAULT_COOKIE_DOMAIN")),
		SessionTTL:          DefaultSessionTTL,
		LoginRateMax:        DefaultLoginRateMax,
		LoginRateWindow:     DefaultLoginRateWindow,
		UploadChunkSize:     DefaultUploadChunkSize,
		UploadMaxFileSize:   DefaultUploadMaxFileSize,
		UploadMaxConcurrent: DefaultUploadMaxConcurrent,
		UploadSessionTTL:    DefaultUploadSessionTTL,
		UploadFsyncMode:     strings.ToLower(envOrDefault(getenv, "MEDIAVAULT_UPLOAD_FSYNC_MODE", DefaultUploadFsyncMode)),
		MinFreePercent:       DefaultMinFreePercent,
		MinFreeBytes:         DefaultMinFreeBytes,
		StorageQuotaBytes:    DefaultStorageQuotaBytes,
		FFmpegPath:           envOrDefault(getenv, "MEDIAVAULT_FFMPEG_PATH", DefaultFFmpegPath),
		FFprobePath:          envOrDefault(getenv, "MEDIAVAULT_FFPROBE_PATH", DefaultFFprobePath),
		JobQueueMaxPending:   DefaultJobQueueMaxPending,
		ProbeConcurrency:     DefaultProbeConcurrency,
		ThumbnailConcurrency: DefaultThumbnailConcurrency,
		ThumbnailMaxWidth:    DefaultThumbnailMaxWidth,
		ThumbnailMaxHeight:   DefaultThumbnailMaxHeight,
		ThumbnailWebPQuality: DefaultThumbnailWebPQuality,
		JobTimeout:             DefaultJobTimeout,
		ScanOnStart:            DefaultScanOnStart,
		StreamDeliveryMode:     strings.ToLower(envOrDefault(getenv, "MEDIAVAULT_STREAM_DELIVERY_MODE", DefaultStreamDeliveryMode)),
		NginxInternalPrefix:    envOrDefault(getenv, "MEDIAVAULT_NGINX_INTERNAL_PREFIX", DefaultNginxInternalPrefix),
		CompletionThresholdPct: DefaultCompletionThreshold,
		GoogleDriveAPIKey:      strings.TrimSpace(getenv("MEDIAVAULT_GOOGLE_DRIVE_API_KEY")),
		SMTPHost:               strings.TrimSpace(getenv("MEDIAVAULT_SMTP_HOST")),
		SMTPPort:               DefaultSMTPPort,
		SMTPUser:               strings.TrimSpace(getenv("MEDIAVAULT_SMTP_USER")),
		SMTPPass:               strings.TrimSpace(getenv("MEDIAVAULT_SMTP_PASS")),
		SMTPFromEmail:          strings.TrimSpace(getenv("MEDIAVAULT_SMTP_FROM_EMAIL")),
		SMTPFromName:           envOrDefault(getenv, "MEDIAVAULT_SMTP_FROM_NAME", DefaultSMTPFromName),
		OTPTTL:                 DefaultOTPTTL,
		OTPResendCooldown:      DefaultOTPResendCooldown,
		OTPMaxAttempts:         DefaultOTPMaxAttempts,
		LogLevel:               strings.ToLower(envOrDefault(getenv, "MEDIAVAULT_LOG_LEVEL", DefaultLogLevel)),
	}

	if rawEmails := strings.TrimSpace(getenv("MEDIAVAULT_OWNER_EMAILS")); rawEmails != "" {
		for _, part := range strings.Split(rawEmails, ",") {
			if trimmed := strings.ToLower(strings.TrimSpace(part)); trimmed != "" {
				cfg.OwnerEmails = append(cfg.OwnerEmails, trimmed)
			}
		}
	}
	if cfg.SMTPFromEmail == "" {
		cfg.SMTPFromEmail = cfg.SMTPUser
	}

	if rawOrigins := strings.TrimSpace(getenv("MEDIAVAULT_ALLOWED_ORIGINS")); rawOrigins != "" {
		for _, part := range strings.Split(rawOrigins, ",") {
			if trimmed := strings.TrimSpace(part); trimmed != "" {
				cfg.AllowedOrigins = append(cfg.AllowedOrigins, trimmed)
			}
		}
	}

	var err error
	if v := strings.TrimSpace(getenv("MEDIAVAULT_SESSION_TTL")); v != "" {
		if cfg.SessionTTL, err = time.ParseDuration(v); err != nil {
			return Config{}, fmt.Errorf("invalid MEDIAVAULT_SESSION_TTL: %w", err)
		}
	}
	if v := strings.TrimSpace(getenv("MEDIAVAULT_LOGIN_RATE_MAX")); v != "" {
		if cfg.LoginRateMax, err = strconv.Atoi(v); err != nil {
			return Config{}, fmt.Errorf("invalid MEDIAVAULT_LOGIN_RATE_MAX: %w", err)
		}
	}
	if v := strings.TrimSpace(getenv("MEDIAVAULT_LOGIN_RATE_WINDOW")); v != "" {
		if cfg.LoginRateWindow, err = time.ParseDuration(v); err != nil {
			return Config{}, fmt.Errorf("invalid MEDIAVAULT_LOGIN_RATE_WINDOW: %w", err)
		}
	}
	if v := strings.TrimSpace(getenv("MEDIAVAULT_UPLOAD_CHUNK_SIZE")); v != "" {
		if cfg.UploadChunkSize, err = strconv.ParseInt(v, 10, 64); err != nil {
			return Config{}, fmt.Errorf("invalid MEDIAVAULT_UPLOAD_CHUNK_SIZE: %w", err)
		}
	}
	if v := strings.TrimSpace(getenv("MEDIAVAULT_UPLOAD_MAX_FILE_SIZE")); v != "" {
		if cfg.UploadMaxFileSize, err = strconv.ParseInt(v, 10, 64); err != nil {
			return Config{}, fmt.Errorf("invalid MEDIAVAULT_UPLOAD_MAX_FILE_SIZE: %w", err)
		}
	}
	if v := strings.TrimSpace(getenv("MEDIAVAULT_UPLOAD_MAX_CONCURRENT")); v != "" {
		if cfg.UploadMaxConcurrent, err = strconv.Atoi(v); err != nil {
			return Config{}, fmt.Errorf("invalid MEDIAVAULT_UPLOAD_MAX_CONCURRENT: %w", err)
		}
	}
	if v := strings.TrimSpace(getenv("MEDIAVAULT_UPLOAD_SESSION_TTL")); v != "" {
		if cfg.UploadSessionTTL, err = time.ParseDuration(v); err != nil {
			return Config{}, fmt.Errorf("invalid MEDIAVAULT_UPLOAD_SESSION_TTL: %w", err)
		}
	}
	if v := strings.TrimSpace(getenv("MEDIAVAULT_MIN_FREE_PERCENT")); v != "" {
		if cfg.MinFreePercent, err = strconv.ParseFloat(v, 64); err != nil {
			return Config{}, fmt.Errorf("invalid MEDIAVAULT_MIN_FREE_PERCENT: %w", err)
		}
	}
	if v := strings.TrimSpace(getenv("MEDIAVAULT_MIN_FREE_BYTES")); v != "" {
		if cfg.MinFreeBytes, err = strconv.ParseUint(v, 10, 64); err != nil {
			return Config{}, fmt.Errorf("invalid MEDIAVAULT_MIN_FREE_BYTES: %w", err)
		}
	}
	if v := strings.TrimSpace(getenv("MEDIAVAULT_STORAGE_QUOTA_BYTES")); v != "" {
		if cfg.StorageQuotaBytes, err = strconv.ParseUint(v, 10, 64); err != nil {
			return Config{}, fmt.Errorf("invalid MEDIAVAULT_STORAGE_QUOTA_BYTES: %w", err)
		}
	}
	if v := strings.TrimSpace(getenv("MEDIAVAULT_JOB_QUEUE_MAX_PENDING")); v != "" {
		if cfg.JobQueueMaxPending, err = strconv.Atoi(v); err != nil {
			return Config{}, fmt.Errorf("invalid MEDIAVAULT_JOB_QUEUE_MAX_PENDING: %w", err)
		}
	}
	if v := strings.TrimSpace(getenv("MEDIAVAULT_PROBE_CONCURRENCY")); v != "" {
		if cfg.ProbeConcurrency, err = strconv.Atoi(v); err != nil {
			return Config{}, fmt.Errorf("invalid MEDIAVAULT_PROBE_CONCURRENCY: %w", err)
		}
	}
	if v := strings.TrimSpace(getenv("MEDIAVAULT_THUMBNAIL_CONCURRENCY")); v != "" {
		if cfg.ThumbnailConcurrency, err = strconv.Atoi(v); err != nil {
			return Config{}, fmt.Errorf("invalid MEDIAVAULT_THUMBNAIL_CONCURRENCY: %w", err)
		}
	}
	if v := strings.TrimSpace(getenv("MEDIAVAULT_THUMBNAIL_MAX_WIDTH")); v != "" {
		if cfg.ThumbnailMaxWidth, err = strconv.Atoi(v); err != nil {
			return Config{}, fmt.Errorf("invalid MEDIAVAULT_THUMBNAIL_MAX_WIDTH: %w", err)
		}
	}
	if v := strings.TrimSpace(getenv("MEDIAVAULT_THUMBNAIL_MAX_HEIGHT")); v != "" {
		if cfg.ThumbnailMaxHeight, err = strconv.Atoi(v); err != nil {
			return Config{}, fmt.Errorf("invalid MEDIAVAULT_THUMBNAIL_MAX_HEIGHT: %w", err)
		}
	}
	if v := strings.TrimSpace(getenv("MEDIAVAULT_THUMBNAIL_WEBP_QUALITY")); v != "" {
		if cfg.ThumbnailWebPQuality, err = strconv.Atoi(v); err != nil {
			return Config{}, fmt.Errorf("invalid MEDIAVAULT_THUMBNAIL_WEBP_QUALITY: %w", err)
		}
	}
	if v := strings.TrimSpace(getenv("MEDIAVAULT_JOB_TIMEOUT")); v != "" {
		if cfg.JobTimeout, err = time.ParseDuration(v); err != nil {
			return Config{}, fmt.Errorf("invalid MEDIAVAULT_JOB_TIMEOUT: %w", err)
		}
	}
	if v := strings.TrimSpace(getenv("MEDIAVAULT_SCAN_ON_START")); v != "" {
		if cfg.ScanOnStart, err = strconv.ParseBool(v); err != nil {
			return Config{}, fmt.Errorf("invalid MEDIAVAULT_SCAN_ON_START: %w", err)
		}
	}
	if v := strings.TrimSpace(getenv("MEDIAVAULT_COMPLETION_THRESHOLD_PCT")); v != "" {
		if cfg.CompletionThresholdPct, err = strconv.ParseFloat(v, 64); err != nil {
			return Config{}, fmt.Errorf("invalid MEDIAVAULT_COMPLETION_THRESHOLD_PCT: %w", err)
		}
	}
	if v := strings.TrimSpace(getenv("MEDIAVAULT_SMTP_PORT")); v != "" {
		if cfg.SMTPPort, err = strconv.Atoi(v); err != nil {
			return Config{}, fmt.Errorf("invalid MEDIAVAULT_SMTP_PORT: %w", err)
		}
	}
	if v := strings.TrimSpace(getenv("MEDIAVAULT_OTP_TTL")); v != "" {
		if cfg.OTPTTL, err = time.ParseDuration(v); err != nil {
			return Config{}, fmt.Errorf("invalid MEDIAVAULT_OTP_TTL: %w", err)
		}
	}
	if v := strings.TrimSpace(getenv("MEDIAVAULT_OTP_RESEND_COOLDOWN")); v != "" {
		if cfg.OTPResendCooldown, err = time.ParseDuration(v); err != nil {
			return Config{}, fmt.Errorf("invalid MEDIAVAULT_OTP_RESEND_COOLDOWN: %w", err)
		}
	}
	if v := strings.TrimSpace(getenv("MEDIAVAULT_OTP_MAX_ATTEMPTS")); v != "" {
		if cfg.OTPMaxAttempts, err = strconv.Atoi(v); err != nil {
			return Config{}, fmt.Errorf("invalid MEDIAVAULT_OTP_MAX_ATTEMPTS: %w", err)
		}
	}

	if err := cfg.Validate(); err != nil {
		return Config{}, err
	}
	return cfg, nil
}

// Validate checks configuration completeness, filesystem paths, and numeric invariants.
func (c *Config) Validate() error {
	if strings.TrimSpace(c.ListenAddr) == "" {
		return errors.New("MEDIAVAULT_LISTEN_ADDR must not be empty")
	}

	if strings.TrimSpace(c.DataRoot) == "" {
		return errors.New("MEDIAVAULT_DATA_ROOT is required and must point to an explicit local directory")
	}
	cleanRoot := filepath.Clean(c.DataRoot)
	if !filepath.IsAbs(cleanRoot) {
		return fmt.Errorf("MEDIAVAULT_DATA_ROOT must be an absolute path, got %q", c.DataRoot)
	}
	if err := validateDirectoryPath(cleanRoot, "MEDIAVAULT_DATA_ROOT"); err != nil {
		return err
	}
	c.DataRoot = cleanRoot

	if c.LibraryDir == "" {
		c.LibraryDir = filepath.Join(c.DataRoot, "library")
	} else if err := validateSubdirConfig(&c.LibraryDir, "MEDIAVAULT_LIBRARY_DIR"); err != nil {
		return err
	}
	if c.ComicsDir == "" {
		c.ComicsDir = filepath.Join(c.DataRoot, "comics")
	} else if err := validateSubdirConfig(&c.ComicsDir, "MEDIAVAULT_COMICS_DIR"); err != nil {
		return err
	}
	if c.ImagesDir == "" {
		c.ImagesDir = filepath.Join(c.DataRoot, "images")
	} else if err := validateSubdirConfig(&c.ImagesDir, "MEDIAVAULT_IMAGES_DIR"); err != nil {
		return err
	}
	if c.StagingDir == "" {
		c.StagingDir = filepath.Join(c.DataRoot, "staging")
	} else if err := validateSubdirConfig(&c.StagingDir, "MEDIAVAULT_STAGING_DIR"); err != nil {
		return err
	}
	if c.ThumbnailsDir == "" {
		c.ThumbnailsDir = filepath.Join(c.DataRoot, "thumbnails")
	} else if err := validateSubdirConfig(&c.ThumbnailsDir, "MEDIAVAULT_THUMBNAILS_DIR"); err != nil {
		return err
	}
	if c.BackupsDir == "" {
		c.BackupsDir = filepath.Join(c.DataRoot, "backups")
	} else if err := validateSubdirConfig(&c.BackupsDir, "MEDIAVAULT_BACKUPS_DIR"); err != nil {
		return err
	}

	if c.DBPath == "" {
		c.DBPath = filepath.Join(c.DataRoot, "database", "mediavault.db")
	} else {
		cleanDB := filepath.Clean(c.DBPath)
		if !filepath.IsAbs(cleanDB) {
			return fmt.Errorf("MEDIAVAULT_DB_PATH must be an absolute path, got %q", c.DBPath)
		}
		if err := validateFilePath(cleanDB, "MEDIAVAULT_DB_PATH"); err != nil {
			return err
		}
		c.DBPath = cleanDB
	}

	switch c.SQLiteJournalMode {
	case "WAL", "DELETE":
	default:
		return fmt.Errorf("MEDIAVAULT_SQLITE_JOURNAL_MODE must be WAL or DELETE, got %q", c.SQLiteJournalMode)
	}

	switch c.CookieSecure {
	case "auto", "true", "false":
	default:
		return fmt.Errorf("MEDIAVAULT_COOKIE_SECURE must be auto, true, or false, got %q", c.CookieSecure)
	}

	switch c.UploadFsyncMode {
	case "finalize", "chunk", "none":
	default:
		return fmt.Errorf("MEDIAVAULT_UPLOAD_FSYNC_MODE must be finalize, chunk, or none, got %q", c.UploadFsyncMode)
	}

	switch c.LogLevel {
	case "debug", "info", "warn", "error":
	default:
		return fmt.Errorf("MEDIAVAULT_LOG_LEVEL must be debug, info, warn, or error, got %q", c.LogLevel)
	}

	if c.SessionTTL <= 0 {
		return errors.New("MEDIAVAULT_SESSION_TTL must be positive")
	}
	if c.LoginRateMax < 1 {
		return errors.New("MEDIAVAULT_LOGIN_RATE_MAX must be at least 1")
	}
	if c.LoginRateWindow <= 0 {
		return errors.New("MEDIAVAULT_LOGIN_RATE_WINDOW must be positive")
	}
	if c.UploadChunkSize < MinChunkSize || c.UploadChunkSize > MaxChunkSize {
		return fmt.Errorf("MEDIAVAULT_UPLOAD_CHUNK_SIZE must be between %d and %d bytes", MinChunkSize, MaxChunkSize)
	}
	if c.UploadMaxFileSize <= 0 {
		return errors.New("MEDIAVAULT_UPLOAD_MAX_FILE_SIZE must be positive")
	}
	if c.UploadMaxConcurrent < 1 {
		return errors.New("MEDIAVAULT_UPLOAD_MAX_CONCURRENT must be at least 1")
	}
	if c.UploadSessionTTL <= 0 {
		return errors.New("MEDIAVAULT_UPLOAD_SESSION_TTL must be positive")
	}
	if c.MinFreePercent < 0 || c.MinFreePercent > 95 {
		return errors.New("MEDIAVAULT_MIN_FREE_PERCENT must be between 0 and 95")
	}
	if c.StorageQuotaBytes < MinStorageQuotaBytes {
		return fmt.Errorf("MEDIAVAULT_STORAGE_QUOTA_BYTES must be at least %d bytes (1 GiB)", MinStorageQuotaBytes)
	}
	if strings.TrimSpace(c.FFmpegPath) == "" {
		return errors.New("MEDIAVAULT_FFMPEG_PATH must not be empty")
	}
	if strings.TrimSpace(c.FFprobePath) == "" {
		return errors.New("MEDIAVAULT_FFPROBE_PATH must not be empty")
	}
	if c.JobQueueMaxPending < 1 {
		return errors.New("MEDIAVAULT_JOB_QUEUE_MAX_PENDING must be at least 1")
	}
	if c.ProbeConcurrency < 1 {
		return errors.New("MEDIAVAULT_PROBE_CONCURRENCY must be at least 1")
	}
	if c.ThumbnailConcurrency < 1 {
		return errors.New("MEDIAVAULT_THUMBNAIL_CONCURRENCY must be at least 1")
	}
	if c.ThumbnailMaxWidth < 64 || c.ThumbnailMaxWidth > 1920 {
		return errors.New("MEDIAVAULT_THUMBNAIL_MAX_WIDTH must be between 64 and 1920")
	}
	if c.ThumbnailMaxHeight < 64 || c.ThumbnailMaxHeight > 1080 {
		return errors.New("MEDIAVAULT_THUMBNAIL_MAX_HEIGHT must be between 64 and 1080")
	}
	if c.ThumbnailWebPQuality < 1 || c.ThumbnailWebPQuality > 100 {
		return errors.New("MEDIAVAULT_THUMBNAIL_WEBP_QUALITY must be between 1 and 100")
	}
	if c.JobTimeout <= 0 {
		return errors.New("MEDIAVAULT_JOB_TIMEOUT must be positive")
	}
	switch c.StreamDeliveryMode {
	case "go", "x_accel":
	default:
		return fmt.Errorf("MEDIAVAULT_STREAM_DELIVERY_MODE must be go or x_accel, got %q", c.StreamDeliveryMode)
	}
	c.NginxInternalPrefix = strings.TrimRight(strings.TrimSpace(c.NginxInternalPrefix), "/")
	if c.NginxInternalPrefix == "" || !strings.HasPrefix(c.NginxInternalPrefix, "/") || strings.Contains(c.NginxInternalPrefix, "..") {
		return fmt.Errorf("MEDIAVAULT_NGINX_INTERNAL_PREFIX must start with / and not contain .., got %q", c.NginxInternalPrefix)
	}
	if c.CompletionThresholdPct < 50 || c.CompletionThresholdPct > 100 {
		return errors.New("MEDIAVAULT_COMPLETION_THRESHOLD_PCT must be between 50 and 100")
	}
	if c.SMTPPort < 1 || c.SMTPPort > 65535 {
		return errors.New("MEDIAVAULT_SMTP_PORT must be between 1 and 65535")
	}
	if c.OTPTTL <= 0 {
		return errors.New("MEDIAVAULT_OTP_TTL must be positive")
	}
	if c.OTPResendCooldown < 0 {
		return errors.New("MEDIAVAULT_OTP_RESEND_COOLDOWN must be non-negative")
	}
	if c.OTPMaxAttempts < 1 {
		return errors.New("MEDIAVAULT_OTP_MAX_ATTEMPTS must be at least 1")
	}

	return nil
}

func validateSubdirConfig(p *string, name string) error {
	clean := filepath.Clean(*p)
	if !filepath.IsAbs(clean) {
		return fmt.Errorf("%s must be an absolute path, got %q", name, *p)
	}
	if err := validateDirectoryPath(clean, name); err != nil {
		return err
	}
	*p = clean
	return nil
}

func validateDirectoryPath(dirPath, name string) error {
	info, err := os.Lstat(dirPath)
	if err == nil {
		if info.Mode()&os.ModeSymlink != 0 {
			resolved, resErr := os.Stat(dirPath)
			if resErr != nil || !resolved.IsDir() {
				return fmt.Errorf("%s (%q) is not a valid directory", name, dirPath)
			}
			return nil
		}
		if !info.IsDir() {
			return fmt.Errorf("%s (%q) exists and is not a directory", name, dirPath)
		}
		return nil
	}
	if !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("cannot inspect %s (%q): %w", name, dirPath, err)
	}

	parent := filepath.Dir(dirPath)
	pInfo, pErr := os.Stat(parent)
	if pErr != nil {
		return fmt.Errorf("%s (%q) does not exist and its parent %q is inaccessible: %w", name, dirPath, parent, pErr)
	}
	if !pInfo.IsDir() {
		return fmt.Errorf("%s parent %q is not a directory", name, parent)
	}
	return nil
}

func validateFilePath(filePath, name string) error {
	info, err := os.Stat(filePath)
	if err == nil {
		if info.IsDir() {
			return fmt.Errorf("%s (%q) points to a directory instead of a file", name, filePath)
		}
		return nil
	}
	if !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("cannot inspect %s (%q): %w", name, filePath, err)
	}

	parent := filepath.Dir(filePath)
	pInfo, pErr := os.Stat(parent)
	if pErr == nil {
		if !pInfo.IsDir() {
			return fmt.Errorf("%s parent %q is not a directory", name, parent)
		}
		return nil
	}
	if !errors.Is(pErr, os.ErrNotExist) {
		return fmt.Errorf("cannot inspect parent of %s (%q): %w", name, parent, pErr)
	}

	// Allow one missing parent directory level (e.g., <DataRoot>/database) if grandparent exists.
	grandparent := filepath.Dir(parent)
	gpInfo, gpErr := os.Stat(grandparent)
	if gpErr != nil || !gpInfo.IsDir() {
		return fmt.Errorf("%s parent %q cannot be created because %q does not exist or is not a directory", name, parent, grandparent)
	}
	return nil
}

func envOrDefault(getenv func(string) string, key, fallback string) string {
	if v := strings.TrimSpace(getenv(key)); v != "" {
		return v
	}
	return fallback
}
