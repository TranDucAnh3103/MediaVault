package playback

import (
	"fmt"
	"strings"

	"mediavault/internal/media"
)

const (
	CompatDirectPlay       = "direct_play"
	CompatRemuxRecommended = "remux_recommended"
	CompatUnsupportedCodec = "unsupported_codec"
)

// VariantRow mirrors a persisted row in media_variants.
type VariantRow struct {
	ID         string
	MediaID    string
	VariantKey string
	StorageKey string
	Container  string
	VideoCodec string
	AudioCodec string
	Width      int
	Height     int
	Bitrate    int64
	SizeBytes  int64
	IsReady    bool
}

// VariantInfo is the public playback representation of an existing ready variant.
type VariantInfo struct {
	Key        string `json:"key"`
	Label      string `json:"label"`
	Container  string `json:"container"`
	VideoCodec string `json:"video_codec"`
	AudioCodec string `json:"audio_codec,omitempty"`
	Width      int    `json:"width"`
	Height     int    `json:"height"`
	Bitrate    int64  `json:"bitrate"`
	SizeBytes  int64  `json:"size_bytes"`
	MIMEType   string `json:"mime_type"`
	CodecHint  string `json:"codec_hint,omitempty"`
	StreamURL  string `json:"stream_url"`
	DirectURL  string `json:"direct_url,omitempty"`
}

// CompatibilityInfo describes Direct Play / remux / unsupported status without hiding codecs.
type CompatibilityInfo struct {
	Status     string `json:"status"`
	DirectPlay bool   `json:"direct_play"`
	CanRemux   bool   `json:"can_remux"`
	Reason     string `json:"reason"`
	Guidance   string `json:"guidance,omitempty"`
}

// EvaluateCompatibility assesses whether ready variants support Direct Play or offline remux.
func EvaluateCompatibility(m media.Media, readyVariants []VariantRow) CompatibilityInfo {
	for _, v := range readyVariants {
		if isBrowserDirectPlay(v.Container, v.VideoCodec, v.AudioCodec) {
			return CompatibilityInfo{
				Status:     CompatDirectPlay,
				DirectPlay: true,
				CanRemux:   false,
				Reason:     fmt.Sprintf("Compatible container/codecs (%s · %s/%s)", v.Container, displayCodec(v.VideoCodec), displayAudio(v.AudioCodec)),
			}
		}
	}

	if IsRemuxFeasible(m.Container, m.VideoCodec, m.AudioCodec) {
		return CompatibilityInfo{
			Status:     CompatRemuxRecommended,
			DirectPlay: false,
			CanRemux:   true,
			Reason:     fmt.Sprintf("Container %q with codecs %s/%s may not Direct Play in all browsers", m.Container, displayCodec(m.VideoCodec), displayAudio(m.AudioCodec)),
			Guidance:   "Use Prepare Compatible MP4 Copy (stream copy without re-encoding) or open in a compatible player.",
		}
	}

	return CompatibilityInfo{
		Status:     CompatUnsupportedCodec,
		DirectPlay: false,
		CanRemux:   false,
		Reason:     fmt.Sprintf("Video/audio codec (%s · %s/%s) is not universally supported for browser Direct Play", m.Container, displayCodec(m.VideoCodec), displayAudio(m.AudioCodec)),
		Guidance:   "No realtime transcoding on Home Server. Play on a device/browser supporting this codec or encode an H.264/AAC MP4 copy on a faster computer.",
	}
}

// IsRemuxFeasible reports whether stream-copy remuxing into MP4 can fix container compatibility without transcoding.
func IsRemuxFeasible(container, videoCodec, audioCodec string) bool {
	c := strings.ToLower(strings.TrimSpace(container))
	vc := strings.ToLower(strings.TrimSpace(videoCodec))
	ac := strings.ToLower(strings.TrimSpace(audioCodec))

	if c == "mp4" || c == "m4v" {
		return false
	}
	if vc != "h264" {
		return false
	}
	switch ac {
	case "", "aac", "mp3", "alac":
		return true
	default:
		return false
	}
}

func isBrowserDirectPlay(container, videoCodec, audioCodec string) bool {
	c := strings.ToLower(strings.TrimSpace(container))
	vc := strings.ToLower(strings.TrimSpace(videoCodec))
	ac := strings.ToLower(strings.TrimSpace(audioCodec))

	switch c {
	case "mp4", "m4v", "mov":
		videoOK := vc == "h264" || vc == "vp9" || vc == "av1"
		audioOK := ac == "" || ac == "aac" || ac == "mp3" || ac == "opus" || ac == "flac"
		return videoOK && audioOK
	case "webm":
		videoOK := vc == "vp8" || vc == "vp9" || vc == "av1"
		audioOK := ac == "" || ac == "opus" || ac == "vorbis"
		return videoOK && audioOK
	default:
		return false
	}
}

// BuildVariantLabel creates an honest quality label from actual probed metadata.
func BuildVariantLabel(variantKey string, width, height int, videoCodec string) string {
	prefix := "Original"
	if variantKey != "original" {
		prefix = "Compatible MP4"
	}
	res := ""
	if width > 0 && height > 0 {
		res = fmt.Sprintf("%d×%d", width, height)
	}
	codec := displayCodec(videoCodec)
	parts := []string{prefix}
	if res != "" {
		parts = append(parts, res)
	}
	if codec != "" && codec != "unknown" {
		parts = append(parts, codec)
	}
	return strings.Join(parts, " · ")
}

// BuildCodecMIME returns the container MIME type and optional RFC 6381 codec hint string.
func BuildCodecMIME(container, videoCodec, audioCodec string) (mimeType string, codecHint string) {
	c := strings.ToLower(strings.TrimSpace(container))
	vc := strings.ToLower(strings.TrimSpace(videoCodec))
	ac := strings.ToLower(strings.TrimSpace(audioCodec))

	switch c {
	case "mp4", "m4v":
		mimeType = "video/mp4"
	case "mov":
		mimeType = "video/quicktime"
	case "webm":
		mimeType = "video/webm"
	case "matroska", "mkv":
		mimeType = "video/x-matroska"
	case "avi":
		mimeType = "video/x-msvideo"
	default:
		mimeType = "application/octet-stream"
	}

	var codecs []string
	switch vc {
	case "h264":
		codecs = append(codecs, "avc1.42E01E")
	case "vp9":
		codecs = append(codecs, "vp09.00.10.08")
	case "vp8":
		codecs = append(codecs, "vp8")
	case "av1":
		codecs = append(codecs, "av01.0.04M.08")
	}
	switch ac {
	case "aac":
		codecs = append(codecs, "mp4a.40.2")
	case "opus":
		codecs = append(codecs, "opus")
	case "vorbis":
		codecs = append(codecs, "vorbis")
	case "mp3":
		codecs = append(codecs, "mp3")
	}

	if len(codecs) > 0 && mimeType != "application/octet-stream" {
		codecHint = fmt.Sprintf("%s; codecs=%q", mimeType, strings.Join(codecs, ", "))
	}
	return mimeType, codecHint
}

func displayCodec(c string) string {
	switch strings.ToLower(strings.TrimSpace(c)) {
	case "h264":
		return "H.264"
	case "hevc", "h265":
		return "HEVC"
	case "vp9":
		return "VP9"
	case "vp8":
		return "VP8"
	case "av1":
		return "AV1"
	case "mpeg2video":
		return "MPEG-2"
	case "":
		return "unknown"
	default:
		return strings.ToUpper(c)
	}
}

func displayAudio(a string) string {
	if strings.TrimSpace(a) == "" {
		return "no-audio"
	}
	return strings.ToUpper(strings.TrimSpace(a))
}
