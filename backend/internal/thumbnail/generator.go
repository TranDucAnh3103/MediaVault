package thumbnail

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"image/jpeg"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"golang.org/x/image/webp"

	"mediavault/internal/storage"
)

const maxFFmpegStderrBytes = 64 << 10 // 64 KiB

var ErrThumbnailFailed = errors.New("thumbnail generation failed")

// Options configures poster generation.
type Options struct {
	FFmpegPath     string
	MaxWidth       int
	MaxHeight      int
	WebPQuality    int
	ForceDisableWebP bool
}

// Result describes a successfully generated and verified poster image.
type Result struct {
	ThumbnailKey string
	MIME         string
	Format       string
	Width        int
	Height       int
	SizeBytes    int64
	DurationMs   int64
}

// Generator creates standard WebP posters (with JPEG fallback) via FFmpeg.
type Generator struct {
	storage *storage.Manager
	optsMu  sync.RWMutex
	opts    Options

	webpOnce sync.Once
	hasWebP  bool
	webpErr  error

	beforeRenameHook func() error
}

// NewGenerator constructs a thumbnail Generator.
func NewGenerator(store *storage.Manager, opts Options) *Generator {
	if strings.TrimSpace(opts.FFmpegPath) == "" {
		opts.FFmpegPath = "ffmpeg"
	}
	if opts.MaxWidth <= 0 {
		opts.MaxWidth = 640
	}
	if opts.MaxHeight <= 0 {
		opts.MaxHeight = 360
	}
	if opts.WebPQuality <= 0 || opts.WebPQuality > 100 {
		opts.WebPQuality = 78
	}
	return &Generator{
		storage: store,
		opts:    opts,
	}
}

// SetPreset updates thumbnail dimensions and quality at runtime.
func (g *Generator) SetPreset(maxWidth, maxHeight, quality int) {
	g.optsMu.Lock()
	defer g.optsMu.Unlock()
	if maxWidth >= 64 && maxWidth <= 1920 {
		g.opts.MaxWidth = maxWidth
	}
	if maxHeight >= 64 && maxHeight <= 1080 {
		g.opts.MaxHeight = maxHeight
	}
	if quality >= 1 && quality <= 100 {
		g.opts.WebPQuality = quality
	}
}

// Preset returns the current thumbnail dimensions and quality.
func (g *Generator) Preset() (maxWidth, maxHeight, quality int) {
	g.optsMu.RLock()
	defer g.optsMu.RUnlock()
	return g.opts.MaxWidth, g.opts.MaxHeight, g.opts.WebPQuality
}

// SetBeforeRenameHookForTest injects a hook right before atomic rename (for AC-03-09).
func (g *Generator) SetBeforeRenameHookForTest(fn func() error) {
	g.beforeRenameHook = fn
}

// CheckAvailable verifies ffmpeg exists and returns its first version line + libwebp support.
func (g *Generator) CheckAvailable(ctx context.Context) (versionLine string, webpSupported bool, err error) {
	cmd := exec.CommandContext(ctx, g.opts.FFmpegPath, "-version")
	var out limitedBuffer
	out.limit = 4096
	cmd.Stdout = &out
	cmd.Stderr = &out
	if err := cmd.Run(); err != nil {
		return "", false, fmt.Errorf("run ffmpeg -version: %w", err)
	}
	line, _, _ := strings.Cut(out.String(), "\n")
	supported, err := g.SupportsWebP(ctx)
	return strings.TrimSpace(line), supported, err
}

// SupportsWebP detects whether the configured FFmpeg binary includes the libwebp encoder.
func (g *Generator) SupportsWebP(ctx context.Context) (bool, error) {
	if g.opts.ForceDisableWebP {
		return false, nil
	}
	g.webpOnce.Do(func() {
		cmd := exec.CommandContext(ctx, g.opts.FFmpegPath, "-hide_banner", "-encoders")
		var out limitedBuffer
		out.limit = 256 << 10
		cmd.Stdout = &out
		cmd.Stderr = &out
		if err := cmd.Run(); err != nil {
			g.webpErr = err
			g.hasWebP = false
			return
		}
		g.hasWebP = strings.Contains(out.String(), "libwebp")
	})
	return g.hasWebP, g.webpErr
}

// ComputeSeekSeconds picks ~10% of duration for normal videos, or 0s for short/unknown videos.
func ComputeSeekSeconds(durationMs int64) float64 {
	if durationMs < 2000 {
		return 0.0
	}
	return (float64(durationMs) / 1000.0) * 0.10
}

// Generate extracts one poster frame, validates dimensions/decoding, and atomically commits it.
func (g *Generator) Generate(ctx context.Context, mediaID, inputAbsPath string, durationMs int64) (Result, error) {
	start := time.Now()
	useWebP, err := g.SupportsWebP(ctx)
	if err != nil {
		return Result{}, fmt.Errorf("%w: detect encoders: %v", ErrThumbnailFailed, err)
	}

	ext := ".jpg"
	mimeType := "image/jpeg"
	format := "jpeg"
	if useWebP {
		ext = ".webp"
		mimeType = "image/webp"
		format = "webp"
	}

	tempKey, err := g.storage.NewThumbnailTempKey(mediaID, ext)
	if err != nil {
		return Result{}, err
	}
	finalKey, err := g.storage.NewThumbnailKey(mediaID, ext)
	if err != nil {
		return Result{}, err
	}
	tempAbs, err := g.storage.EnsureThumbnailParentDir(tempKey)
	if err != nil {
		return Result{}, err
	}

	committed := false
	defer func() {
		if !committed {
			_ = g.storage.RemoveThumbnail(tempKey)
		}
	}()

	seekSec := ComputeSeekSeconds(durationMs)
	if err := g.extractOnce(ctx, inputAbsPath, tempAbs, seekSec, useWebP); err != nil {
		if seekSec > 0 && ctx.Err() == nil {
			_ = os.Remove(tempAbs)
			if retryErr := g.extractOnce(ctx, inputAbsPath, tempAbs, 0.0, useWebP); retryErr != nil {
				return Result{}, retryErr
			}
		} else {
			return Result{}, err
		}
	}

	w, h, sizeBytes, err := g.verifyTempImage(tempAbs, useWebP)
	if err != nil && seekSec > 0 && ctx.Err() == nil {
		_ = os.Remove(tempAbs)
		if retryErr := g.extractOnce(ctx, inputAbsPath, tempAbs, 0.0, useWebP); retryErr == nil {
			w, h, sizeBytes, err = g.verifyTempImage(tempAbs, useWebP)
		}
	}
	if err != nil {
		return Result{}, err
	}

	if g.beforeRenameHook != nil {
		if err := g.beforeRenameHook(); err != nil {
			return Result{}, err
		}
	}

	if err := g.storage.CommitThumbnailTemp(tempKey, finalKey); err != nil {
		return Result{}, err
	}
	committed = true

	return Result{
		ThumbnailKey: finalKey,
		MIME:         mimeType,
		Format:       format,
		Width:        w,
		Height:       h,
		SizeBytes:    sizeBytes,
		DurationMs:   time.Since(start).Milliseconds(),
	}, nil
}

func (g *Generator) extractOnce(ctx context.Context, inputAbsPath, tempAbs string, seekSec float64, useWebP bool) error {
	maxW, maxH, webpQ := g.Preset()
	vf := fmt.Sprintf("scale=w='min(%d,iw)':h='min(%d,ih)':force_original_aspect_ratio=decrease", maxW, maxH)
	args := []string{
		"-hide_banner",
		"-loglevel", "error",
		"-y",
		"-ss", fmt.Sprintf("%.3f", seekSec),
		"-i", inputAbsPath,
		"-map", "0:v:0",
		"-frames:v", "1",
		"-vf", vf,
		"-threads", "1",
	}
	if useWebP {
		args = append(args, "-c:v", "libwebp", "-quality", fmt.Sprintf("%d", webpQ), "-compression_level", "4")
	} else {
		args = append(args, "-c:v", "mjpeg", "-q:v", "4")
	}
	args = append(args, tempAbs)

	cmd := exec.CommandContext(ctx, g.opts.FFmpegPath, args...)
	stderr := &limitedBuffer{limit: maxFFmpegStderrBytes}
	cmd.Stdout = &limitedBuffer{limit: 4096}
	cmd.Stderr = stderr

	if err := cmd.Run(); err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		msg := strings.TrimSpace(stderr.String())
		if msg == "" {
			msg = err.Error()
		}
		return fmt.Errorf("%w: %s", ErrThumbnailFailed, msg)
	}
	return nil
}

func (g *Generator) verifyTempImage(tempAbs string, isWebP bool) (width, height int, sizeBytes int64, err error) {
	info, err := os.Lstat(tempAbs)
	if err != nil {
		return 0, 0, 0, fmt.Errorf("%w: stat output: %v", ErrThumbnailFailed, err)
	}
	if info.Size() <= 0 {
		return 0, 0, 0, fmt.Errorf("%w: output is 0 bytes", ErrThumbnailFailed)
	}

	f, err := os.Open(tempAbs)
	if err != nil {
		return 0, 0, 0, fmt.Errorf("%w: open output: %v", ErrThumbnailFailed, err)
	}
	defer f.Close()

	var imgWidth, imgHeight int
	if isWebP {
		img, err := webp.Decode(f)
		if err != nil {
			return 0, 0, 0, fmt.Errorf("%w: decode webp: %v", ErrThumbnailFailed, err)
		}
		b := img.Bounds()
		imgWidth, imgHeight = b.Dx(), b.Dy()
	} else {
		img, err := jpeg.Decode(f)
		if err != nil {
			return 0, 0, 0, fmt.Errorf("%w: decode jpeg: %v", ErrThumbnailFailed, err)
		}
		b := img.Bounds()
		imgWidth, imgHeight = b.Dx(), b.Dy()
	}

	maxW, maxH, _ := g.Preset()
	if imgWidth <= 0 || imgHeight <= 0 {
		return 0, 0, 0, fmt.Errorf("%w: invalid dimensions %dx%d", ErrThumbnailFailed, imgWidth, imgHeight)
	}
	if imgWidth > maxW || imgHeight > maxH {
		return 0, 0, 0, fmt.Errorf("%w: dimensions %dx%d exceed max %dx%d", ErrThumbnailFailed, imgWidth, imgHeight, maxW, maxH)
	}
	return imgWidth, imgHeight, info.Size(), nil
}

// CleanupStaleTempFiles removes leftover .tmp.webp/.tmp.jpg files inside ThumbnailsDir.
func (g *Generator) CleanupStaleTempFiles() (int, error) {
	removed := 0
	err := filepath.WalkDir(g.storage.ThumbnailsDir, func(path string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if d.IsDir() || d.Type()&os.ModeSymlink != 0 {
			return nil
		}
		name := d.Name()
		if strings.HasSuffix(name, ".tmp.webp") || strings.HasSuffix(name, ".tmp.jpg") {
			if err := os.Remove(path); err == nil {
				removed++
			}
		}
		return nil
	})
	return removed, err
}

type limitedBuffer struct {
	buf   bytes.Buffer
	limit int
}

func (l *limitedBuffer) Write(p []byte) (int, error) {
	if l.limit <= 0 {
		return len(p), nil
	}
	rem := l.limit - l.buf.Len()
	if rem > 0 {
		if len(p) <= rem {
			_, _ = l.buf.Write(p)
		} else {
			_, _ = l.buf.Write(p[:rem])
		}
	}
	return len(p), nil
}

func (l *limitedBuffer) String() string {
	return l.buf.String()
}
