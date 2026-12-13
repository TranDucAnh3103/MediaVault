import React, { useMemo } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { CssBaseline, ThemeProvider } from '@mui/material';
import { MotionConfig } from 'motion/react';
import { AppShell } from './components/AppShell';
import { StatePanel } from './components/StatePanel';
import { AuthProvider, useAuth } from './context/AuthContext';
import { SettingsProvider } from './context/SettingsContext';
import { ThemeModeProvider, useThemeMode } from './context/ThemeContext';
import { UploadQueueProvider } from './context/UploadQueueContext';
import { AdminPage } from './pages/AdminPage';
import { CollectionsPage } from './pages/CollectionsPage';
import { ComicReaderPage } from './pages/ComicReaderPage';
import { ComicsPage } from './pages/ComicsPage';
import { HistoryPage } from './pages/HistoryPage';
import { HomePage } from './pages/HomePage';
import { ImageViewerPage } from './pages/ImageViewerPage';
import { ImagesPage } from './pages/ImagesPage';
import { LibraryPage } from './pages/LibraryPage';
import { SearchResultsPage } from './pages/SearchResultsPage';
import { LoginPage } from './pages/LoginPage';
import { ManageComicDetailPage } from './pages/ManageComicDetailPage';
import { ManagePage } from './pages/ManagePage';
import { ManageVideoDetailPage } from './pages/ManageVideoDetailPage';
import { ShortsPage } from './pages/ShortsPage';
import { UploadPage } from './pages/UploadPage';
import { WatchPage } from './pages/WatchPage';
import { createYouTubeTheme } from './theme/youtubeTheme';

function ProtectedShell({ children }: { children: React.ReactNode }) {
  const { status, errorMessage, refreshSession } = useAuth();

  if (status === 'loading') {
    return (
      <main className="auth-wrap">
        <StatePanel kind="loading" title="Đang kiểm tra phiên" message="Đang xác thực phiên chủ sở hữu..." />
      </main>
    );
  }

  if (status === 'offline_error') {
    return (
      <AppShell>
        <StatePanel
          kind="offline"
          title="Không kết nối được máy chủ"
          message={errorMessage || 'Ngoại tuyến: không thể xác minh phiên đăng nhập với API MediaVault.'}
          onRetry={() => void refreshSession()}
        />
      </AppShell>
    );
  }

  if (status === 'unauthenticated') {
    return <Navigate to="/login" replace />;
  }

  return <AppShell>{children}</AppShell>;
}

export function AppRoutes() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/" element={<ProtectedShell><HomePage /></ProtectedShell>} />
      <Route path="/shorts" element={<ProtectedShell><ShortsPage /></ProtectedShell>} />
      <Route path="/shorts/:id" element={<ProtectedShell><ShortsPage /></ProtectedShell>} />
      <Route path="/comics" element={<ProtectedShell><ComicsPage /></ProtectedShell>} />
      <Route path="/comics/:id" element={<ProtectedShell><ComicReaderPage /></ProtectedShell>} />
      <Route path="/images" element={<ProtectedShell><ImagesPage /></ProtectedShell>} />
      <Route path="/images/:id" element={<ProtectedShell><ImageViewerPage /></ProtectedShell>} />
      <Route path="/search" element={<ProtectedShell><SearchResultsPage /></ProtectedShell>} />
      <Route path="/library" element={<ProtectedShell><LibraryPage /></ProtectedShell>} />
      <Route path="/manage" element={<ProtectedShell><ManagePage /></ProtectedShell>} />
      <Route path="/manage/videos/:id" element={<ProtectedShell><ManageVideoDetailPage /></ProtectedShell>} />
      <Route path="/manage/comics/:id" element={<ProtectedShell><ManageComicDetailPage /></ProtectedShell>} />
      <Route path="/history" element={<ProtectedShell><HistoryPage /></ProtectedShell>} />
      <Route path="/upload" element={<ProtectedShell><UploadPage /></ProtectedShell>} />
      <Route path="/watch/:id" element={<ProtectedShell><WatchPage /></ProtectedShell>} />
      <Route path="/collections" element={<ProtectedShell><CollectionsPage /></ProtectedShell>} />
      <Route path="/admin" element={<ProtectedShell><AdminPage /></ProtectedShell>} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

function ThemedApp() {
  const { mode } = useThemeMode();
  const theme = useMemo(() => createYouTubeTheme(mode), [mode]);

  return (
    <ThemeProvider theme={theme}>
      <CssBaseline />
      <MotionConfig reducedMotion="user">
        <AuthProvider>
          <SettingsProvider>
            <UploadQueueProvider>
              <BrowserRouter>
                <AppRoutes />
              </BrowserRouter>
            </UploadQueueProvider>
          </SettingsProvider>
        </AuthProvider>
      </MotionConfig>
    </ThemeProvider>
  );
}

export default function App() {
  return (
    <ThemeModeProvider>
      <ThemedApp />
    </ThemeModeProvider>
  );
}
