package playback

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"time"

	"mediavault/internal/database"
	"mediavault/internal/media"
	"mediavault/internal/storage"
)

const maxRemuxStderrBytes = 64 << 10

var ErrRemuxFailed = errors.New("stream-copy remux failed")

// RemuxResult describes an atomically committed remux MP4 variant.
type RemuxResult struct {
	VariantKey string
	StorageKey string
	SizeBytes  int64
	DurationMs int64
}

// Remuxer performs offline stream-copy (-c copy) container remuxing without modifying original media.
type Remuxer struct {
	db         *database.DB
	store      *storage.Manager
	prober     media.Prober
	ffmpegPath string
	nowFunc    func() time.Time
}

// NewRemuxer constructs a Remuxer.
func NewRemuxer(db *database.DB, store *storage.Manager, prober media.Prober, ffmpegPath string) *Remuxer {
	if strings.TrimSpace(ffmpegPath) == "" {
		ffmpegPath = "ffmpeg"
	}
	return &Remuxer{
		db:         db,
		store:      store,
		prober:     prober,
		ffmpegPath: ffmpegPath,
		nowFunc:    func() time.Time { return time.Now().UTC() },
	}
}

// RemuxToMP4 remuxes inputAbsPath using -c copy into library/variants/ and registers a ready remux-mp4 variant.
func (r *Remuxer) RemuxToMP4(ctx context.Context, mediaID, inputAbsPath string) (RemuxResult, error) {
	start := time.Now()
	if _, err := r.store.CheckSpaceReserve(); err != nil {
		return RemuxResult{}, err
	}
	tempKey, err := r.store.NewRemuxTempKey(mediaID)
	if err != nil {
		return RemuxResult{}, err
	}
	finalKey, err := r.store.NewRemuxVariantKey(mediaID)
	if err != nil {
		return RemuxResult{}, err
	}
	tempAbs, err := r.store.EnsureLibraryParentDir(tempKey)
	if err != nil {
		return RemuxResult{}, err
	}

	committed := false
	defer func() {
		if !committed {
			_ = r.store.RemoveLibraryTemp(tempKey)
		}
	}()

	cmd := exec.CommandContext(ctx, r.proberOrDefaultFFmpeg(),
		"-hide_banner",
		"-loglevel", "error",
		"-threads", "1",
		"-y",
		"-i", inputAbsPath,
		"-map", "0:v:0",
		"-map", "0:a:0?",
		"-c", "copy",
		"-movflags", "+faststart",
		tempAbs,
	)
	var stderr limitedBuf
	stderr.limit = maxRemuxStderrBytes
	cmd.Stdout = &limitedBuf{limit: 4096}
	cmd.Stderr = &stderr

	if err := cmd.Run(); err != nil {
		if ctx.Err() != nil {
			return RemuxResult{}, ctx.Err()
		}
		msg := strings.TrimSpace(stderr.String())
		if msg == "" {
			msg = err.Error()
		}
		return RemuxResult{}, fmt.Errorf("%w: %s", ErrRemuxFailed, msg)
	}

	info, err := os.Lstat(tempAbs)
	if err != nil || info.Size() <= 0 {
		return RemuxResult{}, fmt.Errorf("%w: output missing or empty", ErrRemuxFailed)
	}

	probeRes, err := r.prober.Probe(ctx, tempAbs)
	if err != nil {
		return RemuxResult{}, fmt.Errorf("%w: probe remux output: %v", ErrRemuxFailed, err)
	}

	if err := r.store.CommitLibraryTemp(tempKey, finalKey); err != nil {
		return RemuxResult{}, err
	}
	committed = true

	variantID, err := storage.NewOpaqueID()
	if err != nil {
		return RemuxResult{}, err
	}
	nowStr := r.nowFunc().Format(time.RFC3339Nano)

	err = database.RetryBusy(ctx, func() error {
		_, err := r.db.SQL.ExecContext(ctx, `
			INSERT INTO media_variants (
				id, media_id, variant_key, storage_key, container, video_codec, audio_codec,
				width, height, bitrate, size_bytes, is_ready, created_at
			) VALUES (?, ?, 'remux-mp4', ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
			ON CONFLICT(media_id, variant_key) DO UPDATE SET
				storage_key = excluded.storage_key,
				container = excluded.container,
				video_codec = excluded.video_codec,
				audio_codec = excluded.audio_codec,
				width = excluded.width,
				height = excluded.height,
				bitrate = excluded.bitrate,
				size_bytes = excluded.size_bytes,
				is_ready = 1`,
			variantID, mediaID, finalKey, probeRes.Container, probeRes.VideoCodec, probeRes.AudioCodec,
			probeRes.Width, probeRes.Height, probeRes.VideoBitrate, info.Size(), nowStr,
		)
		return err
	})
	if err != nil {
		return RemuxResult{}, err
	}

	return RemuxResult{
		VariantKey: "remux-mp4",
		StorageKey: finalKey,
		SizeBytes:  info.Size(),
		DurationMs: time.Since(start).Milliseconds(),
	}, nil
}

func (r *Remuxer) proberOrDefaultFFmpeg() string {
	return r.ffmpegPath
}

type limitedBuf struct {
	buf   bytes.Buffer
	limit int
}

func (l *limitedBuf) Write(p []byte) (int, error) {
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

func (l *limitedBuf) String() string {
	return l.buf.String()
}
