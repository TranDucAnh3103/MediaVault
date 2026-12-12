import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Button } from '@mui/material';
import { ArrowLeft, ChevronLeft, ChevronRight, Heart, SlidersHorizontal } from 'lucide-react';
import { ApiError, OfflineError, api, resolveApiUrl } from '../api/client';
import type { ComicItem } from '../api/types';
import { StatePanel } from '../components/StatePanel';
import { isEditableElement } from '../utils/format';

type ReaderMode = 'strip' | 'single';
type WidthPreset = 'fit' | 'compact' | 'wide';

export function ComicReaderPage() {
  const { id } = useParams<{ id: string }>();

  const [comic, setComic] = useState<ComicItem | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ offline: boolean; message: string } | null>(null);

  const [readerMode, setReaderMode] = useState<ReaderMode>('strip');
  const [widthPreset, setWidthPreset] = useState<WidthPreset>('compact');
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const [resumeDismissed, setResumeDismissed] = useState(false);

  const stripRef = useRef<HTMLDivElement | null>(null);
  const lastSavedPageRef = useRef<number>(0);
  const saveTimerRef = useRef<number | null>(null);

  const load = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    setError(null);
    try {
      const data = await api.getComic(id);
      setComic(data);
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

  // Track visible page in vertical strip mode
  useEffect(() => {
    if (readerMode !== 'strip' || !comic?.pages?.length || typeof IntersectionObserver === 'undefined') {
      return;
    }
    const container = stripRef.current;
    if (!container) return;
    const nodes = container.querySelectorAll<HTMLElement>('[data-comic-page]');
    if (nodes.length === 0) return;

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting && entry.target instanceof HTMLElement) {
            const p = Number(entry.target.dataset.comicPage);
            if (p >= 1) {
              setCurrentPage(p);
              scheduleProgressSave(p);
            }
          }
        }
      },
      { threshold: 0.4 },
    );

    nodes.forEach((n) => observer.observe(n));
    return () => observer.disconnect();
  }, [readerMode, comic?.pages, scheduleProgressSave]);

  const pages = comic?.pages || [];
  const totalPages = pages.length;

  const jumpToPage = useCallback(
    (targetPage: number) => {
      if (totalPages === 0) return;
      const clamped = Math.max(1, Math.min(totalPages, targetPage));
      setCurrentPage(clamped);
      scheduleProgressSave(clamped);
      if (readerMode === 'strip') {
        const el = stripRef.current?.querySelector<HTMLElement>(`[data-comic-page="${clamped}"]`);
        if (el && typeof el.scrollIntoView === 'function') {
          el.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      } else {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    },
    [readerMode, totalPages, scheduleProgressSave],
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
    return <StatePanel kind="loading" title="Đang tải truyện" message="Đang lấy danh sách trang ảnh..." />;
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

  return (
    <div style={{ maxWidth: '1160px', margin: '0 auto' }}>
      <header className="yt-reader-bar">
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0, flex: 1 }}>
          <Link to="/comics" className="yt-chip" aria-label="Quay lại danh sách truyện">
            <ArrowLeft size={16} aria-hidden="true" />
            <span>Truyện</span>
          </Link>
          <h1
            style={{
              margin: 0,
              fontSize: 'clamp(1rem, 2vw, 1.25rem)',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {comic.title}
          </h1>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
          {totalPages > 0 && (
            <span className="tabular" style={{ fontSize: '0.84rem', color: 'var(--text-secondary)', fontWeight: 600 }}>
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
            <Heart size={15} fill={comic.is_favorite ? 'currentColor' : 'none'} aria-hidden="true" />
          </button>

          <button
            type="button"
            className={`yt-chip ${optionsOpen ? 'is-active' : ''}`}
            aria-expanded={optionsOpen}
            onClick={() => setOptionsOpen((o) => !o)}
          >
            <SlidersHorizontal size={15} aria-hidden="true" />
            <span>Tùy chọn</span>
          </button>
        </div>
      </header>

      {optionsOpen && (
        <div
          className="yt-panel"
          style={{
            marginBottom: '16px',
            display: 'flex',
            flexWrap: 'wrap',
            gap: '12px',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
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

          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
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
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                <span className="field-label">Tới trang</span>
                <select
                  className="yt-select tabular"
                  aria-label="Chọn trang"
                  value={currentPage}
                  onChange={(e) => jumpToPage(Number(e.target.value))}
                >
                  {pages.map((p) => (
                    <option key={p.id} value={p.page_number}>
                      Trang {p.page_number}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
        </div>
      )}

      {comic.last_read_page > 1 && !resumeDismissed && totalPages > 1 && (
        <div
          className="yt-subpanel"
          style={{
            marginBottom: '14px',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '10px',
          }}
        >
          <span style={{ fontSize: '0.88rem' }}>
            Đọc tiếp từ <strong className="tabular">Trang {comic.last_read_page}</strong>?
          </span>
          <div style={{ display: 'flex', gap: '8px' }}>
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
        </div>
      ) : (
        <div style={{ maxWidth, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: '14px' }}>
          {singlePage && (
            <figure className="yt-comic-page-figure">
              <img
                src={resolveApiUrl(singlePage.url)}
                alt={`${comic.title} - Trang ${singlePage.page_number}`}
                width={singlePage.width > 0 ? singlePage.width : undefined}
                height={singlePage.height > 0 ? singlePage.height : undefined}
                className="yt-comic-page-img"
              />
            </figure>
          )}

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}>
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
    </div>
  );
}
