import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AnimatePresence, motion } from 'motion/react';
import { Button, Checkbox, FormControlLabel, IconButton, Paper, TextField } from '@mui/material';
import { FolderOpen, Pin, Plus, Trash2 } from 'lucide-react';
import { ApiError, OfflineError, api } from '../api/client';
import type { Collection } from '../api/types';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { StatePanel } from '../components/StatePanel';
import { PANEL_TRANSITION } from '../theme/motionTokens';
import { isImeComposing } from '../utils/format';

export function CollectionsPage() {
  const [items, setItems] = useState<Collection[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ offline: boolean; message: string } | null>(null);

  const [showForm, setShowForm] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 768 : true,
  );
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [pinned, setPinned] = useState(false);
  const [creating, setCreating] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<Collection | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listCollections();
      setItems(res.items || []);
    } catch (err) {
      if (err instanceof OfflineError) {
        setError({ offline: true, message: 'Không thể tải bộ sưu tập khi đang ngoại tuyến.' });
      } else if (err instanceof ApiError) {
        setError({ offline: false, message: err.message });
      } else {
        setError({ offline: false, message: 'Không thể tải danh sách bộ sưu tập.' });
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim() || creating) return;
    setCreating(true);
    try {
      await api.createCollection({ name: name.trim(), description: description.trim(), pinned });
      setName('');
      setDescription('');
      setPinned(false);
      await load();
    } finally {
      setCreating(false);
    }
  }

  return (
    <div>
      <header className="page-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
          <span className="chip" aria-hidden="true">
            <FolderOpen size={20} />
          </span>
          <h1 className="page-title">Bộ sưu tập</h1>
        </div>
        <Button
          type="button"
          size="small"
          onClick={() => setShowForm((s) => !s)}
          startIcon={<Plus size={16} aria-hidden="true" />}
        >
          {showForm ? 'Ẩn biểu mẫu' : 'Tạo bộ sưu tập'}
        </Button>
      </header>

      <AnimatePresence initial={false}>
        {showForm && (
          <motion.div
            key="col-create-form"
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={PANEL_TRANSITION}
          >
            <Paper
              component="form"
              className="card"
              onSubmit={(e) => void handleCreate(e)}
              style={{
                marginBottom: '24px',
                display: 'grid',
                gap: '16px',
                gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
                alignItems: 'end',
              }}
            >
              <div className="field">
                <label className="field-label" htmlFor="col-name">
                  Tên bộ sưu tập
                </label>
                <TextField
                  id="col-name"
                  size="small"
                  fullWidth
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && isImeComposing(e)) e.preventDefault();
                  }}
                  required
                />
              </div>
              <div className="field">
                <label className="field-label" htmlFor="col-desc">
                  Mô tả
                </label>
                <TextField
                  id="col-desc"
                  size="small"
                  fullWidth
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                />
              </div>
              <FormControlLabel
                control={<Checkbox checked={pinned} onChange={(e) => setPinned(e.target.checked)} />}
                label="Ghim ra Trang chủ"
                style={{ minHeight: '44px', marginLeft: 0 }}
              />
              <Button
                type="submit"
                variant="contained"
                color="primary"
                disabled={creating}
                startIcon={<Plus size={18} aria-hidden="true" />}
              >
                Tạo bộ sưu tập
              </Button>
            </Paper>
          </motion.div>
        )}
      </AnimatePresence>

      {loading && <StatePanel kind="loading" title="Đang tải bộ sưu tập" message="Đang đọc dữ liệu từ máy chủ..." />}
      {!loading && error && (
        <StatePanel
          kind={error.offline ? 'offline' : 'error'}
          title={error.offline ? 'Ngoại tuyến' : 'Không thể tải bộ sưu tập'}
          message={error.message}
          onRetry={() => void load()}
        />
      )}
      {!loading && !error && items.length === 0 && (
        <StatePanel kind="empty" title="Chưa có bộ sưu tập nào" message="Tạo bộ sưu tập ở trên để phân loại video." />
      )}
      {!loading && !error && items.length > 0 && (
        <div className="media-grid">
          {items.map((col, idx) => (
            <Paper
              key={col.id}
              component="article"
              className="card"
              style={{ display: 'flex', flexDirection: 'column', gap: '14px', justifyContent: 'space-between' }}
            >
              <div style={{ display: 'flex', gap: '12px', alignItems: 'flex-start' }}>
                <span className={idx % 2 === 0 ? 'chip chip--sm' : 'chip chip--sm chip--pink'} aria-hidden="true">
                  <FolderOpen size={16} />
                </span>
                <div>
                  <h2 style={{ margin: '0 0 4px', fontSize: '1.05rem' }}>{col.name}</h2>
                  {col.description && (
                    <p style={{ margin: '0 0 6px', color: 'var(--neu-text)', fontSize: '0.88rem' }}>
                      {col.description}
                    </p>
                  )}
                  <span className="tabular" style={{ fontSize: '0.85rem', color: 'var(--neu-muted)' }}>
                    {col.item_count ?? 0} video
                  </span>
                </div>
              </div>
              <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center' }}>
                <Button component={Link} to={`/library?collection_id=${encodeURIComponent(col.id)}`} size="small">
                  Mở
                </Button>
                <Button
                  type="button"
                  size="small"
                  variant={col.pinned ? 'contained' : 'text'}
                  color={col.pinned ? 'primary' : 'inherit'}
                  onClick={async () => {
                    await api.updateCollection(col.id, { pinned: !col.pinned });
                    void load();
                  }}
                  startIcon={<Pin size={14} aria-hidden="true" />}
                >
                  {col.pinned ? 'Đã ghim' : 'Ghim'}
                </Button>
                <IconButton
                  type="button"
                  size="small"
                  aria-label={`Xóa bộ sưu tập ${col.name}`}
                  onClick={() => setPendingDelete(col)}
                  sx={{
                    backgroundColor: 'var(--neu-base)',
                    color: 'var(--danger)',
                    boxShadow: 'var(--neu-shadow-btn)',
                    width: '40px',
                    height: '40px',
                    '&:active': { boxShadow: 'var(--neu-shadow-inset)' },
                  }}
                >
                  <Trash2 size={15} aria-hidden="true" />
                </IconButton>
              </div>
            </Paper>
          ))}
        </div>
      )}

      <ConfirmDialog
        open={pendingDelete !== null}
        title="Xóa bộ sưu tập?"
        description={`Bộ sưu tập "${pendingDelete?.name ?? ''}" sẽ bị xóa. Các video bên trong vẫn được giữ nguyên trong thư viện.`}
        confirmLabel="Xóa bộ sưu tập"
        destructive
        onCancel={() => setPendingDelete(null)}
        onConfirm={async () => {
          if (pendingDelete) {
            await api.deleteCollection(pendingDelete.id);
            setPendingDelete(null);
            void load();
          }
        }}
      />
    </div>
  );
}
