import React, { useEffect, useRef, useState } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import { Button, LinearProgress } from '@mui/material';
import {
  BookOpen,
  Film,
  FolderKanban,
  Heart,
  History,
  Home,
  ListVideo,
  LogOut,
  Menu,
  Moon,
  Play,
  Search,
  Settings,
  Smartphone,
  Sun,
  Upload,
  WifiOff,
  X,
} from 'lucide-react';
import { api } from '../api/client';
import type { Collection } from '../api/types';
import { useAuth } from '../context/AuthContext';
import { useThemeMode } from '../context/ThemeContext';
import { useUploadQueue } from '../context/UploadQueueContext';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import { isEditableElement, isImeComposing } from '../utils/format';
import { PageTransition } from './PageMotion';

export function AppShell({ children }: { children: React.ReactNode }) {
  const { logout } = useAuth();
  const { mode, toggleMode } = useThemeMode();
  const { activeEntry, pendingTotalCount, queuedCount } = useUploadQueue();
  const online = useOnlineStatus();
  const location = useLocation();
  const navigate = useNavigate();

  const isOverlayRoute =
    location.pathname.startsWith('/watch/') || location.pathname.startsWith('/shorts');

  const [sidebarExpanded, setSidebarExpanded] = useState(true);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [pinnedCollections, setPinnedCollections] = useState<Collection[]>([]);
  const [searchQuery, setSearchQuery] = useState(() => {
    const sp = new URLSearchParams(location.search);
    return location.pathname === '/library' ? sp.get('q') || '' : '';
  });
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setDrawerOpen(false);
  }, [location.pathname, location.search]);

  useEffect(() => {
    if (location.pathname === '/library') {
      const sp = new URLSearchParams(location.search);
      setSearchQuery(sp.get('q') || '');
    }
  }, [location.pathname, location.search]);

  useEffect(() => {
    let active = true;
    api
      .listCollections()
      .then((res) => {
        if (!active) return;
        setPinnedCollections((res.items || []).filter((c) => c.pinned));
      })
      .catch(() => {
        // Ignore offline/sidebar errors
      });
    return () => {
      active = false;
    };
  }, [location.pathname]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey && !isEditableElement(e.target)) {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
      if (e.key === 'Escape' && drawerOpen) {
        setDrawerOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [drawerOpen]);

  function handleMenuToggle() {
    const isMobile = typeof window !== 'undefined' && window.innerWidth <= 767;
    if (isOverlayRoute || isMobile) {
      setDrawerOpen((o) => !o);
    } else {
      setSidebarExpanded((s) => !s);
    }
  }

  function handleSearchSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = searchQuery.trim();
    if (trimmed) {
      navigate(`/library?q=${encodeURIComponent(trimmed)}`);
    } else {
      navigate('/library');
    }
  }

  const activePct =
    activeEntry && activeEntry.snapshot.expectedSize > 0
      ? Math.min(100, Math.round((activeEntry.snapshot.offset / activeEntry.snapshot.expectedSize) * 100))
      : 0;

  const isFavoriteView =
    location.pathname === '/library' && new URLSearchParams(location.search).get('favorite') === 'true';

  const sidebarIsMini = !isOverlayRoute && !sidebarExpanded;
  const showPersistentSidebar = !isOverlayRoute;
  const showDrawerSidebar = drawerOpen;

  const renderSidebarContent = (mini: boolean) => (
    <>
      <div className="yt-nav-section yt-desktop-only">
        <NavLink to="/" end className="yt-nav-item" title={mini ? 'Trang chủ' : undefined}>
          <Home size={20} aria-hidden="true" />
          <span className="yt-nav-item-label">Trang chủ</span>
        </NavLink>
        <NavLink to="/shorts" className="yt-nav-item" title={mini ? 'Shorts' : undefined}>
          <Smartphone size={20} aria-hidden="true" />
          <span className="yt-nav-item-label">Shorts</span>
        </NavLink>
        <NavLink to="/comics" className="yt-nav-item" title={mini ? 'Truyện' : undefined}>
          <BookOpen size={20} aria-hidden="true" />
          <span className="yt-nav-item-label">Truyện</span>
        </NavLink>
        <NavLink
          to="/library"
          end
          className={({ isActive }) => `yt-nav-item ${isActive && !isFavoriteView ? 'is-active' : ''}`}
          title={mini ? 'Thư viện' : undefined}
        >
          <Film size={20} aria-hidden="true" />
          <span className="yt-nav-item-label">Thư viện</span>
        </NavLink>
      </div>

      <div className="yt-nav-section">
        {!mini && <div className="yt-nav-heading">Của tôi</div>}
        <NavLink to="/history" className="yt-nav-item" title={mini ? 'Lịch sử xem' : undefined}>
          <History size={20} aria-hidden="true" />
          <span className="yt-nav-item-label">Lịch sử xem</span>
        </NavLink>
        <NavLink to="/collections" className="yt-nav-item" title={mini ? 'Danh sách phát' : undefined}>
          <ListVideo size={20} aria-hidden="true" />
          <span className="yt-nav-item-label">Danh sách phát</span>
        </NavLink>
        <Link
          to="/library?favorite=true"
          className={`yt-nav-item ${isFavoriteView ? 'is-active' : ''}`}
          title={mini ? 'Video đã thích' : undefined}
        >
          <Heart size={20} aria-hidden="true" />
          <span className="yt-nav-item-label">Video đã thích</span>
        </Link>
        {!mini &&
          pinnedCollections.map((col) => (
            <Link
              key={col.id}
              to={`/library?collection_id=${encodeURIComponent(col.id)}`}
              className="yt-nav-item"
            >
              <ListVideo size={18} aria-hidden="true" />
              <span className="yt-nav-item-label">{col.name}</span>
            </Link>
          ))}
      </div>

      <div className="yt-nav-section">
        {!mini && <div className="yt-nav-heading">Kho cá nhân</div>}
        <NavLink to="/manage" className="yt-nav-item yt-desktop-only" title={mini ? 'Quản lý' : undefined}>
          <FolderKanban size={20} aria-hidden="true" />
          <span className="yt-nav-item-label">Quản lý</span>
        </NavLink>
        <NavLink to="/upload" className="yt-nav-item" title={mini ? 'Tải lên / Drive' : undefined}>
          <Upload size={20} aria-hidden="true" />
          <span className="yt-nav-item-label">Tải lên / Drive</span>
          {!mini && pendingTotalCount > 0 && (
            <span className="yt-badge-count tabular" aria-label={`${pendingTotalCount} tệp đang tải`}>
              {pendingTotalCount}
            </span>
          )}
        </NavLink>
        <NavLink to="/admin" className="yt-nav-item" title={mini ? 'Hệ thống' : undefined}>
          <Settings size={20} aria-hidden="true" />
          <span className="yt-nav-item-label">Hệ thống</span>
        </NavLink>
        <button
          type="button"
          className="yt-nav-item yt-mobile-only"
          style={{ border: 0, background: 'transparent', width: '100%', textAlign: 'left', cursor: 'pointer', font: 'inherit' }}
          onClick={() => void logout()}
        >
          <LogOut size={20} aria-hidden="true" />
          <span className="yt-nav-item-label">Đăng xuất</span>
        </button>
      </div>
    </>
  );

  return (
    <div>
      <a className="skip-link" href="#main-content">
        Bỏ qua đến nội dung chính
      </a>

      <header className="yt-header">
        <div className="yt-header-start">
          <button
            type="button"
            className="yt-icon-btn"
            aria-label="Bật tắt thanh điều hướng"
            aria-expanded={isOverlayRoute ? drawerOpen : sidebarExpanded}
            onClick={handleMenuToggle}
          >
            <Menu size={22} aria-hidden="true" />
          </button>
          <Link to="/" className="yt-brand" aria-label="MediaVault Trang chủ">
            <span className="yt-brand-badge" aria-hidden="true">
              <Play size={14} fill="currentColor" />
            </span>
            <span className="yt-brand-text">MediaVault</span>
          </Link>
        </div>

        <form role="search" className="yt-search-form" onSubmit={handleSearchSubmit}>
          <label htmlFor="global-search" className="sr-only">
            Tìm kiếm video trong kho
          </label>
          <input
            ref={searchInputRef}
            id="global-search"
            type="search"
            className="yt-search-input"
            placeholder="Tìm kiếm"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && isImeComposing(e)) {
                e.preventDefault();
              }
            }}
          />
          {searchQuery && (
            <button
              type="button"
              className="yt-search-clear"
              aria-label="Xóa từ khóa tìm kiếm"
              onClick={() => {
                setSearchQuery('');
                searchInputRef.current?.focus();
              }}
            >
              <X size={16} aria-hidden="true" />
            </button>
          )}
          <button type="submit" className="yt-search-submit" aria-label="Tìm kiếm">
            <Search size={18} aria-hidden="true" />
          </button>
        </form>

        <div className="yt-header-end">
          <Link to="/upload" className="yt-header-upload yt-desktop-only" aria-label="Tải video lên">
            <Upload size={17} aria-hidden="true" />
            <span className="yt-header-upload-label">Tải lên</span>
            {pendingTotalCount > 0 && (
              <span className="yt-badge-count tabular">{pendingTotalCount}</span>
            )}
          </Link>

          <button
            type="button"
            className="yt-icon-btn"
            aria-label={mode === 'dark' ? 'Chuyển sang giao diện sáng' : 'Chuyển sang giao diện tối'}
            onClick={toggleMode}
          >
            {mode === 'dark' ? <Sun size={19} aria-hidden="true" /> : <Moon size={19} aria-hidden="true" />}
          </button>

          <button
            type="button"
            className="yt-icon-btn yt-desktop-only"
            aria-label="Đăng xuất khỏi MediaVault"
            onClick={() => void logout()}
          >
            <LogOut size={19} aria-hidden="true" />
          </button>
        </div>
      </header>

      <div className="yt-shell-body">
        {showPersistentSidebar && (
          <aside
            className={`yt-sidebar yt-sidebar--persistent ${sidebarIsMini ? 'yt-sidebar--mini' : ''}`}
            aria-label="Điều hướng chính"
          >
            <nav aria-label="Menu chính">{renderSidebarContent(sidebarIsMini)}</nav>
          </aside>
        )}

        {showDrawerSidebar && (
          <>
            <button
              type="button"
              className="yt-drawer-backdrop"
              aria-label="Đóng thanh điều hướng"
              onClick={() => setDrawerOpen(false)}
            />
            <aside className="yt-sidebar yt-sidebar--drawer" aria-label="Điều hướng mở rộng">
              <nav aria-label="Menu chính">{renderSidebarContent(false)}</nav>
            </aside>
          </>
        )}

        <div className="yt-main-area">
          {!online && (
            <div className="yt-banner yt-banner--warning" role="status">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
                <WifiOff size={16} aria-hidden="true" />
                <span>Chế độ ngoại tuyến: Đã tải khung giao diện. Thư viện và phát video cần kết nối máy chủ.</span>
              </span>
            </div>
          )}

          {pendingTotalCount > 0 && location.pathname !== '/upload' && (
            <div className="yt-banner" role="status" aria-live="polite">
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap', fontSize: '0.86rem' }}>
                  <strong style={{ color: 'var(--text-primary)', overflowWrap: 'anywhere' }}>
                    {activeEntry
                      ? `Đang tải lên (${activePct}%): ${activeEntry.file.name}`
                      : `Có ${pendingTotalCount} video trong hàng đợi tải lên`}
                  </strong>
                  {queuedCount > 0 && (
                    <span className="tabular" style={{ color: 'var(--text-secondary)' }}>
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

          <main
            id="main-content"
            className={`yt-page-content ${location.pathname.startsWith('/shorts') ? 'yt-page-content--shorts' : ''}`}
          >
            <PageTransition key={location.pathname}>{children}</PageTransition>
          </main>
        </div>
      </div>

      <nav className="yt-mobile-nav" aria-label="Điều hướng di động">
        <NavLink to="/" end className="yt-mobile-nav-link">
          <Home size={20} aria-hidden="true" />
          <span>Trang chủ</span>
        </NavLink>
        <NavLink to="/shorts" className="yt-mobile-nav-link">
          <Smartphone size={20} aria-hidden="true" />
          <span>Shorts</span>
        </NavLink>
        <NavLink to="/comics" className="yt-mobile-nav-link">
          <BookOpen size={20} aria-hidden="true" />
          <span>Truyện</span>
        </NavLink>
        <NavLink to="/library" className="yt-mobile-nav-link">
          <Film size={20} aria-hidden="true" />
          <span>Thư viện</span>
        </NavLink>
        <NavLink to="/manage" className="yt-mobile-nav-link">
          <FolderKanban size={20} aria-hidden="true" />
          <span>Quản lý</span>
        </NavLink>
      </nav>
    </div>
  );
}
