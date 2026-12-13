package httpapi_test

import (
	"bytes"
	"context"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"strings"
	"testing"
)

func TestUnifiedSearchAndAdminSettingsHTTP(t *testing.T) {
	h := newHarness(t, nil)
	client := newCookieClient(t)
	bootstrapAndLogin(t, h, client, "correct-owner-passphrase-123")
	ctx := context.Background()

	// Seed 1 landscape video + 1 portrait short directly into SQLite
	nowStr := "2026-12-12T00:00:00Z"
	if _, err := h.db.SQL.ExecContext(ctx, `
		INSERT INTO media (
			id, title, original_filename, storage_key, container, mime_type,
			size_bytes, width, height, duration_ms, metadata_status, thumbnail_status, media_status,
			created_at, updated_at
		) VALUES
			('vid-search-1', 'Galaxy Landscape Trailer', 'galaxy_trailer.mp4', 'library/vid-search-1.mp4', 'mp4', 'video/mp4', 1024, 1920, 1080, 12000, 'ready', 'ready', 'ready', ?, ?),
			('short-search-1', 'Galaxy Portrait Short', 'galaxy_reel.mp4', 'library/short-search-1.mp4', 'mp4', 'video/mp4', 1024, 1080, 1920, 8000, 'ready', 'ready', 'ready', ?, ?)`,
		nowStr, nowStr, nowStr, nowStr,
	); err != nil {
		t.Fatal(err)
	}

	// Seed 1 comic + 1 image matching "Galaxy"
	cRes, err := client.Post(h.httpSrv.URL+"/api/v1/comics", "application/json", strings.NewReader(`{"title":"Galaxy Manga"}`))
	if err != nil || cRes.StatusCode != http.StatusCreated {
		t.Fatalf("create comic failed: %v", err)
	}
	_ = cRes.Body.Close()

	var bodyBuf bytes.Buffer
	mw := multipart.NewWriter(&bodyBuf)
	_ = mw.WriteField("titles", "Galaxy Artwork")
	fw, _ := mw.CreateFormFile("files", "galaxy.png")
	_, _ = fw.Write(makeTinyPNGBytes(t, 120, 120))
	_ = mw.Close()
	iReq, _ := http.NewRequest(http.MethodPost, h.httpSrv.URL+"/api/v1/images", &bodyBuf)
	iReq.Header.Set("Content-Type", mw.FormDataContentType())
	iRes, err := client.Do(iReq)
	if err != nil || iRes.StatusCode != http.StatusCreated {
		t.Fatalf("create image failed: %v", err)
	}
	_ = iRes.Body.Close()

	// Unified omni-search
	sRes, err := client.Get(h.httpSrv.URL + "/api/v1/search/all?q=Galaxy")
	if err != nil || sRes.StatusCode != http.StatusOK {
		t.Fatalf("search/all failed: err=%v status=%v", err, sRes.StatusCode)
	}
	var sBody struct {
		Videos struct {
			Total int `json:"total"`
		} `json:"videos"`
		Shorts struct {
			Total int `json:"total"`
		} `json:"shorts"`
		Comics struct {
			Total int `json:"total"`
		} `json:"comics"`
		Images struct {
			Total int `json:"total"`
		} `json:"images"`
		Total int `json:"total"`
	}
	if err := json.NewDecoder(sRes.Body).Decode(&sBody); err != nil {
		t.Fatal(err)
	}
	_ = sRes.Body.Close()

	if sBody.Videos.Total != 1 || sBody.Shorts.Total != 1 || sBody.Comics.Total != 1 || sBody.Images.Total != 1 || sBody.Total != 4 {
		t.Fatalf("expected 1 match per category (total 4), got %+v", sBody)
	}

	// Admin settings update + client settings fetch
	putReq, _ := http.NewRequest(http.MethodPut, h.httpSrv.URL+"/api/v1/admin/settings", strings.NewReader(`{
		"stream_chunk_mb":8,
		"x2_boost_multiplier":1.5,
		"default_playback_rate":1.25,
		"autoplay_next_default":true,
		"completion_threshold_pct":90,
		"thumbnail_preset":"balanced",
		"library_page_size":24,
		"comics_page_size":24,
		"images_page_size":36,
		"comic_window_size":10,
		"comic_default_mode":"strip",
		"upload_chunk_mb":4,
		"comic_upload_batch_files":4,
		"comic_upload_batch_mb":16,
		"job_timeout_seconds":60
	}`))
	putReq.Header.Set("Content-Type", "application/json")
	putRes, err := client.Do(putReq)
	if err != nil || putRes.StatusCode != http.StatusOK {
		t.Fatalf("admin PUT settings failed: err=%v status=%v", err, putRes.StatusCode)
	}
	_ = putRes.Body.Close()

	cliRes, err := client.Get(h.httpSrv.URL + "/api/v1/settings/client")
	if err != nil || cliRes.StatusCode != http.StatusOK {
		t.Fatalf("client GET settings failed: %v", err)
	}
	var cliBody struct {
		StreamChunkMB       int     `json:"stream_chunk_mb"`
		DefaultPlaybackRate float64 `json:"default_playback_rate"`
		ImagesPageSize      int     `json:"images_page_size"`
	}
	_ = json.NewDecoder(cliRes.Body).Decode(&cliBody)
	_ = cliRes.Body.Close()
	if cliBody.StreamChunkMB != 8 || cliBody.DefaultPlaybackRate != 1.25 || cliBody.ImagesPageSize != 36 {
		t.Fatalf("unexpected client settings: %+v", cliBody)
	}
}
