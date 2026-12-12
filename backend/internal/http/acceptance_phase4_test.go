package httpapi_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"mediavault/internal/config"
	"mediavault/internal/jobs"
	"mediavault/internal/media"
	"mediavault/internal/playback"
)

func getPlaybackHTTP(t *testing.T, client *http.Client, baseURL, mediaID string) playback.PlaybackDescriptor {
	t.Helper()
	resp, err := client.Get(baseURL + "/api/v1/media/" + mediaID + "/playback")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		raw, _ := io.ReadAll(resp.Body)
		t.Fatalf("GET /playback status = %d, body = %s", resp.StatusCode, string(raw))
	}
	var desc playback.PlaybackDescriptor
	if err := json.NewDecoder(resp.Body).Decode(&desc); err != nil {
		t.Fatal(err)
	}
	return desc
}

func putProgressHTTP(t *testing.T, client *http.Client, baseURL, mediaID string, in playback.ProgressInput) playback.ProgressRecord {
	t.Helper()
	b, _ := json.Marshal(in)
	req, _ := http.NewRequest(http.MethodPut, baseURL+"/api/v1/media/"+mediaID+"/progress", bytes.NewReader(b))
	req.Header.Set("Content-Type", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		raw, _ := io.ReadAll(resp.Body)
		t.Fatalf("PUT /progress status = %d, body = %s", resp.StatusCode, string(raw))
	}
	var rec playback.ProgressRecord
	if err := json.NewDecoder(resp.Body).Decode(&rec); err != nil {
		t.Fatal(err)
	}
	return rec
}

func TestAC05_01_DirectPlay(t *testing.T) {
	h := newPhase3Harness(t, phase3Opts{})
	client := newCookieClient(t)
	bootstrapAndLogin(t, h.testHarness, client, "correct-horse-battery-staple")

	fixtureBytes, err := os.ReadFile(filepath.Join("..", "..", "..", "tests", "fixtures", "sample_hd_landscape.mp4"))
	if err != nil {
		t.Fatal(err)
	}
	id := uploadFixtureHTTP(t, h.testHarness, client, "sample_hd_landscape.mp4", "movie.mp4")
	waitForMediaCondition(t, client, h.httpSrv.URL, id, func(m media.Media) bool {
		return m.MediaStatus == media.StatusReady && m.ThumbnailStatus == media.ThumbReady
	})

	desc := getPlaybackHTTP(t, client, h.httpSrv.URL, id)
	if desc.Compatibility.Status != playback.CompatDirectPlay || !desc.Compatibility.DirectPlay {
		t.Fatalf("expected direct_play compatibility, got %+v", desc.Compatibility)
	}
	if len(desc.AvailableVariants) != 1 || desc.AvailableVariants[0].Key != "original" {
		t.Fatalf("expected only original variant, got %+v", desc.AvailableVariants)
	}
	if desc.AvailableVariants[0].Label != "Original · 1280×720 · H.264" {
		t.Fatalf("unexpected quality label: %q", desc.AvailableVariants[0].Label)
	}

	resp, err := client.Get(h.httpSrv.URL + desc.AvailableVariants[0].StreamURL)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("stream status = %d, want 200", resp.StatusCode)
	}
	streamed, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(streamed, fixtureBytes) {
		t.Fatal("direct play bytes differ from original file")
	}

	// Verify no remux jobs were created by playback.
	jobList, _ := h.jobs.ListJobs(context.Background(), 50)
	for _, j := range jobList {
		if j.JobType == jobs.JobTypeRemux {
			t.Fatalf("unexpected remux job started during direct play: %+v", j)
		}
	}
}

func TestAC05_02_and_03_HTTPByteRangeAndSeek(t *testing.T) {
	h := newPhase3Harness(t, phase3Opts{})
	client := newCookieClient(t)
	bootstrapAndLogin(t, h.testHarness, client, "correct-horse-battery-staple")

	fixtureBytes, err := os.ReadFile(filepath.Join("..", "..", "..", "tests", "fixtures", "sample_hd_landscape.mp4"))
	if err != nil {
		t.Fatal(err)
	}
	total := len(fixtureBytes)
	id := uploadFixtureHTTP(t, h.testHarness, client, "sample_hd_landscape.mp4", "seek.mp4")
	waitForMediaCondition(t, client, h.httpSrv.URL, id, func(m media.Media) bool {
		return m.MediaStatus == media.StatusReady
	})

	streamURL := h.httpSrv.URL + "/api/v1/media/" + id + "/stream?variant=original"

	// AC-05-02: Range: bytes=0-1023
	req1, _ := http.NewRequest(http.MethodGet, streamURL, nil)
	req1.Header.Set("Range", "bytes=0-1023")
	resp1, err := client.Do(req1)
	if err != nil {
		t.Fatal(err)
	}
	b1, _ := io.ReadAll(resp1.Body)
	_ = resp1.Body.Close()
	if resp1.StatusCode != http.StatusPartialContent {
		t.Fatalf("expected 206, got %d", resp1.StatusCode)
	}
	wantCR1 := fmt.Sprintf("bytes 0-1023/%d", total)
	if resp1.Header.Get("Content-Range") != wantCR1 || resp1.Header.Get("Accept-Ranges") != "bytes" {
		t.Fatalf("unexpected range headers: Content-Range=%q Accept-Ranges=%q", resp1.Header.Get("Content-Range"), resp1.Header.Get("Accept-Ranges"))
	}
	if !bytes.Equal(b1, fixtureBytes[:1024]) {
		t.Fatal("first 1024 bytes mismatch")
	}

	// AC-05-03: Seek middle and near end
	midStart := total / 2
	midEnd := midStart + 2047
	reqMid, _ := http.NewRequest(http.MethodGet, streamURL, nil)
	reqMid.Header.Set("Range", fmt.Sprintf("bytes=%d-%d", midStart, midEnd))
	respMid, err := client.Do(reqMid)
	if err != nil {
		t.Fatal(err)
	}
	bMid, _ := io.ReadAll(respMid.Body)
	_ = respMid.Body.Close()
	if respMid.StatusCode != http.StatusPartialContent || !bytes.Equal(bMid, fixtureBytes[midStart:midEnd+1]) {
		t.Fatalf("middle seek range failed: status=%d len=%d", respMid.StatusCode, len(bMid))
	}

	tailStart := total - 1024
	reqTail, _ := http.NewRequest(http.MethodGet, streamURL, nil)
	reqTail.Header.Set("Range", fmt.Sprintf("bytes=%d-", tailStart))
	respTail, err := client.Do(reqTail)
	if err != nil {
		t.Fatal(err)
	}
	bTail, _ := io.ReadAll(respTail.Body)
	_ = respTail.Body.Close()
	if respTail.StatusCode != http.StatusPartialContent || !bytes.Equal(bTail, fixtureBytes[tailStart:]) {
		t.Fatalf("tail seek range failed: status=%d len=%d", respTail.StatusCode, len(bTail))
	}
}

func TestAC05_04_UnauthorizedStreamAndXAccel(t *testing.T) {
	h := newPhase3Harness(t, phase3Opts{
		cfgMod: func(c *config.Config) {
			c.StreamDeliveryMode = "x_accel"
			c.NginxInternalPrefix = "/_media_internal"
		},
	})
	client := newCookieClient(t)
	bootstrapAndLogin(t, h.testHarness, client, "correct-horse-battery-staple")

	id := uploadFixtureHTTP(t, h.testHarness, client, "sample_h264_aac.mp4", "protected.mp4")
	waitForMediaCondition(t, client, h.httpSrv.URL, id, func(m media.Media) bool {
		return m.MediaStatus == media.StatusReady
	})

	// Unauthenticated request denied and must never emit X-Accel-Redirect.
	unauthResp, err := http.Get(h.httpSrv.URL + "/api/v1/media/" + id + "/stream")
	if err != nil {
		t.Fatal(err)
	}
	_ = unauthResp.Body.Close()
	if unauthResp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 without session, got %d", unauthResp.StatusCode)
	}
	if unauthResp.Header.Get("X-Accel-Redirect") != "" {
		t.Fatal("unauthorized response leaked X-Accel-Redirect header")
	}

	// Authenticated request returns internal NGINX redirect URI.
	authResp, err := client.Get(h.httpSrv.URL + "/api/v1/media/" + id + "/stream")
	if err != nil {
		t.Fatal(err)
	}
	_ = authResp.Body.Close()
	if authResp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 in x_accel mode, got %d", authResp.StatusCode)
	}
	redir := authResp.Header.Get("X-Accel-Redirect")
	if !strings.HasPrefix(redir, "/_media_internal/") {
		t.Fatalf("expected /_media_internal/ redirect, got %q", redir)
	}
}

func TestAC05_05_ContainerMismatchRemux(t *testing.T) {
	h := newPhase3Harness(t, phase3Opts{})
	client := newCookieClient(t)
	bootstrapAndLogin(t, h.testHarness, client, "correct-horse-battery-staple")

	id := uploadFixtureHTTP(t, h.testHarness, client, "sample_h264_aac.mkv", "container.mkv")
	waitForMediaCondition(t, client, h.httpSrv.URL, id, func(m media.Media) bool {
		return m.MediaStatus == media.StatusReady
	})

	descBefore := getPlaybackHTTP(t, client, h.httpSrv.URL, id)
	if descBefore.Compatibility.Status != playback.CompatRemuxRecommended || !descBefore.Compatibility.CanRemux {
		t.Fatalf("expected remux_recommended before remux, got %+v", descBefore.Compatibility)
	}
	if len(descBefore.AvailableVariants) != 1 {
		t.Fatalf("expected 1 variant before remux, got %d", len(descBefore.AvailableVariants))
	}

	resp, err := client.Post(h.httpSrv.URL+"/api/v1/media/"+id+"/remux", "application/json", nil)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusAccepted {
		t.Fatalf("POST /remux status = %d, want 202", resp.StatusCode)
	}
	waitForJobsIdle(t, h.jobs)

	descAfter := getPlaybackHTTP(t, client, h.httpSrv.URL, id)
	if descAfter.Compatibility.Status != playback.CompatDirectPlay || !descAfter.Compatibility.DirectPlay {
		t.Fatalf("expected direct_play after remux, got %+v", descAfter.Compatibility)
	}
	if len(descAfter.AvailableVariants) != 2 {
		t.Fatalf("expected 2 variants (original + remux-mp4), got %+v", descAfter.AvailableVariants)
	}

	// Verify scanner ignores library/variants/ and does not import remux file as separate media.
	rep, err := h.scanner.Scan(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if rep.DiscoveredNew != 0 {
		t.Fatalf("expected scanner to skip variants/ directory, got DiscoveredNew=%d", rep.DiscoveredNew)
	}

	// Stream remux-mp4 with Range request.
	req, _ := http.NewRequest(http.MethodGet, h.httpSrv.URL+"/api/v1/media/"+id+"/stream?variant=remux-mp4", nil)
	req.Header.Set("Range", "bytes=0-15")
	sResp, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	headBytes, _ := io.ReadAll(sResp.Body)
	_ = sResp.Body.Close()
	if sResp.StatusCode != http.StatusPartialContent || !bytes.Contains(headBytes, []byte("ftyp")) {
		t.Fatalf("expected valid MP4 range stream from remux-mp4, status=%d head=%q", sResp.StatusCode, string(headBytes))
	}
}

func TestAC05_06_UnsupportedCodec(t *testing.T) {
	h := newPhase3Harness(t, phase3Opts{})
	client := newCookieClient(t)
	bootstrapAndLogin(t, h.testHarness, client, "correct-horse-battery-staple")

	id := uploadFixtureHTTP(t, h.testHarness, client, "sample_unsupported_mpeg2.mkv", "mpeg2.mkv")
	waitForMediaCondition(t, client, h.httpSrv.URL, id, func(m media.Media) bool {
		return m.MediaStatus == media.StatusReady
	})

	desc := getPlaybackHTTP(t, client, h.httpSrv.URL, id)
	if desc.Compatibility.Status != playback.CompatUnsupportedCodec || desc.Compatibility.DirectPlay || desc.Compatibility.CanRemux {
		t.Fatalf("expected unsupported_codec with no remux, got %+v", desc.Compatibility)
	}
	if !strings.Contains(desc.Compatibility.Guidance, "No realtime transcoding") {
		t.Fatalf("expected clear non-transcoding guidance, got %q", desc.Compatibility.Guidance)
	}

	resp, err := client.Post(h.httpSrv.URL+"/api/v1/media/"+id+"/remux", "application/json", nil)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusUnprocessableEntity {
		t.Fatalf("expected 422 on infeasible remux, got %d", resp.StatusCode)
	}
}

func TestAC05_07_FileMissingAfterMetadata(t *testing.T) {
	h := newPhase3Harness(t, phase3Opts{})
	client := newCookieClient(t)
	bootstrapAndLogin(t, h.testHarness, client, "correct-horse-battery-staple")

	id := uploadFixtureHTTP(t, h.testHarness, client, "sample_h264_aac.mp4", "vanishing.mp4")
	waitForMediaCondition(t, client, h.httpSrv.URL, id, func(m media.Media) bool {
		return m.MediaStatus == media.StatusReady
	})

	var storageKey string
	_ = h.db.SQL.QueryRow(`SELECT storage_key FROM media WHERE id = ?`, id).Scan(&storageKey)
	abs, err := h.store.ResolveLibraryPath(storageKey)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(abs); err != nil {
		t.Fatal(err)
	}

	for _, ep := range []string{
		"/api/v1/media/" + id + "/playback",
		"/api/v1/media/" + id + "/stream",
	} {
		resp, err := client.Get(h.httpSrv.URL + ep)
		if err != nil {
			t.Fatal(err)
		}
		raw, _ := io.ReadAll(resp.Body)
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusGone {
			t.Fatalf("%s expected 410 Gone, got %d (%s)", ep, resp.StatusCode, string(raw))
		}
		bodyStr := string(raw)
		if strings.Contains(bodyStr, h.cfg.DataRoot) || strings.Contains(bodyStr, storageKey) {
			t.Fatalf("%s leaked physical/storage path: %s", ep, bodyStr)
		}
	}

	m, err := h.repo.GetByID(context.Background(), id)
	if err != nil || m.MediaStatus != media.StatusMissingFile {
		t.Fatalf("expected missing_file status in DB, got %+v (err=%v)", m, err)
	}
}

func TestAC05_08_NoFakeAdaptiveBitrate(t *testing.T) {
	h := newPhase3Harness(t, phase3Opts{})
	client := newCookieClient(t)
	bootstrapAndLogin(t, h.testHarness, client, "correct-horse-battery-staple")

	id := uploadFixtureHTTP(t, h.testHarness, client, "sample_hd_landscape.mp4", "real_quality.mp4")
	waitForMediaCondition(t, client, h.httpSrv.URL, id, func(m media.Media) bool {
		return m.MediaStatus == media.StatusReady
	})

	desc := getPlaybackHTTP(t, client, h.httpSrv.URL, id)
	if len(desc.AvailableVariants) != 1 {
		t.Fatalf("expected strictly 1 real variant, got %d", len(desc.AvailableVariants))
	}
	if desc.AvailableVariants[0].Width != 1280 || desc.AvailableVariants[0].Height != 720 {
		t.Fatalf("expected real 1280x720 dimensions, got %dx%d", desc.AvailableVariants[0].Width, desc.AvailableVariants[0].Height)
	}
}

func TestAC06_01_to_05_ProgressContinueWatchingHistoryAndFault(t *testing.T) {
	h := newPhase3Harness(t, phase3Opts{})
	client := newCookieClient(t)
	bootstrapAndLogin(t, h.testHarness, client, "correct-horse-battery-staple")

	id := uploadFixtureHTTP(t, h.testHarness, client, "sample_hd_landscape.mp4", "series.mp4")
	waitForMediaCondition(t, client, h.httpSrv.URL, id, func(m media.Media) bool {
		return m.MediaStatus == media.StatusReady
	})

	// AC-06-01: periodic progress save
	r1 := putProgressHTTP(t, client, h.httpSrv.URL, id, playback.ProgressInput{
		PositionMs:     1200,
		WatchedDeltaMs: 1200,
		Event:          "progress",
	})
	if r1.PositionMs != 1200 || !r1.ShouldResume || r1.Completed {
		t.Fatalf("unexpected periodic progress: %+v", r1)
	}

	// AC-06-02: pause/exit save
	r2 := putProgressHTTP(t, client, h.httpSrv.URL, id, playback.ProgressInput{
		PositionMs:     1800,
		WatchedDeltaMs: 600,
		Event:          "pause",
	})
	if r2.PositionMs != 1800 || !r2.ShouldResume {
		t.Fatalf("unexpected pause progress: %+v", r2)
	}

	// Continue Watching contains the item
	cwResp, err := client.Get(h.httpSrv.URL + "/api/v1/progress/continue-watching")
	if err != nil {
		t.Fatal(err)
	}
	var cwBody struct {
		Items []playback.ContinueWatchingItem `json:"items"`
	}
	_ = json.NewDecoder(cwResp.Body).Decode(&cwBody)
	_ = cwResp.Body.Close()
	if len(cwBody.Items) != 1 || cwBody.Items[0].MediaID != id || cwBody.Items[0].PositionMs != 1800 {
		t.Fatalf("unexpected continue watching: %+v", cwBody.Items)
	}

	// AC-06-03: reopen playback descriptor offers resume, and restart clears it
	descResume := getPlaybackHTTP(t, client, h.httpSrv.URL, id)
	if !descResume.Progress.ShouldResume || descResume.Progress.PositionMs != 1800 {
		t.Fatalf("expected resume at 1800ms, got %+v", descResume.Progress)
	}

	rRestart := putProgressHTTP(t, client, h.httpSrv.URL, id, playback.ProgressInput{Event: "restart"})
	if rRestart.PositionMs != 0 || rRestart.ShouldResume || rRestart.Completed {
		t.Fatalf("expected restart to reset progress, got %+v", rRestart)
	}

	// AC-06-04: completion marks completed & removes from Continue Watching
	rEnd := putProgressHTTP(t, client, h.httpSrv.URL, id, playback.ProgressInput{
		PositionMs:     2950,
		WatchedDeltaMs: 2950,
		Event:          "ended",
	})
	if !rEnd.Completed || rEnd.ShouldResume {
		t.Fatalf("expected completed on ended event, got %+v", rEnd)
	}

	cwResp2, _ := client.Get(h.httpSrv.URL + "/api/v1/progress/continue-watching")
	var cwBody2 struct {
		Items []playback.ContinueWatchingItem `json:"items"`
	}
	_ = json.NewDecoder(cwResp2.Body).Decode(&cwBody2)
	_ = cwResp2.Body.Close()
	if len(cwBody2.Items) != 0 {
		t.Fatalf("expected completed item removed from continue watching, got %+v", cwBody2.Items)
	}

	histResp, _ := client.Get(h.httpSrv.URL + "/api/v1/history")
	var histPage playback.HistoryPage
	_ = json.NewDecoder(histResp.Body).Decode(&histPage)
	_ = histResp.Body.Close()
	if len(histPage.Items) != 1 || histPage.Items[0].WatchedMs != 4750 {
		t.Fatalf("expected coalesced watch history 4750ms, got %+v", histPage.Items)
	}

	// AC-06-05: progress failure on unknown/invalid target does not interrupt streaming of valid media
	badReq, _ := http.NewRequest(http.MethodPut, h.httpSrv.URL+"/api/v1/media/nonexistent-id/progress", strings.NewReader(`{"position_ms":500}`))
	badReq.Header.Set("Content-Type", "application/json")
	badResp, err := client.Do(badReq)
	if err != nil {
		t.Fatal(err)
	}
	_ = badResp.Body.Close()
	if badResp.StatusCode != http.StatusNotFound {
		t.Fatalf("expected 404 for nonexistent media progress, got %d", badResp.StatusCode)
	}

	streamReq, _ := http.NewRequest(http.MethodGet, h.httpSrv.URL+"/api/v1/media/"+id+"/stream", nil)
	streamReq.Header.Set("Range", "bytes=0-511")
	sResp, err := client.Do(streamReq)
	if err != nil {
		t.Fatal(err)
	}
	_ = sResp.Body.Close()
	if sResp.StatusCode != http.StatusPartialContent {
		t.Fatalf("expected streaming to remain unaffected (206), got %d", sResp.StatusCode)
	}
}
