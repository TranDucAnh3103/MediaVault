package httpapi

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strconv"
	"time"

	"mediavault/internal/auth"
	"mediavault/internal/observability"
)

type bootstrapRequest struct {
	Password string `json:"password"`
}

type loginRequest struct {
	Password string `json:"password"`
}

type otpRequestPayload struct {
	Email string `json:"email"`
}

type otpVerifyPayload struct {
	Email string `json:"email"`
	Code  string `json:"code"`
}

func (s *Server) handleAuthMethods(w http.ResponseWriter, r *http.Request) {
	otpEnabled := s.auth.OTPEnabled()
	hasOwner, err := s.auth.HasOwner(r.Context())
	if err != nil {
		writeError(w, r, http.StatusInternalServerError, "internal_error", "failed to inspect auth configuration")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"otp_enabled":      otpEnabled,
		"password_enabled": !otpEnabled || hasOwner,
	})
}

func (s *Server) handleRequestOTP(w http.ResponseWriter, r *http.Request) {
	ip := clientIP(r)
	if allowed, retryAfter := s.otpLimiter.Allow(ip); !allowed {
		w.Header().Set("Retry-After", strconv.Itoa(int(retryAfter.Seconds())+1))
		writeError(w, r, http.StatusTooManyRequests, "rate_limited", "Quá nhiều yêu cầu OTP. Vui lòng thử lại sau ít phút.")
		return
	}

	var req otpRequestPayload
	if err := decodeJSONLimited(r.Body, 4096, &req); err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_json", "Dữ liệu yêu cầu không hợp lệ.")
		return
	}

	ch, err := s.auth.RequestOTP(r.Context(), req.Email)
	if err != nil {
		var cooldownErr *auth.OTPCooldownError
		switch {
		case errors.Is(err, auth.ErrOTPDisabled):
			writeError(w, r, http.StatusServiceUnavailable, "otp_disabled", "Đăng nhập OTP qua email chưa được cấu hình.")
		case errors.Is(err, auth.ErrEmailNotAllowed):
			s.otpLimiter.RecordFailure(ip)
			writeError(w, r, http.StatusForbidden, "email_not_allowed", "Email không thuộc danh sách được phép đăng nhập.")
		case errors.As(err, &cooldownErr):
			secs := int(cooldownErr.RetryAfter.Seconds()) + 1
			w.Header().Set("Retry-After", strconv.Itoa(secs))
			writeError(w, r, http.StatusTooManyRequests, "otp_cooldown", fmt.Sprintf("Vui lòng đợi %d giây trước khi gửi lại mã OTP.", secs))
		case errors.Is(err, auth.ErrOTPDeliveryFailed):
			s.logger.Error("otp smtp delivery failed",
				slog.String("request_id", observability.RequestIDFromContext(r.Context())),
				slog.String("error", err.Error()),
			)
			writeError(w, r, http.StatusBadGateway, "otp_delivery_failed", "Không thể gửi mã OTP qua máy chủ email. Vui lòng thử lại sau.")
		default:
			writeError(w, r, http.StatusInternalServerError, "internal_error", "Không thể khởi tạo mã OTP.")
		}
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"sent":               true,
		"request_ref":        ch.RequestRef,
		"expires_in_seconds": int(ch.ExpiresIn.Seconds()),
		"cooldown_seconds":   int(ch.Cooldown.Seconds()),
	})
}

func (s *Server) handleVerifyOTP(w http.ResponseWriter, r *http.Request) {
	ip := clientIP(r)
	if allowed, retryAfter := s.limiter.Allow(ip); !allowed {
		w.Header().Set("Retry-After", strconv.Itoa(int(retryAfter.Seconds())+1))
		writeError(w, r, http.StatusTooManyRequests, "rate_limited", "Quá nhiều lần nhập sai mã OTP. Vui lòng thử lại sau.")
		return
	}

	var req otpVerifyPayload
	if err := decodeJSONLimited(r.Body, 4096, &req); err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_json", "Dữ liệu xác thực không hợp lệ.")
		return
	}

	var existingToken string
	if c, err := r.Cookie(auth.SessionCookieName); err == nil {
		existingToken = c.Value
	}

	sess, rawToken, err := s.auth.VerifyOTP(r.Context(), req.Email, req.Code, existingToken)
	if err != nil {
		switch {
		case errors.Is(err, auth.ErrOTPDisabled):
			writeError(w, r, http.StatusServiceUnavailable, "otp_disabled", "Đăng nhập OTP qua email chưa được cấu hình.")
		case errors.Is(err, auth.ErrInvalidOTP):
			s.limiter.RecordFailure(ip)
			writeError(w, r, http.StatusUnauthorized, "invalid_otp", "Mã OTP không đúng hoặc đã hết hạn.")
		default:
			writeError(w, r, http.StatusInternalServerError, "internal_error", "Xác thực OTP thất bại.")
		}
		return
	}

	s.limiter.Reset(ip)
	s.setSessionCookie(w, r, rawToken, int(s.cfg.SessionTTL.Seconds()))
	writeJSON(w, http.StatusOK, map[string]any{
		"authenticated": true,
		"expires_at":    sess.ExpiresAt.UTC().Format(time.RFC3339),
	})
}

func (s *Server) setSessionCookie(w http.ResponseWriter, r *http.Request, value string, maxAge int) {
	http.SetCookie(w, &http.Cookie{
		Name:     auth.SessionCookieName,
		Value:    value,
		Path:     "/",
		Domain:   s.cfg.CookieDomain,
		MaxAge:   maxAge,
		HttpOnly: true,
		Secure:   isSecureRequest(r, s.cfg.CookieSecure),
		SameSite: http.SameSiteLaxMode,
	})
}

func (s *Server) handleBootstrap(w http.ResponseWriter, r *http.Request) {
	var req bootstrapRequest
	if err := decodeJSONLimited(r.Body, 4096, &req); err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_json", "invalid request body")
		return
	}
	if err := s.auth.BootstrapOwner(r.Context(), req.Password); err != nil {
		switch {
		case errors.Is(err, auth.ErrOwnerAlreadyExists):
			writeError(w, r, http.StatusConflict, "owner_already_exists", "owner account already configured")
		case errors.Is(err, auth.ErrWeakPassword):
			writeError(w, r, http.StatusBadRequest, "weak_password", err.Error())
		default:
			writeError(w, r, http.StatusInternalServerError, "internal_error", "bootstrap failed")
		}
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"bootstrapped": true})
}

func (s *Server) handleLogin(w http.ResponseWriter, r *http.Request) {
	ip := clientIP(r)
	if allowed, retryAfter := s.limiter.Allow(ip); !allowed {
		w.Header().Set("Retry-After", strconv.Itoa(int(retryAfter.Seconds())+1))
		writeError(w, r, http.StatusTooManyRequests, "rate_limited", "too many failed login attempts; try again later")
		return
	}

	var req loginRequest
	if err := decodeJSONLimited(r.Body, 4096, &req); err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_json", "invalid request body")
		return
	}

	var existingToken string
	if c, err := r.Cookie(auth.SessionCookieName); err == nil {
		existingToken = c.Value
	}

	sess, rawToken, err := s.auth.Login(r.Context(), req.Password, existingToken)
	if err != nil {
		if errors.Is(err, auth.ErrInvalidCredentials) {
			s.limiter.RecordFailure(ip)
			writeError(w, r, http.StatusUnauthorized, "invalid_credentials", "invalid credentials")
			return
		}
		writeError(w, r, http.StatusInternalServerError, "internal_error", "login failed")
		return
	}

	s.limiter.Reset(ip)
	s.setSessionCookie(w, r, rawToken, int(s.cfg.SessionTTL.Seconds()))

	writeJSON(w, http.StatusOK, map[string]any{
		"authenticated": true,
		"expires_at":    sess.ExpiresAt.UTC().Format(time.RFC3339),
	})
}

func (s *Server) handleLogout(w http.ResponseWriter, r *http.Request) {
	if c, err := r.Cookie(auth.SessionCookieName); err == nil {
		_ = s.auth.Logout(r.Context(), c.Value)
	}
	s.setSessionCookie(w, r, "", -1)
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleGetSession(w http.ResponseWriter, r *http.Request) {
	sess, ok := r.Context().Value(sessionCtxKey).(auth.Session)
	if !ok {
		writeError(w, r, http.StatusUnauthorized, "unauthorized", "authentication required")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"authenticated": true,
		"expires_at":    sess.ExpiresAt.UTC().Format(time.RFC3339),
	})
}

func decodeJSONLimited(body io.ReadCloser, maxBytes int64, dst any) error {
	defer body.Close()
	dec := json.NewDecoder(io.LimitReader(body, maxBytes))
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		return err
	}
	return nil
}
