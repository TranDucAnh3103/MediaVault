package playback

import (
	"testing"

	"mediavault/internal/media"
)

func TestEvaluateCompatibility_AndLabels(t *testing.T) {
	mp4Media := media.Media{Container: "mp4", VideoCodec: "h264", AudioCodec: "aac", Width: 1920, Height: 1080}
	c1 := EvaluateCompatibility(mp4Media, []VariantRow{{VariantKey: "original", Container: "mp4", VideoCodec: "h264", AudioCodec: "aac", IsReady: true}})
	if c1.Status != CompatDirectPlay || !c1.DirectPlay || c1.CanRemux {
		t.Fatalf("expected direct_play for MP4 H.264/AAC, got %+v", c1)
	}

	mkvH264 := media.Media{Container: "matroska", VideoCodec: "h264", AudioCodec: "aac", Width: 640, Height: 360}
	c2 := EvaluateCompatibility(mkvH264, []VariantRow{{VariantKey: "original", Container: "matroska", VideoCodec: "h264", AudioCodec: "aac", IsReady: true}})
	if c2.Status != CompatRemuxRecommended || c2.DirectPlay || !c2.CanRemux {
		t.Fatalf("expected remux_recommended for MKV H.264/AAC, got %+v", c2)
	}

	// Once remux-mp4 variant is ready, Direct Play becomes available.
	c3 := EvaluateCompatibility(mkvH264, []VariantRow{
		{VariantKey: "original", Container: "matroska", VideoCodec: "h264", AudioCodec: "aac", IsReady: true},
		{VariantKey: "remux-mp4", Container: "mp4", VideoCodec: "h264", AudioCodec: "aac", IsReady: true},
	})
	if c3.Status != CompatDirectPlay || !c3.DirectPlay {
		t.Fatalf("expected direct_play after remux variant ready, got %+v", c3)
	}

	mpeg2 := media.Media{Container: "matroska", VideoCodec: "mpeg2video", AudioCodec: "mp2", Width: 320, Height: 240}
	c4 := EvaluateCompatibility(mpeg2, []VariantRow{{VariantKey: "original", Container: "matroska", VideoCodec: "mpeg2video", AudioCodec: "mp2", IsReady: true}})
	if c4.Status != CompatUnsupportedCodec || c4.DirectPlay || c4.CanRemux {
		t.Fatalf("expected unsupported_codec for MPEG-2, got %+v", c4)
	}

	lbl := BuildVariantLabel("original", 1920, 1080, "h264")
	if lbl != "Original · 1920×1080 · H.264" {
		t.Fatalf("unexpected label: %q", lbl)
	}
}
