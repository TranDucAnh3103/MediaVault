import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@mui/material';
import { BookOpen, Film, Image as ImageIcon, Play, Smartphone, Upload } from 'lucide-react';
import { ApiError, OfflineError, api, resolveApiUrl } from '../api/client';
import type { Collection, ComicItem, ContinueWatchingItem, ImageItem, MediaItem } from '../api/types';
import { ComicCard } from '../components/ComicCard';
import { ImageCard } from '../components/ImageCard';
import { MediaCard } from '../components/MediaCard';
import { MediaGridSkeleton } from '../components/PageMotion';
import { ShortCard } from '../components/ShortCard';
import { StatePanel } from '../components/StatePanel';
import { formatDuration } from '../utils/format';
import { buildViewerNavState } from '../utils/listRollback';
import { savePageRelatedVideos } from '../utils/libraryNav';
import { SORT_OPTIONS, isPortraitMedia } from '../utils/mediaAspect';

type HomeFilter =
  | { kind: 'all' }
  | { kind: 'landscape' }
  | { kind: 'portrait' }
  | { kind: 'favorite' }
  | { kind: 'collection'; id: string; name: string };

export function HomePage() {
  const [filter, setFilter] = useState<HomeFilter>({ kind: 'all' });
  const [sort, setSort] = useState('newest');

  const [continueItems, setContinueItems] = useState<ContinueWatchingItem[]>([]);
  const [shortsItems, setShortsItems] = useState<MediaItem[]>([]);
  const [videoItems, setVideoItems] = useState<MediaItem[]>([]);
  const [comicItems, setComicItems] = useState<ComicItem[]>([]);
  const [imageItems, setImageItems] = useState<ImageItem[]>([]);
  const [collections, setCollections] = useState<Collection[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ offline: boolean; message: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const colPromise = api.listCollections().catch(() => ({ items: [] as Collection[] }));

      if (filter.kind === 'all') {
        const [cwRes, landscapeRes, shortsRes, comicRes, imageRes, colRes] = await Promise.all([
          api.getContinueWatching(8),
          api.listMedia({ limit: 16, sort, orientation: 'landscape' }),
          api.listMedia({ limit: 6, sort, orientation: 'portrait' }),
          api.listComics({ limit: 6, sort: 'newest' }).catch(() => ({ items: [] as ComicItem[] })),
          api.listImages({ limit: 6, sort: 'newest' }).catch(() => ({ items: [] as ImageItem[] })),
          colPromise,
        ]);
        setContinueItems(cwRes.items || []);
        const nextVideos = landscapeRes.items || [];
        setVideoItems(nextVideos);
        savePageRelatedVideos(nextVideos);
        setShortsItems(shortsRes.items || []);
        setComicItems(comicRes.items || []);
        setImageItems(imageRes.items || []);
        setCollections(colRes.items || []);
      } else if (filter.kind === 'portrait') {
        const [res, colRes] = await Promise.all([
          api.listMedia({ limit: 24, sort, orientation: 'portrait' }),
          colPromise,
        ]);
        setContinueItems([]);
        setShortsItems(res.items || []);
        setVideoItems([]);
        setComicItems([]);
        setImageItems([]);
        setCollections(colRes.items || []);
      } else {
        const [res, colRes] = await Promise.all([
          api.listMedia({
            limit: 24,
            sort,
            orientation: filter.kind === 'landscape' ? 'landscape' : undefined,
            favorite: filter.kind === 'favorite' ? true : undefined,
            collectionId: filter.kind === 'collection' ? filter.id : undefined,
          }),
          colPromise,
        ]);
        setContinueItems([]);
        setShortsItems([]);
        const nextVideos = res.items || [];
        setVideoItems(nextVideos);
        savePageRelatedVideos(nextVideos);
        setComicItems([]);
        setImageItems([]);
        setCollections(colRes.items || []);
      }
    } catch (err) {
      if (err instanceof OfflineError) {
        setError({ offline: true, message: 'Không thể kết nối máy chủ khi đang ngoại tuyến.' });
      } else if (err instanceof ApiError) {
        setError({ offline: false, message: err.message });
      } else {
        setError({ offline: false, message: 'Không thể tải dữ liệu Trang chủ.' });
      }
    } finally {
      setLoading(false);
    }
  }, [filter, sort]);

  useEffect(() => {
    void load();
  }, [load]);

  const libraryLink = (() => {
    const sp = new URLSearchParams();
    if (sort !== 'newest') sp.set('sort', sort);
    if (filter.kind === 'landscape') sp.set('orientation', 'landscape');
    if (filter.kind === 'portrait') sp.set('orientation', 'portrait');
    if (filter.kind === 'favorite') sp.set('favorite', 'true');
    if (filter.kind === 'collection') sp.set('collection_id', filter.id);
    const qs = sp.toString();
    return qs ? `/library?${qs}` : '/library';
  })();

  const isEmptyAll =
    filter.kind === 'all' &&
    continueItems.length === 0 &&
    shortsItems.length === 0 &&
    videoItems.length === 0 &&
    comicItems.length === 0;

  return (
    <div>
      <h1 className="sr-only">Trang chủ MediaVault</h1>

      <div className="yt-chips-bar" role="region" aria-label="Lọc nhanh trang chủ">
        <div className="yt-chips-scroll">
          <button
            type="button"
            className={`yt-chip ${filter.kind === 'all' ? 'is-active' : ''}`}
            aria-pressed={filter.kind === 'all'}
            onClick={() => setFilter({ kind: 'all' })}
          >
            Tất cả
          </button>
          <button
            type="button"
            className={`yt-chip ${filter.kind === 'landscape' ? 'is-active' : ''}`}
            aria-pressed={filter.kind === 'landscape'}
            onClick={() => setFilter({ kind: 'landscape' })}
          >
            Video 16:9
          </button>
          <button
            type="button"
            className={`yt-chip ${filter.kind === 'portrait' ? 'is-active' : ''}`}
            aria-pressed={filter.kind === 'portrait'}
            onClick={() => setFilter({ kind: 'portrait' })}
          >
            Shorts 9:16
          </button>
          <button
            type="button"
            className={`yt-chip ${filter.kind === 'favorite' ? 'is-active' : ''}`}
            aria-pressed={filter.kind === 'favorite'}
            onClick={() => setFilter({ kind: 'favorite' })}
          >
            Yêu thích
          </button>
          {collections.map((col) => {
            const active = filter.kind === 'collection' && filter.id === col.id;
            return (
              <button
                key={col.id}
                type="button"
                className={`yt-chip ${active ? 'is-active' : ''}`}
                aria-pressed={active}
                onClick={() => setFilter({ kind: 'collection', id: col.id, name: col.name })}
              >
                {col.name}
              </button>
            );
          })}
        </div>

        <label className="yt-sort-wrap">
          <span className="sr-only">Sắp xếp video</span>
          <select
            className="yt-select"
            aria-label="Sắp xếp trang chủ"
            value={sort}
            onChange={(e) => setSort(e.target.value)}
          >
            {SORT_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      {loading && <MediaGridSkeleton count={8} label="Đang tải trang chủ" />}

      {!loading && error && (
        <StatePanel
          kind={error.offline ? 'offline' : 'error'}
          title={error.offline ? 'Ngoại tuyến' : 'Lỗi tải Trang chủ'}
          message={error.message}
          onRetry={() => void load()}
        />
      )}

      {!loading && !error && isEmptyAll && (
        <StatePanel
          kind="empty"
          title="Kho video chưa có dữ liệu"
          message="Hãy tải video lên, nhập thư mục Google Drive ở mục Tải lên, hoặc chạy quét thư viện trong Hệ thống."
        />
      )}

      {!loading && !error && !isEmptyAll && filter.kind === 'all' && (
        <>
          {continueItems.length > 0 && (
            <section className="yt-section" aria-labelledby="cw-heading">
              <div className="yt-section-header">
                <h2 id="cw-heading" className="yt-section-title">
                  <Play size={18} aria-hidden="true" />
                  <span>Tiếp tục xem</span>
                </h2>
                <Link to="/history" className="yt-chip">
                  Lịch sử xem
                </Link>
              </div>
              <div className="yt-rail">
                {continueItems.map((cw) => {
                  const pct =
                    cw.duration_ms > 0 ? Math.min(100, Math.round((cw.position_ms / cw.duration_ms) * 100)) : 0;
                  const targetPath = isPortraitMedia(cw) ? `/shorts/${cw.media_id}` : `/watch/${cw.media_id}`;
                  return (
                    <article key={cw.media_id} className="media-card">
                      <Link to={targetPath} className="media-card-link" aria-label={`Xem tiếp ${cw.title}`}>
                        <div className="poster-frame">
                          {cw.poster_url ? (
                            <img
                              className="poster-img"
                              src={resolveApiUrl(cw.poster_url)}
                              alt={`Ảnh bìa ${cw.title}`}
                              width={640}
                              height={360}
                              decoding="async"
                            />
                          ) : (
                            <div className="poster-placeholder">
                              <Play size={20} aria-hidden="true" />
                              <span>Xem tiếp</span>
                            </div>
                          )}
                          {cw.duration_ms > 0 && (
                            <span className="poster-duration tabular">
                              {formatDuration(cw.position_ms)} / {formatDuration(cw.duration_ms)}
                            </span>
                          )}
                          {cw.duration_ms > 0 && (
                            <div className="yt-progress-track" aria-hidden="true">
                              <div className="yt-progress-fill" style={{ width: `${pct}%` }} />
                            </div>
                          )}
                        </div>
                        <h3 className="media-title">{cw.title}</h3>
                      </Link>
                    </article>
                  );
                })}
              </div>
            </section>
          )}

          {shortsItems.length > 0 && (
            <section className="yt-section" aria-labelledby="shorts-shelf-heading">
              <div className="yt-section-header">
                <h2 id="shorts-shelf-heading" className="yt-section-title">
                  <Smartphone size={18} style={{ color: 'var(--yt-red)' }} aria-hidden="true" />
                  <span>Shorts</span>
                </h2>
                <Link to="/shorts" className="yt-chip">
                  Xem tất cả
                </Link>
              </div>
              <div className="yt-shorts-shelf">
                {shortsItems.map((item, idx) => (
                  <ShortCard key={item.id} item={item} priority={idx < 4} />
                ))}
              </div>
            </section>
          )}

          {videoItems.length > 0 && (
            <section className="yt-section" aria-labelledby="recent-heading">
              <div className="yt-section-header">
                <h2 id="recent-heading" className="yt-section-title">
                  <Film size={18} aria-hidden="true" />
                  <span>Video 16:9</span>
                </h2>
                <Link to={libraryLink} className="yt-chip">
                  Xem tất cả
                </Link>
              </div>
              <div className="yt-grid yt-home-feed">
                {videoItems.map((item, idx) => (
                  <MediaCard
                    key={item.id}
                    item={item}
                    priority={idx < 4}
                    linkState={{ pageItems: videoItems }}
                  />
                ))}
              </div>
            </section>
          )}

          {comicItems.length > 0 && (
            <section className="yt-section" aria-labelledby="recent-comics-heading">
              <div className="yt-section-header">
                <h2 id="recent-comics-heading" className="yt-section-title">
                  <BookOpen size={18} aria-hidden="true" />
                  <span>Truyện mới thêm</span>
                </h2>
                <Link to="/comics" className="yt-chip">
                  Xem tất cả
                </Link>
              </div>
              <div className="yt-comics-grid">
                {comicItems.map((comic, idx) => (
                  <ComicCard
                    key={comic.id}
                    item={comic}
                    priority={idx < 4}
                    linkState={buildViewerNavState({ kind: 'comic', route: '/comics', focusId: comic.id })}
                  />
                ))}
              </div>
            </section>
          )}

          {imageItems.length > 0 && (
            <section className="yt-home-section" aria-labelledby="recent-images-heading">
              <div className="yt-section-header">
                <h2 id="recent-images-heading" className="yt-section-title">
                  <ImageIcon size={18} aria-hidden="true" />
                  <span>Hình ảnh mới thêm</span>
                </h2>
                <Link to="/images" className="yt-chip">
                  Xem tất cả
                </Link>
              </div>
              <div className="yt-comics-grid">
                {imageItems.map((img, idx) => (
                  <ImageCard
                    key={img.id}
                    item={img}
                    priority={idx < 4}
                    linkState={buildViewerNavState({ kind: 'image', route: '/images', focusId: img.id })}
                  />
                ))}
              </div>
            </section>
          )}
        </>
      )}

      {!loading && !error && filter.kind !== 'all' && (
        <section className="yt-section" aria-labelledby="filtered-heading">
          <div className="yt-section-header">
            <h2 id="filtered-heading" className="yt-section-title">
              {filter.kind === 'landscape'
                ? 'Video 16:9'
                : filter.kind === 'portrait'
                  ? 'Shorts 9:16'
                  : filter.kind === 'favorite'
                    ? 'Video yêu thích'
                    : filter.name}
            </h2>
            <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
              {filter.kind === 'portrait' && shortsItems.length > 0 && (
                <Button component={Link} to={`/shorts/${shortsItems[0].id}`} size="small" variant="contained" color="primary">
                  Phát dạng Shorts
                </Button>
              )}
              <Link to={libraryLink} className="yt-chip">
                Mở trong Thư viện
              </Link>
            </div>
          </div>

          {filter.kind === 'portrait' ? (
            shortsItems.length === 0 ? (
              <StatePanel
                kind="empty"
                title="Chưa có video dọc 9:16"
                message="Tải lên video khung hình dọc (chiều cao lớn hơn chiều rộng) để xem ở chế độ Shorts."
              />
            ) : (
              <div className="yt-shorts-grid">
                {shortsItems.map((item, idx) => (
                  <ShortCard key={item.id} item={item} priority={idx < 6} />
                ))}
              </div>
            )
          ) : videoItems.length === 0 ? (
            <StatePanel
              kind="empty"
              title="Không có video nào trong mục này"
              message="Hãy thêm video mới hoặc chọn bộ lọc khác."
              onRetry={() => setFilter({ kind: 'all' })}
              retryLabel="Về tất cả"
            />
          ) : (
            <div className="yt-grid">
              {videoItems.map((item, idx) => (
                <MediaCard
                  key={item.id}
                  item={item}
                  priority={idx < 4}
                  linkState={{ pageItems: videoItems }}
                />
              ))}
            </div>
          )}

          {filter.kind === 'landscape' && videoItems.length === 0 && (
            <div style={{ marginTop: '16px' }}>
              <Button component={Link} to="/upload" startIcon={<Upload size={16} aria-hidden="true" />}>
                Tải video lên
              </Button>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
