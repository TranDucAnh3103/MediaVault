package httpapi

import (
	"net/http"
	"strconv"
	"strings"
	"sync"

	"mediavault/internal/comics"
	"mediavault/internal/images"
	"mediavault/internal/media"
)

type searchBucket[T any] struct {
	Items []T `json:"items"`
	Total int `json:"total"`
}

func (s *Server) handleUnifiedSearch(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	queryStr := strings.TrimSpace(q.Get("q"))
	kindFilter := strings.ToLower(strings.TrimSpace(q.Get("type")))
	if kindFilter == "" {
		kindFilter = "all"
	}
	switch kindFilter {
	case "all", "video", "short", "comic", "image":
	default:
		writeError(w, r, http.StatusBadRequest, "invalid_type", "type must be all, video, short, comic, or image")
		return
	}

	limit := 8
	if kindFilter != "all" {
		limit = 24
	}
	if raw := strings.TrimSpace(q.Get("limit")); raw != "" {
		v, err := strconv.Atoi(raw)
		if err != nil || v < 1 || v > 100 {
			writeError(w, r, http.StatusBadRequest, "invalid_limit", "limit must be between 1 and 100")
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

	videosBucket := searchBucket[media.Media]{Items: []media.Media{}}
	shortsBucket := searchBucket[media.Media]{Items: []media.Media{}}
	comicsBucket := searchBucket[comics.Comic]{Items: []comics.Comic{}}
	imagesBucket := searchBucket[images.ImageItem]{Items: []images.ImageItem{}}

	ctx := r.Context()
	var wg sync.WaitGroup

	if (kindFilter == "all" || kindFilter == "video") && s.media != nil {
		wg.Add(1)
		go func() {
			defer wg.Done()
			res, err := s.media.List(ctx, media.ListFilter{
				Page:        page,
				Limit:       limit,
				Sort:        "newest",
				Orientation: "landscape",
				Query:       queryStr,
			})
			if err == nil {
				videosBucket = searchBucket[media.Media]{Items: res.Items, Total: res.TotalItems}
			}
		}()
	}

	if (kindFilter == "all" || kindFilter == "short") && s.media != nil {
		wg.Add(1)
		go func() {
			defer wg.Done()
			res, err := s.media.List(ctx, media.ListFilter{
				Page:        page,
				Limit:       limit,
				Sort:        "newest",
				Orientation: "portrait",
				Query:       queryStr,
			})
			if err == nil {
				shortsBucket = searchBucket[media.Media]{Items: res.Items, Total: res.TotalItems}
			}
		}()
	}

	if (kindFilter == "all" || kindFilter == "comic") && s.comics != nil {
		wg.Add(1)
		go func() {
			defer wg.Done()
			res, err := s.comics.List(ctx, comics.ListFilter{
				Page:  page,
				Limit: limit,
				Sort:  "newest",
				Query: queryStr,
			})
			if err == nil {
				comicsBucket = searchBucket[comics.Comic]{Items: res.Items, Total: res.TotalItems}
			}
		}()
	}

	if (kindFilter == "all" || kindFilter == "image") && s.images != nil {
		wg.Add(1)
		go func() {
			defer wg.Done()
			res, err := s.images.List(ctx, images.ListFilter{
				Page:  page,
				Limit: limit,
				Sort:  "newest",
				Query: queryStr,
			})
			if err == nil {
				imagesBucket = searchBucket[images.ImageItem]{Items: res.Items, Total: res.TotalItems}
			}
		}()
	}

	wg.Wait()

	total := videosBucket.Total + shortsBucket.Total + comicsBucket.Total + imagesBucket.Total
	writeJSON(w, http.StatusOK, map[string]any{
		"query":  queryStr,
		"type":   kindFilter,
		"page":   page,
		"limit":  limit,
		"videos": videosBucket,
		"shorts": shortsBucket,
		"comics": comicsBucket,
		"images": imagesBucket,
		"total":  total,
	})
}
