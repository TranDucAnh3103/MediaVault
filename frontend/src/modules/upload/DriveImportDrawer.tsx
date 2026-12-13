import React, { useCallback, useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Button, Drawer } from '@mui/material';
import { AlertCircle, CheckCircle2, CloudDownload, RefreshCw, X } from 'lucide-react';
import { ApiError, OfflineError, api } from '../../api/client';
import type { DriveImportBatch } from '../../api/types';
import { PANEL_TRANSITION } from '../../theme/motionTokens';
import { formatBytes } from '../../utils/format';

interface DriveImportDrawerProps {
  open: boolean;
  onClose: () => void;
}

function itemKindLabel(kind?: string): string {
  switch (kind) {
    case 'comic_page':
      return 'Trang truyện';
    case 'image':
      return 'Hình ảnh';
    default:
      return 'Video';
  }
}

export function DriveImportDrawer({ open, onClose }: DriveImportDrawerProps) {
  const [driveUrl, setDriveUrl] = useState('');
  const [driveApiKey, setDriveApiKey] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [batches, setBatches] = useState<DriveImportBatch[]>([]);
  const [loading, setLoading] = useState(false);

  const loadBatches = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.listDriveImports();
      setBatches(res.items || []);
    } catch {
      // Ignore transient poll errors
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    void loadBatches();
  }, [loadBatches, open]);

  useEffect(() => {
    if (!open) return;
    const hasActive = batches.some((b) => ['queued', 'listing', 'running'].includes(b.status));
    if (!hasActive) return;
    const timer = window.setInterval(() => {
      void loadBatches();
    }, 2500);
    return () => window.clearInterval(timer);
  }, [batches, loadBatches, open]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!driveUrl.trim() || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      await api.createDriveImport({
        folder_url: driveUrl.trim(),
        api_key: driveApiKey.trim() || undefined,
      });
      setDriveUrl('');
      await loadBatches();
    } catch (err) {
      if (err instanceof OfflineError) {
        setError('Đang ngoại tuyến, không thể tạo tác vụ Drive.');
      } else if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('Không thể bắt đầu nhập từ Google Drive.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Drawer
      anchor="right"
      open={open}
      onClose={onClose}
      slotProps={{
        paper: {
          sx: {
            width: { xs: '100%', sm: '460px' },
            backgroundColor: 'var(--bg-elevated)',
            color: 'var(--text-primary)',
            borderLeft: 'var(--border-ink)',
            padding: '20px',
          },
        },
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '14px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <CloudDownload size={20} style={{ color: 'var(--accent)' }} />
          <h2 className="mv-page-heading" style={{ margin: 0, fontSize: '1.15rem' }}>
            Nhập thông minh từ Google Drive
          </h2>
        </div>
        <button type="button" className="yt-btn" aria-label="Đóng bảng Google Drive" onClick={onClose}>
          <X size={16} />
        </button>
      </div>

      <p style={{ margin: '0 0 14px', fontSize: '0.86rem', color: 'var(--text-secondary)' }}>
        Dán liên kết thư mục hoặc tệp Google Drive công khai. Hệ thống tự nhận diện và phân loại Video, Thư mục truyện tranh và Hình ảnh.
      </p>

      <form onSubmit={(e) => void handleSubmit(e)} style={{ display: 'grid', gap: '10px', marginBottom: '18px' }}>
        <label style={{ display: 'grid', gap: '4px' }}>
          <span className="field-label">Liên kết Google Drive</span>
          <input
            type="url"
            required
            placeholder="https://drive.google.com/drive/folders/..."
            value={driveUrl}
            onChange={(e) => setDriveUrl(e.target.value)}
            className="yt-select"
            style={{ width: '100%' }}
          />
        </label>

        <label style={{ display: 'grid', gap: '4px' }}>
          <span className="field-label">Google API Key (tùy chọn cho thư mục lớn)</span>
          <input
            type="password"
            placeholder="AIza..."
            value={driveApiKey}
            onChange={(e) => setDriveApiKey(e.target.value)}
            className="yt-select"
            style={{ width: '100%' }}
          />
        </label>

        {error && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: 'var(--danger)', fontSize: '0.84rem', fontWeight: 600 }}>
            <AlertCircle size={15} />
            <span>{error}</span>
          </div>
        )}

        <Button type="submit" variant="contained" disabled={submitting || !driveUrl.trim()} startIcon={<CloudDownload size={16} />}>
          {submitting ? 'Đang khởi tạo...' : 'Tải & Phân loại tự động'}
        </Button>
      </form>

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '10px' }}>
        <strong style={{ fontSize: '0.9rem' }}>Tiến trình gần đây ({batches.length})</strong>
        <button type="button" className="yt-chip" onClick={() => void loadBatches()} disabled={loading}>
          <RefreshCw size={13} />
          <span>Làm mới</span>
        </button>
      </div>

      <div style={{ display: 'grid', gap: '10px', overflowY: 'auto' }}>
        <AnimatePresence>
          {batches.map((b) => (
            <motion.div
              key={b.id}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              transition={PANEL_TRANSITION}
              className="yt-admin-card"
              style={{ padding: '12px', display: 'grid', gap: '8px' }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                <span className="tabular" style={{ fontSize: '0.82rem', fontWeight: 700 }}>
                  {b.completed_files}/{b.total_files || '?'} tệp · {b.status}
                </span>
                <div style={{ display: 'flex', gap: '6px' }}>
                  {['queued', 'listing', 'running'].includes(b.status) && (
                    <button
                      type="button"
                      className="yt-chip"
                      onClick={() => void api.cancelDriveImport(b.id).then(loadBatches)}
                    >
                      Hủy
                    </button>
                  )}
                  {['failed', 'completed_with_errors', 'cancelled'].includes(b.status) && (
                    <button
                      type="button"
                      className="yt-chip"
                      onClick={() => void api.retryDriveImport(b.id).then(loadBatches)}
                    >
                      Thử lại
                    </button>
                  )}
                </div>
              </div>

              {b.current_file_name && (
                <span style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', wordBreak: 'break-all' }}>
                  Đang tải: {b.current_file_name} ({formatBytes(b.current_file_bytes)})
                </span>
              )}
              {b.error_message && (
                <span style={{ fontSize: '0.8rem', color: 'var(--danger)' }}>{b.error_message}</span>
              )}

              {b.items && b.items.length > 0 && (
                <div style={{ display: 'grid', gap: '4px', maxHeight: '140px', overflowY: 'auto' }}>
                  {b.items.map((it) => (
                    <div
                      key={it.id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        fontSize: '0.78rem',
                        gap: '6px',
                      }}
                    >
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {it.file_name}
                      </span>
                      <span className="yt-chip" style={{ fontSize: '0.7rem', padding: '2px 8px', minHeight: '22px' }}>
                        {itemKindLabel(it.item_kind)} · {it.status === 'completed' ? <CheckCircle2 size={11} /> : it.status}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </Drawer>
  );
}
