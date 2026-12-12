package auth

import (
	"context"
	"crypto/rand"
	"crypto/tls"
	"encoding/hex"
	"fmt"
	"html"
	"mime"
	"net"
	"net/smtp"
	"strconv"
	"strings"
	"time"
)

const smtpTimeout = 15 * time.Second

// OTPMailer sends one-time login codes to verified owner email addresses.
type OTPMailer interface {
	SendOTP(ctx context.Context, toEmail, code, requestRef string, ttl time.Duration) error
}

// SMTPConfig holds connection parameters for OxMail / standard SMTP servers.
type SMTPConfig struct {
	Host      string
	Port      int
	Username  string
	Password  string
	FromEmail string
	FromName  string
}

// SMTPMailer delivers OTP codes over SMTP using implicit TLS (465) or STARTTLS (587).
type SMTPMailer struct {
	cfg SMTPConfig
}

// NewSMTPMailer constructs a configured SMTPMailer.
func NewSMTPMailer(cfg SMTPConfig) *SMTPMailer {
	if strings.TrimSpace(cfg.FromEmail) == "" {
		cfg.FromEmail = cfg.Username
	}
	if strings.TrimSpace(cfg.FromName) == "" {
		cfg.FromName = "MediaVault"
	}
	if cfg.Port <= 0 {
		cfg.Port = 587
	}
	return &SMTPMailer{cfg: cfg}
}

// SendOTP sends a UTF-8 multipart OTP email with explicit timeout and TLS verification.
func (m *SMTPMailer) SendOTP(ctx context.Context, toEmail, code, requestRef string, ttl time.Duration) error {
	dialCtx, cancel := context.WithTimeout(ctx, smtpTimeout)
	defer cancel()

	addr := net.JoinHostPort(m.cfg.Host, strconv.Itoa(m.cfg.Port))
	tlsCfg := &tls.Config{
		ServerName: m.cfg.Host,
		MinVersion: tls.VersionTLS12,
	}

	var conn net.Conn
	var err error
	if m.cfg.Port == 465 {
		d := tls.Dialer{
			NetDialer: &net.Dialer{Timeout: smtpTimeout},
			Config:    tlsCfg,
		}
		conn, err = d.DialContext(dialCtx, "tcp", addr)
	} else {
		d := net.Dialer{Timeout: smtpTimeout}
		conn, err = d.DialContext(dialCtx, "tcp", addr)
	}
	if err != nil {
		return fmt.Errorf("dial smtp %s: %w", addr, err)
	}
	if deadline, ok := dialCtx.Deadline(); ok {
		_ = conn.SetDeadline(deadline)
	}

	client, err := smtp.NewClient(conn, m.cfg.Host)
	if err != nil {
		_ = conn.Close()
		return fmt.Errorf("create smtp client: %w", err)
	}
	defer func() {
		_ = client.Close()
	}()

	if m.cfg.Port != 465 {
		if ok, _ := client.Extension("STARTTLS"); !ok {
			return fmt.Errorf("smtp server %s does not advertise STARTTLS", addr)
		}
		if err := client.StartTLS(tlsCfg); err != nil {
			return fmt.Errorf("smtp STARTTLS: %w", err)
		}
	}

	authMethod := smtp.PlainAuth("", m.cfg.Username, m.cfg.Password, m.cfg.Host)
	if err := client.Auth(authMethod); err != nil {
		return fmt.Errorf("smtp auth: %w", err)
	}

	if err := client.Mail(m.cfg.FromEmail); err != nil {
		return fmt.Errorf("smtp MAIL FROM: %w", err)
	}
	if err := client.Rcpt(toEmail); err != nil {
		return fmt.Errorf("smtp RCPT TO: %w", err)
	}

	w, err := client.Data()
	if err != nil {
		return fmt.Errorf("smtp DATA: %w", err)
	}
	msg := buildOTPEmailMessage(m.cfg.FromName, m.cfg.FromEmail, toEmail, code, requestRef, ttl)
	if _, err := w.Write([]byte(msg)); err != nil {
		_ = w.Close()
		return fmt.Errorf("write smtp message: %w", err)
	}
	if err := w.Close(); err != nil {
		return fmt.Errorf("commit smtp message: %w", err)
	}

	return client.Quit()
}

func buildOTPEmailMessage(fromName, fromEmail, toEmail, code, requestRef string, ttl time.Duration) string {
	minutes := int(ttl.Minutes())
	if minutes < 1 {
		minutes = 1
	}

	var rnd [12]byte
	_, _ = rand.Read(rnd[:])
	boundary := "mv-otp-" + hex.EncodeToString(rnd[:])
	msgIDDomain := "stephen.id.vn"
	if _, after, ok := strings.Cut(fromEmail, "@"); ok && after != "" {
		msgIDDomain = after
	}

	refLabel := strings.TrimSpace(requestRef)
	if refLabel == "" {
		refLabel = "OTP"
	}
	subjectText := fmt.Sprintf("Mã OTP MediaVault [#%s · %s]", refLabel, time.Now().Format("15:04"))

	encodedName := mime.BEncoding.Encode("utf-8", strings.ReplaceAll(fromName, `"`, ""))
	encodedSubject := mime.BEncoding.Encode("utf-8", subjectText)

	plainBody := fmt.Sprintf(
		"Mã OTP đăng nhập MediaVault (Phiên #%s): %s\r\n\r\nMã có hiệu lực trong %d phút và chỉ dùng một lần.\r\nNếu bạn không yêu cầu đăng nhập MediaVault, hãy bỏ qua email này.\r\n",
		refLabel, code, minutes,
	)
	htmlBody := fmt.Sprintf(
		`<!DOCTYPE html><html lang="vi"><body style="margin:0;padding:24px;background:#E8E8E8;font-family:system-ui,-apple-system,sans-serif;color:#3F3F46;">`+
			`<div style="max-width:460px;margin:0 auto;background:#F4F5F7;border-radius:20px;padding:28px;border:1px solid #FFFFFF;">`+
			`<div style="font-size:12px;font-weight:700;color:#5B4FD9;letter-spacing:0.08em;margin-bottom:8px;">PHIÊN ĐĂNG NHẬP #%s</div>`+
			`<h2 style="margin:0 0 12px;font-size:20px;color:#27272A;">Mã đăng nhập MediaVault</h2>`+
			`<p style="margin:0 0 18px;font-size:15px;line-height:1.5;color:#52525B;">Sử dụng mã OTP bên dưới để đăng nhập vào thư viện video cá nhân của bạn:</p>`+
			`<div style="padding:16px;border-radius:14px;background:#E8E8E8;text-align:center;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:30px;font-weight:700;letter-spacing:8px;color:#5B4FD9;user-select:all;">%s</div>`+
			`<p style="margin:18px 0 0;font-size:13px;line-height:1.5;color:#71717A;">Mã có hiệu lực trong <strong>%d phút</strong> và chỉ dùng 1 lần. Không chia sẻ mã này với người khác.</p>`+
			`</div></body></html>`,
		html.EscapeString(refLabel), html.EscapeString(code), minutes,
	)

	var sb strings.Builder
	sb.WriteString(fmt.Sprintf("From: %s <%s>\r\n", encodedName, fromEmail))
	sb.WriteString(fmt.Sprintf("To: <%s>\r\n", toEmail))
	sb.WriteString(fmt.Sprintf("Subject: %s\r\n", encodedSubject))
	sb.WriteString(fmt.Sprintf("Date: %s\r\n", time.Now().UTC().Format(time.RFC1123Z)))
	sb.WriteString(fmt.Sprintf("Message-ID: <%s@%s>\r\n", hex.EncodeToString(rnd[:]), msgIDDomain))
	sb.WriteString("MIME-Version: 1.0\r\n")
	sb.WriteString(fmt.Sprintf("Content-Type: multipart/alternative; boundary=\"%s\"\r\n\r\n", boundary))

	sb.WriteString(fmt.Sprintf("--%s\r\n", boundary))
	sb.WriteString("Content-Type: text/plain; charset=UTF-8\r\n")
	sb.WriteString("Content-Transfer-Encoding: 8bit\r\n\r\n")
	sb.WriteString(plainBody)
	sb.WriteString("\r\n")

	sb.WriteString(fmt.Sprintf("--%s\r\n", boundary))
	sb.WriteString("Content-Type: text/html; charset=UTF-8\r\n")
	sb.WriteString("Content-Transfer-Encoding: 8bit\r\n\r\n")
	sb.WriteString(htmlBody)
	sb.WriteString("\r\n")

	sb.WriteString(fmt.Sprintf("--%s--\r\n", boundary))
	return sb.String()
}
