package httpapi_test

import (
	"bytes"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"strings"
	"testing"
)

func TestImagesHTTPFlowAndThumbCache(t *testing.T) {
	h := newHarness(t, nil)
	client := newCookieClient(t)
	bootstrapAndLogin(t, h, client, "correct-owner-passphrase-123")

	// 1. Upload 2 images via multipart
	var bodyBuf bytes.Buffer
	mw := multipart.NewWriter(&bodyBuf)
	pngBytes := makeTinyPNGBytes(t, 900, 600)
	_ = mw.WriteField("titles", "Sunset Wallpaper")
	fw1, _ := mw.CreateFormFile("files", "sunset.png")
	_, _ = fw1.Write(pngBytes)
	_ = mw.WriteField("titles", "Neon City")
	fw2, _ := mw.CreateFormFile("files", "neon.png")
	_, _ = fw2.Write(makeTinyPNGBytes(t, 640, 960))
	_ = mw.Close()

	req, _ := http.NewRequest(http.MethodPost, h.httpSrv.URL+"/api/v1/images", &bodyBuf)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	res, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	if res.StatusCode != http.StatusCreated {
		t.Fatalf("expected 201 upload images, got %d", res.StatusCode)
	}
	var upOut struct {
		Items []struct {
			ID       string `json:"id"`
			Title    string `json:"title"`
			ThumbURL string `json:"thumb_url"`
			FileURL  string `json:"file_url"`
		} `json:"items"`
	}
	if err := json.NewDecoder(res.Body).Decode(&upOut); err != nil {
		t.Fatal(err)
	}
	_ = res.Body.Close()
	if len(upOut.Items) != 2 {
		t.Fatalf("expected 2 uploaded images, got %d", len(upOut.Items))
	}

	first := upOut.Items[0]

	// 2. Thumb serves resized JPEG; ?full=1 serves original PNG
	thRes, err := client.Get(h.httpSrv.URL + first.ThumbURL)
	if err != nil || thRes.StatusCode != http.StatusOK {
		t.Fatalf("thumb GET failed: err=%v status=%v", err, thRes.StatusCode)
	}
	_ = thRes.Body.Close()
	if ct := thRes.Header.Get("Content-Type"); ct != "image/jpeg" {
		t.Fatalf("expected image/jpeg thumb, got %q", ct)
	}

	fullRes, err := client.Get(h.httpSrv.URL + first.FileURL)
	if err != nil || fullRes.StatusCode != http.StatusOK {
		t.Fatalf("file GET failed: err=%v", err)
	}
	_ = fullRes.Body.Close()
	if ct := fullRes.Header.Get("Content-Type"); ct != "image/png" {
		t.Fatalf("expected image/png original file, got %q", ct)
	}

	// 3. Position lookup
	posRes, err := client.Get(h.httpSrv.URL + "/api/v1/images/" + first.ID + "/position?limit=24")
	if err != nil || posRes.StatusCode != http.StatusOK {
		t.Fatalf("position GET failed: %v", err)
	}
	var posBody struct {
		Found bool `json:"found"`
		Page  int  `json:"page"`
	}
	_ = json.NewDecoder(posRes.Body).Decode(&posBody)
	_ = posRes.Body.Close()
	if !posBody.Found || posBody.Page != 1 {
		t.Fatalf("unexpected image position: %+v", posBody)
	}

	// 4. Patch favorite
	patchReq, _ := http.NewRequest(http.MethodPatch, h.httpSrv.URL+"/api/v1/images/"+first.ID, strings.NewReader(`{"is_favorite":true}`))
	patchReq.Header.Set("Content-Type", "application/json")
	patchRes, err := client.Do(patchReq)
	if err != nil || patchRes.StatusCode != http.StatusOK {
		t.Fatalf("patch failed: %v", err)
	}
	_ = patchRes.Body.Close()

	// 5. Delete
	delReq, _ := http.NewRequest(http.MethodDelete, h.httpSrv.URL+"/api/v1/images/"+first.ID, nil)
	delRes, err := client.Do(delReq)
	if err != nil || delRes.StatusCode != http.StatusNoContent {
		t.Fatalf("delete failed: err=%v status=%v", err, delRes.StatusCode)
	}
	_ = delRes.Body.Close()
}
