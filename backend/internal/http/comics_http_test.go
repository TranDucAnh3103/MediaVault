package httpapi_test

import (
	"bytes"
	"encoding/json"
	"fmt"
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

func TestDuplicateComicRejected(t *testing.T) {
	h := newHarness(t, nil)
	client := newCookieClient(t)
	bootstrapAndLogin(t, h, client, "correct-owner-passphrase-123")

	createBody := `{"title":"Naruto Vol 1","source_folder":"Naruto Vol 1"}`
	resp, err := client.Post(h.httpSrv.URL+"/api/v1/comics", "application/json", strings.NewReader(createBody))
	if err != nil || resp.StatusCode != http.StatusCreated {
		t.Fatalf("expected 201 create comic, got status=%v err=%v", resp.StatusCode, err)
	}
	var created struct {
		ID string `json:"id"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&created)
	_ = resp.Body.Close()

	png1 := makeTinyPNGBytes(t, 80, 120)
	png2 := makeTinyPNGBytes(t, 90, 130)
	var bodyBuf bytes.Buffer
	mw := multipart.NewWriter(&bodyBuf)
	for i, data := range [][]byte{png1, png2} {
		_ = mw.WriteField("page_numbers", fmt.Sprintf("%d", i+1))
		fw, _ := mw.CreateFormFile("files", fmt.Sprintf("%d.png", i+1))
		_, _ = fw.Write(data)
	}
	_ = mw.Close()

	upReq, _ := http.NewRequest(http.MethodPost, h.httpSrv.URL+"/api/v1/comics/"+created.ID+"/pages", &bodyBuf)
	upReq.Header.Set("Content-Type", mw.FormDataContentType())
	upRes, err := client.Do(upReq)
	if err != nil || upRes.StatusCode != http.StatusCreated {
		t.Fatalf("expected 201 upload pages, got %v %v", upRes.StatusCode, err)
	}
	_ = upRes.Body.Close()

	totalBytes := len(png1) + len(png2)
	manifestJSON, _ := json.Marshal([]string{
		fmt.Sprintf("1.png:%d", len(png1)),
		fmt.Sprintf("2.png:%d", len(png2)),
	})

	// 1. Same title + identical pages rejected with 409 duplicate_comic.
	dupTitleBody := fmt.Sprintf(`{"title":"Naruto Vol 1","page_count":2,"total_size_bytes":%d,"page_manifest":%s}`, totalBytes, string(manifestJSON))
	dupRes, err := client.Post(h.httpSrv.URL+"/api/v1/comics", "application/json", strings.NewReader(dupTitleBody))
	if err != nil {
		t.Fatal(err)
	}
	_ = dupRes.Body.Close()
	if dupRes.StatusCode != http.StatusConflict {
		t.Fatalf("expected 409 for duplicate title+pages comic, got %d", dupRes.StatusCode)
	}

	// 2. Different title but identical page manifest + size rejected with 409.
	dupPagesBody := fmt.Sprintf(`{"title":"Naruto Vol 1 (Copy)","page_count":2,"total_size_bytes":%d,"page_manifest":%s}`, totalBytes, string(manifestJSON))
	dupRes2, err := client.Post(h.httpSrv.URL+"/api/v1/comics", "application/json", strings.NewReader(dupPagesBody))
	if err != nil {
		t.Fatal(err)
	}
	_ = dupRes2.Body.Close()
	if dupRes2.StatusCode != http.StatusConflict {
		t.Fatalf("expected 409 for duplicate comic image manifest, got %d", dupRes2.StatusCode)
	}

	// 3. Different page count/content with another chapter is allowed.
	otherBody := fmt.Sprintf(`{"title":"Naruto Vol 1","page_count":5,"total_size_bytes":%d}`, totalBytes+999)
	otherRes, err := client.Post(h.httpSrv.URL+"/api/v1/comics", "application/json", strings.NewReader(otherBody))
	if err != nil {
		t.Fatal(err)
	}
	_ = otherRes.Body.Close()
	if otherRes.StatusCode != http.StatusCreated {
		t.Fatalf("expected 201 for distinct volume with same title, got %d", otherRes.StatusCode)
	}
}

func TestComicPageWindowPagination(t *testing.T) {
	h := newHarness(t, nil)
	client := newCookieClient(t)
	bootstrapAndLogin(t, h, client, "correct-owner-passphrase-123")

	resp, err := client.Post(h.httpSrv.URL+"/api/v1/comics", "application/json", strings.NewReader(`{"title":"Big Manga"}`))
	if err != nil || resp.StatusCode != http.StatusCreated {
		t.Fatalf("create comic failed: %v", err)
	}
	var created struct {
		ID string `json:"id"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&created)
	_ = resp.Body.Close()

	// Upload 15 pages in 2 batches cleanly.
	pngBytes := makeTinyPNGBytes(t, 40, 60)
	for _, start := range []int{1, 11} {
		end := start + 9
		if end > 15 {
			end = 15
		}
		var bodyBuf bytes.Buffer
		mw := multipart.NewWriter(&bodyBuf)
		for p := start; p <= end; p++ {
			_ = mw.WriteField("page_numbers", fmt.Sprintf("%d", p))
			fw, _ := mw.CreateFormFile("files", fmt.Sprintf("%02d.png", p))
			_, _ = fw.Write(pngBytes)
		}
		_ = mw.Close()
		upReq, _ := http.NewRequest(http.MethodPost, h.httpSrv.URL+"/api/v1/comics/"+created.ID+"/pages", &bodyBuf)
		upReq.Header.Set("Content-Type", mw.FormDataContentType())
		upRes, err := client.Do(upReq)
		if err != nil || upRes.StatusCode != http.StatusCreated {
			t.Fatalf("upload batch %d..%d failed: %v status=%v", start, end, err, upRes.StatusCode)
		}
		_ = upRes.Body.Close()
	}

	// GET /api/v1/comics/{id}?offset=0&limit=10 returns only first 10 pages.
	resFirst, err := client.Get(h.httpSrv.URL + "/api/v1/comics/" + created.ID + "?offset=0&limit=10")
	if err != nil || resFirst.StatusCode != http.StatusOK {
		t.Fatalf("get comic window failed: %v", err)
	}
	var firstBody struct {
		PageCount int `json:"page_count"`
		Pages     []struct {
			PageNumber int `json:"page_number"`
		} `json:"pages"`
	}
	_ = json.NewDecoder(resFirst.Body).Decode(&firstBody)
	_ = resFirst.Body.Close()
	if firstBody.PageCount != 15 || len(firstBody.Pages) != 10 || firstBody.Pages[9].PageNumber != 10 {
		t.Fatalf("expected page_count=15 and first 10 pages, got %+v", firstBody)
	}

	// GET /api/v1/comics/{id}/pages?offset=10&limit=10 returns remaining 5 pages and has_more=false.
	resWin, err := client.Get(h.httpSrv.URL + "/api/v1/comics/" + created.ID + "/pages?offset=10&limit=10")
	if err != nil || resWin.StatusCode != http.StatusOK {
		t.Fatalf("get pages window failed: %v", err)
	}
	var winBody struct {
		TotalPages int  `json:"total_pages"`
		Offset     int  `json:"offset"`
		Limit      int  `json:"limit"`
		HasMore    bool `json:"has_more"`
		Pages      []struct {
			PageNumber int `json:"page_number"`
		} `json:"pages"`
	}
	_ = json.NewDecoder(resWin.Body).Decode(&winBody)
	_ = resWin.Body.Close()
	if winBody.TotalPages != 15 || winBody.HasMore || len(winBody.Pages) != 5 || winBody.Pages[0].PageNumber != 11 {
		t.Fatalf("unexpected second window: %+v", winBody)
	}

	// GET /api/v1/comics/{id}?offset=5&limit=5 includes full page_slots for upfront skeletons.
	resCentered, err := client.Get(h.httpSrv.URL + "/api/v1/comics/" + created.ID + "?offset=5&limit=5")
	if err != nil || resCentered.StatusCode != http.StatusOK {
		t.Fatalf("get centered comic failed: %v", err)
	}
	var centeredBody struct {
		PageCount int `json:"page_count"`
		PageSlots []struct {
			PageNumber int `json:"page_number"`
			Width      int `json:"width"`
			Height     int `json:"height"`
		} `json:"page_slots"`
	}
	_ = json.NewDecoder(resCentered.Body).Decode(&centeredBody)
	_ = resCentered.Body.Close()
	if len(centeredBody.PageSlots) != 15 || centeredBody.PageSlots[14].PageNumber != 15 {
		t.Fatalf("expected all 15 upfront page_slots, got %d", len(centeredBody.PageSlots))
	}

	// GET /api/v1/comics/{id}/position resolves rollback index & page
	cPosRes, err := client.Get(h.httpSrv.URL + "/api/v1/comics/" + created.ID + "/position?limit=12")
	if err != nil || cPosRes.StatusCode != http.StatusOK {
		t.Fatalf("comic position GET failed: %v", err)
	}
	var cPos struct {
		Found bool `json:"found"`
		Page  int  `json:"page"`
	}
	_ = json.NewDecoder(cPosRes.Body).Decode(&cPos)
	_ = cPosRes.Body.Close()
	if !cPos.Found || cPos.Page != 1 {
		t.Fatalf("unexpected comic position: %+v", cPos)
	}

	// GET /api/v1/comics/{id}/cover serves cached JPEG thumbnail unless ?full=1
	covThumb, err := client.Get(h.httpSrv.URL + "/api/v1/comics/" + created.ID + "/cover")
	if err != nil || covThumb.StatusCode != http.StatusOK {
		t.Fatalf("cover thumb GET failed: %v", err)
	}
	_ = covThumb.Body.Close()
	if ct := covThumb.Header.Get("Content-Type"); ct != "image/jpeg" {
		t.Fatalf("expected compressed image/jpeg cover thumbnail, got %q", ct)
	}
	covFull, err := client.Get(h.httpSrv.URL + "/api/v1/comics/" + created.ID + "/cover?full=1")
	if err != nil || covFull.StatusCode != http.StatusOK {
		t.Fatalf("cover full GET failed: %v", err)
	}
	_ = covFull.Body.Close()
	if ct := covFull.Header.Get("Content-Type"); ct != "image/png" {
		t.Fatalf("expected original image/png for ?full=1, got %q", ct)
	}
}
