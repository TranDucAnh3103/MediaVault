package streaming

import (
	"errors"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"

	"mediavault/internal/storage"
)

const (
	ModeGo     = "go"
	ModeXAccel = "x_accel"
)

// ErrFileMissing indicates the authorized media file is absent on disk.
var ErrFileMissing = errors.New("media file missing on disk")

// Deliverer serves authorized media bytes via Go http.ServeContent or NGINX X-Accel-Redirect.
type Deliverer struct {
	mode          string
	nginxPrefix   string
	store         *storage.Manager
	onActiveDelta func(delta int32)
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
	return &Deliverer{
		mode:          mode,
		nginxPrefix:   nginxPrefix,
		store:         store,
		onActiveDelta: onActiveDelta,
	}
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
	http.ServeContent(w, r, safeFilename, info.ModTime(), f)
	return nil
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
