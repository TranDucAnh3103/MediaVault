import { VideoControls } from '../../components/VideoControls';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
import { attachHlsSource, isHlsStreamUrl } from '../../utils/hlsAttach';

interface XCatalogViewerProps {
  open: boolean;
  onClose?: () => void;
  refreshSignal?: number;
  onActionQueued?: (message: string) => void;
}

const STATUS_LABELS: Record<string, string> = {
  listed: 'Chưa lưu',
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
  const [previewUseFallback, setPreviewUseFallback] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [clearConfirmOpen, setClearConfirmOpen] = useState(false);

  const previewDialogRef = useRef<HTMLDialogElement | null>(null);
  const previewVideoRef = useRef<HTMLVideoElement | null>(null);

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

  // Semantic <dialog> open/close lifecycle for video link preview
  useEffect(() => {
    const dlg = previewDialogRef.current;
    if (!dlg) return;
    if (previewVideo) {
      setPreviewUseFallback(false);
      setPreviewError(null);
      if (!dlg.open) {
        if (typeof dlg.showModal === 'function') dlg.showModal();
        else dlg.setAttribute('open', '');
      }
    } else if (dlg.open) {
      if (typeof dlg.close === 'function') dlg.close();
      else dlg.removeAttribute('open');
    }
  }, [previewVideo]);

  const previewDirectUrl = previewVideo ? (previewVideo.media_url || previewVideo.hls_url || '') : '';
  const previewProxyUrl = previewVideo ? resolveApiUrl(`/api/v1/integrations/x/catalog/${previewVideo.id}/stream`) : '';
  const previewActiveUrl = previewUseFallback || !previewDirectUrl ? previewProxyUrl : previewDirectUrl;
  const previewIsHls = Boolean(previewVideo) && isHlsStreamUrl(previewActiveUrl);

  useEffect(() => {
    if (!previewVideo || !previewIsHls || !previewActiveUrl || !previewVideoRef.current) return;
    return attachHlsSource(previewVideoRef.current, previewActiveUrl, () => {
      if (!previewUseFallback && previewDirectUrl) {
        setPreviewUseFallback(true);
      } else {
        setPreviewError('Trình duyệt không phát được luồng HLS này (link CDN có thể đã hết hạn).');
      }
    });
  }, [previewVideo, previewIsHls, previewActiveUrl, previewUseFallback, previewDirectUrl]);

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
        ? `Đã xếp hàng tải toàn bộ ${mediaType === 'video' ? 'video' : 'ảnh'} chưa tải về kho (qua CDN, không qua tài khoản X).`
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
      setNotice(`Đã lưu "${item.title}" vào thư viện phát qua CDN (0 MB ổ cứng).`);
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

  async function handleBulkLinkVideos(ids: string[], allListed = false) {
    setBusyId(allListed ? '__link_all__' : '__link_sel__');
    setError(null);
    setNotice(null);
    try {
      const res = await api.linkXCatalogVideosBulk(allListed ? { all_listed: true } : { ids });
      setNotice(`Đã lưu ${res.linked} video vào thư viện phát qua link CDN (bỏ qua ${res.skipped}). Video đã xuất hiện trong Danh sách xem.`);
      if (!allListed) setSelectedIds({});
      onActionQueued?.('Đã lưu hàng loạt video phát qua link CDN.');
      await loadCatalog();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không thể lưu link hàng loạt.');
    } finally {
      setBusyId(null);
    }
  }

  async function handleBulkDeleteSelected() {
    if (selectedList.length === 0) return;
    setBusyId('__del_sel__');
    setError(null);
    setNotice(null);
    try {
      const res = await api.deleteXCatalogItemsBulk(selectedList);
      setSelectedIds({});
      setNotice(`Đã xóa ${res.deleted} mục khỏi danh sách đệm.`);
      await loadCatalog();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không thể xóa mục đã chọn.');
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
            Phát trực tiếp qua CDN hoặc lưu vào thư viện không tốn ổ cứng — hoàn toàn không đi qua tài khoản X.
          </p>
        </div>
        <div className="mv-card-actions">
          <button type="button" className="yt-chip" onClick={() => void loadCatalog()}>
            <RefreshCw size={14} aria-hidden="true" /> <span>Làm mới</span>
          </button>
          {onClose && (
            <button type="button" className="yt-chip" onClick={onClose}>
              <X size={14} aria-hidden="true" /> <span>Thu gọn</span>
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
          className={`yt-chip ${mediaType === 'video' ? 'is-active' : ''}`}
          onClick={() => {
            setMediaType('video');
            setPage(1);
            setSelectedIds({});
          }}
        >
          <Film size={14} aria-hidden="true" />
          <span>Video ({counts.videos})</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mediaType === 'photo'}
          className={`yt-chip ${mediaType === 'photo' ? 'is-active' : ''}`}
          onClick={() => {
            setMediaType('photo');
            setLongOnly(false);
            setPage(1);
            setSelectedIds({});
          }}
        >
          <ImageIcon size={14} aria-hidden="true" />
          <span>Hình ảnh ({counts.photos})</span>
        </button>
        {mediaType === 'video' && (
          <button
            type="button"
            aria-pressed={longOnly}
            className={`yt-chip ${longOnly ? 'is-active' : ''}`}
            onClick={() => {
              setLongOnly((v) => !v);
              setPage(1);
            }}
          >
            <span>Dài &gt; 1 giờ ({counts.long_videos})</span>
          </button>
        )}
      </div>

      {/* Filters & Search Grid */}
      <div className="mv-x-filter-bar">
        <input
          type="search"
          aria-label="Tìm kiếm theo tên, tác giả hoặc mã bài X"
          className="yt-select"
          placeholder="Tìm theo tên, @handle, tweet ID..."
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setPage(1);
          }}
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
          <option value="listed">Chưa lưu</option>
          <option value="linked">Đã lưu phát qua link</option>
          <option value="downloaded">Đã tải về kho</option>
          <option value="failed">Lỗi tải</option>
        </select>
      </div>

      {/* Bulk Toolbar: Select All + Choose Any Action */}
      <div className="mv-x-bulk-bar">
        <div className="mv-x-bulk-actions">
          <button type="button" className="yt-chip" onClick={toggleSelectAllPage} disabled={items.length === 0}>
            {allOnPageSelected ? <CheckSquare size={14} aria-hidden="true" /> : <Square size={14} aria-hidden="true" />}
            <span>{allOnPageSelected ? `Bỏ chọn trang (${selectedList.length})` : `Chọn cả trang (${items.length})`}</span>
          </button>

          {selectedList.length > 0 && (
            <>
              {mediaType === 'video' && (
                <Button
                  variant="contained"
                  size="small"
                  color="primary"
                  disabled={busyId !== null}
                  startIcon={<Link2 size={14} />}
                  onClick={() => void handleBulkLinkVideos(selectedList)}
                >
                  Lưu phát qua link ({selectedList.length})
                </Button>
              )}
              <Button
                variant="outlined"
                size="small"
                disabled={busyId !== null}
                startIcon={<Download size={14} />}
                onClick={() => void handleDownload(selectedList)}
              >
                Tải về máy ({selectedList.length})
              </Button>
              <Button
                variant="outlined"
                size="small"
                color="error"
                disabled={busyId !== null}
                startIcon={<Trash2 size={14} />}
                onClick={() => void handleBulkDeleteSelected()}
              >
                Xóa đã chọn ({selectedList.length})
              </Button>
            </>
          )}

          {mediaType === 'video' && (
            <Button
              variant="outlined"
              size="small"
              color="secondary"
              disabled={counts.videos === 0 || busyId !== null}
              startIcon={<Link2 size={14} />}
              onClick={() => void handleBulkLinkVideos([], true)}
            >
              Lưu tất cả video thành link
            </Button>
          )}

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
          <Trash2 size={14} aria-hidden="true" /> <span>Dọn danh sách</span>
        </button>
      </div>

      {error && <p style={{ margin: 0, color: 'var(--danger)', fontWeight: 700, fontSize: '0.86rem' }}>{error}</p>}
      {notice && <p style={{ margin: 0, color: 'var(--success)', fontWeight: 700, fontSize: '0.86rem' }}>{notice}</p>}

      {loading ? (
        <div style={{ padding: '24px', textAlign: 'center', color: 'var(--text-secondary)' }}>
          Đang tải danh sách từ SQLite...
        </div>
      ) : items.length === 0 ? (
        <div style={{ padding: '24px', textAlign: 'center', color: 'var(--text-secondary)', fontSize: '0.9rem' }}>
          Chưa có {mediaType === 'video' ? 'video' : 'hình ảnh'} nào khớp bộ lọc. Hãy nhập file JSON từ X ở trên.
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
                    {checked ? <CheckSquare size={16} aria-hidden="true" /> : <Square size={16} aria-hidden="true" />}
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
                      <Film size={24} aria-hidden="true" />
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
                          <Play size={13} aria-hidden="true" /> <span>Phát qua link</span>
                        </button>
                        {it.status !== 'linked' ? (
                          <button
                            type="button"
                            className="yt-chip"
                            disabled={busyId === it.id}
                            onClick={() => void handleLinkVideo(it)}
                          >
                            <Link2 size={13} aria-hidden="true" /> <span>Lưu link vào kho</span>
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
                        <Download size={13} aria-hidden="true" /> <span>Tải về</span>
                      </button>
                    )}
                    {watchHref && (
                      <Link to={watchHref} className="yt-chip is-active">
                        <ExternalLink size={13} aria-hidden="true" /> <span>Mở trong kho</span>
                      </Link>
                    )}
                    <button
                      type="button"
                      className="yt-chip"
                      aria-label={`Xóa ${it.title}`}
                      disabled={busyId === it.id}
                      onClick={() => void handleDeleteOne(it.id)}
                    >
                      <Trash2 size={13} aria-hidden="true" />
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

      {/* Semantic <dialog> Link-Stream Preview (Direct CDN first + automatic proxy fallback + HLS support) */}
      <dialog
        ref={previewDialogRef}
        className="mv-x-preview-dialog"
        aria-label={previewVideo ? `Phát qua link: ${previewVideo.title}` : 'Trình phát video qua link'}
        onCancel={(e) => {
          e.preventDefault();
          setPreviewVideo(null);
        }}
        onMouseDown={(e) => {
          if (e.target === previewDialogRef.current) {
            setPreviewVideo(null);
          }
        }}
      >
        {previewVideo && (
          <div className="mv-x-modal-card">
            <div className="mv-card-header" style={{ alignItems: 'center' }}>
              <strong style={{ fontSize: '0.96rem', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: '1 1 200px' }}>
                {previewVideo.title}
              </strong>
              <button type="button" className="yt-chip" onClick={() => setPreviewVideo(null)}>
                <X size={15} aria-hidden="true" /> <span>Đóng</span>
              </button>
            </div>

            {previewError && (
              <div style={{ padding: '10px 12px', borderRadius: '10px', background: 'var(--danger-bg)', color: 'var(--danger)', fontSize: '0.84rem', fontWeight: 600 }}>
                {previewError}
              </div>
            )}

            <div className="yt-video-preview-frame">
              <video
                key={`${previewVideo.id}-${previewUseFallback ? 'proxy' : 'direct'}`}
                ref={previewVideoRef}
                controls={false}
                autoPlay
                playsInline
                preload="metadata"
                poster={previewVideo.thumbnail_url ? resolveApiUrl(`/api/v1/integrations/x/catalog/${previewVideo.id}/thumb`) : undefined}
                src={previewIsHls ? undefined : previewActiveUrl}
                onError={() => {
                  if (!previewUseFallback && previewDirectUrl) {
                    setPreviewUseFallback(true);
                  } else {
                    setPreviewError('Không phát được video qua link (CDN từ chối hoặc liên kết bài viết đã hết hạn).');
                  }
                }}
              />
              <VideoControls key={previewVideo.id + previewActiveUrl} videoRef={previewVideoRef} />
            </div>

            <div className="mv-form-footer" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: '10px' }}>
              <span style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                {previewVideo.author_handle ? `@${previewVideo.author_handle} · ` : ''}
                {previewVideo.duration_ms > 0 ? `${formatDuration(previewVideo.duration_ms)} · ` : ''}
                {previewUseFallback ? 'Đang phát qua Proxy máy chủ' : 'Đang phát trực tiếp từ CDN X'}
              </span>
              <div className="mv-x-bulk-actions">
                {previewVideo.tweet_url && (
                  <a
                    href={previewVideo.tweet_url}
                    target="_blank"
                    rel="noreferrer"
                    className="yt-chip"
                  >
                    <ExternalLink size={13} aria-hidden="true" /> <span>Mở bài gốc</span>
                  </a>
                )}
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
        )}
      </dialog>

      <ConfirmDialog
        open={clearConfirmOpen}
        title="Xóa danh sách đã quét từ X?"
        description="Xóa toàn bộ link ảnh/video đang lưu trong bộ đệm SQLite? Lịch sử bài đã quét để chống trùng vẫn được giữ lại."
        confirmLabel="Xóa danh sách"
        cancelLabel="Hủy"
        destructive
        onConfirm={() => void handleClearAll(false)}
        onCancel={() => setClearConfirmOpen(false)}
      />
    </section>
  );
}
