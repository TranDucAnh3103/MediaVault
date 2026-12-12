package httpapi

import (
	"errors"
	"io"
	"net/http"
	"os"
	"strconv"
	"strings"

	"mediavault/internal/storage"
	"mediavault/internal/upload"
)

func (s *Server) handleHealthLive(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"status": "ok",
	})
}

func (s *Server) handleHealthReady(w http.ResponseWriter, r *http.Request) {
	if err := s.db.Ping(r.Context()); err != nil {
		writeError(w, r, http.StatusServiceUnavailable, "database_unavailable", "database is not ready")
		return
	}
	if _, err := os.Stat(s.storage.DataRoot); err != nil {
		writeError(w, r, http.StatusServiceUnavailable, "storage_unavailable", "storage root is not ready")
		return
	}
	diskLow := false
	if _, err := s.storage.CheckSpaceReserve(); errors.Is(err, storage.ErrInsufficientStorage) && !errors.Is(err, storage.ErrQuotaExceeded) {
		diskLow = true
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"status":   "ready",
		"disk_low": diskLow,
	})
}

type createUploadRequest struct {
	OriginalFilename string `json:"original_filename"`
	Title            string `json:"title"`
	DeclaredMIME     string `json:"mime_type"`
	ExpectedSize     int64  `json:"expected_size"`
	DurationMs       int64  `json:"duration_ms"`
	ChecksumSHA256   string `json:"checksum_sha256"`
}

type completeUploadRequest struct {
	ChecksumSHA256 string `json:"checksum_sha256"`
}

func (s *Server) handleListUploads(w http.ResponseWriter, r *http.Request) {
	items, err := s.upload.ListActiveSessions(r.Context())
	if err != nil {
		s.writeUploadError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (s *Server) handleCreateUpload(w http.ResponseWriter, r *http.Request) {
	var req createUploadRequest
	if err := decodeJSONLimited(r.Body, 16*1024, &req); err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_json", "invalid upload session payload")
		return
	}

	sess, err := s.upload.CreateSession(r.Context(), upload.CreateInput{
		OriginalFilename: req.OriginalFilename,
		Title:            req.Title,
		DeclaredMIME:     req.DeclaredMIME,
		ExpectedSize:     req.ExpectedSize,
		DurationMs:       req.DurationMs,
		ChecksumSHA256:   req.ChecksumSHA256,
	})
	if err != nil {
		s.writeUploadError(w, r, err)
		return
	}
	writeJSON(w, http.StatusCreated, sess)
}

func (s *Server) handleGetUpload(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	sess, err := s.upload.GetSession(r.Context(), id)
	if err != nil {
		s.writeUploadError(w, r, err)
		return
	}
	w.Header().Set("Upload-Offset", strconv.FormatInt(sess.ReceivedOffset, 10))
	writeJSON(w, http.StatusOK, sess)
}

func (s *Server) handlePatchUpload(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	rawOffset := strings.TrimSpace(r.Header.Get("Upload-Offset"))
	if rawOffset == "" {
		writeError(w, r, http.StatusBadRequest, "missing_upload_offset", "Upload-Offset header is required")
		return
	}
	offset, err := strconv.ParseInt(rawOffset, 10, 64)
	if err != nil || offset < 0 {
		writeError(w, r, http.StatusBadRequest, "invalid_upload_offset", "Upload-Offset must be a non-negative integer")
		return
	}

	sess, err := s.upload.AppendChunk(r.Context(), id, offset, r.Body, r.ContentLength)
	if err != nil {
		s.writeUploadError(w, r, err)
		return
	}
	w.Header().Set("Upload-Offset", strconv.FormatInt(sess.ReceivedOffset, 10))
	writeJSON(w, http.StatusOK, sess)
}

func (s *Server) handleCompleteUpload(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var req completeUploadRequest
	if err := decodeJSONLimited(r.Body, 4096, &req); err != nil && !errors.Is(err, io.EOF) {
		writeError(w, r, http.StatusBadRequest, "invalid_json", "invalid completion payload")
		return
	}

	res, err := s.upload.CompleteSession(r.Context(), id, req.ChecksumSHA256)
	if err != nil {
		s.writeUploadError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleDeleteUpload(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if err := s.upload.CancelSession(r.Context(), id); err != nil {
		s.writeUploadError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) writeUploadError(w http.ResponseWriter, r *http.Request, err error) {
	var offsetErr *upload.OffsetMismatchError
	if errors.As(err, &offsetErr) {
		w.Header().Set("Upload-Offset", strconv.FormatInt(offsetErr.ExpectedOffset, 10))
		writeError(w, r, http.StatusConflict, "offset_mismatch", offsetErr.Error())
		return
	}

	switch {
	case errors.Is(err, upload.ErrInvalidInput):
		writeError(w, r, http.StatusBadRequest, "invalid_input", err.Error())
	case errors.Is(err, upload.ErrSessionNotFound):
		writeError(w, r, http.StatusNotFound, "upload_not_found", "upload session not found")
	case errors.Is(err, upload.ErrTooLarge):
		writeError(w, r, http.StatusRequestEntityTooLarge, "payload_too_large", err.Error())
	case errors.Is(err, upload.ErrTooManyUploads):
		writeError(w, r, http.StatusTooManyRequests, "too_many_uploads", "Đang có một video khác đang tải lên trên máy chủ. Các tệp khác sẽ tự động chờ theo hàng đợi.")
	case errors.Is(err, upload.ErrSessionExpired):
		writeError(w, r, http.StatusConflict, "upload_expired", "upload session has expired")
	case errors.Is(err, upload.ErrIncompleteUpload), errors.Is(err, upload.ErrConflict):
		writeError(w, r, http.StatusConflict, "upload_conflict", err.Error())
	case errors.Is(err, upload.ErrDuplicateMedia):
		writeError(w, r, http.StatusConflict, "duplicate_media", err.Error())
	case errors.Is(err, upload.ErrChecksumMismatch):
		writeError(w, r, http.StatusUnprocessableEntity, "checksum_mismatch", "uploaded file checksum does not match expected SHA-256")
	case errors.Is(err, storage.ErrQuotaExceeded):
		writeError(w, r, http.StatusInsufficientStorage, "storage_quota_exceeded", "đã đạt hạn mức dung lượng vùng nhớ riêng MediaVault")
	case errors.Is(err, storage.ErrInsufficientStorage):
		writeError(w, r, http.StatusInsufficientStorage, "insufficient_storage", "insufficient disk space within safety reserve")
	default:
		writeError(w, r, http.StatusInternalServerError, "internal_error", "upload operation failed")
	}
}
