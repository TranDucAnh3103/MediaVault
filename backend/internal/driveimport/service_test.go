package driveimport

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"mediavault/internal/database"
	"mediavault/internal/storage"
)

func TestParseDriveLink(t *testing.T) {
	kind, id, _, err := ParseDriveLink("https://drive.google.com/drive/folders/1AbCDefGhIjkLmNoPQrStUvWxYz?usp=sharing", false)
	if err != nil || kind != SourceKindFolder || id != "1AbCDefGhIjkLmNoPQrStUvWxYz" {
		t.Fatalf("unexpected folder parse: kind=%s id=%s err=%v", kind, id, err)
	}

	kind, id, _, err = ParseDriveLink("https://drive.google.com/file/d/9XyZ_0123456789abc/view", false)
	if err != nil || kind != SourceKindFile || id != "9XyZ_0123456789abc" {
		t.Fatalf("unexpected file parse: kind=%s id=%s err=%v", kind, id, err)
	}

	if _, _, _, err := ParseDriveLink("http://127.0.0.1:8080/secret", false); err == nil {
		t.Fatal("expected SSRF host rejection when allowAnyHost=false")
	}
}

func TestSequentialFolderImportAndPersistence(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()

	root := t.TempDir()
	store, err := storage.NewManager(storage.Options{
		DataRoot:       root,
		MinFreePercent: 1,
		MinFreeBytes:   1024,
	})
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}
	if err := store.Init(); err != nil {
		t.Fatalf("store.Init: %v", err)
	}

	db, err := database.Open(ctx, filepath.Join(root, "database", "mediavault.db"), "WAL")
	if err != nil {
		t.Fatalf("db.Open: %v", err)
	}
	defer db.Close()
	if _, err := db.Migrate(ctx); err != nil {
		t.Fatalf("db.Migrate: %v", err)
	}

	var mu sync.Mutex
	var downloadOrder []string

	fakeVideo1 := []byte("\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom_video1_payload")
	fakeVideo2 := []byte("\x1a\x45\xdf\xa3\x93\x42\x82\x88matroska_video2_payload")

	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/embeddedfolderview":
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			fmt.Fprint(w, `
				<div class="flip-entry" id="entry-FileID0000001">
					<div class="flip-entry-title">clip_one.mp4</div>
				</div>
				<div class="flip-entry" id="entry-FileID0000002">
					<div class="flip-entry-title">notes.pdf</div>
				</div>
				<div class="flip-entry" id="entry-FileID0000003">
					<div class="flip-entry-title">movie_two.mkv</div>
				</div>
			`)
		case r.URL.Path == "/download" && r.URL.Query().Get("id") == "FileID0000001":
			mu.Lock()
			downloadOrder = append(downloadOrder, "FileID0000001")
			mu.Unlock()
			w.Header().Set("Content-Type", "video/mp4")
			w.Header().Set("Content-Disposition", `attachment; filename="clip_one.mp4"`)
			_, _ = w.Write(fakeVideo1)
		case r.URL.Path == "/download" && r.URL.Query().Get("id") == "FileID0000003":
			// Simulate large-file virus scan warning interstitial on first request
			if r.URL.Query().Get("uuid") == "" {
				w.Header().Set("Content-Type", "text/html")
				fmt.Fprintf(w, `<form id="download-form" action="%s/download" method="get">
					<input type="hidden" name="id" value="FileID0000003">
					<input type="hidden" name="export" value="download">
					<input type="hidden" name="confirm" value="t">
					<input type="hidden" name="uuid" value="scan-ok-token">
				</form>`, srv.URL)
				return
			}
			mu.Lock()
			downloadOrder = append(downloadOrder, "FileID0000003")
			mu.Unlock()
			w.Header().Set("Content-Type", "video/x-matroska")
			_, _ = w.Write(fakeVideo2)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	var finalizedIDs []string
	var finMu sync.Mutex

	svc := NewService(db, store, Options{
		DriveBaseURL: srv.URL,
		DownloadURL:  srv.URL + "/download",
		APIBaseURL:   srv.URL + "/drive/v3",
		HTTPClient:   srv.Client(),
	}, nil)
	svc.SetOnFinalize(func(_ context.Context, mediaID string) {
		finMu.Lock()
		finalizedIDs = append(finalizedIDs, mediaID)
		finMu.Unlock()
	})
	if err := svc.Start(ctx); err != nil {
		t.Fatalf("svc.Start: %v", err)
	}
	defer svc.Stop()

	batch, err := svc.CreateBatch(ctx, CreateInput{
		FolderURL: srv.URL + "/drive/folders/FolderID123456789",
	})
	if err != nil {
		t.Fatalf("CreateBatch: %v", err)
	}

	var done Batch
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		b, err := svc.GetBatch(ctx, batch.ID)
		if err != nil {
			t.Fatalf("GetBatch: %v", err)
		}
		if b.Status == BatchStatusCompleted {
			done = b
			break
		}
		if b.Status == BatchStatusFailed {
			t.Fatalf("batch failed unexpectedly: %s", b.ErrorMessage)
		}
		time.Sleep(50 * time.Millisecond)
	}
	if done.Status != BatchStatusCompleted {
		t.Fatalf("batch did not finish in time (last status: %s)", done.Status)
	}
	if done.TotalFiles != 2 || done.CompletedFiles != 2 || done.FailedFiles != 0 {
		bJSON, _ := json.Marshal(done)
		t.Fatalf("unexpected counts: %s", string(bJSON))
	}
	if len(downloadOrder) != 2 || downloadOrder[0] != "FileID0000001" || downloadOrder[1] != "FileID0000003" {
		t.Fatalf("expected sequential order [FileID0000001, FileID0000003], got %v", downloadOrder)
	}

	finMu.Lock()
	if len(finalizedIDs) != 2 {
		finMu.Unlock()
		t.Fatalf("expected 2 finalized media callbacks, got %d", len(finalizedIDs))
	}
	finMu.Unlock()

	for _, it := range done.Items {
		var storageKey string
		if err := db.SQL.QueryRowContext(ctx, `SELECT storage_key FROM media WHERE id = ?`, it.MediaID).Scan(&storageKey); err != nil {
			t.Fatalf("query media row %s: %v", it.MediaID, err)
		}
		abs, err := store.ResolveLibraryPath(storageKey)
		if err != nil {
			t.Fatalf("ResolveLibraryPath: %v", err)
		}
		if _, err := os.Stat(abs); err != nil {
			t.Fatalf("expected finalized media file on disk: %v", err)
		}
	}
}
