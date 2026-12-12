import React, { useEffect, useRef, useState } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import { AnimatePresence, motion } from 'motion/react';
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
import { EASE_OUT, PANEL_TRANSITION } from '../theme/motionTokens';
import { isEditableElement, isImeComposing } from '../utils/format';
import { PageTransition } from './PageMotion';

export function AppShell({ children }: { children: React.ReactNode }) {
  const { logout } = useAuth();
  const { mode, toggleMode } = useThemeMode();
  const {
    activeEntry,
    pendingTotalCount,
    queuedCount,
    activeComicEntry,
    comicPendingCount,
    comicQueuedCount,
    totalPendingCount,
  } = useUploadQueue();
  const online = useOnlineStatus();
  const location = useLocation();
  const navigate = useNavigate();

  const isWatchDetail = location.pathname.startsWith('/watch/');
  const isShortsRoute = location.pathname.startsWith('/shorts');
  const isComicReader = /^\/comics\/[^/]+/.test(location.pathname);
  const isOverlayRoute = isWatchDetail || isShortsRoute || isComicReader;

  const [sidebarExpanded, setSidebarExpanded] = useState(true);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const [pinnedCollections, setPinnedCollections] = useState<Collection[]>([]);
  const [searchQuery, setSearchQuery] = useState(() => {
    const sp = new URLSearchParams(location.search);
    return location.pathname === '/library' || location.pathname === '/comics' ? sp.get('q') || '' : '';
  });
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const mobileSearchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setDrawerOpen(false);
    setMobileSearchOpen(false);
  }, [location.pathname, location.search]);

  useEffect(() => {
    if (!mobileSearchOpen) return;
    const raf = window.requestAnimationFrame(() => mobileSearchInputRef.current?.focus());
    return () => window.cancelAnimationFrame(raf);
  }, [mobileSearchOpen]);

  useEffect(() => {
    if (drawerOpen) {
      const prev = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
      return () => {
        document.body.style.overflow = prev;
      };
    }
    return undefined;
  }, [drawerOpen]);

  useEffect(() => {
    if (location.pathname === '/library' || location.pathname === '/comics') {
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
        if (typeof window !== 'undefined' && window.innerWidth <= 767) {
          setMobileSearchOpen(true);
        } else {
          searchInputRef.current?.focus();
        }
      }
      if (e.key === 'Escape') {
        if (drawerOpen) setDrawerOpen(false);
        if (mobileSearchOpen) setMobileSearchOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [drawerOpen, mobileSearchOpen]);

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
    const targetBase = location.pathname.startsWith('/comics') ? '/comics' : '/library';
    setMobileSearchOpen(false);
    if (trimmed) {
      navigate(`${targetBase}?q=${encodeURIComponent(trimmed)}`);
    } else {
      navigate(targetBase);
    }
  }

  const activePct =
    activeEntry && activeEntry.snapshot.expectedSize > 0
      ? Math.min(100, Math.round((activeEntry.snapshot.offset / activeEntry.snapshot.expectedSize) * 100))
      : 0;

  const activeComicPct =
    activeComicEntry && activeComicEntry.folder.files.length > 0
      ? Math.min(100, Math.round((activeComicEntry.uploadedPages / activeComicEntry.folder.files.length) * 100))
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
          {!mini && totalPendingCount > 0 && (
            <span className="yt-badge-count tabular" aria-label={`${totalPendingCount} mục đang tải`}>
              {totalPendingCount}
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

  const shellClasses = [
    'yt-shell-root',
    isWatchDetail || isComicReader ? 'yt-shell--immersive-detail' : '',
    isComicReader ? 'yt-shell--reader' : '',
    isShortsRoute ? 'yt-shell--shorts-mobile' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const routeGroupKey = isShortsRoute
    ? '/shorts'
    : isWatchDetail
      ? '/watch'
      : isComicReader
        ? '/comics-reader'
        : location.pathname;

  return (
    <div className={shellClasses}>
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
            {location.pathname.startsWith('/comics') ? 'Tìm kiếm truyện trong kho' : 'Tìm kiếm video trong kho'}
          </label>
          <input
            ref={searchInputRef}
            id="global-search"
            type="search"
            className="yt-search-input"
            placeholder={location.pathname.startsWith('/comics') ? 'Tìm kiếm truyện...' : 'Tìm kiếm video...'}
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
          <button
            type="button"
            className={`yt-icon-btn yt-mobile-only ${mobileSearchOpen ? 'is-active' : ''}`}
            aria-label={mobileSearchOpen ? 'Đóng tìm kiếm' : 'Mở tìm kiếm'}
            aria-expanded={mobileSearchOpen}
            onClick={() => setMobileSearchOpen((open) => !open)}
          >
            {mobileSearchOpen ? <X size={20} aria-hidden="true" /> : <Search size={20} aria-hidden="true" />}
          </button>

          <Link to="/upload" className="yt-header-upload yt-desktop-only" aria-label="Tải video lên">
            <Upload size={17} aria-hidden="true" />
            <span className="yt-header-upload-label">Tải lên</span>
            {totalPendingCount > 0 && (
              <span className="yt-badge-count tabular">{totalPendingCount}</span>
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

      <AnimatePresence>
        {mobileSearchOpen && (
          <div className="yt-mobile-search-layer yt-mobile-only-block">
            <motion.button
              type="button"
              className="yt-mobile-search-backdrop"
              aria-label="Đóng khung tìm kiếm"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={PANEL_TRANSITION}
              onClick={() => setMobileSearchOpen(false)}
            />
            <motion.div
              className="yt-mobile-search-modal"
              role="region"
              aria-label="Tìm kiếm nhanh"
              initial={{ opacity: 0, y: -10, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -10, scale: 0.98 }}
              transition={PANEL_TRANSITION}
            >
              <form role="search" className="yt-mobile-search-form" onSubmit={handleSearchSubmit}>
                <Search size={18} className="yt-muted" aria-hidden="true" style={{ flexShrink: 0 }} />
                <label htmlFor="mobile-global-search" className="sr-only">
                  {location.pathname.startsWith('/comics') ? 'Tìm kiếm truyện trong kho' : 'Tìm kiếm video trong kho'}
                </label>
                <input
                  ref={mobileSearchInputRef}
                  id="mobile-global-search"
                  type="search"
                  className="yt-mobile-search-input"
                  placeholder={location.pathname.startsWith('/comics') ? 'Tìm kiếm truyện...' : 'Tìm kiếm video...'}
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && isImeComposing(e)) e.preventDefault();
                  }}
                />
                {searchQuery && (
                  <button
                    type="button"
                    className="yt-search-clear"
                    aria-label="Xóa từ khóa tìm kiếm"
                    onClick={() => {
                      setSearchQuery('');
                      mobileSearchInputRef.current?.focus();
                    }}
                  >
                    <X size={16} aria-hidden="true" />
                  </button>
                )}
                <button type="submit" className="yt-chip is-active yt-mobile-search-btn">
                  Tìm
                </button>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      <div className="yt-shell-body">
        {showPersistentSidebar && (
          <aside
            className={`yt-sidebar yt-sidebar--persistent ${sidebarIsMini ? 'yt-sidebar--mini' : ''}`}
            aria-label="Điều hướng chính"
          >
            <nav aria-label="Menu chính">{renderSidebarContent(sidebarIsMini)}</nav>
          </aside>
        )}

        <AnimatePresence>
          {showDrawerSidebar && (
            <>
              <motion.button
                key="drawer-backdrop"
                type="button"
                className="yt-drawer-backdrop"
                aria-label="Đóng thanh điều hướng"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={PANEL_TRANSITION}
                onClick={() => setDrawerOpen(false)}
              />
              <motion.aside
                key="drawer-panel"
                className="yt-sidebar yt-sidebar--drawer"
                aria-label="Điều hướng mở rộng"
                initial={{ x: '-100%' }}
                animate={{ x: 0 }}
                exit={{ x: '-100%' }}
                transition={{ duration: 0.24, ease: EASE_OUT }}
              >
                <div className="yt-drawer-head">
                  <Link to="/" className="yt-brand" onClick={() => setDrawerOpen(false)}>
                    <span className="yt-brand-badge" aria-hidden="true">
                      <Play size={14} fill="currentColor" />
                    </span>
                    <span>MediaVault</span>
                  </Link>
                  <button
                    type="button"
                    className="yt-icon-btn"
                    aria-label="Đóng menu"
                    onClick={() => setDrawerOpen(false)}
                  >
                    <X size={20} aria-hidden="true" />
                  </button>
                </div>
                <nav aria-label="Menu chính">{renderSidebarContent(false)}</nav>
              </motion.aside>
            </>
          )}
        </AnimatePresence>

        <div className="yt-main-area">
          <AnimatePresence initial={false}>
            {!online && (
              <motion.div
                key="offline-banner"
                className="yt-banner yt-banner--warning"
                role="status"
                initial={{ opacity: 0, y: -8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                transition={PANEL_TRANSITION}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
                  <WifiOff size={16} aria-hidden="true" />
                  <span>Chế độ ngoại tuyến: Đã tải khung giao diện. Thư viện và phát video cần kết nối máy chủ.</span>
                </span>
              </motion.div>
            )}

            {pendingTotalCount > 0 && location.pathname !== '/upload' && (
              <motion.div
                key="video-upload-banner"
                className="yt-banner"
                role="status"
                aria-live="polite"
                initial={{ opacity: 0, y: -8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                transition={PANEL_TRANSITION}
              >
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap', fontSize: '0.86rem' }}>
                    <strong style={{ color: 'var(--text-primary)', overflowWrap: 'anywhere' }}>
                      {activeEntry
                        ? `Đang tải lên (${activePct}%): ${activeEntry.filename || activeEntry.file?.name || activeEntry.title}`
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
                      aria-label={`Tiến độ tải nền ${activeEntry.filename || activeEntry.file?.name || activeEntry.title}`}
                      style={{ marginTop: '6px' }}
                    />
                  )}
                </div>
                <Button component={Link} to="/upload" size="small" variant="contained" color="primary">
                  Xem hàng đợi
                </Button>
              </motion.div>
            )}

            {comicPendingCount > 0 && location.pathname !== '/upload' && (
              <motion.div
                key="comic-upload-banner"
                className="yt-banner"
                role="status"
                aria-live="polite"
                initial={{ opacity: 0, y: -8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                transition={PANEL_TRANSITION}
              >
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap', fontSize: '0.86rem' }}>
                    <strong style={{ color: 'var(--text-primary)', overflowWrap: 'anywhere' }}>
                      {activeComicEntry
                        ? `Đang tải truyện (${activeComicEntry.uploadedPages}/${activeComicEntry.folder.files.length} trang · ${activeComicPct}%): ${activeComicEntry.title}`
                        : `Có ${comicPendingCount} bộ truyện trong hàng đợi`}
                    </strong>
                    {comicQueuedCount > 0 && (
                      <span className="tabular" style={{ color: 'var(--text-secondary)' }}>
                        Còn {comicQueuedCount} bộ đang chờ
                      </span>
                    )}
                  </div>
                  {activeComicEntry && (
                    <LinearProgress
                      variant="determinate"
                      value={activeComicPct}
                      aria-label={`Tiến độ tải truyện ${activeComicEntry.title}`}
                      style={{ marginTop: '6px' }}
                    />
                  )}
                </div>
                <Button component={Link} to="/upload?tab=comics" size="small" variant="contained" color="primary">
                  Xem hàng đợi
                </Button>
              </motion.div>
            )}
          </AnimatePresence>

          <main
            id="main-content"
            className={`yt-page-content ${
              isShortsRoute
                ? 'yt-page-content--shorts'
                : isComicReader
                  ? 'yt-page-content--reader'
                  : isWatchDetail
                    ? 'yt-page-content--watch'
                    : ''
            }`}
          >
            <PageTransition key={routeGroupKey}>{children}</PageTransition>
          </main>
        </div>
      </div>

      <nav className="yt-mobile-nav" aria-label="Điều hướng di động">
        <NavLink to="/" end className="yt-mobile-nav-link">
          <span className="yt-mobile-nav-icon">
            <Home size={20} aria-hidden="true" />
          </span>
          <span>Trang chủ</span>
        </NavLink>
        <NavLink to="/shorts" className="yt-mobile-nav-link">
          <span className="yt-mobile-nav-icon">
            <Smartphone size={20} aria-hidden="true" />
          </span>
          <span>Shorts</span>
        </NavLink>
        <NavLink to="/comics" className="yt-mobile-nav-link">
          <span className="yt-mobile-nav-icon">
            <BookOpen size={20} aria-hidden="true" />
          </span>
          <span>Truyện</span>
        </NavLink>
        <NavLink to="/library" className="yt-mobile-nav-link">
          <span className="yt-mobile-nav-icon">
            <Film size={20} aria-hidden="true" />
          </span>
          <span>Thư viện</span>
        </NavLink>
        <NavLink to="/manage" className="yt-mobile-nav-link">
          <span className="yt-mobile-nav-icon">
            <FolderKanban size={20} aria-hidden="true" />
          </span>
          <span>Quản lý</span>
        </NavLink>
      </nav>
    </div>
  );
}
