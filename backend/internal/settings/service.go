package settings

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"sync"
	"time"

	"mediavault/internal/database"
)

const runtimeSettingsKey = "runtime_settings_v1"

var ErrInvalidSetting = errors.New("invalid runtime setting value")

// ThumbnailSpec maps a preset key to concrete dimensions and JPEG/WebP quality.
type ThumbnailSpec struct {
	Key       string `json:"key"`
	Label     string `json:"label"`
	MaxWidth  int    `json:"max_width"`
	MaxHeight int    `json:"max_height"`
	Quality   int    `json:"quality"`
}

// ChoiceOption represents a human-labeled discrete preset choice.
type ChoiceOption[T any] struct {
	Value T      `json:"value"`
	Label string `json:"label"`
}

// RuntimeSettings holds all admin-configurable runtime settings persisted in SQLite.
type RuntimeSettings struct {
	StreamChunkMB         int     `json:"stream_chunk_mb"`
	X2BoostMultiplier     float64 `json:"x2_boost_multiplier"`
	DefaultPlaybackRate   float64 `json:"default_playback_rate"`
	AutoplayNextDefault   bool    `json:"autoplay_next_default"`
	CompletionThresholdPct int    `json:"completion_threshold_pct"`
	ThumbnailPreset       string  `json:"thumbnail_preset"`
	LibraryPageSize       int     `json:"library_page_size"`
	ComicsPageSize        int     `json:"comics_page_size"`
	ImagesPageSize        int     `json:"images_page_size"`
	ComicWindowSize       int     `json:"comic_window_size"`
	ComicDefaultMode      string  `json:"comic_default_mode"`
	UploadChunkMB         int     `json:"upload_chunk_mb"`
	ComicUploadBatchFiles int     `json:"comic_upload_batch_files"`
	ComicUploadBatchMB    int     `json:"comic_upload_batch_mb"`
	JobTimeoutSeconds     int     `json:"job_timeout_seconds"`
}

// SettingsOptions describes every valid discrete option for the Settings UI.
type SettingsOptions struct {
	StreamChunkMB         []ChoiceOption[int]     `json:"stream_chunk_mb"`
	X2BoostMultiplier     []ChoiceOption[float64] `json:"x2_boost_multiplier"`
	DefaultPlaybackRate   []ChoiceOption[float64] `json:"default_playback_rate"`
	CompletionThresholdPct []ChoiceOption[int]    `json:"completion_threshold_pct"`
	ThumbnailPreset       []ThumbnailSpec         `json:"thumbnail_preset"`
	LibraryPageSize       []ChoiceOption[int]     `json:"library_page_size"`
	ComicsPageSize        []ChoiceOption[int]     `json:"comics_page_size"`
	ImagesPageSize        []ChoiceOption[int]     `json:"images_page_size"`
	ComicWindowSize       []ChoiceOption[int]     `json:"comic_window_size"`
	ComicDefaultMode      []ChoiceOption[string]  `json:"comic_default_mode"`
	UploadChunkMB         []ChoiceOption[int]     `json:"upload_chunk_mb"`
	ComicUploadBatchFiles []ChoiceOption[int]     `json:"comic_upload_batch_files"`
	ComicUploadBatchMB    []ChoiceOption[int]     `json:"comic_upload_batch_mb"`
	JobTimeoutSeconds     []ChoiceOption[int]     `json:"job_timeout_seconds"`
}

// ClientSettings contains the subset of runtime settings needed by the web client.
type ClientSettings struct {
	StreamChunkMB         int     `json:"stream_chunk_mb"`
	X2BoostMultiplier     float64 `json:"x2_boost_multiplier"`
	DefaultPlaybackRate   float64 `json:"default_playback_rate"`
	AutoplayNextDefault   bool    `json:"autoplay_next_default"`
	ThumbnailPreset       string  `json:"thumbnail_preset"`
	LibraryPageSize       int     `json:"library_page_size"`
	ComicsPageSize        int     `json:"comics_page_size"`
	ImagesPageSize        int     `json:"images_page_size"`
	ComicWindowSize       int     `json:"comic_window_size"`
	ComicDefaultMode      string  `json:"comic_default_mode"`
	UploadChunkMB         int     `json:"upload_chunk_mb"`
	ComicUploadBatchFiles int     `json:"comic_upload_batch_files"`
	ComicUploadBatchMB    int     `json:"comic_upload_batch_mb"`
}

var thumbnailSpecs = []ThumbnailSpec{
	{Key: "low", Label: "Nhẹ (320×180 · Q55)", MaxWidth: 320, MaxHeight: 180, Quality: 55},
	{Key: "balanced", Label: "Cân bằng (480×270 · Q65)", MaxWidth: 480, MaxHeight: 270, Quality: 65},
	{Key: "standard", Label: "Tiêu chuẩn (640×360 · Q75)", MaxWidth: 640, MaxHeight: 360, Quality: 75},
	{Key: "high", Label: "Nét (854×480 · Q82)", MaxWidth: 854, MaxHeight: 480, Quality: 82},
}

// DefaultSettings returns the out-of-the-box runtime settings.
func DefaultSettings() RuntimeSettings {
	return RuntimeSettings{
		StreamChunkMB:          4,
		X2BoostMultiplier:      1.5,
		DefaultPlaybackRate:    1.0,
		AutoplayNextDefault:    true,
		CompletionThresholdPct: 95,
		ThumbnailPreset:        "balanced",
		LibraryPageSize:        12,
		ComicsPageSize:         24,
		ImagesPageSize:         24,
		ComicWindowSize:        10,
		ComicDefaultMode:       "strip",
		UploadChunkMB:          4,
		ComicUploadBatchFiles:  6,
		ComicUploadBatchMB:     8,
		JobTimeoutSeconds:      60,
	}
}

// AvailableOptions returns the strict allowlisted UI options for every setting.
func AvailableOptions() SettingsOptions {
	return SettingsOptions{
		StreamChunkMB: []ChoiceOption[int]{
			{Value: 2, Label: "2 MiB (Tiết kiệm HDD)"},
			{Value: 4, Label: "4 MiB (Mặc định)"},
			{Value: 6, Label: "6 MiB"},
			{Value: 8, Label: "8 MiB (Nhanh)"},
			{Value: 12, Label: "12 MiB"},
			{Value: 16, Label: "16 MiB (Tối đa)"},
		},
		X2BoostMultiplier: []ChoiceOption[float64]{
			{Value: 1.0, Label: "1.0× (Không tăng đệm)"},
			{Value: 1.5, Label: "1.5× (Khuyên dùng khi xem 2×)"},
			{Value: 2.0, Label: "2.0× (Đệm gấp đôi)"},
		},
		DefaultPlaybackRate: []ChoiceOption[float64]{
			{Value: 0.75, Label: "0.75×"},
			{Value: 1.0, Label: "1.0× (Bình thường)"},
			{Value: 1.25, Label: "1.25×"},
			{Value: 1.5, Label: "1.5×"},
			{Value: 2.0, Label: "2.0×"},
		},
		CompletionThresholdPct: []ChoiceOption[int]{
			{Value: 85, Label: "85%"},
			{Value: 90, Label: "90%"},
			{Value: 95, Label: "95% (Mặc định)"},
			{Value: 98, Label: "98%"},
		},
		ThumbnailPreset: append([]ThumbnailSpec(nil), thumbnailSpecs...),
		LibraryPageSize: []ChoiceOption[int]{
			{Value: 12, Label: "12 video / trang"},
			{Value: 24, Label: "24 video / trang"},
			{Value: 36, Label: "36 video / trang"},
			{Value: 48, Label: "48 video / trang"},
		},
		ComicsPageSize: []ChoiceOption[int]{
			{Value: 12, Label: "12 truyện / trang"},
			{Value: 24, Label: "24 truyện / trang"},
			{Value: 36, Label: "36 truyện / trang"},
			{Value: 48, Label: "48 truyện / trang"},
		},
		ImagesPageSize: []ChoiceOption[int]{
			{Value: 24, Label: "24 ảnh / trang"},
			{Value: 36, Label: "36 ảnh / trang"},
			{Value: 48, Label: "48 ảnh / trang"},
			{Value: 60, Label: "60 ảnh / trang"},
		},
		ComicWindowSize: []ChoiceOption[int]{
			{Value: 6, Label: "6 ảnh / lượt"},
			{Value: 10, Label: "10 ảnh / lượt (Mặc định)"},
			{Value: 14, Label: "14 ảnh / lượt"},
			{Value: 20, Label: "20 ảnh / lượt"},
		},
		ComicDefaultMode: []ChoiceOption[string]{
			{Value: "strip", Label: "Cuộn dọc (Strip)"},
			{Value: "single", Label: "Từng trang"},
		},
		UploadChunkMB: []ChoiceOption[int]{
			{Value: 2, Label: "2 MiB / đoạn"},
			{Value: 4, Label: "4 MiB / đoạn (Mặc định)"},
			{Value: 8, Label: "8 MiB / đoạn"},
			{Value: 16, Label: "16 MiB / đoạn"},
		},
		ComicUploadBatchFiles: []ChoiceOption[int]{
			{Value: 2, Label: "2 ảnh / gói"},
			{Value: 4, Label: "4 ảnh / gói"},
			{Value: 6, Label: "6 ảnh / gói (Mặc định)"},
			{Value: 8, Label: "8 ảnh / gói"},
		},
		ComicUploadBatchMB: []ChoiceOption[int]{
			{Value: 4, Label: "4 MiB / gói"},
			{Value: 8, Label: "8 MiB / gói (Mặc định)"},
			{Value: 16, Label: "16 MiB / gói"},
			{Value: 24, Label: "24 MiB / gói"},
		},
		JobTimeoutSeconds: []ChoiceOption[int]{
			{Value: 30, Label: "30 giây"},
			{Value: 60, Label: "60 giây (Mặc định)"},
			{Value: 120, Label: "120 giây"},
			{Value: 180, Label: "180 giây"},
		},
	}
}

// ThumbnailSpecFor returns the spec matching presetKey (or the balanced default).
func ThumbnailSpecFor(presetKey string) ThumbnailSpec {
	for _, spec := range thumbnailSpecs {
		if spec.Key == presetKey {
			return spec
		}
	}
	return thumbnailSpecs[1]
}

// Service manages persisted runtime settings and live service hot-reload callbacks.
type Service struct {
	db      *database.DB
	mu      sync.RWMutex
	current RuntimeSettings
	onApply func(RuntimeSettings)
}

// NewService constructs a runtime settings Service initialized with defaults.
func NewService(db *database.DB) *Service {
	return &Service{
		db:      db,
		current: DefaultSettings(),
	}
}

// SetOnApply registers a hook invoked whenever settings are loaded or updated.
func (s *Service) SetOnApply(fn func(RuntimeSettings)) {
	s.mu.Lock()
	s.onApply = fn
	cur := s.current
	s.mu.Unlock()
	if fn != nil {
		fn(cur)
	}
}

// Load reads persisted settings from SQLite (falling back to defaults) and applies them.
func (s *Service) Load(ctx context.Context) (RuntimeSettings, error) {
	def := DefaultSettings()
	if s.db == nil {
		return def, nil
	}
	var raw string
	err := s.db.SQL.QueryRowContext(ctx, `SELECT value FROM app_settings WHERE key = ?`, runtimeSettingsKey).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		s.mu.Lock()
		s.current = def
		fn := s.onApply
		s.mu.Unlock()
		if fn != nil {
			fn(def)
		}
		return def, nil
	}
	if err != nil {
		return def, fmt.Errorf("load runtime settings: %w", err)
	}

	merged := def
	if uerr := json.Unmarshal([]byte(raw), &merged); uerr == nil {
		if verr := Validate(merged); verr != nil {
			merged = def
		}
	}
	s.mu.Lock()
	s.current = merged
	fn := s.onApply
	s.mu.Unlock()
	if fn != nil {
		fn(merged)
	}
	return merged, nil
}

// Get returns the current in-memory RuntimeSettings snapshot.
func (s *Service) Get() RuntimeSettings {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.current
}

// ClientView returns the client-relevant subset of a RuntimeSettings struct.
func (st RuntimeSettings) ClientView() ClientSettings {
	return ClientSettings{
		StreamChunkMB:         st.StreamChunkMB,
		X2BoostMultiplier:     st.X2BoostMultiplier,
		DefaultPlaybackRate:   st.DefaultPlaybackRate,
		AutoplayNextDefault:   st.AutoplayNextDefault,
		ThumbnailPreset:       st.ThumbnailPreset,
		LibraryPageSize:       st.LibraryPageSize,
		ComicsPageSize:        st.ComicsPageSize,
		ImagesPageSize:        st.ImagesPageSize,
		ComicWindowSize:       st.ComicWindowSize,
		ComicDefaultMode:      st.ComicDefaultMode,
		UploadChunkMB:         st.UploadChunkMB,
		ComicUploadBatchFiles: st.ComicUploadBatchFiles,
		ComicUploadBatchMB:    st.ComicUploadBatchMB,
	}
}

// ClientView returns the client-relevant subset of settings.
func (s *Service) ClientView() ClientSettings {
	return s.Get().ClientView()
}

// Update validates next settings against allowlists, persists to SQLite, and applies live hooks.
func (s *Service) Update(ctx context.Context, next RuntimeSettings) (RuntimeSettings, error) {
	if err := Validate(next); err != nil {
		return RuntimeSettings{}, err
	}
	raw, err := json.Marshal(next)
	if err != nil {
		return RuntimeSettings{}, fmt.Errorf("marshal settings: %w", err)
	}
	if s.db != nil {
		nowStr := time.Now().UTC().Format(time.RFC3339Nano)
		if err := database.RetryBusy(ctx, func() error {
			_, err := s.db.SQL.ExecContext(ctx, `
				INSERT INTO app_settings (key, value, updated_at)
				VALUES (?, ?, ?)
				ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
				runtimeSettingsKey, string(raw), nowStr,
			)
			return err
		}); err != nil {
			return RuntimeSettings{}, fmt.Errorf("persist runtime settings: %w", err)
		}
	}

	s.mu.Lock()
	s.current = next
	fn := s.onApply
	s.mu.Unlock()
	if fn != nil {
		fn(next)
	}
	return next, nil
}

// Validate checks every field of RuntimeSettings against strict server-side allowlists.
func Validate(st RuntimeSettings) error {
	if !inIntSet(st.StreamChunkMB, 2, 4, 6, 8, 12, 16) {
		return fmt.Errorf("%w: stream_chunk_mb=%d", ErrInvalidSetting, st.StreamChunkMB)
	}
	if !inFloatSet(st.X2BoostMultiplier, 1.0, 1.5, 2.0) {
		return fmt.Errorf("%w: x2_boost_multiplier=%v", ErrInvalidSetting, st.X2BoostMultiplier)
	}
	if !inFloatSet(st.DefaultPlaybackRate, 0.75, 1.0, 1.25, 1.5, 2.0) {
		return fmt.Errorf("%w: default_playback_rate=%v", ErrInvalidSetting, st.DefaultPlaybackRate)
	}
	if !inIntSet(st.CompletionThresholdPct, 85, 90, 95, 98) {
		return fmt.Errorf("%w: completion_threshold_pct=%d", ErrInvalidSetting, st.CompletionThresholdPct)
	}
	if !isValidThumbPreset(st.ThumbnailPreset) {
		return fmt.Errorf("%w: thumbnail_preset=%q", ErrInvalidSetting, st.ThumbnailPreset)
	}
	if !inIntSet(st.LibraryPageSize, 12, 24, 36, 48) {
		return fmt.Errorf("%w: library_page_size=%d", ErrInvalidSetting, st.LibraryPageSize)
	}
	if !inIntSet(st.ComicsPageSize, 12, 24, 36, 48) {
		return fmt.Errorf("%w: comics_page_size=%d", ErrInvalidSetting, st.ComicsPageSize)
	}
	if !inIntSet(st.ImagesPageSize, 24, 36, 48, 60) {
		return fmt.Errorf("%w: images_page_size=%d", ErrInvalidSetting, st.ImagesPageSize)
	}
	if !inIntSet(st.ComicWindowSize, 6, 10, 14, 20) {
		return fmt.Errorf("%w: comic_window_size=%d", ErrInvalidSetting, st.ComicWindowSize)
	}
	if st.ComicDefaultMode != "strip" && st.ComicDefaultMode != "single" {
		return fmt.Errorf("%w: comic_default_mode=%q", ErrInvalidSetting, st.ComicDefaultMode)
	}
	if !inIntSet(st.UploadChunkMB, 2, 4, 8, 16) {
		return fmt.Errorf("%w: upload_chunk_mb=%d", ErrInvalidSetting, st.UploadChunkMB)
	}
	if !inIntSet(st.ComicUploadBatchFiles, 2, 4, 6, 8) {
		return fmt.Errorf("%w: comic_upload_batch_files=%d", ErrInvalidSetting, st.ComicUploadBatchFiles)
	}
	if !inIntSet(st.ComicUploadBatchMB, 4, 8, 16, 24) {
		return fmt.Errorf("%w: comic_upload_batch_mb=%d", ErrInvalidSetting, st.ComicUploadBatchMB)
	}
	if !inIntSet(st.JobTimeoutSeconds, 30, 60, 120, 180) {
		return fmt.Errorf("%w: job_timeout_seconds=%d", ErrInvalidSetting, st.JobTimeoutSeconds)
	}
	return nil
}

func inIntSet(v int, allowed ...int) bool {
	for _, a := range allowed {
		if v == a {
			return true
		}
	}
	return false
}

func inFloatSet(v float64, allowed ...float64) bool {
	for _, a := range allowed {
		if v == a {
			return true
		}
	}
	return false
}

func isValidThumbPreset(k string) bool {
	for _, spec := range thumbnailSpecs {
		if spec.Key == k {
			return true
		}
	}
	return false
}
