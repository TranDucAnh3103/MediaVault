import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { motion } from 'motion/react';
import { Button, Chip, LinearProgress, TextField } from '@mui/material';
import {
  CheckCircle2,
  CloudDownload,
  ExternalLink,
  FolderInput,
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
import { SPRING_SELECTION } from '../theme/motionTokens';
import { formatBytes } from '../utils/format';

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
    resumeOrRetryEntry,
    retryAllFailed,
    cancelEntry,
    clearFinished,
    refreshOrphanedSessions,
    cancelOrphanedSession,
  } = useUploadQueue();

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

      <div className="yt-tabs" role="tablist" aria-label="Chế độ nhập video" style={{ marginBottom: '20px' }}>
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'drive'}
          className="yt-tab"
          onClick={() => setMode('drive')}
        >
          {activeCount > 0 ? `Google Drive (${activeCount} đang chạy)` : 'Nhập từ Google Drive'}
          {mode === 'drive' && (
            <motion.span layoutId="upload-mode-tab" className="yt-tab-underline" transition={SPRING_SELECTION} />
          )}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'local'}
          className="yt-tab"
          onClick={() => setMode('local')}
        >
          {pendingTotalCount > 0 ? `Tải tệp từ máy (${pendingTotalCount} đang xử lý)` : 'Tải tệp từ máy'}
          {mode === 'local' && (
            <motion.span layoutId="upload-mode-tab" className="yt-tab-underline" transition={SPRING_SELECTION} />
          )}
        </button>
      </div>

      <TabPanelMotion tabKey={mode}>
        {mode === 'drive' ? (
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
        ) : (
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
                onClick={() => inputRef.current?.click()}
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
                  <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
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

                {entries.map(({ localId, file, snapshot }, index) => {
                  const pct =
                    snapshot.expectedSize > 0
                      ? Math.min(100, Math.round((snapshot.offset / snapshot.expectedSize) * 100))
                      : 0;

                  return (
                    <article key={localId} className="upload-row">
                      <div style={{ display: 'flex', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap', alignItems: 'center' }}>
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <strong style={{ overflowWrap: 'anywhere' }}>
                            #{index + 1} · {file.name}
                          </strong>
                          <div className="tabular" style={{ fontSize: '0.84rem', color: 'var(--text-secondary)' }}>
                            {formatBytes(snapshot.offset)} / {formatBytes(snapshot.expectedSize)} ({pct}%) — {UPLOAD_STATUS_VI[snapshot.status] || snapshot.status}
                          </div>
                        </div>

                        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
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
                              onClick={() => resumeOrRetryEntry(localId)}
                              startIcon={
                                snapshot.status === 'error' ? (
                                  <RefreshCw size={14} aria-hidden="true" />
                                ) : (
                                  <Play size={14} aria-hidden="true" />
                                )
                              }
                            >
                              {snapshot.status === 'error' ? 'Thử lại' : 'Tiếp tục'}
                            </Button>
                          )}

                          {snapshot.status !== 'completed' && snapshot.status !== 'cancelled' && (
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
                        aria-label={`Tiến độ tải lên ${file.name}`}
                      />

                      {snapshot.errorMessage && (
                        <p role="alert" style={{ margin: 0, color: 'var(--danger)', fontSize: '0.86rem' }}>
                          {snapshot.errorMessage}
                        </p>
                      )}
                    </article>
                  );
                })}
              </section>
            )}
          </>
        )}
      </TabPanelMotion>
    </div>
  );
}
