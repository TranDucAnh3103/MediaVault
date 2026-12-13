package httpapi

import (
	"errors"
	"fmt"
	"net/http"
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
