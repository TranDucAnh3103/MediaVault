package auth

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"mediavault/internal/database"
)

type fakeOTPMailer struct {
	sentTo []string
	codes  []string
	err    error
}

func (f *fakeOTPMailer) SendOTP(_ context.Context, toEmail, code string, _ time.Duration) error {
	if f.err != nil {
		return f.err
	}
	f.sentTo = append(f.sentTo, toEmail)
	f.codes = append(f.codes, code)
	return nil
}

func openOTPTestService(t *testing.T, mailer OTPMailer, cooldown time.Duration) (*Service, *time.Time) {
	t.Helper()
	ctx := context.Background()
	db, err := database.Open(ctx, filepath.Join(t.TempDir(), "otp.db"), "WAL")
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if _, err := db.Migrate(ctx); err != nil {
		t.Fatalf("migrate: %v", err)
	}

	now := time.Date(2026, 12, 12, 6, 30, 0, 0, time.UTC)
	svc := NewService(db, 24*time.Hour)
	svc.nowFunc = func() time.Time { return now }
	svc.ConfigureOTP(OTPConfig{
		AllowedEmails:  []string{"Owner@Gmail.com"},
		TTL:            5 * time.Minute,
		ResendCooldown: cooldown,
		MaxAttempts:    3,
		Mailer:         mailer,
	})
	return svc, &now
}

func TestOTP_RequestVerifyAndReplayRejected(t *testing.T) {
	ctx := context.Background()
	mailer := &fakeOTPMailer{}
	svc, now := openOTPTestService(t, mailer, 60*time.Second)

	ch, err := svc.RequestOTP(ctx, "  owner@gmail.com ")
	if err != nil {
		t.Fatalf("RequestOTP failed: %v", err)
	}
	if ch.ExpiresIn != 5*time.Minute || len(mailer.codes) != 1 || len(mailer.codes[0]) != 6 {
		t.Fatalf("unexpected challenge or code: ch=%+v codes=%v", ch, mailer.codes)
	}

	*now = now.Add(30 * time.Second)
	sess, rawToken, err := svc.VerifyOTP(ctx, "OWNER@GMAIL.COM", mailer.codes[0], "")
	if err != nil {
		t.Fatalf("VerifyOTP failed: %v", err)
	}
	if rawToken == "" || sess.TokenHash == "" {
		t.Fatal("expected valid session and rawToken")
	}

	gotSess, err := svc.ValidateSession(ctx, rawToken)
	if err != nil || gotSess.TokenHash != sess.TokenHash {
		t.Fatalf("ValidateSession failed: %v", err)
	}

	// Replay with the same OTP must fail.
	if _, _, err := svc.VerifyOTP(ctx, "owner@gmail.com", mailer.codes[0], ""); !errors.Is(err, ErrInvalidOTP) {
		t.Fatalf("expected ErrInvalidOTP on replay, got %v", err)
	}
}

func TestOTP_UnauthorizedEmailAndCooldown(t *testing.T) {
	ctx := context.Background()
	mailer := &fakeOTPMailer{}
	svc, now := openOTPTestService(t, mailer, 60*time.Second)

	if _, err := svc.RequestOTP(ctx, "stranger@gmail.com"); !errors.Is(err, ErrEmailNotAllowed) {
		t.Fatalf("expected ErrEmailNotAllowed, got %v", err)
	}
	if len(mailer.codes) != 0 {
		t.Fatalf("expected mailer not called for unauthorized email")
	}

	if _, err := svc.RequestOTP(ctx, "owner@gmail.com"); err != nil {
		t.Fatalf("first RequestOTP failed: %v", err)
	}

	var cooldownErr *OTPCooldownError
	if _, err := svc.RequestOTP(ctx, "owner@gmail.com"); !errors.As(err, &cooldownErr) {
		t.Fatalf("expected OTPCooldownError, got %v", err)
	}

	*now = now.Add(61 * time.Second)
	if _, err := svc.RequestOTP(ctx, "owner@gmail.com"); err != nil {
		t.Fatalf("RequestOTP after cooldown failed: %v", err)
	}
	if len(mailer.codes) != 2 {
		t.Fatalf("expected 2 sent codes, got %d", len(mailer.codes))
	}
	// Superseded first code must be rejected.
	if _, _, err := svc.VerifyOTP(ctx, "owner@gmail.com", mailer.codes[0], ""); !errors.Is(err, ErrInvalidOTP) {
		t.Fatalf("expected superseded code to fail, got %v", err)
	}
	if _, _, err := svc.VerifyOTP(ctx, "owner@gmail.com", mailer.codes[1], ""); err != nil {
		t.Fatalf("expected latest code to pass, got %v", err)
	}
}

func TestOTP_AttemptsLockoutExpiryAndSMTPRollback(t *testing.T) {
	ctx := context.Background()
	mailer := &fakeOTPMailer{}
	svc, now := openOTPTestService(t, mailer, 0)

	if _, err := svc.RequestOTP(ctx, "owner@gmail.com"); err != nil {
		t.Fatalf("RequestOTP failed: %v", err)
	}
	code := mailer.codes[0]
	wrong := "000000"
	if code == wrong {
		wrong = "111111"
	}

	for i := 0; i < 3; i++ {
		if _, _, err := svc.VerifyOTP(ctx, "owner@gmail.com", wrong, ""); !errors.Is(err, ErrInvalidOTP) {
			t.Fatalf("attempt %d: expected ErrInvalidOTP, got %v", i+1, err)
		}
	}
	// Even the real code must be locked out once MaxAttempts=3 wrong attempts were recorded.
	if _, _, err := svc.VerifyOTP(ctx, "owner@gmail.com", code, ""); !errors.Is(err, ErrInvalidOTP) {
		t.Fatalf("expected locked out OTP to fail, got %v", err)
	}

	// Expiry test
	if _, err := svc.RequestOTP(ctx, "owner@gmail.com"); err != nil {
		t.Fatalf("second RequestOTP failed: %v", err)
	}
	*now = now.Add(6 * time.Minute)
	if _, _, err := svc.VerifyOTP(ctx, "owner@gmail.com", mailer.codes[1], ""); !errors.Is(err, ErrInvalidOTP) {
		t.Fatalf("expected expired OTP to fail, got %v", err)
	}

	// SMTP failure cleanup allows immediate retry.
	mailer.err = errors.New("smtp connection refused")
	if _, err := svc.RequestOTP(ctx, "owner@gmail.com"); !errors.Is(err, ErrOTPDeliveryFailed) {
		t.Fatalf("expected ErrOTPDeliveryFailed, got %v", err)
	}
	mailer.err = nil
	if _, err := svc.RequestOTP(ctx, "owner@gmail.com"); err != nil {
		t.Fatalf("expected RequestOTP retry after SMTP failure cleanup to succeed, got %v", err)
	}
}
