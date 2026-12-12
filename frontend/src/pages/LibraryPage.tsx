import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { AnimatePresence, motion } from 'motion/react';
import { Button, TextField } from '@mui/material';
import { LayoutGrid, List, Search, SlidersHorizontal } from 'lucide-react';
import { ApiError, OfflineError, api } from '../api/client';
import type { Collection, MediaItem, Tag } from '../api/types';
import { MediaCard } from '../components/MediaCard';
import { MediaGridSkeleton } from '../components/PageMotion';
import { PaginationBar } from '../components/PaginationBar';
import { ShortCard } from '../components/ShortCard';
import { StatePanel } from '../components/StatePanel';
import { PANEL_TRANSITION } from '../theme/motionTokens';
import { isImeComposing } from '../utils/format';
import {
  loadLibraryViewMode,
  saveLastLibrarySearch,
  saveLibraryViewMode,
  savePageRelatedVideos,
  type WatchNavState,
} from '../utils/libraryNav';
import { SORT_OPTIONS } from '../utils/mediaAspect';

function parsePositiveInt(raw: string | null, fallback: number): number {
  const v = Number(raw);
  return Number.isInteger(v) && v >= 1 ? v : fallback;
}

export function LibraryPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();

  const [queryInput, setQueryInput] = useState(searchParams.get('q') || '');
  const [appliedQuery, setAppliedQuery] = useState(searchParams.get('q') || '');
  const [sort, setSort] = useState(searchParams.get('sort') || 'newest');
  const [orientation, setOrientation] = useState<'landscape' | 'portrait' | ''>(
    (searchParams.get('orientation') as 'landscape' | 'portrait' | null) || '',
  );
  const [statusFilter, setStatusFilter] = useState(searchParams.get('status') || '');
  const [posterFilter, setPosterFilter] = useState(searchParams.get('poster') || '');
  const [collectionId, setCollectionId] = useState(searchParams.get('collection_id') || '');
  const [tagId, setTagId] = useState(searchParams.get('tag_id') || '');
  const [favoriteOnly, setFavoriteOnly] = useState(searchParams.get('favorite') === 'true');
  const [page, setPage] = useState(() => parsePositiveInt(searchParams.get('page'), 1));
  const [limit, setLimit] = useState(() => parsePositiveInt(searchParams.get('limit'), 12));

  // Sync incoming external URL query updates (e.g. from Header global search or Sidebar links)
  const urlQ = searchParams.get('q') || '';
  const urlFav = searchParams.get('favorite') === 'true';
  const urlCol = searchParams.get('collection_id') || '';
  const urlOrientation = (searchParams.get('orientation') as 'landscape' | 'portrait' | null) || '';
  useEffect(() => {
    if (urlQ !== appliedQuery) {
      setQueryInput(urlQ);
      setAppliedQuery(urlQ);
      setPage(1);
    }
  }, [urlQ]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (urlFav !== favoriteOnly) {
      setFavoriteOnly(urlFav);
      setPage(1);
    }
  }, [urlFav]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (urlCol !== collectionId) {
      setCollectionId(urlCol);
      setPage(1);
    }
  }, [urlCol]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (urlOrientation !== orientation) {
      setOrientation(urlOrientation);
      setPage(1);
    }
  }, [urlOrientation]); // eslint-disable-line react-hooks/exhaustive-deps

  const incomingFocusId =
    ((location.state as WatchNavState | null)?.focusMediaId) ||
    searchParams.get('focus') ||
    '';
  const [focusedMediaId, setFocusedMediaId] = useState(incomingFocusId);
  const resolvedDeepFocusRef = useRef<string | null>(null);

  const [filtersOpen, setFiltersOpen] = useState(false);
  const [viewMode, setViewMode] = useState<'grid' | 'list'>(() => loadLibraryViewMode());

  const [items, setItems] = useState<MediaItem[]>([]);
  const [totalItems, setTotalItems] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [collections, setCollections] = useState<Collection[]>([]);
  const [tags, setTags] = useState<Tag[]>([]);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ offline: boolean; message: string } | null>(null);

  useEffect(() => {
    void Promise.all([api.listCollections(), api.listTags()])
      .then(([c, t]) => {
        setCollections(c.items || []);
        setTags(t.items || []);
      })
      .catch(() => {
        // Bỏ qua lỗi phụ khi tải bộ lọc
      });
  }, []);

  const loadPage = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listMedia({
        page,
        limit,
        sort,
        orientation: orientation || undefined,
        status: statusFilter || undefined,
        thumbnailStatus: posterFilter && posterFilter !== 'all' ? posterFilter : undefined,
        collectionId: collectionId || undefined,
        tagId: tagId || undefined,
        favorite: favoriteOnly || undefined,
        q: appliedQuery || undefined,
      });
      const fetched = res.items || [];
      setItems(fetched);
      savePageRelatedVideos(fetched);
      const count = res.total_items ?? fetched.length;
      setTotalItems(count);
      const computedPages = res.total_pages ?? (count > 0 ? Math.ceil(count / limit) : 1);
      setTotalPages(Math.max(1, computedPages));
    } catch (err) {
      if (err instanceof OfflineError) {
        setError({ offline: true, message: 'Không thể tải thư viện khi đang ngoại tuyến.' });
      } else if (err instanceof ApiError) {
        setError({ offline: false, message: err.message });
      } else {
        setError({ offline: false, message: 'Truy vấn thư viện thất bại.' });
      }
    } finally {
      setLoading(false);
    }
  }, [page, limit, appliedQuery, sort, orientation, statusFilter, posterFilter, collectionId, tagId, favoriteOnly]);

  const currentSearchString = useMemo(() => {
    const next = new URLSearchParams();
    if (appliedQuery) next.set('q', appliedQuery);
    if (sort && sort !== 'newest') next.set('sort', sort);
    if (orientation) next.set('orientation', orientation);
    if (statusFilter) next.set('status', statusFilter);
    if (posterFilter) next.set('poster', posterFilter);
    if (collectionId) next.set('collection_id', collectionId);
    if (tagId) next.set('tag_id', tagId);
    if (favoriteOnly) next.set('favorite', 'true');
    if (page > 1) next.set('page', String(page));
    if (limit !== 12) next.set('limit', String(limit));
    return next.toString();
  }, [
    appliedQuery,
    sort,
    orientation,
    statusFilter,
    posterFilter,
    collectionId,
    tagId,
    favoriteOnly,
    page,
    limit,
  ]);

  useEffect(() => {
    saveLastLibrarySearch(currentSearchString);
    setSearchParams(new URLSearchParams(currentSearchString), { replace: true });
  }, [currentSearchString, setSearchParams]);

  useEffect(() => {
    saveLibraryViewMode(viewMode);
  }, [viewMode]);

  useEffect(() => {
    const stateFocus = (location.state as WatchNavState | null)?.focusMediaId || '';
    const queryFocus = searchParams.get('focus') || '';
    const nextFocus = stateFocus || queryFocus;
    if (nextFocus) {
      setFocusedMediaId(nextFocus);
    }
  }, [location.state, searchParams]);

  useEffect(() => {
    void loadPage();
  }, [loadPage]);

  useEffect(() => {
    if (loading || !focusedMediaId) return;

    const foundOnPage = items.some((it) => it.id === focusedMediaId);
    if (foundOnPage) {
      const raf = window.requestAnimationFrame(() => {
        const card = document.querySelector(`[data-media-id="${focusedMediaId}"]`);
        if (card instanceof HTMLElement) {
          const reduced =
            typeof window.matchMedia === 'function' &&
            window.matchMedia('(prefers-reduced-motion: reduce)').matches;
          if (typeof card.scrollIntoView === 'function') {
            card.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'center' });
          }
          const link = card.querySelector('a.media-card-link');
          if (link instanceof HTMLElement && typeof link.focus === 'function') {
            link.focus({ preventScroll: true });
          }
        }
      });

      if ((location.state as WatchNavState | null)?.focusMediaId) {
        navigate(
          { pathname: location.pathname, search: currentSearchString ? `?${currentSearchString}` : '' },
          { replace: true, state: {} },
        );
      }

      const timer = window.setTimeout(() => {
        setFocusedMediaId((cur) => (cur === focusedMediaId ? '' : cur));
      }, 3600);
      return () => {
        window.cancelAnimationFrame(raf);
        window.clearTimeout(timer);
      };
    }

    if (resolvedDeepFocusRef.current === focusedMediaId) {
      return;
    }
    resolvedDeepFocusRef.current = focusedMediaId;

    void api
      .getMediaPosition(focusedMediaId, {
        limit,
        sort,
        orientation: orientation || undefined,
        collectionId: collectionId || undefined,
        tagId: tagId || undefined,
        status: statusFilter || undefined,
        thumbnailStatus: posterFilter && posterFilter !== 'all' ? posterFilter : undefined,
        favorite: favoriteOnly || undefined,
        q: appliedQuery || undefined,
      })
      .then((pos) => {
        if (pos.found) {
          if (pos.page !== page) {
            setPage(pos.page);
          }
        } else {
          setAppliedQuery('');
          setQueryInput('');
          setSort('newest');
          setOrientation('');
          setStatusFilter('');
          setPosterFilter('');
          setCollectionId('');
          setTagId('');
          setFavoriteOnly(false);
          setPage(Math.max(1, pos.default_page));
        }
      })
      .catch(() => {
        // Ignore deep-link lookup failure
      });
  }, [
    loading,
    focusedMediaId,
    items,
    location.pathname,
    location.state,
    navigate,
    currentSearchString,
    limit,
    sort,
    orientation,
    collectionId,
    tagId,
    statusFilter,
    posterFilter,
    favoriteOnly,
    appliedQuery,
    page,
  ]);

  function handleSearchSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = queryInput.trim();
    setPage(1);
    if (trimmed === appliedQuery) {
      void loadPage();
    } else {
      setAppliedQuery(trimmed);
    }
  }

  function resetFilters() {
    setStatusFilter('');
    setPosterFilter('');
    setCollectionId('');
    setTagId('');
    setFavoriteOnly(false);
    setOrientation('');
    setSort('newest');
    setPage(1);
  }

  const activeAdvancedFilterCount =
    (statusFilter ? 1 : 0) +
    (posterFilter ? 1 : 0) +
    (collectionId ? 1 : 0) +
    (tagId ? 1 : 0);

  return (
    <div>
      <header className="yt-page-header" style={{ marginBottom: 12 }}>
        <h1 className="yt-page-title">Thư viện</h1>

        <div className="yt-page-header-actions">
          <select
            id="library-sort"
            className="yt-select"
            aria-label="Sắp xếp thư viện"
            value={sort}
            onChange={(e) => {
              setSort(e.target.value);
              setPage(1);
            }}
          >
            {SORT_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>

          <button
            type="button"
            className={`yt-chip ${filtersOpen || activeAdvancedFilterCount > 0 ? 'is-active' : ''}`}
            aria-expanded={filtersOpen}
            onClick={() => setFiltersOpen((o) => !o)}
          >
            <SlidersHorizontal size={15} aria-hidden="true" />
            <span>{activeAdvancedFilterCount > 0 ? `Bộ lọc (${activeAdvancedFilterCount})` : 'Bộ lọc'}</span>
          </button>

          <button
            type="button"
            className="yt-chip"
            onClick={() => setViewMode((v) => (v === 'grid' ? 'list' : 'grid'))}
            aria-label={viewMode === 'grid' ? 'Chuyển sang dạng danh sách gọn' : 'Chuyển sang dạng lưới'}
          >
            {viewMode === 'grid' ? <List size={15} aria-hidden="true" /> : <LayoutGrid size={15} aria-hidden="true" />}
            <span>{viewMode === 'grid' ? 'Danh sách' : 'Lưới'}</span>
          </button>
        </div>
      </header>

      <div className="yt-chips-scroll" style={{ marginBottom: '14px' }} role="group" aria-label="Định dạng và yêu thích">
        <button
          type="button"
          className={`yt-chip ${orientation === '' && !favoriteOnly ? 'is-active' : ''}`}
          aria-pressed={orientation === '' && !favoriteOnly}
          onClick={() => {
            setOrientation('');
            setFavoriteOnly(false);
            setPage(1);
          }}
        >
          Tất cả
        </button>
        <button
          type="button"
          className={`yt-chip ${orientation === 'landscape' ? 'is-active' : ''}`}
          aria-pressed={orientation === 'landscape'}
          onClick={() => {
            setOrientation((o) => (o === 'landscape' ? '' : 'landscape'));
            setPage(1);
          }}
        >
          Video 16:9
        </button>
        <button
          type="button"
          className={`yt-chip ${orientation === 'portrait' ? 'is-active' : ''}`}
          aria-pressed={orientation === 'portrait'}
          onClick={() => {
            setOrientation((o) => (o === 'portrait' ? '' : 'portrait'));
            setPage(1);
          }}
        >
          Shorts 9:16
        </button>
        <button
          type="button"
          className={`yt-chip ${favoriteOnly ? 'is-active' : ''}`}
          aria-pressed={favoriteOnly}
          onClick={() => {
            setFavoriteOnly((f) => !f);
            setPage(1);
          }}
        >
          Yêu thích
        </button>
      </div>

      <form
        className={`yt-filter-bar ${appliedQuery || filtersOpen ? '' : 'yt-desktop-only'}`}
        style={{ marginBottom: 14 }}
        onSubmit={handleSearchSubmit}
      >
        <div className="yt-filter-search-wrap yt-desktop-only">
          <label className="sr-only" htmlFor="library-search">
            Tìm theo tiêu đề, ghi chú hoặc tên tệp
          </label>
          <TextField
            id="library-search"
            type="search"
            size="small"
            fullWidth
            placeholder="Tìm trong thư viện..."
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
            aria-label="Tìm kiếm thư viện"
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

        <AnimatePresence initial={false}>
          {filtersOpen && (
            <motion.div
              key="library-filters"
              initial={{ opacity: 0, y: -6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={PANEL_TRANSITION}
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))',
                gap: '12px',
                alignItems: 'end',
              }}
            >
              <div className="field">
                <label className="field-label" htmlFor="library-collection">
                  Danh sách phát
                </label>
                <select
                  id="library-collection"
                  className="yt-select"
                  value={collectionId}
                  onChange={(e) => {
                    setCollectionId(e.target.value);
                    setPage(1);
                  }}
                >
                  <option value="">Tất cả danh sách</option>
                  {collections.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="field">
                <label className="field-label" htmlFor="library-tag">
                  Thẻ
                </label>
                <select
                  id="library-tag"
                  className="yt-select"
                  value={tagId}
                  onChange={(e) => {
                    setTagId(e.target.value);
                    setPage(1);
                  }}
                >
                  <option value="">Tất cả thẻ</option>
                  {tags.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="field">
                <label className="field-label" htmlFor="library-status">
                  Trạng thái video
                </label>
                <select
                  id="library-status"
                  className="yt-select"
                  value={statusFilter}
                  onChange={(e) => {
                    setStatusFilter(e.target.value);
                    setPage(1);
                  }}
                >
                  <option value="">Tất cả trạng thái</option>
                  <option value="ready">Sẵn sàng</option>
                  <option value="processing_metadata">Đang đọc thông số</option>
                  <option value="metadata_error">Lỗi thông số</option>
                  <option value="missing_file">Thiếu tệp gốc</option>
                </select>
              </div>

              <div className="field">
                <label className="field-label" htmlFor="library-poster">
                  Ảnh bìa
                </label>
                <select
                  id="library-poster"
                  className="yt-select"
                  value={posterFilter}
                  onChange={(e) => {
                    setPosterFilter(e.target.value);
                    setPage(1);
                  }}
                >
                  <option value="">Tất cả ảnh bìa</option>
                  <option value="ready">Đã có ảnh bìa</option>
                  <option value="missing">Thiếu / Lỗi ảnh bìa</option>
                </select>
              </div>

              <Button type="button" size="small" onClick={resetFilters}>
                Xóa bộ lọc
              </Button>
            </motion.div>
          )}
        </AnimatePresence>
      </form>

      {loading && (
        <MediaGridSkeleton
          count={8}
          label="Đang tải danh sách video"
          variant={viewMode === 'list' ? 'list' : orientation === 'portrait' ? 'portrait' : 'grid'}
        />
      )}

      {!loading && error && (
        <StatePanel
          kind={error.offline ? 'offline' : 'error'}
          title={error.offline ? 'Ngoại tuyến' : 'Lỗi truy vấn thư viện'}
          message={error.message}
          onRetry={() => void loadPage()}
        />
      )}

      {!loading && !error && items.length === 0 && (
        <StatePanel
          kind="empty"
          title="Không có video phù hợp"
          message="Hãy điều chỉnh bộ lọc hoặc tải thêm video ở mục Tải lên."
        />
      )}

      {!loading && !error && items.length > 0 && (
        <>
          <div
            className={
              viewMode === 'list'
                ? 'upload-list'
                : orientation === 'portrait'
                  ? 'yt-shorts-grid'
                  : 'yt-grid'
            }
            style={viewMode === 'list' ? { marginTop: 0, gap: '10px' } : undefined}
          >
            {items.map((item, idx) =>
              orientation === 'portrait' && viewMode === 'grid' ? (
                <ShortCard
                  key={item.id}
                  item={item}
                  priority={idx < 4}
                  highlighted={focusedMediaId === item.id}
                  linkState={{
                    fromLibrary: true,
                    librarySearch: currentSearchString,
                    focusMediaId: item.id,
                    pageItems: items,
                  }}
                />
              ) : (
                <MediaCard
                  key={item.id}
                  item={item}
                  priority={idx < 4}
                  compact={viewMode === 'list'}
                  highlighted={focusedMediaId === item.id}
                  linkState={{
                    fromLibrary: true,
                    librarySearch: currentSearchString,
                    focusMediaId: item.id,
                    pageItems: items,
                  }}
                />
              ),
            )}
          </div>

          <PaginationBar
            page={page}
            totalPages={totalPages}
            totalItems={totalItems}
            limit={limit}
            pageSizeOptions={[12, 24, 48]}
            itemLabel="video"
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
