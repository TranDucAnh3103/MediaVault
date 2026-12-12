package auth

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"math/big"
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
	ErrOTPDisabled        = errors.New("email OTP login is not configured")
	ErrEmailNotAllowed    = errors.New("email address is not authorized for login")
	ErrInvalidOTP         = errors.New("invalid or expired OTP code")
	ErrOTPDeliveryFailed  = errors.New("failed to send OTP email")
)

// OTPCooldownError indicates an OTP was recently issued and the caller must wait.
type OTPCooldownError struct {
	RetryAfter time.Duration
}

func (e *OTPCooldownError) Error() string {
	secs := int(e.RetryAfter.Seconds()) + 1
	return fmt.Sprintf("please wait %d seconds before requesting another OTP", secs)
}

// OTPConfig configures passwordless owner login via email OTP.
type OTPConfig struct {
	AllowedEmails  []string
	TTL            time.Duration
	ResendCooldown time.Duration
	MaxAttempts    int
	Mailer         OTPMailer
}

// OTPChallenge describes the issued OTP challenge window without exposing the secret code.
type OTPChallenge struct {
	RequestRef string
	ExpiresIn  time.Duration
	Cooldown   time.Duration
}

// Session represents an authenticated single-owner session.
type Session struct {
	TokenHash  string
	CreatedAt  time.Time
	ExpiresAt  time.Time
	LastSeenAt time.Time
}

// Service manages owner credential bootstrap, passwordless email OTP, and session lifecycle.
type Service struct {
	db         *database.DB
	sessionTTL time.Duration
	nowFunc    func() time.Time

	otpMailer      OTPMailer
	allowedEmails  map[string]struct{}
	otpTTL         time.Duration
	otpCooldown    time.Duration
	otpMaxAttempts int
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

// ConfigureOTP enables passwordless Gmail OTP login for the configured allowlisted owner emails.
func (s *Service) ConfigureOTP(cfg OTPConfig) {
	allowed := make(map[string]struct{}, len(cfg.AllowedEmails))
	for _, raw := range cfg.AllowedEmails {
		if em := normalizeEmail(raw); em != "" && strings.Contains(em, "@") {
			allowed[em] = struct{}{}
		}
	}
	ttl := cfg.TTL
	if ttl <= 0 {
		ttl = 5 * time.Minute
	}
	cooldown := cfg.ResendCooldown
	if cooldown < 0 {
		cooldown = 0
	}
	maxAtt := cfg.MaxAttempts
	if maxAtt < 1 {
		maxAtt = 5
	}
	s.allowedEmails = allowed
	s.otpMailer = cfg.Mailer
	s.otpTTL = ttl
	s.otpCooldown = cooldown
	s.otpMaxAttempts = maxAtt
}

// OTPEnabled reports whether email OTP login is configured and ready.
func (s *Service) OTPEnabled() bool {
	return s != nil && s.otpMailer != nil && len(s.allowedEmails) > 0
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

	return s.issueSession(ctx, existingRawToken)
}

// RequestOTP generates a 6-digit login code for an allowlisted owner email and sends it via SMTP.
func (s *Service) RequestOTP(ctx context.Context, rawEmail string) (OTPChallenge, error) {
	if !s.OTPEnabled() {
		return OTPChallenge{}, ErrOTPDisabled
	}
	email := normalizeEmail(rawEmail)
	if !isSafeEmailAddress(email) {
		return OTPChallenge{}, ErrEmailNotAllowed
	}
	if _, ok := s.allowedEmails[email]; !ok {
		return OTPChallenge{}, ErrEmailNotAllowed
	}

	now := s.nowFunc()
	if s.otpCooldown > 0 {
		var latestCreatedStr string
		err := s.db.SQL.QueryRowContext(ctx,
			`SELECT created_at FROM login_otps WHERE email = ? ORDER BY created_at DESC LIMIT 1`,
			email,
		).Scan(&latestCreatedStr)
		if err == nil {
			if createdAt, perr := time.Parse(time.RFC3339Nano, latestCreatedStr); perr == nil {
				nextAllowed := createdAt.Add(s.otpCooldown)
				if nextAllowed.After(now) {
					return OTPChallenge{}, &OTPCooldownError{RetryAfter: nextAllowed.Sub(now)}
				}
			}
		} else if !errors.Is(err, sql.ErrNoRows) {
			return OTPChallenge{}, fmt.Errorf("check otp cooldown: %w", err)
		}
	}

	nBig, err := rand.Int(rand.Reader, big.NewInt(1000000))
	if err != nil {
		return OTPChallenge{}, fmt.Errorf("generate otp code: %w", err)
	}
	code := fmt.Sprintf("%06d", nBig.Int64())

	var idBytes [16]byte
	if _, err := rand.Read(idBytes[:]); err != nil {
		return OTPChallenge{}, fmt.Errorf("generate otp id: %w", err)
	}
	otpID := hex.EncodeToString(idBytes[:])
	requestRef := generateOTPRequestRef()
	codeHash := hashOTP(email, code)
	nowStr := now.Format(time.RFC3339Nano)
	expStr := now.Add(s.otpTTL).Format(time.RFC3339Nano)

	err = database.RetryBusy(ctx, func() error {
		tx, err := s.db.SQL.BeginTx(ctx, nil)
		if err != nil {
			return err
		}
		// Keep up to the single previous unconsumed OTP active alongside the newly issued one
		// (2-code overlap window) so delayed Gmail delivery or thread collapsing stays reliable.
		if _, err := tx.ExecContext(ctx, `
			UPDATE login_otps
			SET consumed_at = ?
			WHERE email = ? AND consumed_at IS NULL
			  AND id NOT IN (
				SELECT id FROM login_otps
				WHERE email = ? AND consumed_at IS NULL
				ORDER BY created_at DESC
				LIMIT 1
			  )`,
			nowStr, email, email,
		); err != nil {
			_ = tx.Rollback()
			return err
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO login_otps (id, email, code_hash, attempts, max_attempts, expires_at, created_at)
			VALUES (?, ?, ?, 0, ?, ?, ?)`,
			otpID, email, codeHash, s.otpMaxAttempts, expStr, nowStr,
		); err != nil {
			_ = tx.Rollback()
			return err
		}
		return tx.Commit()
	})
	if err != nil {
		return OTPChallenge{}, fmt.Errorf("persist otp challenge: %w", err)
	}

	if err := s.otpMailer.SendOTP(ctx, email, code, requestRef, s.otpTTL); err != nil {
		_, _ = s.db.SQL.ExecContext(context.Background(), `DELETE FROM login_otps WHERE id = ?`, otpID)
		return OTPChallenge{}, fmt.Errorf("%w: %v", ErrOTPDeliveryFailed, err)
	}

	return OTPChallenge{
		RequestRef: requestRef,
		ExpiresIn:  s.otpTTL,
		Cooldown:   s.otpCooldown,
	}, nil
}

// VerifyOTP verifies the 6-digit email OTP once and issues a persistent owner session.
func (s *Service) VerifyOTP(ctx context.Context, rawEmail, rawCode, existingRawToken string) (Session, string, error) {
	if !s.OTPEnabled() {
		return Session{}, "", ErrOTPDisabled
	}
	email := normalizeEmail(rawEmail)
	if !isSafeEmailAddress(email) {
		return Session{}, "", ErrInvalidOTP
	}
	if _, ok := s.allowedEmails[email]; !ok {
		return Session{}, "", ErrInvalidOTP
	}
	code := strings.TrimSpace(rawCode)
	if !isSixDigitCode(code) {
		return Session{}, "", ErrInvalidOTP
	}

	rows, err := s.db.SQL.QueryContext(ctx, `
		SELECT id, code_hash, attempts, max_attempts, expires_at
		FROM login_otps
		WHERE email = ? AND consumed_at IS NULL
		ORDER BY created_at DESC
		LIMIT 2`,
		email,
	)
	if err != nil {
		return Session{}, "", fmt.Errorf("query otp challenges: %w", err)
	}

	type otpCandidate struct {
		id, storedHash, expStr string
		attempts, maxAttempts  int
	}
	var candidates []otpCandidate
	for rows.Next() {
		var c otpCandidate
		if err := rows.Scan(&c.id, &c.storedHash, &c.attempts, &c.maxAttempts, &c.expStr); err != nil {
			_ = rows.Close()
			return Session{}, "", fmt.Errorf("scan otp challenge: %w", err)
		}
		candidates = append(candidates, c)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return Session{}, "", err
	}
	_ = rows.Close()

	if len(candidates) == 0 {
		return Session{}, "", ErrInvalidOTP
	}

	now := s.nowFunc()
	nowStr := now.Format(time.RFC3339Nano)
	var valid []otpCandidate
	for _, c := range candidates {
		expiresAt, err := time.Parse(time.RFC3339Nano, c.expStr)
		if err != nil || !expiresAt.After(now) || c.attempts >= c.maxAttempts {
			_, _ = s.db.SQL.ExecContext(ctx,
				`UPDATE login_otps SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL`,
				nowStr, c.id,
			)
			continue
		}
		valid = append(valid, c)
	}
	if len(valid) == 0 {
		return Session{}, "", ErrInvalidOTP
	}

	candidateHash := hashOTP(email, code)
	matched := false
	for _, c := range valid {
		if len(candidateHash) == len(c.storedHash) && subtle.ConstantTimeCompare([]byte(candidateHash), []byte(c.storedHash)) == 1 {
			matched = true
		}
	}

	if !matched {
		latest := valid[0]
		_ = database.RetryBusy(ctx, func() error {
			if latest.attempts+1 >= latest.maxAttempts {
				_, err := s.db.SQL.ExecContext(ctx,
					`UPDATE login_otps SET attempts = attempts + 1, consumed_at = ? WHERE email = ? AND consumed_at IS NULL`,
					nowStr, email,
				)
				return err
			}
			_, err := s.db.SQL.ExecContext(ctx,
				`UPDATE login_otps SET attempts = attempts + 1 WHERE id = ? AND consumed_at IS NULL`,
				latest.id,
			)
			return err
		})
		return Session{}, "", ErrInvalidOTP
	}

	var consumed int64
	err = database.RetryBusy(ctx, func() error {
		res, err := s.db.SQL.ExecContext(ctx,
			`UPDATE login_otps SET consumed_at = ? WHERE email = ? AND consumed_at IS NULL`,
			nowStr, email,
		)
		if err != nil {
			return err
		}
		consumed, err = res.RowsAffected()
		return err
	})
	if err != nil {
		return Session{}, "", fmt.Errorf("consume otp: %w", err)
	}
	if consumed < 1 {
		return Session{}, "", ErrInvalidOTP
	}

	return s.issueSession(ctx, existingRawToken)
}

func (s *Service) issueSession(ctx context.Context, existingRawToken string) (Session, string, error) {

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

	err := database.RetryBusy(ctx, func() error {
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

// CleanupExpiredOTPs deletes expired or long-consumed OTP challenge rows.
func (s *Service) CleanupExpiredOTPs(ctx context.Context) (int64, error) {
	now := s.nowFunc().Format(time.RFC3339Nano)
	var affected int64
	err := database.RetryBusy(ctx, func() error {
		res, err := s.db.SQL.ExecContext(ctx,
			`DELETE FROM login_otps WHERE expires_at <= ? OR consumed_at IS NOT NULL`,
			now,
		)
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

func hashOTP(email, code string) string {
	sum := sha256.Sum256([]byte(email + ":" + code))
	return hex.EncodeToString(sum[:])
}

func normalizeEmail(raw string) string {
	return strings.ToLower(strings.TrimSpace(raw))
}

func isSafeEmailAddress(email string) bool {
	if len(email) < 3 || len(email) > 254 {
		return false
	}
	if strings.ContainsAny(email, "\r\n\x00 <>") {
		return false
	}
	local, domain, ok := strings.Cut(email, "@")
	return ok && local != "" && strings.Contains(domain, ".")
}

func isSixDigitCode(code string) bool {
	if len(code) != 6 {
		return false
	}
	for i := 0; i < len(code); i++ {
		if code[i] < '0' || code[i] > '9' {
			return false
		}
	}
	return true
}

func generateOTPRequestRef() string {
	const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
	out := make([]byte, 4)
	for i := range out {
		n, err := rand.Int(rand.Reader, big.NewInt(int64(len(alphabet))))
		if err != nil {
			out[i] = alphabet[i]
			continue
		}
		out[i] = alphabet[n.Int64()]
	}
	return string(out)
}
