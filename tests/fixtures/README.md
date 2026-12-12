# Test Fixtures

All files in this directory are small synthetic fixtures generated locally for automated testing (no copyrighted media).

## `sample_h264_aac.mp4`
- Origin: synthetically generated with FFmpeg (`testsrc` + `sine`, 320x240, 1s).
- Command:
  ```bash
  ffmpeg -y -f lavfi -i testsrc=duration=1:size=320x240:rate=24 \
    -f lavfi -i sine=frequency=440:duration=1 \
    -c:v libx264 -pix_fmt yuv420p -c:a aac -movflags +faststart \
    tests/fixtures/sample_h264_aac.mp4
  ```

## `sample_hd_landscape.mp4`
- Origin: synthetically generated with FFmpeg (`1280x720`, 3s, H.264/AAC) for testing 640x360 WebP downscaling.

## `sample_h264_aac.mkv`
- Origin: synthetically generated with FFmpeg (`640x360`, 2s, Matroska H.264/AAC) for container metadata & thumbnail tests.

## `sample_portrait.mp4`
- Origin: synthetically generated with FFmpeg (`720x1280`, 2s, H.264/AAC) for portrait aspect-ratio preservation (`203x360` or `202x360`, no distortion).

## `sample_4x3.mp4`
- Origin: synthetically generated with FFmpeg (`800x600`, 2s, H.264/AAC) for 4:3 aspect-ratio preservation (`480x360`).

## `sample_short.mp4`
- Origin: synthetically generated with FFmpeg (`320x240`, 0.3s, H.264/AAC) for short-duration seek and no-upscale verification.

## `sample_corrupt.mp4`
- Origin: 1,024 deterministic non-media bytes for testing FFprobe/FFmpeg error handling without infinite retries.

## `sample_unsupported_mpeg2.mkv`
- Origin: synthetically generated with FFmpeg (`320x240`, 1s, `mpeg2video` + `mp2`) for testing unsupported-codec detection and non-remuxable guidance without realtime transcoding.
