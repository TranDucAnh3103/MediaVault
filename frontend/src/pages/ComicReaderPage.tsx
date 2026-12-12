import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { AnimatePresence, motion } from 'motion/react';
import { Button } from '@mui/material';
import { ArrowLeft, ChevronLeft, ChevronRight, Eye, EyeOff, Heart, SlidersHorizontal } from 'lucide-react';
import { ApiError, OfflineError, api, resolveApiUrl } from '../api/client';
import type { ComicItem, ComicPage } from '../api/types';
import { ComicReaderSkeleton } from '../components/PageMotion';
import { StatePanel } from '../components/StatePanel';
import { PANEL_TRANSITION } from '../theme/motionTokens';
import { isEditableElement } from '../utils/format';

type ReaderMode = 'strip' | 'single';
type WidthPreset = 'fit' | 'compact' | 'wide';
const COMIC_PAGE_BATCH_SIZE = 10;

function mergePagesOrdered(existing: ComicPage[], incoming: ComicPage[]): ComicPage[] {
  if (incoming.length === 0) return existing;
  const byNum = new Map<number, ComicPage>();
  for (const p of existing) byNum.set(p.page_number, p);
  for (const p of incoming) byNum.set(p.page_number, p);
  return Array.from(byNum.values()).sort((a, b) => a.page_number - b.page_number);
}

export function ComicReaderPage() {
  const { id } = useParams<{ id: string }>();

  const [comic, setComic] = useState<ComicItem | null>(null);
  const [pages, setPages] = useState<ComicPage[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<{ offline: boolean; message: string } | null>(null);

  const [readerMode, setReaderMode] = useState<ReaderMode>('strip');
  const [widthPreset, setWidthPreset] = useState<WidthPreset>('compact');
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [hudVisible, setHudVisible] = useState(true);
  const [currentPage, setCurrentPage] = useState(1);
  const [resumeDismissed, setResumeDismissed] = useState(false);

  const stripRef = useRef<HTMLDivElement | null>(null);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const lastSavedPageRef = useRef<number>(0);
  const saveTimerRef = useRef<number | null>(null);
  const pagesRef = useRef<ComicPage[]>([]);
  const loadingMoreRef = useRef(false);
  pagesRef.current = pages;

  const totalPages = Math.max(comic?.page_count || 0, pages.length);
  const hasMorePages = pages.length < totalPages;

  const load = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    setError(null);
    loadingMoreRef.current = false;
    try {
      const data = await api.getComic(id, { offset: 0, limit: COMIC_PAGE_BATCH_SIZE });
      const initialPages = data.pages || [];
      setComic(data);
      setPages(initialPages);
      pagesRef.current = initialPages;
      lastSavedPageRef.current = data.last_read_page || 0;
      setCurrentPage(data.last_read_page > 0 ? data.last_read_page : 1);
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
  }, [id]);

  const loadMorePages = useCallback(
    async (minLoadedCount?: number) => {
      if (!id || !comic || loadingMoreRef.current) return;
      const total = Math.max(comic.page_count || 0, pagesRef.current.length);
      if (pagesRef.current.length >= total) return;

      loadingMoreRef.current = true;
      setLoadingMore(true);
      try {
        let currentList = pagesRef.current;
        const target = Math.min(total, Math.max(minLoadedCount ?? currentList.length + COMIC_PAGE_BATCH_SIZE, currentList.length + COMIC_PAGE_BATCH_SIZE));
        while (currentList.length < target && currentList.length < total) {
          const win = await api.listComicPages(id, currentList.length, COMIC_PAGE_BATCH_SIZE);
          const batch = win.pages || [];
          if (batch.length === 0) break;
          currentList = mergePagesOrdered(currentList, batch);
          pagesRef.current = currentList;
          setPages(currentList);
          if (!win.has_more) break;
        }
      } catch {
        // Non-fatal: user can retry via manual "Tải tiếp 10 ảnh" button.
      } finally {
        loadingMoreRef.current = false;
        setLoadingMore(false);
      }
    },
    [id, comic],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const scheduleProgressSave = useCallback(
    (pageNum: number) => {
      if (!id || pageNum < 1 || pageNum === lastSavedPageRef.current) return;
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
      saveTimerRef.current = window.setTimeout(() => {
        lastSavedPageRef.current = pageNum;
        void api.updateComicProgress(id, pageNum).catch(() => {});
      }, 600);
    },
    [id],
  );

  useEffect(() => {
    return () => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
    };
  }, []);

  // Track visible page in vertical strip mode and prefetch next 10 pages at the 9th image of current batch.
  useEffect(() => {
    if (readerMode !== 'strip' || pages.length === 0 || typeof IntersectionObserver === 'undefined') {
      return;
    }
    const container = stripRef.current;
    if (!container) return;
    const nodes = container.querySelectorAll<HTMLElement>('[data-comic-page]');
    if (nodes.length === 0) return;

    const triggerThreshold = Math.max(1, pages.length - 1);
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting && entry.target instanceof HTMLElement) {
            const p = Number(entry.target.dataset.comicPage);
            if (p >= 1) {
              setCurrentPage(p);
              scheduleProgressSave(p);
              if (p >= triggerThreshold && hasMorePages) {
                void loadMorePages();
              }
            }
          }
        }
      },
      { threshold: 0.4 },
    );

    nodes.forEach((n) => observer.observe(n));
    return () => observer.disconnect();
  }, [readerMode, pages.length, hasMorePages, loadMorePages, scheduleProgressSave]);

  // Also trigger 10-page prefetch when single-page mode reaches the 9th image of current batch.
  useEffect(() => {
    if (hasMorePages && currentPage >= Math.max(1, pages.length - 1)) {
      void loadMorePages(Math.max(pages.length + COMIC_PAGE_BATCH_SIZE, currentPage + 1));
    }
  }, [currentPage, pages.length, hasMorePages, loadMorePages]);

  const jumpToPage = useCallback(
    async (targetPage: number) => {
      if (totalPages === 0) return;
      const clamped = Math.max(1, Math.min(totalPages, targetPage));
      if (clamped > pagesRef.current.length && hasMorePages) {
        await loadMorePages(clamped);
      }
      setCurrentPage(clamped);
      scheduleProgressSave(clamped);
      if (readerMode === 'strip') {
        const scrollAfterRender = () => {
          const el = stripRef.current?.querySelector<HTMLElement>(`[data-comic-page="${clamped}"]`);
          if (el && typeof el.scrollIntoView === 'function') {
            el.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }
        };
        requestAnimationFrame(scrollAfterRender);
      } else {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    },
    [readerMode, totalPages, hasMorePages, loadMorePages, scheduleProgressSave],
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isEditableElement(e.target)) return;
      if (e.isComposing || e.keyCode === 229) return;
      if (readerMode !== 'single' || totalPages === 0) return;

      if (e.key === 'ArrowRight' || e.key === ' ') {
        e.preventDefault();
        jumpToPage(currentPage + 1);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        jumpToPage(currentPage - 1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [readerMode, totalPages, currentPage, jumpToPage]);

  async function handleToggleFavorite() {
    if (!comic) return;
    const updated = await api.patchComic(comic.id, { is_favorite: !comic.is_favorite });
    setComic((prev) => (prev ? { ...prev, ...updated, pages: prev.pages } : updated));
  }

  if (loading) {
    return <ComicReaderSkeleton />;
  }

  if (error) {
    return (
      <div>
        <StatePanel
          kind={error.offline ? 'offline' : 'error'}
          title={error.offline ? 'Ngoại tuyến' : 'Không thể mở truyện'}
          message={error.message}
          onRetry={() => void load()}
        />
        <div style={{ marginTop: '14px' }}>
          <Button component={Link} to="/comics" startIcon={<ArrowLeft size={16} aria-hidden="true" />}>
            Quay lại Truyện
          </Button>
        </div>
      </div>
    );
  }

  if (!comic) return null;

  const maxWidth = widthPreset === 'compact' ? '760px' : widthPreset === 'wide' ? '1040px' : '100%';
  const singlePage = pages.find((p) => p.page_number === currentPage) || pages[0];

  function handleTouchStart(e: React.TouchEvent<HTMLDivElement>) {
    if (e.touches.length !== 1) return;
    touchStartRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
  }

  function handleTouchEnd(e: React.TouchEvent<HTMLDivElement>) {
    const start = touchStartRef.current;
    touchStartRef.current = null;
    if (!start || readerMode !== 'single' || e.changedTouches.length !== 1) return;
    const dx = e.changedTouches[0].clientX - start.x;
    const dy = e.changedTouches[0].clientY - start.y;
    if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.2) {
      if (dx < 0) {
        jumpToPage(currentPage + 1);
      } else {
        jumpToPage(currentPage - 1);
      }
    }
  }

  return (
    <div className="yt-reader-page">
      <header className={`yt-reader-bar yt-reader-hud-top ${hudVisible || optionsOpen ? '' : 'is-hidden'}`}>
        <div className="yt-reader-bar-start">
          <Link to="/comics" className="yt-chip yt-reader-back" aria-label="Quay lại danh sách truyện">
            <ArrowLeft size={16} aria-hidden="true" />
            <span className="yt-desktop-only">Truyện</span>
          </Link>
          <h1 className="yt-reader-title">
            {comic.title}
          </h1>
        </div>

        <div className="yt-reader-bar-end">
          {totalPages > 0 && (
            <span className="tabular yt-reader-counter">
              Trang {currentPage} / {totalPages}
            </span>
          )}

          <button
            type="button"
            className={`yt-chip ${comic.is_favorite ? 'is-active' : ''}`}
            aria-label={comic.is_favorite ? 'Bỏ yêu thích' : 'Yêu thích'}
            aria-pressed={comic.is_favorite}
            onClick={() => void handleToggleFavorite()}
          >
            <Heart size={16} fill={comic.is_favorite ? 'currentColor' : 'none'} aria-hidden="true" />
          </button>

          <button
            type="button"
            className="yt-chip yt-mobile-only"
            aria-label="Ẩn thanh điều khiển"
            onClick={() => {
              setOptionsOpen(false);
              setHudVisible(false);
            }}
          >
            <EyeOff size={16} aria-hidden="true" />
          </button>

          <button
            type="button"
            className={`yt-chip ${optionsOpen ? 'is-active' : ''}`}
            aria-expanded={optionsOpen}
            onClick={() => {
              setHudVisible(true);
              setOptionsOpen((o) => !o);
            }}
          >
            <SlidersHorizontal size={16} aria-hidden="true" />
            <span className="yt-desktop-only">Tùy chọn</span>
          </button>
        </div>
      </header>

      <AnimatePresence initial={false}>
        {optionsOpen && (
          <motion.div
            key="reader-options-panel"
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={PANEL_TRANSITION}
            className="yt-panel yt-reader-options"
          >
            <div className="yt-flex-row">
              <span className="field-label">Chế độ đọc:</span>
              <button
                type="button"
                className={`yt-chip ${readerMode === 'strip' ? 'is-active' : ''}`}
                aria-pressed={readerMode === 'strip'}
                onClick={() => setReaderMode('strip')}
              >
                Cuộn dọc
              </button>
              <button
                type="button"
                className={`yt-chip ${readerMode === 'single' ? 'is-active' : ''}`}
                aria-pressed={readerMode === 'single'}
                onClick={() => setReaderMode('single')}
              >
                Từng trang
              </button>
            </div>

            <div className="yt-flex-row">
              <label className="yt-flex-row yt-desktop-only" style={{ gap: '6px' }}>
                <span className="field-label">Khung đọc</span>
                <select
                  className="yt-select"
                  aria-label="Độ rộng khung đọc"
                  value={widthPreset}
                  onChange={(e) => setWidthPreset(e.target.value as WidthPreset)}
                >
                  <option value="compact">Gọn (760px)</option>
                  <option value="wide">Rộng (1040px)</option>
                  <option value="fit">Toàn chiều ngang</option>
                </select>
              </label>

              {totalPages > 0 && (
                <label className="yt-flex-row" style={{ gap: '6px' }}>
                  <span className="field-label">Tới trang</span>
                  <select
                    className="yt-select tabular"
                    aria-label="Chọn trang"
                    value={currentPage}
                    onChange={(e) => jumpToPage(Number(e.target.value))}
                  >
                    {Array.from({ length: totalPages }, (_, i) => i + 1).map((pageNum) => (
                      <option key={pageNum} value={pageNum}>
                        Trang {pageNum}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {comic.last_read_page > 1 && !resumeDismissed && totalPages > 1 && (
        <div className="yt-subpanel yt-flex-row yt-flex-between" style={{ marginBottom: '14px' }}>
          <span style={{ fontSize: '0.88rem' }}>
            Đọc tiếp từ <strong className="tabular">Trang {comic.last_read_page}</strong>?
          </span>
          <div className="yt-flex-row">
            <Button
              type="button"
              size="small"
              variant="contained"
              color="primary"
              onClick={() => {
                setResumeDismissed(true);
                jumpToPage(comic.last_read_page);
              }}
            >
              Đọc tiếp
            </Button>
            <Button type="button" size="small" onClick={() => setResumeDismissed(true)}>
              Bỏ qua
            </Button>
          </div>
        </div>
      )}

      {totalPages === 0 ? (
        <StatePanel
          kind="empty"
          title="Bộ truyện chưa có trang ảnh nào"
          message="Hãy tải thêm ảnh trang truyện ở mục Tải lên."
        />
      ) : readerMode === 'strip' ? (
        <div
          ref={stripRef}
          className="yt-comic-strip"
          style={{ maxWidth, margin: '0 auto' }}
        >
          {pages.map((page, idx) => (
            <figure key={page.id} data-comic-page={page.page_number} className="yt-comic-page-figure">
              <img
                src={resolveApiUrl(page.url)}
                alt={`${comic.title} - Trang ${page.page_number}`}
                width={page.width > 0 ? page.width : undefined}
                height={page.height > 0 ? page.height : undefined}
                loading={idx < 3 ? undefined : 'lazy'}
                decoding="async"
                className="yt-comic-page-img"
              />
            </figure>
          ))}
          {hasMorePages && (
            <div style={{ display: 'flex', justifyContent: 'center', padding: '14px 0 6px' }}>
              <Button
                type="button"
                variant="outlined"
                disabled={loadingMore}
                onClick={() => void loadMorePages()}
              >
                {loadingMore
                  ? `Đang tải thêm 10 ảnh (${pages.length}/${totalPages})...`
                  : `Tải tiếp 10 ảnh (${pages.length}/${totalPages})`}
              </Button>
            </div>
          )}
        </div>
      ) : (
        <div
          style={{ maxWidth, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: '14px' }}
          onTouchStart={handleTouchStart}
          onTouchEnd={handleTouchEnd}
        >
          {singlePage && (
            <figure className="yt-comic-page-figure yt-comic-page-figure--single">
              <img
                src={resolveApiUrl(singlePage.url)}
                alt={`${comic.title} - Trang ${singlePage.page_number}`}
                width={singlePage.width > 0 ? singlePage.width : undefined}
                height={singlePage.height > 0 ? singlePage.height : undefined}
                className="yt-comic-page-img"
              />
              <div className="yt-reader-tap-zones" aria-label="Vùng chạm điều hướng trang">
                <button
                  type="button"
                  className="yt-reader-tap-zone"
                  aria-label="Trang trước"
                  disabled={currentPage <= 1}
                  onClick={() => jumpToPage(currentPage - 1)}
                />
                <button
                  type="button"
                  className="yt-reader-tap-zone"
                  aria-label={hudVisible ? 'Ẩn thanh đọc truyện' : 'Hiện thanh đọc truyện'}
                  onClick={() => setHudVisible((v) => !v)}
                />
                <button
                  type="button"
                  className="yt-reader-tap-zone"
                  aria-label="Trang sau"
                  disabled={currentPage >= totalPages}
                  onClick={() => jumpToPage(currentPage + 1)}
                />
              </div>
            </figure>
          )}

          <div
            className="yt-desktop-only"
            style={{ justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}
          >
            <Button
              type="button"
              disabled={currentPage <= 1}
              onClick={() => jumpToPage(currentPage - 1)}
              startIcon={<ChevronLeft size={16} aria-hidden="true" />}
            >
              Trang trước
            </Button>
            <span className="tabular" style={{ fontSize: '0.9rem', fontWeight: 600 }}>
              {currentPage} / {totalPages}
            </span>
            <Button
              type="button"
              variant="contained"
              color="primary"
              disabled={currentPage >= totalPages}
              onClick={() => jumpToPage(currentPage + 1)}
              endIcon={<ChevronRight size={16} aria-hidden="true" />}
            >
              Trang sau
            </Button>
          </div>
        </div>
      )}

      <AnimatePresence>
        {!hudVisible && !optionsOpen && (
          <motion.button
            key="reader-hud-restore"
            type="button"
            className="yt-reader-hud-fab yt-mobile-only"
            aria-label="Hiện thanh điều khiển đọc truyện"
            initial={{ opacity: 0, scale: 0.85 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.85 }}
            transition={PANEL_TRANSITION}
            onClick={() => setHudVisible(true)}
          >
            <Eye size={18} aria-hidden="true" />
          </motion.button>
        )}
      </AnimatePresence>

      {totalPages > 1 && (
        <div
          className={`yt-reader-hud-bottom yt-mobile-only ${hudVisible || optionsOpen ? '' : 'is-hidden'}`}
          role="region"
          aria-label="Thanh chuyển trang nhanh"
        >
          <button
            type="button"
            className="yt-icon-btn"
            disabled={currentPage <= 1}
            aria-label="Trang trước"
            onClick={() => jumpToPage(currentPage - 1)}
          >
            <ChevronLeft size={20} aria-hidden="true" />
          </button>
          <input
            type="range"
            min={1}
            max={totalPages}
            value={currentPage}
            aria-label="Kéo tới trang"
            className="yt-reader-scrubber"
            onChange={(e) => jumpToPage(Number(e.target.value))}
          />
          <span className="tabular yt-reader-hud-count">
            {currentPage}/{totalPages}
          </span>
          <button
            type="button"
            className="yt-icon-btn"
            disabled={currentPage >= totalPages}
            aria-label="Trang sau"
            onClick={() => jumpToPage(currentPage + 1)}
          >
            <ChevronRight size={20} aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}
