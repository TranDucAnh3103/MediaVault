import React, { useState } from 'react';
import { Navigate } from 'react-router-dom';
import { Button, Paper, TextField } from '@mui/material';
import { Film, Lock } from 'lucide-react';
import { ApiError, OfflineError } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { isImeComposing } from '../utils/format';

export function LoginPage() {
  const { status, login, bootstrap } = useAuth();
  const [mode, setMode] = useState<'login' | 'bootstrap'>('login');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (status === 'authenticated') {
    return <Navigate to="/" replace />;
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (submitting) return;
    setError(null);

    if (mode === 'bootstrap' && password.length < 12) {
      setError('Mật khẩu chủ sở hữu cần ít nhất 12 ký tự.');
      return;
    }

    setSubmitting(true);
    try {
      if (mode === 'bootstrap') {
        await bootstrap(password);
      } else {
        await login(password);
      }
    } catch (err) {
      if (err instanceof OfflineError) {
        setError('Không thể kết nối máy chủ. Kiểm tra lại mạng LAN hoặc Tailscale.');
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
      <Paper component="section" className="auth-panel" aria-labelledby="auth-heading">
        <div style={{ display: 'flex', alignItems: 'center', gap: '14px', marginBottom: '20px' }}>
          <span className="chip" aria-hidden="true">
            <Film size={22} />
          </span>
          <h1 id="auth-heading" style={{ margin: 0, fontSize: '1.45rem' }}>
            {mode === 'login' ? 'Đăng nhập MediaVault' : 'Khởi tạo tài khoản chủ'}
          </h1>
        </div>

        <p style={{ margin: '0 0 22px', color: 'var(--neu-text)', fontSize: '0.94rem' }}>
          {mode === 'login'
            ? 'Thư viện video riêng tư cá nhân. Nhập mật khẩu để tiếp tục.'
            : 'Thiết lập lần đầu tạo tài khoản chủ sở hữu duy nhất (tối thiểu 12 ký tự).'}
        </p>

        <form onSubmit={(e) => void handleSubmit(e)} style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
          <div className="field">
            <label className="field-label" htmlFor="owner-password">
              Mật khẩu chủ sở hữu
            </label>
            <TextField
              id="owner-password"
              type="password"
              fullWidth
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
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
            <div className="state-panel error" style={{ padding: '14px' }} role="alert">
              <span style={{ color: 'var(--danger)', fontWeight: 600 }}>{error}</span>
            </div>
          )}

          <Button
            type="submit"
            variant="contained"
            color="primary"
            disabled={submitting}
            startIcon={<Lock size={18} aria-hidden="true" />}
          >
            {submitting ? 'Đang xác thực...' : mode === 'login' ? 'Đăng nhập' : 'Tạo mật khẩu & đăng nhập'}
          </Button>
        </form>

        <div style={{ marginTop: '18px', display: 'flex', justifyContent: 'flex-start' }}>
          <Button
            type="button"
            size="small"
            onClick={() => {
              setError(null);
              setMode(mode === 'login' ? 'bootstrap' : 'login');
            }}
          >
            {mode === 'login' ? 'Chạy lần đầu chưa có mật khẩu?' : 'Quay lại đăng nhập'}
          </Button>
        </div>
      </Paper>
    </main>
  );
}
