import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@mui/material';
import {
  CheckSquare,
  Download,
  ExternalLink,
  Film,
  Image as ImageIcon,
  Link2,
  Play,
  RefreshCw,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { ApiError, OfflineError, api, resolveApiUrl } from '../../api/client';
import type { XCatalogCounts, XCatalogItem } from '../../api/types';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { PaginationBar } from '../../components/PaginationBar';
import { formatDuration } from '../../utils/format';

interface XCatalogViewerProps {
  open: boolean;
  onClose?: () => void;
  refreshSignal?: number;
  onActionQueued?: (message: string) => void;
}

const STATUS_LABELS: Record<string, string> = {
  listed: 'Chưa tải',
  downloaded: 'Đã tải về kho',
  linked: 'Phát qua link',
  failed: 'Lỗi tải',
};

export function XCatalogViewer({ open, onClose, refreshSignal = 0, onActionQueued }: XCatalogViewerProps) {
  const [mediaType, setMediaType] = useState<'video' | 'photo'>('video');
  const [source, setSource] = useState<'all' | 'bookmarks' | 'likes' | 'import'>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'listed' | 'downloaded' | 'linked' | 'failed'>('all');
  const [longOnly, setLongOnly] = useState(false);
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(24);

  const [items, setItems] = useState<XCatalogItem[]>([]);
  const [counts, setCounts] = useState<XCatalogCounts>({
    total: 0,
    videos: 0,
    photos: 0,
    long_videos: 0,
    downloaded: 0,
    linked: 0,
  });
  const [totalItems, setTotalItems] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [selectedIds, setSelectedIds] = useState<Record<string, boolean>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [previewVideo, setPreviewVideo] = useState<XCatalogItem | null>(null);
  const [clearConfirmOpen, setClearConfirmOpen] = useState(false);

  const loadCatalog = useCallback(async () => {
    if (!open) return;
    setLoading(true);
    setError(null);
    try {
      const res = await api.listXCatalog({
        media_type: mediaType,
        source,
        status: statusFilter,
        long_only: mediaType === 'video' ? longOnly : false,
        q: query.trim() || undefined,
        page,
        limit,
      });
      setItems(res.items || []);
      if (res.counts) setCounts(res.counts);
      setTotalItems(res.total_items || 0);
      setTotalPages(Math.max(1, res.total_pages || 1));
    } catch (err) {
      if (err instanceof OfflineError) setError('Đang ngoại tuyến.');
      else if (err instanceof ApiError) setError(err.message);
      else setError('Không thể tải danh sách đã quét từ X.');
    } finally {
      setLoading(false);
    }
  }, [open, mediaType, source, statusFilter, longOnly, query, page, limit]);

  useEffect(() => {
    void loadCatalog();
  }, [loadCatalog, refreshSignal]);

  const selectedList = useMemo(
    () => Object.entries(selectedIds).filter(([, checked]) => checked).map(([id]) => id),
    [selectedIds],
  );

  const allOnPageSelected = useMemo(
    () => items.length > 0 && items.every((it) => selectedIds[it.id]),
    [items, selectedIds],
  );

  if (!open) return null;

  function toggleSelect(id: string) {
    setSelectedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  }

  function toggleSelectAllPage() {
    if (allOnPageSelected) {
      const next = { ...selectedIds };
      for (const it of items) delete next[it.id];
      setSelectedIds(next);
    } else {
      const next = { ...selectedIds };
      for (const it of items) next[it.id] = true;
      setSelectedIds(next);
    }
  }

  async function handleDownload(ids: string[], allListed = false) {
    setBusyId(allListed ? '__all__' : ids[0] || '__bulk__');
    setError(null);
    setNotice(null);
    try {
      await api.downloadXCatalogItems(
        allListed ? { all_listed: true, media_type: mediaType } : { ids },
      );
      const msg = allListed
        ? `Đã xếp hàng tải toàn bộ ${mediaType === 'video' ? 'video' : 'ảnh'} chưa tải về kho (qua CDN không dùng tài khoản X).`
        : `Đã xếp hàng tải ${ids.length} mục về kho.`;
      setNotice(msg);
      if (!allListed) setSelectedIds({});
      onActionQueued?.(msg);
      await loadCatalog();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không thể xếp hàng tải về.');
    } finally {
      setBusyId(null);
    }
  }

  async function handleLinkVideo(item: XCatalogItem) {
    setBusyId(item.id);
    setError(null);
    setNotice(null);
    try {
      const res = await api.linkXCatalogVideo(item.id);
      setNotice(`Đã lưu "${item.title}" vào thư viện phát qua link (0 MB ổ cứng).`);
      setItems((prev) =>
        prev.map((x) =>
          x.id === item.id ? { ...x, status: 'linked', local_target_id: res.media_id, local_target_type: res.watch_type } : x,
        ),
      );
      onActionQueued?.('Đã lưu video phát qua link vào thư viện.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không thể lưu video phát qua link.');
    } finally {
      setBusyId(null);
    }
  }

  async function handleDeleteOne(id: string) {
    setBusyId(id);
    try {
      await api.deleteXCatalogItem(id);
      await loadCatalog();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không thể xóa mục.');
    } finally {
      setBusyId(null);
    }
  }

  async function handleClearAll(resetSeen: boolean) {
    setClearConfirmOpen(false);
    setBusyId('__clear__');
    try {
      await api.clearXCatalog(resetSeen);
      setSelectedIds({});
      setNotice(resetSeen ? 'Đã xóa toàn bộ danh sách và lịch sử chống trùng.' : 'Đã xóa danh sách hiển thị (vẫn giữ chống trùng).');
      await loadCatalog();
      onActionQueued?.('Đã dọn danh sách X.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không thể xóa danh sách.');
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section className="yt-admin-card mv-x-catalog" aria-label="Danh sách ảnh và video đã quét từ X">
      <div className="mv-card-header">
        <div className="mv-card-header-copy">
          <h3 style={{ margin: '0 0 4px', fontSize: '1.08rem' }}>
            Danh sách Ảnh &amp; Video đã quét từ X (SQLite)
          </h3>
          <p style={{ margin: 0, fontSize: '0.84rem', color: 'var(--text-secondary)' }}>
            Tải hoặc phát trực tiếp qua CDN public — hoàn toàn không đi qua tài khoản X của bạn.
          </p>
        </div>
        <div className="mv-card-actions">
          <button type="button" className="yt-chip" onClick={() => void loadCatalog()}>
            <RefreshCw size={14} /> <span>Làm mới</span>
          </button>
          {onClose && (
            <button type="button" className="yt-chip" onClick={onClose}>
              <X size={14} /> <span>Thu gọn</span>
            </button>
          )}
        </div>
      </div>

      {/* Type Tabs */}
      <div className="yt-filter-row" role="tablist" aria-label="Phân loại nội dung X">
        <button
          type="button"
          role="tab"
          aria-selected={mediaType === 'video'}
          className={`yt-chip ${mediaType === 'video' ? 'active' : ''}`}
          onClick={() => {
            setMediaType('video');
            setPage(1);
            setSelectedIds({});
          }}
        >
          <Film size={14} />
          <span>Video ({counts.videos})</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mediaType === 'photo'}
          className={`yt-chip ${mediaType === 'photo' ? 'active' : ''}`}
          onClick={() => {
            setMediaType('photo');
            setLongOnly(false);
            setPage(1);
            setSelectedIds({});
          }}
        >
          <ImageIcon size={14} />
          <span>Hình ảnh ({counts.photos})</span>
        </button>
        {mediaType === 'video' && (
          <button
            type="button"
            className={`yt-chip ${longOnly ? 'active' : ''}`}
            onClick={() => {
              setLongOnly((v) => !v);
              setPage(1);
            }}
          >
            <span>Dài &gt; 1 giờ ({counts.long_videos})</span>
          </button>
        )}
      </div>

      {/* Filters & Search */}
      <div className="mv-x-filter-bar">
        <input
          type="search"
          className="yt-select"
          placeholder="Tìm theo tên, @handle, tweet ID..."
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setPage(1);
          }}
          style={{ flex: '1 1 200px', minWidth: 0 }}
        />
        <select
          aria-label="Lọc nguồn X"
          className="yt-select"
          value={source}
          onChange={(e) => {
            setSource(e.target.value as typeof source);
            setPage(1);
          }}
        >
          <option value="all">Mọi nguồn</option>
          <option value="bookmarks">Bookmarks (Đã lưu)</option>
          <option value="likes">Likes (Đã tim)</option>
          <option value="import">Import JSON</option>
        </select>
        <select
          aria-label="Lọc trạng thái"
          className="yt-select"
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value as typeof statusFilter);
            setPage(1);
          }}
        >
          <option value="all">Mọi trạng thái</option>
          <option value="listed">Chưa tải</option>
          <option value="downloaded">Đã tải về kho</option>
          <option value="linked">Đã lưu phát qua link</option>
          <option value="failed">Lỗi tải</option>
        </select>
      </div>

      {/* Bulk Toolbar */}
      <div className="mv-x-bulk-bar">
        <div className="yt-scroll-row" style={{ gap: '8px', flexWrap: 'wrap' }}>
          <button type="button" className="yt-chip" onClick={toggleSelectAllPage} disabled={items.length === 0}>
            {allOnPageSelected ? <CheckSquare size={14} /> : <Square size={14} />}
            <span>{allOnPageSelected ? 'Bỏ chọn trang này' : 'Chọn cả trang này'}</span>
          </button>
          <Button
            variant="contained"
            size="small"
            disabled={selectedList.length === 0 || busyId !== null}
            startIcon={<Download size={14} />}
            onClick={() => void handleDownload(selectedList)}
          >
            Tải đã chọn ({selectedList.length})
          </Button>
          <Button
            variant="outlined"
            size="small"
            disabled={totalItems === 0 || busyId !== null}
            startIcon={<Download size={14} />}
            onClick={() => void handleDownload([], true)}
          >
            Tải tất cả chưa tải
          </Button>
        </div>
        <button
          type="button"
          className="yt-chip"
          style={{ color: 'var(--danger)' }}
          disabled={counts.total === 0 || busyId !== null}
          onClick={() => setClearConfirmOpen(true)}
        >
          <Trash2 size={14} /> <span>Xóa danh sách</span>
        </button>
      </div>

      {error && <p style={{ margin: 0, color: 'var(--danger)', fontWeight: 700, fontSize: '0.86rem' }}>{error}</p>}
      {notice && <p style={{ margin: 0, color: 'var(--accent)', fontWeight: 700, fontSize: '0.86rem' }}>{notice}</p>}

      {loading ? (
        <div style={{ padding: '24px', textAlign: 'center', color: 'var(--text-secondary)' }}>
          Đang tải danh sách từ SQLite...
        </div>
      ) : items.length === 0 ? (
        <div style={{ padding: '24px', textAlign: 'center', color: 'var(--text-secondary)', fontSize: '0.9rem' }}>
          Chưa có {mediaType === 'video' ? 'video' : 'hình ảnh'} nào khớp bộ lọc. Hãy nhấn <strong>Quét đồng bộ ngay</strong> ở trên hoặc Import JSON.
        </div>
      ) : (
        <div className="mv-x-catalog-grid">
          {items.map((it) => {
            const checked = Boolean(selectedIds[it.id]);
            const thumbSrc = resolveApiUrl(`/api/v1/integrations/x/catalog/${it.id}/thumb`);
            const isVideo = it.media_type === 'video' || it.media_type === 'animated_gif';
            const watchHref =
              it.local_target_id && it.local_target_type === 'short'
                ? `/shorts/${it.local_target_id}`
                : it.local_target_id && it.local_target_type === 'comic'
                  ? `/comics/${it.local_target_id}`
                  : it.local_target_id && it.local_target_type === 'image'
                    ? `/images/${it.local_target_id}`
                    : it.local_target_id
                      ? `/watch/${it.local_target_id}`
                      : null;

            return (
              <article key={it.id} className={`mv-x-item-card ${checked ? 'is-selected' : ''}`}>
                <div className="mv-x-thumb-wrap">
                  <button
                    type="button"
                    className="mv-x-select-btn"
                    aria-label={checked ? `Bỏ chọn ${it.title}` : `Chọn ${it.title}`}
                    onClick={() => toggleSelect(it.id)}
                  >
                    {checked ? <CheckSquare size={16} /> : <Square size={16} />}
                  </button>
                  {it.thumbnail_url || !isVideo ? (
                    <img
                      src={thumbSrc}
                      alt={it.title}
                      loading="lazy"
                      decoding="async"
                      className="mv-x-thumb-img"
                    />
                  ) : (
                    <div className="mv-x-thumb-fallback">
                      <Film size={24} />
                    </div>
                  )}
                  {isVideo && it.duration_ms > 0 && (
                    <span className="poster-duration tabular">{formatDuration(it.duration_ms)}</span>
                  )}
                  <span className={`mv-x-source-badge mv-x-source-badge--${it.source}`}>
                    {it.source}
                  </span>
                </div>

                <div className="mv-x-item-body">
                  <h4 className="mv-x-item-title" title={it.title}>
                    {it.title || `X_${it.tweet_id}`}
                  </h4>
                  <div className="mv-x-item-meta">
                    <span>{it.author_handle ? `@${it.author_handle}` : `Tweet ${it.tweet_id}`}</span>
                    {it.width > 0 && it.height > 0 && (
                      <span className="tabular">{it.width}×{it.height}</span>
                    )}
                    <span className={`mv-x-status-pill is-${it.status}`}>
                      {STATUS_LABELS[it.status] || it.status}
                    </span>
                  </div>

                  {it.is_long_video && (
                    <div className="mv-x-long-badge">
                      Dài &gt; 1 giờ · Nên phát qua link để tiết kiệm ổ cứng
                    </div>
                  )}

                  {it.error_message && (
                    <p style={{ margin: 0, fontSize: '0.78rem', color: 'var(--danger)' }}>{it.error_message}</p>
                  )}

                  <div className="mv-x-item-actions">
                    {isVideo && (
                      <>
                        <button
                          type="button"
                          className="yt-chip"
                          onClick={() => setPreviewVideo(it)}
                        >
                          <Play size={13} /> <span>Phát qua link</span>
                        </button>
                        {it.status !== 'linked' ? (
                          <button
                            type="button"
                            className="yt-chip"
                            disabled={busyId === it.id}
                            onClick={() => void handleLinkVideo(it)}
                          >
                            <Link2 size={13} /> <span>Lưu link vào kho</span>
                          </button>
                        ) : null}
                      </>
                    )}
                    {it.status !== 'downloaded' && (
                      <button
                        type="button"
                        className="yt-chip"
                        disabled={busyId === it.id}
                        onClick={() => void handleDownload([it.id])}
                      >
                        <Download size={13} /> <span>Tải về</span>
                      </button>
                    )}
                    {watchHref && (
                      <Link to={watchHref} className="yt-chip">
                        <ExternalLink size={13} /> <span>Mở trong kho</span>
                      </Link>
                    )}
                    <button
                      type="button"
                      className="yt-chip"
                      aria-label={`Xóa ${it.title}`}
                      disabled={busyId === it.id}
                      onClick={() => void handleDeleteOne(it.id)}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {totalItems > 0 && (
        <PaginationBar
          page={page}
          totalPages={totalPages}
          totalItems={totalItems}
          limit={limit}
          pageSizeOptions={[12, 24, 48]}
          itemLabel={mediaType === 'video' ? 'video X' : 'ảnh X'}
          onPageChange={(next) => setPage(next)}
          onLimitChange={(nextLim) => {
            setLimit(nextLim);
            setPage(1);
          }}
        />
      )}

      {/* Inline Link-Stream Video Preview Modal (zero X cookies) */}
      {previewVideo && (
        <div
          className="mv-x-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={`Phát qua link: ${previewVideo.title}`}
          onClick={() => setPreviewVideo(null)}
        >
          <div className="mv-x-modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="mv-card-header" style={{ alignItems: 'center' }}>
              <strong style={{ fontSize: '0.96rem', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {previewVideo.title}
              </strong>
              <button type="button" className="yt-chip" onClick={() => setPreviewVideo(null)}>
                <X size={15} /> <span>Đóng</span>
              </button>
            </div>
            <video
              controls
              autoPlay
              playsInline
              preload="metadata"
              poster={previewVideo.thumbnail_url ? resolveApiUrl(`/api/v1/integrations/x/catalog/${previewVideo.id}/thumb`) : undefined}
              src={resolveApiUrl(`/api/v1/integrations/x/catalog/${previewVideo.id}/stream`)}
              style={{ width: '100%', maxHeight: '70dvh', borderRadius: '12px', background: '#000' }}
            />
            <div className="mv-form-footer">
              <span style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                {previewVideo.author_handle ? `@${previewVideo.author_handle} · ` : ''}
                {previewVideo.duration_ms > 0 ? formatDuration(previewVideo.duration_ms) : ''}
                {' · Phát trực tiếp qua CDN (không dùng tài khoản X)'}
              </span>
              <div className="yt-scroll-row" style={{ gap: '8px' }}>
                <Button
                  size="small"
                  variant="outlined"
                  startIcon={<Link2 size={14} />}
                  onClick={() => void handleLinkVideo(previewVideo)}
                >
                  Lưu link vào thư viện
                </Button>
                <Button
                  size="small"
                  variant="contained"
                  startIcon={<Download size={14} />}
                  onClick={() => void handleDownload([previewVideo.id])}
                >
                  Tải về máy chủ
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={clearConfirmOpen}
        title="Xóa danh sách đã quét từ X?"
        description="Xóa danh sách link ảnh/video đang lưu trong bộ đệm SQLite? Lịch sử bài đã quét để chống trùng vẫn được giữ lại trừ khi bạn muốn quét lại từ đầu."
        confirmLabel="Xóa danh sách"
        cancelLabel="Hủy"
        destructive
        onConfirm={() => void handleClearAll(false)}
        onCancel={() => setClearConfirmOpen(false)}
      />
    </section>
  );
}
