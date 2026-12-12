import React from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { motion } from 'motion/react';
import { Button } from '@mui/material';
import { Film, FolderOpen, Home, LogOut, Settings, Upload, WifiOff } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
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
  const online = useOnlineStatus();
  const location = useLocation();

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
                          <span>{item.label}</span>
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
                  <span>{item.label}</span>
                </>
              )}
            </NavLink>
          );
        })}
      </nav>
    </div>
  );
}
