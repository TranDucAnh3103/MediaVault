package httpapi_test

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"sync"
	"testing"
	"time"

	"mediavault/internal/auth"
)

type spyOTPMailer struct {
	mu     sync.Mutex
	sentTo []string
	codes  []string
}

func (m *spyOTPMailer) SendOTP(_ context.Context, toEmail, code, _ string, _ time.Duration) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.sentTo = append(m.sentTo, toEmail)
	m.codes = append(m.codes, code)
	return nil
}

func (m *spyOTPMailer) lastCode() string {
	m.mu.Lock()
	defer m.mu.Unlock()
	if len(m.codes) == 0 {
		return ""
	}
	return m.codes[len(m.codes)-1]
}

func TestPasswordlessGmailOTPLoginFlow(t *testing.T) {
	h := newHarness(t, nil)
	mailer := &spyOTPMailer{}
	h.authSvc.ConfigureOTP(auth.OTPConfig{
		AllowedEmails:  []string{"tranducanh31032006@gmail.com"},
		TTL:            5 * time.Minute,
		ResendCooldown: 60 * time.Second,
		MaxAttempts:    5,
		Mailer:         mailer,
	})

	client := newCookieClient(t)

	// 1. Auth methods endpoint advertises OTP enabled and password disabled (never bootstrapped).
	res, err := client.Get(h.httpSrv.URL + "/api/v1/auth/methods")
	if err != nil {
		t.Fatal(err)
	}
	var methods struct {
		OTPEnabled      bool `json:"otp_enabled"`
		PasswordEnabled bool `json:"password_enabled"`
	}
	if err := json.NewDecoder(res.Body).Decode(&methods); err != nil {
		t.Fatal(err)
	}
	_ = res.Body.Close()
	if !methods.OTPEnabled || methods.PasswordEnabled {
		t.Fatalf("unexpected methods payload: %+v", methods)
	}

	// 2. Non-owner email is rejected with 403.
	badEmailBody, _ := json.Marshal(map[string]string{"email": "intruder@gmail.com"})
	res, err = client.Post(h.httpSrv.URL+"/api/v1/auth/otp/request", "application/json", bytes.NewReader(badEmailBody))
	if err != nil {
		t.Fatal(err)
	}
	_ = res.Body.Close()
	if res.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for unauthorized email, got %d", res.StatusCode)
	}

	// 3. Owner Gmail succeeds and dispatches 6-digit OTP via mailer.
	goodEmailBody, _ := json.Marshal(map[string]string{"email": "TranDucAnh31032006@gmail.com"})
	res, err = client.Post(h.httpSrv.URL+"/api/v1/auth/otp/request", "application/json", bytes.NewReader(goodEmailBody))
	if err != nil {
		t.Fatal(err)
	}
	_ = res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 for owner OTP request, got %d", res.StatusCode)
	}
	code := mailer.lastCode()
	if len(code) != 6 {
		t.Fatalf("expected 6-digit OTP code, got %q", code)
	}

	// 4. Wrong OTP returns 401.
	wrongCode := "000000"
	if code == wrongCode {
		wrongCode = "999999"
	}
	wrongBody, _ := json.Marshal(map[string]string{"email": "tranducanh31032006@gmail.com", "code": wrongCode})
	res, err = client.Post(h.httpSrv.URL+"/api/v1/auth/otp/verify", "application/json", bytes.NewReader(wrongBody))
	if err != nil {
		t.Fatal(err)
	}
	_ = res.Body.Close()
	if res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 for wrong OTP, got %d", res.StatusCode)
	}

	// 5. Correct OTP logs in directly without any password bootstrap and issues mv_session cookie.
	verifyBody, _ := json.Marshal(map[string]string{"email": "tranducanh31032006@gmail.com", "code": code})
	res, err = client.Post(h.httpSrv.URL+"/api/v1/auth/otp/verify", "application/json", bytes.NewReader(verifyBody))
	if err != nil {
		t.Fatal(err)
	}
	_ = res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 on OTP verify, got %d", res.StatusCode)
	}

	// 6. Authenticated session works immediately across protected routes.
	res, err = client.Get(h.httpSrv.URL + "/api/v1/auth/session")
	if err != nil {
		t.Fatal(err)
	}
	_ = res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("expected authenticated session 200, got %d", res.StatusCode)
	}

	res, err = client.Get(h.httpSrv.URL + "/api/v1/media")
	if err != nil {
		t.Fatal(err)
	}
	_ = res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("expected protected /api/v1/media 200, got %d", res.StatusCode)
	}
}
