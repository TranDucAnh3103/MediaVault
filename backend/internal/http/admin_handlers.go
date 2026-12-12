package httpapi

import (
	"context"
	"errors"
	"fmt"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"

	"mediavault/internal/config"
	"mediavault/internal/database"
	"mediavault/internal/jobs"
)

const settingStorageQuotaKey = "storage_quota_bytes"

func (s *Server) handleAdminScan(w http.ResponseWriter, r *http.Request) {
	j, created, err := s.jobs.Enqueue(r.Context(), jobs.JobTypeScan, "")
	if err != nil {
		writeError(w, r, http.StatusInternalServerError, "internal_error", "failed to enqueue scan")
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]any{
		"job":     j,
		"deduped": !created,
	})
}

func (s *Server) handleAdminJobs(w http.ResponseWriter, r *http.Request) {
	stats, err := s.jobs.Stats(r.Context())
	if err != nil {
		writeError(w, r, http.StatusInternalServerError, "internal_error", "failed to load job stats")
		return
	}

	q := r.URL.Query()
	page := 1
	if rawPage := strings.TrimSpace(q.Get("page")); rawPage != "" {
		v, err := strconv.Atoi(rawPage)
		if err != nil || v < 1 {
			writeError(w, r, http.StatusBadRequest, "invalid_page", "page must be a positive integer")
			return
		}
		page = v
	}
	limit := 10
	if rawLimit := strings.TrimSpace(q.Get("limit")); rawLimit != "" {
		v, err := strconv.Atoi(rawLimit)
		if err != nil || v < 1 {
			writeError(w, r, http.StatusBadRequest, "invalid_limit", "limit must be a positive integer")
			return
		}
		limit = v
	}
	statusFilter := strings.TrimSpace(q.Get("status"))

	res, err := s.jobs.ListJobsPage(r.Context(), page, limit, statusFilter)
	if err != nil {
		writeError(w, r, http.StatusInternalServerError, "internal_error", "failed to list jobs")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"stats":       stats,
		"items":       res.Items,
		"page":        res.Page,
		"limit":       res.Limit,
		"total_items": res.TotalItems,
		"total_pages": res.TotalPages,
	})
}

func (s *Server) handleAdminClearJobs(w http.ResponseWriter, r *http.Request) {
	deleted, err := s.jobs.ClearFinishedJobs(r.Context())
	if err != nil {
		writeError(w, r, http.StatusInternalServerError, "internal_error", "không thể dọn danh sách tác vụ")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"deleted": deleted})
}

func (s *Server) handleAdminRetryJob(w http.ResponseWriter, r *http.Request) {
	j, err := s.jobs.RetryJob(r.Context(), r.PathValue("id"))
	if err != nil {
		switch {
		case errors.Is(err, jobs.ErrJobNotFound):
			writeError(w, r, http.StatusNotFound, "not_found", "job not found")
		case errors.Is(err, jobs.ErrJobConflict):
			writeError(w, r, http.StatusConflict, "job_conflict", err.Error())
		default:
			writeError(w, r, http.StatusInternalServerError, "internal_error", "failed to retry job")
		}
		return
	}
	writeJSON(w, http.StatusAccepted, j)
}

func (s *Server) handleAdminPauseJobs(w http.ResponseWriter, r *http.Request) {
	s.jobs.Pause()
	st, _ := s.jobs.Stats(r.Context())
	writeJSON(w, http.StatusOK, st)
}

func (s *Server) handleAdminResumeJobs(w http.ResponseWriter, r *http.Request) {
	s.jobs.Resume()
	st, _ := s.jobs.Stats(r.Context())
	writeJSON(w, http.StatusOK, st)
}

func (s *Server) buildStorageSnapshot(ctx context.Context) (map[string]any, error) {
	diskStats, err := s.storage.DiskStats()
	if err != nil {
		return nil, fmt.Errorf("inspect disk capacity: %w", err)
	}
	reserve := s.storage.ComputeReserveBytes(diskStats.TotalBytes)
	lowSpace := diskStats.AvailableBytes < reserve
	sameFS, _ := s.storage.SameFilesystem()

	usage, _ := s.storage.MeasureVaultUsage()
	quotaBytes := s.storage.QuotaBytes()
	var vaultAvail uint64
	if quotaBytes > usage.TotalBytes {
		vaultAvail = quotaBytes - usage.TotalBytes
	}
	var maxSafeQuota uint64
	if diskStats.TotalBytes > reserve {
		maxSafeQuota = diskStats.TotalBytes - reserve
	}
	quotaExceeded := quotaBytes > 0 && usage.TotalBytes >= quotaBytes

	counts, err := s.media.Counts(ctx)
	if err != nil {
		return nil, fmt.Errorf("query media counts: %w", err)
	}
	comicCounts, err := s.comics.Counts(ctx)
	if err != nil {
		return nil, fmt.Errorf("query comic counts: %w", err)
	}

	return map[string]any{
		"total_bytes":          diskStats.TotalBytes,
		"available_bytes":      diskStats.AvailableBytes,
		"reserve_bytes":        reserve,
		"low_space":            lowSpace,
		"same_filesystem":      sameFS,
		"quota_bytes":          quotaBytes,
		"vault_used_bytes":     usage.TotalBytes,
		"vault_available_bytes": vaultAvail,
		"vault_breakdown":      usage,
		"quota_exceeded":       quotaExceeded,
		"max_safe_quota_bytes": maxSafeQuota,
		"media":                counts,
		"comics":               comicCounts,
	}, nil
}

func (s *Server) handleAdminStorage(w http.ResponseWriter, r *http.Request) {
	snap, err := s.buildStorageSnapshot(r.Context())
	if err != nil {
		writeError(w, r, http.StatusInternalServerError, "storage_error", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, snap)
}

type updateStorageQuotaRequest struct {
	QuotaGB    *float64 `json:"quota_gb"`
	QuotaBytes *uint64  `json:"quota_bytes"`
}

func (s *Server) handleUpdateStorageQuota(w http.ResponseWriter, r *http.Request) {
	var req updateStorageQuotaRequest
	if err := decodeJSONLimited(r.Body, 4096, &req); err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_json", "dữ liệu cập nhật hạn mức không hợp lệ")
		return
	}

	var targetBytes uint64
	switch {
	case req.QuotaBytes != nil:
		targetBytes = *req.QuotaBytes
	case req.QuotaGB != nil:
		if math.IsNaN(*req.QuotaGB) || math.IsInf(*req.QuotaGB, 0) || *req.QuotaGB <= 0 {
			writeError(w, r, http.StatusBadRequest, "invalid_quota", "hạn mức GiB phải lớn hơn 0")
			return
		}
		targetBytes = uint64(math.Round(*req.QuotaGB * 1024 * 1024 * 1024))
	default:
		writeError(w, r, http.StatusBadRequest, "invalid_quota", "cần cung cấp quota_gb hoặc quota_bytes")
		return
	}

	if targetBytes < config.MinStorageQuotaBytes {
		writeError(w, r, http.StatusBadRequest, "invalid_quota", "hạn mức tối thiểu là 1 GiB")
		return
	}

	diskStats, err := s.storage.DiskStats()
	if err != nil {
		writeError(w, r, http.StatusInternalServerError, "storage_error", "không kiểm tra được dung lượng ổ đĩa")
		return
	}
	reserve := s.storage.ComputeReserveBytes(diskStats.TotalBytes)
	var maxSafeQuota uint64
	if diskStats.TotalBytes > reserve {
		maxSafeQuota = diskStats.TotalBytes - reserve
	}
	if targetBytes > maxSafeQuota {
		writeError(w, r, http.StatusBadRequest, "quota_exceeds_disk", "hạn mức không được vượt quá dung lượng an toàn của ổ đĩa")
		return
	}

	usage, _ := s.storage.MeasureVaultUsage()
	if targetBytes < usage.TotalBytes {
		usedGiB := float64(usage.TotalBytes) / (1024 * 1024 * 1024)
		writeError(w, r, http.StatusBadRequest, "quota_below_usage",
			fmt.Sprintf("hạn mức vùng nhớ không được thấp hơn dung lượng đang sử dụng thực tế (%.2f GiB). Hãy xóa bớt video trước khi giảm hạn mức", usedGiB))
		return
	}

	nowStr := time.Now().UTC().Format(time.RFC3339Nano)
	err = database.RetryBusy(r.Context(), func() error {
		_, err := s.db.SQL.ExecContext(r.Context(), `
			INSERT INTO app_settings (key, value, updated_at)
			VALUES (?, ?, ?)
			ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
			settingStorageQuotaKey, strconv.FormatUint(targetBytes, 10), nowStr,
		)
		return err
	})
	if err != nil {
		writeError(w, r, http.StatusInternalServerError, "internal_error", "không lưu được cấu hình hạn mức")
		return
	}

	s.storage.SetQuotaBytes(targetBytes)
	snap, err := s.buildStorageSnapshot(r.Context())
	if err != nil {
		writeError(w, r, http.StatusInternalServerError, "storage_error", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, snap)
}
