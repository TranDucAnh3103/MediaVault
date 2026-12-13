package database

import (
	"context"
	"path/filepath"
	"testing"
)

func TestSupportsSafeWAL(t *testing.T) {
	cases := []struct {
		ver  string
		want bool
	}{
		{"3.51.2", false},
		{"3.50.0", false},
		{"3.45.1", false},
		{"3.51.3", true},
		{"3.51.4", true},
		{"3.52.0", true},
		{"4.0.0", true},
	}

	for _, tc := range cases {
		got, err := SupportsSafeWAL(tc.ver)
		if err != nil {
			t.Fatalf("SupportsSafeWAL(%q) unexpected error: %v", tc.ver, err)
		}
		if got != tc.want {
			t.Fatalf("SupportsSafeWAL(%q) = %v, want %v", tc.ver, got, tc.want)
		}
	}
}

func TestOpenAndMigrate(t *testing.T) {
	ctx := context.Background()
	dbPath := filepath.Join(t.TempDir(), "database", "mediavault.db")

	db, err := Open(ctx, dbPath, "WAL")
	if err != nil {
		t.Fatalf("Open WAL failed: %v", err)
	}
	defer db.Close()

	t.Logf("SQLite runtime version: %s, journal_mode: %s", db.RuntimeVersion, db.JournalMode)

	ok, err := SupportsSafeWAL(db.RuntimeVersion)
	if err != nil || !ok {
		t.Fatalf("expected bundled SQLite >= 3.51.3, got %s (err=%v)", db.RuntimeVersion, err)
	}

	ver1, err := db.Migrate(ctx)
	if err != nil {
		t.Fatalf("first Migrate failed: %v", err)
	}
	if ver1 != 7 {
		t.Fatalf("expected migration version 7, got %d", ver1)
	}

	// Re-running Migrate must be idempotent.
	ver2, err := db.Migrate(ctx)
	if err != nil {
		t.Fatalf("second Migrate failed: %v", err)
	}
	if ver2 != 7 {
		t.Fatalf("expected idempotent migration version 7, got %d", ver2)
	}

	for _, tbl := range []string{"images", "x_connections", "x_sync_jobs", "x_imported_items"} {
		var name string
		if err := db.SQL.QueryRowContext(ctx, "SELECT name FROM sqlite_master WHERE type='table' AND name=?", tbl).Scan(&name); err != nil {
			t.Fatalf("expected table %s to exist: %v", tbl, err)
		}
	}

	// Verify foreign keys remain enabled on subsequent queries.
	var fk int
	if err := db.SQL.QueryRowContext(ctx, "PRAGMA foreign_keys").Scan(&fk); err != nil || fk != 1 {
		t.Fatalf("expected foreign_keys=1, got %d (err=%v)", fk, err)
	}
}

func TestOpen_DeleteJournalMode(t *testing.T) {
	ctx := context.Background()
	dbPath := filepath.Join(t.TempDir(), "mv.db")

	db, err := Open(ctx, dbPath, "DELETE")
	if err != nil {
		t.Fatalf("Open DELETE failed: %v", err)
	}
	defer db.Close()

	if db.JournalMode != "DELETE" {
		t.Fatalf("expected DELETE journal mode, got %q", db.JournalMode)
	}
}

func TestBackupToCreatesConsistentCopy(t *testing.T) {
	ctx := context.Background()
	tmp := t.TempDir()
	dbPath := filepath.Join(tmp, "database", "mediavault.db")

	db, err := Open(ctx, dbPath, "WAL")
	if err != nil {
		t.Fatalf("Open WAL failed: %v", err)
	}
	defer db.Close()

	if _, err := db.Migrate(ctx); err != nil {
		t.Fatalf("Migrate failed: %v", err)
	}

	if _, err := db.SQL.ExecContext(ctx,
		`INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)`,
		"storage_quota_bytes", "107374182400", "2026-12-12T00:00:00Z",
	); err != nil {
		t.Fatalf("insert setting failed: %v", err)
	}

	backupPath := filepath.Join(tmp, "backups", "snap.db")
	if err := db.BackupTo(ctx, backupPath); err != nil {
		t.Fatalf("BackupTo failed: %v", err)
	}

	restored, err := Open(ctx, backupPath, "DELETE")
	if err != nil {
		t.Fatalf("Open backup failed: %v", err)
	}
	defer restored.Close()

	var val string
	if err := restored.SQL.QueryRowContext(ctx,
		`SELECT value FROM app_settings WHERE key = 'storage_quota_bytes'`,
	).Scan(&val); err != nil {
		t.Fatalf("query restored DB failed: %v", err)
	}
	if val != "107374182400" {
		t.Fatalf("expected backed up value 107374182400, got %q", val)
	}
}
