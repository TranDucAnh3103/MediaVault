import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AuthProvider } from '../context/AuthContext';
import { LoginPage } from '../pages/LoginPage';

describe('LoginPage passwordless Gmail OTP flow', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('signs in with Gmail OTP without rendering a password input', async () => {
    let authed = false;
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/api/v1/auth/session')) {
        if (authed) {
          return new Response(
            JSON.stringify({ authenticated: true, expires_at: '2026-12-19T00:00:00Z' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({ error: { code: 'unauthorized', message: 'auth required', request_id: 'r1' } }),
          { status: 401, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/api/v1/auth/methods')) {
        return new Response(JSON.stringify({ otp_enabled: true, password_enabled: false }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/api/v1/auth/otp/request')) {
        expect(JSON.parse(String(init?.body))).toEqual({ email: 'tranducanh31032006@gmail.com' });
        return new Response(
          JSON.stringify({ sent: true, request_ref: 'A7K2', expires_in_seconds: 300, cooldown_seconds: 60 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/api/v1/auth/otp/verify')) {
        expect(JSON.parse(String(init?.body))).toEqual({
          email: 'tranducanh31032006@gmail.com',
          code: '123456',
        });
        authed = true;
        return new Response(
          JSON.stringify({ authenticated: true, expires_at: '2026-12-19T00:00:00Z' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    render(
      <MemoryRouter>
        <AuthProvider>
          <LoginPage />
        </AuthProvider>
      </MemoryRouter>,
    );

    const emailInput = await screen.findByLabelText(/Địa chỉ Gmail/i);
    expect(screen.queryByLabelText(/Mật khẩu/i)).toBeNull();

    fireEvent.change(emailInput, { target: { value: 'TranDucAnh31032006@gmail.com' } });
    fireEvent.click(screen.getByRole('button', { name: /Gửi mã OTP qua Gmail/i }));

    const otpInput = await screen.findByLabelText(/Mã OTP 6 chữ số/i);
    fireEvent.change(otpInput, { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: /Xác nhận & Đăng nhập/i }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/api/v1/auth/otp/verify'),
        expect.anything(),
      );
    });
  });
});
