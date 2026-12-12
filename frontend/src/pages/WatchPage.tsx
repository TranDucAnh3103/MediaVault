import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { Button, Checkbox, Chip, FormControlLabel, Switch, TextField } from '@mui/material';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Edit3,
  FolderPlus,
  Heart,
  Maximize2,
  Minimize2,
  PictureInPicture2,
  RefreshCw,
  Repeat,
  RotateCcw,
  Smartphone,
  Trash2,
  Wrench,
} from 'lucide-react';
import { ApiError, OfflineError, api, resolveApiUrl } from '../api/client';
import type { Collection, MediaItem, PlaybackDescriptor, Tag } from '../api/types';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { MediaCard } from '../components/MediaCard';
import { StatePanel } from '../components/StatePanel';
import { formatBitrate, formatBytes, formatDuration, isEditableElement, isImeComposing } from '../utils/format';
import { loadLastLibrarySearch, type WatchNavState } from '../utils/libraryNav';
import { formatCompactDate, formatResolutionLabel, isPortraitMedia } from '../utils/mediaAspect';
import { probeBrowserPlaybackSupport, type BrowserPlaybackSupport } from '../utils/mediaSupport';

type PlayerRuntimeState = 'loading' | 'playing' | 'paused' | 'buffering' | 'ended' | 'network_error';
type ActiveDrawer = 'none' | 'edit' | 'organize';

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

  const [item, setItem] = useState<MediaItem | null>(null);
  const [playback, setPlayback] = useState<PlaybackDescriptor | null>(null);
  const [selectedVariantKey, setSelectedVariantKey] = useState<string>('original');
  const [browserSupport, setBrowserSupport] = useState<BrowserPlaybackSupport | null>(null);
  const [playerState, setPlayerState] = useState<PlayerRuntimeState>('loading');
  const [reloadNonce, setReloadNonce] = useState(0);

  const [theaterMode, setTheaterMode] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [looping, setLooping] = useState(false);
  const [autoplayNext, setAutoplayNext] = useState(true);
  const [activeDrawer, setActiveDrawer] = useState<ActiveDrawer>('none');
  const [specsExpanded, setSpecsExpanded] = useState(false);

  const [resumePromptDismissed, setResumePromptDismissed] = useState(false);
  const [syncWarning, setSyncWarning] = useState<string | null>(null);
  const [remuxNotice, setRemuxNotice] = useState<string | null>(null);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<{ code?: string; offline: boolean; message: string } | null>(null);

  const [editTitle, setEditTitle] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [savingMeta, setSavingMeta] = useState(false);
  const [collections, setCollections] = useState<Collection[]>([]);
  const [tags, setTags] = useState<Tag[]>([]);
  const [newTagName, setNewTagName] = useState('');
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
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
    activePosRef.current = 0;
    lastSyncedPosRef.current = 0;
    pendingResumeSeekRef.current = null;
    try {
      const [mediaRes, colsRes, tagsRes, relatedRes] = await Promise.all([
        api.getMedia(id),
        api.listCollections(),
        api.listTags(),
        api.getRelatedMedia(id, 8).catch(() => ({ items: [] as MediaItem[] })),
      ]);
      setItem(mediaRes);
      setEditTitle(mediaRes.title);
      setEditDesc(mediaRes.description);
      setCollections(colsRes.items || []);
      setTags(tagsRes.items || []);
      setRelatedItems(relatedRes.items || []);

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

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.playbackRate = playbackRate;
    }
  }, [playbackRate, activeVariant?.stream_url]);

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
        setSyncWarning(null);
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
      if (isEditableElement(e.target)) return;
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
          v.currentTime = Math.max(0, v.currentTime - 10);
          break;
        case 'ArrowRight':
        case 'l':
          e.preventDefault();
          v.currentTime = Math.min(v.duration || v.currentTime + 10, v.currentTime + 10);
          break;
        case 'm':
          e.preventDefault();
          v.muted = !v.muted;
          break;
        case 'f':
          e.preventDefault();
          if (document.fullscreenElement) {
            void document.exitFullscreen();
          } else if (typeof v.requestFullscreen === 'function') {
            void v.requestFullscreen();
          }
          break;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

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

  async function handleSaveMeta(e: React.FormEvent) {
    e.preventDefault();
    if (!id || savingMeta) return;
    setSavingMeta(true);
    try {
      const updated = await api.patchMedia(id, { title: editTitle, description: editDesc });
      setItem(updated);
      setActiveDrawer('none');
    } finally {
      setSavingMeta(false);
    }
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

  async function handleDeleteConfirm() {
    if (!id) return;
    await api.deleteMedia(id);
    navigate('/library', { replace: true });
  }

  async function handleBackToLibrary() {
    if (!id) {
      navigate('/library');
      return;
    }
    const savedSearch = navState?.librarySearch ?? loadLastLibrarySearch();
    if (navState?.fromLibrary && navState.focusMediaId === id && savedSearch !== null) {
      navigate(savedSearch ? `/library?${savedSearch}` : '/library', {
        state: { focusMediaId: id } satisfies WatchNavState,
      });
      return;
    }

    setNavigatingBack(true);
    try {
      const sp = new URLSearchParams(savedSearch || '');
      const limitNum = Number(sp.get('limit'));
      const validLimit = Number.isInteger(limitNum) && limitNum >= 1 ? limitNum : 12;

      const pos = await api.getMediaPosition(id, {
        limit: validLimit,
        sort: sp.get('sort') || undefined,
        orientation: (sp.get('orientation') as 'landscape' | 'portrait' | null) || undefined,
        collectionId: sp.get('collection_id') || undefined,
        tagId: sp.get('tag_id') || undefined,
        status: sp.get('status') || undefined,
        thumbnailStatus: sp.get('poster') || undefined,
        favorite: sp.get('favorite') === 'true' ? true : undefined,
        q: sp.get('q') || undefined,
      });

      const next = new URLSearchParams();
      if (pos.found) {
        for (const key of ['q', 'sort', 'orientation', 'status', 'poster', 'collection_id', 'tag_id', 'favorite', 'manage']) {
          const val = sp.get(key);
          if (val) next.set(key, val);
        }
        if (pos.page > 1) next.set('page', String(pos.page));
      } else {
        if (pos.default_page > 1) next.set('page', String(pos.default_page));
      }
      if (validLimit !== 12) next.set('limit', String(validLimit));

      const qs = next.toString();
      navigate(qs ? `/library?${qs}` : '/library', {
        state: { focusMediaId: id } satisfies WatchNavState,
      });
    } catch {
      navigate(savedSearch ? `/library?${savedSearch}` : '/library', {
        state: { focusMediaId: id } satisfies WatchNavState,
      });
    } finally {
      setNavigatingBack(false);
    }
  }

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
    return <StatePanel kind="loading" title="Đang tải video" message="Đang lấy thông số phát trực tiếp..." />;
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
  const resolvedStream = activeVariant ? resolveApiUrl(activeVariant.stream_url) : '';
  const canPiP = typeof document !== 'undefined' && Boolean(document.pictureInPictureEnabled);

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
        <div className="yt-player-shell">
          <div className={`yt-player-frame ${portrait ? 'yt-player-frame--portrait' : 'yt-player-frame--landscape'}`}>
            <video
              key={`${resolvedStream}-${reloadNonce}`}
              ref={videoRef}
              className="yt-player-video"
              controls
              playsInline
              loop={looping}
              preload="metadata"
              width={videoWidth}
              height={videoHeight}
              poster={resolvedPoster}
              src={resolvedStream}
              onLoadStart={() => setPlayerState('loading')}
              onLoadedMetadata={(e) => {
                const v = e.currentTarget;
                v.playbackRate = playbackRate;
                if (pendingResumeSeekRef.current !== null) {
                  v.currentTime = pendingResumeSeekRef.current;
                  pendingResumeSeekRef.current = null;
                  void v.play();
                }
                setPlayerState(v.paused ? 'paused' : 'playing');
              }}
              onPlaying={() => setPlayerState('playing')}
              onWaiting={() => setPlayerState('buffering')}
              onStalled={() => setPlayerState('buffering')}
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
                  navigate(`/watch/${relatedItems[0].id}`);
                }
              }}
              onTimeUpdate={(e) => {
                const ms = Math.round(e.currentTarget.currentTime * 1000);
                activePosRef.current = ms;
                if (Date.now() - lastSyncAtRef.current >= 10000) {
                  void sendProgress('progress', ms);
                }
              }}
              onError={() => setPlayerState('network_error')}
            />
          </div>

          <div className="yt-player-controls-bar">
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <Chip label={`Trạng thái: ${PLAYER_STATE_LABELS[playerState]}`} size="small" />
              <span className="mono" style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                {activeVariant.label}
              </span>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              {portrait && (
                <Link to={`/shorts/${item.id}`} className="yt-chip">
                  <Smartphone size={14} aria-hidden="true" />
                  <span>Xem chế độ Shorts (9:16)</span>
                </Link>
              )}

              <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                <span className="sr-only">Tốc độ phát</span>
                <select
                  className="yt-select tabular"
                  aria-label="Tốc độ phát"
                  value={playbackRate}
                  onChange={(e) => setPlaybackRate(Number(e.target.value))}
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
                className={`yt-chip ${looping ? 'is-active' : ''}`}
                aria-pressed={looping}
                onClick={() => setLooping((l) => !l)}
              >
                <Repeat size={14} aria-hidden="true" />
                <span>Lặp</span>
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
                className={`yt-chip ${theaterMode ? 'is-active' : ''}`}
                aria-pressed={theaterMode}
                aria-label={theaterMode ? 'Thu gọn khung phát' : 'Chế độ rạp hát'}
                onClick={() => setTheaterMode((t) => !t)}
              >
                {theaterMode ? <Minimize2 size={14} aria-hidden="true" /> : <Maximize2 size={14} aria-hidden="true" />}
                <span>Rạp hát</span>
              </button>

              {playback.available_variants.length > 1 && (
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                  <span className="sr-only">Nguồn phát</span>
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
          </div>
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

      {playback?.progress.should_resume && !resumePromptDismissed && (
        <div
          className="yt-subpanel"
          style={{
            marginTop: '12px',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '12px',
          }}
        >
          <span>
            Phát tiếp từ <strong className="tabular">{formatDuration(playback.progress.position_ms)}</strong>?
          </span>
          <div style={{ display: 'flex', gap: '8px' }}>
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
        </div>
      )}

      {showRemuxPrompt && (
        <div className="yt-subpanel" style={{ marginTop: '12px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
            <Wrench size={16} aria-hidden="true" />
            <strong>Lưu ý tương thích định dạng container</strong>
          </div>
          <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: '0.88rem' }}>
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
            {remuxNotice && <span style={{ fontSize: '0.86rem' }}>{remuxNotice}</span>}
          </div>
        </div>
      )}

      {syncWarning && (
        <div
          className="yt-banner yt-banner--warning"
          role="status"
          style={{ margin: '12px 0 0' }}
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

      <div className="yt-watch-actions">
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
          <button
            type="button"
            className={`yt-chip ${item.is_favorite ? 'is-active' : ''}`}
            aria-pressed={item.is_favorite}
            onClick={() => void handleToggleFavorite()}
          >
            <Heart size={15} fill={item.is_favorite ? 'currentColor' : 'none'} aria-hidden="true" />
            <span>{item.is_favorite ? 'Đã thích' : 'Yêu thích'}</span>
          </button>

          <button
            type="button"
            className={`yt-chip ${activeDrawer === 'organize' ? 'is-active' : ''}`}
            aria-expanded={activeDrawer === 'organize'}
            onClick={() => setActiveDrawer((d) => (d === 'organize' ? 'none' : 'organize'))}
          >
            <FolderPlus size={15} aria-hidden="true" />
            <span>Lưu vào danh sách</span>
          </button>

          <button
            type="button"
            className={`yt-chip ${activeDrawer === 'edit' ? 'is-active' : ''}`}
            aria-expanded={activeDrawer === 'edit'}
            onClick={() => setActiveDrawer((d) => (d === 'edit' ? 'none' : 'edit'))}
          >
            <Edit3 size={15} aria-hidden="true" />
            <span>Chỉnh sửa</span>
          </button>

          <Button
            type="button"
            size="small"
            disabled={navigatingBack}
            onClick={() => void handleBackToLibrary()}
            startIcon={<ArrowLeft size={15} aria-hidden="true" />}
          >
            Quay lại Thư viện
          </Button>
        </div>

        <Button
          type="button"
          size="small"
          variant="contained"
          color="error"
          onClick={() => setDeleteDialogOpen(true)}
          startIcon={<Trash2 size={15} aria-hidden="true" />}
        >
          Chuyển vào thùng rác
        </Button>
      </div>

      {activeDrawer === 'edit' && (
        <form
          onSubmit={(e) => void handleSaveMeta(e)}
          className="yt-panel"
          style={{ marginBottom: '14px', display: 'flex', flexDirection: 'column', gap: '12px' }}
        >
          <h2 style={{ margin: 0, fontSize: '1rem' }}>Chỉnh sửa thông tin</h2>
          <div className="field">
            <label className="field-label" htmlFor="edit-title">
              Tiêu đề
            </label>
            <TextField
              id="edit-title"
              size="small"
              fullWidth
              value={editTitle}
              onChange={(e) => setEditTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && isImeComposing(e)) e.preventDefault();
              }}
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="edit-desc">
              Ghi chú
            </label>
            <TextField
              id="edit-desc"
              multiline
              minRows={3}
              fullWidth
              value={editDesc}
              onChange={(e) => setEditDesc(e.target.value)}
            />
          </div>
          <div style={{ display: 'flex', gap: '8px' }}>
            <Button
              type="submit"
              size="small"
              variant="contained"
              color="primary"
              disabled={savingMeta}
              startIcon={<CheckCircle2 size={14} aria-hidden="true" />}
            >
              {savingMeta ? 'Đang lưu...' : 'Lưu thay đổi'}
            </Button>
            <Button type="button" size="small" onClick={() => setActiveDrawer('none')}>
              Đóng
            </Button>
          </div>
        </form>
      )}

      {activeDrawer === 'organize' && (
        <div
          className="yt-panel"
          style={{ marginBottom: '14px', display: 'flex', flexDirection: 'column', gap: '12px' }}
        >
          <h2 style={{ margin: 0, fontSize: '1rem' }}>Danh sách phát & Thẻ</h2>
          {collections.length === 0 ? (
            <p style={{ margin: 0, fontSize: '0.88rem', color: 'var(--text-secondary)' }}>
              Chưa có danh sách phát nào. Tạo mới ở mục Danh sách phát.
            </p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column' }}>
              {collections.map((c) => {
                const inCol = Boolean(item.collections?.some((mc) => mc.id === c.id));
                return (
                  <FormControlLabel
                    key={c.id}
                    control={
                      <Checkbox
                        size="small"
                        checked={inCol}
                        onChange={async () => {
                          if (inCol) {
                            await api.removeCollectionItem(c.id, item.id);
                          } else {
                            await api.addCollectionItem(c.id, item.id);
                          }
                          void loadAll();
                        }}
                      />
                    }
                    label={c.name}
                    style={{ marginLeft: 0 }}
                  />
                );
              })}
            </div>
          )}

          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            {tags.map((t) => {
              const active = Boolean(item.tags?.some((mt) => mt.id === t.id));
              return (
                <button
                  key={t.id}
                  type="button"
                  className={`yt-chip ${active ? 'is-active' : ''}`}
                  aria-pressed={active}
                  onClick={async () => {
                    if (active) {
                      await api.removeMediaTag(item.id, t.id);
                    } else {
                      await api.addMediaTag(item.id, t.id);
                    }
                    void loadAll();
                  }}
                >
                  #{t.name}
                </button>
              );
            })}
          </div>

          <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
            <TextField
              size="small"
              fullWidth
              slotProps={{ htmlInput: { 'aria-label': 'Tên thẻ mới' } }}
              placeholder="Thêm thẻ mới..."
              value={newTagName}
              onChange={(e) => setNewTagName(e.target.value)}
              onKeyDown={async (e) => {
                if (e.key === 'Enter' && !isImeComposing(e) && newTagName.trim()) {
                  e.preventDefault();
                  const created = await api.createTag(newTagName.trim());
                  await api.addMediaTag(item.id, created.id);
                  setNewTagName('');
                  void loadAll();
                }
              }}
            />
            <Button
              type="button"
              size="small"
              onClick={async () => {
                if (!newTagName.trim()) return;
                const created = await api.createTag(newTagName.trim());
                await api.addMediaTag(item.id, created.id);
                setNewTagName('');
                void loadAll();
              }}
            >
              Thêm
            </Button>
          </div>
        </div>
      )}

      <div className="yt-watch-desc-box">
        <div
          className="tabular"
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: '8px',
            alignItems: 'center',
            fontSize: '0.88rem',
            fontWeight: 600,
          }}
        >
          {formatResolutionLabel(item.width, item.height) && (
            <span>{formatResolutionLabel(item.width, item.height)}</span>
          )}
          <span>·</span>
          <span>{formatBytes(item.size_bytes)}</span>
          {item.video_codec && (
            <>
              <span>·</span>
              <span className="mono">{item.video_codec}</span>
            </>
          )}
          {formatCompactDate(item.created_at) && (
            <>
              <span>·</span>
              <span>{formatCompactDate(item.created_at)}</span>
            </>
          )}
        </div>

        {item.description && (
          <p style={{ margin: 0, whiteSpace: 'pre-wrap', fontSize: '0.92rem' }}>{item.description}</p>
        )}

        <div>
          <button
            type="button"
            className="yt-chip"
            aria-expanded={specsExpanded}
            onClick={() => setSpecsExpanded((s) => !s)}
            style={{ background: 'var(--bg-elevated)' }}
          >
            {specsExpanded ? <ChevronUp size={15} aria-hidden="true" /> : <ChevronDown size={15} aria-hidden="true" />}
            <span>Thông số tệp video</span>
          </button>

          {specsExpanded && (
            <dl
              style={{
                margin: '12px 0 0',
                display: 'grid',
                gridTemplateColumns: 'auto 1fr',
                gap: '6px 14px',
                fontSize: '0.85rem',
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
          )}
        </div>
      </div>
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
            {playerStage}
            {infoAndActionsSection}
          </div>
          {relatedSidebar}
        </div>
      )}

      <ConfirmDialog
        open={deleteDialogOpen}
        title="Xóa vĩnh viễn video này?"
        description={`"${item.title}" cùng tệp video gốc và ảnh bìa trên máy chủ sẽ bị xóa ngay lập tức để thu hồi vùng nhớ MediaVault.`}
        confirmLabel="Xóa vĩnh viễn"
        destructive
        onCancel={() => setDeleteDialogOpen(false)}
        onConfirm={() => void handleDeleteConfirm()}
      />
    </div>
  );
}
