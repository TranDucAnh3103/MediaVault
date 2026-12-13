package httpapi

import (
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"

	"mediavault/internal/xsync"
)

func (s *Server) handleXStatus(w http.ResponseWriter, r *http.Request) {
	if s.xsync == nil {
		writeError(w, r, http.StatusServiceUnavailable, "xsync_unavailable", "tính năng đồng bộ X chưa được bật")
		return
	}
	status, jobs, items, err := s.xsync.GetStatus(r.Context())
	if err != nil {
		writeError(w, r, http.StatusInternalServerError, "internal_error", "không thể tải trạng thái X")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"connection":     status,
		"jobs":           jobs,
		"imported_items": items,
	})
}

func (s *Server) handleXConfig(w http.ResponseWriter, r *http.Request) {
	if s.xsync == nil {
		writeError(w, r, http.StatusServiceUnavailable, "xsync_unavailable", "tính năng đồng bộ X chưa được bật")
		return
	}
	var req xsync.ConfigInput
	if err := decodeJSONLimited(r.Body, 16*1024, &req); err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_json", "dữ liệu cấu hình X không hợp lệ")
		return
	}
	status, err := s.xsync.UpdateConfig(r.Context(), req)
	if err != nil {
		if errors.Is(err, xsync.ErrInvalidInput) {
			writeError(w, r, http.StatusBadRequest, "invalid_input", err.Error())
			return
		}
		writeError(w, r, http.StatusInternalServerError, "internal_error", "không lưu được cấu hình X")
		return
	}
	writeJSON(w, http.StatusOK, status)
}

func (s *Server) handleXOAuthStart(w http.ResponseWriter, r *http.Request) {
	if s.xsync == nil {
		writeError(w, r, http.StatusServiceUnavailable, "xsync_unavailable", "tính năng đồng bộ X chưa được bật")
		return
	}
	scheme := "http"
	if r.TLS != nil || strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https") {
		scheme = "https"
	}
	fallbackRedirect := fmt.Sprintf("%s://%s/api/v1/integrations/x/oauth/callback", scheme, r.Host)
	authURL, state, err := s.xsync.StartOAuth(r.Context(), fallbackRedirect)
	if err != nil {
		switch {
		case errors.Is(err, xsync.ErrNotConfigured):
			writeError(w, r, http.StatusBadRequest, "x_not_configured", "Cần nhập X Client ID trước khi liên kết tài khoản")
		case errors.Is(err, xsync.ErrInvalidInput):
			writeError(w, r, http.StatusBadRequest, "invalid_input", err.Error())
		default:
			writeError(w, r, http.StatusInternalServerError, "internal_error", "không thể khởi tạo liên kết X")
		}
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"authorize_url": authURL,
		"state":         state,
	})
}

func (s *Server) handleXOAuthCallback(w http.ResponseWriter, r *http.Request) {
	if s.xsync == nil {
		http.Redirect(w, r, "/upload?panel=x&x_error=unavailable", http.StatusFound)
		return
	}
	q := r.URL.Query()
	if errCode := strings.TrimSpace(q.Get("error")); errCode != "" {
		http.Redirect(w, r, "/upload?panel=x&x_error="+errCode, http.StatusFound)
		return
	}
	_, err := s.xsync.CompleteOAuth(r.Context(), q.Get("state"), q.Get("code"))
	if err != nil {
		http.Redirect(w, r, "/upload?panel=x&x_error=oauth_failed", http.StatusFound)
		return
	}
	http.Redirect(w, r, "/upload?panel=x&x_connected=1", http.StatusFound)
}

func (s *Server) handleXDisconnect(w http.ResponseWriter, r *http.Request) {
	if s.xsync == nil {
		writeError(w, r, http.StatusServiceUnavailable, "xsync_unavailable", "tính năng đồng bộ X chưa được bật")
		return
	}
	if err := s.xsync.Disconnect(r.Context()); err != nil {
		writeError(w, r, http.StatusInternalServerError, "internal_error", "không thể ngắt kết nối X")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"disconnected": true})
}

type triggerXSyncRequest struct {
	Source string `json:"source"`
}

func (s *Server) handleXSync(w http.ResponseWriter, r *http.Request) {
	if s.xsync == nil {
		writeError(w, r, http.StatusServiceUnavailable, "xsync_unavailable", "tính năng đồng bộ X chưa được bật")
		return
	}
	var req triggerXSyncRequest
	_ = decodeJSONLimited(r.Body, 4096, &req)
	job, err := s.xsync.TriggerSync(r.Context(), req.Source)
	if err != nil {
		switch {
		case errors.Is(err, xsync.ErrNotConnected):
			writeError(w, r, http.StatusConflict, "x_not_connected", "Tài khoản X chưa được liên kết")
		case errors.Is(err, xsync.ErrInvalidInput):
			writeError(w, r, http.StatusBadRequest, "invalid_input", err.Error())
		default:
			writeError(w, r, http.StatusInternalServerError, "internal_error", "không thể tạo tác vụ đồng bộ X")
		}
		return
	}
	writeJSON(w, http.StatusAccepted, job)
}

func (s *Server) handleXImport(w http.ResponseWriter, r *http.Request) {
	if s.xsync == nil {
		writeError(w, r, http.StatusServiceUnavailable, "xsync_unavailable", "tính năng đồng bộ X chưa được bật")
		return
	}
	var req xsync.ImportRequest
	if err := decodeJSONLimited(r.Body, 4*1024*1024, &req); err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_json", "dữ liệu nhập X không hợp lệ")
		return
	}
	job, err := s.xsync.QueueDirectImport(r.Context(), req)
	if err != nil {
		if errors.Is(err, xsync.ErrInvalidInput) {
			writeError(w, r, http.StatusBadRequest, "invalid_input", err.Error())
			return
		}
		writeError(w, r, http.StatusInternalServerError, "internal_error", "không thể tạo tác vụ nhập từ X")
		return
	}
	writeJSON(w, http.StatusAccepted, job)
}

func (s *Server) handleXCancelJob(w http.ResponseWriter, r *http.Request) {
	if s.xsync == nil {
		writeError(w, r, http.StatusServiceUnavailable, "xsync_unavailable", "tính năng đồng bộ X chưa được bật")
		return
	}
	job, err := s.xsync.CancelJob(r.Context(), r.PathValue("id"))
	if err != nil {
		if errors.Is(err, xsync.ErrJobNotFound) {
			writeError(w, r, http.StatusNotFound, "not_found", "không tìm thấy tác vụ X")
			return
		}
		writeError(w, r, http.StatusInternalServerError, "internal_error", "không thể hủy tác vụ X")
		return
	}
	writeJSON(w, http.StatusOK, job)
}

func (s *Server) handleXSessionImport(w http.ResponseWriter, r *http.Request) {
	if s.xsync == nil {
		writeError(w, r, http.StatusServiceUnavailable, "xsync_unavailable", "tính năng đồng bộ X chưa được bật")
		return
	}
	var req xsync.SessionImportRequest
	if err := decodeJSONLimited(r.Body, 2*1024*1024, &req); err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_json", "dữ liệu phiên X không hợp lệ")
		return
	}
	st, err := s.xsync.ImportSession(r.Context(), req)
	if err != nil {
		switch {
		case errors.Is(err, xsync.ErrInvalidInput):
			writeError(w, r, http.StatusBadRequest, "invalid_input", err.Error())
		case errors.Is(err, xsync.ErrSessionExpired):
			writeJSON(w, http.StatusUnprocessableEntity, map[string]any{
				"connection": st,
				"error": map[string]string{
					"code":    "x_session_invalid",
					"message": err.Error(),
				},
			})
		default:
			writeError(w, r, http.StatusBadGateway, "x_verify_failed", err.Error())
		}
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"connection": st})
}

func (s *Server) handleXSessionVerify(w http.ResponseWriter, r *http.Request) {
	if s.xsync == nil {
		writeError(w, r, http.StatusServiceUnavailable, "xsync_unavailable", "tính năng đồng bộ X chưa được bật")
		return
	}
	st, err := s.xsync.VerifySession(r.Context())
	if err != nil {
		if errors.Is(err, xsync.ErrSessionExpired) {
			writeJSON(w, http.StatusOK, map[string]any{"connection": st, "valid": false, "message": err.Error()})
			return
		}
		writeError(w, r, http.StatusBadGateway, "x_verify_failed", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"connection": st, "valid": st.SessionValid})
}

func (s *Server) handleXScan(w http.ResponseWriter, r *http.Request) {
	if s.xsync == nil {
		writeError(w, r, http.StatusServiceUnavailable, "xsync_unavailable", "tính năng đồng bộ X chưa được bật")
		return
	}
	var req xsync.ScanRequest
	if r.ContentLength > 0 {
		if err := decodeJSONLimited(r.Body, 8192, &req); err != nil {
			writeError(w, r, http.StatusBadRequest, "invalid_json", "tham số quét X không hợp lệ")
			return
		}
	}
	job, err := s.xsync.StartScan(r.Context(), req)
	if err != nil {
		switch {
		case errors.Is(err, xsync.ErrSessionExpired):
			writeError(w, r, http.StatusConflict, "x_session_expired", err.Error())
		case errors.Is(err, xsync.ErrInvalidInput):
			writeError(w, r, http.StatusBadRequest, "invalid_input", err.Error())
		default:
			writeError(w, r, http.StatusBadGateway, "x_scan_failed", err.Error())
		}
		return
	}
	writeJSON(w, http.StatusAccepted, job)
}

func (s *Server) handleXCatalogImportJSON(w http.ResponseWriter, r *http.Request) {
	if s.xsync == nil {
		writeError(w, r, http.StatusServiceUnavailable, "xsync_unavailable", "tính năng đồng bộ X chưa được bật")
		return
	}
	var req struct {
		RawJSON string `json:"raw_json"`
	}
	if err := decodeJSONLimited(r.Body, 16*1024*1024, &req); err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_json", "tệp JSON vượt quá giới hạn hoặc sai cú pháp")
		return
	}
	res, err := s.xsync.ImportCatalogJSON(r.Context(), req.RawJSON)
	if err != nil {
		if errors.Is(err, xsync.ErrInvalidInput) {
			writeError(w, r, http.StatusBadRequest, "invalid_input", err.Error())
			return
		}
		writeError(w, r, http.StatusInternalServerError, "internal_error", "không thể nhập danh sách X từ JSON")
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleXListCatalog(w http.ResponseWriter, r *http.Request) {
	if s.xsync == nil {
		writeError(w, r, http.StatusServiceUnavailable, "xsync_unavailable", "tính năng đồng bộ X chưa được bật")
		return
	}
	q := r.URL.Query()
	page := 1
	limit := 24
	if raw := strings.TrimSpace(q.Get("page")); raw != "" {
		if v, err := strconv.Atoi(raw); err == nil && v >= 1 {
			page = v
		}
	}
	if raw := strings.TrimSpace(q.Get("limit")); raw != "" {
		if v, err := strconv.Atoi(raw); err == nil && v >= 1 {
			limit = v
		}
	}
	longOnly := false
	if raw := strings.TrimSpace(q.Get("long_only")); raw != "" {
		longOnly, _ = strconv.ParseBool(raw)
	}
	res, err := s.xsync.ListCatalog(r.Context(), xsync.CatalogFilter{
		MediaType: q.Get("media_type"),
		Source:    q.Get("source"),
		Status:    q.Get("status"),
		LongOnly:  longOnly,
		Query:     q.Get("q"),
		Page:      page,
		Limit:     limit,
	})
	if err != nil {
		writeError(w, r, http.StatusInternalServerError, "internal_error", "không thể tải danh sách đã quét từ X")
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleXCatalogDownload(w http.ResponseWriter, r *http.Request) {
	if s.xsync == nil {
		writeError(w, r, http.StatusServiceUnavailable, "xsync_unavailable", "tính năng đồng bộ X chưa được bật")
		return
	}
	var req xsync.CatalogDownloadRequest
	if err := decodeJSONLimited(r.Body, 256*1024, &req); err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_json", "danh sách tải X không hợp lệ")
		return
	}
	job, err := s.xsync.QueueCatalogDownload(r.Context(), req)
	if err != nil {
		if errors.Is(err, xsync.ErrInvalidInput) {
			writeError(w, r, http.StatusBadRequest, "invalid_input", err.Error())
			return
		}
		writeError(w, r, http.StatusInternalServerError, "internal_error", "không thể xếp hàng tải về từ X")
		return
	}
	writeJSON(w, http.StatusAccepted, job)
}

func (s *Server) handleXCatalogLink(w http.ResponseWriter, r *http.Request) {
	if s.xsync == nil {
		writeError(w, r, http.StatusServiceUnavailable, "xsync_unavailable", "tính năng đồng bộ X chưa được bật")
		return
	}
	mediaID, watchType, err := s.xsync.LinkCatalogVideo(r.Context(), r.PathValue("id"))
	if err != nil {
		switch {
		case errors.Is(err, xsync.ErrCatalogNotFound):
			writeError(w, r, http.StatusNotFound, "not_found", err.Error())
		case errors.Is(err, xsync.ErrInvalidInput):
			writeError(w, r, http.StatusBadRequest, "invalid_input", err.Error())
		default:
			writeError(w, r, http.StatusInternalServerError, "internal_error", "không thể lưu video phát qua link")
		}
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"media_id":   mediaID,
		"watch_type": watchType,
	})
}

func (s *Server) handleXCatalogStream(w http.ResponseWriter, r *http.Request) {
	if s.xsync == nil {
		writeError(w, r, http.StatusServiceUnavailable, "xsync_unavailable", "tính năng đồng bộ X chưa được bật")
		return
	}
	it, err := s.xsync.GetCatalogItem(r.Context(), r.PathValue("id"))
	if err != nil {
		writeError(w, r, http.StatusNotFound, "not_found", "không tìm thấy mục X")
		return
	}
	rawURL := strings.TrimSpace(it.MediaURL)
	if rawURL == "" {
		rawURL = strings.TrimSpace(it.HLSURL)
	}
	if rawURL == "" {
		writeError(w, r, http.StatusNotFound, "missing_url", "mục không có liên kết media")
		return
	}
	proxyAllowedTwimgURL(w, r, rawURL, true, "private, no-store")
}

func (s *Server) handleXCatalogThumb(w http.ResponseWriter, r *http.Request) {
	if s.xsync == nil {
		writeError(w, r, http.StatusServiceUnavailable, "xsync_unavailable", "tính năng đồng bộ X chưa được bật")
		return
	}
	it, err := s.xsync.GetCatalogItem(r.Context(), r.PathValue("id"))
	if err != nil {
		writeError(w, r, http.StatusNotFound, "not_found", "không tìm thấy mục X")
		return
	}
	rawURL := strings.TrimSpace(it.ThumbnailURL)
	if rawURL == "" && it.MediaType == "photo" {
		rawURL = strings.TrimSpace(it.MediaURL)
	}
	if rawURL == "" {
		writeError(w, r, http.StatusNotFound, "missing_thumb", "không có ảnh thu nhỏ")
		return
	}
	proxyAllowedTwimgURL(w, r, rawURL, false, "private, max-age=86400")
}

func (s *Server) handleXCatalogDelete(w http.ResponseWriter, r *http.Request) {
	if s.xsync == nil {
		writeError(w, r, http.StatusServiceUnavailable, "xsync_unavailable", "tính năng đồng bộ X chưa được bật")
		return
	}
	if err := s.xsync.DeleteCatalogItem(r.Context(), r.PathValue("id")); err != nil {
		if errors.Is(err, xsync.ErrCatalogNotFound) {
			writeError(w, r, http.StatusNotFound, "not_found", err.Error())
			return
		}
		writeError(w, r, http.StatusInternalServerError, "internal_error", "không thể xóa mục đã quét")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleXCatalogClear(w http.ResponseWriter, r *http.Request) {
	if s.xsync == nil {
		writeError(w, r, http.StatusServiceUnavailable, "xsync_unavailable", "tính năng đồng bộ X chưa được bật")
		return
	}
	var req struct {
		ResetSeen bool `json:"reset_seen"`
	}
	if r.ContentLength > 0 {
		_ = decodeJSONLimited(r.Body, 4096, &req)
	}
	if err := s.xsync.ClearCatalog(r.Context(), req.ResetSeen); err != nil {
		writeError(w, r, http.StatusInternalServerError, "internal_error", "không thể dọn danh sách X")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"cleared": true})
}

func (s *Server) handleXCatalogLinkBulk(w http.ResponseWriter, r *http.Request) {
	if s.xsync == nil {
		writeError(w, r, http.StatusServiceUnavailable, "xsync_unavailable", "tính năng đồng bộ X chưa được bật")
		return
	}
	var req xsync.CatalogBulkLinkRequest
	if err := decodeJSONLimited(r.Body, 256*1024, &req); err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_json", "dữ liệu lưu link hàng loạt không hợp lệ")
		return
	}
	res, err := s.xsync.LinkCatalogVideosBulk(r.Context(), req)
	if err != nil {
		if errors.Is(err, xsync.ErrInvalidInput) {
			writeError(w, r, http.StatusBadRequest, "invalid_input", err.Error())
			return
		}
		writeError(w, r, http.StatusInternalServerError, "internal_error", "không thể lưu link hàng loạt")
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleXCatalogDeleteBulk(w http.ResponseWriter, r *http.Request) {
	if s.xsync == nil {
		writeError(w, r, http.StatusServiceUnavailable, "xsync_unavailable", "tính năng đồng bộ X chưa được bật")
		return
	}
	var req struct {
		IDs []string `json:"ids"`
	}
	if err := decodeJSONLimited(r.Body, 256*1024, &req); err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_json", "danh sách xóa không hợp lệ")
		return
	}
	deleted, err := s.xsync.DeleteCatalogItemsBulk(r.Context(), req.IDs)
	if err != nil {
		if errors.Is(err, xsync.ErrInvalidInput) {
			writeError(w, r, http.StatusBadRequest, "invalid_input", err.Error())
			return
		}
		writeError(w, r, http.StatusInternalServerError, "internal_error", "không thể xóa mục đã chọn")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"deleted": deleted})
}
