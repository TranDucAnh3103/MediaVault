package thumbnail

import (
	"context"
	"fmt"
	"image"
	_ "image/gif"
	"image/jpeg"
	_ "image/png"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"golang.org/x/image/draw"
	_ "golang.org/x/image/webp"
)

// GenerateImageThumbnail creates a lightweight downscaled JPEG thumbnail at dstAbsPath
// from srcAbsPath using atomic temp-file rename, preserving aspect ratio.
// Falls back to FFmpeg when the source format (e.g. AVIF) cannot be decoded by Go stdlib/x/image.
func GenerateImageThumbnail(ctx context.Context, ffmpegPath, srcAbsPath, dstAbsPath string, maxW, maxH, quality int) error {
	if maxW <= 0 {
		maxW = 480
	}
	if maxH <= 0 {
		maxH = 480
	}
	if quality <= 0 || quality > 100 {
		quality = 65
	}

	parent := filepath.Dir(dstAbsPath)
	if err := os.MkdirAll(parent, 0o750); err != nil {
		return fmt.Errorf("create image thumb dir: %w", err)
	}

	if err := resizeImageNative(srcAbsPath, dstAbsPath, maxW, maxH, quality); err == nil {
		return nil
	}

	// Fallback to FFmpeg (useful for AVIF or non-standard image encodings).
	if strings.TrimSpace(ffmpegPath) == "" {
		ffmpegPath = "ffmpeg"
	}
	tmp, err := os.CreateTemp(parent, ".ithumb-*.jpg")
	if err != nil {
		return fmt.Errorf("create temp image thumb: %w", err)
	}
	tmpPath := tmp.Name()
	_ = tmp.Close()
	defer func() { _ = os.Remove(tmpPath) }()

	vf := fmt.Sprintf("scale=w='min(%d,iw)':h='min(%d,ih)':force_original_aspect_ratio=decrease", maxW, maxH)
	qVal := 6
	if quality >= 80 {
		qVal = 3
	} else if quality <= 55 {
		qVal = 8
	}
	cmd := exec.CommandContext(ctx, ffmpegPath,
		"-hide_banner", "-loglevel", "error", "-y",
		"-i", srcAbsPath,
		"-frames:v", "1",
		"-vf", vf,
		"-q:v", fmt.Sprintf("%d", qVal),
		tmpPath,
	)
	if out, err := cmd.CombinedOutput(); err != nil {
		return fmt.Errorf("ffmpeg image thumb failed: %w (%s)", err, strings.TrimSpace(string(out)))
	}
	if err := os.Rename(tmpPath, dstAbsPath); err != nil {
		return fmt.Errorf("commit ffmpeg image thumb: %w", err)
	}
	return nil
}

func resizeImageNative(srcAbsPath, dstAbsPath string, maxW, maxH, quality int) error {
	f, err := os.Open(srcAbsPath)
	if err != nil {
		return err
	}
	defer f.Close()

	srcImg, _, err := image.Decode(f)
	if err != nil {
		return err
	}
	bounds := srcImg.Bounds()
	srcW := bounds.Dx()
	srcH := bounds.Dy()
	if srcW <= 0 || srcH <= 0 {
		return fmt.Errorf("invalid image bounds %dx%d", srcW, srcH)
	}

	dstW, dstH := fitWithinBox(srcW, srcH, maxW, maxH)
	var outImg image.Image = srcImg
	if dstW < srcW || dstH < srcH {
		dst := image.NewRGBA(image.Rect(0, 0, dstW, dstH))
		draw.BiLinear.Scale(dst, dst.Bounds(), srcImg, bounds, draw.Over, nil)
		outImg = dst
	}

	parent := filepath.Dir(dstAbsPath)
	tmp, err := os.CreateTemp(parent, ".ithumb-*.jpg")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()
	cleanup := true
	defer func() {
		_ = tmp.Close()
		if cleanup {
			_ = os.Remove(tmpPath)
		}
	}()

	if err := jpeg.Encode(tmp, outImg, &jpeg.Options{Quality: quality}); err != nil {
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpPath, dstAbsPath); err != nil {
		return err
	}
	cleanup = false
	return nil
}

func fitWithinBox(srcW, srcH, maxW, maxH int) (int, int) {
	if srcW <= maxW && srcH <= maxH {
		return srcW, srcH
	}
	scaleW := float64(maxW) / float64(srcW)
	scaleH := float64(maxH) / float64(srcH)
	scale := scaleW
	if scaleH < scaleW {
		scale = scaleH
	}
	dstW := int(float64(srcW)*scale + 0.5)
	dstH := int(float64(srcH)*scale + 0.5)
	if dstW < 1 {
		dstW = 1
	}
	if dstH < 1 {
		dstH = 1
	}
	return dstW, dstH
}
