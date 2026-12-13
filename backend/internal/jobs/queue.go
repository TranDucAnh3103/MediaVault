package jobs

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"mediavault/internal/database"
	"mediavault/internal/storage"
)

const (
	JobTypeProbe     = "probe_metadata"
	JobTypeThumbnail = "generate_thumbnail"
	JobTypeScan      = "library_scan"
	JobTypeRemux     = "remux_variant"

	StatusQueued    = "queued"
	StatusDeferred  = "deferred"
	StatusRunning   = "running"
	StatusCompleted = "completed"
	StatusFailed    = "failed"
)

var (
	ErrJobNotFound = errors.New("job not found")
	ErrJobConflict = errors.New("job state conflict")
)

// PermanentError marks a failure that must not be retried automatically.
type PermanentError struct {
	Code string
	Err  error
}

func (e *PermanentError) Error() string {
	if e.Err == nil {
		return e.Code
	}
	return fmt.Sprintf("%s: %v", e.Code, e.Err)
}

func (e *PermanentError) Unwrap() error { return e.Err }

// MarkPermanent wraps err with a non-retryable error code.
func MarkPermanent(err error, code string) error {
	return &PermanentError{Code: code, Err: err}
}

// Handler executes a queued job.
type Handler func(ctx context.Context, job Job) error

// Job represents a persisted background job.
type Job struct {
	ID            string     `json:"id"`
	JobType       string     `json:"job_type"`
	MediaID       string     `json:"media_id,omitempty"`
	Status        string     `json:"status"`
	Priority      int        `json:"priority"`
	Attempts      int        `json:"attempts"`
	MaxAttempts   int        `json:"max_attempts"`
	LastErrorCode string     `json:"last_error_code,omitempty"`
	ErrorMessage  string     `json:"error_message,omitempty"`
	CreatedAt     time.Time  `json:"created_at"`
	StartedAt     *time.Time `json:"started_at,omitempty"`
	FinishedAt    *time.Time `json:"finished_at,omitempty"`
}

// Stats summarizes current queue counts and state.
type Stats struct {
	Queued     int  `json:"queued"`
	Deferred   int  `json:"deferred"`
	Running    int  `json:"running"`
	Failed     int  `json:"failed"`
	MaxPending int  `json:"max_pending"`
	Paused     bool `json:"paused"`
}

// Options configures the bounded priority job queue.
type Options struct {
	MaxPending           int
	ProbeConcurrency     int
	ThumbnailConcurrency int
	ScanConcurrency      int
	JobTimeout           time.Duration
}

// Queue manages bounded in-process background jobs persisted in SQLite.
type Queue struct {
	db      *database.DB
	opts    Options
	logger  *slog.Logger
	nowFunc func() time.Time

	handlersMu sync.RWMutex
	handlers   map[string]Handler

	wakeCh         chan struct{}
	paused         atomic.Bool
	activePlayback atomic.Int32
	jobTimeoutNs   atomic.Int64

	activeMu    sync.Mutex
	activeCount map[string]int

	wg     sync.WaitGroup
	cancel context.CancelFunc
}

// NewQueue constructs a bounded Queue.
func NewQueue(db *database.DB, opts Options, logger *slog.Logger) *Queue {
	if opts.MaxPending < 1 {
		opts.MaxPending = 50
	}
	if opts.ProbeConcurrency < 1 {
		opts.ProbeConcurrency = 1
	}
	if opts.ThumbnailConcurrency < 1 {
		opts.ThumbnailConcurrency = 1
	}
	if opts.ScanConcurrency < 1 {
		opts.ScanConcurrency = 1
	}
	if opts.JobTimeout <= 0 {
		opts.JobTimeout = 60 * time.Second
	}
	if logger == nil {
		logger = slog.New(slog.NewJSONHandler(io.Discard, nil))
	}
	q := &Queue{
		db:          db,
		opts:        opts,
		logger:      logger,
		nowFunc:     func() time.Time { return time.Now().UTC() },
		handlers:    make(map[string]Handler),
		wakeCh:      make(chan struct{}, 1),
		activeCount: make(map[string]int),
	}
	q.jobTimeoutNs.Store(int64(opts.JobTimeout))
	return q
}

// SetJobTimeout updates the per-job execution timeout dynamically.
func (q *Queue) SetJobTimeout(d time.Duration) {
	if d > 0 {
		q.jobTimeoutNs.Store(int64(d))
	}
}

// Register registers an execution handler for jobType.
func (q *Queue) Register(jobType string, h Handler) {
	q.handlersMu.Lock()
	defer q.handlersMu.Unlock()
	q.handlers[jobType] = h
}

// AddActivePlayback adjusts the active playback counter so background jobs can yield to streams.
func (q *Queue) AddActivePlayback(delta int32) {
	q.activePlayback.Add(delta)
}

// ActivePlayback returns the current number of active playback streams.
func (q *Queue) ActivePlayback() int32 {
	return q.activePlayback.Load()
}

// Pause pauses dispatching new background jobs.
func (q *Queue) Pause() {
	q.paused.Store(true)
}

// Resume resumes dispatching background jobs.
func (q *Queue) Resume() {
	q.paused.Store(false)
	q.signal()
}

// IsPaused reports whether dispatching is currently paused.
func (q *Queue) IsPaused() bool {
	return q.paused.Load()
}

func priorityForType(jobType string) int {
	switch jobType {
	case JobTypeProbe:
		return 20
	case JobTypeThumbnail:
		return 40
	case JobTypeScan:
		return 60
	case JobTypeRemux:
		return 80
	default:
		return 50
	}
}

func slotKeyForType(jobType string) string {
	switch jobType {
	case JobTypeThumbnail, JobTypeRemux:
		return "ffmpeg"
	default:
		return jobType
	}
}

func (q *Queue) concurrencyLimit(slotKey string) int {
	switch slotKey {
	case JobTypeProbe:
		return q.opts.ProbeConcurrency
	case "ffmpeg":
		return q.opts.ThumbnailConcurrency
	case JobTypeScan:
		return q.opts.ScanConcurrency
	default:
		return 1
	}
}

// Enqueue adds a deduplicated job to the bounded SQLite queue (spilling over MaxPending to 'deferred').
func (q *Queue) Enqueue(ctx context.Context, jobType, mediaID string) (Job, bool, error) {
	id, err := storage.NewOpaqueID()
	if err != nil {
		return Job{}, false, err
	}
	now := q.nowFunc()
	nowStr := now.Format(time.RFC3339Nano)
	prio := priorityForType(jobType)

	var out Job
	var createdNew bool

	err = database.RetryBusy(ctx, func() error {
		tx, err := q.db.SQL.BeginTx(ctx, nil)
		if err != nil {
			return err
		}

		// Deduplicate active jobs for the same (job_type, media_id).
		var existingID, existingStatus string
		var qErr error
		if mediaID == "" {
			qErr = tx.QueryRowContext(ctx,
				`SELECT id, status FROM jobs WHERE job_type = ? AND media_id IS NULL AND status IN (?, ?, ?) LIMIT 1`,
				jobType, StatusQueued, StatusDeferred, StatusRunning,
			).Scan(&existingID, &existingStatus)
		} else {
			qErr = tx.QueryRowContext(ctx,
				`SELECT id, status FROM jobs WHERE job_type = ? AND media_id = ? AND status IN (?, ?, ?) LIMIT 1`,
				jobType, mediaID, StatusQueued, StatusDeferred, StatusRunning,
			).Scan(&existingID, &existingStatus)
		}
		if qErr == nil {
			_ = tx.Rollback()
			out, err = q.getJob(ctx, existingID)
			createdNew = false
			return err
		}
		if !errors.Is(qErr, sql.ErrNoRows) {
			_ = tx.Rollback()
			return qErr
		}

		var queuedCount int
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM jobs WHERE status = ?`, StatusQueued).Scan(&queuedCount); err != nil {
			_ = tx.Rollback()
			return err
		}
		status := StatusQueued
		if queuedCount >= q.opts.MaxPending {
			status = StatusDeferred
		}

		var mediaArg any
		if mediaID != "" {
			mediaArg = mediaID
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO jobs (id, job_type, media_id, status, priority, attempts, max_attempts, last_error_code, payload, error_message, created_at)
			VALUES (?, ?, ?, ?, ?, 0, 3, '', '', '', ?)`,
			id, jobType, mediaArg, status, prio, nowStr,
		); err != nil {
			_ = tx.Rollback()
			return err
		}
		if err := tx.Commit(); err != nil {
			return err
		}
		out = Job{
			ID:          id,
			JobType:     jobType,
			MediaID:     mediaID,
			Status:      status,
			Priority:    prio,
			MaxAttempts: 3,
			CreatedAt:   now,
		}
		createdNew = true
		return nil
	})
	if err != nil {
		return Job{}, false, err
	}
	if createdNew && out.Status == StatusQueued {
		q.signal()
	}
	return out, createdNew, nil
}

// Start resets orphaned running jobs and launches the background dispatcher goroutine.
func (q *Queue) Start(ctx context.Context) error {
	if err := database.RetryBusy(ctx, func() error {
		if _, err := q.db.SQL.ExecContext(ctx,
			`UPDATE jobs SET status = ? WHERE status = ? AND attempts < max_attempts`,
			StatusQueued, StatusRunning,
		); err != nil {
			return err
		}
		_, err := q.db.SQL.ExecContext(ctx,
			`UPDATE jobs SET status = ?, last_error_code = 'interrupted_exhausted', finished_at = ? WHERE status = ? AND attempts >= max_attempts`,
			StatusFailed, q.nowFunc().Format(time.RFC3339Nano), StatusRunning,
		)
		return err
	}); err != nil {
		return fmt.Errorf("reconcile jobs on start: %w", err)
	}

	runCtx, cancel := context.WithCancel(ctx)
	q.cancel = cancel
	q.wg.Add(1)
	go func() {
		defer q.wg.Done()
		q.loop(runCtx)
	}()
	q.signal()
	return nil
}

// Stop cancels the dispatcher and waits for all active workers to finish.
func (q *Queue) Stop() {
	if q.cancel != nil {
		q.cancel()
	}
	q.wg.Wait()
}

func (q *Queue) signal() {
	select {
	case q.wakeCh <- struct{}{}:
	default:
	}
}

func (q *Queue) loop(ctx context.Context) {
	ticker := time.NewTicker(500 * time.Millisecond)
	defer ticker.Stop()

	for {
		if ctx.Err() != nil {
			return
		}
		if !q.paused.Load() {
			q.dispatchCycle(ctx)
		}

		select {
		case <-ctx.Done():
			return
		case <-q.wakeCh:
		case <-ticker.C:
		}
	}
}

func (q *Queue) dispatchCycle(ctx context.Context) {
	_ = q.promoteDeferred(ctx)

	for {
		if ctx.Err() != nil || q.paused.Load() {
			return
		}
		job, ok, err := q.claimNextJob(ctx)
		if err != nil {
			q.logger.Warn("claim job error", slog.String("error", err.Error()))
			return
		}
		if !ok {
			return
		}

		q.wg.Add(1)
		go func(j Job) {
			defer q.wg.Done()
			defer q.releaseSlot(j.JobType)
			q.runJob(ctx, j)
			q.signal()
		}(job)
	}
}

func (q *Queue) promoteDeferred(ctx context.Context) error {
	return database.RetryBusy(ctx, func() error {
		var queuedCount int
		if err := q.db.SQL.QueryRowContext(ctx, `SELECT COUNT(*) FROM jobs WHERE status = ?`, StatusQueued).Scan(&queuedCount); err != nil {
			return err
		}
		freeSlots := q.opts.MaxPending - queuedCount
		if freeSlots <= 0 {
			return nil
		}
		_, err := q.db.SQL.ExecContext(ctx, `
			UPDATE jobs SET status = ?
			WHERE id IN (
				SELECT id FROM jobs WHERE status = ? ORDER BY priority ASC, created_at ASC LIMIT ?
			)`,
			StatusQueued, StatusDeferred, freeSlots,
		)
		return err
	})
}

func (q *Queue) claimNextJob(ctx context.Context) (Job, bool, error) {
	q.activeMu.Lock()
	defer q.activeMu.Unlock()

	rows, err := q.db.SQL.QueryContext(ctx, `
		SELECT id, job_type, COALESCE(media_id, ''), status, priority, attempts, max_attempts, last_error_code, error_message, created_at
		FROM jobs
		WHERE status = ?
		ORDER BY priority ASC, created_at ASC
		LIMIT 25`, StatusQueued,
	)
	if err != nil {
		return Job{}, false, err
	}

	var candidate *Job
	for rows.Next() {
		var j Job
		var createdStr string
		if err := rows.Scan(&j.ID, &j.JobType, &j.MediaID, &j.Status, &j.Priority, &j.Attempts, &j.MaxAttempts, &j.LastErrorCode, &j.ErrorMessage, &createdStr); err != nil {
			_ = rows.Close()
			return Job{}, false, err
		}
		j.CreatedAt, _ = time.Parse(time.RFC3339Nano, createdStr)
		slot := slotKeyForType(j.JobType)
		if q.activeCount[slot] < q.concurrencyLimit(slot) {
			// On constrained 1-worker profiles, prevent ffprobe and ffmpeg from competing for CPU cores.
			if (slot == JobTypeProbe || slot == "ffmpeg") &&
				q.opts.ProbeConcurrency <= 1 &&
				q.opts.ThumbnailConcurrency <= 1 &&
				(q.activeCount[JobTypeProbe]+q.activeCount["ffmpeg"]) >= 1 {
				continue
			}
			candidate = &j
			break
		}
	}
	_ = rows.Close()
	if candidate == nil {
		return Job{}, false, nil
	}

	now := q.nowFunc()
	nowStr := now.Format(time.RFC3339Nano)
	var claimed bool
	err = database.RetryBusy(ctx, func() error {
		res, err := q.db.SQL.ExecContext(ctx, `
			UPDATE jobs
			SET status = ?, attempts = attempts + 1, started_at = ?
			WHERE id = ? AND status = ?`,
			StatusRunning, nowStr, candidate.ID, StatusQueued,
		)
		if err != nil {
			return err
		}
		n, _ := res.RowsAffected()
		claimed = n == 1
		return nil
	})
	if err != nil || !claimed {
		return Job{}, false, err
	}

	candidate.Status = StatusRunning
	candidate.Attempts++
	candidate.StartedAt = &now
	q.activeCount[slotKeyForType(candidate.JobType)]++
	return *candidate, true, nil
}

func (q *Queue) releaseSlot(jobType string) {
	q.activeMu.Lock()
	defer q.activeMu.Unlock()
	slot := slotKeyForType(jobType)
	if q.activeCount[slot] > 0 {
		q.activeCount[slot]--
	}
}

func (q *Queue) runJob(ctx context.Context, j Job) {
	q.handlersMu.RLock()
	h, ok := q.handlers[j.JobType]
	q.handlersMu.RUnlock()

	if !ok {
		q.finishJobFailure(ctx, j, MarkPermanent(fmt.Errorf("no handler for job_type %s", j.JobType), "missing_handler"))
		return
	}

	timeout := time.Duration(q.jobTimeoutNs.Load())
	if timeout <= 0 {
		timeout = 60 * time.Second
	}
	jobCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	if err := h(jobCtx, j); err != nil {
		if ctx.Err() != nil {
			// Process shutting down: revert to queued cleanly.
			_ = database.RetryBusy(context.Background(), func() error {
				_, uerr := q.db.SQL.Exec(
					`UPDATE jobs SET status = ?, attempts = CASE WHEN attempts > 0 THEN attempts - 1 ELSE 0 END WHERE id = ?`,
					StatusQueued, j.ID,
				)
				return uerr
			})
			return
		}
		q.finishJobFailure(ctx, j, err)
		return
	}

	nowStr := q.nowFunc().Format(time.RFC3339Nano)
	_ = database.RetryBusy(ctx, func() error {
		_, err := q.db.SQL.ExecContext(ctx, `
			UPDATE jobs SET status = ?, last_error_code = '', error_message = '', finished_at = ? WHERE id = ?`,
			StatusCompleted, nowStr, j.ID,
		)
		return err
	})
}

func (q *Queue) finishJobFailure(ctx context.Context, j Job, jobErr error) {
	code := "job_failed"
	permanent := false
	var perm *PermanentError
	if errors.As(jobErr, &perm) {
		permanent = true
		if perm.Code != "" {
			code = perm.Code
		}
	}

	errMsg := jobErr.Error()
	if len(errMsg) > 512 {
		errMsg = errMsg[:512]
	}
	nowStr := q.nowFunc().Format(time.RFC3339Nano)

	nextStatus := StatusQueued
	if permanent || j.Attempts >= j.MaxAttempts {
		nextStatus = StatusFailed
	}

	_ = database.RetryBusy(ctx, func() error {
		var finishedArg any
		if nextStatus == StatusFailed {
			finishedArg = nowStr
		}
		_, err := q.db.SQL.ExecContext(ctx, `
			UPDATE jobs
			SET status = ?, last_error_code = ?, error_message = ?, finished_at = ?
			WHERE id = ?`,
			nextStatus, code, errMsg, finishedArg, j.ID,
		)
		return err
	})
}

// RetryJob resets a failed job back to queued.
func (q *Queue) RetryJob(ctx context.Context, jobID string) (Job, error) {
	j, err := q.getJob(ctx, jobID)
	if err != nil {
		return Job{}, err
	}
	if j.Status != StatusFailed {
		return Job{}, fmt.Errorf("%w: job status is %s", ErrJobConflict, j.Status)
	}
	err = database.RetryBusy(ctx, func() error {
		_, err := q.db.SQL.ExecContext(ctx, `
			UPDATE jobs SET status = ?, attempts = 0, last_error_code = '', error_message = '', started_at = NULL, finished_at = NULL
			WHERE id = ? AND status = ?`,
			StatusQueued, jobID, StatusFailed,
		)
		return err
	})
	if err != nil {
		return Job{}, err
	}
	q.signal()
	return q.getJob(ctx, jobID)
}

// JobsPage holds offset-paginated background job records.
type JobsPage struct {
	Items      []Job `json:"items"`
	Page       int   `json:"page"`
	Limit      int   `json:"limit"`
	TotalItems int   `json:"total_items"`
	TotalPages int   `json:"total_pages"`
}

// ListJobsPage returns offset-paginated jobs filtered by optional status, newest first.
func (q *Queue) ListJobsPage(ctx context.Context, page, limit int, status string) (JobsPage, error) {
	if page < 1 {
		page = 1
	}
	if limit <= 0 {
		limit = 10
	}
	if limit > 100 {
		limit = 100
	}

	where := "1=1"
	var args []any
	if s := strings.TrimSpace(status); s != "" && s != "all" {
		where = "status = ?"
		args = append(args, s)
	}

	var totalItems int
	if err := q.db.SQL.QueryRowContext(ctx, "SELECT COUNT(*) FROM jobs WHERE "+where, args...).Scan(&totalItems); err != nil {
		return JobsPage{}, err
	}

	offset := (page - 1) * limit
	queryArgs := append(append([]any{}, args...), limit, offset)
	rows, err := q.db.SQL.QueryContext(ctx, `
		SELECT id, job_type, COALESCE(media_id, ''), status, priority, attempts, max_attempts, last_error_code, error_message, created_at, started_at, finished_at
		FROM jobs WHERE `+where+` ORDER BY created_at DESC LIMIT ? OFFSET ?`, queryArgs...,
	)
	if err != nil {
		return JobsPage{}, err
	}
	defer rows.Close()

	out := make([]Job, 0, limit)
	for rows.Next() {
		j, err := scanJobRow(rows)
		if err != nil {
			return JobsPage{}, err
		}
		out = append(out, j)
	}
	if err := rows.Err(); err != nil {
		return JobsPage{}, err
	}
	totalPages := 0
	if totalItems > 0 {
		totalPages = (totalItems + limit - 1) / limit
	}
	return JobsPage{
		Items:      out,
		Page:       page,
		Limit:      limit,
		TotalItems: totalItems,
		TotalPages: totalPages,
	}, nil
}

// ClearFinishedJobs deletes completed and failed job records from the queue history.
func (q *Queue) ClearFinishedJobs(ctx context.Context) (int64, error) {
	var affected int64
	err := database.RetryBusy(ctx, func() error {
		res, err := q.db.SQL.ExecContext(ctx, `DELETE FROM jobs WHERE status IN (?, ?)`, StatusCompleted, StatusFailed)
		if err != nil {
			return err
		}
		affected, err = res.RowsAffected()
		return err
	})
	return affected, err
}

// ListJobs returns recent jobs ordered newest first.
func (q *Queue) ListJobs(ctx context.Context, limit int) ([]Job, error) {
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	rows, err := q.db.SQL.QueryContext(ctx, `
		SELECT id, job_type, COALESCE(media_id, ''), status, priority, attempts, max_attempts, last_error_code, error_message, created_at, started_at, finished_at
		FROM jobs ORDER BY created_at DESC LIMIT ?`, limit,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]Job, 0)
	for rows.Next() {
		j, err := scanJobRow(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, j)
	}
	return out, rows.Err()
}

// Stats returns counts of jobs by status.
func (q *Queue) Stats(ctx context.Context) (Stats, error) {
	st := Stats{
		MaxPending: q.opts.MaxPending,
		Paused:     q.paused.Load(),
	}
	err := q.db.SQL.QueryRowContext(ctx, `
		SELECT
			COALESCE(SUM(CASE WHEN status = 'queued' THEN 1 ELSE 0 END), 0),
			COALESCE(SUM(CASE WHEN status = 'deferred' THEN 1 ELSE 0 END), 0),
			COALESCE(SUM(CASE WHEN status = 'running' THEN 1 ELSE 0 END), 0),
			COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END), 0)
		FROM jobs`,
	).Scan(&st.Queued, &st.Deferred, &st.Running, &st.Failed)
	return st, err
}

func (q *Queue) getJob(ctx context.Context, id string) (Job, error) {
	row := q.db.SQL.QueryRowContext(ctx, `
		SELECT id, job_type, COALESCE(media_id, ''), status, priority, attempts, max_attempts, last_error_code, error_message, created_at, started_at, finished_at
		FROM jobs WHERE id = ?`, id,
	)
	j, err := scanJobRow(row)
	if errors.Is(err, sql.ErrNoRows) {
		return Job{}, ErrJobNotFound
	}
	return j, err
}

type jobScanner interface {
	Scan(dest ...any) error
}

func scanJobRow(sc jobScanner) (Job, error) {
	var j Job
	var createdStr string
	var startedStr, finishedStr sql.NullString
	if err := sc.Scan(&j.ID, &j.JobType, &j.MediaID, &j.Status, &j.Priority, &j.Attempts, &j.MaxAttempts, &j.LastErrorCode, &j.ErrorMessage, &createdStr, &startedStr, &finishedStr); err != nil {
		return Job{}, err
	}
	j.CreatedAt, _ = time.Parse(time.RFC3339Nano, createdStr)
	if startedStr.Valid && startedStr.String != "" {
		t, _ := time.Parse(time.RFC3339Nano, startedStr.String)
		j.StartedAt = &t
	}
	if finishedStr.Valid && finishedStr.String != "" {
		t, _ := time.Parse(time.RFC3339Nano, finishedStr.String)
		j.FinishedAt = &t
	}
	return j, nil
}
