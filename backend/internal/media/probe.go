package media

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
)

const (
	maxProbeStdoutBytes = 2 << 20  // 2 MiB
	maxProbeStderrBytes = 64 << 10 // 64 KiB
)

var (
	ErrProbeFailed   = errors.New("ffprobe failed")
	ErrNoVideoStream = errors.New("media contains no valid video stream")
)

// StreamInfo holds parsed stream-level metadata from FFprobe.
type StreamInfo struct {
	Index     int
	Type      string
	Codec     string
	Profile   string
	Language  string
	Channels  int
	Width     int
	Height    int
	Bitrate   int64
	IsDefault bool
}

// ProbeResult holds container and primary/all stream metadata extracted by FFprobe.
type ProbeResult struct {
	Container     string
	DurationMs    int64
	Width         int
	Height        int
	VideoCodec    string
	VideoProfile  string
	VideoBitrate  int64
	AudioCodec    string
	AudioChannels int
	AudioBitrate  int64
	Streams       []StreamInfo
}

// Prober abstracts media inspection for testability.
type Prober interface {
	Probe(ctx context.Context, absPath string) (ProbeResult, error)
}

// FFprobeRunner invokes the ffprobe binary safely without shell interpolation.
type FFprobeRunner struct {
	ffprobePath string
}

// NewFFprobeRunner constructs an FFprobeRunner using the given binary path or name.
func NewFFprobeRunner(ffprobePath string) *FFprobeRunner {
	if strings.TrimSpace(ffprobePath) == "" {
		ffprobePath = "ffprobe"
	}
	return &FFprobeRunner{ffprobePath: ffprobePath}
}

// CheckAvailable verifies ffprobe is executable and returns its first version line.
func (r *FFprobeRunner) CheckAvailable(ctx context.Context) (string, error) {
	cmd := exec.CommandContext(ctx, r.ffprobePath, "-version")
	var out limitedBuffer
	out.limit = 4096
	cmd.Stdout = &out
	cmd.Stderr = &out
	if err := cmd.Run(); err != nil {
		return "", fmt.Errorf("run ffprobe -version: %w", err)
	}
	line, _, _ := strings.Cut(out.String(), "\n")
	return strings.TrimSpace(line), nil
}

// Probe runs ffprobe JSON output on absPath with bounded buffers and context cancellation.
func (r *FFprobeRunner) Probe(ctx context.Context, absPath string) (ProbeResult, error) {
	cmd := exec.CommandContext(ctx, r.ffprobePath,
		"-v", "error",
		"-threads", "1",
		"-print_format", "json",
		"-show_format",
		"-show_streams",
		absPath,
	)

	stdout := &limitedBuffer{limit: maxProbeStdoutBytes}
	stderr := &limitedBuffer{limit: maxProbeStderrBytes}
	cmd.Stdout = stdout
	cmd.Stderr = stderr

	if err := cmd.Run(); err != nil {
		if ctx.Err() != nil {
			return ProbeResult{}, ctx.Err()
		}
		errMsg := strings.TrimSpace(stderr.String())
		if errMsg == "" {
			errMsg = err.Error()
		}
		return ProbeResult{}, fmt.Errorf("%w: %s", ErrProbeFailed, errMsg)
	}
	if stdout.truncated {
		return ProbeResult{}, fmt.Errorf("%w: ffprobe output exceeded %d bytes", ErrProbeFailed, maxProbeStdoutBytes)
	}

	var parsed ffprobeOutput
	if err := json.Unmarshal(stdout.Bytes(), &parsed); err != nil {
		return ProbeResult{}, fmt.Errorf("%w: parse json: %v", ErrProbeFailed, err)
	}

	var res ProbeResult
	res.Container = normalizeContainer(parsed.Format.FormatName, absPath)
	res.DurationMs = parseDurationMs(parsed.Format.Duration)

	foundVideo := false
	foundAudio := false

	for _, st := range parsed.Streams {
		if st.CodecType == "video" && st.Disposition.AttachedPic == 1 {
			continue
		}
		si := StreamInfo{
			Index:     st.Index,
			Type:      st.CodecType,
			Codec:     strings.ToLower(strings.TrimSpace(st.CodecName)),
			Profile:   strings.TrimSpace(st.Profile),
			Language:  strings.ToLower(strings.TrimSpace(st.Tags.Language)),
			Channels:  st.Channels,
			Width:     st.Width,
			Height:    st.Height,
			Bitrate:   parseInt64(st.BitRate),
			IsDefault: st.Disposition.Default == 1,
		}
		res.Streams = append(res.Streams, si)

		if si.Type == "video" && !foundVideo {
			foundVideo = true
			res.Width = si.Width
			res.Height = si.Height
			res.VideoCodec = si.Codec
			res.VideoProfile = si.Profile
			res.VideoBitrate = si.Bitrate
			if res.DurationMs <= 0 {
				res.DurationMs = parseDurationMs(st.Duration)
			}
		}
		if si.Type == "audio" && !foundAudio {
			foundAudio = true
			res.AudioCodec = si.Codec
			res.AudioChannels = si.Channels
			res.AudioBitrate = si.Bitrate
		}
	}

	if !foundVideo {
		return ProbeResult{}, ErrNoVideoStream
	}
	if res.VideoBitrate <= 0 {
		if fmtBitrate := parseInt64(parsed.Format.BitRate); fmtBitrate > 0 {
			res.VideoBitrate = fmtBitrate
		}
	}
	return res, nil
}

type ffprobeOutput struct {
	Format struct {
		FormatName string `json:"format_name"`
		Duration   string `json:"duration"`
		BitRate    string `json:"bit_rate"`
	} `json:"format"`
	Streams []struct {
		Index       int    `json:"index"`
		CodecType   string `json:"codec_type"`
		CodecName   string `json:"codec_name"`
		Profile     string `json:"profile"`
		Width       int    `json:"width"`
		Height      int    `json:"height"`
		Channels    int    `json:"channels"`
		BitRate     string `json:"bit_rate"`
		Duration    string `json:"duration"`
		Disposition struct {
			Default     int `json:"default"`
			AttachedPic int `json:"attached_pic"`
		} `json:"disposition"`
		Tags struct {
			Language string `json:"language"`
		} `json:"tags"`
	} `json:"streams"`
}

func normalizeContainer(formatName, absPath string) string {
	lower := strings.ToLower(strings.TrimSpace(formatName))
	ext := strings.ToLower(filepath.Ext(absPath))

	switch {
	case strings.Contains(lower, "matroska") && strings.Contains(lower, "webm"):
		if ext == ".webm" {
			return "webm"
		}
		return "matroska"
	case strings.Contains(lower, "mp4") || strings.Contains(lower, "mov"):
		if ext == ".mov" {
			return "mov"
		}
		if ext == ".m4v" {
			return "m4v"
		}
		return "mp4"
	case lower == "":
		return strings.TrimPrefix(ext, ".")
	default:
		first, _, _ := strings.Cut(lower, ",")
		return strings.TrimSpace(first)
	}
}

func parseDurationMs(raw string) int64 {
	s := strings.TrimSpace(raw)
	if s == "" || s == "N/A" {
		return 0
	}
	sec, err := strconv.ParseFloat(s, 64)
	if err != nil || sec <= 0 {
		return 0
	}
	return int64(sec * 1000.0)
}

func parseInt64(raw string) int64 {
	s := strings.TrimSpace(raw)
	if s == "" || s == "N/A" {
		return 0
	}
	v, err := strconv.ParseInt(s, 10, 64)
	if err != nil || v < 0 {
		return 0
	}
	return v
}

type limitedBuffer struct {
	buf       bytes.Buffer
	limit     int
	truncated bool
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
			l.truncated = true
		}
	} else {
		l.truncated = true
	}
	return len(p), nil
}

func (l *limitedBuffer) Bytes() []byte {
	return l.buf.Bytes()
}

func (l *limitedBuffer) String() string {
	return l.buf.String()
}
