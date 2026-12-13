import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  Download,
  Heart,
  Image as ImageIcon,
  Maximize2,
  Minimize2,
} from 'lucide-react';
import { ApiError, OfflineError, api, resolveApiUrl } from '../api/client';
import type { ImageItem } from '../api/types';
import { StatePanel } from '../components/StatePanel';
import { useClientSettings } from '../context/SettingsContext';
import { PANEL_TRANSITION } from '../theme/motionTokens';
import { formatBytes, isEditableElement } from '../utils/format';
import { resolveBackToListTarget } from '../utils/listRollback';
import type { WatchNavState } from '../utils/libraryNav';

export function ImageViewerPage() {
  const { id } = useParams<{ id: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const navState = (location.state as WatchNavState | null) ?? null;
  const { settings } = useClientSettings();

  const [items, setItems] = useState<ImageItem[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ offline: boolean; message: string } | null>(null);
  const [hudVisible, setHudVisible] = useState(true);
  const [zoomed, setZoomed] = useState(false);
  const [leaving, setLeaving] = useState(false);

  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const lastTapRef = useRef<number>(0);

  const loadList = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const listRes = await api.listImages({ page: 1, limit: 60, sort: 'newest' });
      let list = listRes.items || [];
      if (id && !list.some((x) => x.id === id)) {
        try {
          const cur = await api.getImage(id);
          list = [cur, ...list];
        } catch {
          // Leave missing if invalid ID
        }
      }
      setItems(list);
      const foundIdx = id ? list.findIndex((x) => x.id === id) : 0;
      setActiveIndex(foundIdx >= 0 ? foundIdx : 0);
    } catch (err) {
      if (err instanceof OfflineError) {
        setError({ offline: true, message: 'Không thể xem ảnh khi đang ngoại tuyến.' });
      } else if (err instanceof ApiError) {
        setError({ offline: false, message: err.message });
      } else {
        setError({ offline: false, message: 'Không tải được hình ảnh.' });
      }
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  const activeItem = items[activeIndex] || null;

  // Preload neighbor full-res images for instant switching like Shorts
  useEffect(() => {
    const neighbors = [items[activeIndex - 1], items[activeIndex + 1]].filter(Boolean);
    for (const n of neighbors) {
      const pre = new Image();
      pre.src = resolveApiUrl(n.file_url);
    }
  }, [activeIndex, items]);

  // Record viewed image in unified history (debounced so fast swiping doesn't spam requests)
  useEffect(() => {
    if (!activeItem?.id) return;
    const timer = window.setTimeout(() => {
      void api.recordViewHistory({ item_type: 'image', item_id: activeItem.id }).catch(() => {});
    }, 400);
    return () => window.clearTimeout(timer);
  }, [activeItem?.id]);

  const stepImage = useCallback(
    (delta: number) => {
      if (items.length === 0) return;
      setZoomed(false);
      setActiveIndex((prev) => {
        const next = Math.max(0, Math.min(items.length - 1, prev + delta));
        const target = items[next];
        if (target && target.id !== id) {
          navigate(`/images/${target.id}`, { replace: true, state: navState });
        }
        return next;
      });
    },
    [id, items, navState, navigate],
  );

  const handleBackToImages = useCallback(async () => {
    if (leaving) return;
    setLeaving(true);
    try {
      const target = await resolveBackToListTarget(
        'image',
        activeItem?.id || id || '',
        navState,
        settings.images_page_size || 36,
      );
      navigate(target.to, { state: target.state });
    } finally {
      setLeaving(false);
    }
  }, [activeItem?.id, id, leaving, navState, navigate, settings.images_page_size]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isEditableElement(document.activeElement)) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
        e.preventDefault();
        stepImage(1);
      } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
        e.preventDefault();
        stepImage(-1);
      } else if (e.key === 'z' || e.key === 'Z') {
        setZoomed((z) => !z);
      } else if (e.key === 'Escape') {
        if (zoomed) setZoomed(false);
        else void handleBackToImages();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleBackToImages, stepImage, zoomed]);

  async function handleToggleFavorite() {
    if (!activeItem) return;
    try {
      const updated = await api.patchImage(activeItem.id, { is_favorite: !activeItem.is_favorite });
      setItems((prev) => prev.map((it) => (it.id === updated.id ? updated : it)));
    } catch {
      // Ignore transient error
    }
  }

  function handleDoubleClick(e: React.MouseEvent<HTMLDivElement>) {
    if ((e.target as HTMLElement | null)?.closest('button, a')) return;
    setHudVisible((v) => !v);
  }

  function handleTouchStart(e: React.TouchEvent<HTMLDivElement>) {
    if (e.touches.length === 1) {
      touchStartRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
    }
  }

  function handleTouchEnd(e: React.TouchEvent<HTMLDivElement>) {
    const start = touchStartRef.current;
    touchStartRef.current = null;
    if (!start || e.changedTouches.length !== 1) return;

    const dx = e.changedTouches[0].clientX - start.x;
    const dy = e.changedTouches[0].clientY - start.y;

    // Vertical swipe switches images like Shorts
    if (Math.abs(dy) > 54 && Math.abs(dy) > Math.abs(dx) * 1.25) {
      stepImage(dy < 0 ? 1 : -1);
      lastTapRef.current = 0;
      return;
    }

    // Horizontal swipe fallback
    if (Math.abs(dx) > 64 && Math.abs(dx) > Math.abs(dy) * 1.4) {
      stepImage(dx < 0 ? 1 : -1);
      lastTapRef.current = 0;
      return;
    }

    if (Math.abs(dx) < 12 && Math.abs(dy) < 12) {
      if ((e.target as HTMLElement | null)?.closest('button, a')) return;
      const now = Date.now();
      if (now - lastTapRef.current <= 280) {
        setHudVisible((v) => !v);
        lastTapRef.current = 0;
      } else {
        lastTapRef.current = now;
      }
    }
  }

  if (loading) {
    return (
      <div className="yt-shorts-shell" style={{ display: 'grid', placeItems: 'center' }}>
        <div className="mv-slot-spinner" aria-label="Đang tải hình ảnh" />
      </div>
    );
  }

  if (error || !activeItem) {
    return (
      <StatePanel
        kind={error?.offline ? 'offline' : 'error'}
        title="Không mở được hình ảnh"
        message={error?.message || 'Hình ảnh không tồn tại hoặc đã bị xóa.'}
        action={
          <button type="button" className="yt-btn" onClick={() => void handleBackToImages()}>
            Quay lại Thư viện Hình ảnh
          </button>
        }
      />
    );
  }

  return (
    <div
      className="yt-shorts-shell"
      onDoubleClick={handleDoubleClick}
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
      style={{
        position: 'relative',
        background: '#090915',
        display: 'grid',
        placeItems: 'center',
        overflow: zoomed ? 'auto' : 'hidden',
        userSelect: 'none',
      }}
    >
      {/* Header HUD */}
      <AnimatePresence>
        {hudVisible && (
          <motion.header
            initial={{ opacity: 0, y: -12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -12 }}
            transition={PANEL_TRANSITION}
            style={{
              position: 'absolute',
              top: '14px',
              left: '14px',
              right: '14px',
              zIndex: 20,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'nowrap',
              gap: '10px',
              padding: '8px 12px',
              borderRadius: '14px',
              background: 'rgba(18, 17, 42, 0.9)',
              border: '2px solid #5955c6',
              color: '#f4f2ff',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0, flex: 1 }}>
              <button
                type="button"
                className="yt-btn"
                aria-label="Quay lại Thư viện Hình ảnh"
                disabled={leaving}
                onClick={() => void handleBackToImages()}
              >
                <ArrowLeft size={16} />
                <span className="yt-tablet-up-inline">Quay lại</span>
              </button>
              <div style={{ minWidth: 0, flex: 1 }}>
                <h1 style={{ margin: 0, fontSize: '0.98rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {activeItem.title}
                </h1>
                <span className="tabular" style={{ fontSize: '0.78rem', opacity: 0.82 }}>
                  {activeIndex + 1} / {items.length} · {activeItem.width}×{activeItem.height} · {formatBytes(activeItem.size_bytes)}
                </span>
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
              <button
                type="button"
                className="comic-reader-icon-btn"
                aria-label={zoomed ? 'Thu vừa màn hình' : 'Phóng to kích thước thật'}
                onClick={() => setZoomed((z) => !z)}
              >
                {zoomed ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
              </button>
              <button
                type="button"
                className={`comic-reader-icon-btn ${activeItem.is_favorite ? 'is-active' : ''}`}
                aria-label="Yêu thích"
                aria-pressed={activeItem.is_favorite}
                onClick={() => void handleToggleFavorite()}
              >
                <Heart size={16} fill={activeItem.is_favorite ? 'currentColor' : 'none'} />
              </button>
              <a
                href={resolveApiUrl(activeItem.file_url)}
                download={activeItem.original_filename}
                className="comic-reader-icon-btn"
                aria-label="Tải ảnh gốc"
              >
                <Download size={16} />
              </a>
            </div>
          </motion.header>
        )}
      </AnimatePresence>

      {/* Main Image Stage */}
      <motion.img
        key={activeItem.id}
        src={resolveApiUrl(activeItem.file_url)}
        alt={activeItem.title}
        initial={{ opacity: 0.4, scale: 0.985 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={PANEL_TRANSITION}
        style={{
          maxWidth: zoomed ? 'none' : '100%',
          maxHeight: zoomed ? 'none' : '100%',
          width: zoomed ? 'auto' : 'auto',
          height: zoomed ? 'auto' : 'auto',
          objectFit: 'contain',
          borderRadius: '10px',
          cursor: 'pointer',
        }}
      />

      {/* Right Navigation Controls (Prev / Next like Shorts) */}
      <AnimatePresence>
        {hudVisible && (
          <motion.div
            initial={{ opacity: 0, x: 10 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: 10 }}
            transition={PANEL_TRANSITION}
            style={{
              position: 'absolute',
              right: '16px',
              top: 0,
              bottom: 0,
              marginBlock: 'auto',
              height: 'fit-content',
              display: 'flex',
              flexDirection: 'column',
              gap: '10px',
              zIndex: 20,
            }}
          >
            <button
              type="button"
              className="yt-shorts-action-btn"
              aria-label="Ảnh trước"
              disabled={activeIndex <= 0}
              onClick={() => stepImage(-1)}
            >
              <ChevronUp size={20} />
            </button>
            <button
              type="button"
              className="yt-shorts-action-btn"
              aria-label="Ảnh tiếp theo"
              disabled={activeIndex >= items.length - 1}
              onClick={() => stepImage(1)}
            >
              <ChevronDown size={20} />
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Footer Caption Strip */}
      <AnimatePresence>
        {hudVisible && (
          <motion.footer
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 12 }}
            transition={PANEL_TRANSITION}
            style={{
              position: 'absolute',
              bottom: 'calc(14px + var(--safe-bottom))',
              left: '14px',
              right: '14px',
              zIndex: 20,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: '6px 12px',
              padding: '8px 14px',
              borderRadius: '12px',
              background: 'rgba(18, 17, 42, 0.88)',
              border: '2px solid #5955c6',
              color: '#f4f2ff',
              fontSize: '0.82rem',
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
              <ImageIcon size={14} />
              <span>{activeItem.original_filename}</span>
            </span>
            <span className="tabular">
              Ảnh {activeIndex + 1} / {items.length} · Nhấn đúp để ẩn/hiện thanh điều khiển
            </span>
          </motion.footer>
        )}
      </AnimatePresence>
    </div>
  );
}
