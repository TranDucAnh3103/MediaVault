import React from 'react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import { motion } from 'motion/react';
import { Button, LinearProgress } from '@mui/material';
import { Film, FolderOpen, Home, LogOut, Settings, Upload, WifiOff } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useUploadQueue } from '../context/UploadQueueContext';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import { SPRING_SELECTION } from '../theme/motionTokens';
import { PageTransition } from './PageMotion';

const navItems = [
  { to: '/', label: 'Trang chủ', icon: Home, end: true },
  { to: '/library', label: 'Thư viện', icon: Film, end: false },
  { to: '/upload', label: 'Tải lên', icon: Upload, end: false },
  { to: '/collections', label: 'Bộ sưu tập', icon: FolderOpen, end: false },
  { to: '/admin', label: 'Hệ thống', icon: Settings, end: false },
];

export function AppShell({ children }: { children: React.ReactNode }) {
  const { logout } = useAuth();
  const { activeEntry, pendingTotalCount, queuedCount } = useUploadQueue();
  const online = useOnlineStatus();
  const location = useLocation();

  const activePct =
    activeEntry && activeEntry.snapshot.expectedSize > 0
      ? Math.min(100, Math.round((activeEntry.snapshot.offset / activeEntry.snapshot.expectedSize) * 100))
      : 0;

  return (
    <div className="app-layout">
      <a className="skip-link" href="#main-content">
        Bỏ qua đến nội dung chính
      </a>

      <aside className="side-nav" aria-label="Điều hướng chính">
        <div>
          <NavLink className="brand-mark" to="/">
            <span className="chip chip--sm" aria-hidden="true">
              <Film size={18} />
            </span>
            <span>MediaVault</span>
          </NavLink>
          <nav aria-label="Menu chính">
            <ul className="nav-list">
              {navItems.map((item) => {
                const Icon = item.icon;
                return (
                  <li key={item.to}>
                    <NavLink to={item.to} end={item.end} className="nav-link">
                      {({ isActive }) => (
                        <>
                          {isActive && (
                            <motion.span
                              layoutId="side-nav-active"
                              className="nav-active-pill"
                              transition={SPRING_SELECTION}
                            />
                          )}
                          <Icon size={18} aria-hidden="true" />
                          <span style={{ flex: 1 }}>{item.label}</span>
                          {item.to === '/upload' && pendingTotalCount > 0 && (
                            <span
                              className="nav-badge tabular"
                              aria-label={`${pendingTotalCount} tệp đang trong hàng đợi tải lên`}
                            >
                              {pendingTotalCount}
                            </span>
                          )}
                        </>
                      )}
                    </NavLink>
                  </li>
                );
              })}
            </ul>
          </nav>
        </div>

        <Button
          type="button"
          onClick={() => void logout()}
          aria-label="Đăng xuất khỏi MediaVault"
          startIcon={<LogOut size={16} aria-hidden="true" />}
          fullWidth
        >
          Đăng xuất
        </Button>
      </aside>

      <div className="main-area">
        {!online && (
          <div className="offline-banner" role="status">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
              <WifiOff size={16} aria-hidden="true" />
              <span>Chế độ ngoại tuyến: Đã tải khung giao diện. Thư viện và phát video cần kết nối máy chủ.</span>
            </span>
          </div>
        )}

        {pendingTotalCount > 0 && location.pathname !== '/upload' && (
          <div className="upload-activity-bar" role="status" aria-live="polite">
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap', fontSize: '0.86rem' }}>
                <strong style={{ color: 'var(--neu-heading)', overflowWrap: 'anywhere' }}>
                  {activeEntry
                    ? `Đang tải lên (${activePct}%): ${activeEntry.file.name}`
                    : `Có ${pendingTotalCount} video trong hàng đợi tải lên`}
                </strong>
                {queuedCount > 0 && (
                  <span className="tabular" style={{ color: 'var(--neu-muted)' }}>
                    Còn {queuedCount} tệp đang chờ
                  </span>
                )}
              </div>
              {activeEntry && (
                <LinearProgress
                  variant="determinate"
                  value={activePct}
                  aria-label={`Tiến độ tải nền ${activeEntry.file.name}`}
                  style={{ marginTop: '6px' }}
                />
              )}
            </div>
            <Button component={Link} to="/upload" size="small" variant="contained" color="primary">
              Xem hàng đợi
            </Button>
          </div>
        )}

        <main id="main-content" className="page-content">
          <PageTransition key={location.pathname}>{children}</PageTransition>
        </main>
      </div>

      <nav className="mobile-bottom-nav" aria-label="Điều hướng di động">
        {navItems.map((item) => {
          const Icon = item.icon;
          return (
            <NavLink key={item.to} to={item.to} end={item.end} className="mobile-nav-link">
              {({ isActive }) => (
                <>
                  {isActive && (
                    <motion.span
                      layoutId="mobile-nav-active"
                      className="nav-active-pill"
                      transition={SPRING_SELECTION}
                    />
                  )}
                  <Icon size={18} aria-hidden="true" />
                  <span>
                    {item.to === '/upload' && pendingTotalCount > 0
                      ? `${item.label} (${pendingTotalCount})`
                      : item.label}
                  </span>
                </>
              )}
            </NavLink>
          );
        })}
      </nav>
    </div>
  );
}
