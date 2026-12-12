import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Heart,
  Pause,
  Play,
  Repeat,
  Smartphone,
  Trash2,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { ApiError, OfflineError, api, resolveApiUrl } from '../api/client';
import type { MediaItem, PlaybackDescriptor } from '../api/types';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { StatePanel } from '../components/StatePanel';
import { formatBytes, formatDuration, isEditableElement } from '../utils/format';

const SPEED_OPTIONS = [0.75, 1, 1.25, 1.5, 2] as const;

export function ShortsPage() {
  const { id: routeId } = useParams<{ id?: string }>();
  const navigate = useNavigate();

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const playbackCacheRef = useRef<Record<string, PlaybackDescriptor>>({});
  const lastPosRef = useRef<Record<string, number>>({});

  const [items, setItems] = useState<MediaItem[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const [sort, setSort] = useState('newest');
  const [favoriteOnly, setFavoriteOnly] = useState(false);

  const [activePlayback, setActivePlayback] = useState<PlaybackDescriptor | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ offline: boolean; message: string } | null>(null);

  const [muted, setMuted] = useState(false);
  const [looping, setLooping] = useState(true);
  const [speedIndex, setSpeedIndex] = useState(1);
  const [isPaused, setIsPaused] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<MediaItem | null>(null);

  const loadShorts = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listMedia({
        orientation: 'portrait',
        limit: 30,
        sort,
        favorite: favoriteOnly || undefined,
      });
      let list = res.items || [];
      let startIdx = 0;

      if (routeId) {
        const foundIdx = list.findIndex((it) => it.id === routeId);
        if (foundIdx >= 0) {
          startIdx = foundIdx;
        } else {
          try {
            const targetItem = await api.getMedia(routeId);
            list = [targetItem, ...list];
            startIdx = 0;
          } catch {
            // If specific routeId is missing, keep fetched portrait list
          }
        }
      }

      setItems(list);
      setActiveIndex(startIdx);
    } catch (err) {
      if (err instanceof OfflineError) {
        setError({ offline: true, message: 'Không thể tải Shorts khi đang ngoại tuyến.' });
      } else if (err instanceof ApiError) {
        setError({ offline: false, message: err.message });
      } else {
        setError({ offline: false, message: 'Không thể tải danh sách Shorts 9:16.' });
      }
    } finally {
      setLoading(false);
    }
  }, [sort, favoriteOnly, routeId]);

  useEffect(() => {
    void loadShorts();
  }, [loadShorts]);

  const activeItem = items[activeIndex] || null;

  // Scroll to initial activeIndex when items load from a deep link
  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp || loading || items.length === 0) return;
    const targetSlide = vp.querySelector<HTMLElement>(`[data-slide-index="${activeIndex}"]`);
    if (targetSlide && typeof targetSlide.scrollIntoView === 'function') {
      targetSlide.scrollIntoView({ behavior: 'auto', block: 'start' });
    }
  }, [loading, items.length]); // eslint-disable-line react-hooks/exhaustive-deps

  // Sync URL with active slide
  useEffect(() => {
    if (!activeItem) return;
    if (routeId !== activeItem.id) {
      navigate(`/shorts/${activeItem.id}`, { replace: true });
    }
  }, [activeItem, routeId, navigate]);

  // Fetch playback descriptor lazily only for the active slide (HDD-safe)
  useEffect(() => {
    if (!activeItem || activeItem.media_status !== 'ready') {
      setActivePlayback(null);
      return;
    }
    const cached = playbackCacheRef.current[activeItem.id];
    if (cached) {
      setActivePlayback(cached);
      return;
    }
    let cancelled = false;
    setActivePlayback(null);
    void api
      .getPlayback(activeItem.id)
      .then((desc) => {
        playbackCacheRef.current[activeItem.id] = desc;
        if (!cancelled) {
          setActivePlayback(desc);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setActivePlayback(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [activeItem]);

  // Apply playbackRate whenever speed or active slide changes
  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.playbackRate = SPEED_OPTIONS[speedIndex];
    }
  }, [speedIndex, activeItem?.id, activePlayback]);

  const syncSlideProgress = useCallback((mediaId: string, event: 'pause' | 'ended') => {
    const pos = lastPosRef.current[mediaId];
    if (typeof pos === 'number' && pos > 0) {
      void api.upsertProgress(mediaId, { position_ms: pos, event }).catch(() => {});
    }
  }, []);

  // Scroll-snap state sync via native scrollsnapchange + IntersectionObserver fallback
  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp || items.length === 0) return;

    const slides = vp.querySelectorAll<HTMLElement>('[data-slide-index]');
    if (slides.length === 0) return;

    const commitIndex = (nextIdx: number) => {
      if (Number.isNaN(nextIdx) || nextIdx < 0 || nextIdx >= items.length) return;
      setActiveIndex((prev) => {
        if (prev !== nextIdx && items[prev]) {
          syncSlideProgress(items[prev].id, 'pause');
        }
        return nextIdx;
      });
    };

    if ('onscrollsnapchange' in HTMLElement.prototype) {
      const onSnapChange = (event: Event) => {
        const snapEvent = event as Event & { snapTargetBlock?: Element | null };
        const target = snapEvent.snapTargetBlock;
        if (target instanceof HTMLElement) {
          const idx = Number(target.dataset.slideIndex);
          commitIndex(idx);
        }
      };
      vp.addEventListener('scrollsnapchange', onSnapChange);
      return () => vp.removeEventListener('scrollsnapchange', onSnapChange);
    }

    if (typeof IntersectionObserver !== 'undefined') {
      const observer = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (entry.isIntersecting && entry.intersectionRatio >= 0.6 && entry.target instanceof HTMLElement) {
              const idx = Number(entry.target.dataset.slideIndex);
              commitIndex(idx);
            }
          }
        },
        { root: vp, threshold: [0.6] },
      );
      slides.forEach((s) => observer.observe(s));
      return () => observer.disconnect();
    }

    return undefined;
  }, [items, syncSlideProgress]);

  const goToIndex = useCallback(
    (nextIdx: number) => {
      if (nextIdx < 0 || nextIdx >= items.length) return;
      const vp = viewportRef.current;
      const slide = vp?.querySelector<HTMLElement>(`[data-slide-index="${nextIdx}"]`);
      if (slide && typeof slide.scrollIntoView === 'function') {
        const reduced =
          typeof window.matchMedia === 'function' &&
          window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        slide.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
      }
      setActiveIndex((prev) => {
        if (prev !== nextIdx && items[prev]) {
          syncSlideProgress(items[prev].id, 'pause');
        }
        return nextIdx;
      });
    },
    [items, syncSlideProgress],
  );

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isEditableElement(e.target)) return;
      if (e.isComposing || e.keyCode === 229) return;
      if (items.length === 0) return;

      switch (e.key) {
        case 'ArrowDown':
        case 'j':
          e.preventDefault();
          goToIndex(Math.min(items.length - 1, activeIndex + 1));
          break;
        case 'ArrowUp':
        case 'k':
          e.preventDefault();
          goToIndex(Math.max(0, activeIndex - 1));
          break;
        case ' ':
          e.preventDefault();
          if (videoRef.current) {
            if (videoRef.current.paused) {
              void videoRef.current.play();
            } else {
              videoRef.current.pause();
            }
          }
          break;
        case 'm':
          e.preventDefault();
          setMuted((m) => !m);
          break;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeIndex, items.length, goToIndex]);

  async function handleToggleFavorite(target: MediaItem) {
    const updated = await api.patchMedia(target.id, { is_favorite: !target.is_favorite });
    setItems((prev) => prev.map((it) => (it.id === updated.id ? updated : it)));
  }

  async function handleDeleteConfirm() {
    if (!deleteTarget) return;
    const deletedId = deleteTarget.id;
    await api.deleteMedia(deletedId);
    setDeleteTarget(null);
    setItems((prev) => {
      const next = prev.filter((it) => it.id !== deletedId);
      setActiveIndex((idx) => Math.max(0, Math.min(idx, next.length - 1)));
      return next;
    });
  }

  const activeVariant =
    activePlayback?.available_variants.find((v) => v.key === 'remux-mp4') ||
    activePlayback?.available_variants[0] ||
    null;

  return (
    <div className="yt-shorts-shell">
      <div className="yt-shorts-topbar">
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <Smartphone size={20} style={{ color: 'var(--yt-red)' }} aria-hidden="true" />
          <h1 style={{ margin: 0, fontSize: '1.1rem' }}>Shorts 9:16</h1>
          {items.length > 0 && (
            <span className="tabular" style={{ fontSize: '0.84rem', color: 'var(--text-secondary)' }}>
              {activeIndex + 1} / {items.length}
            </span>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <button
            type="button"
            className={`yt-chip ${favoriteOnly ? 'is-active' : ''}`}
            aria-pressed={favoriteOnly}
            onClick={() => setFavoriteOnly((f) => !f)}
          >
            <Heart size={14} aria-hidden="true" />
            <span>Yêu thích</span>
          </button>

          <select
            className="yt-select"
            aria-label="Sắp xếp Shorts"
            value={sort}
            onChange={(e) => setSort(e.target.value)}
          >
            <option value="newest">Mới nhất</option>
            <option value="oldest">Cũ nhất</option>
            <option value="duration_asc">Ngắn nhất</option>
            <option value="duration_desc">Dài nhất</option>
          </select>
        </div>
      </div>

      {loading && (
        <div style={{ padding: '24px' }}>
          <StatePanel kind="loading" title="Đang tải Shorts 9:16" message="Đang tìm các video khung hình dọc..." />
        </div>
      )}

      {!loading && error && (
        <div style={{ padding: '24px' }}>
          <StatePanel
            kind={error.offline ? 'offline' : 'error'}
            title={error.offline ? 'Ngoại tuyến' : 'Lỗi tải Shorts'}
            message={error.message}
            onRetry={() => void loadShorts()}
          />
        </div>
      )}

      {!loading && !error && items.length === 0 && (
        <div style={{ padding: '24px' }}>
          <StatePanel
            kind="empty"
            title="Chưa có video dọc 9:16"
            message="Hãy tải lên video quay dọc (chiều cao lớn hơn chiều rộng) hoặc chuyển sang Thư viện để xem tất cả video."
          />
        </div>
      )}

      {!loading && !error && items.length > 0 && (
        <div className="yt-shorts-stage-wrap">
          <div
            ref={viewportRef}
            className="yt-shorts-viewport"
            tabIndex={0}
            role="region"
            aria-label="Trình phát Shorts 9:16"
          >
            {items.map((item, idx) => {
              const isActive = idx === activeIndex;
              const posterUrl = item.poster_url ? resolveApiUrl(item.poster_url) : undefined;
              const streamUrl = isActive && activeVariant ? resolveApiUrl(activeVariant.stream_url) : '';
              const unsupported =
                isActive &&
                activePlayback &&
                !activePlayback.compatibility.direct_play &&
                !activePlayback.compatibility.can_remux;

              return (
                <section
                  key={item.id}
                  data-slide-index={idx}
                  aria-label={`Short ${idx + 1}: ${item.title}`}
                  className="yt-shorts-slide"
                >
                  <div className="yt-shorts-player-card">
                    {isActive && streamUrl && !unsupported ? (
                      <video
                        key={`${item.id}-${streamUrl}`}
                        ref={videoRef}
                        className="yt-shorts-video"
                        src={streamUrl}
                        poster={posterUrl}
                        controls
                        playsInline
                        autoPlay
                        loop={looping}
                        muted={muted}
                        preload="metadata"
                        onPlay={() => setIsPaused(false)}
                        onPause={(e) => {
                          setIsPaused(true);
                          const ms = Math.round(e.currentTarget.currentTime * 1000);
                          lastPosRef.current[item.id] = ms;
                          syncSlideProgress(item.id, 'pause');
                        }}
                        onTimeUpdate={(e) => {
                          lastPosRef.current[item.id] = Math.round(e.currentTarget.currentTime * 1000);
                        }}
                        onEnded={(e) => {
                          const ms = Math.round(e.currentTarget.currentTime * 1000);
                          lastPosRef.current[item.id] = ms;
                          syncSlideProgress(item.id, 'ended');
                          if (!looping && idx < items.length - 1) {
                            goToIndex(idx + 1);
                          }
                        }}
                      />
                    ) : isActive && unsupported ? (
                      <div className="poster-placeholder" style={{ height: '100%', padding: '24px' }}>
                        <AlertTriangle size={28} style={{ color: 'var(--danger)' }} aria-hidden="true" />
                        <strong style={{ color: 'var(--text-primary)' }}>Codec không hỗ trợ phát trực tiếp</strong>
                        <span style={{ fontSize: '0.84rem' }}>{activePlayback?.compatibility.reason}</span>
                      </div>
                    ) : posterUrl ? (
                      <img
                        className="yt-shorts-video"
                        src={posterUrl}
                        alt={`Ảnh bìa ${item.title}`}
                        loading={idx <= 1 ? undefined : 'lazy'}
                        decoding="async"
                        style={{ objectFit: 'cover' }}
                      />
                    ) : (
                      <div className="poster-placeholder" style={{ height: '100%' }}>
                        <Smartphone size={28} aria-hidden="true" />
                        <span>{item.title}</span>
                      </div>
                    )}

                    <div className="yt-shorts-overlay-bottom">
                      <h2>{item.title}</h2>
                      <div className="yt-shorts-overlay-meta tabular">
                        {item.width > 0 && item.height > 0 ? `${item.width}×${item.height} · ` : ''}
                        {formatDuration(item.duration_ms)} · {formatBytes(item.size_bytes)}
                      </div>
                    </div>
                  </div>

                  <div className="yt-shorts-rail" aria-label="Thao tác Short">
                    {isActive && (
                      <div className="yt-shorts-action">
                        <button
                          type="button"
                          className="yt-shorts-action-btn"
                          aria-label={isPaused ? 'Phát' : 'Tạm dừng'}
                          onClick={() => {
                            if (!videoRef.current) return;
                            if (videoRef.current.paused) {
                              void videoRef.current.play();
                            } else {
                              videoRef.current.pause();
                            }
                          }}
                        >
                          {isPaused ? <Play size={20} aria-hidden="true" /> : <Pause size={20} aria-hidden="true" />}
                        </button>
                        <span className="yt-shorts-action-label">{isPaused ? 'Phát' : 'Dừng'}</span>
                      </div>
                    )}

                    <div className="yt-shorts-action">
                      <button
                        type="button"
                        className={`yt-shorts-action-btn ${item.is_favorite ? 'is-active' : ''}`}
                        aria-label={item.is_favorite ? 'Bỏ yêu thích' : 'Yêu thích'}
                        aria-pressed={item.is_favorite}
                        onClick={() => void handleToggleFavorite(item)}
                      >
                        <Heart size={20} fill={item.is_favorite ? 'currentColor' : 'none'} aria-hidden="true" />
                      </button>
                      <span className="yt-shorts-action-label">Thích</span>
                    </div>

                    <div className="yt-shorts-action">
                      <button
                        type="button"
                        className={`yt-shorts-action-btn ${looping ? 'is-active' : ''}`}
                        aria-label={looping ? 'Tắt lặp lại' : 'Bật lặp lại'}
                        aria-pressed={looping}
                        onClick={() => setLooping((l) => !l)}
                      >
                        <Repeat size={20} aria-hidden="true" />
                      </button>
                      <span className="yt-shorts-action-label">{looping ? 'Lặp' : '1 lần'}</span>
                    </div>

                    <div className="yt-shorts-action">
                      <button
                        type="button"
                        className="yt-shorts-action-btn"
                        aria-label={muted ? 'Bật tiếng' : 'Tắt tiếng'}
                        aria-pressed={muted}
                        onClick={() => setMuted((m) => !m)}
                      >
                        {muted ? <VolumeX size={20} aria-hidden="true" /> : <Volume2 size={20} aria-hidden="true" />}
                      </button>
                      <span className="yt-shorts-action-label">{muted ? 'Tắt tiếng' : 'Âm thanh'}</span>
                    </div>

                    <div className="yt-shorts-action">
                      <button
                        type="button"
                        className="yt-shorts-action-btn tabular"
                        aria-label="Đổi tốc độ phát"
                        onClick={() => setSpeedIndex((s) => (s + 1) % SPEED_OPTIONS.length)}
                        style={{ fontSize: '0.82rem', fontWeight: 700 }}
                      >
                        {SPEED_OPTIONS[speedIndex]}×
                      </button>
                      <span className="yt-shorts-action-label">Tốc độ</span>
                    </div>

                    <div className="yt-shorts-action">
                      <Link
                        to={`/watch/${item.id}`}
                        className="yt-shorts-action-btn"
                        aria-label={`Mở trang chi tiết ${item.title}`}
                      >
                        <ExternalLink size={19} aria-hidden="true" />
                      </Link>
                      <span className="yt-shorts-action-label">Chi tiết</span>
                    </div>

                    <div className="yt-shorts-action">
                      <button
                        type="button"
                        className="yt-shorts-action-btn"
                        aria-label={`Xóa ${item.title}`}
                        onClick={() => setDeleteTarget(item)}
                      >
                        <Trash2 size={19} aria-hidden="true" />
                      </button>
                      <span className="yt-shorts-action-label">Xóa</span>
                    </div>
                  </div>
                </section>
              );
            })}
          </div>

          <div className="yt-shorts-nav-floating" aria-label="Điều hướng Shorts">
            <button
              type="button"
              className="yt-shorts-nav-btn"
              aria-label="Video trước"
              disabled={activeIndex <= 0}
              onClick={() => goToIndex(activeIndex - 1)}
            >
              <ChevronUp size={22} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="yt-shorts-nav-btn"
              aria-label="Video tiếp theo"
              disabled={activeIndex >= items.length - 1}
              onClick={() => goToIndex(activeIndex + 1)}
            >
              <ChevronDown size={22} aria-hidden="true" />
            </button>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={deleteTarget !== null}
        title="Xóa vĩnh viễn Short này?"
        description={`"${deleteTarget?.title ?? ''}" cùng tệp video gốc và ảnh bìa trên máy chủ sẽ bị xóa để thu hồi dung lượng.`}
        confirmLabel="Xóa vĩnh viễn"
        destructive
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void handleDeleteConfirm()}
      />
    </div>
  );
}
