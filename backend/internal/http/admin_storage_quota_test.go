package httpapi_test

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"os"
	"testing"

	"mediavault/internal/config"
	"mediavault/internal/storage"
)

func TestAdminStorageQuotaEnforcementAndPersistence(t *testing.T) {
	h := newHarness(t, nil)
	client := newCookieClient(t)
	bootstrapAndLogin(t, h, client, "correct-owner-passphrase-123")

	// 1. Default isolated quota must be 100 GiB.
	resp, err := client.Get(h.httpSrv.URL + "/api/v1/admin/storage")
	if err != nil {
		t.Fatal(err)
	}
	var st struct {
		QuotaBytes          uint64 `json:"quota_bytes"`
		VaultUsedBytes      uint64 `json:"vault_used_bytes"`
		VaultAvailableBytes uint64 `json:"vault_available_bytes"`
		MaxSafeQuotaBytes   uint64 `json:"max_safe_quota_bytes"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&st); err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()

	if st.QuotaBytes != config.DefaultStorageQuotaBytes {
		t.Fatalf("default quota_bytes = %d, want %d (100 GiB)", st.QuotaBytes, config.DefaultStorageQuotaBytes)
	}

	// 2. Reject invalid quotas (< 1 GiB or > maxSafeQuota).
	reqSmall, _ := http.NewRequest(http.MethodPut, h.httpSrv.URL+"/api/v1/admin/storage/quota", bytes.NewBufferString(`{"quota_gb":0.5}`))
	reqSmall.Header.Set("Content-Type", "application/json")
	resSmall, err := client.Do(reqSmall)
	if err != nil {
		t.Fatal(err)
	}
	_ = resSmall.Body.Close()
	if resSmall.StatusCode != http.StatusBadRequest {
		t.Fatalf("expected 400 for 0.5 GiB quota, got %d", resSmall.StatusCode)
	}

	reqTooBig, _ := http.NewRequest(http.MethodPut, h.httpSrv.URL+"/api/v1/admin/storage/quota", bytes.NewBufferString(`{"quota_gb":490}`))
	reqTooBig.Header.Set("Content-Type", "application/json")
	resTooBig, err := client.Do(reqTooBig)
	if err != nil {
		t.Fatal(err)
	}
	_ = resTooBig.Body.Close()
	if resTooBig.StatusCode != http.StatusBadRequest {
		t.Fatalf("expected 400 for 490 GiB quota (> safe disk), got %d", resTooBig.StatusCode)
	}

	// 3. Lower quota to 1 GiB via API, verify persistence in app_settings, and enforce 507 on upload > 1 GiB.
	reqOK, _ := http.NewRequest(http.MethodPut, h.httpSrv.URL+"/api/v1/admin/storage/quota", bytes.NewBufferString(`{"quota_gb":1}`))
	reqOK.Header.Set("Content-Type", "application/json")
	resOK, err := client.Do(reqOK)
	if err != nil {
		t.Fatal(err)
	}
	if resOK.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 updating quota to 1 GiB, got %d", resOK.StatusCode)
	}
	_ = resOK.Body.Close()

	var persisted string
	if err := h.db.SQL.QueryRowContext(context.Background(), `SELECT value FROM app_settings WHERE key = 'storage_quota_bytes'`).Scan(&persisted); err != nil {
		t.Fatalf("expected app_settings row, got %v", err)
	}
	if persisted != "1073741824" {
		t.Fatalf("persisted quota = %q, want 1073741824", persisted)
	}

	// Put a 1 GiB sparse/marker check? No, test upload requesting 1.5 GiB against 1 GiB vault quota!
	uploadPayload := `{"original_filename":"big.mp4","expected_size":1610612736}`
	reqUp, _ := http.NewRequest(http.MethodPost, h.httpSrv.URL+"/api/v1/uploads", bytes.NewBufferString(uploadPayload))
	reqUp.Header.Set("Content-Type", "application/json")
	resUp, err := client.Do(reqUp)
	if err != nil {
		t.Fatal(err)
	}
	var errBody struct {
		Error struct {
			Code string `json:"code"`
		} `json:"error"`
	}
	_ = json.NewDecoder(resUp.Body).Decode(&errBody)
	_ = resUp.Body.Close()
	if resUp.StatusCode != http.StatusInsufficientStorage || errBody.Error.Code != "storage_quota_exceeded" {
		t.Fatalf("expected 507 storage_quota_exceeded, got status=%d code=%s", resUp.StatusCode, errBody.Error.Code)
	}

	// Also verify existing media files count cleanly in vault_used_bytes, cannot lower quota below usage,
	// and DELETE /api/v1/media/{id} removes the underlying files and reclaims vault_used_bytes.
	medID, _ := storage.NewOpaqueID()
	libKey, _ := h.store.NewLibraryKey(medID, "existing.mp4")
	abs, _ := h.store.EnsureLibraryParentDir(libKey)
	f, err := os.Create(abs)
	if err != nil {
		t.Fatal(err)
	}
	if err := f.Truncate(2 << 30); err != nil {
		_ = f.Close()
		t.Fatal(err)
	}
	_ = f.Close()

	nowStr := "2026-12-12T00:00:00Z"
	if _, err := h.db.SQL.ExecContext(context.Background(), `
		INSERT INTO media (
			id, title, original_filename, storage_key, size_bytes,
			metadata_status, thumbnail_status, media_status, created_at, updated_at
		) VALUES (?, 'existing', 'existing.mp4', ?, ?, 'ready', 'ready', 'ready', ?, ?)`,
		medID, libKey, int64(2<<30), nowStr, nowStr,
	); err != nil {
		t.Fatal(err)
	}

	snapResp, err := client.Get(h.httpSrv.URL + "/api/v1/admin/storage")
	if err != nil {
		t.Fatal(err)
	}
	_ = json.NewDecoder(snapResp.Body).Decode(&st)
	_ = snapResp.Body.Close()
	if st.VaultUsedBytes < uint64(2<<30) {
		t.Fatalf("expected vault_used_bytes >= 2 GiB, got %d", st.VaultUsedBytes)
	}

	// Attempting to lower quota to 1 GiB while 2 GiB is used must fail with quota_below_usage.
	reqLow, _ := http.NewRequest(http.MethodPut, h.httpSrv.URL+"/api/v1/admin/storage/quota", bytes.NewBufferString(`{"quota_gb":1}`))
	reqLow.Header.Set("Content-Type", "application/json")
	resLow, err := client.Do(reqLow)
	if err != nil {
		t.Fatal(err)
	}
	var lowErr struct {
		Error struct {
			Code string `json:"code"`
		} `json:"error"`
	}
	_ = json.NewDecoder(resLow.Body).Decode(&lowErr)
	_ = resLow.Body.Close()
	if resLow.StatusCode != http.StatusBadRequest || lowErr.Error.Code != "quota_below_usage" {
		t.Fatalf("expected 400 quota_below_usage, got status=%d code=%s", resLow.StatusCode, lowErr.Error.Code)
	}

	// Deleting the video removes its file and immediately reclaims vault_used_bytes back to 0.
	reqDel, _ := http.NewRequest(http.MethodDelete, h.httpSrv.URL+"/api/v1/media/"+medID, nil)
	resDel, err := client.Do(reqDel)
	if err != nil {
		t.Fatal(err)
	}
	_ = resDel.Body.Close()
	if resDel.StatusCode != http.StatusNoContent {
		t.Fatalf("expected 204 deleting media, got %d", resDel.StatusCode)
	}

	snapAfterResp, err := client.Get(h.httpSrv.URL + "/api/v1/admin/storage")
	if err != nil {
		t.Fatal(err)
	}
	_ = json.NewDecoder(snapAfterResp.Body).Decode(&st)
	_ = snapAfterResp.Body.Close()
	if st.VaultUsedBytes != 0 {
		t.Fatalf("expected vault_used_bytes=0 after delete, got %d", st.VaultUsedBytes)
	}
}
