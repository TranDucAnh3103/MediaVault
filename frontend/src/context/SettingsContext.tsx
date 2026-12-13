import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api } from '../api/client';
import type { ClientSettings } from '../api/types';
import { useAuth } from './AuthContext';

export const DEFAULT_CLIENT_SETTINGS: ClientSettings = {
  stream_chunk_mb: 4,
  x2_boost_multiplier: 1.5,
  default_playback_rate: 1,
  autoplay_next_default: true,
  thumbnail_preset: 'balanced',
  library_page_size: 24,
  comics_page_size: 24,
  images_page_size: 36,
  comic_window_size: 10,
  comic_default_mode: 'strip',
  upload_chunk_mb: 4,
  comic_upload_batch_files: 4,
  comic_upload_batch_mb: 16,
};

interface SettingsContextValue {
  settings: ClientSettings;
  loading: boolean;
  refreshSettings: () => Promise<void>;
}

const SettingsContext = createContext<SettingsContextValue>({
  settings: DEFAULT_CLIENT_SETTINGS,
  loading: false,
  refreshSettings: async () => {},
});

export function SettingsProvider({ children }: { children: React.ReactNode }) {
  const { status } = useAuth();
  const [settings, setSettings] = useState<ClientSettings>(DEFAULT_CLIENT_SETTINGS);
  const [loading, setLoading] = useState(false);

  const refreshSettings = useCallback(async () => {
    setLoading(true);
    try {
      const next = await api.getClientSettings();
      setSettings((prev) => ({ ...prev, ...next }));
    } catch {
      // Fall back to safe defaults when offline or unauthenticated
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (status === 'authenticated') {
      void refreshSettings();
    } else if (status === 'unauthenticated') {
      setSettings(DEFAULT_CLIENT_SETTINGS);
    }
  }, [refreshSettings, status]);

  const value = useMemo<SettingsContextValue>(
    () => ({ settings, loading, refreshSettings }),
    [loading, refreshSettings, settings],
  );

  return <SettingsContext.Provider value={value}>{children}</SettingsContext.Provider>;
}

export function useClientSettings(): SettingsContextValue {
  return useContext(SettingsContext);
}
