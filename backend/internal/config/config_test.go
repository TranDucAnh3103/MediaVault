package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestLoadFromEnv_ValidDefaults(t *testing.T) {
	root := t.TempDir()
	env := map[string]string{
		"MEDIAVAULT_DATA_ROOT": root,
	}

	cfg, err := LoadFromEnv(func(k string) string { return env[k] })
	if err != nil {
		t.Fatalf("expected valid config, got error: %v", err)
	}

	if cfg.ListenAddr != DefaultListenAddr {
		t.Fatalf("expected listen addr %q, got %q", DefaultListenAddr, cfg.ListenAddr)
	}
	if cfg.DBPath != filepath.Join(root, "database", "mediavault.db") {
		t.Fatalf("unexpected DBPath: %q", cfg.DBPath)
	}
	if cfg.SQLiteJournalMode != "WAL" {
		t.Fatalf("expected WAL journal mode, got %q", cfg.SQLiteJournalMode)
	}
	if cfg.UploadChunkSize != DefaultUploadChunkSize {
		t.Fatalf("expected chunk size %d, got %d", DefaultUploadChunkSize, cfg.UploadChunkSize)
	}
}

func TestLoadFromEnv_RejectsMissingDataRoot(t *testing.T) {
	_, err := LoadFromEnv(func(string) string { return "" })
	if err == nil {
		t.Fatal("expected error when MEDIAVAULT_DATA_ROOT is missing")
	}
	if !strings.Contains(err.Error(), "MEDIAVAULT_DATA_ROOT") {
		t.Fatalf("expected actionable message mentioning MEDIAVAULT_DATA_ROOT, got: %v", err)
	}
}

func TestLoadFromEnv_RejectsRelativeOrInvalidPaths(t *testing.T) {
	root := t.TempDir()
	regularFile := filepath.Join(root, "not-a-dir")
	if err := os.WriteFile(regularFile, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}

	cases := []struct {
		name string
		env  map[string]string
	}{
		{
			name: "relative data root",
			env:  map[string]string{"MEDIAVAULT_DATA_ROOT": "relative/path"},
		},
		{
			name: "data root is regular file",
			env:  map[string]string{"MEDIAVAULT_DATA_ROOT": regularFile},
		},
		{
			name: "nonexistent parent of data root",
			env:  map[string]string{"MEDIAVAULT_DATA_ROOT": filepath.Join(root, "missing-parent", "mediavault")},
		},
		{
			name: "db path is existing directory",
			env: map[string]string{
				"MEDIAVAULT_DATA_ROOT": root,
				"MEDIAVAULT_DB_PATH":   root,
			},
		},
		{
			name: "db path under nonexistent tree",
			env: map[string]string{
				"MEDIAVAULT_DATA_ROOT": root,
				"MEDIAVAULT_DB_PATH":   filepath.Join(root, "a", "b", "c", "mv.db"),
			},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := LoadFromEnv(func(k string) string { return tc.env[k] }); err == nil {
				t.Fatalf("expected error for case %q", tc.name)
			}
		})
	}
}

func TestLoadFromEnv_RejectsInvalidEnumAndBounds(t *testing.T) {
	root := t.TempDir()
	cases := []struct {
		name string
		key  string
		val  string
	}{
		{"journal mode", "MEDIAVAULT_SQLITE_JOURNAL_MODE", "MEMORY"},
		{"cookie secure", "MEDIAVAULT_COOKIE_SECURE", "always"},
		{"fsync mode", "MEDIAVAULT_UPLOAD_FSYNC_MODE", "every64k"},
		{"chunk too small", "MEDIAVAULT_UPLOAD_CHUNK_SIZE", "1024"},
		{"max file nonpositive", "MEDIAVAULT_UPLOAD_MAX_FILE_SIZE", "0"},
		{"concurrent uploads zero", "MEDIAVAULT_UPLOAD_MAX_CONCURRENT", "0"},
		{"min free percent over 95", "MEDIAVAULT_MIN_FREE_PERCENT", "99"},
		{"job queue zero", "MEDIAVAULT_JOB_QUEUE_MAX_PENDING", "0"},
		{"probe concurrency zero", "MEDIAVAULT_PROBE_CONCURRENCY", "0"},
		{"thumbnail concurrency zero", "MEDIAVAULT_THUMBNAIL_CONCURRENCY", "0"},
		{"thumbnail width out of range", "MEDIAVAULT_THUMBNAIL_MAX_WIDTH", "32"},
		{"thumbnail quality out of range", "MEDIAVAULT_THUMBNAIL_WEBP_QUALITY", "101"},
		{"job timeout nonpositive", "MEDIAVAULT_JOB_TIMEOUT", "0s"},
		{"stream mode invalid", "MEDIAVAULT_STREAM_DELIVERY_MODE", "direct"},
		{"nginx prefix invalid", "MEDIAVAULT_NGINX_INTERNAL_PREFIX", "no-leading-slash"},
		{"completion threshold invalid", "MEDIAVAULT_COMPLETION_THRESHOLD_PCT", "10"},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			env := map[string]string{
				"MEDIAVAULT_DATA_ROOT": root,
				tc.key:                 tc.val,
			}
			if _, err := LoadFromEnv(func(k string) string { return env[k] }); err == nil {
				t.Fatalf("expected error for %s=%s", tc.key, tc.val)
			}
		})
	}
}
