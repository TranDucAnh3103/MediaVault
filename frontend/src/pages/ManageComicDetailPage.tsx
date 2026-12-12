import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Button, TextField } from '@mui/material';
import { ArrowLeft, BookOpen, Heart, Layers, Play, Square, Trash2 } from 'lucide-react';
import { ApiError, OfflineError, api, resolveApiUrl } from '../api/client';
import type { ComicItem, ComicPage } from '../api/types';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { ManageListSkeleton } from '../components/PageMotion';
import { StatePanel } from '../components/StatePanel';
import { formatBytes } from '../utils/format';

const MANAGE_COMIC_PAGE_BATCH = 10;

type PendingDelete =
  | { kind: 'comic' }
  | { kind: 'page'; pageNumber: number };

function mergePagesOrdered(existing: ComicPage[], incoming: ComicPage[]): ComicPage[] {
  if (incoming.length === 0) return existing;
  const map = new Map<number, ComicPage>();
  for (const p of existing) map.set(p.page_number, p);
  for (const p of incoming) map.set(p.page_number, p);
  return Array.from(map.values()).sort((a, b) => a.page_number - b.page_number);
}

export function ManageComicDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();

  const [comic, setComic] = useState<ComicItem | null>(null);
  const [pages, setPages] = useState<ComicPage[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadingAll, setLoadingAll] = useState(false);
  const [error, setError] = useState<{ offline: boolean; message: string } | null>(null);

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null);
  const [deleting, setDeleting] = useState(false);

  const stopLoadAllRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      stopLoadAllRef.current = true;
    };
  }, []);

  const loadInitial = useCallback(async () => {
    if (!id) return;
    stopLoadAllRef.current = true;
    setLoadingAll(false);
    setLoading(true);
    setError(null);
    try {
      const detail = await api.getComic(id, { offset: 0, limit: MANAGE_COMIC_PAGE_BATCH });
      if (!mountedRef.current) return;
      setComic(detail);
      setPages(detail.pages || []);
      setTitle(detail.title);
      setDescription(detail.description || '');
    } catch (err) {
      if (!mountedRef.current) return;
      if (err instanceof OfflineError) {
        setError({ offline: true, message: err.message });
      } else if (err instanceof ApiError) {
        setError({ offline: false, message: err.message });
      } else {
        setError({ offline: false, message: 'Không tải được chi tiết truyện.' });
      }
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void loadInitial();
  }, [loadInitial]);

  const totalPages = Math.max(comic?.page_count || 0, pages.length);
  const hasMorePages = pages.length < totalPages;

  async function handleLoadNext10() {
    if (!comic || loadingMore || loadingAll || !hasMorePages) return;
    setLoadingMore(true);
    setNotice(null);
    try {
      const win = await api.listComicPages(comic.id, pages.length, MANAGE_COMIC_PAGE_BATCH);
      if (!mountedRef.current) return;
      setPages((prev) => mergePagesOrdered(prev, win.pages || []));
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof ApiError ? err.message : 'Không tải thêm được trang ảnh.',
      });
    } finally {
      if (mountedRef.current) setLoadingMore(false);
    }
  }

  async function handleLoadAllSequential() {
    if (!comic || loadingMore || loadingAll || !hasMorePages) return;
    stopLoadAllRef.current = false;
    setLoadingAll(true);
    setNotice(null);
    try {
      let current = pages;
      while (
        mountedRef.current &&
        !stopLoadAllRef.current &&
        current.length < Math.max(comic.page_count || 0, current.length)
      ) {
        const win = await api.listComicPages(comic.id, current.length, MANAGE_COMIC_PAGE_BATCH);
        const batch = win.pages || [];
        if (batch.length === 0) break;
        current = mergePagesOrdered(current, batch);
        if (!mountedRef.current) break;
        setPages(current);
        if (!win.has_more) break;
        // Brief pause between 10-page batches to keep server CPU/HDD/network usage smooth.
        await new Promise((resolve) => window.setTimeout(resolve, 80));
      }
    } catch (err) {
      if (mountedRef.current) {
        setNotice({
          kind: 'error',
          text: err instanceof ApiError ? err.message : 'Bị gián đoạn khi tải các trang tiếp theo.',
        });
      }
    } finally {
      if (mountedRef.current) {
        setLoadingAll(false);
      }
    }
  }

  async function handleSaveMeta(e: React.FormEvent) {
    e.preventDefault();
    if (!comic || !title.trim()) return;
    setSaving(true);
    setNotice(null);
    try {
      const updated = await api.patchComic(comic.id, {
        title: title.trim(),
        description,
      });
      setComic(updated);
      setTitle(updated.title);
      setDescription(updated.description || '');
      setNotice({ kind: 'success', text: 'Đã cập nhật thông tin bộ truyện.' });
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof ApiError ? err.message : 'Không lưu được thông tin bộ truyện.',
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleFavorite() {
    if (!comic) return;
    try {
      const updated = await api.patchComic(comic.id, { is_favorite: !comic.is_favorite });
      setComic(updated);
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof ApiError ? err.message : 'Không cập nhật được yêu thích.',
      });
    }
  }

  async function handleSetCover(pageNumber: number) {
    if (!comic) return;
    try {
      const updated = await api.patchComic(comic.id, { cover_page_index: pageNumber });
      setComic(updated);
      setNotice({ kind: 'success', text: `Đã đặt trang #${pageNumber} làm ảnh bìa.` });
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof ApiError ? err.message : 'Không đổi được ảnh bìa.',
      });
    }
  }

  async function handleConfirmDelete() {
    if (!comic || !pendingDelete) return;
    setDeleting(true);
    try {
      if (pendingDelete.kind === 'comic') {
        await api.deleteComic(comic.id);
        navigate('/manage?tab=comics', { replace: true });
        return;
      }
      await api.deleteComicPage(comic.id, pendingDelete.pageNumber);
      const removedPage = pendingDelete.pageNumber;
      const summary = await api.getComic(comic.id, {
        offset: 0,
        limit: Math.max(MANAGE_COMIC_PAGE_BATCH, pages.length - 1),
      });
      setComic(summary);
      if (summary.pages) {
        setPages(summary.pages);
      } else {
        setPages((prev) => prev.filter((p) => p.page_number !== removedPage));
      }
      setNotice({ kind: 'success', text: `Đã xóa trang #${removedPage}.` });
      setPendingDelete(null);
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof ApiError ? err.message : 'Thao tác xóa thất bại.',
      });
      setPendingDelete(null);
    } finally {
      setDeleting(false);
    }
  }

  if (loading) {
    return <ManageListSkeleton kind="comic" label="Đang tải chi tiết bộ truyện" />;
  }

  if (error) {
    return (
      <div>
        <StatePanel
          kind={error.offline ? 'offline' : 'error'}
          title={error.offline ? 'Mất kết nối' : 'Không tải được bộ truyện'}
          message={error.message}
          onRetry={() => void loadInitial()}
        />
        <div style={{ marginTop: 14 }}>
          <Link to="/manage?tab=comics" className="yt-chip">
            <ArrowLeft size={15} aria-hidden="true" />
            <span>Quay lại Quản lý</span>
          </Link>
        </div>
      </div>
    );
  }

  if (!comic) return null;

  return (
    <div className="yt-stack">
      <header className="yt-page-header" style={{ flexWrap: 'wrap', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <Link to="/manage?tab=comics" className="yt-chip">
            <ArrowLeft size={15} aria-hidden="true" />
            <span>Quay lại Quản lý</span>
          </Link>
          <h1 className="yt-page-title" style={{ margin: 0 }}>
            Chi tiết chỉnh sửa truyện
          </h1>
        </div>

        <div className="yt-scroll-row" style={{ width: 'auto' }}>
          <button
            type="button"
            className={`yt-chip ${comic.is_favorite ? 'is-active' : ''}`}
            aria-pressed={comic.is_favorite}
            onClick={() => void handleToggleFavorite()}
          >
            <Heart size={15} fill={comic.is_favorite ? 'currentColor' : 'none'} aria-hidden="true" />
            <span>{comic.is_favorite ? 'Đã thích' : 'Yêu thích'}</span>
          </button>

          <Link to={`/comics/${comic.id}`} className="yt-chip">
            <BookOpen size={15} aria-hidden="true" />
            <span>Đọc truyện</span>
          </Link>

          <button
            type="button"
            className="yt-chip yt-chip--danger"
            onClick={() => setPendingDelete({ kind: 'comic' })}
          >
            <Trash2 size={15} aria-hidden="true" />
            <span>Xóa truyện</span>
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

      <section className="yt-panel" aria-label="Chỉnh sửa thông tin bộ truyện">
        <div style={{ marginBottom: 14 }}>
          <h2 style={{ margin: 0, fontSize: '1.05rem', overflowWrap: 'anywhere' }}>
            {comic.title}
          </h2>
          <p className="yt-muted tabular" style={{ margin: '4px 0 0', fontSize: '0.84rem' }}>
            Thư mục lưu trữ riêng: <code>comics/{comic.storage_dir}</code> · {totalPages} trang ·{' '}
            {formatBytes(comic.size_bytes)}
          </p>
        </div>

        <form onSubmit={handleSaveMeta} className="yt-stack">
          <TextField
            label="Tên bộ truyện"
            size="small"
            fullWidth
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
          <TextField
            label="Ghi chú / Tóm tắt"
            size="small"
            fullWidth
            multiline
            minRows={2}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
          <div className="yt-flex-row">
            <Button type="submit" variant="contained" size="small" disabled={saving}>
              {saving ? 'Đang lưu...' : 'Lưu thông tin'}
            </Button>
          </div>
        </form>
      </section>

      <section className="yt-panel" aria-label="Quản lý ảnh trang truyện">
        <div className="yt-section-header" style={{ flexWrap: 'wrap', gap: 10, marginBottom: 12 }}>
          <div>
            <h2 style={{ margin: 0, fontSize: '0.98rem', fontWeight: 600 }}>
              Quản lý từng trang ảnh
            </h2>
            <p className="yt-muted tabular" style={{ margin: '2px 0 0', fontSize: '0.82rem' }}>
              Đang hiển thị {pages.length}/{totalPages} ảnh (tải theo từng đợt {MANAGE_COMIC_PAGE_BATCH} ảnh để tránh quá tải máy chủ)
            </p>
          </div>

          {hasMorePages && (
            <div className="yt-scroll-row" style={{ width: 'auto' }}>
              <Button
                type="button"
                size="small"
                variant="outlined"
                disabled={loadingMore || loadingAll}
                onClick={() => void handleLoadNext10()}
                startIcon={<Layers size={14} aria-hidden="true" />}
              >
                {loadingMore ? 'Đang tải 10 ảnh...' : 'Xem thêm 10 ảnh'}
              </Button>

              {loadingAll ? (
                <Button
                  type="button"
                  size="small"
                  variant="contained"
                  color="warning"
                  onClick={() => {
                    stopLoadAllRef.current = true;
                  }}
                  startIcon={<Square size={14} aria-hidden="true" />}
                >
                  Dừng tải ({pages.length}/{totalPages})
                </Button>
              ) : (
                <Button
                  type="button"
                  size="small"
                  variant="contained"
                  color="primary"
                  disabled={loadingMore}
                  onClick={() => void handleLoadAllSequential()}
                  startIcon={<Play size={14} aria-hidden="true" />}
                >
                  Xem tất cả (10 ảnh/lần)
                </Button>
              )}
            </div>
          )}
        </div>

        {pages.length === 0 ? (
          <p className="yt-muted">Chưa có trang ảnh nào trong bộ truyện này.</p>
        ) : (
          <div className="yt-manage-pages-grid">
            {pages.map((p) => {
              const isCover = p.page_number === comic.cover_page_index;
              return (
                <div
                  key={p.id}
                  className={`yt-manage-page-card ${isCover ? 'yt-manage-page-card--cover' : ''}`}
                >
                  <div className="yt-manage-page-thumb">
                    <img src={resolveApiUrl(p.url)} alt={`Trang ${p.page_number}`} loading="lazy" decoding="async" />
                    <span className="yt-manage-page-badge tabular">#{p.page_number}</span>
                  </div>
                  <div className="yt-manage-page-foot">
                    <button
                      type="button"
                      className={`yt-chip ${isCover ? 'is-active' : ''}`}
                      style={{ minHeight: 36, padding: '0 10px', fontSize: '0.78rem' }}
                      disabled={isCover}
                      onClick={() => void handleSetCover(p.page_number)}
                    >
                      {isCover ? 'Ảnh bìa' : 'Đặt bìa'}
                    </button>
                    <button
                      type="button"
                      className="yt-chip yt-chip--danger"
                      style={{ minHeight: 36, minWidth: 36, padding: '0 8px', fontSize: '0.78rem', justifyContent: 'center' }}
                      aria-label={`Xóa trang ${p.page_number}`}
                      onClick={() => setPendingDelete({ kind: 'page', pageNumber: p.page_number })}
                    >
                      <Trash2 size={14} aria-hidden="true" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <ConfirmDialog
        open={Boolean(pendingDelete)}
        title={pendingDelete?.kind === 'comic' ? 'Xóa toàn bộ bộ truyện?' : `Xóa trang #${pendingDelete?.kind === 'page' ? pendingDelete.pageNumber : ''}?`}
        description={
          pendingDelete?.kind === 'comic'
            ? `Bộ truyện "${comic.title}" (${totalPages} ảnh) sẽ bị xóa vĩnh viễn khỏi thư mục truyện.`
            : 'Trang ảnh này sẽ bị xóa vĩnh viễn khỏi ổ đĩa.'
        }
        confirmLabel={deleting ? 'Đang xóa...' : 'Xác nhận xóa'}
        destructive
        onCancel={() => {
          if (!deleting) setPendingDelete(null);
        }}
        onConfirm={() => void handleConfirmDelete()}
      />
    </div>
  );
}
