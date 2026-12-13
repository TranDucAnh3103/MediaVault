package streaming

import (
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"

	"mediavault/internal/storage"
)

const (
	ModeGo              = "go"
	ModeXAccel          = "x_accel"
	defaultStreamChunk  = int64(4 * 1024 * 1024)  // 4 MiB bounded HTTP 206 chunk per range request
	maxBoostedChunk     = int64(32 * 1024 * 1024) // 32 MiB cap for boosted playback
)

// ErrFileMissing indicates the authorized media file is absent on disk.
var ErrFileMissing = errors.New("media file missing on disk")

// Deliverer serves authorized media bytes via Go http.ServeContent or NGINX X-Accel-Redirect.
type Deliverer struct {
	mode          string
	nginxPrefix   string
	store         *storage.Manager
	onActiveDelta func(delta int32)
	chunkBytes    atomic.Int64
	boostMultX100 atomic.Int64 // stored as multiplier * 100 (e.g. 150 = 1.50x)
}

// NewDeliverer constructs a Deliverer for the configured delivery mode.
func NewDeliverer(mode, nginxPrefix string, store *storage.Manager, onActiveDelta func(delta int32)) *Deliverer {
	if mode != ModeXAccel {
		mode = ModeGo
	}
	nginxPrefix = strings.TrimRight(strings.TrimSpace(nginxPrefix), "/")
	if nginxPrefix == "" {
		nginxPrefix = "/_media_internal"
	}
	d := &Deliverer{
		mode:          mode,
		nginxPrefix:   nginxPrefix,
		store:         store,
		onActiveDelta: onActiveDelta,
	}
	d.chunkBytes.Store(defaultStreamChunk)
	d.boostMultX100.Store(150)
	return d
}

// SetChunkBytes updates the base bounded HTTP 206 chunk size at runtime.
func (d *Deliverer) SetChunkBytes(bytes int64) {
	if bytes >= 512*1024 && bytes <= maxBoostedChunk {
		d.chunkBytes.Store(bytes)
	}
}

// SetBoostMultiplier updates the 2x-mode prefetch chunk multiplier (e.g. 1.0, 1.5, 2.0) at runtime.
func (d *Deliverer) SetBoostMultiplier(mult float64) {
	if mult < 1.0 {
		mult = 1.0
	}
	if mult > 2.5 {
		mult = 2.5
	}
	d.boostMultX100.Store(int64(mult * 100))
}

// ServeMedia streams an authorized storageKey via Go Range serving or NGINX internal redirect.
func (d *Deliverer) ServeMedia(w http.ResponseWriter, r *http.Request, storageKey, mimeType, safeFilename string) error {
	absPath, err := d.store.ResolveLibraryPath(storageKey)
	if err != nil {
		return err
	}

	info, err := os.Lstat(absPath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return ErrFileMissing
		}
		return err
	}
	if info.Mode()&os.ModeSymlink != 0 {
		return storage.ErrSymlinkNotAllowed
	}
	if !info.Mode().IsRegular() {
		return storage.ErrInvalidStorageKey
	}

	resolvedMIME := resolveMIME(mimeType, storageKey)
	w.Header().Set("Content-Type", resolvedMIME)
	w.Header().Set("Accept-Ranges", "bytes")
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Disposition", "inline")

	if d.mode == ModeXAccel {
		rel := strings.TrimPrefix(storageKey, "library/")
		parts := strings.Split(rel, "/")
		for i, p := range parts {
			parts[i] = url.PathEscape(p)
		}
		w.Header().Set("X-Accel-Redirect", d.nginxPrefix+"/"+strings.Join(parts, "/"))
		w.WriteHeader(http.StatusOK)
		return nil
	}

	f, err := d.store.OpenLibraryForRead(storageKey)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return ErrFileMissing
		}
		return err
	}
	defer f.Close()

	if d.onActiveDelta != nil {
		d.onActiveDelta(1)
		defer d.onActiveDelta(-1)
	}

	if strings.TrimSpace(safeFilename) == "" {
		safeFilename = "media" + filepath.Ext(storageKey)
	}
	reqToServe := r
	if r.Method == http.MethodGet {
		effectiveChunk := d.effectiveChunkBytes(r)
		if clampedRange, ok := clampRangeHeader(r.Header.Get("Range"), info.Size(), effectiveChunk); ok {
			cloned := r.Clone(r.Context())
			cloned.Header.Set("Range", clampedRange)
			reqToServe = cloned
		}
	}
	http.ServeContent(w, reqToServe, safeFilename, info.ModTime(), f)
	return nil
}

func (d *Deliverer) effectiveChunkBytes(r *http.Request) int64 {
	base := d.chunkBytes.Load()
	if base <= 0 {
		base = defaultStreamChunk
	}
	boosted := false
	if q := r.URL.Query(); q != nil {
		if rawBoost := strings.TrimSpace(q.Get("boost")); rawBoost != "" {
			if v, err := strconv.ParseFloat(rawBoost, 64); err == nil && v > 1.0 {
				boosted = true
			}
		} else if rawSpeed := strings.TrimSpace(q.Get("speed")); rawSpeed != "" {
			if v, err := strconv.ParseFloat(rawSpeed, 64); err == nil && v >= 1.75 {
				boosted = true
			}
		}
	}
	if !boosted {
		if c, err := r.Cookie("mv_stream_boost"); err == nil {
			if v, perr := strconv.ParseFloat(strings.TrimSpace(c.Value), 64); perr == nil && v > 1.0 {
				boosted = true
			}
		}
	}
	if !boosted {
		return base
	}
	multX100 := d.boostMultX100.Load()
	if multX100 <= 100 {
		return base
	}
	scaled := (base * multX100) / 100
	if scaled > maxBoostedChunk {
		scaled = maxBoostedChunk
	}
	if scaled < base {
		return base
	}
	return scaled
}

// clampRangeHeader caps open-ended or oversized single byte ranges to maxChunkBytes so video playback fetches incrementally.
func clampRangeHeader(rawRange string, totalSize, maxChunkBytes int64) (string, bool) {
	if totalSize <= 0 || maxChunkBytes <= 0 {
		return "", false
	}
	trimmed := strings.TrimSpace(rawRange)
	if trimmed == "" || !strings.HasPrefix(strings.ToLower(trimmed), "bytes=") {
		return "", false
	}
	spec := strings.TrimSpace(trimmed[len("bytes="):])
	// Leave multi-range headers or suffix-byte-ranges ("-500") untouched.
	if spec == "" || strings.Contains(spec, ",") || strings.HasPrefix(spec, "-") {
		return "", false
	}
	dashIdx := strings.IndexByte(spec, '-')
	if dashIdx <= 0 {
		return "", false
	}
	start, err := strconv.ParseInt(strings.TrimSpace(spec[:dashIdx]), 10, 64)
	if err != nil || start < 0 || start >= totalSize {
		return "", false
	}
	endPart := strings.TrimSpace(spec[dashIdx+1:])
	maxEnd := start + maxChunkBytes - 1
	if maxEnd >= totalSize {
		maxEnd = totalSize - 1
	}

	if endPart == "" {
		return fmt.Sprintf("bytes=%d-%d", start, maxEnd), true
	}
	reqEnd, err := strconv.ParseInt(endPart, 10, 64)
	if err != nil || reqEnd < start {
		return "", false
	}
	if reqEnd > maxEnd {
		return fmt.Sprintf("bytes=%d-%d", start, maxEnd), true
	}
	return "", false
}

func resolveMIME(mimeType, storageKey string) string {
	if trimmed := strings.TrimSpace(mimeType); trimmed != "" {
		return trimmed
	}
	switch strings.ToLower(filepath.Ext(storageKey)) {
	case ".mp4", ".m4v":
		return "video/mp4"
	case ".mkv":
		return "video/x-matroska"
	case ".webm":
		return "video/webm"
	case ".mov":
		return "video/quicktime"
	case ".avi":
		return "video/x-msvideo"
	default:
		return "application/octet-stream"
	}
}
