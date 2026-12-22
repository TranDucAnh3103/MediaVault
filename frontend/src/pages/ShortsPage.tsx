import { VideoControls } from '../components/VideoControls';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertTriangle,
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Smartphone,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { ApiError, OfflineError, api, resolveApiUrl } from '../api/client';
import type { MediaItem, PlaybackDescriptor } from '../api/types';
import { ShortsStageSkeleton } from '../components/PageMotion';
import { StatePanel } from '../components/StatePanel';
import { VideoGestureOverlay, type VideoDragTransform } from '../components/VideoGestureOverlay';
import { PANEL_TRANSITION, SPRING_SELECTION } from '../theme/motionTokens';
import { isEditableElement } from '../utils/format';
import { loadLastLibrarySearch, type WatchNavState } from '../utils/libraryNav';
import { useClientSettings } from '../context/SettingsContext';
import { attachHlsSource, isHlsStreamUrl } from '../utils/hlsAttach';
import { resolveBackToListTarget } from '../utils/listRollback';
import {
  SESSION_MUTED_EVENT,
  getSessionMuted,
  getSessionPlaybackRate,
  setSessionMuted,
  setSessionPlaybackRate,
  syncStreamBoostCookie,
} from '../utils/playbackSession';

const SPEED_OPTIONS = [0.75, 1, 1.25, 1.5, 2] as const;

export function ShortsPage() {
  const { id: routeId } = useParams<{ id?: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const navState = (location.state as WatchNavState | null) ?? null;

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const playbackCacheRef = useRef<Record<string, PlaybackDescriptor>>({});
  const lastPosRef = useRef<Record<string, number>>({});
  const lastSyncedPosRef = useRef<Record<string, number>>({});
  const recordedShortsRef = useRef<Record<string, boolean>>({});
  const routeIdRef = useRef<string | undefined>(routeId);
  const itemsRef = useRef<MediaItem[]>([]);
  const loadedSortRef = useRef<string | null>(null);

  const [items, setItems] = useState<MediaItem[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const [sort, setSort] = useState('newest');

  routeIdRef.current = routeId;
  itemsRef.current = items;

  const [activePlayback, setActivePlayback] = useState<PlaybackDescriptor | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ offline: boolean; message: string } | null>(null);

  const { settings } = useClientSettings();
  const [muted, setMuted] = useState<boolean>(() => getSessionMuted(false));
  const mutedRef = useRef<boolean>(muted);
  mutedRef.current = muted;
  const [speedIndex, setSpeedIndex] = useState(() => {
    const saved = getSessionPlaybackRate(settings.default_playback_rate || 1);
    const idx = SPEED_OPTIONS.indexOf(saved as (typeof SPEED_OPTIONS)[number]);
    return idx >= 0 ? idx : 1;
  });
  const [holding2x, setHolding2x] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [useFallbackStream, setUseFallbackStream] = useState(false);
  const [navigatingBack, setNavigatingBack] = useState(false);
  const [dragTransform, setDragTransform] = useState<VideoDragTransform>({ x: 0, y: 0, scale: 1, active: false });

  const loadShorts = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listMedia({
        orientation: 'portrait',
        limit: 30,
        sort,
      });
      let list = res.items || [];
      let startIdx = 0;

      const targetRouteId = routeIdRef.current;
      if (targetRouteId) {
        const foundIdx = list.findIndex((it) => it.id === targetRouteId);
        if (foundIdx >= 0) {
          startIdx = foundIdx;
        } else {
          try {
            const targetItem = await api.getMedia(targetRouteId);
            list = [targetItem, ...list];
            startIdx = 0;
          } catch {
            // If specific routeId is missing, keep fetched portrait list
          }
        }
      }

      loadedSortRef.current = sort;
      setItems(list);
      setActiveIndex(startIdx);
      setIsPaused(false);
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
  }, [sort]);

  useEffect(() => {
    if (loadedSortRef.current !== sort) {
      void loadShorts();
      return;
    }
    if (routeId) {
      const idx = itemsRef.current.findIndex((it) => it.id === routeId);
      if (idx >= 0) {
        setActiveIndex(idx);
        return;
      }
      void loadShorts();
    }
  }, [sort, routeId, loadShorts]);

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

  // Reset pause state & CDN fallback flag only when the active Short changes
  useEffect(() => {
    setIsPaused(false);
    setUseFallbackStream(false);
  }, [activeItem?.id]);

  // Sync URL with active slide while preserving navigation origin state
  useEffect(() => {
    if (!activeItem) return;
    if (routeId !== activeItem.id) {
      navigate(`/shorts/${activeItem.id}`, { replace: true, state: location.state });
    }
  }, [activeItem, routeId, navigate, location.state]);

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
  const effectivePlaybackRate = holding2x ? 2 : SPEED_OPTIONS[speedIndex];

  useEffect(() => {
    syncStreamBoostCookie(effectivePlaybackRate, settings.x2_boost_multiplier);
    if (videoRef.current) {
      videoRef.current.playbackRate = effectivePlaybackRate;
    }
  }, [effectivePlaybackRate, activeItem?.id, activePlayback, settings.x2_boost_multiplier]);

  const updateMuted = useCallback((nextMuted: boolean) => {
    mutedRef.current = nextMuted;
    setMuted(nextMuted);
    setSessionMuted(nextMuted);
    if (videoRef.current) {
      videoRef.current.muted = nextMuted;
    }
  }, []);

  useEffect(() => {
    if (videoRef.current && videoRef.current.muted !== muted) {
      videoRef.current.muted = muted;
    }
  }, [muted, activeItem?.id, activePlayback]);

  useEffect(() => {
    const onSessionMuted = (e: Event) => {
      const next = (e as CustomEvent<boolean>).detail;
      if (typeof next === 'boolean' && next !== mutedRef.current) {
        mutedRef.current = next;
        setMuted(next);
        if (videoRef.current) {
          videoRef.current.muted = next;
        }
      }
    };
    window.addEventListener(SESSION_MUTED_EVENT, onSessionMuted);
    return () => window.removeEventListener(SESSION_MUTED_EVENT, onSessionMuted);
  }, []);

  useEffect(() => {
    setIsPaused(false);
    setHolding2x(false);
  }, [activeIndex]);

  const syncSlideProgress = useCallback((mediaId: string, event: 'pause' | 'ended') => {
    const pos = lastPosRef.current[mediaId];
    if (typeof pos === 'number' && pos > 0) {
      const prevSynced = lastSyncedPosRef.current[mediaId] || 0;
      const delta = Math.max(0, pos - prevSynced);
      lastSyncedPosRef.current[mediaId] = pos;
      void api.upsertProgress(mediaId, { position_ms: pos, watched_delta_ms: delta, event }).catch(() => {});
    }
  }, []);

  const handleBackToLibrary = useCallback(async () => {
    if (activeItem) {
      syncSlideProgress(activeItem.id, 'pause');
    }
    const targetId = activeItem?.id || routeId;
    setNavigatingBack(true);
    try {
      const target = await resolveBackToListTarget(
        'short',
        targetId || '',
        navState,
        settings.library_page_size || 24,
      );
      navigate(target.to, { state: target.state });
    } finally {
      setNavigatingBack(false);
    }
  }, [activeItem, routeId, navState, settings.library_page_size, navigate, syncSlideProgress]);

  const handleOverlayDismiss = useCallback(() => {
    void handleBackToLibrary();
  }, [handleBackToLibrary]);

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
          updateMuted(!mutedRef.current);
          break;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeIndex, items.length, goToIndex, updateMuted]);

  const activeVariant =
    activePlayback?.available_variants.find((v) => v.key === 'remux-mp4') ||
    activePlayback?.available_variants[0] ||
    null;

  const activePrimaryStream = activeVariant ? activeVariant.direct_url || resolveApiUrl(activeVariant.stream_url) : '';
  const activeFallbackStream = activeVariant?.direct_url ? resolveApiUrl(activeVariant.stream_url) : '';
  const activeStreamUrl = useFallbackStream && activeFallbackStream ? activeFallbackStream : activePrimaryStream;
  const activeIsHls = isHlsStreamUrl(activeStreamUrl, activeVariant?.mime_type);

  useEffect(() => {
    if (!activeIsHls || !activeStreamUrl || !videoRef.current) return;
    return attachHlsSource(videoRef.current, activeStreamUrl, () => {
      if (!useFallbackStream && activeFallbackStream) {
        setUseFallbackStream(true);
      }
    });
  }, [activeIsHls, activeStreamUrl, useFallbackStream, activeFallbackStream]);

  const controlsVisible = items.length === 0 || Boolean(error) || isPaused;

  return (
    <div className="yt-shorts-shell">
      <div
        className={`yt-shorts-topbar ${items.length === 0 ? 'yt-shorts-topbar--static' : ''} ${
          !controlsVisible ? 'is-playing-hidden' : ''
        }`}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
          <button
            type="button"
            className="yt-icon-btn yt-shorts-back-btn"
            aria-label="Quay lại Thư viện"
            title="Quay lại Thư viện"
            disabled={navigatingBack}
            onClick={() => void handleBackToLibrary()}
          >
            <ArrowLeft size={20} aria-hidden="true" />
          </button>
          <Smartphone size={20} style={{ color: 'var(--yt-red)', flexShrink: 0 }} aria-hidden="true" />
          <h1 style={{ margin: 0, fontSize: '1.08rem', whiteSpace: 'nowrap' }}>Shorts 9:16</h1>
          {items.length > 0 && (
            <span className="tabular" style={{ fontSize: '0.84rem', color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
              {activeIndex + 1} / {items.length}
            </span>
          )}
        </div>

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

      {loading && <ShortsStageSkeleton />}

      {!loading && error && (
        <div className="yt-shorts-empty-wrap">
          <StatePanel
            kind={error.offline ? 'offline' : 'error'}
            title={error.offline ? 'Ngoại tuyến' : 'Lỗi tải Shorts'}
            message={error.message}
            onRetry={() => void loadShorts()}
          />
        </div>
      )}

      {!loading && !error && items.length === 0 && (
        <div className="yt-shorts-empty-wrap">
          <StatePanel
            kind="empty"
            title="Chưa có video dọc 9:16"
            message="Hãy tải lên video quay dọc (chiều cao lớn hơn chiều rộng) hoặc chuyển sang Thư viện để xem tất cả video."
            action={
              <>
                <Link to="/upload" className="yt-chip is-active">
                  Tải video lên
                </Link>
                <Link to="/library" className="yt-chip">
                  Mở Thư viện
                </Link>
              </>
            }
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
              const primaryStream = isActive && activeVariant ? activeVariant.direct_url || resolveApiUrl(activeVariant.stream_url) : '';
              const fallbackStream = isActive && activeVariant?.direct_url ? resolveApiUrl(activeVariant.stream_url) : '';
              const streamUrl = useFallbackStream && fallbackStream ? fallbackStream : primaryStream;
              const isHls = isHlsStreamUrl(streamUrl, activeVariant?.mime_type);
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
                  <div className="yt-shorts-player-wrap">
                    <motion.div
                      className="yt-shorts-player-card"
                      animate={
                        isActive
                          ? {
                              x: dragTransform.x,
                              y: dragTransform.y,
                              scale: dragTransform.scale,
                              opacity: dragTransform.active ? Math.max(0.7, 1 - Math.abs(dragTransform.x) / 420) : 1,
                            }
                          : { x: 0, y: 0, scale: 1, opacity: 1 }
                      }
                      transition={isActive && dragTransform.active ? { duration: 0 } : SPRING_SELECTION}
                    >
                      {isActive && streamUrl && !unsupported ? (
                        <>
                          <video
                            key={`${item.id}-${streamUrl}`}
                            ref={videoRef}
                            className="yt-shorts-video"
                            src={isHls ? undefined : streamUrl}
                            poster={posterUrl}
                            controls={false}
                            playsInline
                            autoPlay
                            loop
                            muted={muted}
                            preload={effectivePlaybackRate >= 1.75 ? 'auto' : 'metadata'}
                            onLoadedMetadata={(e) => {
                              e.currentTarget.muted = mutedRef.current;
                              e.currentTarget.playbackRate = effectivePlaybackRate;
                            }}
                            onVolumeChange={(e) => {
                              const next = e.currentTarget.muted;
                              if (next !== mutedRef.current) {
                                mutedRef.current = next;
                                setMuted(next);
                                setSessionMuted(next);
                              }
                            }}
                            onPlay={() => setIsPaused(false)}
                            onPlaying={() => {
                              setIsPaused(false);
                              if (!recordedShortsRef.current[item.id]) {
                                recordedShortsRef.current[item.id] = true;
                                void api.recordViewHistory({ item_type: 'short', item_id: item.id }).catch(() => {});
                              }
                            }}
                            onPause={(e) => {
                              if (!isActive || e.currentTarget.ended || e.currentTarget.seeking) return;
                              setIsPaused(true);
                              const ms = Math.round(e.currentTarget.currentTime * 1000);
                              lastPosRef.current[item.id] = ms;
                              syncSlideProgress(item.id, 'pause');
                            }}
                            onTimeUpdate={(e) => {
                              lastPosRef.current[item.id] = Math.round(e.currentTarget.currentTime * 1000);
                            }}
                            onError={() => {
                              if (!useFallbackStream && fallbackStream) {
                                setUseFallbackStream(true);
                              }
                            }}
                          />
                          <VideoGestureOverlay
                            videoRef={videoRef}
                            isPaused={isPaused}
                            dragMode="right-corner"
                            onCornerDismiss={handleOverlayDismiss}
                            onDragTransform={setDragTransform}
                            onHoldSpeedChange={setHolding2x}
                          />
                          <VideoControls key={item.id + streamUrl} videoRef={videoRef} />
                        </>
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

                      <div className={`yt-shorts-overlay-bottom ${!(isActive && isPaused) ? 'is-playing-hidden' : ''}`}>
                        <h2>{item.title}</h2>
                      </div>
                    </motion.div>

                    <AnimatePresence>
                      {isActive && isPaused && (
                        <motion.div
                          key={`rail-${item.id}`}
                          className="yt-shorts-rail"
                          aria-label="Thao tác Short"
                          initial={{ opacity: 0, x: 16, scale: 0.94 }}
                          animate={{ opacity: 1, x: 0, scale: 1 }}
                          exit={{ opacity: 0, x: 16, scale: 0.94 }}
                          transition={PANEL_TRANSITION}
                        >
                          <div className="yt-shorts-action">
                            <button
                              type="button"
                              className="yt-shorts-action-btn"
                              aria-label={muted ? 'Bật tiếng' : 'Tắt tiếng'}
                              aria-pressed={muted}
                              onClick={() => updateMuted(!mutedRef.current)}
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
                              onClick={() =>
                                setSpeedIndex((s) => {
                                  const next = (s + 1) % SPEED_OPTIONS.length;
                                  setSessionPlaybackRate(SPEED_OPTIONS[next]);
                                  return next;
                                })
                              }
                              style={{ fontSize: '0.82rem', fontWeight: 700 }}
                            >
                              {SPEED_OPTIONS[speedIndex]}×
                            </button>
                            <span className="yt-shorts-action-label">Tốc độ</span>
                          </div>

                          <div className="yt-shorts-action">
                            <Link
                              to={`/watch/${item.id}`}
                              state={{
                                fromLibrary: navState?.fromLibrary,
                                librarySearch: navState?.librarySearch ?? loadLastLibrarySearch() ?? undefined,
                                focusMediaId: item.id,
                              }}
                              className="yt-shorts-action-btn"
                              aria-label={`Mở trang chi tiết ${item.title}`}
                            >
                              <ExternalLink size={19} aria-hidden="true" />
                            </Link>
                            <span className="yt-shorts-action-label">Chi tiết</span>
                          </div>
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>
                </section>
              );
            })}
          </div>

          <div
            className={`yt-shorts-nav-floating ${!isPaused ? 'is-playing-subtle' : ''}`}
            aria-label="Điều hướng Shorts"
          >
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
    </div>
  );
}
