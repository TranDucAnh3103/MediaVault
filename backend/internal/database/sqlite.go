package database

import (
	"context"
	"database/sql"
	"embed"
	"errors"
	"fmt"
	"io/fs"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"

	_ "modernc.org/sqlite"
)

//go:embed migrations/*.sql
var migrationsFS embed.FS

// MinWALVersion is the minimum upstream SQLite version without the WAL-reset bug.
var MinWALVersion = [3]int{3, 51, 3}

// DB wraps the SQLite *sql.DB handle along with verified runtime metadata.
type DB struct {
	SQL            *sql.DB
	Path           string
	RuntimeVersion string
	JournalMode    string
}

// ParseSQLiteVersion parses a major.minor.patch SQLite version string.
func ParseSQLiteVersion(version string) (major, minor, patch int, err error) {
	trimmed := strings.TrimSpace(version)
	if trimmed == "" {
		return 0, 0, 0, errors.New("empty sqlite version string")
	}
	parts := strings.Split(trimmed, ".")
	if len(parts) < 3 {
		return 0, 0, 0, fmt.Errorf("unexpected sqlite version format %q", version)
	}
	major, err = strconv.Atoi(parts[0])
	if err != nil {
		return 0, 0, 0, fmt.Errorf("invalid sqlite major version in %q: %w", version, err)
	}
	minor, err = strconv.Atoi(parts[1])
	if err != nil {
		return 0, 0, 0, fmt.Errorf("invalid sqlite minor version in %q: %w", version, err)
	}
	patchStr := parts[2]
	if idx := strings.IndexAny(patchStr, "-+"); idx >= 0 {
		patchStr = patchStr[:idx]
	}
	patch, err = strconv.Atoi(patchStr)
	if err != nil {
		return 0, 0, 0, fmt.Errorf("invalid sqlite patch version in %q: %w", version, err)
	}
	return major, minor, patch, nil
}

// SupportsSafeWAL reports whether version is >= 3.51.3 per DATABASE.md.
func SupportsSafeWAL(version string) (bool, error) {
	maj, min, pat, err := ParseSQLiteVersion(version)
	if err != nil {
		return false, err
	}
	if maj != MinWALVersion[0] {
		return maj > MinWALVersion[0], nil
	}
	if min != MinWALVersion[1] {
		return min > MinWALVersion[1], nil
	}
	return pat >= MinWALVersion[2], nil
}

// Open initializes a local SQLite connection pool, checks the SQLite version gate,
// and applies baseline durability pragmas.
func Open(ctx context.Context, dbPath string, journalMode string) (*DB, error) {
	if strings.TrimSpace(dbPath) == "" {
		return nil, errors.New("database path must not be empty")
	}
	cleanPath := filepath.Clean(dbPath)
	mode := strings.ToUpper(strings.TrimSpace(journalMode))
	if mode == "" {
		mode = "WAL"
	}
	if mode != "WAL" && mode != "DELETE" {
		return nil, fmt.Errorf("unsupported journal mode %q (expected WAL or DELETE)", journalMode)
	}

	parentDir := filepath.Dir(cleanPath)
	if err := os.MkdirAll(parentDir, 0o750); err != nil {
		return nil, fmt.Errorf("create database directory %q: %w", parentDir, err)
	}

	dsn := buildSQLiteDSN(cleanPath)
	sqlDB, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, fmt.Errorf("open sqlite %q: %w", cleanPath, err)
	}

	// Keep pool intentionally small for single-owner HDD SQLite workload.
	sqlDB.SetMaxOpenConns(4)
	sqlDB.SetMaxIdleConns(2)
	sqlDB.SetConnMaxLifetime(0)

	if err := sqlDB.PingContext(ctx); err != nil {
		_ = sqlDB.Close()
		return nil, fmt.Errorf("ping sqlite %q: %w", cleanPath, err)
	}

	var runtimeVer string
	if err := sqlDB.QueryRowContext(ctx, "SELECT sqlite_version()").Scan(&runtimeVer); err != nil {
		_ = sqlDB.Close()
		return nil, fmt.Errorf("query sqlite_version(): %w", err)
	}

	if mode == "WAL" {
		ok, err := SupportsSafeWAL(runtimeVer)
		if err != nil {
			_ = sqlDB.Close()
			return nil, fmt.Errorf("check sqlite version %q for WAL: %w", runtimeVer, err)
		}
		if !ok {
			_ = sqlDB.Close()
			return nil, fmt.Errorf("sqlite runtime version %s is below minimum 3.51.3 required for safe WAL; upgrade driver or set MEDIAVAULT_SQLITE_JOURNAL_MODE=DELETE", runtimeVer)
		}
	}

	var actualMode string
	if err := sqlDB.QueryRowContext(ctx, fmt.Sprintf("PRAGMA journal_mode=%s", mode)).Scan(&actualMode); err != nil {
		_ = sqlDB.Close()
		return nil, fmt.Errorf("set PRAGMA journal_mode=%s: %w", mode, err)
	}
	if !strings.EqualFold(actualMode, mode) {
		_ = sqlDB.Close()
		return nil, fmt.Errorf("expected journal_mode=%s, got %q", mode, actualMode)
	}

	var fk int
	if err := sqlDB.QueryRowContext(ctx, "PRAGMA foreign_keys").Scan(&fk); err != nil || fk != 1 {
		_ = sqlDB.Close()
		return nil, fmt.Errorf("verify PRAGMA foreign_keys=ON failed (val=%d, err=%v)", fk, err)
	}
	var busy int
	if err := sqlDB.QueryRowContext(ctx, "PRAGMA busy_timeout").Scan(&busy); err != nil || busy < 5000 {
		_ = sqlDB.Close()
		return nil, fmt.Errorf("verify PRAGMA busy_timeout>=5000 failed (val=%d, err=%v)", busy, err)
	}
	var syncMode int
	if err := sqlDB.QueryRowContext(ctx, "PRAGMA synchronous").Scan(&syncMode); err != nil || syncMode != 2 {
		_ = sqlDB.Close()
		return nil, fmt.Errorf("verify PRAGMA synchronous=FULL(2) failed (val=%d, err=%v)", syncMode, err)
	}

	return &DB{
		SQL:            sqlDB,
		Path:           cleanPath,
		RuntimeVersion: runtimeVer,
		JournalMode:    strings.ToUpper(actualMode),
	}, nil
}

func buildSQLiteDSN(cleanPath string) string {
	slash := filepath.ToSlash(cleanPath)
	var uriPath string
	if strings.HasPrefix(slash, "/") {
		uriPath = slash
	} else {
		// Windows drive path like F:/Build/... becomes /F:/Build/...
		uriPath = "/" + slash
	}
	u := url.URL{
		Scheme: "file",
		Path:   uriPath,
	}
	q := url.Values{}
	q.Add("_pragma", "foreign_keys(1)")
	q.Add("_pragma", "busy_timeout(5000)")
	q.Add("_pragma", "synchronous(FULL)")
	u.RawQuery = q.Encode()
	return u.String()
}

// Close closes the underlying database pool.
func (d *DB) Close() error {
	if d == nil || d.SQL == nil {
		return nil
	}
	return d.SQL.Close()
}

// Ping verifies the database connection is alive.
func (d *DB) Ping(ctx context.Context) error {
	if d == nil || d.SQL == nil {
		return errors.New("database is nil")
	}
	return d.SQL.PingContext(ctx)
}

type migrationFile struct {
	version int
	name    string
	sql     string
}

// Migrate applies all embedded SQL migrations sequentially and idempotently.
func (d *DB) Migrate(ctx context.Context) (int, error) {
	if _, err := d.SQL.ExecContext(ctx, `
		CREATE TABLE IF NOT EXISTS schema_migrations (
			version INTEGER PRIMARY KEY,
			name TEXT NOT NULL,
			applied_at TEXT NOT NULL
		)
	`); err != nil {
		return 0, fmt.Errorf("ensure schema_migrations: %w", err)
	}

	entries, err := fs.ReadDir(migrationsFS, "migrations")
	if err != nil {
		return 0, fmt.Errorf("read embedded migrations: %w", err)
	}

	var files []migrationFile
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".sql") {
			continue
		}
		prefix, _, found := strings.Cut(e.Name(), "_")
		if !found {
			return 0, fmt.Errorf("migration filename %q must start with NNNN_", e.Name())
		}
		ver, err := strconv.Atoi(prefix)
		if err != nil {
			return 0, fmt.Errorf("invalid migration version in %q: %w", e.Name(), err)
		}
		raw, err := fs.ReadFile(migrationsFS, "migrations/"+e.Name())
		if err != nil {
			return 0, fmt.Errorf("read migration %q: %w", e.Name(), err)
		}
		files = append(files, migrationFile{version: ver, name: e.Name(), sql: string(raw)})
	}

	sort.Slice(files, func(i, j int) bool { return files[i].version < files[j].version })

	latest := 0
	for _, mf := range files {
		var exists int
		err := d.SQL.QueryRowContext(ctx, `SELECT COUNT(*) FROM schema_migrations WHERE version = ?`, mf.version).Scan(&exists)
		if err != nil {
			return latest, fmt.Errorf("check migration %d: %w", mf.version, err)
		}
		if exists > 0 {
			if mf.version > latest {
				latest = mf.version
			}
			continue
		}

		tx, err := d.SQL.BeginTx(ctx, nil)
		if err != nil {
			return latest, fmt.Errorf("begin migration %d: %w", mf.version, err)
		}
		if _, err := tx.ExecContext(ctx, mf.sql); err != nil {
			_ = tx.Rollback()
			return latest, fmt.Errorf("exec migration %s: %w", mf.name, err)
		}
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)`,
			mf.version, mf.name, time.Now().UTC().Format(time.RFC3339Nano),
		); err != nil {
			_ = tx.Rollback()
			return latest, fmt.Errorf("record migration %s: %w", mf.name, err)
		}
		if err := tx.Commit(); err != nil {
			return latest, fmt.Errorf("commit migration %s: %w", mf.name, err)
		}
		if mf.version > latest {
			latest = mf.version
		}
	}
	return latest, nil
}

// RetryBusy retries transient SQLITE_BUSY/database-locked errors up to 3 times.
func RetryBusy(ctx context.Context, fn func() error) error {
	const maxAttempts = 4
	var err error
	for attempt := 0; attempt < maxAttempts; attempt++ {
		err = fn()
		if err == nil {
			return nil
		}
		msg := strings.ToUpper(err.Error())
		if !strings.Contains(msg, "SQLITE_BUSY") && !strings.Contains(msg, "DATABASE IS LOCKED") {
			return err
		}
		if attempt == maxAttempts-1 {
			break
		}
		delay := time.Duration(25*(attempt+1)) * time.Millisecond
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(delay):
		}
	}
	return err
}

// BackupTo writes a consistent standalone SQLite snapshot using VACUUM INTO and verifies integrity_check.
func (d *DB) BackupTo(ctx context.Context, destPath string) error {
	if d == nil || d.SQL == nil {
		return errors.New("database is nil")
	}
	trimmed := strings.TrimSpace(destPath)
	if trimmed == "" {
		return errors.New("backup destination path must not be empty")
	}
	cleanDest := filepath.Clean(trimmed)
	if absSrc, err := filepath.Abs(d.Path); err == nil {
		if absDst, err2 := filepath.Abs(cleanDest); err2 == nil && absSrc == absDst {
			return errors.New("backup destination must differ from live database path")
		}
	}

	if info, err := os.Stat(cleanDest); err == nil {
		if info.IsDir() {
			return fmt.Errorf("backup destination %q is a directory", cleanDest)
		}
		if err := os.Remove(cleanDest); err != nil {
			return fmt.Errorf("remove existing backup %q: %w", cleanDest, err)
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("stat backup destination %q: %w", cleanDest, err)
	}

	parent := filepath.Dir(cleanDest)
	if err := os.MkdirAll(parent, 0o750); err != nil {
		return fmt.Errorf("create backup directory %q: %w", parent, err)
	}

	escaped := strings.ReplaceAll(filepath.ToSlash(cleanDest), "'", "''")
	if err := RetryBusy(ctx, func() error {
		_, err := d.SQL.ExecContext(ctx, fmt.Sprintf("VACUUM INTO '%s'", escaped))
		return err
	}); err != nil {
		return fmt.Errorf("vacuum into %q: %w", cleanDest, err)
	}

	verifyDB, err := sql.Open("sqlite", buildSQLiteDSN(cleanDest))
	if err != nil {
		return fmt.Errorf("open backup for verification %q: %w", cleanDest, err)
	}
	defer verifyDB.Close()

	var integrity string
	if err := verifyDB.QueryRowContext(ctx, "PRAGMA integrity_check").Scan(&integrity); err != nil {
		return fmt.Errorf("verify backup integrity %q: %w", cleanDest, err)
	}
	if !strings.EqualFold(strings.TrimSpace(integrity), "ok") {
		return fmt.Errorf("backup %q failed integrity_check: %s", cleanDest, integrity)
	}
	return nil
}
