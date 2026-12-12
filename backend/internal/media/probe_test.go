package media

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
)

func TestFFprobeRunner_Fixtures(t *testing.T) {
	ctx := context.Background()
	runner := NewFFprobeRunner("ffprobe")
	ver, err := runner.CheckAvailable(ctx)
	if err != nil {
		t.Fatalf("ffprobe unavailable: %v", err)
	}
	t.Logf("ffprobe version: %s", ver)

	fixturesDir := filepath.Join("..", "..", "..", "tests", "fixtures")

	t.Run("MP4_HD_Landscape", func(t *testing.T) {
		res, err := runner.Probe(ctx, filepath.Join(fixturesDir, "sample_hd_landscape.mp4"))
		if err != nil {
			t.Fatal(err)
		}
		if res.Container != "mp4" || res.Width != 1280 || res.Height != 720 || res.VideoCodec != "h264" || res.AudioCodec != "aac" {
			t.Fatalf("unexpected probe result: %+v", res)
		}
		if res.DurationMs < 2500 {
			t.Fatalf("expected ~3000ms duration, got %d", res.DurationMs)
		}
	})

	t.Run("MKV_H264_AAC", func(t *testing.T) {
		res, err := runner.Probe(ctx, filepath.Join(fixturesDir, "sample_h264_aac.mkv"))
		if err != nil {
			t.Fatal(err)
		}
		if res.Container != "matroska" || res.Width != 640 || res.Height != 360 || res.VideoCodec != "h264" || res.AudioCodec != "aac" {
			t.Fatalf("unexpected mkv probe result: %+v", res)
		}
	})

	t.Run("Portrait", func(t *testing.T) {
		res, err := runner.Probe(ctx, filepath.Join(fixturesDir, "sample_portrait.mp4"))
		if err != nil {
			t.Fatal(err)
		}
		if res.Width != 720 || res.Height != 1280 {
			t.Fatalf("expected 720x1280, got %dx%d", res.Width, res.Height)
		}
	})

	t.Run("Short", func(t *testing.T) {
		res, err := runner.Probe(ctx, filepath.Join(fixturesDir, "sample_short.mp4"))
		if err != nil {
			t.Fatal(err)
		}
		if res.Width != 320 || res.Height != 240 || res.DurationMs <= 0 {
			t.Fatalf("unexpected short probe result: %+v", res)
		}
	})

	t.Run("Corrupt", func(t *testing.T) {
		_, err := runner.Probe(ctx, filepath.Join(fixturesDir, "sample_corrupt.mp4"))
		if !errors.Is(err, ErrProbeFailed) {
			t.Fatalf("expected ErrProbeFailed for corrupt file, got %v", err)
		}
	})
}
