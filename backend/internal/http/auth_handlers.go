package httpapi

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"time"

	"mediavault/internal/auth"
)

type bootstrapRequest struct {
	Password string `json:"password"`
}

type loginRequest struct {
	Password string `json:"password"`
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
	http.SetCookie(w, &http.Cookie{
		Name:     auth.SessionCookieName,
		Value:    rawToken,
		Path:     "/",
		Domain:   s.cfg.CookieDomain,
		MaxAge:   int(s.cfg.SessionTTL.Seconds()),
		HttpOnly: true,
		Secure:   isSecureRequest(r, s.cfg.CookieSecure),
		SameSite: http.SameSiteLaxMode,
	})

	writeJSON(w, http.StatusOK, map[string]any{
		"authenticated": true,
		"expires_at":    sess.ExpiresAt.UTC().Format(time.RFC3339),
	})
}

func (s *Server) handleLogout(w http.ResponseWriter, r *http.Request) {
	if c, err := r.Cookie(auth.SessionCookieName); err == nil {
		_ = s.auth.Logout(r.Context(), c.Value)
	}
	http.SetCookie(w, &http.Cookie{
		Name:     auth.SessionCookieName,
		Value:    "",
		Path:     "/",
		Domain:   s.cfg.CookieDomain,
		MaxAge:   -1,
		HttpOnly: true,
		Secure:   isSecureRequest(r, s.cfg.CookieSecure),
		SameSite: http.SameSiteLaxMode,
	})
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
