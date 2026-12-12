package httpapi_test

import (
	"bytes"
	"encoding/json"
	"net/http"
	"testing"

	"mediavault/internal/media"
	"mediavault/internal/upload"
)

func TestUploadListRelatedAndPositionHTTP(t *testing.T) {
	h := newPhase3Harness(t, phase3Opts{})
	client := newCookieClient(t)
	bootstrapAndLogin(t, h.testHarness, client, "correct-horse-battery-staple")

	// 1. Active upload sessions listing
	createPayload, _ := json.Marshal(map[string]any{
		"original_filename": "pending-clip.mp4",
		"title":             "Pending Clip",
		"expected_size":     4096,
	})
	resp, err := client.Post(h.httpSrv.URL+"/api/v1/uploads", "application/json", bytes.NewReader(createPayload))
	if err != nil {
		t.Fatal(err)
	}
	var created upload.Session
	_ = json.NewDecoder(resp.Body).Decode(&created)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("expected 201 create upload, got %d", resp.StatusCode)
	}

	listResp, err := client.Get(h.httpSrv.URL + "/api/v1/uploads")
	if err != nil {
		t.Fatal(err)
	}
	var listBody struct {
		Items []upload.Session `json:"items"`
	}
	_ = json.NewDecoder(listResp.Body).Decode(&listBody)
	_ = listResp.Body.Close()
	if listResp.StatusCode != http.StatusOK || len(listBody.Items) != 1 || listBody.Items[0].ID != created.ID {
		t.Fatalf("expected 1 active upload %s, got status=%d items=%+v", created.ID, listResp.StatusCode, listBody.Items)
	}

	// Cancel so sequential upload slot is freed
	delReq, _ := http.NewRequest(http.MethodDelete, h.httpSrv.URL+"/api/v1/uploads/"+created.ID, nil)
	delResp, err := client.Do(delReq)
	if err != nil {
		t.Fatal(err)
	}
	_ = delResp.Body.Close()

	// 2. Upload three clips and check /related + /position
	id1 := uploadFixtureHTTP(t, h.testHarness, client, "sample_short.mp4", "beach_sunset_part1.mp4")
	id2 := uploadFixtureHTTP(t, h.testHarness, client, "sample_short.mp4", "beach_sunset_part2.mp4")
	id3 := uploadFixtureHTTP(t, h.testHarness, client, "sample_short.mp4", "mountain_hike.mp4")

	waitForMediaCondition(t, client, h.httpSrv.URL, id1, func(m media.Media) bool { return m.MediaStatus == media.StatusReady })
	waitForMediaCondition(t, client, h.httpSrv.URL, id2, func(m media.Media) bool { return m.MediaStatus == media.StatusReady })
	waitForMediaCondition(t, client, h.httpSrv.URL, id3, func(m media.Media) bool { return m.MediaStatus == media.StatusReady })

	relResp, err := client.Get(h.httpSrv.URL + "/api/v1/media/" + id1 + "/related?limit=5")
	if err != nil {
		t.Fatal(err)
	}
	var relBody struct {
		Items []media.Media `json:"items"`
	}
	_ = json.NewDecoder(relResp.Body).Decode(&relBody)
	_ = relResp.Body.Close()
	if relResp.StatusCode != http.StatusOK || len(relBody.Items) != 2 || relBody.Items[0].ID != id2 {
		t.Fatalf("expected %s first in related list, got status=%d items=%+v", id2, relResp.StatusCode, relBody.Items)
	}

	posResp, err := client.Get(h.httpSrv.URL + "/api/v1/media/" + id1 + "/position?limit=1&sort=newest")
	if err != nil {
		t.Fatal(err)
	}
	var posBody media.MediaPosition
	_ = json.NewDecoder(posResp.Body).Decode(&posBody)
	_ = posResp.Body.Close()
	if posResp.StatusCode != http.StatusOK || !posBody.Found || posBody.Page != 3 || posBody.Index != 2 {
		t.Fatalf("expected id1 at page=3 index=2 with limit=1 newest, got status=%d body=%+v", posResp.StatusCode, posBody)
	}
}
