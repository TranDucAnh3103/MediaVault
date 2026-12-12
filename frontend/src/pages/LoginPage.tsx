import React, { useEffect, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { Button, TextField } from '@mui/material';
import { motion, useReducedMotion } from 'motion/react';
import { ArrowLeft, KeyRound, Lock, Mail, Play, RotateCw, ShieldCheck } from 'lucide-react';
import { ApiError, OfflineError, api } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { TAB_TRANSITION } from '../theme/motionTokens';
import { isImeComposing } from '../utils/format';

export function LoginPage() {
  const { status, verifyOtp, login, bootstrap } = useAuth();
  const prefersReducedMotion = useReducedMotion();

  const [otpEnabled, setOtpEnabled] = useState(true);
  const [otpStep, setOtpStep] = useState<'email' | 'code'>('email');
  const [email, setEmail] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [requestRef, setRequestRef] = useState('');
  const [cooldownSeconds, setCooldownSeconds] = useState(0);
  const [ttlMinutes, setTtlMinutes] = useState(5);

  const [passwordMode, setPasswordMode] = useState<'login' | 'bootstrap'>('login');
  const [password, setPassword] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    api
      .getAuthMethods()
      .then((res) => {
        if (!active) return;
        setOtpEnabled(res.otp_enabled);
      })
      .catch(() => {
        // Keep Gmail OTP default when offline; submission handlers report network errors.
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (cooldownSeconds <= 0) return;
    const timer = window.setInterval(() => {
      setCooldownSeconds((prev) => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldownSeconds]);

  if (status === 'authenticated') {
    return <Navigate to="/" replace />;
  }

  async function requestOtpForEmail(targetEmail: string) {
    setError(null);
    setInfoMessage(null);
    const trimmed = targetEmail.trim().toLowerCase();
    if (!trimmed || !trimmed.includes('@')) {
      setError('Vui lòng nhập địa chỉ Gmail hợp lệ.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await api.requestLoginOtp(trimmed);
      setEmail(trimmed);
      setRequestRef(res.request_ref || '');
      setTtlMinutes(Math.max(1, Math.round(res.expires_in_seconds / 60)));
      setCooldownSeconds(Math.max(0, res.cooldown_seconds));
      setOtpStep('code');
      setOtpCode('');
      setInfoMessage(
        res.request_ref
          ? `Đã gửi mã OTP [#${res.request_ref}] tới ${trimmed}. Hãy mở email có tiêu đề chứa [#${res.request_ref}] trong Gmail.`
          : `Đã gửi mã OTP 6 chữ số tới ${trimmed}. Vui lòng kiểm tra hộp thư Gmail.`,
      );
    } catch (err) {
      if (err instanceof OfflineError) {
        setError('Không thể kết nối máy chủ MediaVault. Kiểm tra kết nối mạng.');
      } else if (err instanceof ApiError) {
        if (err.code === 'otp_disabled') {
          setOtpEnabled(false);
          setError('Máy chủ chưa bật đăng nhập OTP, đã chuyển sang nhập mật khẩu.');
        } else if (err.code === 'otp_cooldown') {
          const secMatch = err.message.match(/(\d+)\s*giây/);
          if (secMatch) {
            setCooldownSeconds(Number(secMatch[1]));
          }
          setEmail(trimmed);
          setOtpStep('code');
          setInfoMessage('Bạn đã yêu cầu mã OTP trước đó. Có thể nhập mã đã nhận trong Gmail ngay bên dưới.');
        } else {
          setError(err.message);
        }
      } else {
        setError('Không thể gửi mã OTP. Vui lòng thử lại.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function handleEmailSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (submitting) return;
    await requestOtpForEmail(email);
  }

  function handleManualCodeStep() {
    setError(null);
    const trimmed = email.trim().toLowerCase();
    if (!trimmed || !trimmed.includes('@')) {
      setError('Vui lòng nhập địa chỉ Gmail trước khi chuyển sang nhập mã.');
      return;
    }
    setEmail(trimmed);
    setRequestRef('');
    setInfoMessage(`Nhập mã OTP 6 chữ số đã nhận tại Gmail ${trimmed}.`);
    setOtpStep('code');
  }

  async function handleOtpVerifySubmit(e: React.FormEvent) {
    e.preventDefault();
    if (submitting) return;
    setError(null);

    const cleaned = otpCode.replace(/\D/g, '');
    if (cleaned.length !== 6) {
      setError('Vui lòng nhập đủ mã OTP gồm 6 chữ số.');
      return;
    }

    setSubmitting(true);
    try {
      await verifyOtp(email, cleaned);
    } catch (err) {
      if (err instanceof OfflineError) {
        setError('Không thể kết nối máy chủ MediaVault. Kiểm tra kết nối mạng.');
      } else if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('Xác thực OTP thất bại.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function handlePasswordSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (submitting) return;
    setError(null);

    if (passwordMode === 'bootstrap' && password.length < 12) {
      setError('Mật khẩu chủ sở hữu cần ít nhất 12 ký tự.');
      return;
    }

    setSubmitting(true);
    try {
      if (passwordMode === 'bootstrap') {
        await bootstrap(password);
      } else {
        await login(password);
      }
    } catch (err) {
      if (err instanceof OfflineError) {
        setError('Không thể kết nối máy chủ MediaVault. Kiểm tra lại mạng.');
      } else if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('Xác thực thất bại.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="auth-wrap">
      <section className="auth-panel" aria-labelledby="auth-heading">
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '16px' }}>
          <span className="yt-brand-badge" aria-hidden="true">
            <Play size={14} fill="currentColor" />
          </span>
          <h1 id="auth-heading" style={{ margin: 0, fontSize: '1.35rem' }}>
            {otpEnabled
              ? 'Đăng nhập bằng Gmail'
              : passwordMode === 'login'
                ? 'Đăng nhập MediaVault'
                : 'Khởi tạo tài khoản chủ'}
          </h1>
        </div>

        <p style={{ margin: '0 0 20px', color: 'var(--text-secondary)', fontSize: '0.92rem' }}>
          {otpEnabled
            ? otpStep === 'email'
              ? 'Nhập địa chỉ Gmail được cấp quyền để nhận mã OTP xác thực một lần, không cần mật khẩu.'
              : requestRef
                ? `Nhập mã OTP 6 chữ số trong email phiên #${requestRef} (hiệu lực ${ttlMinutes} phút).`
                : `Nhập mã OTP 6 chữ số đã gửi tới ${email} (hiệu lực ${ttlMinutes} phút).`
            : passwordMode === 'login'
              ? 'Thư viện video riêng tư cá nhân. Nhập mật khẩu để tiếp tục.'
              : 'Thiết lập lần đầu tạo tài khoản chủ sở hữu duy nhất (tối thiểu 12 ký tự).'}
        </p>

        {otpEnabled ? (
          <motion.div
            key={otpStep}
            initial={prefersReducedMotion ? { opacity: 1 } : { opacity: 0, x: otpStep === 'code' ? 12 : -12 }}
            animate={{ opacity: 1, x: 0 }}
            transition={prefersReducedMotion ? { duration: 0 } : TAB_TRANSITION}
          >
            {otpStep === 'email' ? (
              <form
                onSubmit={(e) => void handleEmailSubmit(e)}
                style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}
              >
                <div className="field">
                  <label className="field-label" htmlFor="owner-gmail">
                    Địa chỉ Gmail
                  </label>
                  <TextField
                    id="owner-gmail"
                    type="email"
                    size="small"
                    fullWidth
                    autoComplete="email"
                    placeholder="example@gmail.com"
                    slotProps={{ htmlInput: { inputMode: 'email' } }}
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && isImeComposing(e)) {
                        e.preventDefault();
                      }
                    }}
                    required
                  />
                </div>

                {error && (
                  <div className="state-panel error" style={{ padding: '12px' }} role="alert">
                    <span style={{ color: 'var(--danger)', fontWeight: 600 }}>{error}</span>
                  </div>
                )}

                <Button
                  type="submit"
                  variant="contained"
                  color="primary"
                  disabled={submitting}
                  startIcon={<Mail size={17} aria-hidden="true" />}
                >
                  {submitting ? 'Đang gửi mã OTP...' : 'Gửi mã OTP qua Gmail'}
                </Button>

                <div style={{ display: 'flex', justifyContent: 'flex-start' }}>
                  <Button
                    type="button"
                    size="small"
                    disabled={submitting}
                    startIcon={<KeyRound size={14} aria-hidden="true" />}
                    onClick={handleManualCodeStep}
                  >
                    Đã có mã OTP trong Gmail? Nhập ngay
                  </Button>
                </div>
              </form>
            ) : (
              <form
                onSubmit={(e) => void handleOtpVerifySubmit(e)}
                style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}
              >
                <div
                  className="yt-subpanel"
                  style={{
                    padding: '10px 14px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '10px',
                    flexWrap: 'wrap',
                  }}
                >
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                    <span style={{ fontWeight: 600, fontSize: '0.9rem' }}>{email}</span>
                    {requestRef && (
                      <span className="mono" style={{ fontSize: '0.78rem', color: 'var(--link-color)', fontWeight: 600 }}>
                        Mã phiên: #{requestRef}
                      </span>
                    )}
                  </div>
                  <Button
                    type="button"
                    size="small"
                    disabled={submitting}
                    startIcon={<ArrowLeft size={14} aria-hidden="true" />}
                    onClick={() => {
                      setError(null);
                      setInfoMessage(null);
                      setOtpStep('email');
                    }}
                  >
                    Đổi Gmail
                  </Button>
                </div>

                <div className="field">
                  <label className="field-label" htmlFor="otp-code">
                    Mã OTP 6 chữ số
                  </label>
                  <TextField
                    id="otp-code"
                    type="text"
                    size="small"
                    fullWidth
                    autoComplete="one-time-code"
                    placeholder="000000"
                    slotProps={{
                      htmlInput: {
                        inputMode: 'numeric',
                        maxLength: 6,
                        pattern: '[0-9]{6}',
                        style: {
                          textAlign: 'center',
                          fontFamily: '"IBM Plex Mono", ui-monospace, monospace',
                          fontSize: '1.4rem',
                          fontWeight: 700,
                          letterSpacing: '0.45em',
                          fontVariantNumeric: 'tabular-nums',
                        },
                      },
                    }}
                    value={otpCode}
                    onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && isImeComposing(e)) {
                        e.preventDefault();
                      }
                    }}
                    required
                  />
                </div>

                {infoMessage && !error && (
                  <div className="yt-subpanel" style={{ padding: '10px 12px' }} role="status">
                    <span style={{ color: 'var(--text-secondary)', fontSize: '0.86rem' }}>{infoMessage}</span>
                  </div>
                )}

                {error && (
                  <div className="state-panel error" style={{ padding: '12px' }} role="alert">
                    <span style={{ color: 'var(--danger)', fontWeight: 600 }}>{error}</span>
                  </div>
                )}

                <Button
                  type="submit"
                  variant="contained"
                  color="primary"
                  disabled={submitting || otpCode.length !== 6}
                  startIcon={<ShieldCheck size={17} aria-hidden="true" />}
                >
                  {submitting ? 'Đang xác thực...' : 'Xác nhận & Đăng nhập'}
                </Button>

                <div style={{ display: 'flex', justifyContent: 'flex-start' }}>
                  <Button
                    type="button"
                    size="small"
                    disabled={submitting || cooldownSeconds > 0}
                    startIcon={<RotateCw size={14} aria-hidden="true" />}
                    onClick={() => void requestOtpForEmail(email)}
                  >
                    {cooldownSeconds > 0
                      ? `Gửi lại mã sau ${cooldownSeconds}s`
                      : 'Gửi lại mã OTP'}
                  </Button>
                </div>
              </form>
            )}
          </motion.div>
        ) : (
          <>
            <form
              onSubmit={(e) => void handlePasswordSubmit(e)}
              style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}
            >
              <div className="field">
                <label className="field-label" htmlFor="owner-password">
                  Mật khẩu chủ sở hữu
                </label>
                <TextField
                  id="owner-password"
                  type="password"
                  size="small"
                  fullWidth
                  autoComplete={passwordMode === 'login' ? 'current-password' : 'new-password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && isImeComposing(e)) {
                      e.preventDefault();
                    }
                  }}
                  required
                />
              </div>

              {error && (
                <div className="state-panel error" style={{ padding: '12px' }} role="alert">
                  <span style={{ color: 'var(--danger)', fontWeight: 600 }}>{error}</span>
                </div>
              )}

              <Button
                type="submit"
                variant="contained"
                color="primary"
                disabled={submitting}
                startIcon={<Lock size={17} aria-hidden="true" />}
              >
                {submitting
                  ? 'Đang xác thực...'
                  : passwordMode === 'login'
                    ? 'Đăng nhập'
                    : 'Tạo mật khẩu & đăng nhập'}
              </Button>
            </form>

            <div style={{ marginTop: '16px', display: 'flex', justifyContent: 'flex-start' }}>
              <Button
                type="button"
                size="small"
                onClick={() => {
                  setError(null);
                  setPasswordMode(passwordMode === 'login' ? 'bootstrap' : 'login');
                }}
              >
                {passwordMode === 'login' ? 'Chạy lần đầu chưa có mật khẩu?' : 'Quay lại đăng nhập'}
              </Button>
            </div>
          </>
        )}
      </section>
    </main>
  );
}
