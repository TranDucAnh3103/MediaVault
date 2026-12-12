import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { motion } from 'motion/react';
import { Button, Checkbox, Chip, FormControlLabel, Paper, Select, TextField } from '@mui/material';
import { AlertTriangle, ArrowLeft, CheckCircle2, RefreshCw, RotateCcw, Star, Trash2, Wrench } from 'lucide-react';
import { ApiError, OfflineError, api, resolveApiUrl } from '../api/client';
import type { Collection, MediaItem, PlaybackDescriptor, Tag } from '../api/types';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { MediaCard } from '../components/MediaCard';
import { TabPanelMotion } from '../components/PageMotion';
import { StatePanel } from '../components/StatePanel';
import { SPRING_SELECTION } from '../theme/motionTokens';
import { formatBitrate, formatBytes, formatDuration, isEditableElement, isImeComposing } from '../utils/format';
import { loadLastLibrarySearch, type WatchNavState } from '../utils/libraryNav';
import { probeBrowserPlaybackSupport, type BrowserPlaybackSupport } from '../utils/mediaSupport';

type PlayerRuntimeState = 'loading' | 'playing' | 'paused' | 'buffering' | 'ended' | 'network_error';
type InspectorTab = 'details' | 'edit' | 'organize';

const PLAYER_STATE_LABELS: Record<PlayerRuntimeState, string> = {
  loading: 'Đang tải',
  playing: 'Đang phát',
  paused: 'Tạm dừng',
  buffering: 'Đang đệm',
  ended: 'Đã hết',
  network_error: 'Lỗi mạng',
};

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
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('details');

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
        collectionId: sp.get('collection_id') || undefined,
        tagId: sp.get('tag_id') || undefined,
        status: sp.get('status') || undefined,
        thumbnailStatus: sp.get('poster') || undefined,
        favorite: sp.get('favorite') === 'true' ? true : undefined,
        q: sp.get('q') || undefined,
      });

      const next = new URLSearchParams();
      if (pos.found) {
        for (const key of ['q', 'sort', 'status', 'poster', 'collection_id', 'tag_id', 'favorite', 'manage']) {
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

  const videoWidth = activeVariant?.width && activeVariant.width > 0 ? activeVariant.width : 1280;
  const videoHeight = activeVariant?.height && activeVariant.height > 0 ? activeVariant.height : 720;
  const resolvedPoster = item.poster_url ? resolveApiUrl(item.poster_url) : undefined;
  const resolvedStream = activeVariant ? resolveApiUrl(activeVariant.stream_url) : '';

  const inspectorTabs: { id: InspectorTab; label: string }[] = [
    { id: 'details', label: 'Thông tin' },
    { id: 'edit', label: 'Chỉnh sửa' },
    { id: 'organize', label: 'Phân loại' },
  ];

  return (
    <div>
      <header className="page-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap', minWidth: 0, flex: 1 }}>
          <Button
            type="button"
            size="small"
            disabled={navigatingBack}
            onClick={() => void handleBackToLibrary()}
            startIcon={<ArrowLeft size={16} aria-hidden="true" />}
          >
            Quay lại Thư viện
          </Button>
          <h1 className="page-title" style={{ overflowWrap: 'anywhere' }}>{item.title}</h1>
        </div>
        <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
          <Button
            type="button"
            size="small"
            variant={item.is_favorite ? 'contained' : 'text'}
            color={item.is_favorite ? 'primary' : 'inherit'}
            onClick={() => void handleToggleFavorite()}
            startIcon={<Star size={16} aria-hidden="true" />}
          >
            {item.is_favorite ? 'Đã thích' : 'Yêu thích'}
          </Button>
          <Button
            type="button"
            size="small"
            variant="contained"
            color="error"
            onClick={() => setDeleteDialogOpen(true)}
            startIcon={<Trash2 size={16} aria-hidden="true" />}
          >
            Chuyển vào thùng rác
          </Button>
        </div>
      </header>

      <div className="watch-layout">
        <section aria-label="Trình phát video">
          {isUnsupported && playback ? (
            <Paper className="state-panel error" role="alert">
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: '12px' }}>
                <span className="chip chip--sm chip--pink" aria-hidden="true">
                  <AlertTriangle size={18} />
                </span>
                <h2 style={{ margin: 0, fontSize: '1.1rem' }}>Định dạng codec không hỗ trợ phát trực tiếp</h2>
              </div>
              <p style={{ margin: 0 }}>{playback.compatibility.reason}</p>
              {playback.compatibility.guidance && (
                <p style={{ margin: 0, color: 'var(--neu-text)' }}>{playback.compatibility.guidance}</p>
              )}
            </Paper>
          ) : item.media_status !== 'ready' || !playback || !activeVariant ? (
            <StatePanel
              kind="error"
              title={`Trạng thái video: ${item.media_status}`}
              message={item.metadata_error || 'Đang chờ đọc thông số kỹ thuật hoặc gặp lỗi đọc thông số.'}
              onRetry={() => void loadAll()}
            />
          ) : (
            <Paper className="player-stage">
              <div className="player-video-frame">
                <video
                  key={`${resolvedStream}-${reloadNonce}`}
                  ref={videoRef}
                  className="player-video"
                  controls
                  playsInline
                  preload="metadata"
                  width={videoWidth}
                  height={videoHeight}
                  poster={resolvedPoster}
                  src={resolvedStream}
                  onLoadStart={() => setPlayerState('loading')}
                  onLoadedMetadata={(e) => {
                    const v = e.currentTarget;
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

              <div className="player-controls-bar">
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                  <Chip label={`Trạng thái: ${PLAYER_STATE_LABELS[playerState]}`} size="small" />
                  <span className="mono" style={{ fontSize: '0.82rem', color: 'var(--neu-text)' }}>
                    {activeVariant.label}
                  </span>
                </div>

                {playback.available_variants.length > 1 && (
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
                    <span className="field-label">Nguồn phát</span>
                    <Select
                      native
                      size="small"
                      value={selectedVariantKey}
                      onChange={(e) => setSelectedVariantKey(e.target.value)}
                    >
                      {playback.available_variants.map((v) => (
                        <option key={v.key} value={v.key}>
                          {v.label}
                        </option>
                      ))}
                    </Select>
                  </label>
                )}
              </div>
            </Paper>
          )}

          {playerState === 'network_error' && (
            <Paper className="state-panel error" style={{ marginTop: '16px' }} role="alert">
              <p style={{ margin: 0, fontWeight: 600 }}>Luồng phát bị gián đoạn hoặc tệp không khả dụng.</p>
              <Button
                type="button"
                onClick={() => setReloadNonce((n) => n + 1)}
                startIcon={<RefreshCw size={16} aria-hidden="true" />}
              >
                Thử phát lại
              </Button>
            </Paper>
          )}

          {playback?.progress.should_resume && !resumePromptDismissed && (
            <Paper
              className="card"
              style={{
                marginTop: '16px',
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
              <div style={{ display: 'flex', gap: '10px' }}>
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
            </Paper>
          )}

          {showRemuxPrompt && (
            <Paper
              className="card"
              style={{ marginTop: '16px', display: 'flex', flexDirection: 'column', gap: '10px' }}
            >
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: '10px' }}>
                <span className="chip chip--sm" aria-hidden="true">
                  <Wrench size={16} />
                </span>
                <strong style={{ color: 'var(--neu-heading)' }}>Lưu ý tương thích định dạng container</strong>
              </div>
              <p style={{ margin: 0, color: 'var(--neu-text)' }}>{playback.compatibility.guidance}</p>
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
                {remuxNotice && <span style={{ fontSize: '0.88rem' }}>{remuxNotice}</span>}
              </div>
            </Paper>
          )}

          {syncWarning && (
            <div
              className="inset"
              role="status"
              style={{
                marginTop: '16px',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '12px',
                color: 'var(--warning)',
              }}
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

        <aside style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          <Paper className="card" style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            <div className="neu-tabs" role="tablist" aria-label="Thông tin và tùy chỉnh video">
              {inspectorTabs.map((t) => {
                const selected = inspectorTab === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    className="neu-tab"
                    onClick={() => setInspectorTab(t.id)}
                  >
                    {selected && (
                      <motion.span
                        layoutId="watch-inspector-tab"
                        className="neu-tab-pill"
                        transition={SPRING_SELECTION}
                      />
                    )}
                    {t.label}
                  </button>
                );
              })}
            </div>

            <TabPanelMotion tabKey={inspectorTab}>
              {inspectorTab === 'details' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                  {resolvedPoster && (
                    <div className="poster-frame">
                      <img
                        className="poster-img"
                        src={resolvedPoster}
                        alt={`Ảnh bìa đầy đủ của ${item.title}`}
                        width={item.thumbnail_width || 640}
                        height={item.thumbnail_height || 360}
                      />
                    </div>
                  )}
                  <h2 className="section-title" style={{ margin: 0 }}>
                    Thông số tệp video
                  </h2>
                  <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '8px 12px', fontSize: '0.88rem' }}>
                    <dt style={{ color: 'var(--neu-muted)' }}>Định dạng</dt>
                    <dd className="mono" style={{ margin: 0 }}>{item.container || 'không rõ'}</dd>
                    <dt style={{ color: 'var(--neu-muted)' }}>Hình ảnh</dt>
                    <dd className="mono" style={{ margin: 0 }}>
                      {item.video_codec || 'không rõ'} · {item.width}×{item.height}
                    </dd>
                    <dt style={{ color: 'var(--neu-muted)' }}>Âm thanh</dt>
                    <dd className="mono" style={{ margin: 0 }}>{item.audio_codec || 'không có'}</dd>
                    <dt style={{ color: 'var(--neu-muted)' }}>Bitrate</dt>
                    <dd className="mono tabular" style={{ margin: 0 }}>{formatBitrate(item.video_bitrate)}</dd>
                    <dt style={{ color: 'var(--neu-muted)' }}>Dung lượng</dt>
                    <dd className="mono tabular" style={{ margin: 0 }}>{formatBytes(item.size_bytes)}</dd>
                    <dt style={{ color: 'var(--neu-muted)' }}>Tên tệp gốc</dt>
                    <dd style={{ margin: 0, overflowWrap: 'anywhere' }}>{item.original_filename}</dd>
                  </dl>
                </div>
              )}

              {inspectorTab === 'edit' && (
                <form onSubmit={(e) => void handleSaveMeta(e)} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                  <h2 className="section-title" style={{ margin: 0 }}>
                    Chỉnh sửa thông tin
                  </h2>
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
                </form>
              )}

              {inspectorTab === 'organize' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                  <h2 className="section-title" style={{ margin: 0 }}>
                    Bộ sưu tập & Thẻ
                  </h2>
                  {collections.map((c) => {
                    const inCol = Boolean(item.collections?.some((mc) => mc.id === c.id));
                    return (
                      <FormControlLabel
                        key={c.id}
                        control={
                          <Checkbox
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

                  <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: '4px' }}>
                    {tags.map((t) => {
                      const active = Boolean(item.tags?.some((mt) => mt.id === t.id));
                      return (
                        <Button
                          key={t.id}
                          type="button"
                          size="small"
                          variant={active ? 'contained' : 'text'}
                          color={active ? 'primary' : 'inherit'}
                          onClick={async () => {
                            if (active) {
                              await api.removeMediaTag(item.id, t.id);
                            } else {
                              await api.addMediaTag(item.id, t.id);
                            }
                            void loadAll();
                          }}
                        >
                          {t.name}
                        </Button>
                      );
                    })}
                  </div>

                  <div style={{ display: 'flex', gap: '8px', marginTop: '4px', alignItems: 'center' }}>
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
            </TabPanelMotion>
          </Paper>

          {relatedItems.length > 0 && (
            <section aria-label="Video liên quan">
              <div className="section-header" style={{ marginBottom: '12px' }}>
                <h2 className="section-title">Video liên quan ({relatedItems.length})</h2>
              </div>
              <div className="upload-list" style={{ marginTop: 0, gap: '12px' }}>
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
            </section>
          )}
        </aside>
      </div>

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
