package httpapi

import (
	"errors"
	"net/http"
	"os"
	"strconv"
	"strings"

	"mediavault/internal/media"
)

func (s *Server) handleListMedia(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	limit := 24
	if raw := strings.TrimSpace(q.Get("limit")); raw != "" {
		v, err := strconv.Atoi(raw)
		if err != nil || v < 1 {
			writeError(w, r, http.StatusBadRequest, "invalid_limit", "limit must be a positive integer")
			return
		}
		limit = v
	}

	favOnly := false
	if rawFav := strings.TrimSpace(q.Get("favorite")); rawFav != "" {
		b, err := strconv.ParseBool(rawFav)
		if err != nil {
			writeError(w, r, http.StatusBadRequest, "invalid_favorite", "favorite must be true or false")
			return
		}
		favOnly = b
	}

	page := 0
	if rawPage := strings.TrimSpace(q.Get("page")); rawPage != "" {
		v, err := strconv.Atoi(rawPage)
		if err != nil || v < 1 {
			writeError(w, r, http.StatusBadRequest, "invalid_page", "page must be a positive integer")
			return
		}
		page = v
	}

	res, err := s.media.List(r.Context(), media.ListFilter{
		Cursor:          q.Get("cursor"),
		Page:            page,
		Limit:           limit,
		Sort:            q.Get("sort"),
		Orientation:     q.Get("orientation"),
		CollectionID:    q.Get("collection_id"),
		TagID:           q.Get("tag_id"),
		Status:          q.Get("status"),
		ThumbnailStatus: q.Get("thumbnail_status"),
		FavoriteOnly:    favOnly,
		Query:           q.Get("q"),
	})
	if err != nil {
		s.writeMediaError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleSearchMedia(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	limit := 24
	if raw := strings.TrimSpace(q.Get("limit")); raw != "" {
		v, err := strconv.Atoi(raw)
		if err != nil || v < 1 {
			writeError(w, r, http.StatusBadRequest, "invalid_limit", "limit must be a positive integer")
			return
		}
		limit = v
	}
	page := 0
	if rawPage := strings.TrimSpace(q.Get("page")); rawPage != "" {
		v, err := strconv.Atoi(rawPage)
		if err != nil || v < 1 {
			writeError(w, r, http.StatusBadRequest, "invalid_page", "page must be a positive integer")
			return
		}
		page = v
	}
	res, err := s.media.List(r.Context(), media.ListFilter{
		Cursor:          q.Get("cursor"),
		Page:            page,
		Limit:           limit,
		Sort:            q.Get("sort"),
		Orientation:     q.Get("orientation"),
		ThumbnailStatus: q.Get("thumbnail_status"),
		Query:           q.Get("q"),
	})
	if err != nil {
		s.writeMediaError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleGetMedia(w http.ResponseWriter, r *http.Request) {
	m, err := s.media.GetByID(r.Context(), r.PathValue("id"))
	if err != nil {
		s.writeMediaError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, m)
}

func (s *Server) handleRelatedMedia(w http.ResponseWriter, r *http.Request) {
	limit := 8
	if raw := strings.TrimSpace(r.URL.Query().Get("limit")); raw != "" {
		v, err := strconv.Atoi(raw)
		if err != nil || v < 1 {
			writeError(w, r, http.StatusBadRequest, "invalid_limit", "limit must be a positive integer")
			return
		}
		limit = v
	}
	items, err := s.media.ListRelated(r.Context(), r.PathValue("id"), limit)
	if err != nil {
		s.writeMediaError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (s *Server) handleMediaPosition(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	limit := 12
	if raw := strings.TrimSpace(q.Get("limit")); raw != "" {
		v, err := strconv.Atoi(raw)
		if err != nil || v < 1 {
			writeError(w, r, http.StatusBadRequest, "invalid_limit", "limit must be a positive integer")
			return
		}
		limit = v
	}
	favOnly := false
	if rawFav := strings.TrimSpace(q.Get("favorite")); rawFav != "" {
		b, err := strconv.ParseBool(rawFav)
		if err != nil {
			writeError(w, r, http.StatusBadRequest, "invalid_favorite", "favorite must be true or false")
			return
		}
		favOnly = b
	}

	pos, err := s.media.FindPosition(r.Context(), r.PathValue("id"), media.ListFilter{
		Limit:           limit,
		Sort:            q.Get("sort"),
		Orientation:     q.Get("orientation"),
		CollectionID:    q.Get("collection_id"),
		TagID:           q.Get("tag_id"),
		Status:          q.Get("status"),
		ThumbnailStatus: q.Get("thumbnail_status"),
		FavoriteOnly:    favOnly,
		Query:           q.Get("q"),
	})
	if err != nil {
		s.writeMediaError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, pos)
}

type patchMediaRequest struct {
	Title       *string `json:"title"`
	Description *string `json:"description"`
	IsFavorite  *bool   `json:"is_favorite"`
}

func (s *Server) handlePatchMedia(w http.ResponseWriter, r *http.Request) {
	var req patchMediaRequest
	if err := decodeJSONLimited(r.Body, 16*1024, &req); err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_json", "invalid media patch payload")
		return
	}
	m, err := s.media.PatchUserMetadata(r.Context(), r.PathValue("id"), media.PatchInput{
		Title:       req.Title,
		Description: req.Description,
		IsFavorite:  req.IsFavorite,
	})
	if err != nil {
		s.writeMediaError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, m)
}

func (s *Server) handleDeleteMedia(w http.ResponseWriter, r *http.Request) {
	if err := s.deleteMediaAndFiles(r, r.PathValue("id")); err != nil {
		s.writeMediaError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

type bulkDeleteMediaRequest struct {
	IDs []string `json:"ids"`
}

func (s *Server) handleBulkDeleteMedia(w http.ResponseWriter, r *http.Request) {
	var req bulkDeleteMediaRequest
	if err := decodeJSONLimited(r.Body, 32*1024, &req); err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_json", "dữ liệu xóa hàng loạt không hợp lệ")
		return
	}
	if len(req.IDs) == 0 || len(req.IDs) > 100 {
		writeError(w, r, http.StatusBadRequest, "invalid_ids", "cần chọn từ 1 đến 100 video để xóa")
		return
	}
	deleted := 0
	var failed []string
	for _, id := range req.IDs {
		if err := s.deleteMediaAndFiles(r, strings.TrimSpace(id)); err != nil {
			failed = append(failed, id)
			continue
		}
		deleted++
	}
	if failed == nil {
		failed = []string{}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"deleted": deleted,
		"failed":  failed,
	})
}

func (s *Server) deleteMediaAndFiles(r *http.Request, mediaID string) error {
	assets, err := s.media.DeleteRecord(r.Context(), mediaID)
	if err != nil {
		return err
	}
	for _, key := range assets.StorageKeys {
		if strings.HasPrefix(key, "external://") {
			continue
		}
		_ = s.storage.RemoveLibraryFile(key)
	}
	if assets.ThumbnailKey != "" {
		_ = s.storage.RemoveThumbnail(assets.ThumbnailKey)
	}
	return nil
}

func (s *Server) handleGetPoster(w http.ResponseWriter, r *http.Request) {
	m, err := s.media.GetByID(r.Context(), r.PathValue("id"))
	if err != nil {
		s.writeMediaError(w, r, err)
		return
	}
	if m.ThumbnailKey == "" && m.ExternalPosterURL != "" && m.ThumbnailStatus == media.ThumbReady {
		proxyAllowedTwimgURL(w, r, m.ExternalPosterURL, false, "private, max-age=86400")
		return
	}
	if m.ThumbnailStatus != media.ThumbReady || m.ThumbnailKey == "" {
		writeError(w, r, http.StatusNotFound, "poster_not_ready", "poster is not available")
		return
	}

	f, err := s.storage.OpenThumbnailForRead(m.ThumbnailKey)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			writeError(w, r, http.StatusNotFound, "poster_missing", "poster file missing")
			return
		}
		writeError(w, r, http.StatusInternalServerError, "internal_error", "failed to open poster")
		return
	}
	defer f.Close()

	info, err := f.Stat()
	if err != nil {
		writeError(w, r, http.StatusInternalServerError, "internal_error", "failed to stat poster")
		return
	}

	if m.ThumbnailMime != "" {
		w.Header().Set("Content-Type", m.ThumbnailMime)
	}
	if r.URL.Query().Get("v") == strconv.Itoa(m.ThumbnailVersion) && m.ThumbnailVersion > 0 {
		w.Header().Set("Cache-Control", "private, max-age=2592000, immutable")
	} else {
		w.Header().Set("Cache-Control", "private, no-cache")
	}
	w.Header().Set("X-Content-Type-Options", "nosniff")
	http.ServeContent(w, r, "poster", info.ModTime(), f)
}

// --- Collections ---

func (s *Server) handleListCollections(w http.ResponseWriter, r *http.Request) {
	items, err := s.media.ListCollections(r.Context())
	if err != nil {
		s.writeMediaError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

type createCollectionRequest struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	Pinned      bool   `json:"pinned"`
}

func (s *Server) handleCreateCollection(w http.ResponseWriter, r *http.Request) {
	var req createCollectionRequest
	if err := decodeJSONLimited(r.Body, 8192, &req); err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_json", "invalid collection payload")
		return
	}
	col, err := s.media.CreateCollection(r.Context(), req.Name, req.Description, req.Pinned)
	if err != nil {
		s.writeMediaError(w, r, err)
		return
	}
	writeJSON(w, http.StatusCreated, col)
}

type patchCollectionRequest struct {
	Name        *string `json:"name"`
	Description *string `json:"description"`
	Pinned      *bool   `json:"pinned"`
}

func (s *Server) handlePatchCollection(w http.ResponseWriter, r *http.Request) {
	var req patchCollectionRequest
	if err := decodeJSONLimited(r.Body, 8192, &req); err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_json", "invalid collection patch payload")
		return
	}
	col, err := s.media.UpdateCollection(r.Context(), r.PathValue("id"), req.Name, req.Description, req.Pinned)
	if err != nil {
		s.writeMediaError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, col)
}

func (s *Server) handleDeleteCollection(w http.ResponseWriter, r *http.Request) {
	if err := s.media.DeleteCollection(r.Context(), r.PathValue("id")); err != nil {
		s.writeMediaError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleAddCollectionItem(w http.ResponseWriter, r *http.Request) {
	if err := s.media.AddCollectionItem(r.Context(), r.PathValue("id"), r.PathValue("mediaId")); err != nil {
		s.writeMediaError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleRemoveCollectionItem(w http.ResponseWriter, r *http.Request) {
	if err := s.media.RemoveCollectionItem(r.Context(), r.PathValue("id"), r.PathValue("mediaId")); err != nil {
		s.writeMediaError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// --- Tags ---

func (s *Server) handleListTags(w http.ResponseWriter, r *http.Request) {
	items, err := s.media.ListTags(r.Context())
	if err != nil {
		s.writeMediaError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

type createTagRequest struct {
	Name string `json:"name"`
}

func (s *Server) handleCreateTag(w http.ResponseWriter, r *http.Request) {
	var req createTagRequest
	if err := decodeJSONLimited(r.Body, 4096, &req); err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_json", "invalid tag payload")
		return
	}
	tg, err := s.media.CreateTag(r.Context(), req.Name)
	if err != nil {
		s.writeMediaError(w, r, err)
		return
	}
	writeJSON(w, http.StatusCreated, tg)
}

func (s *Server) handleAddMediaTag(w http.ResponseWriter, r *http.Request) {
	if err := s.media.AddMediaTag(r.Context(), r.PathValue("id"), r.PathValue("tagId")); err != nil {
		s.writeMediaError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleRemoveMediaTag(w http.ResponseWriter, r *http.Request) {
	if err := s.media.RemoveMediaTag(r.Context(), r.PathValue("id"), r.PathValue("tagId")); err != nil {
		s.writeMediaError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) writeMediaError(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, media.ErrNotFound):
		writeError(w, r, http.StatusNotFound, "not_found", "resource not found")
	case errors.Is(err, media.ErrInvalidInput):
		writeError(w, r, http.StatusBadRequest, "invalid_input", err.Error())
	case errors.Is(err, media.ErrConflict):
		writeError(w, r, http.StatusConflict, "conflict", "resource already exists")
	default:
		writeError(w, r, http.StatusInternalServerError, "internal_error", "media operation failed")
	}
}
