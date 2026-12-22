import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { AnimatePresence, motion } from 'motion/react';
import { Button } from '@mui/material';
import { ArrowLeft, ChevronLeft, ChevronRight, Heart, Maximize, Minimize, SlidersHorizontal } from 'lucide-react';
import { ApiError, OfflineError, api, resolveApiUrl } from '../api/client';
import type { ComicItem, ComicPage, ComicPageSlot } from '../api/types';
import { ComicReaderSkeleton } from '../components/PageMotion';
import { StatePanel } from '../components/StatePanel';
import { useClientSettings } from '../context/SettingsContext';
import { PANEL_TRANSITION } from '../theme/motionTokens';
import { retryWithBackoff } from '../utils/retry';
import { isEditableElement } from '../utils/format';
import { readBrowsingPosition, saveBrowsingPosition } from '../utils/browsingPosition';
import { buildViewerNavState, resolveBackToListTarget, type RollbackOrigin } from '../utils/listRollback';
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

const STRIP_WINDOW_SIZE = 120;
const STRIP_WINDOW_MARGIN = 30;

function stripWindowStart(page: number, total: number) {
  if (total <= 300) return 1;
  return Math.max(1, Math.min(total - STRIP_WINDOW_SIZE + 1, page - STRIP_WINDOW_SIZE / 2));
}

function ComicReaderImage({ src, ...props }: React.ImgHTMLAttributes<HTMLImageElement>) {
  const [retry, setRetry] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!failed || retry >= 2) return;
    const timer = window.setTimeout(() => {
      setRetry(retry + 1);
      setFailed(false);
    }, 500 * 2 ** retry);
    return () => window.clearTimeout(timer);
  }, [failed, retry]);

  if (failed && retry >= 2) {
    return (
      <div className="comic-page-skeleton" role="status">
        <span>Không tải được ảnh trang này.</span>
        <button type="button" className="yt-chip" onClick={() => {
          setRetry(0);
          setFailed(false);
        }}>Thử tải lại ảnh</button>
      </div>
    );
  }

  const retryUrl = retry && src ? src + (src.includes('?') ? '&' : '?') + 'reader_retry=' + retry : src;
  return <img {...props} src={retryUrl} onError={() => setFailed(true)} />;
}

const ComicStrip = memo(function ComicStrip({
  containerRef, pageSlots, pagesMap, maxWidth, title, totalPages, firstRenderedPage, lastRenderedPage, onLoadPage,
}: {
  containerRef: RefObject<HTMLDivElement | null>;
  pageSlots: ComicPageSlot[];
  pagesMap: Map<number, ComicPage>;
  maxWidth: string;
  title: string;
  totalPages: number;
  firstRenderedPage: number;
  lastRenderedPage: number;
  onLoadPage: (page: number) => void;
}) {
  return (
    <div
      ref={containerRef}
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: '6px',
      }}
    >
      {pageSlots.map((slot) => {
        const nearReader = slot.page_number >= firstRenderedPage && slot.page_number <= lastRenderedPage;
        const page = nearReader ? pagesMap.get(slot.page_number) : undefined;
        const aspect = slot.width > 0 && slot.height > 0 ? `${slot.width} / ${slot.height}` : '2 / 3';
        return (
          <figure
            key={slot.page_number}
            data-comic-page={slot.page_number}
            className="yt-comic-page-figure"
            style={{ maxWidth, aspectRatio: aspect }}
          >
            {page ? (
              <ComicReaderImage
                key={page.url}
                src={resolveApiUrl(page.url)}
                alt={`${title} - Trang ${page.page_number}`}
                width={page.width || slot.width}
                height={page.height || slot.height}
                loading="lazy"
                decoding="async"
                className="yt-comic-page-img"
              />
            ) : nearReader ? (
              <div
                className="comic-page-skeleton"
                aria-label={`Đang chờ tải trang ${slot.page_number}`}
              >
                <span className="tabular" style={{ fontSize: '0.84rem', fontWeight: 700 }}>
                  Trang {slot.page_number} / {totalPages}
                </span>
                <button
                  type="button"
                  className="yt-chip"
                  onClick={() => onLoadPage(slot.page_number)}
                >
                  Tải quanh trang {slot.page_number}
                </button>
              </div>
            ) : null}
          </figure>
        );
      })}
    </div>
  );
});

function pageAtReadingLine(container: HTMLDivElement): number {
  const line = window.innerHeight / 4;
  const slots = container.children;
  let start = 0;
  let end = slots.length - 1;
  while (start < end) {
    const mid = Math.floor((start + end) / 2);
    if (slots[mid].getBoundingClientRect().bottom < line) start = mid + 1;
    else end = mid;
  }
  const slot = slots[start] as HTMLElement | undefined;
  return slot?.getBoundingClientRect().height ? Number(slot.dataset.comicPage) : 0;
}

function isReaderControl(target: EventTarget) {
  return target instanceof Element && Boolean(target.closest('button, a, input, select, label, header, footer'));
}

export function ComicReaderPage() {
  const { id = '' } = useParams<{ id: string }>();
  return <ComicReader key={id} id={id} />;
}

function ComicReader({ id }: { id: string }) {
  const location = useLocation();
  const navigate = useNavigate();
  const { settings } = useClientSettings();
  const navState = (location.state as (WatchNavState & { rollbackOrigin?: RollbackOrigin }) | null) ?? null;
  const windowSize = Math.max(6, Math.min(20, settings.comic_window_size || 10));
  const defaultMode: ReaderMode = settings.comic_default_mode === 'single' ? 'single' : 'strip';
  const progressKey = 'comic.' + id;
  const initialWindowSize = useRef(windowSize).current;

  const [comic, setComic] = useState<ComicItem | null>(null);
  const [pagesMap, setPagesMap] = useState<Map<number, ComicPage>>(() => new Map());
  const [loading, setLoading] = useState(true);
  const [loadingWindow, setLoadingWindow] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [switchError, setSwitchError] = useState('');
  const [error, setError] = useState<{ offline: boolean; message: string } | null>(null);
  const [readerMode, setReaderMode] = useState<ReaderMode>(defaultMode);
  const [widthPreset, setWidthPreset] = useState<WidthPreset>('compact');
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [hudVisible, setHudVisible] = useState(true);
  const [currentPage, setCurrentPage] = useState(1);
  const [stripStart, setStripStart] = useState(1);
  const [jumpInput, setJumpInput] = useState('1');
  const [scrubPage, setScrubPage] = useState<number | null>(null);

  const stripRef = useRef<HTMLDivElement | null>(null);
  const stripAnchor = useRef<{ page: number; top: number } | null>(null);
  const alignedScrollY = useRef<number | null>(null);
  const mountedRef = useRef(false);
  const pageRef = useRef(1);
  const pagesMapRef = useRef(new Map<number, ComicPage>());
  const inFlightPages = useRef(new Set<number>());
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const lastTapRef = useRef<{ x: number; y: number; time: number } | null>(null);
  const lastTouchEndRef = useRef(-Infinity);
  const scrubbingRef = useRef(false);
  const saveTimerRef = useRef<number | undefined>(undefined);
  const pendingProgress = useRef<{ page: number; position: string } | null>(null);
  const savingProgress = useRef(false);

  const totalPages = Math.max(comic?.page_count || 0, comic?.page_slots?.length || 0, comic?.pages?.length || 0);
  const pageSlots = useMemo(() => buildPageSlots(comic, new Map(
    comic?.pages?.map((page) => [page.page_number, page]),
  )), [comic]);
  const stripSlots = useMemo(() => (
    totalPages > 300 ? pageSlots.slice(stripStart - 1, stripStart - 1 + STRIP_WINDOW_SIZE) : pageSlots
  ), [pageSlots, stripStart, totalPages]);

  const flushProgress = useCallback(async () => {
    window.clearTimeout(saveTimerRef.current);
    if (savingProgress.current || pendingProgress.current === null) return;
    const progress = pendingProgress.current;
    pendingProgress.current = null;
    savingProgress.current = true;
    try {
      await api.updateComicProgress(id, progress.page);
      if (readBrowsingPosition(progressKey) === progress.position) {
        saveBrowsingPosition(progressKey, progress.position + ':synced');
      }
    } catch {
      // Keep local progress and retry the latest position on reconnect.
      if (pendingProgress.current === null) {
        pendingProgress.current = progress;
        return;
      }
    } finally {
      savingProgress.current = false;
    }
    if (pendingProgress.current !== null) {
      const delay = !mountedRef.current || document.visibilityState === 'hidden' ? 0 : 400;
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = window.setTimeout(() => void flushProgress(), delay);
    }
  }, [id, progressKey]);

  const saveProgress = useCallback((page: number) => {
    const position = page + ':' + Date.now();
    saveBrowsingPosition(progressKey, position);
    pendingProgress.current = { page, position };
    window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => void flushProgress(), 400);
  }, [flushProgress, progressKey]);

  useEffect(() => {
    mountedRef.current = true;
    const flush = () => void flushProgress();
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    window.addEventListener('pagehide', flush);
    window.addEventListener('online', flush);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      mountedRef.current = false;
      window.removeEventListener('pagehide', flush);
      window.removeEventListener('online', flush);
      document.removeEventListener('visibilitychange', onVisibility);
      flush();
    };
  }, [flushProgress]);

  const selectPage = useCallback((page: number) => {
    if (pageRef.current === page) return;
    pageRef.current = page;
    setCurrentPage(page);
    saveProgress(page);
  }, [saveProgress]);

  useEffect(() => {
    setReaderMode(defaultMode);
  }, [defaultMode]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    const [rawPage, rawTime, syncStatus] = readBrowsingPosition(progressKey).split(':');
    const savedPage = Number(rawPage);
    const savedAt = Number(rawTime);
    const hasLocal = Number.isSafeInteger(savedPage) && savedPage > 0 && Number.isFinite(savedAt);
    const offset = hasLocal ? Math.max(0, savedPage - 1 - Math.floor(initialWindowSize / 2)) : 0;
    void api.getComic(id, { offset, limit: initialWindowSize }).then((data) => {
      if (cancelled) return;
      const initial = new Map((data.pages || []).map((page) => [page.page_number, page]));
      pagesMapRef.current = initial;
      setPagesMap(initial);
      setComic(data);

      const useLocal = hasLocal && (syncStatus !== 'synced' || savedAt >= (Date.parse(data.last_read_at || '') || 0));
      const total = Math.max(data.page_count, data.page_slots?.length || 0, initial.size, 1);
      const start = Math.max(1, Math.min(total, (useLocal ? savedPage : data.last_read_page) || 1));
      pageRef.current = start;
      setCurrentPage(start);
      setStripStart(stripWindowStart(start, total));
      saveProgress(start);
    }).catch((err: unknown) => {
      if (cancelled) return;
      if (err instanceof OfflineError) {
        setError({ offline: true, message: 'Không thể đọc truyện khi đang ngoại tuyến.' });
      } else {
        setError({ offline: false, message: err instanceof ApiError ? err.message : 'Không thể tải nội dung truyện.' });
      }
    }).finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => { cancelled = true; };
  }, [id, initialWindowSize, progressKey, saveProgress]);

  const fetchPageRange = useCallback(async (start: number, end: number) => {
    const pending = inFlightPages.current;
    const missing: number[] = [];
    for (let page = Math.max(1, start); page <= Math.min(end, totalPages); page++) {
      if (!pagesMapRef.current.has(page) && !pending.has(page)) missing.push(page);
    }
    if (!missing.length) return;
    // Keep overlapping requests from fetching any of the same pages.
    const runs: { start: number; end: number }[] = [];
    for (const page of missing) {
      const run = runs[runs.length - 1];
      if (run && run.end === page - 1) run.end = page;
      else runs.push({ start: page, end: page });
      pending.add(page);
    }
    setLoadingWindow(true);
    const pages = await Promise.all(runs.map(async (run) => {
      try {
        const result = await retryWithBackoff(
          () => api.listComicPages(id, run.start - 1, run.end - run.start + 1),
          { maxRetries: 2, baseDelayMs: 500, shouldAbort: () => !mountedRef.current },
        );
        return result.pages || [];
      } catch {
        return [];
      }
    }));
    missing.forEach((page) => pending.delete(page));
    if (!mountedRef.current) return;
    const incoming = pages.flat();
    if (incoming.length) {
      const next = new Map(pagesMapRef.current);
      for (const page of incoming) next.set(page.page_number, page);
      if (totalPages > 300) {
        // Keep metadata for the active area and discard abandoned distant requests.
        const center = pageRef.current;
        for (const page of next.keys()) {
          if (Math.abs(center - page) > STRIP_WINDOW_SIZE) next.delete(page);
        }
      }
      pagesMapRef.current = next;
      setPagesMap(next);
    }
    if (!pending.size) setLoadingWindow(false);
  }, [id, totalPages]);

  const loadAroundPage = useCallback((page: number) => {
    const cache = pagesMapRef.current;
    if (!cache.has(page)) {
      const start = Math.max(1, page - Math.floor(windowSize / 2));
      void fetchPageRange(start, start + windowSize);
    } else if (page + 2 <= totalPages && !cache.has(page + 2)) {
      const first = cache.has(page + 1) ? page + 2 : page + 1;
      void fetchPageRange(first, first + windowSize - 1);
    } else if (page - 2 >= 1 && !cache.has(page - 2)) {
      void fetchPageRange(page - windowSize - 1, page - 1);
    }
  }, [fetchPageRange, totalPages, windowSize]);

  const findStripPage = useCallback((page: number) => (
    stripRef.current?.querySelector<HTMLElement>('[data-comic-page="' + page + '"]')
  ), []);

  const alignStripPage = useCallback((page: number) => {
    findStripPage(page)?.scrollIntoView?.({ behavior: 'instant', block: 'start' });
    alignedScrollY.current = window.scrollY;
  }, [findStripPage]);

  useLayoutEffect(() => {
    if (loading || !totalPages) return;
    if (readerMode === 'strip') {
      const anchor = stripAnchor.current;
      stripAnchor.current = null;
      const slot = anchor && findStripPage(anchor.page);
      if (slot && anchor) {
        const shift = slot.getBoundingClientRect().top - anchor.top;
        if (shift) window.scrollBy({ top: shift, behavior: 'instant' });
        alignedScrollY.current = window.scrollY;
      } else {
        alignStripPage(pageRef.current);
      }
    } else if (window.scrollY) {
      window.scrollTo({ top: 0, behavior: 'instant' });
    }
  }, [alignStripPage, findStripPage, loading, readerMode, stripStart, totalPages, widthPreset]);

  useEffect(() => {
    if (!loading && totalPages) loadAroundPage(currentPage);
  }, [currentPage, loadAroundPage, loading, totalPages]);

  useEffect(() => {
    if (loading || readerMode !== 'strip') return;
    let frame: number | null = null;
    const onScroll = () => {
      if (frame !== null) return;
      frame = window.requestAnimationFrame(() => {
        frame = null;
        const strip = stripRef.current;
        if (!strip || scrubbingRef.current || window.scrollY === alignedScrollY.current) return;
        alignedScrollY.current = null;
        const page = pageAtReadingLine(strip);
        if (page <= 0) return;
        selectPage(page);
        if (totalPages <= 300) return;
        const offset = page - stripStart;
        if (offset >= STRIP_WINDOW_MARGIN && offset < STRIP_WINDOW_SIZE - STRIP_WINDOW_MARGIN) return;
        const start = stripWindowStart(page, totalPages);
        const slot = start !== stripStart && findStripPage(page);
        if (slot) {
          stripAnchor.current = { page, top: slot.getBoundingClientRect().top };
          setStripStart(start);
        }
      });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      if (frame !== null) window.cancelAnimationFrame(frame);
    };
  }, [findStripPage, loading, readerMode, selectPage, stripStart, totalPages]);

  useEffect(() => {
    if (optionsOpen) setJumpInput(String(pageRef.current));
  }, [optionsOpen]);

  useEffect(() => {
    if (readerMode !== 'single') return;
    for (const offset of [1, -1]) {
      const neighbor = pagesMap.get(currentPage + offset);
      if (neighbor) {
        const image = new Image();
        image.fetchPriority = 'low';
        image.src = resolveApiUrl(neighbor.url);
      }
    }
  }, [currentPage, pagesMap, readerMode]);

  const jumpToPage = useCallback((target: number) => {
    if (!totalPages || !Number.isSafeInteger(target)) return;
    const page = Math.max(1, Math.min(totalPages, target));
    selectPage(page);
    if (totalPages > 300 && (page < stripStart || page >= stripStart + STRIP_WINDOW_SIZE)) {
      stripAnchor.current = null;
      setStripStart(stripWindowStart(page, totalPages));
    } else if (readerMode === 'strip') {
      alignStripPage(page);
    }
    loadAroundPage(page);
  }, [alignStripPage, loadAroundPage, readerMode, selectPage, stripStart, totalPages]);

  const toggleHud = useCallback(() => {
    scrubbingRef.current = false;
    setScrubPage(null);
    setOptionsOpen(false);
    setHudVisible((visible) => !visible);
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isEditableElement(document.activeElement) || e.defaultPrevented) return;
      if (e.key === 'Escape') {
        if (optionsOpen) setOptionsOpen(false);
        else toggleHud();
        return;
      }
      if (readerMode !== 'single') return;
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
        e.preventDefault();
        jumpToPage(pageRef.current + 1);
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
        e.preventDefault();
        jumpToPage(pageRef.current - 1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [jumpToPage, optionsOpen, readerMode, toggleHud]);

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

  async function switchComic(direction: -1 | 1) {
    if (leaving) return;
    setLeaving(true);
    setSwitchError('');
    try {
      const target = await resolveBackToListTarget('comic', id, navState, settings.comics_page_size || 24);
      const search = new URL(target.to, window.location.origin).searchParams;
      const limit = Number(search.get('limit')) || navState?.rollbackOrigin?.limit || settings.comics_page_size || 24;
      const sort = search.get('sort') || 'newest';
      const favorite = search.get('favorite') === 'true';
      const q = search.get('q') || '';
      const list = (page: number) => api.listComics({ page, limit, sort, favorite, q });
      let listPage = target.page;
      let result = await list(listPage);
      const index = result.items.findIndex((item) => item.id === id);
      let next = index >= 0 ? result.items[index + direction] : undefined;
      if (!next && index >= 0 && listPage + direction >= 1 && listPage + direction <= (result.total_pages || 1)) {
        listPage += direction;
        result = await list(listPage);
        next = direction === 1 ? result.items[0] : result.items.at(-1);
      }
      if (!mountedRef.current) return;
      if (next) {
        search.delete('focus_id');
        search.set('page', String(listPage));
        navigate('/comics/' + encodeURIComponent(next.id), {
          state: buildViewerNavState({
            kind: 'comic', route: '/comics', page: listPage, limit, sort, favorite, q,
            focusId: next.id, search: search.toString(),
          }),
        });
      } else {
        setSwitchError(direction === 1 ? 'Không có truyện tiếp theo.' : 'Không có truyện trước.');
      }
    } catch {
      setSwitchError('Không tải được danh sách truyện.');
    } finally {
      setLeaving(false);
    }
  }

  function handleReaderDoubleClick(e: React.MouseEvent<HTMLDivElement>) {
    if (isReaderControl(e.target) || performance.now() - lastTouchEndRef.current < 500) return;
    toggleHud();
  }

  function handleTouchStart(e: React.TouchEvent<HTMLDivElement>) {
    if (e.touches.length !== 1 || isReaderControl(e.target)) {
      touchStartRef.current = null;
      lastTapRef.current = null;
      return;
    }
    touchStartRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
  }

  function handleTouchEnd(e: React.TouchEvent<HTMLDivElement>) {
    const start = touchStartRef.current;
    touchStartRef.current = null;
    lastTouchEndRef.current = performance.now();
    if (!start || e.changedTouches.length !== 1) return;

    const { clientX: x, clientY: y } = e.changedTouches[0];
    const dx = x - start.x;
    const dy = y - start.y;
    if (readerMode === 'single' && Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.4) {
      jumpToPage(pageRef.current + (dx < 0 ? 1 : -1));
    }

    const previousTap = lastTapRef.current;
    lastTapRef.current = null;
    if (Math.hypot(dx, dy) >= 12) return;
    const time = lastTouchEndRef.current;
    if (previousTap && time - previousTap.time <= 300 && Math.hypot(x - previousTap.x, y - previousTap.y) <= 32) {
      toggleHud();
    } else {
      lastTapRef.current = { x, y, time };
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
  const stripBlockStart = Math.floor((currentPage - 1) / windowSize) * windowSize + 1;
  const readerClass = [
    'comic-reader-shell',
    readerMode === 'single' && 'is-single',
    !hudVisible && 'is-immersive',
  ].filter(Boolean).join(' ');

  return (
    <div
      className={readerClass}
      onDoubleClick={handleReaderDoubleClick}
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={() => {
        touchStartRef.current = null;
        lastTapRef.current = null;
      }}
    >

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
              <button type="button" className="comic-reader-icon-btn" onClick={toggleHud} aria-label="Xem toàn màn">
                <Maximize size={16} aria-hidden="true" />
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
                  <div className="comic-switch-row">
                    <button type="button" className="yt-chip" disabled={leaving} onClick={() => void switchComic(-1)}>Truyện trước</button>
                    <button type="button" className="yt-chip" disabled={leaving} onClick={() => void switchComic(1)}>Truyện sau</button>
                  </div>
                  {switchError && <span role="status">{switchError}</span>}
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

      {!hudVisible && (
        <button type="button" className="yt-reader-hud-fab" aria-label="Hiện điều khiển đọc truyện" onClick={toggleHud}>
          <Minimize size={18} aria-hidden="true" />
        </button>
      )}

      {/* Main Reader Viewport */}
      {totalPages === 0 ? (
        <StatePanel kind="empty" title="Truyện chưa có trang nào" message="Hãy thêm ảnh trang truyện trong mục Quản lý." />
      ) : readerMode === 'strip' ? (
        <ComicStrip
          containerRef={stripRef}
          pageSlots={stripSlots}
          pagesMap={pagesMap}
          maxWidth={maxWidth}
          title={comic.title}
          totalPages={totalPages}
          firstRenderedPage={stripBlockStart - windowSize}
          lastRenderedPage={stripBlockStart + 2 * windowSize - 1}
          onLoadPage={loadAroundPage}
        />
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '12px' }}>
          {singlePage ? (
            <figure className="yt-comic-page-figure yt-comic-page-figure--single" style={{ width: '100%', maxWidth, margin: 0 }}>
              <ComicReaderImage
                key={singlePage.url}
                src={resolveApiUrl(singlePage.url)}
                alt={`${comic.title} - Trang ${singlePage.page_number}`}
                width={singlePage.width || undefined}
                height={singlePage.height || undefined}
                decoding="async"
                className="yt-comic-page-img"
                style={{ maxHeight: hudVisible ? '84dvh' : '100dvh', maxWidth: '100%', width: 'auto', margin: '0 auto', objectFit: 'contain' }}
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
              <span className="tabular">{loadingWindow ? 'Đang tải' : 'Chưa tải được'} trang {currentPage}</span>
              {!loadingWindow && (
                <button type="button" className="yt-chip" onClick={() => loadAroundPage(currentPage)}>Thử lại</button>
              )}
            </div>
          )}
        </div>
      )}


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
              onClick={() => jumpToPage(pageRef.current - 1)}
            >
              <ChevronLeft size={18} />
            </button>

            <input
              type="range"
              aria-label="Thanh trượt chọn trang"
              className="comic-reader-scrubber"
              min={1}
              max={totalPages}
              value={scrubPage ?? currentPage}
              onPointerDown={(e) => {
                scrubbingRef.current = true;
                e.currentTarget.setPointerCapture?.(e.pointerId);
              }}
              onChange={(e) => {
                const next = Number(e.target.value);
                if (scrubbingRef.current) setScrubPage(next);
                else jumpToPage(next);
              }}
              onPointerUp={(e) => {
                scrubbingRef.current = false;
                setScrubPage(null);
                jumpToPage(Number(e.currentTarget.value));
              }}
              onLostPointerCapture={() => {
                scrubbingRef.current = false;
                setScrubPage(null);
              }}
              onPointerCancel={() => {
                scrubbingRef.current = false;
                setScrubPage(null);
              }}
            />

            <span className="tabular" style={{ fontSize: '0.84rem', fontWeight: 700, whiteSpace: 'nowrap', flexShrink: 0 }}>
              <span className="yt-desktop-only">Đang xem </span>
              {scrubPage ?? currentPage} / {totalPages}{loadingWindow ? ' · …' : ''}
            </span>

            <button
              type="button"
              className="comic-reader-icon-btn"
              disabled={currentPage >= totalPages}
              aria-label="Trang sau"
              onClick={() => jumpToPage(pageRef.current + 1)}
            >
              <ChevronRight size={18} />
            </button>
          </motion.footer>
        )}
      </AnimatePresence>
    </div>
  );
}
