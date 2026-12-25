import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Heart, Image as ImageIcon, UploadCloud } from 'lucide-react';
import { ApiError, OfflineError, api } from '../api/client';
import type { ImageItem } from '../api/types';
import { ImageCard } from '../components/ImageCard';
import { PaginationBar } from '../components/PaginationBar';
import { MediaGridSkeleton } from '../components/PageMotion';
import { StatePanel } from '../components/StatePanel';
import { useClientSettings } from '../context/SettingsContext';
import { useSavedListSearch } from '../hooks/useSavedListSearch';
import { positivePage } from '../utils/browsingPosition';
import { useListFocusRollback } from '../hooks/useListFocusRollback';
import { buildViewerNavState } from '../utils/listRollback';
import type { WatchNavState } from '../utils/libraryNav';

export function ImagesPage() {
  const [searchParams, setSearchParams] = useSavedListSearch('images');
  const location = useLocation();
  const navState = (location.state as WatchNavState | null) ?? null;
  const { settings } = useClientSettings();

  const limit = settings.images_page_size || 36;
  const page = positivePage(searchParams.get('page'));
  const sort = searchParams.get('sort') || 'newest';
  const favOnly = searchParams.get('favorite') === 'true';
  const query = searchParams.get('q') || '';
  const focusId = searchParams.get('focus_id') || navState?.focusId || '';

  const [items, setItems] = useState<ImageItem[]>([]);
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
      const res = await api.listImages({
        page,
        limit,
        sort,
        favorite: favOnly || undefined,
        q: query || undefined,
      });
      if (request !== requestId.current) return;
      setResolvedPage(page);
      setItems(res.items || []);
      setTotalItems(res.total_items || 0);
      setTotalPages(Math.max(1, res.total_pages || 1));
    } catch (err) {
      if (request !== requestId.current) return;
      if (err instanceof OfflineError) {
        setError({ offline: true, message: 'Không thể tải danh sách hình ảnh khi đang ngoại tuyến.' });
      } else if (err instanceof ApiError) {
        setError({ offline: false, message: err.message });
      } else {
        setError({ offline: false, message: 'Lỗi tải thư viện hình ảnh.' });
      }
    } finally {
      if (request === requestId.current) setLoading(false);
    }
  }, [favOnly, limit, page, query, sort]);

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

  const highlightedId = useListFocusRollback('image', items, loading, focusId, () => {
    if (searchParams.has('focus_id')) {
      const next = new URLSearchParams(searchParams);
      next.delete('focus_id');
      setSearchParams(next, { replace: true });
    }
  });

  function updateParam(key: string, value: string | null) {
    const next = new URLSearchParams(searchParams);
    if (!value) next.delete(key);
    else next.set(key, value);
    if (key !== 'page') next.set('page', '1');
    next.delete('focus_id');
    setSearchParams(next);
  }

  return (
    <div className="yt-page-stack">
      <div className="yt-section-header" style={{ flexWrap: 'wrap', gap: '12px' }}>
        <div>
          <h1 className="mv-page-heading" style={{ margin: '0 0 4px', fontSize: '1.35rem', display: 'flex', alignItems: 'center', gap: '8px' }}>
            <ImageIcon size={20} aria-hidden="true" />
            <span>Thư viện Hình ảnh</span>
          </h1>
          <p className="tabular" style={{ margin: 0, fontSize: '0.86rem', color: 'var(--text-secondary)' }}>
            Trang {page} / {totalPages} · Tổng {totalItems} ảnh
          </p>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <button
            type="button"
            className={favOnly ? 'yt-chip is-active' : 'yt-chip'}
            onClick={() => updateParam('favorite', favOnly ? null : 'true')}
          >
            <Heart size={14} fill={favOnly ? 'currentColor' : 'none'} />
            <span>Yêu thích</span>
          </button>

          <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
            <span className="field-label">Sắp xếp</span>
            <select
              className="yt-select"
              aria-label="Sắp xếp hình ảnh"
              value={sort}
              onChange={(e) => updateParam('sort', e.target.value)}
            >
              <option value="newest">Mới nhất</option>
              <option value="oldest">Cũ nhất</option>
              <option value="title_asc">Tên A → Z</option>
              <option value="largest">Dung lượng lớn nhất</option>
            </select>
          </label>

          {query && (
            <button type="button" className="yt-chip is-active" onClick={() => updateParam('q', null)}>
              Lọc: &ldquo;{query}&rdquo; ×
            </button>
          )}
        </div>
      </div>

      {loading ? (
        <MediaGridSkeleton count={12} />
      ) : error ? (
        <StatePanel
          kind={error.offline ? 'offline' : 'error'}
          title="Không tải được Hình ảnh"
          message={error.message}
        />
      ) : items.length === 0 ? (
        <StatePanel
          kind="empty"
          title="Chưa có hình ảnh nào"
          message="Tải lên ảnh đơn lẻ, ảnh sưu tầm từ X hoặc nhập thư mục từ Google Drive."
          action={
            <Link to="/upload" className="yt-btn">
              <UploadCloud size={16} />
              <span>Tải lên ngay</span>
            </Link>
          }
        />
      ) : (
        <>
          <div className="yt-comics-grid">
            {items.map((item, idx) => (
              <ImageCard
                key={item.id}
                item={item}
                priority={idx < 6}
                highlighted={highlightedId === item.id}
                linkState={buildViewerNavState({
                  kind: 'image',
                  route: '/images',
                  page,
                  limit,
                  sort,
                  favorite: favOnly || undefined,
                  q: query || undefined,
                  focusId: item.id,
                })}
              />
            ))}
          </div>

          {totalPages > 1 && (
            <PaginationBar
              page={page}
              totalPages={totalPages}
              totalItems={totalItems}
              limit={limit}
              itemLabel="ảnh"
              onPageChange={(nextP) => {
                updateParam('page', String(nextP));
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
            />
          )}
        </>
      )}
    </div>
  );
}
