import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { ApiError, OfflineError, api } from '../api/client';

export type AuthStatus = 'loading' | 'authenticated' | 'unauthenticated' | 'offline_error';

interface AuthContextValue {
  status: AuthStatus;
  errorMessage: string | null;
  refreshSession: () => Promise<void>;
  verifyOtp: (email: string, code: string) => Promise<void>;
  login: (password: string) => Promise<void>;
  bootstrap: (password: string) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [status, setStatus] = useState<AuthStatus>('loading');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const refreshSession = useCallback(async () => {
    setErrorMessage(null);
    try {
      await api.getSession();
      setStatus('authenticated');
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setStatus('unauthenticated');
        return;
      }
      if (err instanceof OfflineError) {
        setStatus('offline_error');
        setErrorMessage('Cannot reach MediaVault API. Check LAN/Tailscale or network connection.');
        return;
      }
      setStatus('offline_error');
      setErrorMessage(err instanceof Error ? err.message : 'Session verification failed');
    }
  }, []);

  useEffect(() => {
    void refreshSession();
  }, [refreshSession]);

  const verifyOtp = useCallback(async (email: string, code: string) => {
    await api.verifyLoginOtp(email, code);
    setErrorMessage(null);
    setStatus('authenticated');
  }, []);

  const login = useCallback(async (password: string) => {
    await api.login(password);
    setErrorMessage(null);
    setStatus('authenticated');
  }, []);

  const bootstrap = useCallback(async (password: string) => {
    await api.bootstrapOwner(password);
    await api.login(password);
    setErrorMessage(null);
    setStatus('authenticated');
  }, []);

  const logout = useCallback(async () => {
    try {
      await api.logout();
    } finally {
      setStatus('unauthenticated');
    }
  }, []);

  return (
    <AuthContext.Provider value={{ status, errorMessage, refreshSession, verifyOtp, login, bootstrap, logout }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
