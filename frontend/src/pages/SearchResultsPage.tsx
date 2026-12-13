import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { BookOpen, Film, Image as ImageIcon, Search, Smartphone } from 'lucide-react';
import { ApiError, OfflineError } from '../api/client';
import type { UnifiedSearchResponse } from '../api/types';
import { ComicCard } from '../components/ComicCard';
import { ImageCard } from '../components/ImageCard';
import { MediaCard } from '../components/MediaCard';
import { PaginationBar } from '../components/PaginationBar';
import { MediaGridSkeleton } from '../components/PageMotion';
import { ShortCard } from '../components/ShortCard';
import { StatePanel } from '../components/StatePanel';
import { buildViewerNavState } from '../utils/listRollback';
import { runUnifiedSearch, type SearchScope } from '../modules/search/searchEngine';

const SCOPE_TABS: Array<{ key: SearchScope; label: string }> = [
  { key: 'all', label: 'Tất cả' },
  { key: 'video', label: 'Video 16:9' },
  { key: 'short', label: 'Shorts' },
  { key: 'comic', label: 'Truyện' },
  { key: 'image', label: 'Hình ảnh' },
];

export function SearchResultsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const q = (searchParams.get('q') || '').trim();
  const scope = ((searchParams.get('type') as SearchScope) || 'all');
  const page = Math.max(1, Number(searchParams.get('page') || '1') || 1);

  const [data, setData] = useState<UnifiedSearchResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<{ offline: boolean; message: string } | null>(null);

  const load = useCallback(async () => {
    if (!q) {
      setData(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const limit = scope === 'all' ? 8 : 24;
      const res = await runUnifiedSearch(q, { type: scope, page, limit });
      setData(res);
    } catch (err) {
      if (err instanceof OfflineError) {
        setError({ offline: true, message: 'Không thể tìm kiếm khi đang ngoại tuyến.' });
      } else if (err instanceof ApiError) {
        setError({ offline: false, message: err.message });
      } else {
        setError({ offline: false, message: 'Lỗi khi tìm kiếm nội dung.' });
      }
    } finally {
      setLoading(false);
    }
  }, [page, q, scope]);

  useEffect(() => {
    void load();
  }, [load]);

  function setScope(nextScope: SearchScope) {
    const sp = new URLSearchParams(searchParams);
    sp.set('type', nextScope);
    sp.set('page', '1');
    setSearchParams(sp);
  }

  function setPage(nextPage: number) {
    const sp = new URLSearchParams(searchParams);
    sp.set('page', String(nextPage));
    setSearchParams(sp);
  }

  const singleTotal =
    scope === 'video'
      ? data?.videos.total || 0
      : scope === 'short'
        ? data?.shorts.total || 0
        : scope === 'comic'
          ? data?.comics.total || 0
          : scope === 'image'
            ? data?.images.total || 0
            : data?.total || 0;

  return (
    <div className="yt-page-stack">
      <div className="yt-section-header" style={{ flexWrap: 'wrap', gap: '12px' }}>
        <div style={{ minWidth: 0, flex: '1 1 260px' }}>
          <h1 className="mv-page-heading" style={{ margin: '0 0 4px', fontSize: '1.35rem', display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Search size={20} aria-hidden="true" />
            <span>{q ? `Kết quả cho "${q}"` : 'Tìm kiếm hợp nhất'}</span>
          </h1>
          {data && (
            <p className="tabular" style={{ margin: 0, fontSize: '0.86rem', color: 'var(--text-secondary)' }}>
              Tổng {data.total} kết quả · {data.videos.total} Video · {data.shorts.total} Shorts · {data.comics.total} Truyện · {data.images.total} Hình ảnh
            </p>
          )}
        </div>

        <div className="yt-filter-chips" role="tablist" aria-label="Loại nội dung tìm kiếm">
          {SCOPE_TABS.map((t) => (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={scope === t.key}
              className={scope === t.key ? 'yt-chip is-active' : 'yt-chip'}
              onClick={() => setScope(t.key)}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {!q ? (
        <StatePanel
          kind="empty"
          title="Nhập từ khóa trên thanh tìm kiếm"
          message="Tìm nhanh Video 16:9, Shorts 9:16, Truyện tranh và Hình ảnh từ một ô tìm kiếm duy nhất trên thanh đầu trang."
        />
      ) : loading ? (
        <MediaGridSkeleton count={8} />
      ) : error ? (
        <StatePanel
          kind={error.offline ? 'offline' : 'error'}
          title="Không thể tải kết quả tìm kiếm"
          message={error.message}
        />
      ) : !data || data.total === 0 ? (
        <StatePanel
          kind="empty"
          title={`Không tìm thấy kết quả cho "${q}"`}
          message="Thử từ khóa ngắn hơn hoặc chuyển sang danh mục khác."
          action={
            <Link to="/library" className="yt-btn">
              Về Thư viện
            </Link>
          }
        />
      ) : (
        <div style={{ display: 'grid', gap: '24px' }}>
          {(scope === 'all' || scope === 'video') && data.videos.items.length > 0 && (
            <section>
              <div className="yt-section-header" style={{ marginBottom: '12px' }}>
                <h2 className="yt-section-title" style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <Film size={18} /> <span>Video 16:9 ({data.videos.total})</span>
                </h2>
                {scope === 'all' && data.videos.total > data.videos.items.length && (
                  <button type="button" className="yt-chip" onClick={() => setScope('video')}>
                    Xem tất cả Video
                  </button>
                )}
              </div>
              <div className="yt-grid">
                {data.videos.items.map((item) => (
                  <MediaCard
                    key={item.id}
                    item={item}
                    linkState={buildViewerNavState({ kind: 'video', route: '/library', focusId: item.id, q })}
                  />
                ))}
              </div>
            </section>
          )}

          {(scope === 'all' || scope === 'short') && data.shorts.items.length > 0 && (
            <section>
              <div className="yt-section-header" style={{ marginBottom: '12px' }}>
                <h2 className="yt-section-title" style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <Smartphone size={18} /> <span>Shorts 9:16 ({data.shorts.total})</span>
                </h2>
                {scope === 'all' && data.shorts.total > data.shorts.items.length && (
                  <button type="button" className="yt-chip" onClick={() => setScope('short')}>
                    Xem tất cả Shorts
                  </button>
                )}
              </div>
              <div className="yt-shorts-grid">
                {data.shorts.items.map((item) => (
                  <ShortCard key={item.id} item={item} />
                ))}
              </div>
            </section>
          )}

          {(scope === 'all' || scope === 'comic') && data.comics.items.length > 0 && (
            <section>
              <div className="yt-section-header" style={{ marginBottom: '12px' }}>
                <h2 className="yt-section-title" style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <BookOpen size={18} /> <span>Truyện ({data.comics.total})</span>
                </h2>
                {scope === 'all' && data.comics.total > data.comics.items.length && (
                  <button type="button" className="yt-chip" onClick={() => setScope('comic')}>
                    Xem tất cả Truyện
                  </button>
                )}
              </div>
              <div className="yt-comics-grid">
                {data.comics.items.map((comic) => (
                  <ComicCard
                    key={comic.id}
                    item={comic}
                    linkState={buildViewerNavState({ kind: 'comic', route: '/comics', focusId: comic.id, q })}
                  />
                ))}
              </div>
            </section>
          )}

          {(scope === 'all' || scope === 'image') && data.images.items.length > 0 && (
            <section>
              <div className="yt-section-header" style={{ marginBottom: '12px' }}>
                <h2 className="yt-section-title" style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <ImageIcon size={18} /> <span>Hình ảnh ({data.images.total})</span>
                </h2>
                {scope === 'all' && data.images.total > data.images.items.length && (
                  <button type="button" className="yt-chip" onClick={() => setScope('image')}>
                    Xem tất cả Hình ảnh
                  </button>
                )}
              </div>
              <div className="yt-comics-grid">
                {data.images.items.map((img) => (
                  <ImageCard
                    key={img.id}
                    item={img}
                    linkState={buildViewerNavState({ kind: 'image', route: '/images', focusId: img.id, q })}
                  />
                ))}
              </div>
            </section>
          )}

          {scope !== 'all' && Math.ceil(singleTotal / 24) > 1 && (
            <PaginationBar
              page={page}
              totalPages={Math.ceil(singleTotal / 24)}
              totalItems={singleTotal}
              limit={24}
              itemLabel="kết quả"
              onPageChange={setPage}
            />
          )}
        </div>
      )}
    </div>
  );
}
