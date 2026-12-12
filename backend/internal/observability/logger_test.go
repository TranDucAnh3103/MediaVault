package observability

import (
	"bytes"
	"context"
	"log/slog"
	"strings"
	"testing"
)

func TestNewLogger_ScrubsSensitiveAttributes(t *testing.T) {
	var buf bytes.Buffer
	logger := NewLogger(&buf, slog.LevelDebug)

	logger.Info("auth check",
		slog.String("password", "super-secret-password"),
		slog.String("session_token", "raw-token-123"),
		slog.String("cookie_header", "mv_session=abc"),
		slog.String("authorization", "Bearer xyz"),
		slog.String("request_id", "req-42"),
	)

	out := buf.String()
	for _, secret := range []string{"super-secret-password", "raw-token-123", "mv_session=abc", "Bearer xyz"} {
		if strings.Contains(out, secret) {
			t.Fatalf("log output leaked sensitive value %q: %s", secret, out)
		}
	}
	if !strings.Contains(out, "[REDACTED]") {
		t.Fatalf("expected [REDACTED] marker in output: %s", out)
	}
	if !strings.Contains(out, "req-42") {
		t.Fatalf("expected non-sensitive request_id in output: %s", out)
	}
}

func TestRequestIDContext(t *testing.T) {
	id := NewRequestID()
	if len(id) != 32 {
		t.Fatalf("expected 32 hex chars, got %d (%q)", len(id), id)
	}
	ctx := WithRequestID(context.Background(), id)
	if got := RequestIDFromContext(ctx); got != id {
		t.Fatalf("expected %q, got %q", id, got)
	}
}
