import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, Card, LinearProgress, Paper } from '@mui/material';
import { FolderOpen, Play, Upload } from 'lucide-react';
import { ApiError, OfflineError, api, resolveApiUrl } from '../api/client';
import type { Collection, ContinueWatchingItem, MediaItem } from '../api/types';
import { MediaCard } from '../components/MediaCard';
import { MediaGridSkeleton } from '../components/PageMotion';
import { StatePanel } from '../components/StatePanel';
import { formatDuration } from '../utils/format';

export function HomePage() {
  const [continueItems, setContinueItems] = useState<ContinueWatchingItem[]>([]);
  const [recentItems, setRecentItems] = useState<MediaItem[]>([]);
  const [pinnedCollections, setPinnedCollections] = useState<Collection[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ offline: boolean; message: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [cwRes, recentRes, colRes] = await Promise.all([
        api.getContinueWatching(8),
        api.listMedia({ limit: 8, sort: 'newest' }),
        api.listCollections(),
      ]);
      setContinueItems(cwRes.items || []);
      setRecentItems(recentRes.items || []);
      setPinnedCollections((colRes.items || []).filter((c) => c.pinned));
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
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div>
      <header className="page-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
          <span className="chip" aria-hidden="true">
            <Play size={20} />
          </span>
          <h1 className="page-title">Trang chủ</h1>
        </div>
        <Button
          component={Link}
          to="/upload"
          variant="contained"
          color="primary"
          startIcon={<Upload size={18} aria-hidden="true" />}
        >
          Tải video / Drive
        </Button>
      </header>

      {loading && <MediaGridSkeleton count={4} label="Đang tải thư viện" />}

      {!loading && error && (
        <StatePanel
          kind={error.offline ? 'offline' : 'error'}
          title={error.offline ? 'Ngoại tuyến' : 'Lỗi tải Trang chủ'}
          message={error.message}
          onRetry={() => void load()}
        />
      )}

      {!loading && !error && (
        <>
          {continueItems.length > 0 && (
            <section className="section-block" aria-labelledby="cw-heading">
              <div className="section-header">
                <h2 id="cw-heading" className="section-title">
                  Tiếp tục xem
                </h2>
              </div>
              <div className="media-rail">
                {continueItems.map((cw) => {
                  const pct =
                    cw.duration_ms > 0 ? Math.min(100, Math.round((cw.position_ms / cw.duration_ms) * 100)) : 0;
                  return (
                    <Card key={cw.media_id} component="article" className="media-card">
                      <Link
                        to={`/watch/${cw.media_id}`}
                        className="media-card-link"
                        aria-label={`Xem tiếp ${cw.title}`}
                      >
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
                              <span className="chip chip--sm" aria-hidden="true">
                                <Play size={18} />
                              </span>
                              <span>Xem tiếp</span>
                            </div>
                          )}
                          {cw.duration_ms > 0 && (
                            <span className="poster-duration tabular">
                              {formatDuration(cw.position_ms)} / {formatDuration(cw.duration_ms)}
                            </span>
                          )}
                        </div>
                        {cw.duration_ms > 0 && (
                          <div style={{ marginTop: '10px' }}>
                            <LinearProgress
                              variant="determinate"
                              value={pct}
                              aria-label="Tiến độ xem dở"
                            />
                          </div>
                        )}
                        <h3 className="media-title">{cw.title}</h3>
                      </Link>
                    </Card>
                  );
                })}
              </div>
            </section>
          )}

          {pinnedCollections.length > 0 && (
            <section className="section-block" aria-labelledby="pinned-heading">
              <div className="section-header">
                <h2 id="pinned-heading" className="section-title">
                  Bộ sưu tập đã ghim
                </h2>
                <Button component={Link} to="/collections" size="small">
                  Quản lý
                </Button>
              </div>
              <div className="collection-rail">
                {pinnedCollections.map((col, idx) => (
                  <Paper
                    key={col.id}
                    component={Link}
                    to={`/library?collection_id=${encodeURIComponent(col.id)}`}
                    className="card"
                    style={{
                      textDecoration: 'none',
                      color: 'inherit',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '14px',
                    }}
                  >
                    <span className={idx % 2 === 0 ? 'chip' : 'chip chip--pink'} aria-hidden="true">
                      <FolderOpen size={18} />
                    </span>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0 }}>
                      <span style={{ fontWeight: 600, color: 'var(--neu-heading)' }}>{col.name}</span>
                      <span className="tabular" style={{ color: 'var(--neu-text)', fontSize: '0.86rem' }}>
                        {col.item_count ?? 0} video
                      </span>
                    </div>
                  </Paper>
                ))}
              </div>
            </section>
          )}

          <section className="section-block" aria-labelledby="recent-heading">
            <div className="section-header">
              <h2 id="recent-heading" className="section-title">
                Mới thêm gần đây
              </h2>
              <Button component={Link} to="/library" size="small">
                Xem tất cả
              </Button>
            </div>

            {recentItems.length === 0 ? (
              <StatePanel
                kind="empty"
                title="Kho video chưa có dữ liệu"
                message="Hãy tải video lên, dán liên kết thư mục Google Drive ở mục Tải lên, hoặc chạy quét thư viện trong Hệ thống."
              />
            ) : (
              <div className="media-grid media-grid--compact-mobile">
                {recentItems.map((item, idx) => (
                  <MediaCard key={item.id} item={item} priority={idx < 4} />
                ))}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
