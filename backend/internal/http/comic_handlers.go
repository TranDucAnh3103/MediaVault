package httpapi

import (
	"errors"
	"fmt"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"net/http"
	"os"
	"strconv"
	"strings"

	"mediavault/internal/comics"
	"mediavault/internal/playback"
	"mediavault/internal/settings"
	"mediavault/internal/storage"
	"mediavault/internal/thumbnail"
)

func (s *Server) handleListComics(w http.ResponseWriter, r *http.Request) {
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
	page := 1
	if rawPage := strings.TrimSpace(q.Get("page")); rawPage != "" {
		v, err := strconv.Atoi(rawPage)
		if err != nil || v < 1 {
			writeError(w, r, http.StatusBadRequest, "invalid_page", "page must be a positive integer")
			return
		}
		page = v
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

	res, err := s.comics.List(r.Context(), comics.ListFilter{
		Page:         page,
		Limit:        limit,
		Sort:         q.Get("sort"),
		FavoriteOnly: favOnly,
		Query:        q.Get("q"),
	})
	if err != nil {
		s.writeComicError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

type createComicRequest struct {
	Title          string   `json:"title"`
	Description    string   `json:"description"`
	SourceFolder   string   `json:"source_folder"`
	PageCount      int      `json:"page_count"`
	TotalSizeBytes int64    `json:"total_size_bytes"`
	PageManifest   []string `json:"page_manifest"`
}

func (s *Server) handleCreateComic(w http.ResponseWriter, r *http.Request) {
	var req createComicRequest
	if err := decodeJSONLimited(r.Body, 2*1024*1024, &req); err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_json", "dữ liệu tạo truyện không hợp lệ")
		return
	}
	needBytes := req.TotalSizeBytes
	if needBytes < 0 {
		needBytes = 0
	}
	if _, err := s.storage.CheckSpaceForUpload(needBytes); err != nil {
		if errors.Is(err, storage.ErrQuotaExceeded) {
			writeError(w, r, http.StatusInsufficientStorage, "storage_quota_exceeded", "vùng nhớ riêng MediaVault đã đạt hạn mức")
			return
		}
		if errors.Is(err, storage.ErrInsufficientStorage) {
			writeError(w, r, http.StatusInsufficientStorage, "insufficient_storage", "ổ đĩa máy chủ không đủ dung lượng trống")
			return
		}
	}

	if err := s.comics.FindDuplicate(r.Context(), req.Title, req.PageCount, req.TotalSizeBytes, req.PageManifest); err != nil {
		s.writeComicError(w, r, err)
		return
	}

	comicID, err := storage.NewOpaqueID()
	if err != nil {
		writeError(w, r, http.StatusInternalServerError, "internal_error", "không thể tạo mã truyện")
		return
	}
	dirKey, err := s.storage.NewComicDirKey(comicID, req.Title)
	if err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_input", "tên truyện không hợp lệ")
		return
	}
	if _, err := s.storage.EnsureComicDir(dirKey); err != nil {
		writeError(w, r, http.StatusInternalServerError, "storage_error", "không thể tạo thư mục lưu truyện")
		return
	}

	created, err := s.comics.Create(r.Context(), comicID, req.Title, req.Description, req.SourceFolder, dirKey)
	if err != nil {
		_ = s.storage.RemoveComicDir(dirKey)
		s.writeComicError(w, r, err)
		return
	}
	writeJSON(w, http.StatusCreated, created)
}

func (s *Server) handleGetComic(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	offset := 0
	limit := 0
	if rawOffset := strings.TrimSpace(q.Get("offset")); rawOffset != "" {
		v, err := strconv.Atoi(rawOffset)
		if err != nil || v < 0 {
			writeError(w, r, http.StatusBadRequest, "invalid_offset", "offset must be a non-negative integer")
			return
		}
		offset = v
	}
	if rawLimit := strings.TrimSpace(q.Get("limit")); rawLimit != "" {
		v, err := strconv.Atoi(rawLimit)
		if err != nil || v < 1 {
			writeError(w, r, http.StatusBadRequest, "invalid_limit", "limit must be a positive integer")
			return
		}
		limit = v
	}

	c, err := s.comics.GetByIDWindow(r.Context(), r.PathValue("id"), offset, limit)
	if err != nil {
		s.writeComicError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, c)
}

func (s *Server) handleListComicPages(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	offset := 0
	limit := 10
	if rawOffset := strings.TrimSpace(q.Get("offset")); rawOffset != "" {
		v, err := strconv.Atoi(rawOffset)
		if err != nil || v < 0 {
			writeError(w, r, http.StatusBadRequest, "invalid_offset", "offset must be a non-negative integer")
			return
		}
		offset = v
	}
	if rawLimit := strings.TrimSpace(q.Get("limit")); rawLimit != "" {
		v, err := strconv.Atoi(rawLimit)
		if err != nil || v < 1 {
			writeError(w, r, http.StatusBadRequest, "invalid_limit", "limit must be a positive integer")
			return
		}
		limit = v
	}
	win, err := s.comics.ListPagesWindow(r.Context(), r.PathValue("id"), offset, limit)
	if err != nil {
		s.writeComicError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, win)
}

func (s *Server) handleComicPosition(w http.ResponseWriter, r *http.Request) {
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
	pos, err := s.comics.FindPosition(r.Context(), r.PathValue("id"), comics.ListFilter{
		Limit:        limit,
		Sort:         q.Get("sort"),
		FavoriteOnly: favOnly,
		Query:        q.Get("q"),
	})
	if err != nil {
		s.writeComicError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, pos)
}

type patchComicRequest struct {
	Title          *string `json:"title"`
	Description    *string `json:"description"`
	IsFavorite     *bool   `json:"is_favorite"`
	CoverPageIndex *int    `json:"cover_page_index"`
}

func (s *Server) handlePatchComic(w http.ResponseWriter, r *http.Request) {
	var req patchComicRequest
	if err := decodeJSONLimited(r.Body, 16*1024, &req); err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_json", "dữ liệu cập nhật truyện không hợp lệ")
		return
	}
	updated, err := s.comics.Patch(r.Context(), r.PathValue("id"), comics.PatchInput{
		Title:          req.Title,
		Description:    req.Description,
		IsFavorite:     req.IsFavorite,
		CoverPageIndex: req.CoverPageIndex,
	})
	if err != nil {
		s.writeComicError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, updated)
}

func (s *Server) handleDeleteComic(w http.ResponseWriter, r *http.Request) {
	dirKey, err := s.comics.DeleteComic(r.Context(), r.PathValue("id"))
	if err != nil {
		s.writeComicError(w, r, err)
		return
	}
	_ = s.storage.RemoveComicDir(dirKey)
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleBulkDeleteComics(w http.ResponseWriter, r *http.Request) {
	var req bulkDeleteMediaRequest
	if err := decodeJSONLimited(r.Body, 32*1024, &req); err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_json", "dữ liệu xóa hàng loạt không hợp lệ")
		return
	}
	if len(req.IDs) == 0 || len(req.IDs) > 100 {
		writeError(w, r, http.StatusBadRequest, "invalid_ids", "cần chọn từ 1 đến 100 bộ truyện để xóa")
		return
	}
	deleted := 0
	var failed []string
	for _, id := range req.IDs {
		trimmed := strings.TrimSpace(id)
		dirKey, err := s.comics.DeleteComic(r.Context(), trimmed)
		if err != nil {
			failed = append(failed, id)
			continue
		}
		_ = s.storage.RemoveComicDir(dirKey)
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

func (s *Server) handleUploadComicPages(w http.ResponseWriter, r *http.Request) {
	comicID := r.PathValue("id")
	comic, err := s.comics.GetSummaryByID(r.Context(), comicID)
	if err != nil {
		s.writeComicError(w, r, err)
		return
	}

	r.Body = http.MaxBytesReader(w, r.Body, 128<<20)
	if err := r.ParseMultipartForm(24 << 20); err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_multipart", "gói dữ liệu trang truyện không hợp lệ hoặc vượt quá giới hạn")
		return
	}
	defer func() {
		if r.MultipartForm != nil {
			_ = r.MultipartForm.RemoveAll()
		}
	}()

	fileHeaders := r.MultipartForm.File["files"]
	if len(fileHeaders) == 0 {
		writeError(w, r, http.StatusBadRequest, "missing_files", "cần gửi ít nhất một ảnh trang truyện")
		return
	}
	pageNumStrs := r.MultipartForm.Value["page_numbers"]

	var batchBytes int64
	for _, fh := range fileHeaders {
		if fh.Size > 0 {
			batchBytes += fh.Size
		}
	}
	if _, err := s.storage.CheckSpaceForUpload(batchBytes); err != nil {
		if errors.Is(err, storage.ErrQuotaExceeded) {
			writeError(w, r, http.StatusInsufficientStorage, "storage_quota_exceeded", "vùng nhớ riêng MediaVault đã đạt hạn mức")
			return
		}
		if errors.Is(err, storage.ErrInsufficientStorage) {
			writeError(w, r, http.StatusInsufficientStorage, "insufficient_storage", "ổ đĩa máy chủ không đủ dung lượng trống")
			return
		}
	}

	nextPageNum := comic.PageCount + 1
	pendingPages := make([]comics.ComicPage, 0, len(fileHeaders))
	writtenKeys := make([]string, 0, len(fileHeaders))
	cleanupWritten := func() {
		for _, k := range writtenKeys {
			_ = s.storage.RemoveComicPage(k)
		}
	}

	for idx, fh := range fileHeaders {
		ext, ok := storage.SanitizeImageExtension(fh.Filename)
		if !ok {
			cleanupWritten()
			writeError(w, r, http.StatusBadRequest, "unsupported_image", "chỉ hỗ trợ định dạng ảnh jpg, jpeg, png, webp, gif, avif")
			return
		}

		pageNum := nextPageNum + idx
		if idx < len(pageNumStrs) {
			if parsed, perr := strconv.Atoi(strings.TrimSpace(pageNumStrs[idx])); perr == nil && parsed >= 1 {
				pageNum = parsed
			}
		}

		pageKey, err := s.storage.NewComicPageKey(comic.StorageDir, pageNum, ext)
		if err != nil {
			cleanupWritten()
			s.writeComicError(w, r, comics.ErrInvalidInput)
			return
		}

		src, err := fh.Open()
		if err != nil {
			cleanupWritten()
			writeError(w, r, http.StatusBadRequest, "read_upload_failed", "không thể đọc tệp ảnh tải lên")
			return
		}
		written, writeErr := s.storage.WriteComicPage(pageKey, src)
		_ = src.Close()
		if writeErr != nil {
			cleanupWritten()
			writeError(w, r, http.StatusInternalServerError, "storage_error", "không thể lưu trang truyện xuống đĩa")
			return
		}
		writtenKeys = append(writtenKeys, pageKey)

		width, height := probeComicImageDimensions(s.storage, pageKey)
		pageID, err := storage.NewOpaqueID()
		if err != nil {
			cleanupWritten()
			writeError(w, r, http.StatusInternalServerError, "internal_error", "không thể tạo mã trang")
			return
		}

		pendingPages = append(pendingPages, comics.ComicPage{
			ID:               pageID,
			ComicID:          comicID,
			PageNumber:       pageNum,
			OriginalFilename: fh.Filename,
			StorageKey:       pageKey,
			MimeType:         mimeForImageExt(ext),
			SizeBytes:        written,
			Width:            width,
			Height:           height,
		})
	}

	added, err := s.comics.AddPages(r.Context(), comicID, pendingPages)
	if err != nil {
		cleanupWritten()
		s.writeComicError(w, r, err)
		return
	}

	updatedComic, err := s.comics.GetSummaryByID(r.Context(), comicID)
	if err != nil {
		s.writeComicError(w, r, err)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{
		"comic":       updatedComic,
		"added_pages": added,
	})
}

func (s *Server) handleDeleteComicPage(w http.ResponseWriter, r *http.Request) {
	pageNum, err := strconv.Atoi(r.PathValue("pageNumber"))
	if err != nil || pageNum < 1 {
		writeError(w, r, http.StatusBadRequest, "invalid_page", "số trang không hợp lệ")
		return
	}
	key, err := s.comics.DeletePage(r.Context(), r.PathValue("id"), pageNum)
	if err != nil {
		s.writeComicError(w, r, err)
		return
	}
	_ = s.storage.RemoveComicPage(key)
	w.WriteHeader(http.StatusNoContent)
}

type updateComicProgressRequest struct {
	LastReadPage int `json:"last_read_page"`
}

func (s *Server) handleUpdateComicProgress(w http.ResponseWriter, r *http.Request) {
	var req updateComicProgressRequest
	if err := decodeJSONLimited(r.Body, 4096, &req); err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_json", "dữ liệu tiến độ đọc không hợp lệ")
		return
	}
	updated, err := s.comics.UpdateProgress(r.Context(), r.PathValue("id"), req.LastReadPage)
	if err != nil {
		s.writeComicError(w, r, err)
		return
	}
	if s.playback != nil {
		if err := s.playback.RecordView(r.Context(), playback.RecordViewInput{
			ItemType:   "comic",
			ItemID:     updated.ID,
			Title:      updated.Title,
			PosterURL:  updated.CoverURL,
			LastPage:   req.LastReadPage,
			TotalPages: updated.PageCount,
		}); err != nil {
			s.writePlaybackError(w, r, err)
			return
		}
	}
	writeJSON(w, http.StatusOK, updated)
}

func (s *Server) handleGetComicCover(w http.ResponseWriter, r *http.Request) {
	page, err := s.comics.GetCoverPage(r.Context(), r.PathValue("id"))
	if err != nil {
		s.writeComicError(w, r, err)
		return
	}
	if r.URL.Query().Get("full") == "1" {
		s.serveComicImage(w, r, page, "private, max-age=86400")
		return
	}

	presetKey := "balanced"
	if s.settings != nil {
		presetKey = s.settings.Get().ThumbnailPreset
	}
	spec := settings.ThumbnailSpecFor(presetKey)
	thumbName := fmt.Sprintf("%s_p%d_%s.jpg", page.ComicID, page.PageNumber, spec.Key)
	thumbKey, keyErr := s.storage.NewNamespacedThumbKey("covers", thumbName)
	if keyErr == nil {
		if thumbAbs, resErr := s.storage.ResolveThumbnailPath(thumbKey); resErr == nil {
			if _, stErr := os.Lstat(thumbAbs); os.IsNotExist(stErr) {
				if srcAbs, srcErr := s.storage.ResolveComicPath(page.StorageKey); srcErr == nil {
					_ = thumbnail.GenerateImageThumbnail(r.Context(), s.cfg.FFmpegPath, srcAbs, thumbAbs, spec.MaxWidth, spec.MaxWidth, spec.Quality)
				}
			}
			if tf, openErr := s.storage.OpenThumbnailForRead(thumbKey); openErr == nil {
				defer tf.Close()
				if info, infoErr := tf.Stat(); infoErr == nil {
					w.Header().Set("Content-Type", "image/jpeg")
					w.Header().Set("Cache-Control", "private, max-age=86400")
					w.Header().Set("X-Content-Type-Options", "nosniff")
					http.ServeContent(w, r, thumbName, info.ModTime(), tf)
					return
				}
			}
		}
	}

	s.serveComicImage(w, r, page, "private, max-age=86400")
}

func (s *Server) handleGetComicPage(w http.ResponseWriter, r *http.Request) {
	pageNum, err := strconv.Atoi(r.PathValue("pageNumber"))
	if err != nil || pageNum < 1 {
		writeError(w, r, http.StatusBadRequest, "invalid_page", "số trang không hợp lệ")
		return
	}
	page, err := s.comics.GetPage(r.Context(), r.PathValue("id"), pageNum)
	if err != nil {
		s.writeComicError(w, r, err)
		return
	}
	s.serveComicImage(w, r, page, "private, max-age=2592000, immutable")
}

func (s *Server) serveComicImage(w http.ResponseWriter, r *http.Request, page comics.ComicPage, cacheControl string) {
	f, err := s.storage.OpenComicPageForRead(page.StorageKey)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			writeError(w, r, http.StatusNotFound, "page_missing", "không tìm thấy tệp ảnh trang truyện")
			return
		}
		writeError(w, r, http.StatusInternalServerError, "internal_error", "không thể mở tệp trang truyện")
		return
	}
	defer f.Close()

	info, err := f.Stat()
	if err != nil {
		writeError(w, r, http.StatusInternalServerError, "internal_error", "không thể đọc thông tin tệp trang truyện")
		return
	}
	if page.MimeType != "" {
		w.Header().Set("Content-Type", page.MimeType)
	}
	w.Header().Set("Cache-Control", cacheControl)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	http.ServeContent(w, r, page.OriginalFilename, info.ModTime(), f)
}

func (s *Server) writeComicError(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, comics.ErrNotFound):
		writeError(w, r, http.StatusNotFound, "not_found", "không tìm thấy truyện")
	case errors.Is(err, comics.ErrInvalidInput):
		writeError(w, r, http.StatusBadRequest, "invalid_input", err.Error())
	case errors.Is(err, comics.ErrDuplicateComic):
		writeError(w, r, http.StatusConflict, "duplicate_comic", err.Error())
	default:
		writeError(w, r, http.StatusInternalServerError, "internal_error", "thao tác truyện thất bại")
	}
}

func mimeForImageExt(ext string) string {
	switch strings.ToLower(ext) {
	case ".jpg", ".jpeg":
		return "image/jpeg"
	case ".png":
		return "image/png"
	case ".webp":
		return "image/webp"
	case ".gif":
		return "image/gif"
	case ".avif":
		return "image/avif"
	default:
		return "application/octet-stream"
	}
}

func probeComicImageDimensions(store *storage.Manager, key string) (int, int) {
	f, err := store.OpenComicPageForRead(key)
	if err != nil {
		return 0, 0
	}
	defer f.Close()
	cfg, _, err := image.DecodeConfig(f)
	if err != nil {
		return 0, 0
	}
	return cfg.Width, cfg.Height
}
