package httpapi

import (
	"net/url"
	"strings"
	"testing"
)

func TestRewriteTwimgHLSPlaylist(t *testing.T) {
	base, _ := url.Parse("https://video.twimg.com/ext_tw_video/12345/pu/pl/avc1/master.m3u8")
	raw := `#EXTM3U
#EXT-X-VERSION:6
#EXT-X-STREAM-INF:BANDWIDTH=832000
/ext_tw_video/12345/pu/pl/avc1/720x1280/playlist.m3u8
seg_001.ts
https://evil.example.com/bad.ts
#EXT-X-MAP:URI="init.mp4"
`
	got := rewriteTwimgHLSPlaylist(raw, base)
	if !strings.Contains(got, "https://video.twimg.com/ext_tw_video/12345/pu/pl/avc1/720x1280/playlist.m3u8") {
		t.Fatalf("expected root-relative playlist URL rewritten, got:\n%s", got)
	}
	if !strings.Contains(got, "https://video.twimg.com/ext_tw_video/12345/pu/pl/avc1/seg_001.ts") {
		t.Fatalf("expected relative segment URL rewritten, got:\n%s", got)
	}
	if !strings.Contains(got, `URI="https://video.twimg.com/ext_tw_video/12345/pu/pl/avc1/init.mp4"`) {
		t.Fatalf("expected EXT-X-MAP URI rewritten, got:\n%s", got)
	}
}
