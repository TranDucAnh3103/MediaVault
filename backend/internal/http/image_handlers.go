package httpapi

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	_ "golang.org/x/image/webp"

	"mediavault/internal/images"
	"mediavault/internal/settings"
	"mediavault/internal/storage"
	"mediavault/internal/thumbnail"
)

func (s *Server) handleListImages(w http.ResponseWriter, r *http.Request) {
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

	res, err := s.images.List(r.Context(), images.ListFilter{
		Page:         page,
		Limit:        limit,
		Sort:         q.Get("sort"),
		FavoriteOnly: favOnly,
		Query:        q.Get("q"),
	})
	if err != nil {
		s.writeImageError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleUploadImages(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, 128<<20)
	if err := r.ParseMultipartForm(24 << 20); err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_multipart", "gói dữ liệu ảnh không hợp lệ hoặc vượt quá giới hạn 128 MiB")
		return
	}
	defer func() {
		if r.MultipartForm != nil {
			_ = r.MultipartForm.RemoveAll()
		}
	}()

	fileHeaders := r.MultipartForm.File["files"]
	if len(fileHeaders) == 0 {
		writeError(w, r, http.StatusBadRequest, "missing_files", "cần gửi ít nhất một tệp hình ảnh")
		return
	}
	titles := r.MultipartForm.Value["titles"]

	var totalBytes int64
	for _, fh := range fileHeaders {
		if fh.Size > 0 {
			totalBytes += fh.Size
		}
	}
	if _, err := s.storage.CheckSpaceForUpload(totalBytes); err != nil {
		if errors.Is(err, storage.ErrQuotaExceeded) {
			writeError(w, r, http.StatusInsufficientStorage, "storage_quota_exceeded", "vùng nhớ riêng MediaVault đã đạt hạn mức")
			return
		}
		if errors.Is(err, storage.ErrInsufficientStorage) {
			writeError(w, r, http.StatusInsufficientStorage, "insufficient_storage", "ổ đĩa máy chủ không đủ dung lượng trống")
			return
		}
	}

	createdItems := make([]images.ImageItem, 0, len(fileHeaders))
	skippedDuplicates := make([]string, 0)

	for idx, fh := range fileHeaders {
		ext, ok := storage.SanitizeImageExtension(fh.Filename)
		if !ok {
			writeError(w, r, http.StatusBadRequest, "unsupported_image", "chỉ hỗ trợ định dạng ảnh jpg, jpeg, png, webp, gif, avif")
			return
		}

		src, err := fh.Open()
		if err != nil {
			writeError(w, r, http.StatusBadRequest, "read_upload_failed", "không thể đọc tệp ảnh tải lên")
			return
		}

		imgID, err := storage.NewOpaqueID()
		if err != nil {
			_ = src.Close()
			writeError(w, r, http.StatusInternalServerError, "internal_error", "không thể tạo mã ảnh")
			return
		}
		imgKey, err := s.storage.NewImageKey(imgID, ext)
		if err != nil {
			_ = src.Close()
			writeError(w, r, http.StatusBadRequest, "invalid_input", "tên ảnh không hợp lệ")
			return
		}

		hasher := sha256.New()
		tee := io.TeeReader(src, hasher)
		written, writeErr := s.storage.WriteImage(imgKey, tee)
		_ = src.Close()
		if writeErr != nil {
			_ = s.storage.RemoveImage(imgKey)
			writeError(w, r, http.StatusInternalServerError, "storage_error", "không thể lưu ảnh xuống đĩa")
			return
		}
		sumHex := hex.EncodeToString(hasher.Sum(nil))

		if existing, dup, derr := s.images.FindBySHA256(r.Context(), sumHex); derr == nil && dup {
			_ = s.storage.RemoveImage(imgKey)
			skippedDuplicates = append(skippedDuplicates, existing.Title)
			createdItems = append(createdItems, existing)
			continue
		}

		wDim, hDim := probeImageFileDimensions(s.storage, imgKey)
		title := ""
		if idx < len(titles) {
			title = strings.TrimSpace(titles[idx])
		}
		if title == "" {
			base := filepath.Base(strings.ReplaceAll(fh.Filename, "\\", "/"))
			title = strings.TrimSpace(strings.TrimSuffix(base, filepath.Ext(base)))
		}
		if title == "" {
			title = "Ảnh " + imgID[:6]
		}

		item, err := s.images.Create(r.Context(), images.CreateInput{
			ID:               imgID,
			Title:            title,
			OriginalFilename: fh.Filename,
			StorageKey:       imgKey,
			MIMEType:         mimeForImageExt(ext),
			SizeBytes:        written,
			SHA256:           sumHex,
			Width:            wDim,
			Height:           hDim,
			SourceType:       "upload",
		})
		if err != nil {
			_ = s.storage.RemoveImage(imgKey)
			s.writeImageError(w, r, err)
			return
		}
		createdItems = append(createdItems, item)
	}

	writeJSON(w, http.StatusCreated, map[string]any{
		"items":              createdItems,
		"skipped_duplicates": skippedDuplicates,
	})
}

func (s *Server) handleGetImage(w http.ResponseWriter, r *http.Request) {
	item, err := s.images.GetByID(r.Context(), r.PathValue("id"))
	if err != nil {
		s.writeImageError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, item)
}

func (s *Server) handleImagePosition(w http.ResponseWriter, r *http.Request) {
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
	pos, err := s.images.FindPosition(r.Context(), r.PathValue("id"), images.ListFilter{
		Limit:        limit,
		Sort:         q.Get("sort"),
		FavoriteOnly: favOnly,
		Query:        q.Get("q"),
	})
	if err != nil {
		s.writeImageError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, pos)
}

type patchImageRequest struct {
	Title       *string `json:"title"`
	Description *string `json:"description"`
	IsFavorite  *bool   `json:"is_favorite"`
}

func (s *Server) handlePatchImage(w http.ResponseWriter, r *http.Request) {
	var req patchImageRequest
	if err := decodeJSONLimited(r.Body, 16*1024, &req); err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_json", "dữ liệu cập nhật ảnh không hợp lệ")
		return
	}
	updated, err := s.images.Patch(r.Context(), r.PathValue("id"), images.PatchInput{
		Title:       req.Title,
		Description: req.Description,
		IsFavorite:  req.IsFavorite,
	})
	if err != nil {
		s.writeImageError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, updated)
}

func (s *Server) handleDeleteImage(w http.ResponseWriter, r *http.Request) {
	storageKey, thumbKey, err := s.images.Delete(r.Context(), r.PathValue("id"))
	if err != nil {
		s.writeImageError(w, r, err)
		return
	}
	_ = s.storage.RemoveImage(storageKey)
	if thumbKey != "" {
		_ = s.storage.RemoveThumbnail(thumbKey)
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleBulkDeleteImages(w http.ResponseWriter, r *http.Request) {
	var req bulkDeleteMediaRequest
	if err := decodeJSONLimited(r.Body, 32*1024, &req); err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_json", "dữ liệu xóa hàng loạt không hợp lệ")
		return
	}
	if len(req.IDs) == 0 || len(req.IDs) > 100 {
		writeError(w, r, http.StatusBadRequest, "invalid_ids", "cần chọn từ 1 đến 100 hình ảnh để xóa")
		return
	}
	deleted := 0
	var failed []string
	for _, id := range req.IDs {
		sk, tk, err := s.images.Delete(r.Context(), strings.TrimSpace(id))
		if err != nil {
			failed = append(failed, id)
			continue
		}
		_ = s.storage.RemoveImage(sk)
		if tk != "" {
			_ = s.storage.RemoveThumbnail(tk)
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

func (s *Server) handleGetImageFile(w http.ResponseWriter, r *http.Request) {
	item, err := s.images.GetByID(r.Context(), r.PathValue("id"))
	if err != nil {
		s.writeImageError(w, r, err)
		return
	}
	s.serveStoredImageFile(w, r, item, "private, max-age=2592000, immutable")
}

func (s *Server) handleGetImageThumb(w http.ResponseWriter, r *http.Request) {
	item, err := s.images.GetByID(r.Context(), r.PathValue("id"))
	if err != nil {
		s.writeImageError(w, r, err)
		return
	}
	if r.URL.Query().Get("full") == "1" {
		s.serveStoredImageFile(w, r, item, "private, max-age=86400")
		return
	}

	presetKey := "balanced"
	if s.settings != nil {
		presetKey = s.settings.Get().ThumbnailPreset
	}
	spec := settings.ThumbnailSpecFor(presetKey)
	thumbName := fmt.Sprintf("%s_%s.jpg", item.ID, spec.Key)
	thumbKey, keyErr := s.storage.NewNamespacedThumbKey("images", thumbName)
	if keyErr == nil {
		if thumbAbs, resErr := s.storage.ResolveThumbnailPath(thumbKey); resErr == nil {
			if _, stErr := os.Lstat(thumbAbs); os.IsNotExist(stErr) {
				if srcAbs, srcErr := s.storage.ResolveImagePath(item.StorageKey); srcErr == nil {
					_ = thumbnail.GenerateImageThumbnail(r.Context(), s.cfg.FFmpegPath, srcAbs, thumbAbs, spec.MaxWidth, spec.MaxWidth, spec.Quality)
				}
			}
			if tf, openErr := s.storage.OpenThumbnailForRead(thumbKey); openErr == nil {
				defer tf.Close()
				if info, infoErr := tf.Stat(); infoErr == nil {
					w.Header().Set("Content-Type", "image/jpeg")
					w.Header().Set("Cache-Control", "private, max-age=2592000")
					w.Header().Set("X-Content-Type-Options", "nosniff")
					http.ServeContent(w, r, thumbName, info.ModTime(), tf)
					return
				}
			}
		}
	}

	s.serveStoredImageFile(w, r, item, "private, max-age=86400")
}

func (s *Server) serveStoredImageFile(w http.ResponseWriter, r *http.Request, item images.ImageItem, cacheControl string) {
	f, err := s.storage.OpenImageForRead(item.StorageKey)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			writeError(w, r, http.StatusNotFound, "image_missing", "không tìm thấy tệp ảnh gốc")
			return
		}
		writeError(w, r, http.StatusInternalServerError, "internal_error", "không thể mở tệp ảnh")
		return
	}
	defer f.Close()

	info, err := f.Stat()
	if err != nil {
		writeError(w, r, http.StatusInternalServerError, "internal_error", "không thể đọc thông tin tệp ảnh")
		return
	}
	if item.MIMEType != "" {
		w.Header().Set("Content-Type", item.MIMEType)
	}
	w.Header().Set("Cache-Control", cacheControl)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	http.ServeContent(w, r, item.OriginalFilename, info.ModTime(), f)
}

func (s *Server) writeImageError(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, images.ErrNotFound):
		writeError(w, r, http.StatusNotFound, "not_found", "không tìm thấy hình ảnh")
	case errors.Is(err, images.ErrInvalidInput):
		writeError(w, r, http.StatusBadRequest, "invalid_input", err.Error())
	default:
		writeError(w, r, http.StatusInternalServerError, "internal_error", "thao tác hình ảnh thất bại")
	}
}

func probeImageFileDimensions(store *storage.Manager, key string) (int, int) {
	f, err := store.OpenImageForRead(key)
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
