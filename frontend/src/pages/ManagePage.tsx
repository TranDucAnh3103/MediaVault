import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Button } from '@mui/material';
import {
  BookOpen,
  Edit3,
  Film,
  Heart,
  Image as ImageIcon,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { ApiError, OfflineError, api, resolveApiUrl } from '../api/client';
import type { ComicItem, ImageItem, MediaItem } from '../api/types';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { ManageListSkeleton } from '../components/PageMotion';
import { PaginationBar } from '../components/PaginationBar';
import { StatePanel } from '../components/StatePanel';
import { formatBytes, formatDuration } from '../utils/format';
import { formatCompactDate, formatResolutionLabel, isPortraitMedia, SORT_OPTIONS } from '../utils/mediaAspect';

type ManageTab = 'videos' | 'comics' | 'images';

type PendingDeleteAction =
  | { kind: 'single-video'; item: MediaItem }
  | { kind: 'bulk-videos'; ids: string[]; totalBytes: number }
  | { kind: 'single-comic'; item: ComicItem }
  | { kind: 'bulk-comics'; ids: string[]; totalBytes: number }
  | { kind: 'single-image'; item: ImageItem }
  | { kind: 'bulk-images'; ids: string[]; totalBytes: number };

const COMIC_SORT_OPTIONS = SORT_OPTIONS.filter(
  (opt) => opt.value !== 'duration_desc' && opt.value !== 'duration_asc',
);

export function ManagePage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const rawTab = searchParams.get('tab');
  const initialTab: ManageTab = rawTab === 'comics' ? 'comics' : rawTab === 'images' ? 'images' : 'videos';
  const [tab, setTab] = useState<ManageTab>(initialTab);
  const tablistRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const active = tablistRef.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (active && typeof active.scrollIntoView === 'function') {
      active.scrollIntoView({ inline: 'nearest', block: 'nearest' });
    }
  }, [tab]);

  // Sync URL ?tab=...
  const urlTab: ManageTab = rawTab === 'comics' ? 'comics' : rawTab === 'images' ? 'images' : 'videos';
  useEffect(() => {
    if (urlTab !== tab) {
      setTab(urlTab);
    }
  }, [urlTab]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleSelectTab = (next: ManageTab) => {
    setTab(next);
    const params = new URLSearchParams(searchParams);
    params.set('tab', next);
    setSearchParams(params, { replace: true });
    setSelectedVideoIds([]);
    setSelectedComicIds([]);
    setSelectedImageIds([]);
    setNotice(null);
  };

  // Shared notice / confirm state
  const [notice, setNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const [pendingDelete, setPendingDelete] = useState<PendingDeleteAction | null>(null);
  const [deleting, setDeleting] = useState(false);

  // ---------------- Video CRUD state ----------------
  const [videoSort, setVideoSort] = useState('newest');
  const [videoOrientation, setVideoOrientation] = useState<'landscape' | 'portrait' | ''>('');
  const [videoPage, setVideoPage] = useState(1);
  const [videoLimit, setVideoLimit] = useState(12);
  const [videos, setVideos] = useState<MediaItem[]>([]);
  const [videoTotalItems, setVideoTotalItems] = useState(0);
  const [videoTotalPages, setVideoTotalPages] = useState(1);
  const [videosLoading, setVideosLoading] = useState(false);
  const [videosError, setVideosError] = useState<{ code?: string; offline: boolean; message: string } | null>(null);
  const [selectedVideoIds, setSelectedVideoIds] = useState<string[]>([]);

  // ---------------- Comic CRUD state ----------------
  const [comicSort, setComicSort] = useState('newest');
  const [comicPage, setComicPage] = useState(1);
  const [comicLimit, setComicLimit] = useState(12);
  const [comics, setComics] = useState<ComicItem[]>([]);
  const [comicTotalItems, setComicTotalItems] = useState(0);
  const [comicTotalPages, setComicTotalPages] = useState(1);
  const [comicsLoading, setComicsLoading] = useState(false);
  const [comicsError, setComicsError] = useState<{ code?: string; offline: boolean; message: string } | null>(null);
  const [selectedComicIds, setSelectedComicIds] = useState<string[]>([]);

  // ---------------- Image CRUD state ----------------
  const [imageSort, setImageSort] = useState('newest');
  const [imagePage, setImagePage] = useState(1);
  const [imageLimit, setImageLimit] = useState(24);
  const [managedImages, setManagedImages] = useState<ImageItem[]>([]);
  const [imageTotalItems, setImageTotalItems] = useState(0);
  const [imageTotalPages, setImageTotalPages] = useState(1);
  const [imagesLoading, setImagesLoading] = useState(false);
  const [imagesError, setImagesError] = useState<{ code?: string; offline: boolean; message: string } | null>(null);
  const [selectedImageIds, setSelectedImageIds] = useState<string[]>([]);

  const loadVideos = useCallback(async () => {
    setVideosLoading(true);
    setVideosError(null);
    try {
      const res = await api.listMedia({
        page: videoPage,
        limit: videoLimit,
        sort: videoSort,
        orientation: videoOrientation || undefined,
      });
      setVideos(res.items || []);
      setVideoTotalItems(res.total_items ?? res.items.length);
      setVideoTotalPages(Math.max(1, res.total_pages ?? 1));
    } catch (err) {
      if (err instanceof OfflineError) {
        setVideosError({ offline: true, message: err.message });
      } else if (err instanceof ApiError) {
        setVideosError({ code: err.code, offline: false, message: err.message });
      } else {
        setVideosError({ offline: false, message: 'Không thể tải danh sách video.' });
      }
    } finally {
      setVideosLoading(false);
    }
  }, [videoPage, videoLimit, videoSort, videoOrientation]);

  const loadComics = useCallback(async () => {
    setComicsLoading(true);
    setComicsError(null);
    try {
      const res = await api.listComics({
        page: comicPage,
        limit: comicLimit,
        sort: comicSort,
      });
      setComics(res.items || []);
      setComicTotalItems(res.total_items ?? res.items.length);
      setComicTotalPages(Math.max(1, res.total_pages ?? 1));
    } catch (err) {
      if (err instanceof OfflineError) {
        setComicsError({ offline: true, message: err.message });
      } else if (err instanceof ApiError) {
        setComicsError({ code: err.code, offline: false, message: err.message });
      } else {
        setComicsError({ offline: false, message: 'Không thể tải danh sách truyện.' });
      }
    } finally {
      setComicsLoading(false);
    }
  }, [comicPage, comicLimit, comicSort]);

  const loadImages = useCallback(async () => {
    setImagesLoading(true);
    setImagesError(null);
    try {
      const res = await api.listImages({
        page: imagePage,
        limit: imageLimit,
        sort: imageSort,
      });
      setManagedImages(res.items || []);
      setImageTotalItems(res.total_items ?? res.items.length);
      setImageTotalPages(Math.max(1, res.total_pages ?? 1));
    } catch (err) {
      if (err instanceof OfflineError) {
        setImagesError({ offline: true, message: err.message });
      } else if (err instanceof ApiError) {
        setImagesError({ code: err.code, offline: false, message: err.message });
      } else {
        setImagesError({ offline: false, message: 'Không thể tải danh sách hình ảnh.' });
      }
    } finally {
      setImagesLoading(false);
    }
  }, [imagePage, imageLimit, imageSort]);

  useEffect(() => {
    if (tab === 'videos') {
      void loadVideos();
    } else if (tab === 'comics') {
      void loadComics();
    } else {
      void loadImages();
    }
  }, [tab, loadVideos, loadComics, loadImages]);

  // Selection helpers
  const allImagesSelected = useMemo(
    () => managedImages.length > 0 && managedImages.every((im) => selectedImageIds.includes(im.id)),
    [managedImages, selectedImageIds],
  );
  const selectedImageBytes = useMemo(
    () => managedImages.filter((im) => selectedImageIds.includes(im.id)).reduce((sum, im) => sum + (im.size_bytes || 0), 0),
    [managedImages, selectedImageIds],
  );
  const allVideosSelected = useMemo(
    () => videos.length > 0 && videos.every((v) => selectedVideoIds.includes(v.id)),
    [videos, selectedVideoIds],
  );
  const selectedVideoBytes = useMemo(
    () => videos.filter((v) => selectedVideoIds.includes(v.id)).reduce((sum, v) => sum + (v.size_bytes || 0), 0),
    [videos, selectedVideoIds],
  );

  const allComicsSelected = useMemo(
    () => comics.length > 0 && comics.every((c) => selectedComicIds.includes(c.id)),
    [comics, selectedComicIds],
  );
  const selectedComicBytes = useMemo(
    () => comics.filter((c) => selectedComicIds.includes(c.id)).reduce((sum, c) => sum + (c.size_bytes || 0), 0),
    [comics, selectedComicIds],
  );

  const handleToggleVideoFavorite = async (item: MediaItem) => {
    try {
      const updated = await api.patchMedia(item.id, { is_favorite: !item.is_favorite });
      setVideos((prev) => prev.map((v) => (v.id === updated.id ? { ...v, is_favorite: updated.is_favorite } : v)));
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : 'Không thể cập nhật yêu thích.' });
    }
  };

  const handleToggleComicFavorite = async (comic: ComicItem) => {
    try {
      const updated = await api.patchComic(comic.id, { is_favorite: !comic.is_favorite });
      setComics((prev) => prev.map((c) => (c.id === updated.id ? { ...c, is_favorite: updated.is_favorite } : c)));
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : 'Không thể cập nhật yêu thích.' });
    }
  };

  const handleConfirmDelete = async () => {
    if (!pendingDelete || deleting) return;
    const action = pendingDelete;
    setDeleting(true);
    setNotice(null);

    try {
      if (action.kind === 'single-video') {
        await api.deleteMedia(action.item.id);
        setSelectedVideoIds((prev) => prev.filter((id) => id !== action.item.id));
        setNotice({ kind: 'success', text: `Đã xóa video "${action.item.title}" khỏi thư mục library/.` });
        await loadVideos();
      } else if (action.kind === 'bulk-videos') {
        const res = await api.bulkDeleteMedia(action.ids);
        setSelectedVideoIds([]);
        setNotice({
          kind: res.failed.length > 0 ? 'error' : 'success',
          text:
            res.failed.length > 0
              ? `Đã xóa ${res.deleted} video; ${res.failed.length} video gặp lỗi.`
              : `Đã xóa ${res.deleted} video và giải phóng dung lượng lưu trữ.`,
        });
        await loadVideos();
      } else if (action.kind === 'single-comic') {
        await api.deleteComic(action.item.id);
        setSelectedComicIds((prev) => prev.filter((id) => id !== action.item.id));
        setNotice({ kind: 'success', text: `Đã xóa truyện "${action.item.title}" khỏi thư mục comics/.` });
        await loadComics();
      } else if (action.kind === 'bulk-comics') {
        const res = await api.bulkDeleteComics(action.ids);
        setSelectedComicIds([]);
        setNotice({
          kind: res.failed.length > 0 ? 'error' : 'success',
          text:
            res.failed.length > 0
              ? `Đã xóa ${res.deleted} bộ truyện; ${res.failed.length} bộ gặp lỗi.`
              : `Đã xóa ${res.deleted} bộ truyện khỏi thư mục comics/.`,
        });
        await loadComics();
      } else if (action.kind === 'single-image') {
        await api.deleteImage(action.item.id);
        setSelectedImageIds((prev) => prev.filter((id) => id !== action.item.id));
        setNotice({ kind: 'success', text: `Đã xóa hình ảnh "${action.item.title}" khỏi thư mục images/.` });
        await loadImages();
      } else if (action.kind === 'bulk-images') {
        const res = await api.bulkDeleteImages(action.ids);
        setSelectedImageIds([]);
        setNotice({
          kind: res.failed.length > 0 ? 'error' : 'success',
          text: `Đã xóa ${res.deleted} hình ảnh khỏi thư mục images/.`,
        });
        await loadImages();
      }
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : 'Thao tác xóa thất bại.' });
    } finally {
      setDeleting(false);
      setPendingDelete(null);
    }
  };

  const confirmDialogText = useMemo(() => {
    if (!pendingDelete) return { title: '', description: '', confirmLabel: 'Xác nhận' };
    switch (pendingDelete.kind) {
      case 'single-video':
        return {
          title: 'Xóa vĩnh viễn video?',
          description: `Video "${pendingDelete.item.title}" và tệp nguồn trong thư mục library/ (${formatBytes(pendingDelete.item.size_bytes)}) sẽ bị xóa khỏi ổ đĩa.`,
          confirmLabel: 'Xóa video',
        };
      case 'bulk-videos':
        return {
          title: `Xóa ${pendingDelete.ids.length} video đã chọn?`,
          description: `Các tệp video sẽ bị xóa khỏi ổ đĩa để giải phóng khoảng ${formatBytes(pendingDelete.totalBytes)}.`,
          confirmLabel: `Xóa ${pendingDelete.ids.length} video`,
        };
      case 'single-comic':
        return {
          title: 'Xóa vĩnh viễn bộ truyện?',
          description: `Truyện "${pendingDelete.item.title}" (${pendingDelete.item.page_count} trang, ${formatBytes(pendingDelete.item.size_bytes)}) trong thư mục comics/ sẽ bị xóa hoàn toàn.`,
          confirmLabel: 'Xóa truyện',
        };
      case 'bulk-comics':
        return {
          title: `Xóa ${pendingDelete.ids.length} bộ truyện đã chọn?`,
          description: `Toàn bộ ảnh của ${pendingDelete.ids.length} truyện trong thư mục comics/ sẽ bị xóa (${formatBytes(pendingDelete.totalBytes)}).`,
          confirmLabel: `Xóa ${pendingDelete.ids.length} truyện`,
        };
      case 'single-image':
        return {
          title: 'Xóa vĩnh viễn hình ảnh?',
          description: `Hình ảnh "${pendingDelete.item.title}" (${formatBytes(pendingDelete.item.size_bytes)}) trong thư mục images/ sẽ bị xóa.`,
          confirmLabel: 'Xóa ảnh',
        };
      case 'bulk-images':
        return {
          title: `Xóa ${pendingDelete.ids.length} hình ảnh đã chọn?`,
          description: `${pendingDelete.ids.length} hình ảnh trong thư mục images/ sẽ bị xóa (${formatBytes(pendingDelete.totalBytes)}).`,
          confirmLabel: `Xóa ${pendingDelete.ids.length} ảnh`,
        };
    }
  }, [pendingDelete]);

  return (
    <div className="yt-manage-page">
      <header className="yt-page-header" style={{ marginBottom: 10 }}>
        <h1 className="yt-page-title">Quản lý</h1>

        <Link to={tab === 'comics' ? '/upload?tab=comics' : '/upload'} className="yt-chip is-active">
          <Upload size={15} aria-hidden="true" />
          <span>{tab === 'comics' ? 'Tải truyện' : 'Tải lên'}</span>
        </Link>
      </header>

      {/* Studio Tabs: Quản lý Video / Quản lý Truyện / Quản lý Hình ảnh */}
      <div
        ref={tablistRef}
        className="yt-tabs yt-tabs--manage"
        role="tablist"
        aria-label="Phân khu quản lý nội dung"
        style={{ marginBottom: 14 }}
      >
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'videos'}
          className="yt-tab"
          onClick={() => handleSelectTab('videos')}
        >
          <span className="yt-flex-row" style={{ gap: 6, justifyContent: 'center' }}>
            <Film size={16} aria-hidden="true" />
            <span>Quản lý Video</span>
          </span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'comics'}
          className="yt-tab"
          onClick={() => handleSelectTab('comics')}
        >
          <span className="yt-flex-row" style={{ gap: 6, justifyContent: 'center' }}>
            <BookOpen size={16} aria-hidden="true" />
            <span>Quản lý Truyện</span>
          </span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'images'}
          className="yt-tab"
          onClick={() => handleSelectTab('images')}
        >
          <span className="yt-flex-row" style={{ gap: 6, justifyContent: 'center' }}>
            <ImageIcon size={16} aria-hidden="true" />
            <span>Quản lý Hình ảnh</span>
          </span>
        </button>
      </div>

      {notice && (
        <div
          className={notice.kind === 'error' ? 'yt-banner yt-banner--warning' : 'yt-panel'}
          role="status"
          style={{
            marginBottom: 14,
            padding: '10px 14px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            borderColor: notice.kind === 'success' ? 'var(--accent)' : undefined,
          }}
        >
          <span>{notice.text}</span>
          <button
            type="button"
            className="yt-icon-btn"
            aria-label="Đóng thông báo"
            onClick={() => setNotice(null)}
            style={{ width: 28, height: 28 }}
          >
            <X size={15} aria-hidden="true" />
          </button>
        </div>
      )}

      {tab === 'videos' ? (
        <div>
          {/* Video Toolbar */}
          <div className="yt-manage-toolbar">
            <div className="yt-manage-toolbar-controls">
              <div className="yt-chips-scroll" role="group" aria-label="Lọc khung hình video">
                <button
                  type="button"
                  className={`yt-chip ${videoOrientation === '' ? 'is-active' : ''}`}
                  onClick={() => {
                    setVideoOrientation('');
                    setVideoPage(1);
                  }}
                >
                  Tất cả
                </button>
                <button
                  type="button"
                  className={`yt-chip ${videoOrientation === 'landscape' ? 'is-active' : ''}`}
                  onClick={() => {
                    setVideoOrientation('landscape');
                    setVideoPage(1);
                  }}
                >
                  16:9
                </button>
                <button
                  type="button"
                  className={`yt-chip ${videoOrientation === 'portrait' ? 'is-active' : ''}`}
                  onClick={() => {
                    setVideoOrientation('portrait');
                    setVideoPage(1);
                  }}
                >
                  Shorts 9:16
                </button>
              </div>

              <select
                className="yt-select"
                aria-label="Sắp xếp video"
                value={videoSort}
                onChange={(e) => {
                  setVideoSort(e.target.value);
                  setVideoPage(1);
                }}
              >
                {SORT_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Bulk action bar for Videos */}
          <div className={`yt-manage-bulkbar ${selectedVideoIds.length > 0 ? 'is-selected' : ''}`}>
            <label className="yt-check-target" style={{ fontSize: '0.84rem' }}>
              <input
                type="checkbox"
                checked={allVideosSelected}
                onChange={() =>
                  setSelectedVideoIds(allVideosSelected ? [] : videos.map((v) => v.id))
                }
                aria-label="Chọn tất cả video trên trang"
              />
              <span>
                Chọn ({selectedVideoIds.length}/{videos.length})
                <span className="yt-desktop-only"> · Tổng: {videoTotalItems} video</span>
              </span>
            </label>

            {selectedVideoIds.length > 0 && (
              <div className="yt-manage-bulkbar-actions">
                <span className="yt-muted tabular" style={{ fontSize: '0.82rem' }}>
                  {formatBytes(selectedVideoBytes)}
                </span>
                <button
                  type="button"
                  className="yt-chip yt-chip--danger"
                  onClick={() =>
                    setPendingDelete({
                      kind: 'bulk-videos',
                      ids: selectedVideoIds,
                      totalBytes: selectedVideoBytes,
                    })
                  }
                >
                  <Trash2 size={15} aria-hidden="true" />
                  <span>Xóa ({selectedVideoIds.length})</span>
                </button>
              </div>
            )}
          </div>

          {videosLoading ? (
            <ManageListSkeleton kind="video" label="Đang tải danh sách video" />
          ) : videosError ? (
            <StatePanel
              kind={videosError.offline ? 'offline' : 'error'}
              title={videosError.offline ? 'Mất kết nối' : 'Không thể tải danh sách video'}
              message={videosError.message}
              onRetry={() => void loadVideos()}
            />
          ) : videos.length === 0 ? (
            <StatePanel
              kind="empty"
              title="Chưa có video nào"
              message="Hãy tải video lên trước khi quản lý."
              action={
                <Link to="/upload" className="yt-chip is-active">
                  <Upload size={15} aria-hidden="true" />
                  <span>Tải video lên</span>
                </Link>
              }
            />
          ) : (
            <div className="yt-stack" style={{ gap: 8 }}>
              {videos.map((item) => {
                const checked = selectedVideoIds.includes(item.id);
                const portrait = isPortraitMedia(item);
                const resLabel = formatResolutionLabel(item.width, item.height);
                const posterUrl = item.poster_url
                  ? resolveApiUrl(
                      item.thumbnail_version && !item.poster_url.includes('?')
                        ? `${item.poster_url}?v=${item.thumbnail_version}`
                        : item.poster_url,
                    )
                  : '';

                return (
                  <div key={item.id} className="yt-manage-row">
                    <label className="yt-check-target" style={{ justifyContent: 'center' }}>
                      <input
                        type="checkbox"
                        checked={checked}
                        aria-label={`Chọn ${item.title}`}
                        onChange={() =>
                          setSelectedVideoIds((prev) =>
                            prev.includes(item.id) ? prev.filter((id) => id !== item.id) : [...prev, item.id],
                          )
                        }
                      />
                    </label>

                    <Link
                      to={portrait ? `/shorts/${item.id}` : `/watch/${item.id}`}
                      className={`yt-manage-thumb ${portrait ? 'yt-manage-thumb--portrait' : ''}`}
                      aria-label={`Xem ${item.title}`}
                    >
                      {posterUrl ? (
                        <img src={posterUrl} alt="" loading="lazy" />
                      ) : (
                        <Film size={20} className="yt-muted" aria-hidden="true" />
                      )}
                    </Link>

                    <div className="yt-manage-info">
                      <div className="yt-manage-title">{item.title}</div>
                      <div className="yt-manage-meta">
                        <span>{portrait ? 'Shorts 9:16' : 'Video 16:9'}</span>
                        {resLabel && <span>{resLabel}</span>}
                        <span className="tabular">{formatDuration(item.duration_ms)}</span>
                        <span className="tabular">{formatBytes(item.size_bytes)}</span>
                        <span>{formatCompactDate(item.created_at)}</span>
                      </div>
                    </div>

                    <div className="yt-manage-actions">
                      <button
                        type="button"
                        className={`yt-chip ${item.is_favorite ? 'is-active' : ''}`}
                        onClick={() => handleToggleVideoFavorite(item)}
                        aria-pressed={item.is_favorite}
                        aria-label={item.is_favorite ? `Bỏ yêu thích ${item.title}` : `Yêu thích ${item.title}`}
                      >
                        <Heart size={14} fill={item.is_favorite ? 'currentColor' : 'none'} aria-hidden="true" />
                      </button>

                      <Link to={`/manage/videos/${item.id}`} className="yt-chip">
                        <Edit3 size={14} aria-hidden="true" />
                        <span>Chỉnh sửa</span>
                      </Link>

                      <button
                        type="button"
                        className="yt-chip yt-chip--danger"
                        onClick={() => setPendingDelete({ kind: 'single-video', item })}
                      >
                        <Trash2 size={14} aria-hidden="true" />
                        <span>Xóa</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {videoTotalPages > 1 && (
            <PaginationBar
              page={videoPage}
              totalPages={videoTotalPages}
              totalItems={videoTotalItems}
              limit={videoLimit}
              itemLabel="video"
              onPageChange={setVideoPage}
              onLimitChange={(next) => {
                setVideoLimit(next);
                setVideoPage(1);
              }}
            />
          )}
        </div>
      ) : tab === 'comics' ? (
        <div>
          {/* Comic Toolbar */}
          <div className="yt-manage-toolbar">
            <div className="yt-manage-toolbar-controls">
              <select
                className="yt-select"
                aria-label="Sắp xếp truyện"
                value={comicSort}
                onChange={(e) => {
                  setComicSort(e.target.value);
                  setComicPage(1);
                }}
              >
                {COMIC_SORT_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Bulk action bar for Comics */}
          <div className={`yt-manage-bulkbar ${selectedComicIds.length > 0 ? 'is-selected' : ''}`}>
            <label className="yt-check-target" style={{ fontSize: '0.84rem' }}>
              <input
                type="checkbox"
                checked={allComicsSelected}
                onChange={() =>
                  setSelectedComicIds(allComicsSelected ? [] : comics.map((c) => c.id))
                }
                aria-label="Chọn tất cả truyện trên trang"
              />
              <span>
                Chọn ({selectedComicIds.length}/{comics.length})
                <span className="yt-desktop-only"> · Tổng: {comicTotalItems} truyện</span>
              </span>
            </label>

            {selectedComicIds.length > 0 && (
              <div className="yt-manage-bulkbar-actions">
                <span className="yt-muted tabular" style={{ fontSize: '0.82rem' }}>
                  {formatBytes(selectedComicBytes)}
                </span>
                <button
                  type="button"
                  className="yt-chip yt-chip--danger"
                  onClick={() =>
                    setPendingDelete({
                      kind: 'bulk-comics',
                      ids: selectedComicIds,
                      totalBytes: selectedComicBytes,
                    })
                  }
                >
                  <Trash2 size={15} aria-hidden="true" />
                  <span>Xóa ({selectedComicIds.length})</span>
                </button>
              </div>
            )}
          </div>

          {comicsLoading ? (
            <ManageListSkeleton kind="comic" label="Đang tải danh sách truyện" />
          ) : comicsError ? (
            <StatePanel
              kind={comicsError.offline ? 'offline' : 'error'}
              title={comicsError.offline ? 'Mất kết nối' : 'Không thể tải danh sách truyện'}
              message={comicsError.message}
              onRetry={() => void loadComics()}
            />
          ) : comics.length === 0 ? (
            <StatePanel
              kind="empty"
              title="Chưa có bộ truyện nào"
              message="Tải lên thư mục truyện để bắt đầu."
              action={
                <Link to="/upload?tab=comics" className="yt-chip is-active">
                  <Upload size={15} aria-hidden="true" />
                  <span>Tải thư mục truyện</span>
                </Link>
              }
            />
          ) : (
            <div className="yt-stack" style={{ gap: 8 }}>
              {comics.map((comic) => {
                const checked = selectedComicIds.includes(comic.id);
                const coverUrl = comic.cover_url ? resolveApiUrl(comic.cover_url) : '';
                return (
                  <div key={comic.id} className="yt-manage-row">
                    <label className="yt-check-target" style={{ justifyContent: 'center' }}>
                      <input
                        type="checkbox"
                        checked={checked}
                        aria-label={`Chọn ${comic.title}`}
                        onChange={() =>
                          setSelectedComicIds((prev) =>
                            prev.includes(comic.id) ? prev.filter((id) => id !== comic.id) : [...prev, comic.id],
                          )
                        }
                      />
                    </label>

                    <Link
                      to={`/comics/${comic.id}`}
                      className="yt-manage-thumb yt-manage-thumb--comic"
                      aria-label={`Đọc ${comic.title}`}
                    >
                      {coverUrl ? (
                        <img src={coverUrl} alt="" loading="lazy" />
                      ) : (
                        <ImageIcon size={20} className="yt-muted" aria-hidden="true" />
                      )}
                    </Link>

                    <div className="yt-manage-info">
                      <div className="yt-manage-title">{comic.title}</div>
                      <div className="yt-manage-meta">
                        <span className="tabular">{comic.page_count} trang</span>
                        <span className="tabular">{formatBytes(comic.size_bytes)}</span>
                        {comic.source_folder && <span className="yt-desktop-only">Thư mục: {comic.source_folder}</span>}
                        <span>{formatCompactDate(comic.created_at)}</span>
                      </div>
                    </div>

                    <div className="yt-manage-actions">
                      <button
                        type="button"
                        className={`yt-chip ${comic.is_favorite ? 'is-active' : ''}`}
                        onClick={() => handleToggleComicFavorite(comic)}
                        aria-pressed={comic.is_favorite}
                        aria-label={comic.is_favorite ? `Bỏ yêu thích ${comic.title}` : `Yêu thích ${comic.title}`}
                      >
                        <Heart size={14} fill={comic.is_favorite ? 'currentColor' : 'none'} aria-hidden="true" />
                      </button>

                      <Link to={`/manage/comics/${comic.id}`} className="yt-chip">
                        <Edit3 size={14} aria-hidden="true" />
                        <span>Chỉnh sửa</span>
                      </Link>

                      <button
                        type="button"
                        className="yt-chip yt-chip--danger"
                        onClick={() => setPendingDelete({ kind: 'single-comic', item: comic })}
                      >
                        <Trash2 size={14} aria-hidden="true" />
                        <span>Xóa</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {comicTotalPages > 1 && (
            <PaginationBar
              page={comicPage}
              totalPages={comicTotalPages}
              totalItems={comicTotalItems}
              limit={comicLimit}
              itemLabel="truyện"
              onPageChange={setComicPage}
              onLimitChange={(next) => {
                setComicLimit(next);
                setComicPage(1);
              }}
            />
          )}
        </div>
      ) : (
        <div>
          {/* Image Toolbar */}
          <div className="yt-manage-toolbar">
            <div className="yt-manage-toolbar-controls">
              <select
                className="yt-select"
                aria-label="Sắp xếp hình ảnh"
                value={imageSort}
                onChange={(e) => {
                  setImageSort(e.target.value);
                  setImagePage(1);
                }}
              >
                {COMIC_SORT_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="yt-manage-bulkbar">
            <label className="yt-check-target">
              <input
                type="checkbox"
                checked={allImagesSelected}
                onChange={() =>
                  setSelectedImageIds(allImagesSelected ? [] : managedImages.map((im) => im.id))
                }
                aria-label="Chọn tất cả hình ảnh trên trang"
              />
              <span>Chọn tất cả ({selectedImageIds.length}/{managedImages.length})</span>
            </label>

            {selectedImageIds.length > 0 && (
              <button
                type="button"
                className="yt-chip yt-chip--danger"
                onClick={() =>
                  setPendingDelete({
                    kind: 'bulk-images',
                    ids: selectedImageIds,
                    totalBytes: selectedImageBytes,
                  })
                }
              >
                <Trash2 size={14} aria-hidden="true" />
                <span>Xóa ({selectedImageIds.length}) · {formatBytes(selectedImageBytes)}</span>
              </button>
            )}
          </div>

          {imagesLoading ? (
            <ManageListSkeleton count={6} />
          ) : imagesError ? (
            <StatePanel
              kind={imagesError.offline ? 'offline' : 'error'}
              title="Lỗi tải danh sách hình ảnh"
              message={imagesError.message}
            />
          ) : managedImages.length === 0 ? (
            <StatePanel
              kind="empty"
              title="Chưa có hình ảnh nào"
              message="Hãy tải ảnh lên trong mục Tải lên hoặc đồng bộ từ X."
              action={
                <Button component={Link} to="/upload" variant="contained" startIcon={<Upload size={16} />}>
                  Tải ảnh lên
                </Button>
              }
            />
          ) : (
            <div className="yt-manage-list">
              {managedImages.map((img) => {
                const checked = selectedImageIds.includes(img.id);
                return (
                  <div key={img.id} className="yt-manage-row">
                    <label className="yt-check-target">
                      <input
                        type="checkbox"
                        checked={checked}
                        aria-label={`Chọn ${img.title}`}
                        onChange={() =>
                          setSelectedImageIds((prev) =>
                            prev.includes(img.id) ? prev.filter((x) => x !== img.id) : [...prev, img.id],
                          )
                        }
                      />
                    </label>

                    <Link to={`/images/${img.id}`} className="yt-manage-thumb yt-manage-thumb--comic" aria-label={`Xem ${img.title}`}>
                      <img src={resolveApiUrl(img.thumb_url)} alt="" loading="lazy" />
                    </Link>

                    <div className="yt-manage-info">
                      <div className="yt-manage-title">{img.title}</div>
                      <div className="yt-manage-meta">
                        <span className="tabular">{img.width}×{img.height}</span>
                        <span className="tabular">{formatBytes(img.size_bytes)}</span>
                        <span>{formatCompactDate(img.created_at)}</span>
                      </div>
                    </div>

                    <div className="yt-manage-actions">
                      <button
                        type="button"
                        className="yt-chip"
                        aria-label={`Yêu thích ${img.title}`}
                        onClick={async () => {
                          try {
                            const updated = await api.patchImage(img.id, { is_favorite: !img.is_favorite });
                            setManagedImages((prev) => prev.map((x) => (x.id === updated.id ? updated : x)));
                          } catch {
                            // ignore
                          }
                        }}
                      >
                        <Heart size={14} fill={img.is_favorite ? 'currentColor' : 'none'} aria-hidden="true" />
                      </button>

                      <button
                        type="button"
                        className="yt-chip yt-chip--danger"
                        onClick={() => setPendingDelete({ kind: 'single-image', item: img })}
                      >
                        <Trash2 size={14} aria-hidden="true" />
                        <span>Xóa</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {imageTotalPages > 1 && (
            <PaginationBar
              page={imagePage}
              totalPages={imageTotalPages}
              totalItems={imageTotalItems}
              limit={imageLimit}
              itemLabel="ảnh"
              onPageChange={setImagePage}
              onLimitChange={(next) => {
                setImageLimit(next);
                setImagePage(1);
              }}
            />
          )}
        </div>
      )}

      <ConfirmDialog
        open={Boolean(pendingDelete)}
        title={confirmDialogText.title}
        description={confirmDialogText.description}
        confirmLabel={deleting ? 'Đang xóa...' : confirmDialogText.confirmLabel}
        destructive
        onCancel={() => {
          if (!deleting) setPendingDelete(null);
        }}
        onConfirm={() => void handleConfirmDelete()}
      />
    </div>
  );
}
