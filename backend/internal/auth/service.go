package auth

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"time"

	"mediavault/internal/database"
)

const (
	SessionCookieName    = "mv_session"
	sessionTokenByteLen  = 32
	lastSeenSyncInterval = 5 * time.Minute
)

var (
	ErrOwnerAlreadyExists = errors.New("owner credentials already exist")
	ErrInvalidCredentials = errors.New("invalid credentials")
	ErrUnauthorized       = errors.New("unauthorized")
)

// Session represents an authenticated single-owner session.
type Session struct {
	TokenHash  string
	CreatedAt  time.Time
	ExpiresAt  time.Time
	LastSeenAt time.Time
}

// Service manages owner credential bootstrap and session lifecycle.
type Service struct {
	db         *database.DB
	sessionTTL time.Duration
	nowFunc    func() time.Time
}

// NewService creates an auth Service backed by SQLite.
func NewService(db *database.DB, sessionTTL time.Duration) *Service {
	if sessionTTL <= 0 {
		sessionTTL = 168 * time.Hour
	}
	return &Service{
		db:         db,
		sessionTTL: sessionTTL,
		nowFunc:    func() time.Time { return time.Now().UTC() },
	}
}

// HasOwner reports whether the singleton owner credential has been bootstrapped.
func (s *Service) HasOwner(ctx context.Context) (bool, error) {
	var count int
	err := s.db.SQL.QueryRowContext(ctx, `SELECT COUNT(*) FROM owner_credentials WHERE id = 1`).Scan(&count)
	if err != nil {
		return false, fmt.Errorf("check owner_credentials: %w", err)
	}
	return count > 0, nil
}

// BootstrapOwner creates the single owner credential once; subsequent calls return ErrOwnerAlreadyExists.
func (s *Service) BootstrapOwner(ctx context.Context, password string) error {
	hash, err := HashPassword(password)
	if err != nil {
		return err
	}
	now := s.nowFunc().Format(time.RFC3339Nano)

	return database.RetryBusy(ctx, func() error {
		tx, err := s.db.SQL.BeginTx(ctx, nil)
		if err != nil {
			return err
		}
		var count int
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM owner_credentials WHERE id = 1`).Scan(&count); err != nil {
			_ = tx.Rollback()
			return err
		}
		if count > 0 {
			_ = tx.Rollback()
			return ErrOwnerAlreadyExists
		}
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO owner_credentials (id, password_hash, created_at, updated_at) VALUES (1, ?, ?, ?)`,
			hash, now, now,
		); err != nil {
			_ = tx.Rollback()
			if strings.Contains(strings.ToUpper(err.Error()), "UNIQUE") || strings.Contains(strings.ToUpper(err.Error()), "PRIMARY KEY") {
				return ErrOwnerAlreadyExists
			}
			return err
		}
		return tx.Commit()
	})
}

// Login verifies the owner password, rotates any existing session token, and issues a new opaque token.
func (s *Service) Login(ctx context.Context, password string, existingRawToken string) (Session, string, error) {
	var storedHash string
	err := s.db.SQL.QueryRowContext(ctx, `SELECT password_hash FROM owner_credentials WHERE id = 1`).Scan(&storedHash)
	if errors.Is(err, sql.ErrNoRows) {
		// Perform equal Argon2id work to avoid disclosing whether owner exists.
		_, _ = VerifyPassword(password, dummyHash)
		return Session{}, "", ErrInvalidCredentials
	}
	if err != nil {
		return Session{}, "", fmt.Errorf("query owner credentials: %w", err)
	}

	ok, err := VerifyPassword(password, storedHash)
	if err != nil {
		return Session{}, "", fmt.Errorf("verify password: %w", err)
	}
	if !ok {
		return Session{}, "", ErrInvalidCredentials
	}

	rawBytes := make([]byte, sessionTokenByteLen)
	if _, err := rand.Read(rawBytes); err != nil {
		return Session{}, "", fmt.Errorf("generate session token: %w", err)
	}
	rawToken := base64.RawURLEncoding.EncodeToString(rawBytes)
	tokenHash := hashToken(rawToken)

	now := s.nowFunc()
	expiresAt := now.Add(s.sessionTTL)
	sess := Session{
		TokenHash:  tokenHash,
		CreatedAt:  now,
		ExpiresAt:  expiresAt,
		LastSeenAt: now,
	}

	err = database.RetryBusy(ctx, func() error {
		tx, err := s.db.SQL.BeginTx(ctx, nil)
		if err != nil {
			return err
		}
		if existingRawToken != "" {
			if _, err := tx.ExecContext(ctx, `DELETE FROM sessions WHERE token_hash = ?`, hashToken(existingRawToken)); err != nil {
				_ = tx.Rollback()
				return err
			}
		}
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO sessions (token_hash, created_at, expires_at, last_seen_at) VALUES (?, ?, ?, ?)`,
			sess.TokenHash,
			sess.CreatedAt.Format(time.RFC3339Nano),
			sess.ExpiresAt.Format(time.RFC3339Nano),
			sess.LastSeenAt.Format(time.RFC3339Nano),
		); err != nil {
			_ = tx.Rollback()
			return err
		}
		return tx.Commit()
	})
	if err != nil {
		return Session{}, "", fmt.Errorf("persist session: %w", err)
	}
	return sess, rawToken, nil
}

// ValidateSession verifies rawToken against stored non-expired sessions.
func (s *Service) ValidateSession(ctx context.Context, rawToken string) (Session, error) {
	if strings.TrimSpace(rawToken) == "" {
		return Session{}, ErrUnauthorized
	}
	tokenHash := hashToken(rawToken)
	var createdStr, expiresStr, lastSeenStr string
	err := s.db.SQL.QueryRowContext(ctx,
		`SELECT created_at, expires_at, last_seen_at FROM sessions WHERE token_hash = ?`,
		tokenHash,
	).Scan(&createdStr, &expiresStr, &lastSeenStr)
	if errors.Is(err, sql.ErrNoRows) {
		return Session{}, ErrUnauthorized
	}
	if err != nil {
		return Session{}, fmt.Errorf("query session: %w", err)
	}

	createdAt, err := time.Parse(time.RFC3339Nano, createdStr)
	if err != nil {
		return Session{}, ErrUnauthorized
	}
	expiresAt, err := time.Parse(time.RFC3339Nano, expiresStr)
	if err != nil {
		return Session{}, ErrUnauthorized
	}
	lastSeenAt, err := time.Parse(time.RFC3339Nano, lastSeenStr)
	if err != nil {
		lastSeenAt = createdAt
	}

	now := s.nowFunc()
	if !expiresAt.After(now) {
		_, _ = s.db.SQL.ExecContext(ctx, `DELETE FROM sessions WHERE token_hash = ?`, tokenHash)
		return Session{}, ErrUnauthorized
	}

	if now.Sub(lastSeenAt) >= lastSeenSyncInterval {
		_ = database.RetryBusy(ctx, func() error {
			_, err := s.db.SQL.ExecContext(ctx,
				`UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?`,
				now.Format(time.RFC3339Nano), tokenHash,
			)
			return err
		})
		lastSeenAt = now
	}

	return Session{
		TokenHash:  tokenHash,
		CreatedAt:  createdAt,
		ExpiresAt:  expiresAt,
		LastSeenAt: lastSeenAt,
	}, nil
}

// Logout revokes the session associated with rawToken.
func (s *Service) Logout(ctx context.Context, rawToken string) error {
	if strings.TrimSpace(rawToken) == "" {
		return nil
	}
	tokenHash := hashToken(rawToken)
	return database.RetryBusy(ctx, func() error {
		_, err := s.db.SQL.ExecContext(ctx, `DELETE FROM sessions WHERE token_hash = ?`, tokenHash)
		return err
	})
}

// CleanupExpiredSessions deletes expired session rows and returns the count removed.
func (s *Service) CleanupExpiredSessions(ctx context.Context) (int64, error) {
	now := s.nowFunc().Format(time.RFC3339Nano)
	var affected int64
	err := database.RetryBusy(ctx, func() error {
		res, err := s.db.SQL.ExecContext(ctx, `DELETE FROM sessions WHERE expires_at <= ?`, now)
		if err != nil {
			return err
		}
		affected, err = res.RowsAffected()
		return err
	})
	return affected, err
}

func hashToken(rawToken string) string {
	sum := sha256.Sum256([]byte(rawToken))
	return hex.EncodeToString(sum[:])
}
