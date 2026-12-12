package httpapi_test

import (
	"bytes"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"io"
	"mime/multipart"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func makeTinyPNGBytes(t *testing.T, w, h int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	img.Set(0, 0, color.RGBA{R: 255, G: 0, B: 51, A: 255})
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestComicsLifecycleAndIsolatedStorage(t *testing.T) {
	h := newHarness(t, nil)
	client := newCookieClient(t)
	bootstrapAndLogin(t, h, client, "correct-owner-passphrase-123")

	// 1. Create comic volume
	createBody := `{"title":"One Piece Vol 1","description":"First arc","source_folder":"One Piece Vol 1"}`
	resp, err := client.Post(h.httpSrv.URL+"/api/v1/comics", "application/json", strings.NewReader(createBody))
	if err != nil {
		t.Fatal(err)
	}
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("expected 201 create comic, got %d", resp.StatusCode)
	}
	var created struct {
		ID         string `json:"id"`
		StorageDir string `json:"storage_dir"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&created); err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()

	if !strings.HasPrefix(created.StorageDir, "comics/") {
		t.Fatalf("expected isolated comics/ storage_dir, got %q", created.StorageDir)
	}

	// 2. Upload 2 pages via multipart
	var bodyBuf bytes.Buffer
	mw := multipart.NewWriter(&bodyBuf)
	png1 := makeTinyPNGBytes(t, 100, 150)
	png2 := makeTinyPNGBytes(t, 120, 180)
	for i, data := range [][]byte{png1, png2} {
		_ = mw.WriteField("page_numbers", string(rune('1'+i)))
		fw, err := mw.CreateFormFile("files", string(rune('1'+i))+".png")
		if err != nil {
			t.Fatal(err)
		}
		if _, err := fw.Write(data); err != nil {
			t.Fatal(err)
		}
	}
	_ = mw.Close()

	upReq, _ := http.NewRequest(http.MethodPost, h.httpSrv.URL+"/api/v1/comics/"+created.ID+"/pages", &bodyBuf)
	upReq.Header.Set("Content-Type", mw.FormDataContentType())
	upRes, err := client.Do(upReq)
	if err != nil {
		t.Fatal(err)
	}
	if upRes.StatusCode != http.StatusCreated {
		raw, _ := io.ReadAll(upRes.Body)
		_ = upRes.Body.Close()
		t.Fatalf("expected 201 upload pages, got %d: %s", upRes.StatusCode, string(raw))
	}
	_ = upRes.Body.Close()

	// Verify files exist strictly under ComicsDir and NOT under LibraryDir
	absPage1, err := h.store.ResolveComicPath(created.StorageDir + "/0001.png")
	if err != nil {
		t.Fatalf("ResolveComicPath: %v", err)
	}
	if _, err := os.Stat(absPage1); err != nil {
		t.Fatalf("expected page 1 at %s: %v", absPage1, err)
	}
	if !strings.HasPrefix(absPage1, filepath.Clean(h.store.ComicsDir)) {
		t.Fatalf("expected page inside ComicsDir %s, got %s", h.store.ComicsDir, absPage1)
	}

	// Verify vault usage tracks comics_bytes
	stRes, err := client.Get(h.httpSrv.URL + "/api/v1/admin/storage")
	if err != nil {
		t.Fatal(err)
	}
	var storageSnap struct {
		VaultBreakdown struct {
			ComicsBytes uint64 `json:"comics_bytes"`
			TotalBytes  uint64 `json:"total_bytes"`
		} `json:"vault_breakdown"`
		Comics struct {
			TotalComics int `json:"total_comics"`
			TotalPages  int `json:"total_pages"`
		} `json:"comics"`
	}
	_ = json.NewDecoder(stRes.Body).Decode(&storageSnap)
	_ = stRes.Body.Close()
	if storageSnap.VaultBreakdown.ComicsBytes == 0 || storageSnap.Comics.TotalComics != 1 || storageSnap.Comics.TotalPages != 2 {
		t.Fatalf("unexpected storage snapshot: %+v", storageSnap)
	}

	// 3. Cover & Page image delivery
	covRes, err := client.Get(h.httpSrv.URL + "/api/v1/comics/" + created.ID + "/cover")
	if err != nil || covRes.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 cover, got %v %v", covRes.StatusCode, err)
	}
	_ = covRes.Body.Close()

	pageRes, err := client.Get(h.httpSrv.URL + "/api/v1/comics/" + created.ID + "/pages/2")
	if err != nil || pageRes.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 page 2, got %v %v", pageRes.StatusCode, err)
	}
	_ = pageRes.Body.Close()

	// 4. Update reading progress & patch comic metadata
	progReq, _ := http.NewRequest(http.MethodPut, h.httpSrv.URL+"/api/v1/comics/"+created.ID+"/progress", strings.NewReader(`{"last_read_page":2}`))
	progReq.Header.Set("Content-Type", "application/json")
	progRes, err := client.Do(progReq)
	if err != nil || progRes.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 progress, got %v %v", progRes.StatusCode, err)
	}
	_ = progRes.Body.Close()

	patchReq, _ := http.NewRequest(http.MethodPatch, h.httpSrv.URL+"/api/v1/comics/"+created.ID, strings.NewReader(`{"title":"One Piece Vol 1 (Edited)","is_favorite":true,"cover_page_index":2}`))
	patchReq.Header.Set("Content-Type", "application/json")
	patchRes, err := client.Do(patchReq)
	if err != nil || patchRes.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 patch, got %v %v", patchRes.StatusCode, err)
	}
	_ = patchRes.Body.Close()

	// 5. Delete single page then delete entire comic folder
	delPageReq, _ := http.NewRequest(http.MethodDelete, h.httpSrv.URL+"/api/v1/comics/"+created.ID+"/pages/1", nil)
	delPageRes, err := client.Do(delPageReq)
	if err != nil || delPageRes.StatusCode != http.StatusNoContent {
		t.Fatalf("expected 204 delete page, got %v %v", delPageRes.StatusCode, err)
	}
	_ = delPageRes.Body.Close()

	delReq, _ := http.NewRequest(http.MethodDelete, h.httpSrv.URL+"/api/v1/comics/"+created.ID, nil)
	delRes, err := client.Do(delReq)
	if err != nil || delRes.StatusCode != http.StatusNoContent {
		t.Fatalf("expected 204 delete comic, got %v %v", delRes.StatusCode, err)
	}
	_ = delRes.Body.Close()

	absDir, _ := h.store.ResolveComicPath(created.StorageDir)
	if _, err := os.Stat(absDir); !os.IsNotExist(err) {
		t.Fatalf("expected comic directory %s removed on delete, stat err=%v", absDir, err)
	}
}
