package streaming

import (
	"bytes"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"

	"mediavault/internal/storage"
)

type fakeDisk struct{}

func (fakeDisk) Stat(string) (storage.DiskStats, error) {
	return storage.DiskStats{TotalBytes: 100 << 30, AvailableBytes: 80 << 30}, nil
}

func TestDeliverer_GoServeContentRangesAndXAccel(t *testing.T) {
	root := t.TempDir()
	store, err := storage.NewManager(storage.Options{DataRoot: root, DiskChecker: fakeDisk{}})
	if err != nil {
		t.Fatal(err)
	}
	if err := store.Init(); err != nil {
		t.Fatal(err)
	}

	id, _ := storage.NewOpaqueID()
	key, err := store.NewLibraryKey(id, "test.mp4")
	if err != nil {
		t.Fatal(err)
	}
	abs, err := store.EnsureLibraryParentDir(key)
	if err != nil {
		t.Fatal(err)
	}
	payload := bytes.Repeat([]byte("0123456789ABCDEF"), 256) // 4096 bytes
	if err := os.WriteFile(abs, payload, 0o640); err != nil {
		t.Fatal(err)
	}

	var active atomic.Int32
	deliv := NewDeliverer(ModeGo, "/_media_internal", store, func(d int32) {
		active.Add(d)
	})

	// 206 Partial Content bytes=0-1023
	req := httptest.NewRequest(http.MethodGet, "/stream", nil)
	req.Header.Set("Range", "bytes=0-1023")
	rec := httptest.NewRecorder()
	if err := deliv.ServeMedia(rec, req, key, "video/mp4", "test.mp4"); err != nil {
		t.Fatal(err)
	}
	if rec.Code != http.StatusPartialContent {
		t.Fatalf("expected 206, got %d", rec.Code)
	}
	if rec.Header().Get("Content-Range") != "bytes 0-1023/4096" {
		t.Fatalf("unexpected Content-Range: %q", rec.Header().Get("Content-Range"))
	}
	if rec.Header().Get("Accept-Ranges") != "bytes" {
		t.Fatalf("unexpected Accept-Ranges: %q", rec.Header().Get("Accept-Ranges"))
	}
	if !bytes.Equal(rec.Body.Bytes(), payload[:1024]) {
		t.Fatal("range body mismatch")
	}
	if active.Load() != 0 {
		t.Fatalf("expected active stream counter back to 0, got %d", active.Load())
	}

	// 416 Range Not Satisfiable
	reqBad := httptest.NewRequest(http.MethodGet, "/stream", nil)
	reqBad.Header.Set("Range", "bytes=9999-10000")
	recBad := httptest.NewRecorder()
	if err := deliv.ServeMedia(recBad, reqBad, key, "video/mp4", "test.mp4"); err != nil {
		t.Fatal(err)
	}
	if recBad.Code != http.StatusRequestedRangeNotSatisfiable {
		t.Fatalf("expected 416, got %d", recBad.Code)
	}

	// X-Accel-Redirect mode
	xDeliv := NewDeliverer(ModeXAccel, "/_media_internal", store, nil)
	reqX := httptest.NewRequest(http.MethodGet, "/stream", nil)
	recX := httptest.NewRecorder()
	if err := xDeliv.ServeMedia(recX, reqX, key, "video/mp4", "test.mp4"); err != nil {
		t.Fatal(err)
	}
	if recX.Code != http.StatusOK {
		t.Fatalf("expected 200 for X-Accel-Redirect, got %d", recX.Code)
	}
	wantRedirect := "/_media_internal/" + key[len("library/"):]
	if recX.Header().Get("X-Accel-Redirect") != wantRedirect {
		t.Fatalf("expected X-Accel-Redirect %q, got %q", wantRedirect, recX.Header().Get("X-Accel-Redirect"))
	}

	// Missing file returns ErrFileMissing
	_ = os.Remove(filepath.Clean(abs))
	recMissing := httptest.NewRecorder()
	if err := deliv.ServeMedia(recMissing, httptest.NewRequest(http.MethodGet, "/stream", nil), key, "video/mp4", "test.mp4"); !errors.Is(err, ErrFileMissing) {
		t.Fatalf("expected ErrFileMissing, got %v", err)
	}
}

func TestDeliverer_ClampsOpenEndedRangeTo4MiBChunk(t *testing.T) {
	root := t.TempDir()
	store, err := storage.NewManager(storage.Options{DataRoot: root, DiskChecker: fakeDisk{}})
	if err != nil {
		t.Fatal(err)
	}
	if err := store.Init(); err != nil {
		t.Fatal(err)
	}

	id, _ := storage.NewOpaqueID()
	key, _ := store.NewLibraryKey(id, "large.mp4")
	abs, _ := store.EnsureLibraryParentDir(key)
	totalSize := 5 * 1024 * 1024 // 5 MiB (> 4 MiB chunk cap)
	payload := bytes.Repeat([]byte("A"), totalSize)
	if err := os.WriteFile(abs, payload, 0o640); err != nil {
		t.Fatal(err)
	}

	deliv := NewDeliverer(ModeGo, "/_media_internal", store, nil)

	req1 := httptest.NewRequest(http.MethodGet, "/stream", nil)
	req1.Header.Set("Range", "bytes=0-")
	rec1 := httptest.NewRecorder()
	if err := deliv.ServeMedia(rec1, req1, key, "video/mp4", "large.mp4"); err != nil {
		t.Fatal(err)
	}
	if rec1.Code != http.StatusPartialContent {
		t.Fatalf("expected 206, got %d", rec1.Code)
	}
	if got := rec1.Header().Get("Content-Range"); got != "bytes 0-4194303/5242880" {
		t.Fatalf("expected 4 MiB capped Content-Range, got %q", got)
	}
	if rec1.Body.Len() != 4*1024*1024 {
		t.Fatalf("expected 4 MiB body, got %d", rec1.Body.Len())
	}

	req2 := httptest.NewRequest(http.MethodGet, "/stream", nil)
	req2.Header.Set("Range", "bytes=4194304-")
	rec2 := httptest.NewRecorder()
	if err := deliv.ServeMedia(rec2, req2, key, "video/mp4", "large.mp4"); err != nil {
		t.Fatal(err)
	}
	if got := rec2.Header().Get("Content-Range"); got != "bytes 4194304-5242879/5242880" {
		t.Fatalf("expected remaining 1 MiB Content-Range, got %q", got)
	}
	if rec2.Body.Len() != 1*1024*1024 {
		t.Fatalf("expected 1 MiB remainder body, got %d", rec2.Body.Len())
	}
}

func TestDeliverer_BoostCookieAndSpeedMultiplier(t *testing.T) {
	root := t.TempDir()
	store, err := storage.NewManager(storage.Options{DataRoot: root, DiskChecker: fakeDisk{}})
	if err != nil || store.Init() != nil {
		t.Fatal("storage setup failed")
	}

	id, _ := storage.NewOpaqueID()
	key, _ := store.NewLibraryKey(id, "boost.mp4")
	abs, _ := store.EnsureLibraryParentDir(key)
	totalSize := 7 * 1024 * 1024 // 7 MiB
	if err := os.WriteFile(abs, bytes.Repeat([]byte("B"), totalSize), 0o640); err != nil {
		t.Fatal(err)
	}

	deliv := NewDeliverer(ModeGo, "/_media_internal", store, nil)
	deliv.SetChunkBytes(4 * 1024 * 1024)
	deliv.SetBoostMultiplier(1.5) // 4 MiB * 1.5 = 6 MiB

	req := httptest.NewRequest(http.MethodGet, "/stream", nil)
	req.Header.Set("Range", "bytes=0-")
	req.AddCookie(&http.Cookie{Name: "mv_stream_boost", Value: "1.5"})
	rec := httptest.NewRecorder()
	if err := deliv.ServeMedia(rec, req, key, "video/mp4", "boost.mp4"); err != nil {
		t.Fatal(err)
	}
	if rec.Body.Len() != 6*1024*1024 {
		t.Fatalf("expected 6 MiB boosted chunk via mv_stream_boost cookie, got %d", rec.Body.Len())
	}
}
