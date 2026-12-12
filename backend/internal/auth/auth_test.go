package auth

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"mediavault/internal/database"
)

func openTestDB(t *testing.T) *database.DB {
	t.Helper()
	ctx := context.Background()
	db, err := database.Open(ctx, filepath.Join(t.TempDir(), "test.db"), "WAL")
	if err != nil {
		t.Fatalf("open test db: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if _, err := db.Migrate(ctx); err != nil {
		t.Fatalf("migrate test db: %v", err)
	}
	return db
}

func TestPasswordHashing(t *testing.T) {
	if _, err := HashPassword("short"); !errors.Is(err, ErrWeakPassword) {
		t.Fatalf("expected ErrWeakPassword for short password, got %v", err)
	}

	hash, err := HashPassword("correct-horse-battery-staple")
	if err != nil {
		t.Fatalf("HashPassword failed: %v", err)
	}
	ok, err := VerifyPassword("correct-horse-battery-staple", hash)
	if err != nil || !ok {
		t.Fatalf("expected valid password match (ok=%v, err=%v)", ok, err)
	}
	ok, err = VerifyPassword("wrong-horse-battery-staple", hash)
	if err != nil || ok {
		t.Fatalf("expected mismatch (ok=%v, err=%v)", ok, err)
	}
}

func TestBootstrapAndSessionLifecycle(t *testing.T) {
	ctx := context.Background()
	db := openTestDB(t)
	svc := NewService(db, time.Hour)

	// Login before bootstrap fails with ErrInvalidCredentials without leaking state.
	if _, _, err := svc.Login(ctx, "correct-horse-battery-staple", ""); !errors.Is(err, ErrInvalidCredentials) {
		t.Fatalf("expected ErrInvalidCredentials before bootstrap, got %v", err)
	}

	if err := svc.BootstrapOwner(ctx, "correct-horse-battery-staple"); err != nil {
		t.Fatalf("first BootstrapOwner failed: %v", err)
	}
	if err := svc.BootstrapOwner(ctx, "another-long-password-here"); !errors.Is(err, ErrOwnerAlreadyExists) {
		t.Fatalf("expected ErrOwnerAlreadyExists on second bootstrap, got %v", err)
	}

	sess1, tok1, err := svc.Login(ctx, "correct-horse-battery-staple", "")
	if err != nil {
		t.Fatalf("Login failed: %v", err)
	}
	if sess1.TokenHash == tok1 {
		t.Fatal("stored token hash must not equal raw token")
	}
	if _, err := svc.ValidateSession(ctx, tok1); err != nil {
		t.Fatalf("ValidateSession failed: %v", err)
	}

	// Re-login rotates old session token.
	_, tok2, err := svc.Login(ctx, "correct-horse-battery-staple", tok1)
	if err != nil {
		t.Fatalf("second Login failed: %v", err)
	}
	if _, err := svc.ValidateSession(ctx, tok1); !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("expected old token tok1 to be revoked after rotation, got %v", err)
	}
	if _, err := svc.ValidateSession(ctx, tok2); err != nil {
		t.Fatalf("expected new token tok2 to be valid, got %v", err)
	}

	// Logout revokes session.
	if err := svc.Logout(ctx, tok2); err != nil {
		t.Fatalf("Logout failed: %v", err)
	}
	if _, err := svc.ValidateSession(ctx, tok2); !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("expected tok2 to be rejected after logout, got %v", err)
	}
}

func TestRateLimiter(t *testing.T) {
	now := time.Unix(1000, 0)
	rl := NewRateLimiter(3, 5*time.Minute)
	rl.nowFunc = func() time.Time { return now }

	for i := 0; i < 3; i++ {
		if ok, _ := rl.Allow("127.0.0.1"); !ok {
			t.Fatalf("attempt %d should be allowed", i)
		}
		rl.RecordFailure("127.0.0.1")
	}

	if ok, retryAfter := rl.Allow("127.0.0.1"); ok || retryAfter <= 0 {
		t.Fatalf("expected rate limit block after 3 failures, got ok=%v retryAfter=%v", ok, retryAfter)
	}

	now = now.Add(6 * time.Minute)
	if ok, _ := rl.Allow("127.0.0.1"); !ok {
		t.Fatal("expected rate limit to expire after window")
	}
}
