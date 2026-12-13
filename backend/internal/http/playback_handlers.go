package httpapi

import (
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"mediavault/internal/jobs"
	"mediavault/internal/media"
	"mediavault/internal/playback"
	"mediavault/internal/streaming"
)

func isAllowedTwimgHost(host string) bool {
	h := strings.ToLower(strings.TrimSpace(host))
	return h == "video.twimg.com" || h == "pbs.twimg.com" || h == "ton.twimg.com" || strings.HasSuffix(h, ".twimg.com")
}

var twimgProxyClient = &http.Client{
	Timeout: 0, // Never kill active streaming responses after 60s
	Transport: &http.Transport{
		ResponseHeaderTimeout: 25 * time.Second,
		DisableCompression:    true,
		MaxIdleConns:          64,
		IdleConnTimeout:       90 * time.Second,
	},
	CheckRedirect: func(req *http.Request, via []*http.Request) error {
		if len(via) >= 5 {
			return errors.New("too many redirects")
		}
		if req.URL.Scheme != "https" || !isAllowedTwimgHost(req.URL.Hostname()) {
			return errors.New("disallowed redirect host")
		}
		return nil
	},
}

func rewriteTwimgHLSPlaylist(raw string, baseURL *url.URL) string {
	lines := strings.Split(strings.ReplaceAll(raw, "\r\n", "\n"), "\n")
	out := make([]string, 0, len(lines))
	for _, line := range lines {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" || strings.HasPrefix(trimmed, "#") {
			if idx := strings.Index(line, `URI="`); idx >= 0 {
				rest := line[idx+5:]
				if endIdx := strings.Index(rest, `"`); endIdx > 0 {
					uriVal := rest[:endIdx]
					if ref, err := url.Parse(uriVal); err == nil {
						resolved := baseURL.ResolveReference(ref)
						if resolved.Scheme == "https" && isAllowedTwimgHost(resolved.Hostname()) {
							line = line[:idx+5] + resolved.String() + rest[endIdx:]
						}
					}
				}
			}
			out = append(out, line)
			continue
		}
		if ref, err := url.Parse(trimmed); err == nil {
			resolved := baseURL.ResolveReference(ref)
			if resolved.Scheme == "https" && isAllowedTwimgHost(resolved.Hostname()) {
				out = append(out, resolved.String())
				continue
			}
		}
		out = append(out, line)
	}
	return strings.Join(out, "\n")
}

func proxyAllowedTwimgURL(w http.ResponseWriter, r *http.Request, rawURL string, forwardRange bool, cacheControl string) {
	trimmed := strings.TrimSpace(rawURL)
	if strings.HasPrefix(strings.ToLower(trimmed), "http://") {
		if parsed, err := url.Parse(trimmed); err == nil && isAllowedTwimgHost(parsed.Hostname()) {
			parsed.Scheme = "https"
			trimmed = parsed.String()
		}
	}
	u, err := url.Parse(trimmed)
	if err != nil || u.Scheme != "https" || !isAllowedTwimgHost(u.Hostname()) {
		writeError(w, r, http.StatusBadRequest, "invalid_external_url", "URL media ngoài không thuộc tên miền *.twimg.com hợp lệ")
		return
	}
	method := http.MethodGet
	if r.Method == http.MethodHead {
		method = http.MethodHead
	}
	req, err := http.NewRequestWithContext(r.Context(), method, u.String(), nil)
	if err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_external_url", "không thể tạo yêu cầu phát media ngoài")
		return
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
	if forwardRange {
		for _, hdr := range []string{"Range", "If-Range", "If-None-Match"} {
			if v := r.Header.Get(hdr); v != "" {
				req.Header.Set(hdr, v)
			}
		}
	}
	resp, err := twimgProxyClient.Do(req)
	if err != nil {
		writeError(w, r, http.StatusBadGateway, "upstream_error", "không thể kết nối tới CDN video/ảnh của X")
		return
	}
	defer resp.Body.Close()

	ct := strings.ToLower(resp.Header.Get("Content-Type"))
	isHLS := strings.Contains(strings.ToLower(u.Path), ".m3u8") || strings.Contains(ct, "mpegurl")

	if isHLS && method == http.MethodGet && resp.StatusCode == http.StatusOK {
		bodyBytes, rerr := io.ReadAll(io.LimitReader(resp.Body, 2*1024*1024))
		if rerr != nil {
			writeError(w, r, http.StatusBadGateway, "upstream_error", "không thể đọc playlist HLS từ CDN X")
			return
		}
		rewritten := rewriteTwimgHLSPlaylist(string(bodyBytes), u)
		if resp.Header.Get("Content-Type") != "" {
			w.Header().Set("Content-Type", resp.Header.Get("Content-Type"))
		} else {
			w.Header().Set("Content-Type", "application/vnd.apple.mpegurl")
		}
		w.Header().Set("Content-Length", strconv.Itoa(len(rewritten)))
		w.Header().Set("Cache-Control", "private, no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.WriteHeader(http.StatusOK)
		_, _ = io.WriteString(w, rewritten)
		return
	}

	for _, hdr := range []string{"Content-Type", "Content-Length", "Content-Range", "Accept-Ranges", "ETag", "Last-Modified"} {
		if v := resp.Header.Get(hdr); v != "" {
			w.Header().Set(hdr, v)
		}
	}
	if cacheControl != "" {
		w.Header().Set("Cache-Control", cacheControl)
	} else {
		w.Header().Set("Cache-Control", "private, no-store")
	}
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(resp.StatusCode)
	if method != http.MethodHead {
		_, _ = io.Copy(w, resp.Body)
	}
}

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
	if target.ExternalURL != "" {
		proxyAllowedTwimgURL(w, r, target.ExternalURL, true, "private, no-store")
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
	itemType := strings.TrimSpace(r.URL.Query().Get("type"))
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
		page, err := s.playback.HistoryByPageFiltered(r.Context(), pageNum, limit, itemType)
		if err != nil {
			s.writePlaybackError(w, r, err)
			return
		}
		writeJSON(w, http.StatusOK, page)
		return
	}
	page, err := s.playback.HistoryFiltered(r.Context(), r.URL.Query().Get("cursor"), limit, itemType)
	if err != nil {
		s.writePlaybackError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, page)
}

func (s *Server) handleRecordHistory(w http.ResponseWriter, r *http.Request) {
	var req playback.RecordViewInput
	if err := decodeJSONLimited(r.Body, 8192, &req); err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_json", "dữ liệu lịch sử xem không hợp lệ")
		return
	}
	itemType := strings.ToLower(strings.TrimSpace(req.ItemType))
	itemID := strings.TrimSpace(req.ItemID)
	if itemID == "" {
		writeError(w, r, http.StatusBadRequest, "invalid_input", "thiếu mã nội dung")
		return
	}
	switch itemType {
	case "video", "short":
		if s.media != nil {
			if m, err := s.media.GetByID(r.Context(), itemID); err == nil {
				if req.Title == "" {
					req.Title = m.Title
				}
				if req.PosterURL == "" && m.PosterURL != "" {
					req.PosterURL = m.PosterURL
				}
				if req.DurationMs <= 0 {
					req.DurationMs = m.DurationMs
				}
				if m.Height > m.Width && m.Width > 0 {
					req.ItemType = "short"
				} else {
					req.ItemType = "video"
				}
			}
		}
	case "comic":
		if s.comics != nil {
			if c, err := s.comics.GetSummaryByID(r.Context(), itemID); err == nil {
				if req.Title == "" {
					req.Title = c.Title
				}
				if req.PosterURL == "" {
					req.PosterURL = fmt.Sprintf("/api/v1/comics/%s/cover", c.ID)
				}
				if req.LastPage <= 0 {
					req.LastPage = c.LastReadPage
				}
				if req.TotalPages <= 0 {
					req.TotalPages = c.PageCount
				}
			}
		}
	case "image":
		if s.images != nil {
			if img, err := s.images.GetByID(r.Context(), itemID); err == nil {
				if req.Title == "" {
					req.Title = img.Title
				}
				if req.PosterURL == "" {
					req.PosterURL = fmt.Sprintf("/api/v1/images/%s/thumb", img.ID)
				}
			}
		}
	default:
		writeError(w, r, http.StatusBadRequest, "invalid_input", "item_type phải là video, short, comic hoặc image")
		return
	}
	_ = media.StatusReady // ensure media package symbol stays referenced if needed
	if err := s.playback.RecordView(r.Context(), req); err != nil {
		s.writePlaybackError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"recorded": true})
}

func (s *Server) handleClearHistory(w http.ResponseWriter, r *http.Request) {
	itemType := strings.TrimSpace(r.URL.Query().Get("type"))
	deleted, err := s.playback.ClearHistory(r.Context(), itemType)
	if err != nil {
		s.writePlaybackError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"deleted": deleted})
}

func (s *Server) handleDeleteHistoryItem(w http.ResponseWriter, r *http.Request) {
	if err := s.playback.DeleteHistoryItem(r.Context(), r.PathValue("id")); err != nil {
		s.writePlaybackError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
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
