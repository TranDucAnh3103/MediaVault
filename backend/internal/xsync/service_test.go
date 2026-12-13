package xsync

import (
	"bytes"
	"context"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"mediavault/internal/comics"
	"mediavault/internal/database"
	"mediavault/internal/images"
	"mediavault/internal/storage"
)

func tinyPNG(t *testing.T, w, h int) []byte {
	t.Helper()
	im := image.NewRGBA(image.Rect(0, 0, w, h))
	im.Set(0, 0, color.RGBA{R: 59, G: 59, B: 255, A: 255})
	var buf bytes.Buffer
	if err := png.Encode(&buf, im); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestXOAuthPKCEAndBookmarkSyncAndDirectImport(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()

	root := t.TempDir()
	store, err := storage.NewManager(storage.Options{
		DataRoot:       root,
		MinFreePercent: 1,
		MinFreeBytes:   1024,
	})
	if err != nil || store.Init() != nil {
		t.Fatalf("storage setup failed: %v", err)
	}
	db, err := database.Open(ctx, filepath.Join(root, "database", "mv.db"), "WAL")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Migrate(ctx); err != nil {
		t.Fatal(err)
	}

	comicRepo := comics.NewRepository(db)
	imageRepo := images.NewRepository(db)
	var finalizedCount atomic.Int32

	imgBytes := tinyPNG(t, 320, 240)
	fakeMP4 := []byte("\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom_x_video_payload")

	var mockSrv *httptest.Server
	mockSrv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/oauth2/token":
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"token_type":    "bearer",
				"access_token":  "tok-access-1",
				"refresh_token": "tok-refresh-1",
				"expires_in":    7200,
			})
		case r.URL.Path == "/2/users/me":
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"data": map[string]any{"id": "u42", "username": "stephenduc", "name": "Stephen Duc"},
			})
		case r.URL.Path == "/2/users/u42/bookmarks":
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"data": []map[string]any{
					{
						"id":   "1890001",
						"text": "Cool studio clip https://t.co/abc",
						"attachments": map[string]any{
							"media_keys": []string{"m_vid_1"},
						},
					},
					{
						"id":   "1890002",
						"text": "Poster drop",
						"attachments": map[string]any{
							"media_keys": []string{"m_img_1"},
						},
					},
				},
				"includes": map[string]any{
					"media": []map[string]any{
						{
							"media_key": "m_vid_1",
							"type":      "video",
							"variants": []map[string]any{
								{"bit_rate": 2176000, "content_type": "video/mp4", "url": mockSrv.URL + "/media/clip.mp4"},
							},
						},
						{
							"media_key": "m_img_1",
							"type":      "photo",
							"url":       mockSrv.URL + "/media/poster.png",
							"width":     320,
							"height":    240,
						},
					},
				},
			})
		case r.URL.Path == "/media/clip.mp4":
			w.Header().Set("Content-Type", "video/mp4")
			_, _ = w.Write(fakeMP4)
		case r.URL.Path == "/media/poster.png":
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write(imgBytes)
		case strings.HasPrefix(r.URL.Path, "/syndication"):
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id_str": "189000912345678901",
				"text":   "Direct import photo",
				"user":   map[string]any{"screen_name": "artist"},
				"mediaDetails": []map[string]any{
					{"type": "photo", "media_url_https": mockSrv.URL + "/media/poster.png"},
				},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer mockSrv.Close()

	svc := NewService(db, store, comicRepo, imageRepo, Options{
		AuthorizeURL:   mockSrv.URL + "/i/oauth2/authorize",
		TokenURL:       mockSrv.URL + "/oauth2/token",
		APIBaseURL:     mockSrv.URL + "/2",
		SyndicationURL: mockSrv.URL + "/syndication",
		HTTPClient:     mockSrv.Client(),
	}, nil)
	svc.SetOnFinalize(func(_ context.Context, _ string) {
		finalizedCount.Add(1)
	})
	if err := svc.Start(ctx); err != nil {
		t.Fatal(err)
	}
	defer svc.Stop()

	cid := "client-id-demo"
	redir := "http://localhost:8080/api/v1/integrations/x/oauth/callback"
	_, err = svc.UpdateConfig(ctx, ConfigInput{ClientID: &cid, RedirectURI: &redir})
	if err != nil {
		t.Fatal(err)
	}

	authURL, state, err := svc.StartOAuth(ctx, redir)
	if err != nil || !strings.Contains(authURL, "code_challenge_method=S256") {
		t.Fatalf("StartOAuth failed: url=%q err=%v", authURL, err)
	}

	status, err := svc.CompleteOAuth(ctx, state, "auth-code-123")
	if err != nil || !status.Connected || status.AccountHandle != "stephenduc" {
		t.Fatalf("CompleteOAuth failed: status=%+v err=%v", status, err)
	}

	job, err := svc.TriggerSync(ctx, SourceBookmarks)
	if err != nil {
		t.Fatal(err)
	}

	deadline := time.Now().Add(8 * time.Second)
	for time.Now().Before(deadline) {
		cur, err := svc.GetJob(ctx, job.ID)
		if err == nil && (cur.Status == JobStatusCompleted || cur.Status == JobStatusCompletedWithErrors || cur.Status == JobStatusFailed) {
			job = cur
			break
		}
		time.Sleep(50 * time.Millisecond)
	}
	if job.Status != JobStatusCompleted || job.ImportedItems != 2 {
		t.Fatalf("expected X bookmark sync completed with 2 items, got %+v", job)
	}
	if finalizedCount.Load() != 1 {
		t.Fatalf("expected 1 finalized video callback, got %d", finalizedCount.Load())
	}

	// Second sync deduplicates already-imported items
	job2, err := svc.TriggerSync(ctx, SourceBookmarks)
	if err != nil {
		t.Fatal(err)
	}
	deadline2 := time.Now().Add(8 * time.Second)
	for time.Now().Before(deadline2) {
		cur, err := svc.GetJob(ctx, job2.ID)
		if err == nil && (cur.Status == JobStatusCompleted || cur.Status == JobStatusFailed) {
			job2 = cur
			break
		}
		time.Sleep(50 * time.Millisecond)
	}
	if job2.SkippedItems != 2 {
		t.Fatalf("expected 2 skipped duplicates on second sync, got %+v", job2)
	}

	// Direct import via tweet URL without OAuth dependency
	impJob, err := svc.QueueDirectImport(ctx, ImportRequest{
		URLs: []string{"https://x.com/artist/status/189000912345678901"},
	})
	if err != nil {
		t.Fatal(err)
	}
	deadline3 := time.Now().Add(8 * time.Second)
	for time.Now().Before(deadline3) {
		cur, err := svc.GetJob(ctx, impJob.ID)
		if err == nil && cur.Status == JobStatusCompleted {
			impJob = cur
			break
		}
		time.Sleep(50 * time.Millisecond)
	}
	if impJob.ImportedItems != 1 {
		t.Fatalf("expected direct tweet import 1 item, got %+v", impJob)
	}
}
