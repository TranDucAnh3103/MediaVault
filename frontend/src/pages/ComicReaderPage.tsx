import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { AnimatePresence, motion } from 'motion/react';
import { Button } from '@mui/material';
import { ArrowLeft, ChevronLeft, ChevronRight, Heart, SlidersHorizontal } from 'lucide-react';
import { ApiError, OfflineError, api, resolveApiUrl } from '../api/client';
import type { ComicItem, ComicPage, ComicPageSlot } from '../api/types';
import { ComicReaderSkeleton } from '../components/PageMotion';
import { StatePanel } from '../components/StatePanel';
import { useClientSettings } from '../context/SettingsContext';
import { PANEL_TRANSITION } from '../theme/motionTokens';
import { isEditableElement } from '../utils/format';
import { resolveBackToListTarget } from '../utils/listRollback';
import type { WatchNavState } from '../utils/libraryNav';

type ReaderMode = 'strip' | 'single';
type WidthPreset = 'fit' | 'compact' | 'wide';

function buildPageSlots(comic: ComicItem | null, loadedPages: Map<number, ComicPage>): ComicPageSlot[] {
  const total = Math.max(comic?.page_count || 0, comic?.page_slots?.length || 0, loadedPages.size);
  if (total <= 0) return [];
  if (comic?.page_slots && comic.page_slots.length >= total) {
    return comic.page_slots;
  }
  const byNum = new Map<number, ComicPageSlot>();
  if (comic?.page_slots) {
    for (const s of comic.page_slots) {
      byNum.set(s.page_number, s);
    }
  }
  const out: ComicPageSlot[] = [];
  for (let p = 1; p <= total; p++) {
    const slot = byNum.get(p);
    const loaded = loadedPages.get(p);
    out.push({
      page_number: p,
      width: loaded?.width || slot?.width || 800,
      height: loaded?.height || slot?.height || 1200,
    });
  }
  return out;
}

export function ComicReaderPage() {
  const { id } = useParams<{ id: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const { settings } = useClientSettings();

  const navState = (location.state as WatchNavState | null) ?? null;
  const windowSize = Math.max(6, Math.min(20, settings.comic_window_size || 10));
  const defaultMode: ReaderMode = settings.comic_default_mode === 'single' ? 'single' : 'strip';

  const [comic, setComic] = useState<ComicItem | null>(null);
  const [pagesMap, setPagesMap] = useState<Map<number, ComicPage>>(() => new Map());
  const [loading, setLoading] = useState(true);
  const [loadingWindow, setLoadingWindow] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [error, setError] = useState<{ offline: boolean; message: string } | null>(null);

  const [readerMode, setReaderMode] = useState<ReaderMode>(defaultMode);
  const [widthPreset, setWidthPreset] = useState<WidthPreset>('compact');
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [hudVisible, setHudVisible] = useState(true);
  const [currentPage, setCurrentPage] = useState(1);
  const [jumpInput, setJumpInput] = useState('1');
  const [resumeDismissed, setResumeDismissed] = useState(false);

  const stripRef = useRef<HTMLDivElement | null>(null);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const lastSavedPageRef = useRef<number>(0);
  const saveTimerRef = useRef<number | null>(null);
  const pagesMapRef = useRef<Map<number, ComicPage>>(new Map());
  const inFlightRangesRef = useRef<Set<string>>(new Set());
  const comicIdRef = useRef<string | undefined>(id);
  const jumpEpochRef = useRef<number>(0);
  const scrollDirRef = useRef<'down' | 'up'>('down');
  const lastScrollYRef = useRef<number>(0);
  const lastTapRef = useRef<number>(0);
  const scrubTimerRef = useRef<number | null>(null);

  pagesMapRef.current = pagesMap;
  comicIdRef.current = id;

  useEffect(() => {
    setReaderMode(settings.comic_default_mode === 'single' ? 'single' : 'strip');
  }, [settings.comic_default_mode]);

  const totalPages = Math.max(comic?.page_count || 0, comic?.page_slots?.length || 0, pagesMap.size);
  const pageSlots = useMemo(() => buildPageSlots(comic, pagesMap), [comic, pagesMap]);

  const mergeIncomingPages = useCallback((incoming: ComicPage[]) => {
    if (!incoming.length) return;
    setPagesMap((prev) => {
      const next = new Map(prev);
      for (const p of incoming) {
        next.set(p.page_number, p);
      }
      pagesMapRef.current = next;
      return next;
    });
  }, []);

  const fetchPageRange = useCallback(
    async (startPage: number, count: number, _epoch?: number) => {
      const targetId = id;
      if (!targetId) return;
      const total = Math.max(comic?.page_count || 0, comic?.page_slots?.length || 0, pagesMapRef.current.size);
      const safeStart = Math.max(1, startPage);
      const safeCount = Math.max(1, Math.min(count, total > 0 ? total - safeStart + 1 : count));
      if (safeCount <= 0) return;

      // Skip network request if every page in range is already cached
      let missing = false;
      for (let p = safeStart; p < safeStart + safeCount; p++) {
        if (!pagesMapRef.current.has(p)) {
          missing = true;
          break;
        }
      }
      if (!missing) return;

      const key = `${targetId}:${safeStart}:${safeCount}`;
      if (inFlightRangesRef.current.has(key)) return;
      inFlightRangesRef.current.add(key);
      setLoadingWindow(true);

      try {
        const win = await api.listComicPages(targetId, safeStart - 1, safeCount);
        if (comicIdRef.current !== targetId) return;
        mergeIncomingPages(win.pages || []);
      } catch {
        // Non-fatal; user can scroll back or tap retry slot
      } finally {
        inFlightRangesRef.current.delete(key);
        if (inFlightRangesRef.current.size === 0) {
          setLoadingWindow(false);
        }
      }
    },
    [comic?.page_count, comic?.page_slots?.length, id, mergeIncomingPages],
  );

  const loadCenteredWindow = useCallback(
    async (centerPage: number, epoch: number) => {
      const total = Math.max(comic?.page_count || 0, comic?.page_slots?.length || 0, 1);
      const clamped = Math.max(1, Math.min(total, centerPage));
      const half = Math.floor(windowSize / 2);
      // e.g. window=10, page=200 => half=5 => start=195, count=11 (195..205)
      const startPage = Math.max(1, clamped - half);
      const endPage = Math.min(total, startPage + windowSize);
      await fetchPageRange(startPage, endPage - startPage + 1, epoch);
    },
    [comic?.page_count, comic?.page_slots?.length, fetchPageRange, windowSize],
  );

  const load = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    setError(null);
    inFlightRangesRef.current.clear();
    const epoch = ++jumpEpochRef.current;

    try {
      const data = await api.getComic(id, { offset: 0, limit: windowSize });
      if (epoch !== jumpEpochRef.current) return;
      const nextMap = new Map<number, ComicPage>();
      for (const p of data.pages || []) {
        nextMap.set(p.page_number, p);
      }
      pagesMapRef.current = nextMap;
      setPagesMap(nextMap);
      setComic(data);
      lastSavedPageRef.current = data.last_read_page || 0;
      const startPage = data.last_read_page > 0 ? data.last_read_page : 1;
      setCurrentPage(startPage);
      setJumpInput(String(startPage));
      void api.recordViewHistory({ item_type: 'comic', item_id: data.id, last_page: startPage }).catch(() => {});
    } catch (err) {
      if (err instanceof OfflineError) {
        setError({ offline: true, message: 'Không thể đọc truyện khi đang ngoại tuyến.' });
      } else if (err instanceof ApiError) {
        setError({ offline: false, message: err.message });
      } else {
        setError({ offline: false, message: 'Không thể tải nội dung truyện.' });
      }
    } finally {
      setLoading(false);
    }
  }, [id, windowSize]);

  useEffect(() => {
    void load();
  }, [load]);

  const scheduleProgressSave = useCallback(
    (pageNum: number) => {
      if (!id || pageNum <= 0 || pageNum === lastSavedPageRef.current) return;
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = window.setTimeout(() => {
        lastSavedPageRef.current = pageNum;
        void api.updateComicProgress(id, pageNum).catch(() => {});
      }, 450);
    },
    [id],
  );

  useEffect(() => {
    return () => {
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
      if (scrubTimerRef.current) window.clearTimeout(scrubTimerRef.current);
    };
  }, []);

  useEffect(() => {
    setJumpInput(String(currentPage));
  }, [currentPage]);

  // Track vertical scroll direction and ensure visible slots never get stuck unloaded after fast scroll
  useEffect(() => {
    if (typeof window === 'undefined') return;
    lastScrollYRef.current = window.scrollY;
    let settleTimer: number | null = null;
    const onScroll = () => {
      const curY = window.scrollY;
      if (curY > lastScrollYRef.current + 4) {
        scrollDirRef.current = 'down';
      } else if (curY < lastScrollYRef.current - 4) {
        scrollDirRef.current = 'up';
      }
      lastScrollYRef.current = curY;

      if (readerMode !== 'strip' || loading || totalPages === 0) return;
      if (settleTimer) window.clearTimeout(settleTimer);
      settleTimer = window.setTimeout(() => {
        const container = stripRef.current;
        if (!container) return;
        const slots = container.querySelectorAll<HTMLElement>('[data-comic-page]');
        const vh = window.innerHeight || 800;
        let firstVisible = 0;
        for (const el of slots) {
          const rect = el.getBoundingClientRect();
          if (rect.height === 0 && rect.width === 0) continue;
          if (rect.bottom >= -320 && rect.top <= vh + 320) {
            const p = Number(el.dataset.comicPage);
            if (!Number.isFinite(p) || p <= 0) continue;
            if (firstVisible === 0) firstVisible = p;
            if (!pagesMapRef.current.has(p)) {
              void loadCenteredWindow(p, jumpEpochRef.current);
              break;
            }
          }
        }
        if (firstVisible > 0) {
          setCurrentPage(firstVisible);
          scheduleProgressSave(firstVisible);
        }
      }, 150);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      if (settleTimer) window.clearTimeout(settleTimer);
    };
  }, [loadCenteredWindow, loading, readerMode, scheduleProgressSave, totalPages]);

  // Observe all upfront skeleton slots and load centered/directional windows lazily as user scrolls
  useEffect(() => {
    if (readerMode !== 'strip' || loading || totalPages === 0) return;
    const container = stripRef.current;
    if (!container || typeof IntersectionObserver === 'undefined') return;

    const nodes = container.querySelectorAll<HTMLElement>('[data-comic-page]');
    const half = Math.floor(windowSize / 2);

    const observer = new IntersectionObserver(
      (entries) => {
        let visiblePage = 0;
        let highestVisibleRatio = -1;
        const activeEpoch = jumpEpochRef.current;

        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const el = entry.target as HTMLElement;
          const p = Number(el.dataset.comicPage);
          if (!Number.isFinite(p) || p <= 0) continue;

          if (entry.intersectionRatio > highestVisibleRatio) {
            highestVisibleRatio = entry.intersectionRatio;
            visiblePage = p;
          }

          // If visible or near viewport and missing from cache, load centered or directional slice
          if (!pagesMapRef.current.has(p)) {
            if (scrollDirRef.current === 'up') {
              const start = Math.max(1, p - windowSize + 1);
              void fetchPageRange(start, windowSize, activeEpoch);
            } else {
              const start = Math.max(1, p - Math.min(2, half));
              void fetchPageRange(start, windowSize + 1, activeEpoch);
            }
          }
        }

        if (visiblePage > 0) {
          setCurrentPage(visiblePage);
          scheduleProgressSave(visiblePage);

          // Prefetch ahead cleanly in scroll direction
          if (scrollDirRef.current === 'down') {
            const lookAhead = Math.min(totalPages, visiblePage + half);
            if (!pagesMapRef.current.has(lookAhead)) {
              void fetchPageRange(lookAhead, windowSize, activeEpoch);
            }
          } else {
            const lookBehind = Math.max(1, visiblePage - half);
            if (!pagesMapRef.current.has(lookBehind)) {
              void fetchPageRange(Math.max(1, lookBehind - windowSize + 1), windowSize, activeEpoch);
            }
          }
        }
      },
      { rootMargin: '400px 0px 400px 0px', threshold: [0.05, 0.4] },
    );

    nodes.forEach((n) => observer.observe(n));
    return () => observer.disconnect();
  }, [fetchPageRange, loading, pageSlots.length, readerMode, scheduleProgressSave, totalPages, windowSize]);

  // Ensure current page is loaded in Single Page mode (e.g. after switching modes or resuming)
  useEffect(() => {
    if (readerMode === 'single' && !loading && totalPages > 0 && !pagesMapRef.current.has(currentPage)) {
      void loadCenteredWindow(currentPage, jumpEpochRef.current);
    }
  }, [currentPage, loadCenteredWindow, loading, readerMode, totalPages]);

  const jumpToPage = useCallback(
    async (targetPage: number) => {
      if (!comic || totalPages <= 0) return;
      const clamped = Math.max(1, Math.min(totalPages, Math.round(targetPage)));
      const epoch = ++jumpEpochRef.current;

      setCurrentPage(clamped);
      setResumeDismissed(true);
      scheduleProgressSave(clamped);

      if (readerMode === 'strip') {
        const el = stripRef.current?.querySelector<HTMLElement>(`[data-comic-page="${clamped}"]`);
        if (el && typeof el.scrollIntoView === 'function') {
          el.scrollIntoView({ behavior: 'auto', block: 'start' });
        }
      }

      if (!pagesMapRef.current.has(clamped)) {
        // Jumping to an unloaded page (e.g. 200/434) loads centered window [clamped-half .. clamped+half] immediately
        await loadCenteredWindow(clamped, epoch);
      } else if (clamped + 2 <= totalPages && !pagesMapRef.current.has(clamped + 2)) {
        let nextStart = clamped + 1;
        while (nextStart <= totalPages && pagesMapRef.current.has(nextStart)) {
          nextStart++;
        }
        if (nextStart <= totalPages) {
          await fetchPageRange(nextStart, windowSize, epoch);
        }
      } else if (clamped - 2 >= 1 && !pagesMapRef.current.has(clamped - 2)) {
        let prevMissing = clamped - 1;
        while (prevMissing >= 1 && pagesMapRef.current.has(prevMissing)) {
          prevMissing--;
        }
        if (prevMissing >= 1) {
          await fetchPageRange(Math.max(1, prevMissing - windowSize + 1), windowSize, epoch);
        }
      }
    },
    [comic, fetchPageRange, loadCenteredWindow, readerMode, scheduleProgressSave, totalPages, windowSize],
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isEditableElement(document.activeElement)) return;
      if (e.key === 'Escape') {
        if (optionsOpen) {
          setOptionsOpen(false);
        } else {
          setHudVisible((v) => !v);
        }
        return;
      }
      if (readerMode === 'single') {
        if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
          e.preventDefault();
          void jumpToPage(currentPage + 1);
        } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
          e.preventDefault();
          void jumpToPage(currentPage - 1);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [currentPage, jumpToPage, optionsOpen, readerMode]);

  async function handleToggleFavorite() {
    if (!comic) return;
    try {
      const updated = await api.patchComic(comic.id, { is_favorite: !comic.is_favorite });
      setComic((prev) => (prev ? { ...prev, is_favorite: updated.is_favorite } : updated));
    } catch {
      // Non-fatal UI toggle
    }
  }

  async function handleBackToComics() {
    if (leaving) return;
    setLeaving(true);
    try {
      const target = await resolveBackToListTarget(
        'comic',
        comic?.id || id || '',
        navState,
        settings.comics_page_size || 24,
      );
      navigate(target.to, { state: target.state });
    } finally {
      setLeaving(false);
    }
  }

  function handleReaderDoubleClick(e: React.MouseEvent<HTMLDivElement>) {
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, a, input, select, label, .comic-reader-options-popover')) {
      return;
    }
    setHudVisible((prev) => !prev);
  }

  function handleTouchStart(e: React.TouchEvent<HTMLDivElement>) {
    if (e.touches.length === 1) {
      touchStartRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
    }
  }

  function handleTouchEnd(e: React.TouchEvent<HTMLDivElement>) {
    const start = touchStartRef.current;
    touchStartRef.current = null;
    if (e.changedTouches.length !== 1) return;

    const now = Date.now();
    const dx = start ? e.changedTouches[0].clientX - start.x : 0;
    const dy = start ? e.changedTouches[0].clientY - start.y : 0;

    if (readerMode === 'single' && Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.4) {
      if (dx < 0) void jumpToPage(currentPage + 1);
      else void jumpToPage(currentPage - 1);
      lastTapRef.current = 0;
      return;
    }

    // Mobile double-tap detection
    if (Math.abs(dx) < 12 && Math.abs(dy) < 12) {
      const target = e.target as HTMLElement | null;
      if (target?.closest('button, a, input, select, label, .comic-reader-options-popover')) return;
      if (now - lastTapRef.current <= 280) {
        setHudVisible((prev) => !prev);
        lastTapRef.current = 0;
      } else {
        lastTapRef.current = now;
      }
    }
  }

  if (loading) {
    return <ComicReaderSkeleton />;
  }

  if (error || !comic) {
    return (
      <StatePanel
        kind={error?.offline ? 'offline' : 'error'}
        title={error?.offline ? 'Đang ngoại tuyến' : 'Không mở được truyện'}
        message={error?.message || 'Truyện không tồn tại hoặc đã bị xóa.'}
        action={
          <Button variant="contained" onClick={() => void handleBackToComics()}>
            Quay lại Thư viện truyện
          </Button>
        }
      />
    );
  }

  const maxWidth = widthPreset === 'compact' ? '760px' : widthPreset === 'wide' ? '1040px' : '100%';
  const singlePage = pagesMap.get(currentPage);

  return (
    <div
      className="comic-reader-shell"
      onDoubleClick={handleReaderDoubleClick}
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
    >
      {/* Floating / Sticky Header (I.1 Double-click HUD) */}
      <AnimatePresence>
        {hudVisible && (
          <motion.header
            initial={{ opacity: 0, y: -12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -12 }}
            transition={PANEL_TRANSITION}
            aria-label="Thanh tiêu đề đọc truyện"
            className="comic-reader-hud-top"
          >
            <div className="comic-reader-hud-left">
              <button
                type="button"
                className="yt-btn"
                onClick={() => void handleBackToComics()}
                disabled={leaving}
                aria-label="Quay lại Thư viện truyện"
              >
                <ArrowLeft size={16} />
                <span className="yt-tablet-up-inline">Quay lại</span>
              </button>
              <div style={{ minWidth: 0, flex: 1 }}>
                <h1 className="mv-page-heading" style={{ margin: 0, fontSize: '1.02rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {comic.title}
                </h1>
                <p className="tabular" style={{ margin: 0, fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                  Trang {currentPage} / {totalPages}
                </p>
              </div>
            </div>

            <div className="comic-reader-hud-actions">
              <button
                type="button"
                className={readerMode === 'strip' ? 'yt-chip is-active' : 'yt-chip'}
                onClick={() => setReaderMode((m) => (m === 'strip' ? 'single' : 'strip'))}
              >
                {readerMode === 'strip' ? 'Cuộn dọc' : 'Từng trang'}
              </button>
              <button
                type="button"
                className={`comic-reader-icon-btn ${comic.is_favorite ? 'is-active' : ''}`}
                aria-label="Yêu thích"
                aria-pressed={comic.is_favorite}
                onClick={() => void handleToggleFavorite()}
              >
                <Heart size={16} fill={comic.is_favorite ? 'currentColor' : 'none'} />
              </button>
              <button
                type="button"
                className={`yt-btn ${optionsOpen ? 'is-active' : ''}`}
                aria-expanded={optionsOpen}
                aria-label="Tùy chọn"
                onClick={() => setOptionsOpen((v) => !v)}
              >
                <SlidersHorizontal size={16} />
                <span className="yt-tablet-up-inline">Tùy chọn</span>
              </button>
            </div>

            <AnimatePresence>
              {optionsOpen && (
                <motion.div
                  className="comic-reader-options-popover"
                  initial={{ opacity: 0, y: -6, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -6, scale: 0.98 }}
                  transition={PANEL_TRANSITION}
                >
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      const parsed = Number.parseInt(jumpInput, 10);
                      if (Number.isFinite(parsed)) {
                        void jumpToPage(parsed);
                        setOptionsOpen(false);
                      }
                    }}
                    style={{ display: 'flex', alignItems: 'center', gap: '8px' }}
                  >
                    <label htmlFor="comic-jump-input" style={{ fontSize: '0.82rem', fontWeight: 700, whiteSpace: 'nowrap' }}>
                      Tới trang
                    </label>
                    <input
                      id="comic-jump-input"
                      type="number"
                      min={1}
                      max={Math.max(1, totalPages)}
                      value={jumpInput}
                      onChange={(e) => setJumpInput(e.target.value)}
                      className="yt-select tabular"
                      style={{ flex: 1, minWidth: '72px' }}
                    />
                    <button type="submit" className="yt-chip is-active">
                      Đi
                    </button>
                  </form>

                  <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px' }}>
                    <span style={{ fontSize: '0.82rem', fontWeight: 700, whiteSpace: 'nowrap' }}>Chọn trang</span>
                    <select
                      aria-label="Chọn trang"
                      className="yt-select tabular"
                      style={{ flex: '0 1 160px', minWidth: '110px' }}
                      value={currentPage}
                      onChange={(e) => {
                        void jumpToPage(Number(e.target.value));
                        setOptionsOpen(false);
                      }}
                    >
                      {Array.from({ length: Math.max(1, totalPages) }, (_, idx) => idx + 1).map((p) => (
                        <option key={p} value={p}>
                          Trang {p}
                        </option>
                      ))}
                    </select>
                  </label>

                  <div>
                    <span className="field-label" style={{ display: 'block', marginBottom: '6px' }}>Chế độ đọc</span>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '6px', marginBottom: '12px' }}>
                      <button
                        type="button"
                        className={readerMode === 'strip' ? 'yt-chip is-active' : 'yt-chip'}
                        style={{ justifyContent: 'center' }}
                        onClick={() => setReaderMode('strip')}
                      >
                        Cuộn dọc
                      </button>
                      <button
                        type="button"
                        className={readerMode === 'single' ? 'yt-chip is-active' : 'yt-chip'}
                        style={{ justifyContent: 'center' }}
                        onClick={() => setReaderMode('single')}
                      >
                        Từng trang
                      </button>
                    </div>
                    <span className="field-label" style={{ display: 'block', marginBottom: '6px' }}>Khổ trang</span>
                    <div className="comic-preset-grid">
                      {(['compact', 'wide', 'fit'] as WidthPreset[]).map((preset) => (
                        <button
                          key={preset}
                          type="button"
                          className={widthPreset === preset ? 'yt-chip is-active' : 'yt-chip'}
                          onClick={() => setWidthPreset(preset)}
                        >
                          {preset === 'compact' ? 'Gọn' : preset === 'wide' ? 'Rộng' : 'Toàn màn'}
                        </button>
                      ))}
                    </div>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </motion.header>
        )}
      </AnimatePresence>

      {!resumeDismissed && comic.last_read_page > 1 && totalPages > 1 && (
        <div
          style={{
            marginBottom: '12px',
            padding: '10px 14px',
            borderRadius: '12px',
            background: 'var(--accent-soft)',
            border: 'var(--border-ink)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '10px',
            flexWrap: 'wrap',
          }}
        >
          <span style={{ fontSize: '0.88rem', fontWeight: 700 }}>
            Đang đọc dở tại trang {comic.last_read_page} / {totalPages}
          </span>
          <div style={{ display: 'flex', gap: '8px' }}>
            <Button size="small" variant="contained" onClick={() => void jumpToPage(comic.last_read_page)}>
              Tiếp tục trang {comic.last_read_page}
            </Button>
            <Button size="small" variant="text" onClick={() => setResumeDismissed(true)}>
              Đọc từ đầu
            </Button>
          </div>
        </div>
      )}

      {/* Main Reader Viewport */}
      {totalPages === 0 ? (
        <StatePanel kind="empty" title="Truyện chưa có trang nào" message="Hãy thêm ảnh trang truyện trong mục Quản lý." />
      ) : readerMode === 'strip' ? (
        <div
          ref={stripRef}
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: '6px',
          }}
        >
          {pageSlots.map((slot) => {
            const page = pagesMap.get(slot.page_number);
            const aspect = slot.width > 0 && slot.height > 0 ? `${slot.width} / ${slot.height}` : '2 / 3';
            return (
              <figure
                key={slot.page_number}
                data-comic-page={slot.page_number}
                className="yt-comic-page-figure"
                style={{ width: '100%', maxWidth, margin: 0 }}
              >
                {page ? (
                  <img
                    src={resolveApiUrl(page.url)}
                    alt={`${comic.title} - Trang ${page.page_number}`}
                    width={page.width || slot.width}
                    height={page.height || slot.height}
                    loading="lazy"
                    decoding="async"
                    className="yt-comic-page-img"
                  />
                ) : (
                  <div
                    className="comic-page-skeleton"
                    aria-label={`Đang chờ tải trang ${slot.page_number}`}
                    style={{
                      aspectRatio: aspect,
                    }}
                  >
                    <div className="mv-slot-spinner" aria-hidden="true" />
                    <span className="tabular" style={{ fontSize: '0.84rem', fontWeight: 700 }}>
                      Trang {slot.page_number} / {totalPages}
                    </span>
                    <button
                      type="button"
                      className="yt-chip"
                      onClick={() => void loadCenteredWindow(slot.page_number, jumpEpochRef.current)}
                    >
                      Tải quanh trang {slot.page_number}
                    </button>
                  </div>
                )}
              </figure>
            );
          })}
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '12px' }}>
          {singlePage ? (
            <figure className="yt-comic-page-figure yt-comic-page-figure--single" style={{ width: '100%', maxWidth, margin: 0 }}>
              <img
                src={resolveApiUrl(singlePage.url)}
                alt={`${comic.title} - Trang ${singlePage.page_number}`}
                width={singlePage.width || undefined}
                height={singlePage.height || undefined}
                decoding="async"
                className="yt-comic-page-img"
                style={{ maxHeight: '84vh', width: 'auto', margin: '0 auto', objectFit: 'contain' }}
              />
            </figure>
          ) : (
            <div
              className="comic-page-skeleton"
              style={{
                width: '100%',
                maxWidth,
                minHeight: '60vh',
                borderRadius: '14px',
                border: 'var(--border-ink)',
                background: 'var(--bg-elevated)',
                display: 'grid',
                placeItems: 'center',
                gap: '8px',
                alignContent: 'center',
              }}
            >
              <div className="mv-slot-spinner" aria-hidden="true" />
              <span className="tabular">Đang tải trang {currentPage}...</span>
            </div>
          )}
        </div>
      )}

      {/* Floating Footer Scrubber (I.1 Double-click HUD) */}
      <AnimatePresence>
        {hudVisible && totalPages > 0 && (
          <motion.footer
            initial={{ opacity: 0, y: 14 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 14 }}
            transition={PANEL_TRANSITION}
            aria-label="Thanh điều hướng trang truyện"
            className="comic-reader-hud-bottom"
          >
            <button
              type="button"
              className="comic-reader-icon-btn"
              disabled={currentPage <= 1}
              aria-label="Trang trước"
              onClick={() => void jumpToPage(currentPage - 1)}
            >
              <ChevronLeft size={18} />
            </button>

            <input
              type="range"
              aria-label="Thanh trượt chọn trang"
              className="comic-reader-scrubber"
              min={1}
              max={totalPages}
              value={currentPage}
              onChange={(e) => {
                const nextVal = Number(e.target.value);
                setCurrentPage(nextVal);
                if (scrubTimerRef.current) window.clearTimeout(scrubTimerRef.current);
                scrubTimerRef.current = window.setTimeout(() => {
                  scrubTimerRef.current = null;
                  void jumpToPage(nextVal);
                }, 40);
              }}
              onPointerUp={(e) => {
                if (scrubTimerRef.current) {
                  window.clearTimeout(scrubTimerRef.current);
                  scrubTimerRef.current = null;
                  void jumpToPage(Number((e.target as HTMLInputElement).value));
                }
              }}
            />

            <span className="tabular" style={{ fontSize: '0.84rem', fontWeight: 700, whiteSpace: 'nowrap', flexShrink: 0 }}>
              <span className="yt-desktop-only">Đang xem </span>
              {currentPage} / {totalPages}{loadingWindow ? ' · …' : ''}
            </span>

            <button
              type="button"
              className="comic-reader-icon-btn"
              disabled={currentPage >= totalPages}
              aria-label="Trang sau"
              onClick={() => void jumpToPage(currentPage + 1)}
            >
              <ChevronRight size={18} />
            </button>
          </motion.footer>
        )}
      </AnimatePresence>
    </div>
  );
}
