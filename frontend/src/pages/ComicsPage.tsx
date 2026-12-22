import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { BookOpen, Heart, Upload } from 'lucide-react';
import { ApiError, OfflineError, api } from '../api/client';
import type { ComicItem } from '../api/types';
import { ComicCard } from '../components/ComicCard';
import { ComicGridSkeleton } from '../components/PageMotion';
import { PaginationBar } from '../components/PaginationBar';
import { StatePanel } from '../components/StatePanel';
import { useClientSettings } from '../context/SettingsContext';
import { useSavedListSearch } from '../hooks/useSavedListSearch';
import { positivePage } from '../utils/browsingPosition';
import { useListFocusRollback } from '../hooks/useListFocusRollback';
import { buildViewerNavState } from '../utils/listRollback';
import type { WatchNavState } from '../utils/libraryNav';

const COMIC_SORT_OPTIONS = [
  { value: 'newest', label: 'Mới nhất' },
  { value: 'oldest', label: 'Cũ nhất' },
  { value: 'title_asc', label: 'Tên A–Z' },
  { value: 'title_desc', label: 'Tên Z–A' },
  { value: 'pages_desc', label: 'Nhiều trang nhất' },
  { value: 'pages_asc', label: 'Ít trang nhất' },
  { value: 'size_desc', label: 'Dung lượng lớn nhất' },
] as const;

export function ComicsPage() {
  const [searchParams, setSearchParams] = useSavedListSearch('comics');
  const location = useLocation();
  const navState = (location.state as WatchNavState | null) ?? null;
  const { settings } = useClientSettings();

  const appliedQuery = searchParams.get('q') || '';
  const sort = searchParams.get('sort') || 'newest';
  const favoriteOnly = searchParams.get('favorite') === 'true';
  const page = positivePage(searchParams.get('page'));
  const defaultLimit = settings.comics_page_size || 24;
  const requestedLimit = Number(searchParams.get('limit'));
  const limit = [12, 24, 48].includes(requestedLimit) ? requestedLimit : defaultLimit;
  const focusId = searchParams.get('focus_id') || navState?.focusId || '';

  const [items, setItems] = useState<ComicItem[]>([]);
  const [totalItems, setTotalItems] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ offline: boolean; message: string } | null>(null);

  const requestId = useRef(0);
  const [resolvedPage, setResolvedPage] = useState(page);

  const load = useCallback(async () => {
    const request = ++requestId.current;
    setLoading(true);
    setError(null);
    try {
      const res = await api.listComics({
        page,
        limit,
        sort,
        favorite: favoriteOnly || undefined,
        q: appliedQuery || undefined,
      });
      if (request !== requestId.current) return;
      setResolvedPage(page);
      const fetched = res.items || [];
      setItems(fetched);
      const count = res.total_items ?? fetched.length;
      setTotalItems(count);
      setTotalPages(Math.max(1, res.total_pages ?? (count > 0 ? Math.ceil(count / limit) : 1)));
    } catch (err) {
      if (request !== requestId.current) return;
      if (err instanceof OfflineError) {
        setError({ offline: true, message: 'Không thể tải danh sách truyện khi đang ngoại tuyến.' });
      } else if (err instanceof ApiError) {
        setError({ offline: false, message: err.message });
      } else {
        setError({ offline: false, message: 'Truy vấn kho truyện thất bại.' });
      }
    } finally {
      if (request === requestId.current) setLoading(false);
    }
  }, [page, limit, sort, favoriteOnly, appliedQuery]);

  function updateParam(key: string, value: string | null) {
    const next = new URLSearchParams(searchParams);
    if (value === null) next.delete(key);
    else next.set(key, value);
    if (key !== 'page') next.set('page', '1');
    next.delete('focus_id');
    setSearchParams(next);
  }

  useEffect(() => {
    void load();
    return () => { requestId.current++; };
  }, [load]);

  useEffect(() => {
    if (loading || error || resolvedPage !== page || page <= totalPages) return;
    const next = new URLSearchParams(searchParams);
    next.set('page', String(totalPages));
    setSearchParams(next, { replace: true });
  }, [error, loading, page, resolvedPage, searchParams, setSearchParams, totalPages]);

  const highlightedId = useListFocusRollback('comic', items, loading, focusId, () => {
    const next = new URLSearchParams(searchParams);
    if (next.has('focus_id')) {
      next.delete('focus_id');
      setSearchParams(next, { replace: true });
    }
  });

  return (
    <div>
      <header className="yt-page-header" style={{ marginBottom: 14 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <BookOpen size={22} aria-hidden="true" />
          <h1 className="yt-page-title">Truyện</h1>
        </div>

        <div className="yt-page-header-actions">
          <button
            type="button"
            className={`yt-chip ${favoriteOnly ? 'is-active' : ''}`}
            aria-pressed={favoriteOnly}
            onClick={() => {
              updateParam('favorite', favoriteOnly ? null : 'true');
            }}
          >
            <Heart size={14} aria-hidden="true" />
            <span>Yêu thích</span>
          </button>

          <select
            className="yt-select"
            aria-label="Sắp xếp truyện"
            value={sort}
            onChange={(e) => {
              updateParam('sort', e.target.value);
            }}
          >
            {COMIC_SORT_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>

          <Link to="/upload?tab=comics" className="yt-chip is-active">
            <Upload size={15} aria-hidden="true" />
            <span>Tải truyện</span>
          </Link>
        </div>
      </header>

      {appliedQuery && (
        <div
          className="yt-filter-bar"
          style={{ marginBottom: 16, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
        >
          <span className="yt-muted" style={{ fontSize: '0.84rem' }}>
            Đang lọc theo từ khóa: <strong>{appliedQuery}</strong>
          </span>
          <button
            type="button"
            className="yt-chip"
            onClick={() => {
              updateParam('q', null);
            }}
          >
            Xóa từ khóa
          </button>
        </div>
      )}

      {loading && <ComicGridSkeleton count={6} label="Đang tải danh sách truyện" />}

      {!loading && error && (
        <StatePanel
          kind={error.offline ? 'offline' : 'error'}
          title={error.offline ? 'Ngoại tuyến' : 'Lỗi truy vấn truyện'}
          message={error.message}
          onRetry={() => void load()}
        />
      )}

      {!loading && !error && items.length === 0 && (
        <StatePanel
          kind="empty"
          title="Chưa có bộ truyện nào"
          message="Hãy vào mục Tải lên -> Tải thư mục truyện để tải lên một hoặc nhiều thư mục truyện cùng lúc."
          action={
            <Link to="/upload?tab=comics" className="yt-chip is-active">
              <Upload size={15} aria-hidden="true" />
              <span>Tải thư mục truyện</span>
            </Link>
          }
        />
      )}

      {!loading && !error && items.length > 0 && (
        <>
          <div className="yt-comics-grid">
            {items.map((comic, idx) => (
              <ComicCard
                key={comic.id}
                item={comic}
                priority={idx < 6}
                highlighted={highlightedId === comic.id}
                linkState={buildViewerNavState({
                  kind: 'comic',
                  route: '/comics',
                  page,
                  limit,
                  search: searchParams.toString(),
                  sort,
                  favorite: favoriteOnly || undefined,
                  q: appliedQuery || undefined,
                  focusId: comic.id,
                })}
              />
            ))}
          </div>

          <PaginationBar
            page={page}
            totalPages={totalPages}
            totalItems={totalItems}
            limit={limit}
            pageSizeOptions={[12, 24, 48]}
            itemLabel="truyện"
            onPageChange={(nextPage) => {
              updateParam('page', String(nextPage));
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            onLimitChange={(nextLimit) => {
              updateParam('limit', String(nextLimit));
            }}
          />
        </>
      )}
    </div>
  );
}
