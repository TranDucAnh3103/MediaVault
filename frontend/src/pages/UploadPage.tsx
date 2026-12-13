import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { AnimatePresence, motion } from 'motion/react';
import { Button, LinearProgress, TextField } from '@mui/material';
import {
  BookOpen,
  CloudDownload,
  FolderUp,
  Image as ImageIcon,
  ImagePlus,
  Layers,
  Pause,
  Play,
  RefreshCw,
  Share2,
  Trash2,
  Upload,
} from 'lucide-react';
import { api } from '../api/client';
import { TabPanelMotion } from '../components/PageMotion';
import { useUploadQueue } from '../context/UploadQueueContext';
import { DriveImportDrawer } from '../modules/upload/DriveImportDrawer';
import { SmartUploadWorkspace } from '../modules/upload/SmartUploadWorkspace';
import { XSyncPanel } from '../modules/upload/XSyncPanel';
import { PANEL_TRANSITION, SPRING_SELECTION } from '../theme/motionTokens';
import { formatBytes } from '../utils/format';
import {
  pickComicDirectoryWithHandles,
  pickVideoFilesWithHandles,
  supportsDirectoryPicker,
  supportsFileSystemFilePicker,
} from '../utils/uploadSessionStore';

function formatSavedTime(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
}

const UPLOAD_STATUS_VI: Record<string, string> = {
  queued: 'Đang chờ trong hàng đợi',
  uploading: 'Đang tải lên',
  paused: 'Tạm dừng',
  finalizing: 'Đang hoàn tất',
  completed: 'Hoàn tất',
  error: 'Lỗi',
  cancelled: 'Đã hủy',
};

export function UploadPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const {
    uploadMode: mode,
    setUploadMode: setMode,
    entries,
    orphanedSessions,
    queuedCount,
    pendingTotalCount,
    completedCount,
    failedCount,
    hasPausedBlocker,
    addFiles,
    pauseEntry,
    pauseEntries,
    resumeOrRetryEntry,
    resumeEntries,
    retryAllFailed,
    cancelEntry,
    cancelEntries,
    clearFinished,
    refreshOrphanedSessions,
    cancelOrphanedSession,
    comicEntries,
    comicUploading,
    comicPendingCount,
    comicQueuedCount,
    comicCompletedCount,
    comicFailedCount,
    addComicFolders,
    updateComicTitle,
    startComicQueue,
    pauseComicEntry,
    pauseComicEntries,
    resumeComicEntry,
    resumeComicEntries,
    retryAllFailedComics,
    cancelOrRemoveComicEntry,
    cancelOrRemoveComicEntries,
    clearFinishedComics,
    imageEntries,
    imagePendingCount,
    clearFinishedImages,
  } = useUploadQueue();

  const [selectedVideoIds, setSelectedVideoIds] = useState<string[]>([]);
  const [selectedComicIds, setSelectedComicIds] = useState<string[]>([]);

  useEffect(() => {
    const valid = new Set(entries.map((e) => e.localId));
    setSelectedVideoIds((prev) => {
      const next = prev.filter((id) => valid.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [entries]);

  useEffect(() => {
    const valid = new Set(comicEntries.map((e) => e.localId));
    setSelectedComicIds((prev) => {
      const next = prev.filter((id) => valid.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [comicEntries]);

  const selectableVideoIds = entries
    .filter((e) => e.snapshot.status !== 'completed' && e.snapshot.status !== 'cancelled')
    .map((e) => e.localId);
  const allVideosSelected =
    selectableVideoIds.length > 0 && selectableVideoIds.every((id) => selectedVideoIds.includes(id));

  const selectableComicIds = comicEntries
    .filter((e) => e.status !== 'completed' && e.status !== 'cancelled')
    .map((e) => e.localId);
  const allComicsSelected =
    selectableComicIds.length > 0 && selectableComicIds.every((id) => selectedComicIds.includes(id));

  const urlTab = searchParams.get('tab');
  const urlPanel = searchParams.get('panel');
  const xConnectedParam = searchParams.get('x_connected');
  const xErrorParam = searchParams.get('x_error');
  const [driveDrawerOpen, setDriveDrawerOpen] = useState(urlTab === 'drive');

  type PageTab = 'smart' | 'local' | 'comics' | 'x';
  const activeTab: PageTab =
    urlPanel === 'x' || urlTab === 'x'
      ? 'x'
      : urlTab === 'comics'
        ? 'comics'
        : urlTab === 'local'
          ? 'local'
          : mode === 'local'
            ? 'local'
            : mode === 'comics'
              ? 'comics'
              : 'smart';

  useEffect(() => {
    if (urlTab === 'comics' && mode !== 'comics') {
      setMode('comics');
    } else if (urlTab === 'local' && mode !== 'local') {
      setMode('local');
    }
  }, [urlTab, mode, setMode]);

  const handleTabSwitch = (next: PageTab) => {
    const params = new URLSearchParams(searchParams);
    params.delete('panel');
    if (next === 'comics') {
      setMode('comics');
      params.set('tab', 'comics');
    } else if (next === 'local') {
      setMode('local');
      params.set('tab', 'local');
    } else if (next === 'x') {
      setMode('x');
      params.delete('tab');
      params.set('panel', 'x');
    } else {
      setMode('smart');
      params.delete('tab');
    }
    setSearchParams(params, { replace: true });
  };

  const comicFolderInputRef = useRef<HTMLInputElement | null>(null);
  const comicMultiImagesInputRef = useRef<HTMLInputElement | null>(null);
  const tablistRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const active = tablistRef.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (active && typeof active.scrollIntoView === 'function') {
      active.scrollIntoView({ inline: 'nearest', block: 'nearest' });
    }
  }, [activeTab]);

  const [batches, setBatches] = useState<{ status: string }[]>([]);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [dragging, setDragging] = useState(false);

  const loadDriveBatches = useCallback(async () => {
    try {
      const res = await api.listDriveImports();
      setBatches(res.items || []);
    } catch {
      // Ignore transient errors
    }
  }, []);

  useEffect(() => {
    void loadDriveBatches();
    void refreshOrphanedSessions();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const hasActiveDriveBatch = batches.some(
    (b) => b.status === 'queued' || b.status === 'listing' || b.status === 'running',
  );

  useEffect(() => {
    if (!hasActiveDriveBatch) return;
    const timer = window.setInterval(() => {
      void loadDriveBatches();
    }, 3000);
    return () => window.clearInterval(timer);
  }, [hasActiveDriveBatch, loadDriveBatches]);

  function handleDrop(e: React.DragEvent) {
    e.preventDefault();
    setDragging(false);
    addFiles(e.dataTransfer.files);
  }

  async function handlePickVideos() {
    if (supportsFileSystemFilePicker()) {
      const picked = await pickVideoFilesWithHandles();
      if (picked === 'aborted') return;
      if (picked && picked.length > 0) {
        addFiles(
          picked.map((p) => p.file),
          picked.map((p) => p.handle!).filter(Boolean),
        );
        return;
      }
    }
    inputRef.current?.click();
  }

  async function handlePickComicDirectory() {
    if (supportsDirectoryPicker()) {
      const picked = await pickComicDirectoryWithHandles();
      if (picked === 'aborted') return;
      if (picked && picked.length > 0) {
        addComicFolders(
          picked.map((p) => p.file),
          undefined,
          picked
            .filter((p) => p.handle)
            .map((p) => ({ handle: p.handle!, relativePath: p.relativePath })),
        );
        return;
      }
    }
    comicFolderInputRef.current?.click();
  }

  const activeCount = batches.filter(
    (b) => b.status === 'queued' || b.status === 'listing' || b.status === 'running',
  ).length;
  const hasFinishedEntries = entries.some(
    (e) => e.snapshot.status === 'completed' || e.snapshot.status === 'cancelled',
  );

  return (
    <div>
      <header className="yt-page-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <Upload size={24} aria-hidden="true" />
          <h1 className="yt-page-title">Trung tâm Tải lên</h1>
        </div>
        <div className="yt-page-header-actions">
          <button
            type="button"
            className="yt-chip"
            onClick={() => setDriveDrawerOpen(true)}
          >
            <CloudDownload size={15} aria-hidden="true" />
            <span>{activeCount > 0 ? `Nhập từ Google Drive (${activeCount})` : 'Nhập từ Google Drive'}</span>
          </button>
        </div>
      </header>

      <DriveImportDrawer open={driveDrawerOpen} onClose={() => setDriveDrawerOpen(false)} />

      {xConnectedParam === '1' && (
        <div className="yt-panel" style={{ marginBottom: '14px', padding: '10px 14px', fontWeight: 700, color: 'var(--accent)' }}>
          Đã liên kết tài khoản X thành công. Bạn có thể bấm Đồng bộ Lưu &amp; Tim ngay bên dưới.
        </div>
      )}
      {xErrorParam && (
        <div className="yt-banner yt-banner--warning" style={{ marginBottom: '14px', padding: '10px 14px' }}>
          Liên kết X chưa hoàn tất ({xErrorParam}). Vui lòng kiểm tra Client ID / Redirect URI và thử lại.
        </div>
      )}

      <div ref={tablistRef} className="yt-tabs yt-tabs--even" role="tablist" aria-label="Chế độ nhập nội dung" style={{ marginBottom: '20px' }}>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'smart'}
          className="yt-tab"
          onClick={() => handleTabSwitch('smart')}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
            <Layers size={15} aria-hidden="true" />
            <span>Tải thông minh</span>
          </span>
          {activeTab === 'smart' && (
            <motion.span layoutId="upload-mode-tab" className="yt-tab-underline" transition={SPRING_SELECTION} />
          )}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'local'}
          className="yt-tab"
          onClick={() => handleTabSwitch('local')}
        >
          {pendingTotalCount > 0 ? `Tải tệp từ máy (${pendingTotalCount})` : 'Tải tệp từ máy'}
          {activeTab === 'local' && (
            <motion.span layoutId="upload-mode-tab" className="yt-tab-underline" transition={SPRING_SELECTION} />
          )}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'comics'}
          className="yt-tab"
          onClick={() => handleTabSwitch('comics')}
        >
          {comicPendingCount > 0
            ? `Thư mục truyện (${comicPendingCount})`
            : 'Thư mục truyện'}
          {activeTab === 'comics' && (
            <motion.span layoutId="upload-mode-tab" className="yt-tab-underline" transition={SPRING_SELECTION} />
          )}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'x'}
          className="yt-tab"
          onClick={() => handleTabSwitch('x')}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
            <Share2 size={15} />
            <span>Đồng bộ X</span>
          </span>
          {activeTab === 'x' && (
            <motion.span layoutId="upload-mode-tab" className="yt-tab-underline" transition={SPRING_SELECTION} />
          )}
        </button>
      </div>

      <TabPanelMotion tabKey={activeTab}>
        {activeTab === 'smart' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
            <SmartUploadWorkspace />

            {imageEntries.length > 0 && (
              <section className="yt-admin-card" style={{ display: 'grid', gap: '10px' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
                  <strong style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                    <ImageIcon size={16} />
                    <span>Hàng đợi hình ảnh ({imageEntries.length}) · {imagePendingCount} đang xử lý</span>
                  </strong>
                  <button type="button" className="yt-chip" onClick={clearFinishedImages}>
                    Dọn ảnh đã xong
                  </button>
                </div>
                {imageEntries.map((entry) => (
                  <div key={entry.localId} style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.84rem', gap: '10px', flexWrap: 'wrap' }}>
                    <span>
                      {entry.totalFiles} ảnh ({formatBytes(entry.totalBytes)}) · {entry.uploadedFiles}/{entry.totalFiles} đã tải
                    </span>
                    <span className="mv-status-pill">
                      {entry.status === 'completed' ? 'Hoàn tất' : entry.status === 'error' ? entry.errorMessage || 'Lỗi' : 'Đang tải'}
                    </span>
                  </div>
                ))}
              </section>
            )}

            {(entries.length > 0 || comicEntries.length > 0) && (
              <section
                className="yt-admin-card yt-admin-card--compact"
                style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '12px' }}
              >
                <span style={{ fontSize: '0.88rem', fontWeight: 700 }}>
                  Hàng đợi nền: {pendingTotalCount} video · {comicPendingCount} bộ truyện
                </span>
                <div className="mv-card-actions">
                  {entries.length > 0 && (
                    <button type="button" className="yt-chip" onClick={() => handleTabSwitch('local')}>
                      Xem hàng đợi Video
                    </button>
                  )}
                  {comicEntries.length > 0 && (
                    <button type="button" className="yt-chip" onClick={() => handleTabSwitch('comics')}>
                      Xem hàng đợi Truyện
                    </button>
                  )}
                </div>
              </section>
            )}
          </div>
        ) : activeTab === 'x' ? (
          <XSyncPanel />
        ) : activeTab === 'local' ? (
          <>
            <div
              className={`dropzone ${dragging ? 'dragging' : ''}`}
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={handleDrop}
            >
              <Upload size={26} aria-hidden="true" />
              <p style={{ margin: 0, fontWeight: 600 }}>
                Chọn hoặc kéo thả tệp video để tải lên tuần tự có hỗ trợ tiếp tục khi rớt mạng
              </p>
              <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: '0.88rem' }}>
                Tải theo từng đoạn 8 MiB trực tiếp vào vùng tạm máy chủ, không ngốn RAM trình duyệt hay máy chủ.
              </p>
              <input
                ref={inputRef}
                type="file"
                accept="video/*,.mkv,.mp4,.webm,.mov,.m4v,.avi"
                multiple
                className="sr-only"
                aria-label="Chọn tệp video"
                onChange={(e) => {
                  addFiles(e.target.files);
                  e.target.value = '';
                }}
              />
              <Button
                type="button"
                variant="contained"
                color="primary"
                onClick={() => void handlePickVideos()}
                startIcon={<Upload size={17} aria-hidden="true" />}
              >
                Chọn tệp video
              </Button>
            </div>

            {orphanedSessions.length > 0 && (
              <div
                className="yt-subpanel"
                role="status"
                style={{
                  marginTop: '18px',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: '12px',
                  flexWrap: 'wrap',
                }}
              >
                <div style={{ minWidth: 0, flex: 1 }}>
                  <strong>Phát hiện {orphanedSessions.length} phiên tải cũ còn lưu trên máy chủ</strong>
                  <p style={{ margin: '4px 0 0', fontSize: '0.86rem', color: 'var(--text-secondary)' }}>
                    {orphanedSessions.map((s) => s.original_filename).join(', ')} — do tải lại trang trước đó nên không giữ được tệp gốc trong trình duyệt. Hủy phiên cũ để nhường lượt cho hàng đợi mới.
                  </p>
                </div>
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                  {orphanedSessions.map((sess) => (
                    <Button
                      key={sess.id}
                      type="button"
                      size="small"
                      variant="contained"
                      color="error"
                      onClick={() => void cancelOrphanedSession(sess.id)}
                      startIcon={<Trash2 size={14} aria-hidden="true" />}
                    >
                      Hủy phiên {sess.original_filename}
                    </Button>
                  ))}
                </div>
              </div>
            )}

            {hasPausedBlocker && queuedCount > 0 && (
              <div className="yt-subpanel" role="status" style={{ marginTop: '16px', fontSize: '0.88rem' }}>
                Đang tạm dừng một video. Hãy bấm <strong>Tiếp tục</strong> hoặc <strong>Hủy</strong> video đó để hàng đợi tự động tải các video kế tiếp.
              </div>
            )}

            {entries.length > 0 && (
              <section className="upload-list" aria-label="Hàng đợi tải lên">
                <div
                  className="yt-subpanel"
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '12px',
                    flexWrap: 'wrap',
                  }}
                >
                  <div>
                    <strong className="tabular">
                      Hàng đợi tải tuần tự: {completedCount}/{entries.length} xong · {queuedCount} đang chờ
                    </strong>
                    <div style={{ fontSize: '0.84rem', color: 'var(--text-secondary)', marginTop: '2px' }}>
                      Bạn có thể chuyển sang trang khác trong ứng dụng, hàng đợi vẫn tiếp tục chạy nền cho đến khi hoàn tất.
                    </div>
                  </div>
                  <div className="yt-scroll-row">
                    {failedCount > 0 && (
                      <Button
                        type="button"
                        size="small"
                        variant="contained"
                        color="primary"
                        onClick={retryAllFailed}
                        startIcon={<RefreshCw size={14} aria-hidden="true" />}
                      >
                        Thử lại mục lỗi ({failedCount})
                      </Button>
                    )}
                    {hasFinishedEntries && (
                      <Button type="button" size="small" onClick={clearFinished}>
                        Dọn mục đã xong
                      </Button>
                    )}
                  </div>
                </div>

                {selectableVideoIds.length > 0 && (
                  <div className={`yt-manage-bulkbar ${selectedVideoIds.length > 0 ? 'is-selected' : ''}`}>
                    <label className="yt-check-target" style={{ fontSize: '0.84rem' }}>
                      <input
                        type="checkbox"
                        checked={allVideosSelected}
                        onChange={() =>
                          setSelectedVideoIds(allVideosSelected ? [] : selectableVideoIds)
                        }
                        aria-label="Chọn tất cả video tải lên"
                      />
                      <span>
                        Chọn tất cả ({selectedVideoIds.length}/{selectableVideoIds.length})
                      </span>
                    </label>

                    <AnimatePresence initial={false}>
                      {selectedVideoIds.length > 0 && (
                        <motion.div
                          key="upload-video-bulk-actions"
                          className="yt-manage-bulkbar-actions"
                          initial={{ opacity: 0, x: 8 }}
                          animate={{ opacity: 1, x: 0 }}
                          exit={{ opacity: 0, x: 8 }}
                          transition={PANEL_TRANSITION}
                        >
                          {entries.some(
                            (e) =>
                              selectedVideoIds.includes(e.localId) &&
                              (e.snapshot.status === 'uploading' || e.snapshot.status === 'queued'),
                          ) && (
                            <button
                              type="button"
                              className="yt-chip"
                              onClick={() => pauseEntries(selectedVideoIds)}
                            >
                              <Pause size={14} aria-hidden="true" />
                              <span>Tạm dừng ({selectedVideoIds.length})</span>
                            </button>
                          )}
                          {entries.some(
                            (e) =>
                              selectedVideoIds.includes(e.localId) &&
                              (e.snapshot.status === 'paused' || e.snapshot.status === 'error'),
                          ) && (
                            <button
                              type="button"
                              className="yt-chip"
                              onClick={() => resumeEntries(selectedVideoIds)}
                            >
                              <Play size={14} aria-hidden="true" />
                              <span>Tiếp tục ({selectedVideoIds.length})</span>
                            </button>
                          )}
                          <button
                            type="button"
                            className="yt-chip yt-chip--danger"
                            onClick={() => void cancelEntries(selectedVideoIds)}
                          >
                            <Trash2 size={14} aria-hidden="true" />
                            <span>Hủy đã chọn ({selectedVideoIds.length})</span>
                          </button>
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>
                )}

                <AnimatePresence initial={false}>
                {entries.map((entry, index) => {
                  const { localId, file, filename, snapshot, failedAt, needsPermission, needsRelink } = entry;
                  const displayName = filename || file?.name || entry.title;
                  const pct =
                    snapshot.expectedSize > 0
                      ? Math.min(100, Math.round((snapshot.offset / snapshot.expectedSize) * 100))
                      : 0;
                  const canSelect = snapshot.status !== 'completed' && snapshot.status !== 'cancelled';
                  const checked = selectedVideoIds.includes(localId);

                  return (
                    <motion.article
                      key={localId}
                      className="upload-row"
                      initial={{ opacity: 0, y: 8 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -6 }}
                      transition={PANEL_TRANSITION}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap', alignItems: 'center' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0, flex: '1 1 200px' }}>
                          {canSelect && (
                            <label className="yt-check-target" style={{ minWidth: '32px', minHeight: '36px', justifyContent: 'center' }}>
                              <input
                                type="checkbox"
                                checked={checked}
                                aria-label={`Chọn ${displayName}`}
                                onChange={() =>
                                  setSelectedVideoIds((prev) =>
                                    prev.includes(localId) ? prev.filter((id) => id !== localId) : [...prev, localId],
                                  )
                                }
                              />
                            </label>
                          )}
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <strong style={{ overflowWrap: 'anywhere' }}>
                              #{index + 1} · {displayName}
                            </strong>
                            <div className="tabular" style={{ fontSize: '0.84rem', color: 'var(--text-secondary)' }}>
                              {formatBytes(snapshot.offset)} / {formatBytes(snapshot.expectedSize)} ({pct}%) — {UPLOAD_STATUS_VI[snapshot.status] || snapshot.status}
                              {snapshot.retryAttempt ? ` (tự thử lại lần ${snapshot.retryAttempt})` : ''}
                            </div>
                          </div>
                        </div>

                        <div className="yt-scroll-row" style={{ width: 'auto' }}>
                          {snapshot.status === 'uploading' && (
                            <Button
                              type="button"
                              size="small"
                              onClick={() => pauseEntry(localId)}
                              startIcon={<Pause size={14} aria-hidden="true" />}
                            >
                              Tạm dừng
                            </Button>
                          )}

                          {(snapshot.status === 'paused' || snapshot.status === 'error') && (
                            <Button
                              type="button"
                              size="small"
                              variant="contained"
                              color="primary"
                              onClick={() => {
                                if (needsRelink) {
                                  void handlePickVideos();
                                } else {
                                  resumeOrRetryEntry(localId);
                                }
                              }}
                              startIcon={
                                needsRelink ? (
                                  <Upload size={14} aria-hidden="true" />
                                ) : snapshot.status === 'error' ? (
                                  <RefreshCw size={14} aria-hidden="true" />
                                ) : (
                                  <Play size={14} aria-hidden="true" />
                                )
                              }
                            >
                              {needsRelink
                                ? 'Chọn lại tệp'
                                : snapshot.status === 'error'
                                  ? 'Thử lại'
                                  : 'Tiếp tục'}
                            </Button>
                          )}

                          {canSelect && (
                            <Button
                              type="button"
                              size="small"
                              variant="contained"
                              color="error"
                              onClick={() => void cancelEntry(localId)}
                              startIcon={<Trash2 size={14} aria-hidden="true" />}
                            >
                              Hủy
                            </Button>
                          )}

                          {snapshot.status === 'completed' && snapshot.result && (
                            <Button
                              component={Link}
                              to={`/watch/${snapshot.result.media_id}`}
                              size="small"
                              variant="contained"
                              color="primary"
                            >
                              Mở video
                            </Button>
                          )}
                        </div>
                      </div>

                      <LinearProgress
                        variant="determinate"
                        value={pct}
                        aria-label={`Tiến độ tải lên ${displayName}`}
                      />

                      {needsPermission && !snapshot.errorMessage && (
                        <p className="yt-muted" style={{ margin: 0, fontSize: '0.84rem' }}>
                          Đã lưu trong session sau khi F5 — bấm Tiếp tục để cấp quyền đọc tệp và tải tiếp.
                        </p>
                      )}

                      {needsRelink && (
                        <p className="yt-muted" style={{ margin: 0, fontSize: '0.84rem' }}>
                          Đã giữ phiên trong session ({formatBytes(snapshot.offset)}). Bấm Chọn lại tệp cùng tên &ldquo;{displayName}&rdquo; để tải tiếp từ vị trí đã lưu.
                        </p>
                      )}

                      {snapshot.errorMessage && (
                        <p role="alert" style={{ margin: 0, color: 'var(--danger)', fontSize: '0.86rem' }}>
                          {failedAt ? `[Lỗi lúc ${formatSavedTime(failedAt)}] ` : ''}
                          {snapshot.errorMessage}
                        </p>
                      )}
                    </motion.article>
                  );
                })}
                </AnimatePresence>
              </section>
            )}
          </>
        ) : (
          <div className="yt-stack">
            <div className="dropzone">
              <BookOpen size={28} aria-hidden="true" />
              <p style={{ margin: 0, fontWeight: 600 }}>
                Chọn thư mục tổng (ví dụ <code>1-20</code>) hoặc từng thư mục truyện
              </p>
              <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: '0.88rem', maxWidth: '58ch' }}>
                Hệ thống tự nhận diện mỗi thư mục con chứa ảnh (<code>.jpg</code>, <code>.png</code>, <code>.webp</code>...) là một bộ truyện, sắp xếp trang tự nhiên và lưu riêng tại <code>comics/</code>. Hàng đợi tiếp tục chạy nền ngay cả khi bạn chuyển sang trang khác.
              </p>
              <input
                ref={comicFolderInputRef}
                type="file"
                multiple
                className="sr-only"
                aria-label="Chọn thư mục truyện"
                {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
                onChange={(e) => {
                  addComicFolders(e.target.files);
                  e.target.value = '';
                }}
              />
              <input
                ref={comicMultiImagesInputRef}
                type="file"
                accept="image/*,.jpg,.jpeg,.png,.webp,.gif,.avif"
                multiple
                className="sr-only"
                aria-label="Chọn nhiều ảnh cho một bộ truyện"
                onChange={(e) => {
                  addComicFolders(e.target.files);
                  e.target.value = '';
                }}
              />
              <div className="yt-flex-row" style={{ justifyContent: 'center' }}>
                <Button
                  type="button"
                  variant="contained"
                  color="primary"
                  onClick={() => void handlePickComicDirectory()}
                  startIcon={<FolderUp size={17} aria-hidden="true" />}
                >
                  Chọn thư mục chứa truyện
                </Button>
                <Button
                  type="button"
                  variant="outlined"
                  onClick={() => comicMultiImagesInputRef.current?.click()}
                  startIcon={<ImagePlus size={17} aria-hidden="true" />}
                >
                  Chọn nhiều ảnh (1 bộ)
                </Button>
              </div>
            </div>

            {comicEntries.length > 0 && (
              <section className="upload-list" aria-label="Hàng đợi tải truyện lên">
                <div className="yt-subpanel yt-flex-row yt-flex-between">
                  <div>
                    <strong className="tabular">
                      Hàng đợi truyện: {comicCompletedCount}/{comicEntries.length} xong · {comicQueuedCount} đang chờ
                    </strong>
                    <div className="yt-muted" style={{ fontSize: '0.84rem', marginTop: 2 }}>
                      Tổng {comicEntries.reduce((s, e) => s + (e.totalPages || e.folder.files.length), 0)} ảnh ·{' '}
                      {formatBytes(comicEntries.reduce((s, e) => s + e.folder.totalBytes, 0))}. Có thể chuyển trang trong khi đang tải.
                    </div>
                  </div>

                  <div className="yt-scroll-row" style={{ width: 'auto' }}>
                    <Button
                      type="button"
                      variant="contained"
                      color="primary"
                      disabled={comicUploading || comicQueuedCount === 0}
                      onClick={startComicQueue}
                      startIcon={<Upload size={16} aria-hidden="true" />}
                    >
                      {comicUploading ? 'Đang tải truyện lên...' : 'Bắt đầu tải tất cả'}
                    </Button>
                    {comicFailedCount > 0 && (
                      <Button
                        type="button"
                        variant="outlined"
                        size="small"
                        onClick={retryAllFailedComics}
                        startIcon={<RefreshCw size={14} aria-hidden="true" />}
                      >
                        Thử lại lỗi ({comicFailedCount})
                      </Button>
                    )}
                    {comicEntries.some((e) => e.status === 'completed' || e.status === 'cancelled') && (
                      <Button
                        type="button"
                        variant="outlined"
                        size="small"
                        onClick={clearFinishedComics}
                      >
                        Dọn mục đã xong
                      </Button>
                    )}
                  </div>
                </div>

                {selectableComicIds.length > 0 && (
                  <div className={`yt-manage-bulkbar ${selectedComicIds.length > 0 ? 'is-selected' : ''}`}>
                    <label className="yt-check-target" style={{ fontSize: '0.84rem' }}>
                      <input
                        type="checkbox"
                        checked={allComicsSelected}
                        onChange={() =>
                          setSelectedComicIds(allComicsSelected ? [] : selectableComicIds)
                        }
                        aria-label="Chọn tất cả truyện tải lên"
                      />
                      <span>
                        Chọn tất cả ({selectedComicIds.length}/{selectableComicIds.length})
                      </span>
                    </label>

                    <AnimatePresence initial={false}>
                      {selectedComicIds.length > 0 && (
                        <motion.div
                          key="upload-comic-bulk-actions"
                          className="yt-manage-bulkbar-actions"
                          initial={{ opacity: 0, x: 8 }}
                          animate={{ opacity: 1, x: 0 }}
                          exit={{ opacity: 0, x: 8 }}
                          transition={PANEL_TRANSITION}
                        >
                          {comicEntries.some(
                            (e) =>
                              selectedComicIds.includes(e.localId) &&
                              (e.status === 'uploading' || e.status === 'queued'),
                          ) && (
                            <button
                              type="button"
                              className="yt-chip"
                              onClick={() => pauseComicEntries(selectedComicIds)}
                            >
                              <Pause size={14} aria-hidden="true" />
                              <span>Tạm dừng ({selectedComicIds.length})</span>
                            </button>
                          )}
                          {comicEntries.some(
                            (e) =>
                              selectedComicIds.includes(e.localId) &&
                              (e.status === 'paused' || e.status === 'error'),
                          ) && (
                            <button
                              type="button"
                              className="yt-chip"
                              onClick={() => resumeComicEntries(selectedComicIds)}
                            >
                              <Play size={14} aria-hidden="true" />
                              <span>Tiếp tục ({selectedComicIds.length})</span>
                            </button>
                          )}
                          <button
                            type="button"
                            className="yt-chip yt-chip--danger"
                            onClick={() => cancelOrRemoveComicEntries(selectedComicIds)}
                          >
                            <Trash2 size={14} aria-hidden="true" />
                            <span>Hủy đã chọn ({selectedComicIds.length})</span>
                          </button>
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>
                )}

                <div className="yt-stack">
                  <AnimatePresence initial={false}>
                  {comicEntries.map((entry, idx) => {
                    const totalPages = entry.totalPages || entry.folder.files.length;
                    const pct = totalPages > 0 ? Math.min(100, Math.round((entry.uploadedPages / totalPages) * 100)) : 0;
                    const canSelect = entry.status !== 'completed' && entry.status !== 'cancelled';
                    const checked = selectedComicIds.includes(entry.localId);

                    return (
                      <motion.article
                        key={entry.localId}
                        className="upload-row"
                        initial={{ opacity: 0, y: 8 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -6 }}
                        transition={PANEL_TRANSITION}
                      >
                        <div className="yt-flex-row yt-flex-between" style={{ gap: 10 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flex: '1 1 220px', minWidth: 0 }}>
                            {canSelect && (
                              <label className="yt-check-target" style={{ minWidth: '32px', minHeight: '36px', justifyContent: 'center' }}>
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  aria-label={`Chọn ${entry.title}`}
                                  onChange={() =>
                                    setSelectedComicIds((prev) =>
                                      prev.includes(entry.localId) ? prev.filter((id) => id !== entry.localId) : [...prev, entry.localId],
                                    )
                                  }
                                />
                              </label>
                            )}
                            <div style={{ flex: 1, minWidth: 0 }}>
                              {entry.status === 'queued' && !comicUploading ? (
                                <TextField
                                  size="small"
                                  fullWidth
                                  label={`Bộ #${idx + 1} (${totalPages} trang · ${formatBytes(entry.folder.totalBytes)})`}
                                  value={entry.title}
                                  onChange={(e) => updateComicTitle(entry.localId, e.target.value)}
                                />
                              ) : (
                                <div>
                                  <div style={{ fontWeight: 600, overflowWrap: 'anywhere' }}>
                                    #{idx + 1} · {entry.title}
                                  </div>
                                  <div className="yt-muted tabular" style={{ fontSize: '0.82rem' }}>
                                    {entry.uploadedPages}/{totalPages} trang · {formatBytes(entry.folder.totalBytes)} ({pct}%) —{' '}
                                    {UPLOAD_STATUS_VI[entry.status] || entry.status}
                                    {entry.retryAttempt ? ` (tự thử lại lần ${entry.retryAttempt})` : ''}
                                  </div>
                                </div>
                              )}
                            </div>
                          </div>

                          <div className="yt-scroll-row" style={{ width: 'auto' }}>
                            {entry.status === 'uploading' && (
                              <Button
                                type="button"
                                size="small"
                                variant="outlined"
                                onClick={() => pauseComicEntry(entry.localId)}
                                startIcon={<Pause size={14} aria-hidden="true" />}
                              >
                                Tạm dừng
                              </Button>
                            )}
                            {(entry.status === 'paused' || entry.status === 'error') && (
                              <Button
                                type="button"
                                size="small"
                                variant="contained"
                                onClick={() => {
                                  if (entry.needsRelink) {
                                    void handlePickComicDirectory();
                                  } else {
                                    resumeComicEntry(entry.localId);
                                  }
                                }}
                                startIcon={
                                  entry.needsRelink ? (
                                    <FolderUp size={14} aria-hidden="true" />
                                  ) : entry.status === 'error' ? (
                                    <RefreshCw size={14} aria-hidden="true" />
                                  ) : (
                                    <Play size={14} aria-hidden="true" />
                                  )
                                }
                              >
                                {entry.needsRelink
                                  ? 'Chọn lại thư mục'
                                  : entry.status === 'error'
                                    ? 'Thử lại'
                                    : 'Tiếp tục'}
                              </Button>
                            )}
                            {canSelect && (
                              <Button
                                type="button"
                                size="small"
                                variant="outlined"
                                color="error"
                                onClick={() => cancelOrRemoveComicEntry(entry.localId)}
                                startIcon={<Trash2 size={14} aria-hidden="true" />}
                              >
                                {entry.status === 'uploading' ? 'Hủy' : 'Bỏ'}
                              </Button>
                            )}
                            {entry.status === 'completed' && entry.comicId && (
                              <Button
                                component={Link}
                                to={`/comics/${entry.comicId}`}
                                size="small"
                                variant="contained"
                                color="primary"
                              >
                                Đọc truyện
                              </Button>
                            )}
                          </div>
                        </div>

                        {(entry.status !== 'queued' || entry.uploadedPages > 0) && (
                          <LinearProgress
                            variant="determinate"
                            value={pct}
                            aria-label={`Tiến độ tải bộ truyện ${entry.title}`}
                          />
                        )}

                        {entry.needsPermission && !entry.errorMessage && (
                          <p className="yt-muted" style={{ margin: 0, fontSize: '0.84rem' }}>
                            Đã lưu trong session sau khi F5 — bấm Tiếp tục để cấp quyền đọc thư mục và tải tiếp.
                          </p>
                        )}

                        {entry.needsRelink && (
                          <p className="yt-muted" style={{ margin: 0, fontSize: '0.84rem' }}>
                            Đã giữ tiến độ {entry.uploadedPages}/{totalPages} trang trong session. Chọn lại thư mục &ldquo;{entry.title}&rdquo; để tải tiếp không trùng bộ.
                          </p>
                        )}

                        {entry.errorMessage && (
                          <p role="alert" style={{ margin: 0, color: 'var(--danger)', fontSize: '0.85rem' }}>
                            {entry.failedAt ? `[Lỗi lúc ${formatSavedTime(entry.failedAt)}] ` : ''}
                            {entry.errorMessage}
                          </p>
                        )}
                      </motion.article>
                    );
                  })}
                  </AnimatePresence>
                </div>
              </section>
            )}
          </div>
        )}
      </TabPanelMotion>
    </div>
  );
}
