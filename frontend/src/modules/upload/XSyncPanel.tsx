import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Button, LinearProgress, Switch } from '@mui/material';
import {
  Check,
  CheckCircle2,
  ClipboardCopy,
  Code2,
  Eye,
  FileJson,
  RefreshCw,
} from 'lucide-react';
import { ApiError, OfflineError, api } from '../../api/client';
import type { XStatusResponse } from '../../api/types';
import { useUploadQueue } from '../../context/UploadQueueContext';
import { XCatalogViewer } from './XCatalogViewer';
import { buildXBackupScannerScript } from './xBrowserScripts';

const X_SOURCE_LABELS: Record<string, string> = {
  catalog_download: 'Tải media từ X về máy chủ',
  import: 'Nhập media từ X',
  bookmarks: 'Bookmarks',
  likes: 'Likes',
  both: 'Bookmarks & Likes',
  scan_both: 'Quét Bookmarks & Likes',
  scan_bookmarks: 'Quét Bookmarks',
  scan_likes: 'Quét Likes',
};

const X_STATUS_LABELS: Record<string, string> = {
  queued: 'Đang chờ',
  running: 'Đang tải',
  completed: 'Hoàn tất',
  completed_with_errors: 'Hoàn tất (có lỗi)',
  failed: 'Lỗi',
  cancelled: 'Đã hủy',
};

function labelForXSource(source: string): string {
  return X_SOURCE_LABELS[source] || source;
}

function labelForXStatus(status: string): string {
  return X_STATUS_LABELS[status] || status;
}

export function XSyncPanel() {
  const { xImports } = useUploadQueue();
  const importHeadingId = useId();
  const queueHeadingId = useId();
  const jsonInputId = useId();
  const importFilesRef = useRef<HTMLInputElement>(null);
  const [statusData, setStatusData] = useState<XStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [catalogOpen, setCatalogOpen] = useState(false);
  const [catalogRefresh, setCatalogRefresh] = useState(0);

  const [scriptCopied, setScriptCopied] = useState(false);
  const [showScriptPreview, setShowScriptPreview] = useState(false);
  const [catalogJsonText, setCatalogJsonText] = useState('');
  const [groupMultiPhotos, setGroupMultiPhotos] = useState(true);

  const initialAutoOpenedRef = useRef(false);
  const wasActiveJobRef = useRef(false);

  const load = useCallback(async () => {
    try {
      const data = await api.getXStatus();
      setStatusData(data);
      const c = data.connection;
      setGroupMultiPhotos(c.group_multi_photos_as_comic);
      if (!initialAutoOpenedRef.current && (c.catalog_total ?? 0) > 0) {
        initialAutoOpenedRef.current = true;
        setCatalogOpen(true);
      }
    } catch (err) {
      if (err instanceof OfflineError) setError('Đang ngoại tuyến.');
      else if (err instanceof ApiError) setError(err.message);
      else setError('Không thể tải dữ liệu tích hợp X.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (xImports.revision > 0) setCatalogOpen(true);
    void load();
  }, [load, xImports.revision]);

  const activeJob = statusData?.jobs.find((j) => j.status === 'running')
    ?? statusData?.jobs.filter((j) => j.status === 'queued').at(-1);

  useEffect(() => {
    const isActive = Boolean(activeJob);
    if (wasActiveJobRef.current && !isActive) {
      setCatalogRefresh((n) => n + 1);
      setNotice('Tác vụ tải media từ X đã xử lý xong. Kho danh sách đã được cập nhật.');
    }
    wasActiveJobRef.current = isActive;
  }, [activeJob]);

  useEffect(() => {
    if (!activeJob) return;
    const timer = window.setInterval(() => {
      void load();
    }, 1500);
    return () => window.clearInterval(timer);
  }, [load, activeJob]);

  async function handleCopyScript() {
    const code = buildXBackupScannerScript();
    try {
      await navigator.clipboard.writeText(code);
      setScriptCopied(true);
      setError(null);
      setNotice('Đã copy script! Mở tab x.com đã đăng nhập → F12 → Console → Dán & Enter để tải file JSON.');
      window.setTimeout(() => setScriptCopied(false), 3000);
    } catch {
      setShowScriptPreview(true);
      setNotice('Trình duyệt chặn copy tự động — hãy bấm vào khung mã bên dưới để copy thủ công.');
    }
  }

  function handleCatalogJsonSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const raw = catalogJsonText.trim();
    if (!raw) return;
    xImports.enqueue([raw]);
    setCatalogJsonText('');
  }

  async function handleToggleGroupComics(checked: boolean) {
    setGroupMultiPhotos(checked);
    try {
      await api.updateXConfig({ group_multi_photos_as_comic: checked });
      setNotice(checked ? 'Đã bật tự động gộp bài nhiều ảnh thành Truyện khi tải về.' : 'Đã tắt gộp ảnh thành Truyện.');
    } catch (err) {
      setGroupMultiPhotos(!checked);
      setError(err instanceof Error ? err.message : 'Không lưu được tùy chọn gộp ảnh.');
    }
  }

  const conn = statusData?.connection;
  const catalogTotal = conn?.catalog_total ?? 0;

  const activeTotal = activeJob?.total_items ?? 0;
  const activeDone = activeJob
    ? activeJob.imported_items + activeJob.skipped_items + activeJob.failed_items
    : 0;
  const activePct =
    activeTotal > 0 ? Math.min(100, Math.round((activeDone / activeTotal) * 100)) : 0;

  return (
    <div className="yt-page-stack">
      <section className="yt-admin-card" style={{ display: 'grid', gap: '16px' }}>
        <div className="mv-card-header">
          <div className="mv-card-header-copy">
            <h2 className="mv-page-heading" style={{ margin: '0 0 4px', fontSize: '1.15rem' }}>
              Đồng bộ Bookmarks &amp; Likes từ X
            </h2>
            <p style={{ margin: 0, fontSize: '0.84rem', color: 'var(--text-secondary)' }}>
              Lấy danh sách ảnh &amp; video từ tài khoản X của bạn dưới dạng file JSON rồi nhập vào kho SQLite. Mục trùng tự động bỏ qua, chỉ thêm mục mới.
            </p>
          </div>
          <div className="mv-card-actions">
            <span className="mv-x-session-pill">
              Kho SQLite: <strong>{conn?.catalog_videos ?? 0}</strong> video · <strong>{conn?.catalog_photos ?? 0}</strong> ảnh
            </span>
            <Button
              variant={catalogOpen ? 'contained' : 'outlined'}
              color="secondary"
              size="small"
              startIcon={<Eye size={15} />}
              onClick={() => setCatalogOpen((v) => !v)}
            >
              Xem danh sách ({catalogTotal})
            </Button>
          </div>
        </div>

        {activeJob && (
          <div className="mv-x-loading-banner" role="status" aria-live="polite" style={{ flexWrap: 'wrap' }}>
            <div className="mv-slot-spinner" aria-hidden="true" />
            <div style={{ flex: '1 1 260px', minWidth: 0, display: 'grid', gap: '6px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '8px', flexWrap: 'wrap' }}>
                <strong style={{ fontSize: '0.92rem' }}>
                  {activeJob.status === 'queued'
                    ? 'Đang xếp hàng tải media từ X...'
                    : 'Đang tải media từ X về máy chủ...'}
                </strong>
                {activeTotal > 0 && (
                  <span className="tabular" style={{ fontSize: '0.82rem', fontWeight: 700 }}>
                    {activeDone} / {activeTotal} mục ({activePct}%)
                  </span>
                )}
              </div>
              <LinearProgress
                variant={activeTotal > 0 ? 'determinate' : 'indeterminate'}
                value={activePct}
                aria-label="Tiến độ tải media từ X"
              />
              <span className="tabular" style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                {activeJob.current_item || 'Đang chuẩn bị danh sách...'} · +{activeJob.imported_items} đã tải
                {activeJob.skipped_items > 0 ? ` · ${activeJob.skipped_items} bỏ qua` : ''}
                {activeJob.failed_items > 0 ? ` · ${activeJob.failed_items} lỗi` : ''}
              </span>
            </div>
            <button type="button" className="yt-chip" onClick={() => void api.cancelXJob(activeJob.id).then(load)}>
              Hủy
            </button>
          </div>
        )}

        {error && (
          <p role="alert" style={{ margin: 0, color: 'var(--danger)', fontWeight: 700, fontSize: '0.86rem' }}>
            {error}
          </p>
        )}
        {notice && (
          <p
            role="status"
            style={{
              margin: 0,
              color: 'var(--success)',
              fontWeight: 700,
              fontSize: '0.86rem',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
            }}
          >
            <CheckCircle2 size={15} aria-hidden="true" /> {notice}
          </p>
        )}

        <div className="mv-x-steps-grid">
          <div className="mv-x-step-card">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span className="mv-x-step-badge">Bước 1</span>
                <strong style={{ fontSize: '0.96rem' }}>Lấy file JSON từ X</strong>
              </div>
              <div className="mv-card-actions">
                <Button
                  type="button"
                  variant="contained"
                  size="small"
                  startIcon={scriptCopied ? <Check size={15} /> : <ClipboardCopy size={15} />}
                  onClick={() => void handleCopyScript()}
                >
                  {scriptCopied ? 'Đã copy Script!' : 'Copy Script lấy JSON'}
                </Button>
                <button
                  type="button"
                  className="yt-chip"
                  onClick={() => setShowScriptPreview((v) => !v)}
                  aria-expanded={showScriptPreview}
                >
                  <Code2 size={14} aria-hidden="true" /> <span>{showScriptPreview ? 'Ẩn mã' : 'Xem mã'}</span>
                </button>
              </div>
            </div>

            <ol style={{ margin: 0, paddingLeft: '18px', fontSize: '0.83rem', color: 'var(--text-secondary)', display: 'grid', gap: '5px' }}>
              <li>Mở tab <strong>x.com</strong> đã đăng nhập tài khoản của bạn.</li>
              <li>Nhấn <strong>F12</strong> (hoặc chuột phải → Inspect), mở tab <strong>Console</strong>.</li>
              <li>Dán đoạn script vừa copy rồi nhấn <strong>Enter</strong> — trình duyệt sẽ tự tải file <code>mediavault-x-catalog-*.json</code>.</li>
            </ol>

            {showScriptPreview && (
              <textarea
                aria-label="Mã script lấy JSON từ X"
                readOnly
                rows={4}
                className="yt-select"
                value={buildXBackupScannerScript()}
                onFocus={(e) => e.currentTarget.select()}
                style={{ width: '100%', padding: '10px 12px', fontFamily: 'monospace', fontSize: '0.75rem' }}
              />
            )}
          </div>

          <form className="mv-x-step-card" aria-labelledby={importHeadingId} method="post" onSubmit={handleCatalogJsonSubmit}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span className="mv-x-step-badge">Bước 2</span>
                <strong id={importHeadingId} style={{ fontSize: '0.96rem' }}>Nhập file JSON vào kho</strong>
              </div>
              <button type="button" className="yt-chip" onClick={() => importFilesRef.current?.click()}>
                <FileJson size={14} aria-hidden="true" /> <span>Chọn tệp JSON</span>
              </button>
              <input
                ref={importFilesRef}
                type="file"
                name="catalog_files"
                aria-label="Tệp JSON từ X"
                accept=".json,application/json"
                multiple
                hidden
                onChange={(e) => {
                  const files = Array.from(e.currentTarget.files ?? []);
                  e.currentTarget.value = '';
                  xImports.enqueue(files);
                }}
              />
            </div>

            <label htmlFor={jsonInputId}>Dán nội dung file JSON xuất từ X</label>
            <textarea
              id={jsonInputId}
              name="raw_json"
              rows={3}
              className="yt-select"
              style={{ width: '100%', padding: '10px 12px', fontFamily: 'inherit', resize: 'vertical' }}
              placeholder="mediavault-x-catalog-*.json"
              value={catalogJsonText}
              onChange={(e) => setCatalogJsonText(e.target.value)}
            />

            <div className="mv-form-footer" style={{ justifyContent: 'space-between', marginTop: 'auto' }}>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '0.82rem', cursor: 'pointer' }}>
                <Switch
                  size="small"
                  name="group_multi_photos_as_comic"
                  checked={groupMultiPhotos}
                  onChange={(e) => void handleToggleGroupComics(e.target.checked)}
                />
                <span>Gộp bài nhiều ảnh thành Truyện</span>
              </label>
              <Button
                type="submit"
                variant="contained"
                size="small"
                disabled={!catalogJsonText.trim()}
              >
                Nhập JSON vào kho
              </Button>
            </div>
          </form>
        </div>
      </section>

      {xImports.entries.length > 0 && (
        <section className="yt-admin-card" aria-labelledby={queueHeadingId}>
          <h3 id={queueHeadingId} className="mv-page-heading">Hàng chờ nhập JSON từ X</h3>
          <div className="mv-queue-list">
            {xImports.entries.map((entry) => (
              <div className="mv-queue-card" key={entry.id}>
                <strong style={{ overflowWrap: 'anywhere' }}>{entry.name}</strong>
                <div role="status">
                  {entry.status === 'queued' && 'Đang chờ nhập'}
                  {entry.status === 'running' && 'Đang nhập JSON…'}
                  {entry.error && `Lỗi: ${entry.error}`}
                  {entry.result && (
                    `Đã thêm ${entry.result.imported} mục mới vào kho SQLite${entry.result.skipped > 0 ? ` (bỏ qua ${entry.result.skipped} mục trùng)` : ''}.`
                  )}
                </div>
                {entry.status !== 'running' && (
                  <div className="mv-card-actions">
                    {entry.status === 'error' && (
                      <button type="button" className="yt-chip" onClick={() => xImports.retry(entry.id)}>Thử lại</button>
                    )}
                    <button type="button" className="yt-chip" onClick={() => xImports.remove(entry.id)}>
                      {entry.status === 'queued' ? 'Bỏ khỏi hàng chờ' : 'Ẩn khỏi danh sách'}
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      <XCatalogViewer
        open={catalogOpen}
        onClose={() => setCatalogOpen(false)}
        refreshSignal={catalogRefresh + xImports.revision}
        onActionQueued={(msg) => {
          setNotice(msg ? `${msg} Theo dõi chi tiết ở khung tiến độ bên trên hoặc tab Tác vụ.` : null);
          void load();
        }}
      />

      {!loading && statusData && statusData.jobs.length > 0 && (
        <section className="yt-admin-card" style={{ display: 'grid', gap: '10px' }}>
          <div className="mv-card-header" style={{ alignItems: 'center' }}>
            <strong>Lịch sử tác vụ tải X ({statusData.jobs.length})</strong>
            <button type="button" className="yt-chip" onClick={() => void load()}>
              <RefreshCw size={13} aria-hidden="true" /> <span>Cập nhật</span>
            </button>
          </div>
          <div className="mv-queue-list">
            {statusData.jobs.slice(0, 6).map((j) => {
              const done = j.imported_items + j.skipped_items + j.failed_items;
              return (
                <div key={j.id} className="mv-queue-card">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                    <span style={{ fontWeight: 700, fontSize: '0.88rem' }}>{labelForXSource(j.source)}</span>
                    <span className={`mv-status-badge is-${j.status}`}>{labelForXStatus(j.status)}</span>
                  </div>
                  <div className="tabular" style={{ fontSize: '0.81rem', color: 'var(--text-secondary)', display: 'flex', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
                    <span>
                      {j.total_items > 0 ? `${done}/${j.total_items} mục · ` : ''}+{j.imported_items} đã tải
                      {j.skipped_items > 0 ? ` · ${j.skipped_items} bỏ qua` : ''}
                      {j.failed_items > 0 ? ` · ${j.failed_items} lỗi` : ''}
                      {j.error_message ? ` — ${j.error_message}` : j.current_item ? ` (${j.current_item})` : ''}
                    </span>
                    {(j.status === 'queued' || j.status === 'running') && (
                      <button type="button" className="yt-chip" onClick={() => void api.cancelXJob(j.id).then(load)}>
                        Hủy
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
