import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AnimatePresence, motion } from 'motion/react';
import { Button, Checkbox, FormControlLabel, IconButton, TextField } from '@mui/material';
import { ListVideo, Pin, Plus, Trash2 } from 'lucide-react';
import { ApiError, OfflineError, api } from '../api/client';
import type { Collection } from '../api/types';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { CardGridSkeleton } from '../components/PageMotion';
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
        setError({ offline: true, message: 'Không thể tải danh sách phát khi đang ngoại tuyến.' });
      } else if (err instanceof ApiError) {
        setError({ offline: false, message: err.message });
      } else {
        setError({ offline: false, message: 'Không thể tải danh sách phát.' });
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
      <header className="yt-page-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <ListVideo size={24} aria-hidden="true" />
          <h1 className="yt-page-title">Danh sách phát</h1>
        </div>
        <Button
          type="button"
          size="small"
          onClick={() => setShowForm((s) => !s)}
          startIcon={<Plus size={16} aria-hidden="true" />}
        >
          {showForm ? 'Ẩn biểu mẫu' : 'Tạo danh sách mới'}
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
            <form
              className="yt-panel"
              onSubmit={(e) => void handleCreate(e)}
              style={{
                marginBottom: '22px',
                display: 'grid',
                gap: '14px',
                gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
                alignItems: 'end',
              }}
            >
              <div className="field">
                <label className="field-label" htmlFor="col-name">
                  Tên danh sách phát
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
                label="Ghim ở thanh bên"
                style={{ minHeight: '42px', marginLeft: 0 }}
              />
              <Button
                type="submit"
                variant="contained"
                color="primary"
                disabled={creating}
                startIcon={<Plus size={17} aria-hidden="true" />}
              >
                Tạo danh sách phát
              </Button>
            </form>
          </motion.div>
        )}
      </AnimatePresence>

      {loading && <CardGridSkeleton count={4} label="Đang tải danh sách phát" />}
      {!loading && error && (
        <StatePanel
          kind={error.offline ? 'offline' : 'error'}
          title={error.offline ? 'Ngoại tuyến' : 'Không thể tải danh sách phát'}
          message={error.message}
          onRetry={() => void load()}
        />
      )}
      {!loading && !error && items.length === 0 && (
        <StatePanel kind="empty" title="Chưa có danh sách phát nào" message="Tạo danh sách phát ở trên để gom nhóm video." />
      )}
      {!loading && !error && items.length > 0 && (
        <div className="yt-grid">
          {items.map((col) => (
            <article
              key={col.id}
              className="yt-panel"
              style={{ display: 'flex', flexDirection: 'column', gap: '14px', justifyContent: 'space-between' }}
            >
              <div>
                <h2 style={{ margin: '0 0 6px', fontSize: '1.05rem' }}>{col.name}</h2>
                {col.description && (
                  <p style={{ margin: '0 0 8px', color: 'var(--text-secondary)', fontSize: '0.88rem' }}>
                    {col.description}
                  </p>
                )}
                <span className="tabular" style={{ fontSize: '0.84rem', color: 'var(--text-secondary)' }}>
                  {col.item_count ?? 0} video
                </span>
              </div>

              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
                <Button component={Link} to={`/library?collection_id=${encodeURIComponent(col.id)}`} size="small" variant="contained" color="primary">
                  Mở danh sách
                </Button>
                <Button
                  type="button"
                  size="small"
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
                    color: 'var(--danger)',
                    width: '44px',
                    height: '44px',
                  }}
                >
                  <Trash2 size={16} aria-hidden="true" />
                </IconButton>
              </div>
            </article>
          ))}
        </div>
      )}

      <ConfirmDialog
        open={pendingDelete !== null}
        title="Xóa danh sách phát?"
        description={`Danh sách phát "${pendingDelete?.name ?? ''}" sẽ bị xóa. Các video bên trong vẫn được giữ nguyên trong thư viện.`}
        confirmLabel="Xóa danh sách"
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
