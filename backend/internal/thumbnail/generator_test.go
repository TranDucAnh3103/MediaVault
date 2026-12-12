package thumbnail

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"mediavault/internal/storage"
)

type fakeDiskChecker struct{}

func (fakeDiskChecker) Stat(string) (storage.DiskStats, error) {
	return storage.DiskStats{TotalBytes: 100 << 30, AvailableBytes: 80 << 30}, nil
}

func newTestStore(t *testing.T) *storage.Manager {
	t.Helper()
	mgr, err := storage.NewManager(storage.Options{
		DataRoot:    t.TempDir(),
		DiskChecker: fakeDiskChecker{},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := mgr.Init(); err != nil {
		t.Fatal(err)
	}
	return mgr
}

func TestGenerator_StandardWebPAndAspectRatios(t *testing.T) {
	ctx := context.Background()
	store := newTestStore(t)
	gen := NewGenerator(store, Options{
		FFmpegPath:  "ffmpeg",
		MaxWidth:    640,
		MaxHeight:   360,
		WebPQuality: 78,
	})
	ver, hasWebP, err := gen.CheckAvailable(ctx)
	if err != nil {
		t.Fatalf("ffmpeg unavailable: %v", err)
	}
	if !hasWebP {
		t.Fatal("expected local ffmpeg to support libwebp")
	}
	t.Logf("FFmpeg: %s (libwebp=%v)", ver, hasWebP)

	fixturesDir := filepath.Join("..", "..", "..", "tests", "fixtures")

	cases := []struct {
		name       string
		file       string
		durationMs int64
		wantW      int
		wantH      int
	}{
		{"HD_Landscape_1280x720_to_640x360", "sample_hd_landscape.mp4", 3000, 640, 360},
		{"Short_320x240_NoUpscale", "sample_short.mp4", 300, 320, 240},
		{"Portrait_720x1280_to_203x360", "sample_portrait.mp4", 2000, 203, 360},
		{"FourThree_800x600_to_480x360", "sample_4x3.mp4", 2000, 480, 360},
		{"MKV_640x360", "sample_h264_aac.mkv", 2000, 640, 360},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			id, _ := storage.NewOpaqueID()
			res, err := gen.Generate(ctx, id, filepath.Join(fixturesDir, tc.file), tc.durationMs)
			if err != nil {
				t.Fatalf("Generate failed: %v", err)
			}
			t.Logf("%s -> %dx%d %s (%d bytes, %dms)", tc.name, res.Width, res.Height, res.MIME, res.SizeBytes, res.DurationMs)
			if res.MIME != "image/webp" || res.Format != "webp" {
				t.Fatalf("expected image/webp, got %s", res.MIME)
			}
			// Allow +-1 px rounding on odd portrait scaling (e.g. 202 vs 203).
			if absDiff(res.Width, tc.wantW) > 1 || absDiff(res.Height, tc.wantH) > 1 {
				t.Fatalf("expected ~%dx%d, got %dx%d", tc.wantW, tc.wantH, res.Width, res.Height)
			}
			if res.Width > 640 || res.Height > 360 {
				t.Fatalf("exceeded 640x360 bounding box: %dx%d", res.Width, res.Height)
			}
		})
	}
}

func TestGenerator_JPEGFallbackAndCorruptAndAtomicity(t *testing.T) {
	ctx := context.Background()
	store := newTestStore(t)
	fixturesDir := filepath.Join("..", "..", "..", "tests", "fixtures")

	t.Run("JPEG_Fallback", func(t *testing.T) {
		gen := NewGenerator(store, Options{ForceDisableWebP: true})
		id, _ := storage.NewOpaqueID()
		res, err := gen.Generate(ctx, id, filepath.Join(fixturesDir, "sample_hd_landscape.mp4"), 3000)
		if err != nil {
			t.Fatal(err)
		}
		if res.MIME != "image/jpeg" || res.Format != "jpeg" || filepath.Ext(res.ThumbnailKey) != ".jpg" {
			t.Fatalf("unexpected jpeg fallback result: %+v", res)
		}
	})

	t.Run("Corrupt_Input", func(t *testing.T) {
		gen := NewGenerator(store, Options{})
		id, _ := storage.NewOpaqueID()
		_, err := gen.Generate(ctx, id, filepath.Join(fixturesDir, "sample_corrupt.mp4"), 0)
		if !errors.Is(err, ErrThumbnailFailed) {
			t.Fatalf("expected ErrThumbnailFailed, got %v", err)
		}
	})

	t.Run("Atomic_BeforeRename_Cleanup", func(t *testing.T) {
		gen := NewGenerator(store, Options{})
		gen.SetBeforeRenameHookForTest(func() error {
			return errors.New("simulated kill before rename")
		})
		id, _ := storage.NewOpaqueID()
		_, err := gen.Generate(ctx, id, filepath.Join(fixturesDir, "sample_hd_landscape.mp4"), 3000)
		if err == nil {
			t.Fatal("expected simulated kill error")
		}
		finalKey, _ := store.NewThumbnailKey(id, ".webp")
		if _, statErr := store.OpenThumbnailForRead(finalKey); !errors.Is(statErr, os.ErrNotExist) {
			t.Fatalf("expected no final poster exposed after abort, got %v", statErr)
		}
		// Ensure temp file was cleaned up too.
		tmpKey, _ := store.NewThumbnailTempKey(id, ".webp")
		tmpAbs, _ := store.ResolveThumbnailPath(tmpKey)
		if _, statErr := os.Stat(tmpAbs); !errors.Is(statErr, os.ErrNotExist) {
			t.Fatalf("expected temp poster cleaned up, got %v", statErr)
		}
	})
}

func absDiff(a, b int) int {
	if a > b {
		return a - b
	}
	return b - a
}
