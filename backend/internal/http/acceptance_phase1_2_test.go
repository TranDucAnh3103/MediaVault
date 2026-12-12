package httpapi_test

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"mediavault/internal/auth"
	"mediavault/internal/config"
	"mediavault/internal/database"
	httpapi "mediavault/internal/http"
	"mediavault/internal/jobs"
	"mediavault/internal/media"
	"mediavault/internal/observability"
	"mediavault/internal/playback"
	"mediavault/internal/storage"
	"mediavault/internal/streaming"
	"mediavault/internal/upload"
)

type mutableDiskChecker struct {
	mu    sync.Mutex
	stats storage.DiskStats
	err   error
}

func (m *mutableDiskChecker) Stat(string) (storage.DiskStats, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.stats, m.err
}

func (m *mutableDiskChecker) Set(avail, total uint64) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.stats = storage.DiskStats{TotalBytes: total, AvailableBytes: avail}
}

type testHarness struct {
	cfg     config.Config
	db      *database.DB
	store   *storage.Manager
	authSvc *auth.Service
	upSvc   *upload.Service
	apiSrv  *httpapi.Server
	httpSrv *httptest.Server
	logBuf  *bytes.Buffer
	disk    *mutableDiskChecker
}

func newHarness(t *testing.T, customCfg func(*config.Config)) *testHarness {
	t.Helper()
	root := t.TempDir()
	cfg, err := config.LoadFromEnv(func(k string) string {
		if k == "MEDIAVAULT_DATA_ROOT" {
			return root
		}
		return ""
	})
	if err != nil {
		t.Fatalf("LoadFromEnv: %v", err)
	}
	if customCfg != nil {
		customCfg(&cfg)
	}

	var logBuf bytes.Buffer
	logger := observability.NewLogger(&logBuf, slog.LevelDebug)

	disk := &mutableDiskChecker{
		stats: storage.DiskStats{
			TotalBytes:     500 << 30,
			AvailableBytes: 400 << 30,
		},
	}

	store, err := storage.NewManager(storage.Options{
		DataRoot:       cfg.DataRoot,
		LibraryDir:     cfg.LibraryDir,
		StagingDir:     cfg.StagingDir,
		ThumbnailsDir:  cfg.ThumbnailsDir,
		BackupsDir:     cfg.BackupsDir,
		MinFreePercent: cfg.MinFreePercent,
		MinFreeBytes:   cfg.MinFreeBytes,
		QuotaBytes:     cfg.StorageQuotaBytes,
		DiskChecker:    disk,
	})
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}
	if err := store.Init(); err != nil {
		t.Fatalf("store.Init: %v", err)
	}

	ctx := context.Background()
	db, err := database.Open(ctx, cfg.DBPath, cfg.SQLiteJournalMode)
	if err != nil {
		t.Fatalf("database.Open: %v", err)
	}
	if _, err := db.Migrate(ctx); err != nil {
		_ = db.Close()
		t.Fatalf("database.Migrate: %v", err)
	}

	authSvc := auth.NewService(db, cfg.SessionTTL)
	mediaRepo := media.NewRepository(db)
	jobQueue := jobs.NewQueue(db, jobs.Options{
		MaxPending:           cfg.JobQueueMaxPending,
		ProbeConcurrency:     cfg.ProbeConcurrency,
		ThumbnailConcurrency: cfg.ThumbnailConcurrency,
		ScanConcurrency:      1,
		JobTimeout:           cfg.JobTimeout,
	}, logger)
	upSvc := upload.NewService(db, store, upload.Options{
		ChunkSize:     cfg.UploadChunkSize,
		MaxFileSize:   cfg.UploadMaxFileSize,
		MaxConcurrent: cfg.UploadMaxConcurrent,
		SessionTTL:    cfg.UploadSessionTTL,
		FsyncMode:     cfg.UploadFsyncMode,
	}, logger)

	playbackSvc := playback.NewService(db, store, mediaRepo, cfg.CompletionThresholdPct)
	streamDeliverer := streaming.NewDeliverer(cfg.StreamDeliveryMode, cfg.NginxInternalPrefix, store, jobQueue.AddActivePlayback)

	apiSrv := httpapi.NewServer(httpapi.Deps{
		Config:   cfg,
		DB:       db,
		Storage:  store,
		Auth:     authSvc,
		Upload:   upSvc,
		Media:    mediaRepo,
		Jobs:     jobQueue,
		Playback: playbackSvc,
		Stream:   streamDeliverer,
		Logger:   logger,
	})
	ts := httptest.NewServer(apiSrv.Handler())

	t.Cleanup(func() {
		ts.Close()
		_ = db.Close()
	})

	return &testHarness{
		cfg:     cfg,
		db:      db,
		store:   store,
		authSvc: authSvc,
		upSvc:   upSvc,
		apiSrv:  apiSrv,
		httpSrv: ts,
		logBuf:  &logBuf,
		disk:    disk,
	}
}

func newCookieClient(t *testing.T) *http.Client {
	t.Helper()
	jar, err := cookiejar.New(nil)
	if err != nil {
		t.Fatal(err)
	}
	return &http.Client{Jar: jar, Timeout: 2 * time.Minute}
}

func bootstrapAndLogin(t *testing.T, h *testHarness, client *http.Client, password string) {
	t.Helper()
	resp, err := client.Post(h.httpSrv.URL+"/api/v1/auth/bootstrap", "application/json", strings.NewReader(fmt.Sprintf(`{"password":%q}`, password)))
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("bootstrap status = %d, want 201", resp.StatusCode)
	}

	resp, err = client.Post(h.httpSrv.URL+"/api/v1/auth/login", "application/json", strings.NewReader(fmt.Sprintf(`{"password":%q}`, password)))
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("login status = %d, want 200", resp.StatusCode)
	}
}

func TestAC01_01_CleanStartup(t *testing.T) {
	h := newHarness(t, nil)

	resp, err := http.Get(h.httpSrv.URL + "/api/v1/health/live")
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("health/live = %d, want 200", resp.StatusCode)
	}

	resp, err = http.Get(h.httpSrv.URL + "/api/v1/health/ready")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("health/ready = %d, want 200", resp.StatusCode)
	}
	var ready map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&ready); err != nil {
		t.Fatal(err)
	}
	if ready["status"] != "ready" {
		t.Fatalf("unexpected ready payload: %+v", ready)
	}

	// Migrations ran once and are idempotent.
	ver, err := h.db.Migrate(context.Background())
	if err != nil || ver != 4 {
		t.Fatalf("expected migration version 4, got %d (err=%v)", ver, err)
	}
}

func TestAC01_02_InvalidConfiguration(t *testing.T) {
	if _, err := config.LoadFromEnv(func(string) string { return "" }); err == nil {
		t.Fatal("expected missing MEDIAVAULT_DATA_ROOT to fail")
	}

	tmp := t.TempDir()
	filePath := filepath.Join(tmp, "file")
	if err := os.WriteFile(filePath, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := config.LoadFromEnv(func(k string) string {
		if k == "MEDIAVAULT_DATA_ROOT" {
			return filePath
		}
		return ""
	}); err == nil {
		t.Fatal("expected regular file MEDIAVAULT_DATA_ROOT to fail")
	}
}

func TestAC01_03_SQLiteRuntimeVersion(t *testing.T) {
	h := newHarness(t, nil)
	t.Logf("Verified SQLite runtime version=%s journal_mode=%s", h.db.RuntimeVersion, h.db.JournalMode)
	ok, err := database.SupportsSafeWAL(h.db.RuntimeVersion)
	if err != nil || !ok {
		t.Fatalf("runtime SQLite version %s failed >= 3.51.3 WAL gate (err=%v)", h.db.RuntimeVersion, err)
	}
	if h.db.JournalMode != "WAL" {
		t.Fatalf("expected WAL journal mode, got %q", h.db.JournalMode)
	}

	if okOld, err := database.SupportsSafeWAL("3.51.2"); err != nil || okOld {
		t.Fatalf("expected 3.51.2 to be rejected for WAL, got ok=%v err=%v", okOld, err)
	}
}

func TestAC01_04_BootstrapOwner(t *testing.T) {
	h := newHarness(t, nil)
	const pw = "correct-horse-battery-staple"

	resp, err := http.Post(h.httpSrv.URL+"/api/v1/auth/bootstrap", "application/json", strings.NewReader(fmt.Sprintf(`{"password":%q}`, pw)))
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("first bootstrap status = %d, want 201", resp.StatusCode)
	}

	resp, err = http.Post(h.httpSrv.URL+"/api/v1/auth/bootstrap", "application/json", strings.NewReader(`{"password":"another-long-password"}`))
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusConflict {
		t.Fatalf("second bootstrap status = %d, want 409", resp.StatusCode)
	}

	for _, path := range []string{"/api/v1/auth/register", "/api/v1/auth/signup"} {
		resp, err := http.Post(h.httpSrv.URL+path, "application/json", strings.NewReader(`{}`))
		if err != nil {
			t.Fatal(err)
		}
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusNotFound {
			t.Fatalf("expected 404 for %s, got %d", path, resp.StatusCode)
		}
	}
}

func TestAC01_05_SessionSecurity(t *testing.T) {
	h := newHarness(t, nil)
	const pw = "correct-horse-battery-staple"
	client := newCookieClient(t)

	resp, err := client.Post(h.httpSrv.URL+"/api/v1/auth/bootstrap", "application/json", strings.NewReader(fmt.Sprintf(`{"password":%q}`, pw)))
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()

	req, _ := http.NewRequest(http.MethodPost, h.httpSrv.URL+"/api/v1/auth/login", strings.NewReader(fmt.Sprintf(`{"password":%q}`, pw)))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Forwarded-Proto", "https")

	resp, err = client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("login status = %d, want 200", resp.StatusCode)
	}

	cookies := resp.Cookies()
	if len(cookies) == 0 {
		t.Fatal("expected session cookie on login")
	}
	sc := cookies[0]
	if sc.Name != auth.SessionCookieName || !sc.HttpOnly || !sc.Secure || sc.SameSite != http.SameSiteLaxMode {
		t.Fatalf("unexpected cookie attributes: name=%s httpOnly=%v secure=%v sameSite=%v", sc.Name, sc.HttpOnly, sc.Secure, sc.SameSite)
	}
	t.Logf("Cookie verified (value redacted): name=%s HttpOnly=%v Secure=%v SameSite=Lax Path=%s MaxAge=%d",
		sc.Name, sc.HttpOnly, sc.Secure, sc.Path, sc.MaxAge)

	// Logout invalidates the session.
	resp, err = client.Post(h.httpSrv.URL+"/api/v1/auth/logout", "application/json", nil)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusNoContent {
		t.Fatalf("logout status = %d, want 204", resp.StatusCode)
	}

	// Replay old cookie manually.
	replayReq, _ := http.NewRequest(http.MethodGet, h.httpSrv.URL+"/api/v1/auth/session", nil)
	replayReq.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: sc.Value})
	resp, err = http.DefaultClient.Do(replayReq)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("replayed old cookie status = %d, want 401", resp.StatusCode)
	}
}

func TestAC01_06_LoginThrottling(t *testing.T) {
	h := newHarness(t, func(c *config.Config) {
		c.LoginRateMax = 3
		c.LoginRateWindow = 5 * time.Minute
	})
	const validPW = "correct-horse-battery-staple"
	const badPW = "wrong-secret-password-attempt"

	resp, err := http.Post(h.httpSrv.URL+"/api/v1/auth/bootstrap", "application/json", strings.NewReader(fmt.Sprintf(`{"password":%q}`, validPW)))
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()

	for i := 0; i < 3; i++ {
		r, err := http.Post(h.httpSrv.URL+"/api/v1/auth/login", "application/json", strings.NewReader(fmt.Sprintf(`{"password":%q}`, badPW)))
		if err != nil {
			t.Fatal(err)
		}
		_ = r.Body.Close()
		if r.StatusCode != http.StatusUnauthorized {
			t.Fatalf("bad login %d status = %d, want 401", i, r.StatusCode)
		}
	}

	r, err := http.Post(h.httpSrv.URL+"/api/v1/auth/login", "application/json", strings.NewReader(fmt.Sprintf(`{"password":%q}`, badPW)))
	if err != nil {
		t.Fatal(err)
	}
	_ = r.Body.Close()
	if r.StatusCode != http.StatusTooManyRequests {
		t.Fatalf("4th bad login status = %d, want 429", r.StatusCode)
	}

	logs := h.logBuf.String()
	for _, sensitive := range []string{validPW, badPW} {
		if strings.Contains(logs, sensitive) {
			t.Fatalf("logs leaked password %q", sensitive)
		}
	}
}

func TestAC02_01_NormalUpload(t *testing.T) {
	fixturePath := filepath.Join("..", "..", "..", "tests", "fixtures", "sample_h264_aac.mp4")
	raw, err := os.ReadFile(fixturePath)
	if err != nil {
		t.Fatalf("read fixture %q: %v", fixturePath, err)
	}
	sum := sha256.Sum256(raw)
	sumHex := hex.EncodeToString(sum[:])

	h := newHarness(t, nil)
	client := newCookieClient(t)
	bootstrapAndLogin(t, h, client, "correct-horse-battery-staple")

	sess := createUploadHTTP(t, client, h.httpSrv.URL, map[string]any{
		"original_filename": "sample_h264_aac.mp4",
		"expected_size":     len(raw),
		"checksum_sha256":   sumHex,
	})

	mid := len(raw) / 2
	patchChunkHTTP(t, client, h.httpSrv.URL, sess.ID, 0, raw[:mid], http.StatusOK)
	patchChunkHTTP(t, client, h.httpSrv.URL, sess.ID, int64(mid), raw[mid:], http.StatusOK)
	res := completeUploadHTTP(t, client, h.httpSrv.URL, sess.ID, "")

	if res.SHA256 != sumHex || res.SizeBytes != int64(len(raw)) || res.Container != "mp4" {
		t.Fatalf("unexpected upload result: %+v", res)
	}

	var storageKey string
	if err := h.db.SQL.QueryRow(`SELECT storage_key FROM media WHERE id = ?`, res.MediaID).Scan(&storageKey); err != nil {
		t.Fatal(err)
	}
	finalizedFile, err := h.store.OpenLibraryForRead(storageKey)
	if err != nil {
		t.Fatal(err)
	}
	defer finalizedFile.Close()
	gotBytes, err := io.ReadAll(finalizedFile)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(gotBytes, raw) {
		t.Fatal("finalized library bytes do not match source fixture")
	}
}

type patternReader struct {
	remaining int64
	chunk     []byte
}

func (p *patternReader) Read(dst []byte) (int, error) {
	if p.remaining <= 0 {
		return 0, io.EOF
	}
	toRead := len(dst)
	if int64(toRead) > p.remaining {
		toRead = int(p.remaining)
	}
	n := 0
	for n < toRead {
		copied := copy(dst[n:toRead], p.chunk)
		n += copied
	}
	p.remaining -= int64(n)
	return n, nil
}

func TestAC02_02_LargeUploadMemoryBoundedness(t *testing.T) {
	sizes := []struct {
		name string
		size int64
	}{
		{"500MB", 500 * 1024 * 1024},
	}
	if os.Getenv("MEDIAVAULT_LARGE_UPLOAD_TEST") == "1" {
		sizes = append(sizes,
			struct {
				name string
				size int64
			}{"2GB", 2 * 1024 * 1024 * 1024},
			struct {
				name string
				size int64
			}{"5GB", 5 * 1024 * 1024 * 1024},
		)
	}

	for _, tc := range sizes {
		t.Run(tc.name, func(t *testing.T) {
			h := newHarness(t, func(c *config.Config) {
				c.UploadChunkSize = 8 * 1024 * 1024
				c.UploadMaxFileSize = 10 * 1024 * 1024 * 1024
				c.UploadFsyncMode = "none"
			})
			client := newCookieClient(t)
			bootstrapAndLogin(t, h, client, "correct-horse-battery-staple")

			sess := createUploadHTTP(t, client, h.httpSrv.URL, map[string]any{
				"original_filename": tc.name + ".mp4",
				"expected_size":     tc.size,
			})

			runtime.GC()
			var before runtime.MemStats
			runtime.ReadMemStats(&before)
			var peakHeapAlloc uint64

			pattern := bytes.Repeat([]byte("MV-STREAM-"), 4096)
			var offset int64
			const chunkTarget = 8 * 1024 * 1024
			for offset < tc.size {
				partLen := int64(chunkTarget)
				if tc.size-offset < partLen {
					partLen = tc.size - offset
				}
				pr := &patternReader{remaining: partLen, chunk: pattern}
				req, err := http.NewRequest(http.MethodPatch, h.httpSrv.URL+"/api/v1/uploads/"+sess.ID, pr)
				if err != nil {
					t.Fatal(err)
				}
				req.ContentLength = partLen
				req.Header.Set("Upload-Offset", strconv.FormatInt(offset, 10))
				resp, err := client.Do(req)
				if err != nil {
					t.Fatalf("patch at offset %d failed: %v", offset, err)
				}
				_ = resp.Body.Close()
				if resp.StatusCode != http.StatusOK {
					t.Fatalf("patch at offset %d status = %d", offset, resp.StatusCode)
				}
				offset += partLen

				var cur runtime.MemStats
				runtime.ReadMemStats(&cur)
				if cur.HeapAlloc > peakHeapAlloc {
					peakHeapAlloc = cur.HeapAlloc
				}
			}

			res := completeUploadHTTP(t, client, h.httpSrv.URL, sess.ID, "")
			if res.SizeBytes != tc.size {
				t.Fatalf("expected finalized size %d, got %d", tc.size, res.SizeBytes)
			}

			runtime.GC()
			var after runtime.MemStats
			runtime.ReadMemStats(&after)

			t.Logf("%s upload bounded memory: beforeHeap=%.2f MiB peakHeapAlloc=%.2f MiB afterHeap=%.2f MiB",
				tc.name,
				float64(before.HeapAlloc)/(1024*1024),
				float64(peakHeapAlloc)/(1024*1024),
				float64(after.HeapAlloc)/(1024*1024),
			)
			// Bounded buffers mean peak live Go heap stays well under 128 MiB even for 5 GB uploads.
			if peakHeapAlloc > 128*1024*1024 {
				t.Fatalf("peak HeapAlloc (%d bytes) exceeded 128 MiB bound", peakHeapAlloc)
			}
		})
	}
}

type failingReader struct {
	data  []byte
	pos   int
	limit int
}

func (f *failingReader) Read(p []byte) (int, error) {
	if f.pos >= f.limit {
		return 0, errors.New("simulated TCP connection reset")
	}
	n := copy(p, f.data[f.pos:f.limit])
	f.pos += n
	return n, nil
}

func TestAC02_03_ResumeAfterNetworkLoss(t *testing.T) {
	h := newHarness(t, nil)
	client := newCookieClient(t)
	bootstrapAndLogin(t, h, client, "correct-horse-battery-staple")

	payload := bytes.Repeat([]byte("RESUME-CHUNK-DATA-"), 2048)
	sum := sha256.Sum256(payload)
	sumHex := hex.EncodeToString(sum[:])

	sess := createUploadHTTP(t, client, h.httpSrv.URL, map[string]any{
		"original_filename": "resume.mp4",
		"expected_size":     len(payload),
		"checksum_sha256":   sumHex,
	})

	// First chunk succeeds.
	c1 := len(payload) / 3
	patchChunkHTTP(t, client, h.httpSrv.URL, sess.ID, 0, payload[:c1], http.StatusOK)

	// Second chunk drops mid-stream via failingReader.
	req, _ := http.NewRequest(http.MethodPatch, h.httpSrv.URL+"/api/v1/uploads/"+sess.ID, &failingReader{
		data:  payload[c1:],
		limit: len(payload[c1:]) / 2,
	})
	req.ContentLength = int64(len(payload) - c1)
	req.Header.Set("Upload-Offset", strconv.Itoa(c1))
	if resp, err := client.Do(req); err == nil {
		_ = resp.Body.Close()
		if resp.StatusCode == http.StatusOK {
			t.Fatal("expected interrupted chunk not to return 200")
		}
	}

	// Query session to get server's safe offset.
	resp, err := client.Get(h.httpSrv.URL + "/api/v1/uploads/" + sess.ID)
	if err != nil {
		t.Fatal(err)
	}
	var resumed upload.Session
	_ = json.NewDecoder(resp.Body).Decode(&resumed)
	_ = resp.Body.Close()
	if resumed.ReceivedOffset != int64(c1) {
		t.Fatalf("expected offset %d after network drop, got %d", c1, resumed.ReceivedOffset)
	}

	// Resume remaining bytes from returned offset.
	patchChunkHTTP(t, client, h.httpSrv.URL, sess.ID, resumed.ReceivedOffset, payload[resumed.ReceivedOffset:], http.StatusOK)
	res := completeUploadHTTP(t, client, h.httpSrv.URL, sess.ID, "")
	if res.SHA256 != sumHex {
		t.Fatalf("checksum mismatch after resume: got %s want %s", res.SHA256, sumHex)
	}
}

func TestAC02_04_OffsetConflict(t *testing.T) {
	h := newHarness(t, nil)
	client := newCookieClient(t)
	bootstrapAndLogin(t, h, client, "correct-horse-battery-staple")

	payload := []byte("0123456789abcdef")
	sess := createUploadHTTP(t, client, h.httpSrv.URL, map[string]any{
		"original_filename": "conflict.mp4",
		"expected_size":     len(payload),
	})
	patchChunkHTTP(t, client, h.httpSrv.URL, sess.ID, 0, payload[:4], http.StatusOK)

	// Send wrong offset 8 instead of 4.
	req, _ := http.NewRequest(http.MethodPatch, h.httpSrv.URL+"/api/v1/uploads/"+sess.ID, bytes.NewReader(payload[8:]))
	req.Header.Set("Upload-Offset", "8")
	resp, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusConflict {
		t.Fatalf("expected 409, got %d", resp.StatusCode)
	}
	if resp.Header.Get("Upload-Offset") != "4" {
		t.Fatalf("expected Upload-Offset=4 header, got %q", resp.Header.Get("Upload-Offset"))
	}

	// Complete cleanly after sending right offset.
	patchChunkHTTP(t, client, h.httpSrv.URL, sess.ID, 4, payload[4:], http.StatusOK)
	res := completeUploadHTTP(t, client, h.httpSrv.URL, sess.ID, "")
	if res.SizeBytes != int64(len(payload)) {
		t.Fatalf("expected size %d, got %d", len(payload), res.SizeBytes)
	}
}

func TestAC02_05_DiskFull(t *testing.T) {
	h := newHarness(t, nil)
	client := newCookieClient(t)
	bootstrapAndLogin(t, h, client, "correct-horse-battery-staple")

	// Simulate low disk space below safety reserve.
	h.disk.Set(100<<20, 500<<30)

	resp, err := client.Post(h.httpSrv.URL+"/api/v1/uploads", "application/json", strings.NewReader(`{"original_filename":"big.mp4","expected_size":1048576}`))
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusInsufficientStorage {
		t.Fatalf("expected 507 on disk full create, got %d", resp.StatusCode)
	}

	// Ensure health/live remains healthy while uploads are refused.
	liveResp, err := http.Get(h.httpSrv.URL + "/api/v1/health/live")
	if err != nil {
		t.Fatal(err)
	}
	_ = liveResp.Body.Close()
	if liveResp.StatusCode != http.StatusOK {
		t.Fatalf("expected health/live 200, got %d", liveResp.StatusCode)
	}

	// Also test disk full mid-upload before second chunk.
	h.disk.Set(400<<30, 500<<30)
	sess := createUploadHTTP(t, client, h.httpSrv.URL, map[string]any{
		"original_filename": "midfull.mp4",
		"expected_size":     1024,
	})
	patchChunkHTTP(t, client, h.httpSrv.URL, sess.ID, 0, bytes.Repeat([]byte("a"), 512), http.StatusOK)

	h.disk.Set(100<<20, 500<<30)
	patchChunkHTTP(t, client, h.httpSrv.URL, sess.ID, 512, bytes.Repeat([]byte("b"), 512), http.StatusInsufficientStorage)

	var mediaCount int
	if err := h.db.SQL.QueryRow(`SELECT COUNT(*) FROM media`).Scan(&mediaCount); err != nil || mediaCount != 0 {
		t.Fatalf("expected 0 media rows on disk full, got %d (err=%v)", mediaCount, err)
	}
}

func TestAC02_06_CrashDuringUpload(t *testing.T) {
	h := newHarness(t, nil)
	client := newCookieClient(t)
	bootstrapAndLogin(t, h, client, "correct-horse-battery-staple")

	payload := bytes.Repeat([]byte("CRASH-SAFE-"), 100)
	sum := sha256.Sum256(payload)
	sumHex := hex.EncodeToString(sum[:])

	sess := createUploadHTTP(t, client, h.httpSrv.URL, map[string]any{
		"original_filename": "crash.mp4",
		"expected_size":     len(payload),
		"checksum_sha256":   sumHex,
	})
	half := len(payload) / 2
	patchChunkHTTP(t, client, h.httpSrv.URL, sess.ID, 0, payload[:half], http.StatusOK)

	// Simulate partial uncommitted bytes written right before SIGKILL.
	loaded, err := h.upSvc.GetSession(context.Background(), sess.ID)
	if err != nil {
		t.Fatal(err)
	}
	f, err := h.store.OpenStagingForWrite(loaded.StagingKey)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = f.Seek(0, io.SeekEnd)
	_, _ = f.WriteString("DIRTY_TAIL")
	_ = f.Close()

	// Reconcile as on server restart.
	rep, err := h.upSvc.Reconcile(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if rep.TruncatedStaging != 1 {
		t.Fatalf("expected TruncatedStaging=1, got %+v", rep)
	}

	patchChunkHTTP(t, client, h.httpSrv.URL, sess.ID, int64(half), payload[half:], http.StatusOK)
	res := completeUploadHTTP(t, client, h.httpSrv.URL, sess.ID, "")
	if res.SHA256 != sumHex {
		t.Fatalf("checksum mismatch after crash recovery: got %s want %s", res.SHA256, sumHex)
	}
}

func TestAC02_07_CrashBetweenRenameAndDBCommit(t *testing.T) {
	h := newHarness(t, nil)
	client := newCookieClient(t)
	bootstrapAndLogin(t, h, client, "correct-horse-battery-staple")

	payload := []byte("ftypisom-atomic-rename-boundary")
	sess := createUploadHTTP(t, client, h.httpSrv.URL, map[string]any{
		"original_filename": "atomic.mp4",
		"expected_size":     len(payload),
	})
	patchChunkHTTP(t, client, h.httpSrv.URL, sess.ID, 0, payload, http.StatusOK)

	h.upSvc.SetAfterRenameHookForTest(func() error {
		return errors.New("simulated crash between rename and DB commit")
	})

	resp, err := client.Post(h.httpSrv.URL+"/api/v1/uploads/"+sess.ID+"/complete", "application/json", strings.NewReader(`{}`))
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusInternalServerError {
		t.Fatalf("expected 500 during injected boundary crash, got %d", resp.StatusCode)
	}

	h.upSvc.SetAfterRenameHookForTest(nil)
	rep, err := h.upSvc.Reconcile(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if rep.FinalizedRecovered != 1 {
		t.Fatalf("expected FinalizedRecovered=1, got %+v", rep)
	}

	// Idempotent complete call after restart returns repaired media record.
	res := completeUploadHTTP(t, client, h.httpSrv.URL, sess.ID, "")
	if !res.AlreadyCompleted || res.SizeBytes != int64(len(payload)) {
		t.Fatalf("expected reconciled completed media, got %+v", res)
	}
}

func TestAC02_08_DuplicateFilename(t *testing.T) {
	h := newHarness(t, nil)
	client := newCookieClient(t)
	bootstrapAndLogin(t, h, client, "correct-horse-battery-staple")

	p1 := []byte("ftypisom-first-file")
	p2 := []byte("ftypisom-second-different-file")

	s1 := createUploadHTTP(t, client, h.httpSrv.URL, map[string]any{"original_filename": "vacation.mp4", "expected_size": len(p1)})
	patchChunkHTTP(t, client, h.httpSrv.URL, s1.ID, 0, p1, http.StatusOK)
	r1 := completeUploadHTTP(t, client, h.httpSrv.URL, s1.ID, "")

	s2 := createUploadHTTP(t, client, h.httpSrv.URL, map[string]any{"original_filename": "vacation.mp4", "expected_size": len(p2)})
	patchChunkHTTP(t, client, h.httpSrv.URL, s2.ID, 0, p2, http.StatusOK)
	r2 := completeUploadHTTP(t, client, h.httpSrv.URL, s2.ID, "")

	var key1, key2 string
	_ = h.db.SQL.QueryRow(`SELECT storage_key FROM media WHERE id = ?`, r1.MediaID).Scan(&key1)
	_ = h.db.SQL.QueryRow(`SELECT storage_key FROM media WHERE id = ?`, r2.MediaID).Scan(&key2)
	if key1 == "" || key2 == "" || key1 == key2 {
		t.Fatalf("expected distinct non-empty storage keys, got %q and %q", key1, key2)
	}
}

func TestAC02_09_PathTraversal(t *testing.T) {
	h := newHarness(t, nil)
	client := newCookieClient(t)
	bootstrapAndLogin(t, h, client, "correct-horse-battery-staple")

	evilNames := []string{
		"../../etc/passwd",
		"..\\..\\Windows\\win.ini",
		"/etc/shadow",
		"%2e%2e%2fescape.mp4",
		"bad\x00name.mp4",
	}
	for _, name := range evilNames {
		payload := []byte("ftypisom-safe-payload")
		sess := createUploadHTTP(t, client, h.httpSrv.URL, map[string]any{
			"original_filename": name,
			"expected_size":     len(payload),
		})
		patchChunkHTTP(t, client, h.httpSrv.URL, sess.ID, 0, payload, http.StatusOK)
		res := completeUploadHTTP(t, client, h.httpSrv.URL, sess.ID, "")

		var storageKey string
		if err := h.db.SQL.QueryRow(`SELECT storage_key FROM media WHERE id = ?`, res.MediaID).Scan(&storageKey); err != nil {
			t.Fatal(err)
		}
		abs, err := h.store.ResolveLibraryPath(storageKey)
		if err != nil {
			t.Fatalf("unexpected invalid storage key %q: %v", storageKey, err)
		}
		rel, err := filepath.Rel(h.store.LibraryDir, abs)
		if err != nil || strings.HasPrefix(rel, "..") {
			t.Fatalf("storage key escaped library root: %q -> %q", storageKey, abs)
		}
	}

	// Attempt path traversal in upload ID route parameter.
	for _, badID := range []string{"..%2f..%2fetc%2fpasswd", "nonexistent-id"} {
		resp, err := client.Get(h.httpSrv.URL + "/api/v1/uploads/" + badID)
		if err != nil {
			t.Fatal(err)
		}
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusNotFound && resp.StatusCode != http.StatusBadRequest {
			t.Fatalf("expected 404/400 for bad upload ID %q, got %d", badID, resp.StatusCode)
		}
	}
}

func TestHTTP_SecurityBoundaries(t *testing.T) {
	h := newHarness(t, nil)

	// Unauthenticated upload request must return 401.
	resp, err := http.Post(h.httpSrv.URL+"/api/v1/uploads", "application/json", strings.NewReader(`{"original_filename":"a.mp4","expected_size":10}`))
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 without session, got %d", resp.StatusCode)
	}

	// Cross-origin POST must return 403.
	req, _ := http.NewRequest(http.MethodPost, h.httpSrv.URL+"/api/v1/auth/login", strings.NewReader(`{"password":"whatever-long-password"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", "https://evil.example.com")
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for cross-origin POST, got %d", resp.StatusCode)
	}
}

func createUploadHTTP(t *testing.T, client *http.Client, baseURL string, body map[string]any) upload.Session {
	t.Helper()
	b, _ := json.Marshal(body)
	resp, err := client.Post(baseURL+"/api/v1/uploads", "application/json", bytes.NewReader(b))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusCreated {
		raw, _ := io.ReadAll(resp.Body)
		t.Fatalf("create upload status = %d, body = %s", resp.StatusCode, string(raw))
	}
	var sess upload.Session
	if err := json.NewDecoder(resp.Body).Decode(&sess); err != nil {
		t.Fatal(err)
	}
	return sess
}

func patchChunkHTTP(t *testing.T, client *http.Client, baseURL, id string, offset int64, chunk []byte, wantStatus int) {
	t.Helper()
	req, err := http.NewRequest(http.MethodPatch, baseURL+"/api/v1/uploads/"+id, bytes.NewReader(chunk))
	if err != nil {
		t.Fatal(err)
	}
	req.ContentLength = int64(len(chunk))
	req.Header.Set("Upload-Offset", strconv.FormatInt(offset, 10))
	resp, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != wantStatus {
		raw, _ := io.ReadAll(resp.Body)
		t.Fatalf("patch upload status = %d (want %d), body = %s", resp.StatusCode, wantStatus, string(raw))
	}
}

func completeUploadHTTP(t *testing.T, client *http.Client, baseURL, id, checksum string) upload.CompleteResult {
	t.Helper()
	payload := `{}`
	if checksum != "" {
		payload = fmt.Sprintf(`{"checksum_sha256":%q}`, checksum)
	}
	resp, err := client.Post(baseURL+"/api/v1/uploads/"+id+"/complete", "application/json", strings.NewReader(payload))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		raw, _ := io.ReadAll(resp.Body)
		t.Fatalf("complete upload status = %d, body = %s", resp.StatusCode, string(raw))
	}
	var res upload.CompleteResult
	if err := json.NewDecoder(resp.Body).Decode(&res); err != nil {
		t.Fatal(err)
	}
	return res
}
