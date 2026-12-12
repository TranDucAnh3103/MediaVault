import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { AnimatePresence, motion } from 'motion/react';
import { Button, Checkbox, Chip, TextField } from '@mui/material';
import {
  BookOpen,
  CheckCircle2,
  Edit3,
  Film,
  FolderPlus,
  Heart,
  Image as ImageIcon,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { ApiError, OfflineError, api, resolveApiUrl } from '../api/client';
import type { Collection, ComicItem, MediaItem, Tag } from '../api/types';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { ManageListSkeleton } from '../components/PageMotion';
import { PaginationBar } from '../components/PaginationBar';
import { StatePanel } from '../components/StatePanel';
import { PANEL_TRANSITION } from '../theme/motionTokens';
import { formatBytes, formatDuration, isImeComposing } from '../utils/format';
import { formatCompactDate, formatResolutionLabel, isPortraitMedia, SORT_OPTIONS } from '../utils/mediaAspect';

type ManageTab = 'videos' | 'comics';

type PendingDeleteAction =
  | { kind: 'single-video'; item: MediaItem }
  | { kind: 'bulk-videos'; ids: string[]; totalBytes: number }
  | { kind: 'single-comic'; item: ComicItem }
  | { kind: 'bulk-comics'; ids: string[]; totalBytes: number }
  | { kind: 'comic-page'; comic: ComicItem; pageNumber: number };

const COMIC_SORT_OPTIONS = SORT_OPTIONS.filter(
  (opt) => opt.value !== 'duration_desc' && opt.value !== 'duration_asc',
);

export function ManagePage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const initialTab: ManageTab = searchParams.get('tab') === 'comics' ? 'comics' : 'videos';
  const [tab, setTab] = useState<ManageTab>(initialTab);

  // Sync URL ?tab=...
  const urlTab: ManageTab = searchParams.get('tab') === 'comics' ? 'comics' : 'videos';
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
    setEditingVideo(null);
    setEditingComic(null);
    setNotice(null);
  };

  // Shared notice / confirm state
  const [notice, setNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const [pendingDelete, setPendingDelete] = useState<PendingDeleteAction | null>(null);
  const [deleting, setDeleting] = useState(false);

  // ---------------- Video CRUD state ----------------
  const [videoQueryInput, setVideoQueryInput] = useState('');
  const [videoQuery, setVideoQuery] = useState('');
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

  const [editingVideo, setEditingVideo] = useState<MediaItem | null>(null);
  const [videoEditTitle, setVideoEditTitle] = useState('');
  const [videoEditDesc, setVideoEditDesc] = useState('');
  const [savingVideo, setSavingVideo] = useState(false);
  const [collections, setCollections] = useState<Collection[]>([]);
  const [tags, setTags] = useState<Tag[]>([]);
  const [newTagName, setNewTagName] = useState('');

  // ---------------- Comic CRUD state ----------------
  const [comicQueryInput, setComicQueryInput] = useState('');
  const [comicQuery, setComicQuery] = useState('');
  const [comicSort, setComicSort] = useState('newest');
  const [comicPage, setComicPage] = useState(1);
  const [comicLimit, setComicLimit] = useState(12);
  const [comics, setComics] = useState<ComicItem[]>([]);
  const [comicTotalItems, setComicTotalItems] = useState(0);
  const [comicTotalPages, setComicTotalPages] = useState(1);
  const [comicsLoading, setComicsLoading] = useState(false);
  const [comicsError, setComicsError] = useState<{ code?: string; offline: boolean; message: string } | null>(null);
  const [selectedComicIds, setSelectedComicIds] = useState<string[]>([]);

  const [editingComic, setEditingComic] = useState<ComicItem | null>(null);
  const [loadingComicDetail, setLoadingComicDetail] = useState(false);
  const [comicEditTitle, setComicEditTitle] = useState('');
  const [comicEditDesc, setComicEditDesc] = useState('');
  const [savingComic, setSavingComic] = useState(false);

  const loadVideos = useCallback(async () => {
    setVideosLoading(true);
    setVideosError(null);
    try {
      const res = await api.listMedia({
        page: videoPage,
        limit: videoLimit,
        sort: videoSort,
        orientation: videoOrientation || undefined,
        q: videoQuery || undefined,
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
  }, [videoPage, videoLimit, videoSort, videoOrientation, videoQuery]);

  const loadTaxonomy = useCallback(async () => {
    try {
      const [colRes, tagRes] = await Promise.all([api.listCollections(), api.listTags()]);
      setCollections(colRes.items || []);
      setTags(tagRes.items || []);
    } catch {
      // Non-fatal in studio header
    }
  }, []);

  const loadComics = useCallback(async () => {
    setComicsLoading(true);
    setComicsError(null);
    try {
      const res = await api.listComics({
        page: comicPage,
        limit: comicLimit,
        sort: comicSort,
        q: comicQuery || undefined,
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
  }, [comicPage, comicLimit, comicSort, comicQuery]);

  useEffect(() => {
    if (tab === 'videos') {
      void loadVideos();
      void loadTaxonomy();
    } else {
      void loadComics();
    }
  }, [tab, loadVideos, loadTaxonomy, loadComics]);

  // Selection helpers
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

  const openVideoEditor = async (item: MediaItem) => {
    setNotice(null);
    setEditingComic(null);
    setEditingVideo(item);
    setVideoEditTitle(item.title);
    setVideoEditDesc(item.description || '');
    try {
      const full = await api.getMedia(item.id);
      setEditingVideo(full);
      setVideoEditTitle(full.title);
      setVideoEditDesc(full.description || '');
    } catch {
      // Fall back to list item
    }
  };

  const handleSaveVideoMeta = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingVideo || savingVideo) return;
    setSavingVideo(true);
    setNotice(null);
    try {
      const updated = await api.patchMedia(editingVideo.id, {
        title: videoEditTitle.trim() || editingVideo.title,
        description: videoEditDesc,
      });
      setEditingVideo(updated);
      setVideos((prev) => prev.map((v) => (v.id === updated.id ? { ...v, ...updated } : v)));
      setNotice({ kind: 'success', text: `Đã cập nhật "${updated.title}".` });
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : 'Không thể lưu thông tin video.' });
    } finally {
      setSavingVideo(false);
    }
  };

  const handleToggleVideoFavorite = async (item: MediaItem) => {
    try {
      const updated = await api.patchMedia(item.id, { is_favorite: !item.is_favorite });
      setVideos((prev) => prev.map((v) => (v.id === updated.id ? { ...v, is_favorite: updated.is_favorite } : v)));
      if (editingVideo?.id === updated.id) {
        setEditingVideo((prev) => (prev ? { ...prev, is_favorite: updated.is_favorite } : prev));
      }
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : 'Không thể cập nhật yêu thích.' });
    }
  };

  const handleToggleVideoCollection = async (collectionId: string, assigned: boolean) => {
    if (!editingVideo) return;
    try {
      if (assigned) {
        await api.removeCollectionItem(collectionId, editingVideo.id);
      } else {
        await api.addCollectionItem(collectionId, editingVideo.id);
      }
      const full = await api.getMedia(editingVideo.id);
      setEditingVideo(full);
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : 'Không thể cập nhật bộ sưu tập.' });
    }
  };

  const handleToggleVideoTag = async (tagId: string, assigned: boolean) => {
    if (!editingVideo) return;
    try {
      if (assigned) {
        await api.removeMediaTag(editingVideo.id, tagId);
      } else {
        await api.addMediaTag(editingVideo.id, tagId);
      }
      const full = await api.getMedia(editingVideo.id);
      setEditingVideo(full);
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : 'Không thể cập nhật thẻ.' });
    }
  };

  const handleCreateAndAttachTag = async () => {
    const trimmed = newTagName.trim();
    if (!trimmed || !editingVideo) return;
    try {
      const created = await api.createTag(trimmed);
      await api.addMediaTag(editingVideo.id, created.id);
      setNewTagName('');
      const [tagRes, full] = await Promise.all([api.listTags(), api.getMedia(editingVideo.id)]);
      setTags(tagRes.items || []);
      setEditingVideo(full);
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : 'Không thể tạo thẻ mới.' });
    }
  };

  const openComicEditor = async (comic: ComicItem) => {
    setNotice(null);
    setEditingVideo(null);
    setEditingComic(comic);
    setComicEditTitle(comic.title);
    setComicEditDesc(comic.description || '');
    setLoadingComicDetail(true);
    try {
      const full = await api.getComic(comic.id);
      setEditingComic(full);
      setComicEditTitle(full.title);
      setComicEditDesc(full.description || '');
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : 'Không thể tải danh sách trang truyện.' });
    } finally {
      setLoadingComicDetail(false);
    }
  };

  const handleSaveComicMeta = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingComic || savingComic) return;
    setSavingComic(true);
    setNotice(null);
    try {
      const updated = await api.patchComic(editingComic.id, {
        title: comicEditTitle.trim() || editingComic.title,
        description: comicEditDesc,
      });
      setEditingComic((prev) => (prev ? { ...prev, ...updated, pages: prev.pages } : updated));
      setComics((prev) => prev.map((c) => (c.id === updated.id ? { ...c, ...updated } : c)));
      setNotice({ kind: 'success', text: `Đã lưu thông tin truyện "${updated.title}".` });
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : 'Không thể lưu truyện.' });
    } finally {
      setSavingComic(false);
    }
  };

  const handleSetComicCover = async (comic: ComicItem, pageNumber: number) => {
    try {
      const updated = await api.patchComic(comic.id, { cover_page_index: pageNumber });
      setEditingComic((prev) => (prev ? { ...prev, ...updated, pages: prev.pages } : updated));
      setComics((prev) => prev.map((c) => (c.id === updated.id ? { ...c, ...updated } : c)));
      setNotice({ kind: 'success', text: `Đã đặt trang ${pageNumber} làm ảnh bìa.` });
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : 'Không thể đổi ảnh bìa.' });
    }
  };

  const handleToggleComicFavorite = async (comic: ComicItem) => {
    try {
      const updated = await api.patchComic(comic.id, { is_favorite: !comic.is_favorite });
      setComics((prev) => prev.map((c) => (c.id === updated.id ? { ...c, is_favorite: updated.is_favorite } : c)));
      if (editingComic?.id === updated.id) {
        setEditingComic((prev) => (prev ? { ...prev, is_favorite: updated.is_favorite } : prev));
      }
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
        if (editingVideo?.id === action.item.id) setEditingVideo(null);
        setSelectedVideoIds((prev) => prev.filter((id) => id !== action.item.id));
        setNotice({ kind: 'success', text: `Đã xóa video "${action.item.title}" khỏi thư mục library/.` });
        await loadVideos();
      } else if (action.kind === 'bulk-videos') {
        const res = await api.bulkDeleteMedia(action.ids);
        if (editingVideo && action.ids.includes(editingVideo.id)) setEditingVideo(null);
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
        if (editingComic?.id === action.item.id) setEditingComic(null);
        setSelectedComicIds((prev) => prev.filter((id) => id !== action.item.id));
        setNotice({ kind: 'success', text: `Đã xóa truyện "${action.item.title}" khỏi thư mục comics/.` });
        await loadComics();
      } else if (action.kind === 'bulk-comics') {
        const res = await api.bulkDeleteComics(action.ids);
        if (editingComic && action.ids.includes(editingComic.id)) setEditingComic(null);
        setSelectedComicIds([]);
        setNotice({
          kind: res.failed.length > 0 ? 'error' : 'success',
          text:
            res.failed.length > 0
              ? `Đã xóa ${res.deleted} bộ truyện; ${res.failed.length} bộ gặp lỗi.`
              : `Đã xóa ${res.deleted} bộ truyện khỏi thư mục comics/.`,
        });
        await loadComics();
      } else if (action.kind === 'comic-page') {
        await api.deleteComicPage(action.comic.id, action.pageNumber);
        const refreshed = await api.getComic(action.comic.id);
        setEditingComic(refreshed);
        setComics((prev) => prev.map((c) => (c.id === refreshed.id ? { ...c, ...refreshed } : c)));
        setNotice({ kind: 'success', text: `Đã xóa trang ${action.pageNumber} khỏi truyện.` });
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
      case 'comic-page':
        return {
          title: `Xóa trang ${pendingDelete.pageNumber}?`,
          description: `Ảnh trang ${pendingDelete.pageNumber} của "${pendingDelete.comic.title}" sẽ bị xóa khỏi thư mục comics/.`,
          confirmLabel: 'Xóa trang',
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

      {/* Studio Tabs: Quản lý Video / Quản lý Truyện */}
      <div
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
            <form
              className="yt-filter-search-wrap"
              onSubmit={(e) => {
                e.preventDefault();
                setVideoQuery(videoQueryInput.trim());
                setVideoPage(1);
              }}
            >
              <TextField
                size="small"
                fullWidth
                placeholder="Tìm video theo tiêu đề hoặc tên tệp..."
                value={videoQueryInput}
                onChange={(e) => setVideoQueryInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && isImeComposing(e)) e.preventDefault();
                }}
                slotProps={{ htmlInput: { 'aria-label': 'Tìm video để quản lý' } }}
              />
              <Button type="submit" variant="outlined" size="small" startIcon={<Search size={15} aria-hidden="true" />}>
                Tìm
              </Button>
            </form>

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

          {/* Video Editor Panel */}
          <AnimatePresence initial={false}>
            {editingVideo && (
              <motion.section
                key={`edit-vid-${editingVideo.id}`}
                initial={{ opacity: 0, y: -8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                transition={PANEL_TRANSITION}
                className="yt-panel"
                style={{ marginBottom: 16 }}
                aria-label="Chỉnh sửa video"
              >
              <div className="yt-section-header" style={{ marginBottom: 12 }}>
                <h2 style={{ margin: 0, fontSize: '1.02rem', fontWeight: 600 }}>
                  Đang chỉnh sửa: {editingVideo.title}
                </h2>
                <button
                  type="button"
                  className="yt-chip"
                  onClick={() => setEditingVideo(null)}
                >
                  <X size={15} aria-hidden="true" />
                  <span>Đóng</span>
                </button>
              </div>

              <form onSubmit={handleSaveVideoMeta} className="yt-stack">
                <TextField
                  label="Tiêu đề video"
                  size="small"
                  fullWidth
                  value={videoEditTitle}
                  onChange={(e) => setVideoEditTitle(e.target.value)}
                />
                <TextField
                  label="Mô tả / Ghi chú"
                  size="small"
                  fullWidth
                  multiline
                  minRows={2}
                  value={videoEditDesc}
                  onChange={(e) => setVideoEditDesc(e.target.value)}
                />

                <div className="yt-flex-row">
                  <Button type="submit" variant="contained" size="small" disabled={savingVideo}>
                    {savingVideo ? 'Đang lưu...' : 'Lưu thay đổi'}
                  </Button>
                </div>
              </form>

              <div className="yt-manage-editor-grid" style={{ marginTop: 16 }}>
                <div>
                  <h3 style={{ margin: '0 0 8px', fontSize: '0.9rem', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}>
                    <FolderPlus size={15} aria-hidden="true" />
                    <span>Danh sách phát / Bộ sưu tập</span>
                  </h3>
                  {collections.length === 0 ? (
                    <p className="yt-muted" style={{ fontSize: '0.84rem' }}>
                      Chưa có danh sách phát nào.
                    </p>
                  ) : (
                    <div className="yt-stack" style={{ gap: 2 }}>
                      {collections.map((col) => {
                        const assigned = Boolean(editingVideo.collections?.some((c) => c.id === col.id));
                        return (
                          <label key={col.id} className="yt-check-target" style={{ fontSize: '0.88rem' }}>
                            <Checkbox
                              size="small"
                              checked={assigned}
                              onChange={() => handleToggleVideoCollection(col.id, assigned)}
                            />
                            <span>{col.name}</span>
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div>
                  <h3 style={{ margin: '0 0 8px', fontSize: '0.9rem', fontWeight: 600 }}>Thẻ gắn kèm</h3>
                  <div className="yt-flex-row" style={{ gap: 6, marginBottom: 10 }}>
                    {tags.map((tag) => {
                      const assigned = Boolean(editingVideo.tags?.some((t) => t.id === tag.id));
                      return (
                        <Chip
                          key={tag.id}
                          label={tag.name}
                          size="small"
                          color={assigned ? 'primary' : 'default'}
                          variant={assigned ? 'filled' : 'outlined'}
                          icon={assigned ? <CheckCircle2 size={14} aria-hidden="true" /> : undefined}
                          onClick={() => handleToggleVideoTag(tag.id, assigned)}
                        />
                      );
                    })}
                  </div>
                  <div className="yt-flex-row">
                    <TextField
                      size="small"
                      placeholder="Tạo thẻ mới..."
                      value={newTagName}
                      onChange={(e) => setNewTagName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !isImeComposing(e)) {
                          e.preventDefault();
                          void handleCreateAndAttachTag();
                        }
                      }}
                    />
                    <Button type="button" variant="outlined" size="small" onClick={handleCreateAndAttachTag}>
                      Thêm thẻ
                    </Button>
                  </div>
                </div>
              </div>
              </motion.section>
            )}
          </AnimatePresence>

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
              message={videoQuery ? `Không tìm thấy video cho "${videoQuery}".` : 'Hãy tải video lên trước khi quản lý.'}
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
                  <div
                    key={item.id}
                    className={`yt-manage-row ${editingVideo?.id === item.id ? 'yt-manage-row--editing' : ''}`}
                  >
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
                      className="yt-manage-thumb"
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

                      <button
                        type="button"
                        className="yt-chip"
                        onClick={() => openVideoEditor(item)}
                      >
                        <Edit3 size={14} aria-hidden="true" />
                        <span>Chỉnh sửa</span>
                      </button>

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
      ) : (
        <div>
          {/* Comic Toolbar */}
          <div className="yt-manage-toolbar">
            <form
              className="yt-filter-search-wrap"
              onSubmit={(e) => {
                e.preventDefault();
                setComicQuery(comicQueryInput.trim());
                setComicPage(1);
              }}
            >
              <TextField
                size="small"
                fullWidth
                placeholder="Tìm truyện theo tên bộ hoặc thư mục..."
                value={comicQueryInput}
                onChange={(e) => setComicQueryInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && isImeComposing(e)) e.preventDefault();
                }}
                slotProps={{ htmlInput: { 'aria-label': 'Tìm truyện để quản lý' } }}
              />
              <Button type="submit" variant="outlined" size="small" startIcon={<Search size={15} aria-hidden="true" />}>
                Tìm
              </Button>
            </form>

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

          {/* Comic Editor Panel */}
          <AnimatePresence initial={false}>
            {editingComic && (
              <motion.section
                key={`edit-comic-${editingComic.id}`}
                initial={{ opacity: 0, y: -8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                transition={PANEL_TRANSITION}
                className="yt-panel"
                style={{ marginBottom: 16 }}
                aria-label="Chỉnh sửa truyện"
              >
              <div className="yt-section-header" style={{ marginBottom: 12 }}>
                <div>
                  <h2 style={{ margin: 0, fontSize: '1.02rem', fontWeight: 600 }}>
                    Đang chỉnh sửa truyện: {editingComic.title}
                  </h2>
                  <p className="yt-muted" style={{ margin: '2px 0 0', fontSize: '0.82rem' }}>
                    Thư mục lưu trữ riêng: <code>comics/{editingComic.storage_dir}</code> · {editingComic.page_count} trang · {formatBytes(editingComic.size_bytes)}
                  </p>
                </div>
                <button
                  type="button"
                  className="yt-chip"
                  onClick={() => setEditingComic(null)}
                >
                  <X size={15} aria-hidden="true" />
                  <span>Đóng</span>
                </button>
              </div>

              <form onSubmit={handleSaveComicMeta} className="yt-stack">
                <TextField
                  label="Tên bộ truyện"
                  size="small"
                  fullWidth
                  value={comicEditTitle}
                  onChange={(e) => setComicEditTitle(e.target.value)}
                />
                <TextField
                  label="Ghi chú / Tóm tắt"
                  size="small"
                  fullWidth
                  multiline
                  minRows={2}
                  value={comicEditDesc}
                  onChange={(e) => setComicEditDesc(e.target.value)}
                />
                <div className="yt-flex-row">
                  <Button type="submit" variant="contained" size="small" disabled={savingComic}>
                    {savingComic ? 'Đang lưu...' : 'Lưu thông tin'}
                  </Button>
                </div>
              </form>

              <div style={{ marginTop: 18 }}>
                <h3 style={{ margin: '0 0 10px', fontSize: '0.92rem', fontWeight: 600 }}>
                  Quản lý từng trang ảnh ({editingComic.pages?.length ?? editingComic.page_count} trang)
                </h3>
                {loadingComicDetail ? (
                  <p className="yt-muted">Đang tải danh sách trang ảnh...</p>
                ) : !editingComic.pages || editingComic.pages.length === 0 ? (
                  <p className="yt-muted">Chưa có trang ảnh nào trong bộ truyện này.</p>
                ) : (
                  <div className="yt-manage-pages-grid">
                    {editingComic.pages.map((p) => {
                      const isCover = p.page_number === editingComic.cover_page_index;
                      return (
                        <div
                          key={p.id}
                          className={`yt-manage-page-card ${isCover ? 'yt-manage-page-card--cover' : ''}`}
                        >
                          <div className="yt-manage-page-thumb">
                            <img src={resolveApiUrl(p.url)} alt={`Trang ${p.page_number}`} loading="lazy" />
                            <span className="yt-manage-page-badge tabular">#{p.page_number}</span>
                          </div>
                          <div className="yt-manage-page-foot">
                            <button
                              type="button"
                              className={`yt-chip ${isCover ? 'is-active' : ''}`}
                              style={{ minHeight: 36, padding: '0 10px', fontSize: '0.78rem' }}
                              disabled={isCover}
                              onClick={() => handleSetComicCover(editingComic, p.page_number)}
                            >
                              {isCover ? 'Ảnh bìa' : 'Đặt bìa'}
                            </button>
                            <button
                              type="button"
                              className="yt-chip yt-chip--danger"
                              style={{ minHeight: 36, minWidth: 36, padding: '0 8px', fontSize: '0.78rem', justifyContent: 'center' }}
                              aria-label={`Xóa trang ${p.page_number}`}
                              onClick={() =>
                                setPendingDelete({
                                  kind: 'comic-page',
                                  comic: editingComic,
                                  pageNumber: p.page_number,
                                })
                              }
                            >
                              <Trash2 size={14} aria-hidden="true" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
              </motion.section>
            )}
          </AnimatePresence>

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
              message={comicQuery ? `Không tìm thấy truyện cho "${comicQuery}".` : 'Tải lên thư mục truyện để bắt đầu.'}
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
                  <div
                    key={comic.id}
                    className={`yt-manage-row ${editingComic?.id === comic.id ? 'yt-manage-row--editing' : ''}`}
                  >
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
                        {comic.source_folder && <span>Thư mục: {comic.source_folder}</span>}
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

                      <button
                        type="button"
                        className="yt-chip"
                        onClick={() => openComicEditor(comic)}
                      >
                        <Edit3 size={14} aria-hidden="true" />
                        <span>Chỉnh sửa</span>
                      </button>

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
