import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Button, Checkbox, Chip, TextField } from '@mui/material';
import {
  ArrowLeft,
  CheckCircle2,
  ExternalLink,
  Film,
  FolderPlus,
  Heart,
  Trash2,
} from 'lucide-react';
import { ApiError, OfflineError, api, resolveApiUrl } from '../api/client';
import type { Collection, MediaItem, Tag } from '../api/types';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { ManageListSkeleton } from '../components/PageMotion';
import { StatePanel } from '../components/StatePanel';
import { formatBytes, formatDuration, isImeComposing } from '../utils/format';
import { formatCompactDate, formatResolutionLabel, isPortraitMedia } from '../utils/mediaAspect';

export function ManageVideoDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();

  const [item, setItem] = useState<MediaItem | null>(null);
  const [collections, setCollections] = useState<Collection[]>([]);
  const [tags, setTags] = useState<Tag[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ offline: boolean; message: string } | null>(null);

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [saving, setSaving] = useState(false);
  const [newTagName, setNewTagName] = useState('');
  const [notice, setNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const loadAll = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    setError(null);
    try {
      const [mediaRes, colsRes, tagsRes] = await Promise.all([
        api.getMedia(id),
        api.listCollections().catch(() => ({ items: [] as Collection[] })),
        api.listTags().catch(() => ({ items: [] as Tag[] })),
      ]);
      setItem(mediaRes);
      setTitle(mediaRes.title);
      setDescription(mediaRes.description || '');
      setCollections(colsRes.items || []);
      setTags(tagsRes.items || []);
    } catch (err) {
      if (err instanceof OfflineError) {
        setError({ offline: true, message: err.message });
      } else if (err instanceof ApiError) {
        setError({ offline: false, message: err.message });
      } else {
        setError({ offline: false, message: 'Không thể tải chi tiết video.' });
      }
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  async function handleSaveMeta(e: React.FormEvent) {
    e.preventDefault();
    if (!item || !title.trim()) return;
    setSaving(true);
    setNotice(null);
    try {
      const updated = await api.patchMedia(item.id, {
        title: title.trim(),
        description,
      });
      setItem(updated);
      setTitle(updated.title);
      setDescription(updated.description || '');
      setNotice({ kind: 'success', text: 'Đã lưu thông tin video.' });
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof ApiError ? err.message : 'Không lưu được thông tin video.',
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleFavorite() {
    if (!item) return;
    try {
      const updated = await api.patchMedia(item.id, { is_favorite: !item.is_favorite });
      setItem(updated);
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof ApiError ? err.message : 'Không cập nhật được yêu thích.',
      });
    }
  }

  async function handleToggleCollection(colId: string, assigned: boolean) {
    if (!item) return;
    try {
      if (assigned) {
        await api.removeCollectionItem(colId, item.id);
      } else {
        await api.addCollectionItem(colId, item.id);
      }
      const refreshed = await api.getMedia(item.id);
      setItem(refreshed);
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof ApiError ? err.message : 'Không cập nhật được danh sách phát.',
      });
    }
  }

  async function handleToggleTag(tagId: string, assigned: boolean) {
    if (!item) return;
    try {
      if (assigned) {
        await api.removeMediaTag(item.id, tagId);
      } else {
        await api.addMediaTag(item.id, tagId);
      }
      const refreshed = await api.getMedia(item.id);
      setItem(refreshed);
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof ApiError ? err.message : 'Không cập nhật được thẻ.',
      });
    }
  }

  async function handleCreateAndAttachTag() {
    const trimmed = newTagName.trim();
    if (!item || !trimmed) return;
    try {
      const created = await api.createTag(trimmed);
      await api.addMediaTag(item.id, created.id);
      setNewTagName('');
      const [tagRes, refreshed] = await Promise.all([api.listTags(), api.getMedia(item.id)]);
      setTags(tagRes.items || []);
      setItem(refreshed);
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof ApiError ? err.message : 'Không thể tạo thẻ mới.',
      });
    }
  }

  async function handleConfirmDelete() {
    if (!item) return;
    setDeleting(true);
    try {
      await api.deleteMedia(item.id);
      navigate('/manage?tab=videos', { replace: true });
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof ApiError ? err.message : 'Không xóa được video.',
      });
      setDeleting(false);
      setConfirmDeleteOpen(false);
    }
  }

  if (loading) {
    return <ManageListSkeleton kind="video" label="Đang tải chi tiết video" />;
  }

  if (error) {
    return (
      <div>
        <StatePanel
          kind={error.offline ? 'offline' : 'error'}
          title={error.offline ? 'Mất kết nối' : 'Không tải được video'}
          message={error.message}
          onRetry={() => void loadAll()}
        />
        <div style={{ marginTop: 14 }}>
          <Link to="/manage?tab=videos" className="yt-chip">
            <ArrowLeft size={15} aria-hidden="true" />
            <span>Quay lại Quản lý</span>
          </Link>
        </div>
      </div>
    );
  }

  if (!item) return null;

  const portrait = isPortraitMedia(item);
  const resLabel = formatResolutionLabel(item.width, item.height);
  const posterUrl = item.poster_url ? resolveApiUrl(item.poster_url) : '';

  return (
    <div className="yt-stack">
      <header className="yt-page-header" style={{ flexWrap: 'wrap', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <Link to="/manage?tab=videos" className="yt-chip">
            <ArrowLeft size={15} aria-hidden="true" />
            <span>Quay lại Quản lý</span>
          </Link>
          <h1 className="yt-page-title" style={{ margin: 0 }}>
            Chi tiết chỉnh sửa video
          </h1>
        </div>

        <div className="yt-scroll-row" style={{ width: 'auto' }}>
          <button
            type="button"
            className={`yt-chip ${item.is_favorite ? 'is-active' : ''}`}
            aria-pressed={item.is_favorite}
            onClick={() => void handleToggleFavorite()}
          >
            <Heart size={15} fill={item.is_favorite ? 'currentColor' : 'none'} aria-hidden="true" />
            <span>{item.is_favorite ? 'Đã thích' : 'Yêu thích'}</span>
          </button>

          <Link to={portrait ? `/shorts/${item.id}` : `/watch/${item.id}`} className="yt-chip">
            <ExternalLink size={15} aria-hidden="true" />
            <span>Mở trình phát</span>
          </Link>

          <button
            type="button"
            className="yt-chip yt-chip--danger"
            onClick={() => setConfirmDeleteOpen(true)}
          >
            <Trash2 size={15} aria-hidden="true" />
            <span>Xóa video</span>
          </button>
        </div>
      </header>

      {notice && (
        <div
          className={`yt-banner ${notice.kind === 'error' ? 'yt-banner--warning' : ''}`}
          role="status"
          style={{ margin: 0 }}
        >
          <span>{notice.text}</span>
        </div>
      )}

      <section className="yt-panel" aria-label="Chỉnh sửa thông tin video">
        <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', marginBottom: 18, alignItems: 'center' }}>
          <div className="yt-manage-thumb" style={{ width: 140, height: 80, flexShrink: 0 }}>
            {posterUrl ? (
              <img src={posterUrl} alt={item.title} loading="lazy" />
            ) : (
              <Film size={24} className="yt-muted" aria-hidden="true" />
            )}
          </div>
          <div style={{ minWidth: 0, flex: '1 1 220px' }}>
            <h2 style={{ margin: '0 0 6px', fontSize: '1.05rem', overflowWrap: 'anywhere' }}>
              {item.title}
            </h2>
            <div className="yt-manage-meta">
              <span>{portrait ? 'Shorts 9:16' : 'Video 16:9'}</span>
              {resLabel && <span>{resLabel}</span>}
              <span className="tabular">{formatDuration(item.duration_ms)}</span>
              <span className="tabular">{formatBytes(item.size_bytes)}</span>
              <span>{formatCompactDate(item.created_at)}</span>
            </div>
            {item.original_filename && (
              <p className="yt-muted" style={{ margin: '4px 0 0', fontSize: '0.8rem' }}>
                Tệp gốc: <code>{item.original_filename}</code>
              </p>
            )}
          </div>
        </div>

        <form onSubmit={handleSaveMeta} className="yt-stack">
          <TextField
            label="Tiêu đề video"
            size="small"
            fullWidth
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
          <TextField
            label="Mô tả / Ghi chú"
            size="small"
            fullWidth
            multiline
            minRows={3}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
          <div className="yt-flex-row">
            <Button type="submit" variant="contained" size="small" disabled={saving}>
              {saving ? 'Đang lưu...' : 'Lưu thay đổi'}
            </Button>
          </div>
        </form>

        <div className="yt-manage-editor-grid" style={{ marginTop: 20 }}>
          <div>
            <h3 style={{ margin: '0 0 8px', fontSize: '0.92rem', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}>
              <FolderPlus size={15} aria-hidden="true" />
              <span>Danh sách phát / Bộ sưu tập</span>
            </h3>
            {collections.length === 0 ? (
              <p className="yt-muted" style={{ fontSize: '0.84rem' }}>
                Chưa có danh sách phát nào.
              </p>
            ) : (
              <div className="yt-stack" style={{ gap: 2 }}>
                {collections.map((col) => {
                  const assigned = Boolean(item.collections?.some((c) => c.id === col.id));
                  return (
                    <label key={col.id} className="yt-check-target" style={{ fontSize: '0.88rem' }}>
                      <Checkbox
                        size="small"
                        checked={assigned}
                        onChange={() => void handleToggleCollection(col.id, assigned)}
                      />
                      <span>{col.name}</span>
                    </label>
                  );
                })}
              </div>
            )}
          </div>

          <div>
            <h3 style={{ margin: '0 0 8px', fontSize: '0.92rem', fontWeight: 600 }}>Thẻ gắn kèm</h3>
            <div className="yt-flex-row" style={{ gap: 6, marginBottom: 10 }}>
              {tags.map((tag) => {
                const assigned = Boolean(item.tags?.some((t) => t.id === tag.id));
                return (
                  <Chip
                    key={tag.id}
                    label={tag.name}
                    size="small"
                    color={assigned ? 'primary' : 'default'}
                    variant={assigned ? 'filled' : 'outlined'}
                    icon={assigned ? <CheckCircle2 size={14} aria-hidden="true" /> : undefined}
                    onClick={() => void handleToggleTag(tag.id, assigned)}
                  />
                );
              })}
            </div>
            <div className="yt-flex-row">
              <TextField
                size="small"
                placeholder="Tạo thẻ mới..."
                value={newTagName}
                onChange={(e) => setNewTagName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !isImeComposing(e)) {
                    e.preventDefault();
                    void handleCreateAndAttachTag();
                  }
                }}
              />
              <Button type="button" variant="outlined" size="small" onClick={() => void handleCreateAndAttachTag()}>
                Thêm thẻ
              </Button>
            </div>
          </div>
        </div>
      </section>

      <ConfirmDialog
        open={confirmDeleteOpen}
        title="Xóa video khỏi MediaVault?"
        description={`Video "${item.title}" và mọi phiên bản phát sẽ bị xóa vĩnh viễn khỏi ổ đĩa.`}
        confirmLabel={deleting ? 'Đang xóa...' : 'Xóa video'}
        destructive
        onCancel={() => {
          if (!deleting) setConfirmDeleteOpen(false);
        }}
        onConfirm={() => void handleConfirmDelete()}
      />
    </div>
  );
}
