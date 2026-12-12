import React, { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { AnimatePresence, motion } from 'motion/react';
import { Button, Checkbox, FormControlLabel, Paper, Select, TextField } from '@mui/material';
import { Film, LayoutGrid, List, Search, SlidersHorizontal } from 'lucide-react';
import { ApiError, OfflineError, api } from '../api/client';
import type { Collection, MediaItem, Tag } from '../api/types';
import { MediaCard } from '../components/MediaCard';
import { MediaGridSkeleton } from '../components/PageMotion';
import { StatePanel } from '../components/StatePanel';
import { PANEL_TRANSITION } from '../theme/motionTokens';
import { isImeComposing } from '../utils/format';

export function LibraryPage() {
  const [searchParams, setSearchParams] = useSearchParams();

  const [queryInput, setQueryInput] = useState(searchParams.get('q') || '');
  const [appliedQuery, setAppliedQuery] = useState(searchParams.get('q') || '');
  const [sort, setSort] = useState(searchParams.get('sort') || 'newest');
  const [statusFilter, setStatusFilter] = useState(searchParams.get('status') || '');
  const [collectionId, setCollectionId] = useState(searchParams.get('collection_id') || '');
  const [tagId, setTagId] = useState(searchParams.get('tag_id') || '');
  const [favoriteOnly, setFavoriteOnly] = useState(searchParams.get('favorite') === 'true');

  const [filtersOpen, setFiltersOpen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 768 : true,
  );
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');

  const [items, setItems] = useState<MediaItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | undefined>(undefined);
  const [hasMore, setHasMore] = useState(false);
  const [collections, setCollections] = useState<Collection[]>([]);
  const [tags, setTags] = useState<Tag[]>([]);

  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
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

  const loadPage = useCallback(
    async (cursor?: string) => {
      if (cursor) {
        setLoadingMore(true);
      } else {
        setLoading(true);
      }
      setError(null);
      try {
        const res = await api.listMedia({
          cursor,
          limit: 24,
          sort,
          status: statusFilter || undefined,
          collectionId: collectionId || undefined,
          tagId: tagId || undefined,
          favorite: favoriteOnly || undefined,
          q: appliedQuery || undefined,
        });
        setItems((prev) => (cursor ? [...prev, ...(res.items || [])] : res.items || []));
        setNextCursor(res.next_cursor);
        setHasMore(res.has_more);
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
        setLoadingMore(false);
      }
    },
    [appliedQuery, sort, statusFilter, collectionId, tagId, favoriteOnly],
  );

  useEffect(() => {
    const next = new URLSearchParams();
    if (appliedQuery) next.set('q', appliedQuery);
    if (sort && sort !== 'newest') next.set('sort', sort);
    if (statusFilter) next.set('status', statusFilter);
    if (collectionId) next.set('collection_id', collectionId);
    if (tagId) next.set('tag_id', tagId);
    if (favoriteOnly) next.set('favorite', 'true');
    setSearchParams(next, { replace: true });
    void loadPage(undefined);
  }, [appliedQuery, sort, statusFilter, collectionId, tagId, favoriteOnly, loadPage, setSearchParams]);

  function handleSearchSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = queryInput.trim();
    if (trimmed === appliedQuery) {
      void loadPage(undefined);
    } else {
      setAppliedQuery(trimmed);
    }
  }

  const activeFilterCount =
    (statusFilter ? 1 : 0) +
    (collectionId ? 1 : 0) +
    (tagId ? 1 : 0) +
    (favoriteOnly ? 1 : 0) +
    (sort !== 'newest' ? 1 : 0);

  return (
    <div>
      <header className="page-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
          <span className="chip chip--pink" aria-hidden="true">
            <Film size={20} />
          </span>
          <h1 className="page-title">Thư viện</h1>
        </div>

        <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
          <Button
            type="button"
            size="small"
            onClick={() => setViewMode((v) => (v === 'grid' ? 'list' : 'grid'))}
            aria-label={viewMode === 'grid' ? 'Chuyển sang dạng danh sách gọn' : 'Chuyển sang dạng lưới'}
            startIcon={viewMode === 'grid' ? <List size={15} aria-hidden="true" /> : <LayoutGrid size={15} aria-hidden="true" />}
          >
            {viewMode === 'grid' ? 'Danh sách' : 'Lưới'}
          </Button>
          <Button
            type="button"
            size="small"
            className="mobile-filter-toggle"
            aria-expanded={filtersOpen}
            onClick={() => setFiltersOpen((o) => !o)}
            startIcon={<SlidersHorizontal size={15} aria-hidden="true" />}
          >
            {activeFilterCount > 0 ? `Bộ lọc (${activeFilterCount})` : 'Bộ lọc'}
          </Button>
        </div>
      </header>

      <Paper component="form" className="toolbar" onSubmit={handleSearchSubmit}>
        <div className="field" style={{ gridColumn: '1 / -1' }}>
          <label className="field-label" htmlFor="library-search">
            Tìm theo tiêu đề hoặc tên tệp
          </label>
          <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
            <TextField
              id="library-search"
              type="search"
              size="small"
              fullWidth
              placeholder="Nhập từ khóa tìm kiếm..."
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
              aria-label="Tìm kiếm thư viện"
              startIcon={<Search size={16} aria-hidden="true" />}
            >
              Tìm
            </Button>
          </div>
        </div>

        <AnimatePresence initial={false}>
          {filtersOpen && (
            <motion.div
              key="library-filters"
              initial={{ opacity: 0, y: -6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={PANEL_TRANSITION}
              style={{
                gridColumn: '1 / -1',
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
                gap: '14px',
                alignItems: 'end',
              }}
            >
              <div className="field">
                <label className="field-label" htmlFor="library-sort">
                  Sắp xếp
                </label>
                <Select
                  native
                  size="small"
                  inputProps={{ id: 'library-sort' }}
                  value={sort}
                  onChange={(e) => setSort(e.target.value)}
                >
                  <option value="newest">Mới nhất</option>
                  <option value="oldest">Cũ nhất</option>
                  <option value="title_asc">Tên A–Z</option>
                  <option value="title_desc">Tên Z–A</option>
                </Select>
              </div>

              <div className="field">
                <label className="field-label" htmlFor="library-status">
                  Trạng thái
                </label>
                <Select
                  native
                  size="small"
                  inputProps={{ id: 'library-status' }}
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                >
                  <option value="">Tất cả trạng thái</option>
                  <option value="ready">Sẵn sàng</option>
                  <option value="processing_metadata">Đang đọc thông số</option>
                  <option value="metadata_error">Lỗi thông số</option>
                  <option value="missing_file">Thiếu tệp gốc</option>
                </Select>
              </div>

              <div className="field">
                <label className="field-label" htmlFor="library-collection">
                  Bộ sưu tập
                </label>
                <Select
                  native
                  size="small"
                  inputProps={{ id: 'library-collection' }}
                  value={collectionId}
                  onChange={(e) => setCollectionId(e.target.value)}
                >
                  <option value="">Tất cả bộ sưu tập</option>
                  {collections.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </Select>
              </div>

              <div className="field">
                <label className="field-label" htmlFor="library-tag">
                  Thẻ
                </label>
                <Select
                  native
                  size="small"
                  inputProps={{ id: 'library-tag' }}
                  value={tagId}
                  onChange={(e) => setTagId(e.target.value)}
                >
                  <option value="">Tất cả thẻ</option>
                  {tags.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </Select>
              </div>

              <FormControlLabel
                control={
                  <Checkbox
                    checked={favoriteOnly}
                    onChange={(e) => setFavoriteOnly(e.target.checked)}
                  />
                }
                label="Chỉ mục yêu thích"
                style={{ minHeight: '44px', marginLeft: 0 }}
              />
            </motion.div>
          )}
        </AnimatePresence>
      </Paper>

      {loading && <MediaGridSkeleton count={6} label="Đang tải danh sách video" />}

      {!loading && error && (
        <StatePanel
          kind={error.offline ? 'offline' : 'error'}
          title={error.offline ? 'Ngoại tuyến' : 'Lỗi truy vấn thư viện'}
          message={error.message}
          onRetry={() => void loadPage(undefined)}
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
                : 'media-grid media-grid--compact-mobile'
            }
            style={viewMode === 'list' ? { marginTop: 0, gap: '12px' } : undefined}
          >
            {items.map((item, idx) => (
              <MediaCard
                key={item.id}
                item={item}
                priority={idx < 4}
                compact={viewMode === 'list'}
              />
            ))}
          </div>

          {hasMore && nextCursor && (
            <div style={{ marginTop: '28px', display: 'flex', justifyContent: 'center' }}>
              <Button
                type="button"
                disabled={loadingMore}
                onClick={() => void loadPage(nextCursor)}
              >
                {loadingMore ? 'Đang tải thêm...' : 'Tải thêm video'}
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
