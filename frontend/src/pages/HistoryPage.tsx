import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@mui/material';
import { BookOpen, Film, History, Image as ImageIcon, Smartphone, Trash2 } from 'lucide-react';
import { ApiError, OfflineError, api, resolveApiUrl } from '../api/client';
import type { HistoryItem } from '../api/types';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { ListRowsSkeleton } from '../components/PageMotion';
import { PaginationBar } from '../components/PaginationBar';
import { StatePanel } from '../components/StatePanel';
import { formatDuration } from '../utils/format';
import { formatCompactDate } from '../utils/mediaAspect';

type HistoryFilterType = 'all' | 'video' | 'short' | 'comic' | 'image';

const TYPE_TABS: Array<{ key: HistoryFilterType; label: string }> = [
  { key: 'all', label: 'Tất cả' },
  { key: 'video', label: 'Video' },
  { key: 'short', label: 'Shorts' },
  { key: 'comic', label: 'Truyện' },
  { key: 'image', label: 'Hình ảnh' },
];

function resolveHistoryRoute(item: HistoryItem): string {
  const targetId = item.item_id || item.media_id;
  switch (item.item_type) {
    case 'short':
      return `/shorts/${targetId}`;
    case 'comic':
      return `/comics/${targetId}`;
    case 'image':
      return `/images/${targetId}`;
    default:
      return `/watch/${targetId}`;
  }
}

function getTypeBadge(itemType?: HistoryItem['item_type']) {
  switch (itemType) {
    case 'short':
      return { label: 'Short', Icon: Smartphone };
    case 'comic':
      return { label: 'Truyện', Icon: BookOpen };
    case 'image':
      return { label: 'Hình ảnh', Icon: ImageIcon };
    default:
      return { label: 'Video', Icon: Film };
  }
}

export function HistoryPage() {
  const [items, setItems] = useState<HistoryItem[]>([]);
  const [typeFilter, setTypeFilter] = useState<HistoryFilterType>('all');
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(12);
  const [totalItems, setTotalItems] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [busyClear, setBusyClear] = useState(false);
  const [clearConfirmOpen, setClearConfirmOpen] = useState(false);
  const [error, setError] = useState<{ offline: boolean; message: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getHistoryPage(page, limit, typeFilter);
      const list = res.items || [];
      setItems(list);
      const count = res.total_items ?? list.length;
      setTotalItems(count);
      setTotalPages(Math.max(1, res.total_pages ?? (count > 0 ? Math.ceil(count / limit) : 1)));
    } catch (err) {
      if (err instanceof OfflineError) {
        setError({ offline: true, message: 'Không thể xem lịch sử khi đang ngoại tuyến.' });
      } else if (err instanceof ApiError) {
        setError({ offline: false, message: err.message });
      } else {
        setError({ offline: false, message: 'Không thể tải lịch sử xem.' });
      }
    } finally {
      setLoading(false);
    }
  }, [page, limit, typeFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleClearHistory() {
    setClearConfirmOpen(false);
    setBusyClear(true);
    try {
      await api.clearHistory(typeFilter === 'all' ? '' : typeFilter);
      setPage(1);
      await load();
    } catch (err) {
      if (err instanceof ApiError) {
        setError({ offline: false, message: err.message });
      }
    } finally {
      setBusyClear(false);
    }
  }

  async function handleDeleteOne(id: string) {
    try {
      await api.deleteHistoryItem(id);
      setItems((prev) => prev.filter((x) => x.id !== id));
      setTotalItems((n) => Math.max(0, n - 1));
    } catch {
      await load();
    }
  }

  const activeTabLabel = TYPE_TABS.find((t) => t.key === typeFilter)?.label || 'Tất cả';

  return (
    <div>
      <header className="yt-page-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <History size={24} aria-hidden="true" />
          <h1 className="yt-page-title">Lịch sử xem</h1>
        </div>
        {items.length > 0 && (
          <Button
            type="button"
            variant="outlined"
            color="error"
            size="small"
            disabled={busyClear}
            startIcon={<Trash2 size={15} aria-hidden="true" />}
            onClick={() => setClearConfirmOpen(true)}
          >
            {typeFilter === 'all' ? 'Xóa toàn bộ lịch sử' : `Xóa lịch sử ${activeTabLabel}`}
          </Button>
        )}
      </header>

      <div className="yt-filter-row" role="tablist" aria-label="Lọc lịch sử theo loại" style={{ marginBottom: '16px' }}>
        {TYPE_TABS.map((tab) => (
          <button
            key={tab.key}
            type="button"
            role="tab"
            aria-selected={typeFilter === tab.key}
            className={`yt-chip ${typeFilter === tab.key ? 'is-active' : ''}`}
            onClick={() => {
              setTypeFilter(tab.key);
              setPage(1);
            }}
          >
            <span>{tab.label}</span>
          </button>
        ))}
      </div>

      {loading && <ListRowsSkeleton count={6} label="Đang tải lịch sử xem" />}

      {!loading && error && (
        <StatePanel
          kind={error.offline ? 'offline' : 'error'}
          title={error.offline ? 'Ngoại tuyến' : 'Lỗi tải lịch sử xem'}
          message={error.message}
          onRetry={() => void load()}
        />
      )}

      {!loading && !error && items.length === 0 && (
        <StatePanel
          kind="empty"
          title="Chưa có lịch sử xem"
          message="Khi bạn xem Video, Short, Truyện hoặc Hình ảnh trên MediaVault, lịch sử sẽ tự động được lưu tại đây."
        />
      )}

      {!loading && !error && items.length > 0 && (
        <>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
            {items.map((h) => {
              const isMediaDuration = (h.item_type === 'video' || h.item_type === 'short' || !h.item_type) && h.duration_ms > 0;
              const isComic = h.item_type === 'comic';
              const isImage = h.item_type === 'image';
              const pct = isMediaDuration
                ? Math.min(100, Math.round((h.watched_ms / h.duration_ms) * 100))
                : isComic && h.total_pages && h.total_pages > 0 && h.last_page
                  ? Math.min(100, Math.round((h.last_page / h.total_pages) * 100))
                  : 0;
              const { label: typeLabel, Icon } = getTypeBadge(h.item_type);
              const targetRoute = resolveHistoryRoute(h);

              return (
                <article key={h.id} className="media-card media-card--list mv-history-row">
                  <Link
                    to={targetRoute}
                    className="media-card-link"
                    aria-label={`Mở ${h.title}`}
                    style={{ flex: 1, minWidth: 0 }}
                  >
                    <div className="poster-frame">
                      {h.poster_url && (h.thumbnail_status === 'ready' || isComic || isImage) ? (
                        <img
                          className="poster-img"
                          src={resolveApiUrl(h.poster_url)}
                          alt={`Ảnh bìa ${h.title}`}
                          width={320}
                          height={180}
                          loading="lazy"
                          decoding="async"
                        />
                      ) : (
                        <div className="poster-placeholder">
                          <Icon size={18} aria-hidden="true" />
                        </div>
                      )}
                      {isMediaDuration && (
                        <span className="poster-duration tabular">{formatDuration(h.duration_ms)}</span>
                      )}
                      {pct > 0 && (
                        <div className="yt-progress-track" aria-hidden="true">
                          <div className="yt-progress-fill" style={{ width: `${pct}%` }} />
                        </div>
                      )}
                    </div>

                    <div style={{ minWidth: 0, flex: 1 }}>
                      <h2 className="media-title">{h.title}</h2>
                      <div className="media-meta-row">
                        <span className="mv-history-type-chip">
                          <Icon size={12} aria-hidden="true" /> {typeLabel}
                        </span>
                        {isComic ? (
                          <span className="tabular">
                            Trang {h.last_page || 1}
                            {h.total_pages ? ` / ${h.total_pages}` : ''}
                          </span>
                        ) : isImage ? (
                          <span>Đã xem hình ảnh</span>
                        ) : (
                          <span className="tabular">
                            Đã xem {formatDuration(h.watched_ms)}
                            {h.duration_ms > 0 ? ` / ${formatDuration(h.duration_ms)}` : ''}
                          </span>
                        )}
                        <span className="tabular" style={{ whiteSpace: 'nowrap' }}>
                          <span aria-hidden="true">· </span>
                          {formatCompactDate(h.ended_at)}{' '}
                          {new Date(h.ended_at).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}
                        </span>
                      </div>
                    </div>
                  </Link>
                  <button
                    type="button"
                    className="yt-chip mv-history-del-btn"
                    aria-label={`Xóa khỏi lịch sử: ${h.title}`}
                    onClick={() => void handleDeleteOne(h.id)}
                  >
                    <Trash2 size={14} aria-hidden="true" />
                  </button>
                </article>
              );
            })}
          </div>

          <PaginationBar
            page={page}
            totalPages={totalPages}
            totalItems={totalItems}
            limit={limit}
            pageSizeOptions={[12, 24, 48]}
            itemLabel="lượt xem"
            onPageChange={(next) => {
              setPage(next);
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            onLimitChange={(nextLim) => {
              setLimit(nextLim);
              setPage(1);
            }}
          />
        </>
      )}

      <ConfirmDialog
        open={clearConfirmOpen}
        title={typeFilter === 'all' ? 'Xóa toàn bộ lịch sử xem?' : `Xóa lịch sử ${activeTabLabel}?`}
        description={
          typeFilter === 'all'
            ? 'Thao tác này sẽ xóa toàn bộ lịch sử xem Video, Shorts, Truyện và Hình ảnh.'
            : `Thao tác này sẽ xóa toàn bộ lịch sử mục ${activeTabLabel}.`
        }
        confirmLabel="Xóa lịch sử"
        cancelLabel="Hủy"
        destructive
        onConfirm={() => void handleClearHistory()}
        onCancel={() => setClearConfirmOpen(false)}
      />
    </div>
  );
}
