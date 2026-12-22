import { VideoControls, toggleVideoFullscreen } from '../components/VideoControls';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { AnimatePresence, motion } from 'motion/react';
import { Button, Chip, FormControlLabel, Switch } from '@mui/material';
import {
  AlertTriangle,
  ArrowLeft,
  Heart,
  Maximize2,
  Minimize2,
  PictureInPicture2,
  RefreshCw,
  Repeat,
  RotateCcw,
  SlidersHorizontal,
  Smartphone,
  Volume2,
  VolumeX,
  Wrench,
  X,
} from 'lucide-react';
import { ApiError, OfflineError, api, resolveApiUrl } from '../api/client';
import type { MediaItem, PlaybackDescriptor } from '../api/types';
import { MediaCard } from '../components/MediaCard';
import { WatchPageSkeleton } from '../components/PageMotion';
import { StatePanel } from '../components/StatePanel';
import { VideoGestureOverlay, type VideoDragTransform } from '../components/VideoGestureOverlay';
import { useClientSettings } from '../context/SettingsContext';
import {
  SESSION_MUTED_EVENT,
  getSessionMuted,
  getSessionPlaybackRate,
  setSessionMuted,
  setSessionPlaybackRate,
  syncStreamBoostCookie,
} from '../utils/playbackSession';
import { PANEL_TRANSITION, SPRING_SELECTION } from '../theme/motionTokens';
import { formatBitrate, formatBytes, formatDuration, isEditableElement } from '../utils/format';
import {
  loadLastLibrarySearch,
  loadPageRelatedVideos,
  resolveBackToLibraryTarget,
  savePageRelatedVideos,
  type WatchNavState,
} from '../utils/libraryNav';
import { formatCompactDate, formatResolutionLabel, isPortraitMedia } from '../utils/mediaAspect';
import { probeBrowserPlaybackSupport, type BrowserPlaybackSupport } from '../utils/mediaSupport';
import { attachHlsSource, isHlsStreamUrl } from '../utils/hlsAttach';

type PlayerRuntimeState = 'loading' | 'playing' | 'paused' | 'buffering' | 'ended' | 'network_error';
type ActiveDrawer = 'none' | 'controls';

const PLAYER_STATE_LABELS: Record<PlayerRuntimeState, string> = {
  loading: 'Đang tải',
  playing: 'Đang phát',
  paused: 'Tạm dừng',
  buffering: 'Đang đệm',
  ended: 'Đã hết',
  network_error: 'Lỗi mạng',
};

const SPEED_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;

export function WatchPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const navState = (location.state as WatchNavState | null) || null;

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const lastSyncAtRef = useRef<number>(0);
  const lastSyncedPosRef = useRef<number>(0);
  const activePosRef = useRef<number>(0);
  const durationMsRef = useRef<number>(0);
  const pendingResumeSeekRef = useRef<number | null>(null);
  const isSeekingRef = useRef<boolean>(false);
  const seekGraceUntilRef = useRef<number>(0);

  const [item, setItem] = useState<MediaItem | null>(null);
  const [playback, setPlayback] = useState<PlaybackDescriptor | null>(null);
  const [selectedVariantKey, setSelectedVariantKey] = useState<string>('original');
  const [browserSupport, setBrowserSupport] = useState<BrowserPlaybackSupport | null>(null);
  const [playerState, setPlayerState] = useState<PlayerRuntimeState>('loading');
  const [reloadNonce, setReloadNonce] = useState(0);
  const [useFallbackStream, setUseFallbackStream] = useState(false);

  const { settings } = useClientSettings();
  const [theaterMode, setTheaterMode] = useState(false);
  const [muted, setMuted] = useState<boolean>(() => getSessionMuted(false));
  const mutedRef = useRef<boolean>(muted);
  mutedRef.current = muted;
  const [playbackRate, setPlaybackRate] = useState(() =>
    getSessionPlaybackRate(settings.default_playback_rate || 1),
  );
  const [holding2x, setHolding2x] = useState(false);
  const [looping, setLooping] = useState(false);
  const [dragTransform, setDragTransform] = useState<VideoDragTransform>({ x: 0, y: 0, scale: 1, active: false });
  const [autoplayNext, setAutoplayNext] = useState(true);
  const [activeDrawer, setActiveDrawer] = useState<ActiveDrawer>('none');
  const [detailsOpen, setDetailsOpen] = useState(false);

  const [resumePromptDismissed, setResumePromptDismissed] = useState(false);
  const [syncWarning, setSyncWarning] = useState<string | null>(null);
  const [remuxNotice, setRemuxNotice] = useState<string | null>(null);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<{ code?: string; offline: boolean; message: string } | null>(null);

  const [relatedItems, setRelatedItems] = useState<MediaItem[]>([]);
  const [navigatingBack, setNavigatingBack] = useState(false);

  const loadAll = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    setLoadError(null);
    setResumePromptDismissed(false);
    setPlayerState('loading');
    setSyncWarning(null);
    setRemuxNotice(null);
    setActiveDrawer('none');
    setDetailsOpen(false);
    activePosRef.current = 0;
    lastSyncedPosRef.current = 0;
    pendingResumeSeekRef.current = null;
    try {
      const navPool = navState?.pageItems && navState.pageItems.length > 0 ? navState.pageItems : null;
      if (navPool) {
        savePageRelatedVideos(navPool);
      }
      const savedPool = navPool || loadPageRelatedVideos();
      const usePagePool = savedPool.length > 0 && (navPool !== null || savedPool.some((v) => v.id === id));

      const [mediaRes, relatedRes] = await Promise.all([
        api.getMedia(id),
        usePagePool
          ? Promise.resolve({ items: savedPool })
          : api.getRelatedMedia(id, 8).catch(() => ({ items: [] as MediaItem[] })),
      ]);
      setItem(mediaRes);
      setRelatedItems((relatedRes.items || []).filter((v) => v.id !== id));

      if (mediaRes.media_status === 'ready') {
        const desc = await api.getPlayback(id);
        setPlayback(desc);
        durationMsRef.current = desc.duration_ms || mediaRes.duration_ms;
        const preferred =
          desc.available_variants.find((v) => v.key === 'remux-mp4') || desc.available_variants[0];
        if (preferred) {
          setSelectedVariantKey(preferred.key);
        }
        if (desc.progress.should_resume && desc.progress.position_ms > 0) {
          activePosRef.current = desc.progress.position_ms;
          lastSyncedPosRef.current = desc.progress.position_ms;
        }
      } else {
        setPlayback(null);
      }
    } catch (err) {
      if (err instanceof OfflineError) {
        setLoadError({ offline: true, message: 'Không thể tải video khi đang ngoại tuyến.' });
      } else if (err instanceof ApiError) {
        setLoadError({ code: err.code, offline: false, message: err.message });
      } else {
        setLoadError({ offline: false, message: 'Không thể tải thông tin phát video.' });
      }
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const activeVariant =
    playback?.available_variants.find((v) => v.key === selectedVariantKey) ||
    playback?.available_variants[0] ||
    null;

  useEffect(() => {
    setUseFallbackStream(false);
  }, [activeVariant?.stream_url, activeVariant?.direct_url, reloadNonce]);

  const primaryStreamUrl = activeVariant ? activeVariant.direct_url || resolveApiUrl(activeVariant.stream_url) : '';
  const fallbackStreamUrl = activeVariant?.direct_url ? resolveApiUrl(activeVariant.stream_url) : '';
  const activeStreamUrl = useFallbackStream && fallbackStreamUrl ? fallbackStreamUrl : primaryStreamUrl;
  const activeIsHls = isHlsStreamUrl(activeStreamUrl, activeVariant?.mime_type);

  useEffect(() => {
    if (!activeIsHls || !activeStreamUrl || !videoRef.current) return;
    return attachHlsSource(videoRef.current, activeStreamUrl, () => {
      if (!useFallbackStream && fallbackStreamUrl) {
        setUseFallbackStream(true);
      } else {
        setPlayerState('network_error');
      }
    });
  }, [activeIsHls, activeStreamUrl, useFallbackStream, fallbackStreamUrl, reloadNonce]);

  useEffect(() => {
    if (!activeVariant) return;
    let cancelled = false;
    void probeBrowserPlaybackSupport(
      activeVariant.mime_type,
      activeVariant.codec_hint,
      activeVariant.width,
      activeVariant.height,
      activeVariant.bitrate,
    ).then((res) => {
      if (!cancelled) {
        setBrowserSupport(res);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [activeVariant]);

  const effectivePlaybackRate = holding2x ? 2 : playbackRate;

  useEffect(() => {
    syncStreamBoostCookie(effectivePlaybackRate, settings.x2_boost_multiplier);
    if (videoRef.current) {
      videoRef.current.playbackRate = effectivePlaybackRate;
    }
  }, [effectivePlaybackRate, activeVariant?.stream_url, settings.x2_boost_multiplier]);

  const markSeeking = useCallback(() => {
    isSeekingRef.current = true;
    seekGraceUntilRef.current = Date.now() + 800;
  }, []);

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
  }, [muted, activeVariant?.stream_url, reloadNonce]);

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

  function updatePlaybackRate(nextRate: number) {
    setPlaybackRate(nextRate);
    setSessionPlaybackRate(nextRate);
  }

  const sendProgress = useCallback(
    async (
      event: 'progress' | 'pause' | 'ended' | 'restart',
      posMs: number,
      keepalive = false,
    ) => {
      if (!id) return;
      const delta = Math.max(0, posMs - lastSyncedPosRef.current);
      try {
        await api.upsertProgress(
          id,
          {
            position_ms: Math.round(posMs),
            duration_ms: durationMsRef.current || undefined,
            watched_delta_ms: event === 'restart' ? 0 : Math.round(delta),
            event,
          },
          keepalive,
        );
        lastSyncAtRef.current = Date.now();
        lastSyncedPosRef.current = posMs;
        setSyncWarning((prev) => (prev === null ? prev : null));
      } catch {
        setSyncWarning('Không đồng bộ được tiến độ xem lúc này. Video vẫn tiếp tục phát bình thường.');
      }
    },
    [id],
  );

  useEffect(() => {
    if (!id || !playback) return;
    const handleVisibility = () => {
      if (document.visibilityState === 'hidden' && activePosRef.current > 0) {
        void sendProgress('pause', activePosRef.current, true);
      }
    };
    const handlePageHide = () => {
      if (activePosRef.current > 0) {
        void sendProgress('pause', activePosRef.current, true);
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('pagehide', handlePageHide);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('pagehide', handlePageHide);
    };
  }, [id, playback, sendProgress]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isEditableElement(e.target) || (e.target instanceof Element && e.target.closest('.yt-web-video-controls'))) return;
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 't') {
        e.preventDefault();
        setTheaterMode((t) => !t);
        return;
      }
      const v = videoRef.current;
      if (!v) return;

      switch (e.key) {
        case ' ':
        case 'k':
          e.preventDefault();
          if (v.paused) {
            void v.play();
          } else {
            v.pause();
          }
          break;
        case 'ArrowLeft':
        case 'j':
          e.preventDefault();
          markSeeking();
          v.currentTime = Math.max(0, v.currentTime - 10);
          break;
        case 'ArrowRight':
        case 'l':
          e.preventDefault();
          markSeeking();
          v.currentTime = Math.min(v.duration || v.currentTime + 10, v.currentTime + 10);
          break;
        case 'm':
          e.preventDefault();
          updateMuted(!v.muted);
          break;
        case 'f':
          e.preventDefault();
          toggleVideoFullscreen(v.parentElement);
          break;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [markSeeking, updateMuted]);

  function handleResumeFrom(ms: number) {
    setResumePromptDismissed(true);
    const v = videoRef.current;
    if (!v) return;
    if (v.readyState >= 1) {
      v.currentTime = ms / 1000;
      void v.play();
    } else {
      pendingResumeSeekRef.current = ms / 1000;
    }
  }

  function handleRestart() {
    setResumePromptDismissed(true);
    activePosRef.current = 0;
    lastSyncedPosRef.current = 0;
    if (videoRef.current) {
      videoRef.current.currentTime = 0;
      void videoRef.current.play();
    }
    void sendProgress('restart', 0);
  }

  async function handleToggleFavorite() {
    if (!item) return;
    const updated = await api.patchMedia(item.id, { is_favorite: !item.is_favorite });
    setItem(updated);
  }

  async function handleRequestRemux() {
    if (!id) return;
    const res = await api.requestRemux(id);
    setRemuxNotice(`Đã xếp hàng tác vụ chuyển container MP4 (${res.job.id}). Tệp gốc được giữ nguyên.`);
  }

  const handleBackToLibrary = useCallback(async () => {
    setNavigatingBack(true);
    try {
      const target = await resolveBackToLibraryTarget(id, navState);
      navigate(target.to, { state: target.state });
    } finally {
      setNavigatingBack(false);
    }
  }, [id, navState, navigate]);

  const handleOverlayDismiss = useCallback(() => {
    void handleBackToLibrary();
  }, [handleBackToLibrary]);

  async function handlePictureInPicture() {
    const v = videoRef.current;
    if (!v || !('pictureInPictureEnabled' in document) || !document.pictureInPictureEnabled) return;
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else if (typeof v.requestPictureInPicture === 'function') {
        await v.requestPictureInPicture();
      }
    } catch {
      // Ignore PiP gesture errors
    }
  }

  if (loading) {
    return <WatchPageSkeleton />;
  }

  if (loadError) {
    const isMissing = loadError.code === 'missing_file';
    return (
      <div>
        <StatePanel
          kind={loadError.offline ? 'offline' : 'error'}
          title={isMissing ? 'Thiếu tệp video gốc' : loadError.offline ? 'Ngoại tuyến' : 'Không thể phát video'}
          message={
            isMissing
              ? 'Tệp video không còn trong thư mục lưu trữ máy chủ. Dữ liệu ghi chú vẫn được giữ nguyên.'
              : loadError.message
          }
          onRetry={isMissing ? undefined : () => void loadAll()}
        />
        <div style={{ marginTop: '16px' }}>
          <Button
            type="button"
            disabled={navigatingBack}
            onClick={() => void handleBackToLibrary()}
            startIcon={<ArrowLeft size={16} aria-hidden="true" />}
          >
            Quay lại Thư viện
          </Button>
        </div>
      </div>
    );
  }

  if (!item) return null;

  const isUnsupported =
    playback &&
    ((!playback.compatibility.direct_play && !playback.compatibility.can_remux) ||
      (browserSupport && !browserSupport.canPlay && !playback.compatibility.can_remux));

  const showRemuxPrompt =
    playback && playback.compatibility.status === 'remux_recommended' && playback.compatibility.can_remux;

  const portrait = isPortraitMedia(item);
  const videoWidth = activeVariant?.width && activeVariant.width > 0 ? activeVariant.width : 1280;
  const videoHeight = activeVariant?.height && activeVariant.height > 0 ? activeVariant.height : 720;
  const resolvedPoster = item.poster_url ? resolveApiUrl(item.poster_url) : undefined;
  const primaryStream = activeVariant ? activeVariant.direct_url || resolveApiUrl(activeVariant.stream_url) : '';
  const fallbackStream = activeVariant?.direct_url ? resolveApiUrl(activeVariant.stream_url) : '';
  const resolvedStream = useFallbackStream && fallbackStream ? fallbackStream : primaryStream;
  const isHls = isHlsStreamUrl(resolvedStream, activeVariant?.mime_type);
  const canPiP = typeof document !== 'undefined' && Boolean(document.pictureInPictureEnabled);
  const showBufferingOrErrorPill = playerState === 'buffering' || playerState === 'network_error';

  const resLabel = formatResolutionLabel(item.width, item.height);
  const dateLabel = formatCompactDate(item.created_at);

  const playerStage = (
    <section aria-label="Trình phát video">
      {isUnsupported && playback ? (
        <div className="state-panel error" role="alert">
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: '10px' }}>
            <AlertTriangle size={20} style={{ color: 'var(--danger)' }} aria-hidden="true" />
            <h2 style={{ margin: 0, fontSize: '1.08rem' }}>Định dạng codec không hỗ trợ phát trực tiếp</h2>
          </div>
          <p style={{ margin: 0 }}>{playback.compatibility.reason}</p>
          {playback.compatibility.guidance && (
            <p style={{ margin: 0, color: 'var(--text-secondary)' }}>{playback.compatibility.guidance}</p>
          )}
        </div>
      ) : item.media_status !== 'ready' || !playback || !activeVariant ? (
        <StatePanel
          kind="error"
          title={`Trạng thái video: ${item.media_status}`}
          message={item.metadata_error || 'Đang chờ đọc thông số kỹ thuật hoặc gặp lỗi đọc thông số.'}
          onRetry={() => void loadAll()}
        />
      ) : (
        <motion.div
          className="yt-player-shell"
          animate={{
            x: dragTransform.x,
            y: dragTransform.y,
            scale: dragTransform.scale,
            opacity: dragTransform.active ? Math.max(0.7, 1 - Math.abs(dragTransform.y) / 420) : 1,
          }}
          transition={dragTransform.active ? { duration: 0 } : SPRING_SELECTION}
          style={{ transformOrigin: 'center center' }}
        >
          <div className={`yt-player-frame ${portrait ? 'yt-player-frame--portrait' : 'yt-player-frame--landscape'}`}>
            <video
              key={`${resolvedStream}-${reloadNonce}`}
              ref={videoRef}
              className="yt-player-video"
              controls={false}
              playsInline
              loop={looping}
              muted={muted}
              preload={effectivePlaybackRate >= 1.75 ? 'auto' : 'metadata'}
              width={videoWidth}
              height={videoHeight}
              poster={resolvedPoster}
              src={isHls ? undefined : resolvedStream}
              onLoadStart={() => setPlayerState((prev) => (prev === 'loading' ? prev : 'loading'))}
              onLoadedMetadata={(e) => {
                const v = e.currentTarget;
                v.muted = mutedRef.current;
                v.playbackRate = effectivePlaybackRate;
                if (pendingResumeSeekRef.current !== null) {
                  v.currentTime = pendingResumeSeekRef.current;
                  pendingResumeSeekRef.current = null;
                  void v.play();
                }
                setPlayerState(v.paused ? 'paused' : 'playing');
              }}
              onVolumeChange={(e) => {
                const next = e.currentTarget.muted;
                if (next !== mutedRef.current) {
                  mutedRef.current = next;
                  setMuted(next);
                  setSessionMuted(next);
                }
              }}
              onSeeking={markSeeking}
              onSeeked={() => {
                isSeekingRef.current = false;
              }}
              onPlaying={() => {
                isSeekingRef.current = false;
                seekGraceUntilRef.current = 0;
                setPlayerState((prev) => (prev === 'playing' ? prev : 'playing'));
              }}
              onWaiting={(e) => {
                if (e.currentTarget.seeking || isSeekingRef.current || Date.now() < seekGraceUntilRef.current) return;
                setPlayerState((prev) => (prev === 'buffering' ? prev : 'buffering'));
              }}
              onStalled={(e) => {
                if (e.currentTarget.seeking || isSeekingRef.current || Date.now() < seekGraceUntilRef.current) return;
                setPlayerState((prev) => (prev === 'buffering' ? prev : 'buffering'));
              }}
              onPause={(e) => {
                setPlayerState('paused');
                const ms = Math.round(e.currentTarget.currentTime * 1000);
                activePosRef.current = ms;
                void sendProgress('pause', ms);
              }}
              onEnded={(e) => {
                setPlayerState('ended');
                const ms = Math.round(e.currentTarget.currentTime * 1000);
                activePosRef.current = ms;
                void sendProgress('ended', ms);
                if (!looping && autoplayNext && relatedItems.length > 0) {
                  const nextWatchState: WatchNavState = {
        fromLibrary: navState?.fromLibrary,
        librarySearch: navState?.librarySearch ?? loadLastLibrarySearch() ?? undefined,
        pageItems: item ? [item, ...relatedItems] : relatedItems,
      };
      navigate(`/watch/${relatedItems[0].id}`, { state: nextWatchState });
                }
              }}
              onTimeUpdate={(e) => {
                const ms = Math.round(e.currentTarget.currentTime * 1000);
                activePosRef.current = ms;
                if (Date.now() - lastSyncAtRef.current >= 10000) {
                  void sendProgress('progress', ms);
                }
              }}
              onError={() => {
                if (!useFallbackStream && fallbackStream) {
                  setUseFallbackStream(true);
                  return;
                }
                setPlayerState('network_error');
              }}
            />
            <VideoGestureOverlay
              videoRef={videoRef}
              isPaused={playerState !== 'playing'}
              dragMode="down-corner"
              onCornerDismiss={handleOverlayDismiss}
              onDragTransform={setDragTransform}
              onHoldSpeedChange={setHolding2x}
              onSeekStart={markSeeking}
            />
            <VideoControls key={resolvedStream + reloadNonce} videoRef={videoRef} onSeekStart={markSeeking} />
          </div>
        </motion.div>
      )}

      {showBufferingOrErrorPill && (
        <div style={{ marginTop: '8px' }} role="status">
          <Chip label={`Trạng thái: ${PLAYER_STATE_LABELS[playerState]}`} size="small" />
        </div>
      )}

      {playerState === 'network_error' && (
        <div className="state-panel error" style={{ marginTop: '12px' }} role="alert">
          <p style={{ margin: 0, fontWeight: 600 }}>Luồng phát bị gián đoạn hoặc tệp không khả dụng.</p>
          <Button
            type="button"
            size="small"
            variant="contained"
            color="primary"
            onClick={() => setReloadNonce((n) => n + 1)}
            startIcon={<RefreshCw size={15} aria-hidden="true" />}
          >
            Thử phát lại
          </Button>
        </div>
      )}

      <AnimatePresence initial={false}>
        {playback?.progress.should_resume && !resumePromptDismissed && (
          <motion.div
            key="watch-resume-banner"
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={PANEL_TRANSITION}
            className="yt-subpanel"
            style={{
              marginTop: '10px',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: '10px',
            }}
          >
            <span style={{ fontSize: '0.88rem' }}>
              Phát tiếp từ <strong className="tabular">{formatDuration(playback.progress.position_ms)}</strong>?
            </span>
            <div className="yt-scroll-row">
              <Button
                type="button"
                size="small"
                variant="contained"
                color="primary"
                onClick={() => handleResumeFrom(playback.progress.position_ms)}
              >
                Xem tiếp
              </Button>
              <Button
                type="button"
                size="small"
                onClick={handleRestart}
                startIcon={<RotateCcw size={14} aria-hidden="true" />}
              >
                Xem từ đầu
              </Button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {showRemuxPrompt && (
        <div className="yt-subpanel" style={{ marginTop: '10px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
            <Wrench size={16} aria-hidden="true" />
            <strong>Lưu ý tương thích định dạng container</strong>
          </div>
          <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: '0.86rem' }}>
            {playback.compatibility.guidance}
          </p>
          <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
            <Button
              type="button"
              size="small"
              variant="contained"
              color="primary"
              onClick={() => void handleRequestRemux()}
            >
              Tạo bản MP4 tương thích
            </Button>
            {remuxNotice && <span style={{ fontSize: '0.84rem' }}>{remuxNotice}</span>}
          </div>
        </div>
      )}

      {syncWarning && (
        <div
          className="yt-banner yt-banner--warning"
          role="status"
          style={{ margin: '10px 0 0' }}
        >
          <span>{syncWarning}</span>
          <Button
            type="button"
            size="small"
            onClick={() => void sendProgress('progress', activePosRef.current)}
          >
            Đồng bộ lại
          </Button>
        </div>
      )}
    </section>
  );

  const infoAndActionsSection = (
    <div>
      <h1 className="yt-watch-title">{item.title}</h1>

      <button
        type="button"
        className="yt-watch-meta-trigger"
        aria-expanded={detailsOpen}
        onClick={() => setDetailsOpen((o) => !o)}
      >
        <span className="tabular">
          {[resLabel, formatBytes(item.size_bytes), dateLabel].filter(Boolean).join(' · ')}
        </span>
        <span style={{ fontWeight: 600, color: 'var(--text-primary)' }}>
          {detailsOpen ? 'Thu gọn' : '...xem thêm'}
        </span>
      </button>

      <AnimatePresence initial={false}>
        {detailsOpen && (
          <motion.div
            key="watch-details-box"
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={PANEL_TRANSITION}
            className="yt-watch-desc-box"
            style={{ marginBottom: '12px' }}
          >
            {item.description && (
              <p style={{ margin: 0, whiteSpace: 'pre-wrap', fontSize: '0.9rem' }}>{item.description}</p>
            )}
            <dl
              style={{
                margin: 0,
                display: 'grid',
                gridTemplateColumns: 'auto 1fr',
                gap: '6px 14px',
                fontSize: '0.84rem',
              }}
            >
              <dt style={{ color: 'var(--text-secondary)' }}>Định dạng</dt>
              <dd className="mono" style={{ margin: 0 }}>{item.container || 'không rõ'}</dd>
              <dt style={{ color: 'var(--text-secondary)' }}>Hình ảnh</dt>
              <dd className="mono" style={{ margin: 0 }}>
                {item.video_codec || 'không rõ'} · {item.width}×{item.height}
              </dd>
              <dt style={{ color: 'var(--text-secondary)' }}>Âm thanh</dt>
              <dd className="mono" style={{ margin: 0 }}>{item.audio_codec || 'không có'}</dd>
              <dt style={{ color: 'var(--text-secondary)' }}>Bitrate</dt>
              <dd className="mono tabular" style={{ margin: 0 }}>{formatBitrate(item.video_bitrate)}</dd>
              <dt style={{ color: 'var(--text-secondary)' }}>Dung lượng</dt>
              <dd className="mono tabular" style={{ margin: 0 }}>{formatBytes(item.size_bytes)}</dd>
              <dt style={{ color: 'var(--text-secondary)' }}>Tên tệp gốc</dt>
              <dd style={{ margin: 0, overflowWrap: 'anywhere' }}>{item.original_filename}</dd>
            </dl>
          </motion.div>
        )}
      </AnimatePresence>

      <div className="yt-watch-actions-scroll" role="group" aria-label="Thao tác video">
        <button
          type="button"
          className={`yt-chip ${item.is_favorite ? 'is-active' : ''}`}
          aria-pressed={item.is_favorite}
          onClick={() => void handleToggleFavorite()}
        >
          <Heart size={15} fill={item.is_favorite ? 'currentColor' : 'none'} aria-hidden="true" />
          <span>{item.is_favorite ? 'Đã thích' : 'Yêu thích'}</span>
        </button>

        {playback && activeVariant && (
          <>
            <button
              type="button"
              className={`yt-chip ${muted ? 'is-active' : ''}`}
              aria-pressed={muted}
              aria-label={muted ? 'Bật tiếng' : 'Tắt tiếng'}
              onClick={() => updateMuted(!muted)}
            >
              {muted ? <VolumeX size={15} aria-hidden="true" /> : <Volume2 size={15} aria-hidden="true" />}
              <span>{muted ? 'Đang tắt tiếng' : 'Âm thanh'}</span>
            </button>

            <button
              type="button"
              className={`yt-chip ${activeDrawer === 'controls' ? 'is-active' : ''}`}
              aria-expanded={activeDrawer === 'controls'}
              onClick={() => setActiveDrawer((d) => (d === 'controls' ? 'none' : 'controls'))}
            >
              <SlidersHorizontal size={15} aria-hidden="true" />
              <span>Điều khiển</span>
            </button>
          </>
        )}

        <button
          type="button"
          className="yt-chip"
          disabled={navigatingBack}
          onClick={() => void handleBackToLibrary()}
        >
          <ArrowLeft size={15} aria-hidden="true" />
          <span>Quay lại Thư viện</span>
        </button>
      </div>

      <AnimatePresence>
        {activeDrawer === 'controls' && playback && activeVariant && (
          <>
            <motion.button
              key="watch-sheet-backdrop"
              type="button"
              className="yt-sheet-backdrop"
              aria-label="Đóng bảng điều khiển"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={PANEL_TRANSITION}
              onClick={() => setActiveDrawer('none')}
            />
            <motion.div
              key="watch-controls-sheet"
              className="yt-panel yt-bottom-sheet"
              role="region"
              aria-label="Điều khiển trình phát"
              initial={{ opacity: 0, y: 28 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 28 }}
              transition={PANEL_TRANSITION}
              style={{ marginBottom: '14px', display: 'flex', flexDirection: 'column', gap: '12px' }}
            >
              <div className="yt-sheet-handle yt-mobile-only" aria-hidden="true" />
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
                <Chip label={`Trạng thái: ${PLAYER_STATE_LABELS[playerState]}`} size="small" />
                <div className="yt-flex-row">
                  <span className="mono" style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                    {activeVariant.label}
                  </span>
                  <button
                    type="button"
                    className="yt-icon-btn yt-mobile-only"
                    aria-label="Đóng điều khiển"
                    onClick={() => setActiveDrawer('none')}
                  >
                    <X size={18} aria-hidden="true" />
                  </button>
                </div>
              </div>

              <div className="yt-scroll-row">
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                  <span className="field-label">Tốc độ</span>
                  <select
                    className="yt-select tabular"
                    aria-label="Tốc độ phát"
                    value={playbackRate}
                    onChange={(e) => updatePlaybackRate(Number(e.target.value))}
                  >
                    {SPEED_OPTIONS.map((sp) => (
                      <option key={sp} value={sp}>
                        {sp}×
                      </option>
                    ))}
                  </select>
                </label>

                <button
                  type="button"
                  className={playbackRate >= 2 ? 'yt-chip is-active' : 'yt-chip'}
                  aria-pressed={playbackRate >= 2}
                  onClick={() => updatePlaybackRate(playbackRate >= 2 ? 1 : 2)}
                >
                  2× Nhanh ({settings.x2_boost_multiplier}× tải)
                </button>

                <button
                  type="button"
                  className={`yt-chip ${looping ? 'is-active' : ''}`}
                  aria-pressed={looping}
                  onClick={() => setLooping((l) => !l)}
                >
                  <Repeat size={14} aria-hidden="true" />
                  <span>Lặp lại</span>
                </button>

                {canPiP && (
                  <button
                    type="button"
                    className="yt-chip"
                    aria-label="Hình trong hình"
                    onClick={() => void handlePictureInPicture()}
                  >
                    <PictureInPicture2 size={14} aria-hidden="true" />
                    <span>PiP</span>
                  </button>
                )}

                <button
                  type="button"
                  className={`yt-chip yt-desktop-only ${theaterMode ? 'is-active' : ''}`}
                  aria-pressed={theaterMode}
                  aria-label={theaterMode ? 'Thu gọn khung phát' : 'Chế độ rạp hát'}
                  onClick={() => setTheaterMode((t) => !t)}
                >
                  {theaterMode ? <Minimize2 size={14} aria-hidden="true" /> : <Maximize2 size={14} aria-hidden="true" />}
                  <span>Rạp hát</span>
                </button>

                {portrait && (
                  <Link to={`/shorts/${item.id}`} className="yt-chip">
                    <Smartphone size={14} aria-hidden="true" />
                    <span>Mở Shorts (9:16)</span>
                  </Link>
                )}

                {playback.available_variants.length > 1 && (
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                    <span className="field-label">Nguồn phát</span>
                    <select
                      className="yt-select"
                      aria-label="Nguồn phát"
                      value={selectedVariantKey}
                      onChange={(e) => setSelectedVariantKey(e.target.value)}
                    >
                      {playback.available_variants.map((v) => (
                        <option key={v.key} value={v.key}>
                          {v.label}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>

    </div>
  );

  const relatedSidebar = (
    <aside aria-label="Video liên quan">
      <div className="yt-section-header" style={{ marginBottom: '12px' }}>
        <h2 className="yt-section-title" style={{ fontSize: '1.02rem' }}>
          Video liên quan ({relatedItems.length})
        </h2>
        <FormControlLabel
          control={
            <Switch
              size="small"
              checked={autoplayNext}
              onChange={(e) => setAutoplayNext(e.target.checked)}
              slotProps={{ input: { 'aria-label': 'Tự phát video tiếp theo' } }}
            />
          }
          label={<span style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>Tự phát</span>}
          style={{ marginRight: 0 }}
        />
      </div>

      {relatedItems.length === 0 ? (
        <p style={{ margin: 0, fontSize: '0.88rem', color: 'var(--text-secondary)' }}>
          Chưa có video gợi ý liên quan.
        </p>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
          {relatedItems.map((rel) => (
            <MediaCard
              key={rel.id}
              item={rel}
              compact
              linkState={{
                fromLibrary: navState?.fromLibrary,
                librarySearch: navState?.librarySearch ?? loadLastLibrarySearch() ?? undefined,
                focusMediaId: rel.id,
                pageItems: item ? [item, ...relatedItems] : relatedItems,
              }}
            />
          ))}
        </div>
      )}
    </aside>
  );

  return (
    <div>
      {theaterMode ? (
        <div className="yt-watch-layout yt-watch-layout--theater">
          <div className="yt-watch-theater-stage">{playerStage}</div>
          <div>{infoAndActionsSection}</div>
          {relatedSidebar}
        </div>
      ) : (
        <div className="yt-watch-layout">
          <div>
            <div className="yt-watch-player-sticky">{playerStage}</div>
            {infoAndActionsSection}
          </div>
          {relatedSidebar}
        </div>
      )}

    </div>
  );
}
