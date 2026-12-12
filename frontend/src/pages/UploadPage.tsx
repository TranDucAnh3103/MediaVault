import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { AnimatePresence, motion } from 'motion/react';
import { Button, Chip, LinearProgress, TextField } from '@mui/material';
import {
  BookOpen,
  CheckCircle2,
  CloudDownload,
  ExternalLink,
  FolderInput,
  FolderUp,
  ImagePlus,
  Pause,
  Play,
  RefreshCw,
  Trash2,
  Upload,
  XCircle,
} from 'lucide-react';
import { ApiError, OfflineError, api } from '../api/client';
import type { Collection, DriveImportBatch } from '../api/types';
import { TabPanelMotion } from '../components/PageMotion';
import { useUploadQueue } from '../context/UploadQueueContext';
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

const DRIVE_BATCH_STATUS_VI: Record<string, string> = {
  queued: 'Đang chờ xử lý',
  listing: 'Đang quét danh sách video từ Drive',
  running: 'Đang tải tuần tự về máy chủ',
  completed: 'Đã tải xong toàn bộ',
  completed_with_errors: 'Hoàn tất (có mục lỗi)',
  cancelled: 'Đã hủy',
  failed: 'Thất bại',
};

const DRIVE_ITEM_STATUS_VI: Record<string, string> = {
  pending: 'Chờ tải',
  downloading: 'Đang tải',
  finalizing: 'Đang lưu & quét thông số',
  completed: 'Đã xong',
  failed: 'Lỗi',
  cancelled: 'Đã hủy',
};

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
  const activeTab: 'drive' | 'local' | 'comics' = urlTab === 'comics' ? 'comics' : mode;

  useEffect(() => {
    if (urlTab === 'comics' && mode !== 'comics') {
      setMode('comics');
    }
  }, [urlTab, mode, setMode]);

  const handleTabSwitch = (next: 'drive' | 'local' | 'comics') => {
    const params = new URLSearchParams(searchParams);
    setMode(next);
    if (next === 'comics') {
      params.set('tab', 'comics');
    } else {
      params.delete('tab');
    }
    setSearchParams(params, { replace: true });
  };

  const comicFolderInputRef = useRef<HTMLInputElement | null>(null);
  const comicMultiImagesInputRef = useRef<HTMLInputElement | null>(null);

  const [folderUrl, setFolderUrl] = useState('');
  const [collectionId, setCollectionId] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [collections, setCollections] = useState<Collection[]>([]);
  const [batches, setBatches] = useState<DriveImportBatch[]>([]);
  const [expandedBatch, setExpandedBatch] = useState<Record<string, DriveImportBatch>>({});
  const [submittingDrive, setSubmittingDrive] = useState(false);
  const [driveError, setDriveError] = useState<string | null>(null);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const [dragging, setDragging] = useState(false);

  const loadDriveBatches = useCallback(async () => {
    try {
      const res = await api.listDriveImports();
      const next = res.items || [];
      setBatches(next);

      const expandedIDs = Object.keys(expandedBatch);
      if (expandedIDs.length > 0) {
        const updates = await Promise.all(
          expandedIDs.map((id) => api.getDriveImport(id).catch(() => null)),
        );
        setExpandedBatch((prev) => {
          const copy = { ...prev };
          updates.forEach((detail) => {
            if (detail) copy[detail.id] = detail;
          });
          return copy;
        });
      }
    } catch {
      // Bỏ qua lỗi polling thoáng qua
    }
  }, [expandedBatch]);

  useEffect(() => {
    void api.listCollections().then((c) => setCollections(c.items || [])).catch(() => {});
    void loadDriveBatches();
    void refreshOrphanedSessions();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const hasActiveDriveBatch = batches.some(
    (b) => b.status === 'queued' || b.status === 'listing' || b.status === 'running',
  );

  useEffect(() => {
    if (!hasActiveDriveBatch && Object.keys(expandedBatch).length === 0) {
      return;
    }
    const timer = window.setInterval(() => {
      void loadDriveBatches();
    }, 2000);
    return () => window.clearInterval(timer);
  }, [hasActiveDriveBatch, expandedBatch, loadDriveBatches]);

  async function handleStartDriveImport(e: React.FormEvent) {
    e.preventDefault();
    if (!folderUrl.trim() || submittingDrive) return;
    setSubmittingDrive(true);
    setDriveError(null);
    try {
      const created = await api.createDriveImport({
        folder_url: folderUrl.trim(),
        collection_id: collectionId || undefined,
        api_key: apiKey.trim() || undefined,
      });
      setFolderUrl('');
      setBatches((prev) => [created, ...prev]);
      const detail = await api.getDriveImport(created.id).catch(() => created);
      setExpandedBatch((prev) => ({ ...prev, [created.id]: detail }));
    } catch (err) {
      if (err instanceof OfflineError) {
        setDriveError('Không thể kết nối máy chủ để tạo tác vụ nhập Drive.');
      } else if (err instanceof ApiError) {
        setDriveError(err.message);
      } else {
        setDriveError('Không thể bắt đầu tải từ Google Drive.');
      }
    } finally {
      setSubmittingDrive(false);
    }
  }

  async function toggleBatchDetails(batchId: string) {
    if (expandedBatch[batchId]) {
      setExpandedBatch((prev) => {
        const next = { ...prev };
        delete next[batchId];
        return next;
      });
      return;
    }
    try {
      const detail = await api.getDriveImport(batchId);
      setExpandedBatch((prev) => ({ ...prev, [batchId]: detail }));
    } catch {
      // ignore
    }
  }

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
          <h1 className="yt-page-title">Tải lên & Nhập Drive</h1>
        </div>
      </header>

      <div className="yt-tabs yt-tabs--even" role="tablist" aria-label="Chế độ nhập nội dung" style={{ marginBottom: '20px' }}>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'drive'}
          className="yt-tab"
          onClick={() => handleTabSwitch('drive')}
        >
          {activeCount > 0 ? `Google Drive (${activeCount})` : 'Google Drive'}
          {activeTab === 'drive' && (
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
      </div>

      <TabPanelMotion tabKey={activeTab}>
        {activeTab === 'drive' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
            <form
              className="yt-panel"
              onSubmit={(e) => void handleStartDriveImport(e)}
              style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <CloudDownload size={20} aria-hidden="true" />
                <div>
                  <h2 className="yt-section-title" style={{ margin: 0, fontSize: '1.05rem' }}>
                    Tải tuần tự thư mục video từ Google Drive về máy chủ
                  </h2>
                  <p style={{ margin: '2px 0 0', fontSize: '0.86rem', color: 'var(--text-secondary)' }}>
                    Máy chủ sẽ tự quét và tải lần lượt từng video. Tiến trình chạy nền trên máy chủ kể cả khi đóng trình duyệt.
                  </p>
                </div>
              </div>

              <div className="field">
                <label className="field-label" htmlFor="drive-folder-url">
                  Đường dẫn thư mục hoặc tệp Google Drive (bật chia sẻ &quot;Bất kỳ ai có đường liên kết&quot;)
                </label>
                <TextField
                  id="drive-folder-url"
                  type="url"
                  size="small"
                  fullWidth
                  placeholder="https://drive.google.com/drive/folders/..."
                  value={folderUrl}
                  onChange={(e) => setFolderUrl(e.target.value)}
                  required
                />
              </div>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                  gap: '14px',
                  alignItems: 'end',
                }}
              >
                <div className="field">
                  <label className="field-label" htmlFor="drive-target-collection">
                    Thêm vào danh sách phát (tùy chọn)
                  </label>
                  <select
                    id="drive-target-collection"
                    className="yt-select"
                    value={collectionId}
                    onChange={(e) => setCollectionId(e.target.value)}
                  >
                    <option value="">Không gán danh sách</option>
                    {collections.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>

                <Button
                  type="submit"
                  variant="contained"
                  color="primary"
                  disabled={submittingDrive}
                  startIcon={<FolderInput size={17} aria-hidden="true" />}
                >
                  {submittingDrive ? 'Đang gửi yêu cầu...' : 'Bắt đầu tải về máy chủ'}
                </Button>
              </div>

              <details style={{ fontSize: '0.86rem', color: 'var(--text-secondary)' }}>
                <summary style={{ cursor: 'pointer', fontWeight: 600, color: 'var(--text-primary)' }}>
                  Tùy chọn nâng cao: Google Drive API Key (cho thư mục hơn 50 video)
                </summary>
                <div className="field" style={{ marginTop: '10px' }}>
                  <label className="field-label" htmlFor="drive-api-key">
                    API Key (không lưu xuống ổ đĩa, chỉ dùng cho phiên tải này)
                  </label>
                  <TextField
                    id="drive-api-key"
                    type="password"
                    size="small"
                    fullWidth
                    placeholder="AIza..."
                    value={apiKey}
                    onChange={(e) => setApiKey(e.target.value)}
                  />
                </div>
              </details>

              {driveError && (
                <div className="state-panel error" style={{ padding: '12px' }} role="alert">
                  <span style={{ color: 'var(--danger)', fontWeight: 600 }}>{driveError}</span>
                </div>
              )}
            </form>

            {batches.length > 0 && (
              <section style={{ display: 'flex', flexDirection: 'column', gap: '14px' }} aria-label="Tiến trình nhập Google Drive">
                <div className="yt-section-header" style={{ marginBottom: 0 }}>
                  <h2 className="yt-section-title">Tiến trình chạy nền trên máy chủ</h2>
                  <Button size="small" onClick={() => void loadDriveBatches()} startIcon={<RefreshCw size={14} aria-hidden="true" />}>
                    Cập nhật
                  </Button>
                </div>

                {batches.map((b) => {
                  const detail = expandedBatch[b.id];
                  const isRunning = b.status === 'queued' || b.status === 'listing' || b.status === 'running';
                  const overallPct =
                    b.total_files > 0
                      ? Math.min(100, Math.round(((b.completed_files + b.failed_files) / b.total_files) * 100))
                      : 0;
                  const curFilePct =
                    b.current_file_total > 0
                      ? Math.min(100, Math.round((b.current_file_bytes / b.current_file_total) * 100))
                      : null;

                  return (
                    <article key={b.id} className="yt-panel" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap', alignItems: 'center' }}>
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                            <Chip size="small" label={DRIVE_BATCH_STATUS_VI[b.status] || b.status} />
                            <span className="tabular" style={{ fontSize: '0.88rem', fontWeight: 600 }}>
                              {b.completed_files} / {b.total_files} video hoàn thành
                              {b.failed_files > 0 ? ` (${b.failed_files} lỗi)` : ''}
                            </span>
                          </div>
                          <div className="mono" style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', overflowWrap: 'anywhere', marginTop: '4px' }}>
                            {b.folder_url}
                          </div>
                        </div>

                        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                          <Button size="small" onClick={() => void toggleBatchDetails(b.id)}>
                            {detail ? 'Thu gọn danh sách' : 'Xem danh sách tệp'}
                          </Button>
                          {isRunning && (
                            <Button
                              size="small"
                              variant="contained"
                              color="error"
                              onClick={async () => {
                                await api.cancelDriveImport(b.id);
                                void loadDriveBatches();
                              }}
                              startIcon={<XCircle size={14} aria-hidden="true" />}
                            >
                              Hủy
                            </Button>
                          )}
                          {(b.status === 'failed' || b.status === 'completed_with_errors' || b.status === 'cancelled') && (
                            <Button
                              size="small"
                              variant="contained"
                              color="primary"
                              onClick={async () => {
                                await api.retryDriveImport(b.id);
                                void loadDriveBatches();
                              }}
                              startIcon={<RefreshCw size={14} aria-hidden="true" />}
                            >
                              Thử lại mục lỗi
                            </Button>
                          )}
                        </div>
                      </div>

                      {b.total_files > 0 && (
                        <LinearProgress
                          variant="determinate"
                          value={overallPct}
                          aria-label={`Tiến độ tổng cho phiên ${b.id}`}
                        />
                      )}

                      {isRunning && b.current_file_name && (
                        <div className="yt-subpanel" style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap', fontSize: '0.86rem' }}>
                            <strong>Đang tải: {b.current_file_name}</strong>
                            <span className="tabular">
                              {formatBytes(b.current_file_bytes)}
                              {b.current_file_total > 0 ? ` / ${formatBytes(b.current_file_total)} (${curFilePct}%)` : ''}
                            </span>
                          </div>
                          {curFilePct !== null ? (
                            <LinearProgress variant="determinate" value={curFilePct} aria-label="Tiến độ tệp hiện tại" />
                          ) : (
                            <LinearProgress aria-label="Đang tải tệp hiện tại" />
                          )}
                        </div>
                      )}

                      {b.error_message && (
                        <p role="alert" style={{ margin: 0, color: 'var(--danger)', fontSize: '0.88rem' }}>
                          {b.error_message}
                        </p>
                      )}

                      {detail?.items && detail.items.length > 0 && (
                        <div className="yt-subpanel" style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                          {detail.items.map((it) => (
                            <div
                              key={it.id}
                              style={{
                                display: 'flex',
                                justifyContent: 'space-between',
                                alignItems: 'center',
                                gap: '10px',
                                flexWrap: 'wrap',
                                paddingBottom: '8px',
                                borderBottom: '1px solid var(--border-subtle)',
                              }}
                            >
                              <div style={{ minWidth: 0, flex: 1 }}>
                                <div style={{ fontWeight: 600, fontSize: '0.88rem', overflowWrap: 'anywhere' }}>
                                  {it.sort_order}. {it.file_name}
                                </div>
                                <div className="tabular" style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                                  {DRIVE_ITEM_STATUS_VI[it.status] || it.status}
                                  {it.downloaded_bytes > 0 ? ` · ${formatBytes(it.downloaded_bytes)}` : ''}
                                  {it.error_message ? ` — ${it.error_message}` : ''}
                                </div>
                              </div>
                              {it.status === 'completed' && it.media_id && (
                                <Button
                                  component={Link}
                                  to={`/watch/${it.media_id}`}
                                  size="small"
                                  startIcon={<ExternalLink size={13} aria-hidden="true" />}
                                >
                                  Mở video
                                </Button>
                              )}
                              {it.status === 'completed' && !it.media_id && (
                                <CheckCircle2 size={16} style={{ color: 'var(--success)' }} aria-hidden="true" />
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </article>
                  );
                })}
              </section>
            )}
          </div>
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
