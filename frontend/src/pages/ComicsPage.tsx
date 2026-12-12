import React, { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Button, TextField } from '@mui/material';
import { BookOpen, Heart, Search, Upload } from 'lucide-react';
import { ApiError, OfflineError, api } from '../api/client';
import type { ComicItem } from '../api/types';
import { ComicCard } from '../components/ComicCard';
import { ComicGridSkeleton } from '../components/PageMotion';
import { PaginationBar } from '../components/PaginationBar';
import { StatePanel } from '../components/StatePanel';
import { isImeComposing } from '../utils/format';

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
  const [searchParams, setSearchParams] = useSearchParams();

  const [queryInput, setQueryInput] = useState(searchParams.get('q') || '');
  const [appliedQuery, setAppliedQuery] = useState(searchParams.get('q') || '');
  const [sort, setSort] = useState(searchParams.get('sort') || 'newest');
  const [favoriteOnly, setFavoriteOnly] = useState(searchParams.get('favorite') === 'true');
  const [page, setPage] = useState(() => {
    const p = Number(searchParams.get('page'));
    return Number.isInteger(p) && p >= 1 ? p : 1;
  });
  const [limit, setLimit] = useState(24);

  const [items, setItems] = useState<ComicItem[]>([]);
  const [totalItems, setTotalItems] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ offline: boolean; message: string } | null>(null);

  const load = useCallback(async () => {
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
      const fetched = res.items || [];
      setItems(fetched);
      const count = res.total_items ?? fetched.length;
      setTotalItems(count);
      setTotalPages(Math.max(1, res.total_pages ?? (count > 0 ? Math.ceil(count / limit) : 1)));
    } catch (err) {
      if (err instanceof OfflineError) {
        setError({ offline: true, message: 'Không thể tải danh sách truyện khi đang ngoại tuyến.' });
      } else if (err instanceof ApiError) {
        setError({ offline: false, message: err.message });
      } else {
        setError({ offline: false, message: 'Truy vấn kho truyện thất bại.' });
      }
    } finally {
      setLoading(false);
    }
  }, [page, limit, sort, favoriteOnly, appliedQuery]);

  useEffect(() => {
    const next = new URLSearchParams();
    if (appliedQuery) next.set('q', appliedQuery);
    if (sort !== 'newest') next.set('sort', sort);
    if (favoriteOnly) next.set('favorite', 'true');
    if (page > 1) next.set('page', String(page));
    setSearchParams(next, { replace: true });
  }, [appliedQuery, sort, favoriteOnly, page, setSearchParams]);

  useEffect(() => {
    void load();
  }, [load]);

  function handleSearchSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = queryInput.trim();
    setPage(1);
    if (trimmed === appliedQuery) {
      void load();
    } else {
      setAppliedQuery(trimmed);
    }
  }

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
              setFavoriteOnly((f) => !f);
              setPage(1);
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
              setSort(e.target.value);
              setPage(1);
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

      <form
        className={`yt-filter-bar ${appliedQuery ? '' : 'yt-desktop-only'}`}
        style={{ marginBottom: 16 }}
        onSubmit={handleSearchSubmit}
      >
        <div className="yt-filter-search-wrap yt-desktop-only">
          <label className="sr-only" htmlFor="comics-search">
            Tìm theo tên truyện hoặc thư mục
          </label>
          <TextField
            id="comics-search"
            type="search"
            size="small"
            fullWidth
            placeholder="Nhập tên truyện cần tìm..."
            value={queryInput}
            onChange={(e) => setQueryInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && isImeComposing(e)) {
                e.preventDefault();
              }
            }}
          />
          <Button
            type="submit"
            variant="contained"
            color="primary"
            aria-label="Tìm kiếm truyện"
            startIcon={<Search size={16} aria-hidden="true" />}
          >
            Tìm
          </Button>
        </div>
        {appliedQuery && (
          <div className="yt-flex-row yt-mobile-only" style={{ justifyContent: 'space-between' }}>
            <span className="yt-muted" style={{ fontSize: '0.84rem' }}>
              Kết quả cho: <strong>{appliedQuery}</strong>
            </span>
            <button
              type="button"
              className="yt-chip"
              onClick={() => {
                setQueryInput('');
                setAppliedQuery('');
                setPage(1);
              }}
            >
              Xóa từ khóa
            </button>
          </div>
        )}
      </form>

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
              <ComicCard key={comic.id} item={comic} priority={idx < 6} />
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
              setPage(nextPage);
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            onLimitChange={(nextLimit) => {
              setLimit(nextLimit);
              setPage(1);
            }}
          />
        </>
      )}
    </div>
  );
}
