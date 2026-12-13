import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { HeaderSearchBar } from '../modules/search/HeaderSearchBar';
import { classifyUploadFiles, convertImagesToComicFolder } from '../modules/upload/smartClassifier';
import { XSyncPanel } from '../modules/upload/XSyncPanel';
import { AdminPage } from '../pages/AdminPage';
import { ComicReaderPage } from '../pages/ComicReaderPage';
import { ImagesPage } from '../pages/ImagesPage';
import { ImageViewerPage } from '../pages/ImageViewerPage';
import { resolveBackToListTarget } from '../utils/listRollback';
import {
  getSessionMuted,
  getSessionPlaybackRate,
  setSessionMuted,
  setSessionPlaybackRate,
  syncStreamBoostCookie,
} from '../utils/playbackSession';

function makeFile(name: string, type: string, relPath = '', size = 1024): File {
  const f = new File([new Uint8Array(size)], name, { type });
  if (relPath) {
    Object.defineProperty(f, 'webkitRelativePath', { value: relPath, configurable: true });
  }
  return f;
}

describe('MediaVault Bug Fixes & Feature Upgrades', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.sessionStorage.clear();
    document.cookie = 'mv_stream_boost=; path=/; max-age=0';
  });

  it('smartClassifier splits videos, portrait shorts, nested comic folders, and loose images', () => {
    const batch = classifyUploadFiles([
      makeFile('movie.mp4', 'video/mp4'),
      makeFile('dance_short.mp4', 'video/mp4'),
      makeFile('MangaRoot/Vol1/01.jpg', 'image/jpeg', 'MangaRoot/Vol1/01.jpg'),
      makeFile('MangaRoot/Vol1/02.jpg', 'image/jpeg', 'MangaRoot/Vol1/02.jpg'),
      makeFile('MangaRoot/Vol2/01.png', 'image/png', 'MangaRoot/Vol2/01.png'),
      makeFile('wallpaper.jpg', 'image/jpeg'),
      makeFile('photo2.webp', 'image/webp'),
    ]);

    expect(batch.videos.map((v) => v.file.name)).toEqual(['movie.mp4']);
    expect(batch.shorts.map((s) => s.file.name)).toEqual(['dance_short.mp4']);
    expect(batch.comics).toHaveLength(2);
    expect(batch.comics[0].title).toBe('Vol1');
    expect(batch.comics[1].title).toBe('Vol2');
    expect(batch.images.map((i) => i.name)).toEqual(['wallpaper.jpg', 'photo2.webp']);

    const mergedComic = convertImagesToComicFolder(batch.images, 'Custom Gallery');
    expect(mergedComic.title).toBe('Custom Gallery');
    expect(mergedComic.files).toHaveLength(2);
  });

  it('persists 2x speed and mute state in sessionStorage and toggles mv_stream_boost cookie cleanly', () => {
    setSessionPlaybackRate(2);
    expect(getSessionPlaybackRate(1)).toBe(2);

    expect(getSessionMuted(false)).toBe(false);
    setSessionMuted(true);
    expect(getSessionMuted(false)).toBe(true);
    setSessionMuted(false);
    expect(getSessionMuted(true)).toBe(false);

    const boosted = syncStreamBoostCookie(2, 1.5);
    expect(boosted).toBe(true);
    expect(document.cookie).toContain('mv_stream_boost=1.50');

    const normal = syncStreamBoostCookie(1, 1.5);
    expect(normal).toBe(false);
    expect(document.cookie).not.toContain('mv_stream_boost=1.50');
  });

  it('resolves Shorts exit strictly to portrait library (/library?orientation=portrait) and Comics rollback', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.startsWith('/api/v1/media/s9/position')) {
        return new Response(
          JSON.stringify({ media_id: 's9', found: true, index: 30, page: 3, default_page: 3, limit: 24, total_items: 50, total_pages: 3 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.startsWith('/api/v1/comics/c9/position')) {
        return new Response(
          JSON.stringify({ comic_id: 'c9', found: true, index: 26, page: 2, default_page: 2, limit: 24, total_items: 30, total_pages: 2 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const shortBack = await resolveBackToListTarget('short', 's9', null, 24);
    expect(shortBack.to).toContain('/library?');
    expect(shortBack.to).toContain('orientation=portrait');
    expect(shortBack.to).toContain('page=3');
    expect(shortBack.to).toContain('focus_id=s9');

    const comicBack = await resolveBackToListTarget('comic', 'c9', null, 24);
    expect(comicBack.to).toContain('/comics?');
    expect(comicBack.to).toContain('page=2');
    expect(comicBack.to).toContain('focus_id=c9');
  });

  it('renders upfront 434 comic skeletons, jumps straight to page 200 centered window, and toggles HUD on double-click', async () => {
    const slots = Array.from({ length: 434 }, (_, i) => ({ page_number: i + 1, width: 800, height: 1200 }));
    const fetchedWindows: Array<{ offset: number; limit: number }> = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = new URL(String(input), 'http://localhost');
      if (url.pathname === '/api/v1/comics/c434') {
        const offset = Number(url.searchParams.get('offset') || '0');
        const limit = Number(url.searchParams.get('limit') || '10');
        fetchedWindows.push({ offset, limit });
        return new Response(
          JSON.stringify({
            id: 'c434',
            title: 'Bộ Truyện 434 Trang',
            description: '',
            source_folder: 'Mega',
            storage_dir: 'mega__c434',
            page_count: 434,
            size_bytes: 50 * 1024 * 1024,
            cover_page_index: 1,
            is_favorite: false,
            last_read_page: 1,
            created_at: '2026-12-12T00:00:00Z',
            updated_at: '2026-12-12T00:00:00Z',
            page_slots: slots,
            pages: Array.from({ length: 10 }, (_, idx) => ({
              id: `p-${idx + 1}`,
              comic_id: 'c434',
              page_number: idx + 1,
              original_filename: `${idx + 1}.jpg`,
              mime_type: 'image/jpeg',
              size_bytes: 1024,
              width: 800,
              height: 1200,
              url: `/api/v1/comics/c434/pages/${idx + 1}`,
              created_at: '2026-12-12T00:00:00Z',
            })),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.pathname === '/api/v1/comics/c434/pages') {
        const offset = Number(url.searchParams.get('offset') || '0');
        const limit = Number(url.searchParams.get('limit') || '10');
        fetchedWindows.push({ offset, limit });
        return new Response(
          JSON.stringify({
            pages: Array.from({ length: limit }, (_, idx) => ({
              id: `p-${offset + idx + 1}`,
              comic_id: 'c434',
              page_number: offset + idx + 1,
              original_filename: `${offset + idx + 1}.jpg`,
              mime_type: 'image/jpeg',
              size_bytes: 1024,
              width: 800,
              height: 1200,
              url: `/api/v1/comics/c434/pages/${offset + idx + 1}`,
              created_at: '2026-12-12T00:00:00Z',
            })),
            total_pages: 434,
            offset,
            limit,
            has_more: true,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.pathname.endsWith('/progress')) {
        return new Response(JSON.stringify({ id: 'c434' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      throw new Error(`Unexpected fetch: ${url.pathname}${url.search}`);
    });

    const { container } = render(
      <MemoryRouter initialEntries={['/comics/c434']}>
        <Routes>
          <Route path="/comics/:id" element={<ComicReaderPage />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByText('Trang 1 / 434')).toBeInTheDocument();
    // Upfront skeletons for all 434 frames rendered, while only initial 10 images mounted
    expect(container.querySelectorAll('[data-comic-page]')).toHaveLength(434);
    expect(container.querySelectorAll('img')).toHaveLength(10);

    // Jump straight to page 200 via scrubber -> loads centered slice 195..205 (offset=194, limit=11)
    const scrubber = screen.getByLabelText('Thanh trượt chọn trang');
    fireEvent.change(scrubber, { target: { value: '200' } });
    await waitFor(() => {
      expect(fetchedWindows.some((w) => w.offset === 194 && w.limit === 11)).toBe(true);
    });

    // Jump back to page 88 via options jump form -> loads centered slice 83..93 (offset=82, limit=11) cleanly even after prior jump
    fireEvent.click(screen.getByRole('button', { name: 'Tùy chọn' }));
    const jumpInput = screen.getByLabelText('Tới trang');
    fireEvent.change(jumpInput, { target: { value: '88' } });
    fireEvent.submit(jumpInput.closest('form')!);
    await waitFor(() => {
      expect(fetchedWindows.some((w) => w.offset === 82 && w.limit === 11)).toBe(true);
    });

    // Double-click reader shell hides header & footer HUD; double-click again restores it
    const shell = container.querySelector('.comic-reader-shell')!;
    fireEvent.doubleClick(shell);
    await waitFor(
      () => {
        expect(screen.queryByLabelText('Thanh tiêu đề đọc truyện')).toBeNull();
      },
      { timeout: 3000 },
    );
    fireEvent.doubleClick(shell);
    expect(await screen.findByLabelText('Thanh tiêu đề đọc truyện')).toBeInTheDocument();
  }, 15000);

  it('supports unified HeaderSearchBar across videos, shorts, comics, and images + Images viewer', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.startsWith('/api/v1/search/all')) {
        return new Response(
          JSON.stringify({
            query: 'Neon',
            type: 'all',
            total: 2,
            videos: { items: [], total: 0 },
            shorts: { items: [], total: 0 },
            comics: {
              items: [{ id: 'c1', title: 'Neon Genesis', description: '', source_folder: 'NG', storage_dir: 'c1', page_count: 12, size_bytes: 1024, cover_page_index: 1, is_favorite: false, last_read_page: 0, created_at: '2026-12-12T00:00:00Z', updated_at: '2026-12-12T00:00:00Z' }],
              total: 1,
            },
            images: {
              items: [{ id: 'im1', title: 'Neon Poster', description: '', original_filename: 'neon.png', mime_type: 'image/png', size_bytes: 2048, width: 1080, height: 1350, is_favorite: false, source_type: 'upload', file_url: '/api/v1/images/im1/file', thumb_url: '/api/v1/images/im1/thumb', created_at: '2026-12-12T00:00:00Z', updated_at: '2026-12-12T00:00:00Z' }],
              total: 1,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.startsWith('/api/v1/images?')) {
        return new Response(
          JSON.stringify({
            items: [{ id: 'im1', title: 'Neon Poster', description: '', original_filename: 'neon.png', mime_type: 'image/png', size_bytes: 2048, width: 1080, height: 1350, is_favorite: false, source_type: 'upload', file_url: '/api/v1/images/im1/file', thumb_url: '/api/v1/images/im1/thumb', created_at: '2026-12-12T00:00:00Z', updated_at: '2026-12-12T00:00:00Z' }],
            has_more: false,
            total_items: 1,
            page: 1,
            limit: 36,
            total_pages: 1,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    render(
      <MemoryRouter initialEntries={['/images']}>
        <HeaderSearchBar />
        <Routes>
          <Route path="/images" element={<ImagesPage />} />
          <Route path="/images/:id" element={<ImageViewerPage />} />
        </Routes>
      </MemoryRouter>,
    );

    const searchInput = screen.getByLabelText('Tìm kiếm tất cả nội dung');
    fireEvent.focus(searchInput);
    fireEvent.change(searchInput, { target: { value: 'Neon' } });

    expect(await screen.findByText(/Neon Genesis · 12 trang/i)).toBeInTheDocument();
    expect(screen.getByText(/Hình ảnh \(1\)/i)).toBeInTheDocument();

    expect(await screen.findByRole('heading', { name: 'Thư viện Hình ảnh' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('link', { name: 'Xem Neon Poster' }));
    expect(await screen.findByText(/Ảnh 1 \/ 1/i)).toBeInTheDocument();
  });

  it('renders discrete allowlisted Admin settings presets without free-form text fields', async () => {
    let savedChunk = 4;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === '/api/v1/admin/storage') {
        return new Response(
          JSON.stringify({
            total_bytes: 100e9,
            available_bytes: 80e9,
            reserve_bytes: 5e9,
            low_space: false,
            same_filesystem: true,
            quota_bytes: 50e9,
            vault_used_bytes: 1e9,
            vault_available_bytes: 49e9,
            vault_breakdown: { library_bytes: 5e8, comics_bytes: 3e8, images_bytes: 2e8, staging_bytes: 0, thumbnails_bytes: 0, total_bytes: 1e9 },
            quota_exceeded: false,
            max_safe_quota_bytes: 95e9,
            media: { total_media: 1, ready_media: 1, missing_media: 0, ready_posters: 1, total_media_bytes: 5e8, total_thumbnail_bytes: 0 },
            comics: { total_comics: 1, total_pages: 10, total_comic_bytes: 3e8 },
            images: { total_images: 2, total_image_bytes: 2e8 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.startsWith('/api/v1/admin/jobs')) {
        return new Response(
          JSON.stringify({ stats: { queued: 0, deferred: 0, running: 0, failed: 0, max_pending: 50, paused: false }, items: [], total_items: 0, page: 1, limit: 10, total_pages: 1 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.startsWith('/api/v1/history')) {
        return new Response(
          JSON.stringify({ items: [], total_items: 0, page: 1, limit: 10, total_pages: 1 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === '/api/v1/admin/settings' && (!init?.method || init.method === 'GET')) {
        return new Response(
          JSON.stringify({
            settings: {
              stream_chunk_mb: savedChunk,
              x2_boost_multiplier: 1.5,
              default_playback_rate: 1,
              autoplay_next_default: true,
              completion_threshold_pct: 90,
              thumbnail_preset: 'balanced',
              library_page_size: 24,
              comics_page_size: 24,
              images_page_size: 36,
              comic_window_size: 10,
              comic_default_mode: 'strip',
              upload_chunk_mb: 4,
              comic_upload_batch_files: 4,
              comic_upload_batch_mb: 16,
              job_timeout_seconds: 60,
            },
            options: {
              stream_chunk_mb: [{ value: 4, label: '4 MiB' }, { value: 8, label: '8 MiB' }],
              x2_boost_multiplier: [{ value: 1.5, label: '1.5×' }, { value: 2, label: '2.0×' }],
              default_playback_rate: [{ value: 1, label: '1.0×' }, { value: 2, label: '2.0×' }],
              completion_threshold_pct: [{ value: 90, label: '90%' }],
              thumbnail_preset: [{ key: 'balanced', label: 'Cân bằng (480×270 · Q65)', max_width: 480, max_height: 270, quality: 65 }],
              library_page_size: [{ value: 24, label: '24 / trang' }],
              comics_page_size: [{ value: 24, label: '24 / trang' }],
              images_page_size: [{ value: 36, label: '36 / trang' }],
              comic_window_size: [{ value: 10, label: '10 trang / đợt' }],
              comic_default_mode: [{ value: 'strip', label: 'Cuộn dọc' }],
              upload_chunk_mb: [{ value: 4, label: '4 MiB' }],
              comic_upload_batch_files: [{ value: 4, label: '4 ảnh / đợt' }],
              comic_upload_batch_mb: [{ value: 16, label: '16 MiB / đợt' }],
              job_timeout_seconds: [{ value: 60, label: '60 giây' }],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === '/api/v1/admin/settings' && init?.method === 'PUT') {
        const body = JSON.parse(String(init.body));
        savedChunk = body.stream_chunk_mb;
        return new Response(JSON.stringify({ settings: body, options: {} }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    render(
      <MemoryRouter initialEntries={['/admin']}>
        <AdminPage />
      </MemoryRouter>,
    );

    fireEvent.click(await screen.findByRole('tab', { name: 'Cài đặt' }));
    const chunkSelect = await screen.findByLabelText('Kích thước chunk stream video');
    fireEvent.change(chunkSelect, { target: { value: '8' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu cài đặt' }));

    await waitFor(() => expect(savedChunk).toBe(8));
    expect(await screen.findByText(/Đã lưu và áp dụng cài đặt hệ thống/i)).toBeInTheDocument();
  });

  it('supports XSyncPanel Method A session scan, Method B JSON import, and Catalog Video/Photo viewer with >1h link stream', async () => {
    let sessionValid = false;
    let hasCookie = false;
    let scanning = false;
    let catalogItems = [
      {
        id: 'xc_long',
        tweet_id: '3001',
        media_key: 'mk_3001',
        source: 'bookmarks',
        author_handle: 'streamer_x',
        title: '@streamer_x — Long 90m Video',
        media_type: 'video',
        duration_ms: 5400000,
        width: 1920,
        height: 1080,
        thumbnail_url: 'https://pbs.twimg.com/ext_tw_video_thumb/3001.jpg',
        media_url: 'https://video.twimg.com/ext_tw_video/3001/vid/1280x720/a.mp4',
        status: 'listed',
        is_long_video: true,
        scanned_at: '2026-12-13T00:00:00Z',
      },
      {
        id: 'xc_photo',
        tweet_id: '3002',
        media_key: 'mk_3002',
        source: 'likes',
        author_handle: 'artist_x',
        title: '@artist_x — Art Shot',
        media_type: 'photo',
        duration_ms: 0,
        width: 1200,
        height: 1500,
        thumbnail_url: 'https://pbs.twimg.com/media/3002.jpg',
        media_url: 'https://pbs.twimg.com/media/3002.jpg?name=orig',
        status: 'listed',
        is_long_video: false,
        scanned_at: '2026-12-13T00:00:00Z',
      },
    ];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = new URL(String(input), 'http://localhost');
      const method = init?.method || 'GET';
      if (url.pathname === '/api/v1/integrations/x/status') {
        const jobs = scanning
          ? [{ id: 'xj1', source: 'scan_both', status: 'running', total_items: 5, imported_items: 2, skipped_items: 0, failed_items: 0, current_item: 'Đang quét Bookmarks trang 1', created_at: '2026-12-13T00:00:00Z', updated_at: '2026-12-13T00:00:00Z' }]
          : [];
        return new Response(
          JSON.stringify({
            connection: {
              connected: false,
              configured: false,
              has_client_secret: false,
              has_session_cookie: hasCookie,
              session_valid: sessionValid,
              account_handle: sessionValid ? 'stephen_x' : '',
              auto_sync_enabled: false,
              sync_bookmarks: true,
              sync_likes: true,
              sync_interval_minutes: 60,
              group_multi_photos_as_comic: true,
              catalog_videos: 1,
              catalog_photos: 1,
              catalog_long_videos: 1,
              catalog_total: catalogItems.length,
            },
            jobs,
            imported_items: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.pathname === '/api/v1/integrations/x/session/import' && method === 'POST') {
        hasCookie = true;
        sessionValid = true;
        return new Response(
          JSON.stringify({
            connection: {
              has_session_cookie: true,
              session_valid: true,
              account_handle: 'stephen_x',
              catalog_videos: 1,
              catalog_photos: 1,
              catalog_total: 2,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.pathname === '/api/v1/integrations/x/scan' && method === 'POST') {
        scanning = true;
        return new Response(
          JSON.stringify({ id: 'xj1', source: 'scan_both', status: 'queued', total_items: 0, imported_items: 0, skipped_items: 0, failed_items: 0, created_at: '2026-12-13T00:00:00Z', updated_at: '2026-12-13T00:00:00Z' }),
          { status: 202, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.pathname === '/api/v1/integrations/x/catalog' && method === 'GET') {
        const mType = url.searchParams.get('media_type') || 'video';
        const filtered = catalogItems.filter((it) => (mType === 'photo' ? it.media_type === 'photo' : it.media_type !== 'photo'));
        return new Response(
          JSON.stringify({
            items: filtered,
            counts: { total: 2, videos: 1, photos: 1, long_videos: 1, downloaded: 0, linked: 0 },
            page: 1,
            limit: 24,
            total_items: filtered.length,
            total_pages: 1,
            has_more: false,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.pathname === '/api/v1/integrations/x/catalog/xc_long/link' && method === 'POST') {
        return new Response(JSON.stringify({ media_id: 'ext_m1', watch_type: 'video' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.pathname === '/api/v1/integrations/x/catalog/import-json' && method === 'POST') {
        return new Response(JSON.stringify({ imported: 1, skipped: 0, total: 1 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      throw new Error(`Unexpected fetch: ${method} ${url.pathname}`);
    });

    render(
      <MemoryRouter>
        <XSyncPanel />
      </MemoryRouter>,
    );

    expect(await screen.findByText(/Chưa nạp phiên đăng nhập X/i)).toBeInTheDocument();

    // Import Cookie JSON (Method A)
    fireEvent.change(screen.getByLabelText(/Dán cookie JSON/i), {
      target: { value: '[{"name":"auth_token","value":"abc"},{"name":"ct0","value":"def"}]' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Lưu & Kiểm tra phiên X/i }));
    expect(await screen.findByText(/Phiên còn hiệu lực · @stephen_x/i)).toBeInTheDocument();

    // Start active scan -> shows loading banner
    fireEvent.click(screen.getByRole('button', { name: /Quét đồng bộ ngay/i }));
    expect(await screen.findByText(/Đang quét danh sách Bookmarks & Likes trên X/i)).toBeInTheDocument();

    // Open Catalog Viewer -> Video tab (>1h badge + Phát qua link modal + Lưu link)
    fireEvent.click(screen.getByRole('button', { name: /Xem danh sách \(2\)/i }));
    expect(await screen.findByText('@streamer_x — Long 90m Video')).toBeInTheDocument();
    expect(screen.getByText(/Dài > 1 giờ · Nên phát qua link/i)).toBeInTheDocument();

    // Open link stream modal
    fireEvent.click(screen.getByRole('button', { name: 'Phát qua link' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Đóng' }));

    // Save link into library
    fireEvent.click(screen.getByRole('button', { name: 'Lưu link vào kho' }));
    expect(await screen.findByText(/Đã lưu "@streamer_x — Long 90m Video" vào thư viện phát qua link/i)).toBeInTheDocument();

    // Switch to Hình ảnh tab
    fireEvent.click(screen.getByRole('tab', { name: /Hình ảnh \(1\)/i }));
    expect(await screen.findByText('@artist_x — Art Shot')).toBeInTheDocument();

    // Method B: JSON Import
    fireEvent.change(screen.getByLabelText(/Dán nội dung JSON xuất từ script X/i), {
      target: { value: '{"items":[{"tweet_id":"9","media_type":"photo","media_url":"https://pbs.twimg.com/media/9.jpg"}]}' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Nạp JSON vào Danh sách/i }));
    expect(await screen.findByText(/Đã nhập 1 mục mới/i)).toBeInTheDocument();
  });
});
