package httpapi

import (
	"errors"
	"net/http"
	"strconv"
	"strings"

	"mediavault/internal/jobs"
	"mediavault/internal/playback"
	"mediavault/internal/streaming"
)

func (s *Server) handleGetPlayback(w http.ResponseWriter, r *http.Request) {
	desc, err := s.playback.GetPlaybackDescriptor(r.Context(), r.PathValue("id"))
	if err != nil {
		s.writePlaybackError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, desc)
}

func (s *Server) handleStreamMedia(w http.ResponseWriter, r *http.Request) {
	variant := strings.TrimSpace(r.URL.Query().Get("variant"))
	target, err := s.playback.ResolveStreamTarget(r.Context(), r.PathValue("id"), variant)
	if err != nil {
		s.writePlaybackError(w, r, err)
		return
	}
	if err := s.stream.ServeMedia(w, r, target.StorageKey, target.MIMEType, target.Filename); err != nil {
		if errors.Is(err, streaming.ErrFileMissing) {
			s.writePlaybackError(w, r, playback.ErrFileMissing)
			return
		}
		writeError(w, r, http.StatusInternalServerError, "stream_error", "failed to stream media")
	}
}

func (s *Server) handleListSubtitles(w http.ResponseWriter, r *http.Request) {
	tracks, err := s.playback.ListSubtitles(r.Context(), r.PathValue("id"))
	if err != nil {
		s.writePlaybackError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": tracks})
}

func (s *Server) handleRemuxMedia(w http.ResponseWriter, r *http.Request) {
	mediaID := r.PathValue("id")
	feasible, reason, err := s.playback.CanRemuxMedia(r.Context(), mediaID)
	if err != nil {
		s.writePlaybackError(w, r, err)
		return
	}
	if !feasible {
		writeError(w, r, http.StatusUnprocessableEntity, "remux_not_feasible", reason)
		return
	}
	j, created, err := s.jobs.Enqueue(r.Context(), jobs.JobTypeRemux, mediaID)
	if err != nil {
		writeError(w, r, http.StatusInternalServerError, "internal_error", "failed to enqueue remux job")
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]any{
		"job":     j,
		"deduped": !created,
	})
}

func (s *Server) handleUpsertProgress(w http.ResponseWriter, r *http.Request) {
	var req playback.ProgressInput
	if err := decodeJSONLimited(r.Body, 4096, &req); err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_json", "invalid progress payload")
		return
	}
	rec, err := s.playback.UpsertProgress(r.Context(), r.PathValue("id"), req)
	if err != nil {
		s.writePlaybackError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, rec)
}

func (s *Server) handleContinueWatching(w http.ResponseWriter, r *http.Request) {
	limit := 12
	if raw := strings.TrimSpace(r.URL.Query().Get("limit")); raw != "" {
		v, err := strconv.Atoi(raw)
		if err != nil || v < 1 {
			writeError(w, r, http.StatusBadRequest, "invalid_limit", "limit must be a positive integer")
			return
		}
		limit = v
	}
	items, err := s.playback.ContinueWatching(r.Context(), limit)
	if err != nil {
		s.writePlaybackError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (s *Server) handleHistory(w http.ResponseWriter, r *http.Request) {
	limit := 24
	if raw := strings.TrimSpace(r.URL.Query().Get("limit")); raw != "" {
		v, err := strconv.Atoi(raw)
		if err != nil || v < 1 {
			writeError(w, r, http.StatusBadRequest, "invalid_limit", "limit must be a positive integer")
			return
		}
		limit = v
	}
	if rawPage := strings.TrimSpace(r.URL.Query().Get("page")); rawPage != "" {
		pageNum, err := strconv.Atoi(rawPage)
		if err != nil || pageNum < 1 {
			writeError(w, r, http.StatusBadRequest, "invalid_page", "page must be a positive integer")
			return
		}
		page, err := s.playback.HistoryByPage(r.Context(), pageNum, limit)
		if err != nil {
			s.writePlaybackError(w, r, err)
			return
		}
		writeJSON(w, http.StatusOK, page)
		return
	}
	page, err := s.playback.History(r.Context(), r.URL.Query().Get("cursor"), limit)
	if err != nil {
		s.writePlaybackError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, page)
}

func (s *Server) writePlaybackError(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, playback.ErrNotFound):
		writeError(w, r, http.StatusNotFound, "not_found", "media not found")
	case errors.Is(err, playback.ErrFileMissing):
		writeError(w, r, http.StatusGone, "missing_file", "media file is missing on storage")
	case errors.Is(err, playback.ErrMediaNotReady):
		writeError(w, r, http.StatusConflict, "media_not_ready", "media is not ready for playback")
	case errors.Is(err, playback.ErrInvalidInput):
		writeError(w, r, http.StatusBadRequest, "invalid_input", err.Error())
	default:
		writeError(w, r, http.StatusInternalServerError, "internal_error", "playback operation failed")
	}
}
