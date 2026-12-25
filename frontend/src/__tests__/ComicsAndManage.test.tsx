import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ComicReaderPage } from '../pages/ComicReaderPage';
import { ImagesPage } from '../pages/ImagesPage';
import { ComicsPage } from '../pages/ComicsPage';
import { LibraryPage } from '../pages/LibraryPage';
import { ManageComicDetailPage } from '../pages/ManageComicDetailPage';
import { ManagePage } from '../pages/ManagePage';
import { ManageVideoDetailPage } from '../pages/ManageVideoDetailPage';
import { groupComicFilesByFolder } from '../utils/comicFolderParser';

function makeFileWithRelPath(relPath: string, name: string, size = 512): File {
  const f = new File([new Uint8Array(size)], name, { type: 'image/jpeg' });
  Object.defineProperty(f, 'webkitRelativePath', { value: relPath, configurable: true });
  return f;
}

describe('Comics & Manage Studio', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('groups multi-folder comic uploads by parent folder and naturally sorts page numbers', () => {
    const files = [
      makeFileWithRelPath('1-20/ComicB/10.jpg', '10.jpg'),
      makeFileWithRelPath('1-20/ComicB/2.jpg', '2.jpg'),
      makeFileWithRelPath('1-20/ComicB/Thumbs.db', 'Thumbs.db'),
      makeFileWithRelPath('1-20/ComicA/1.jpg', '1.jpg'),
      makeFileWithRelPath('1-20/ComicA/2.png', '2.png'),
    ];

    const parsed = groupComicFilesByFolder(files);
    expect(parsed).toHaveLength(2);
    expect(parsed[0].title).toBe('ComicA');
    expect(parsed[0].files.map((f) => f.name)).toEqual(['1.jpg', '2.png']);
    expect(parsed[1].title).toBe('ComicB');
    expect(parsed[1].files.map((f) => f.name)).toEqual(['2.jpg', '10.jpg']);
  });

  it('restores each media tab’s last page when reopened without URL parameters', async () => {
    const visited: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = new URL(String(input), 'http://localhost');
      if (url.pathname === '/api/v1/collections' || url.pathname === '/api/v1/tags') {
        return Response.json({ items: [] });
      }
      visited.push(url.pathname + ':' + url.searchParams.get('page'));
      return Response.json({ items: [], total_items: 100, total_pages: 6 });
    });

    const visit = (path: string) => render(
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/library" element={<LibraryPage />} />
          <Route path="/comics" element={<ComicsPage />} />
          <Route path="/images" element={<ImagesPage />} />
        </Routes>
      </MemoryRouter>,
    );

    try {
      for (const [route, apiPath, page] of [
        ['library', '/api/v1/media', '4'],
        ['comics', '/api/v1/comics', '3'],
        ['images', '/api/v1/images', '2'],
      ]) {
        const tab = visit('/' + route + '?page=' + page);
        await waitFor(() => expect(visited).toContain(apiPath + ':' + page));
        tab.unmount();
      }

      visited.length = 0;
      for (const [route, apiPath, page] of [
        ['library', '/api/v1/media', '4'],
        ['comics', '/api/v1/comics', '3'],
        ['images', '/api/v1/images', '2'],
      ]) {
        const tab = visit('/' + route);
        await waitFor(() => expect(visited).toContain(apiPath + ':' + page));
        tab.unmount();
      }
    } finally {
      sessionStorage.clear();
      localStorage.removeItem('mediavault.position.library');
      localStorage.removeItem('mediavault.position.comics');
      localStorage.removeItem('mediavault.position.images');
    }
  });

  it('renders ComicsPage and ComicReaderPage for viewing only with no edit or delete buttons', async () => {
    const sampleComic = {
      id: 'c1',
      title: 'Hành trình phương Bắc',
      description: 'Tập 1',
      source_folder: '1-20/HanhTrinh',
      storage_dir: 'hanh_trinh__c1',
      page_count: 2,
      size_bytes: 2048,
      cover_page_index: 1,
      cover_url: '/api/v1/comics/c1/cover',
      is_favorite: false,
      last_read_page: 1,
      created_at: '2026-12-12T00:00:00Z',
      updated_at: '2026-12-12T00:00:00Z',
      pages: [
        {
          id: 'p1',
          comic_id: 'c1',
          page_number: 1,
          original_filename: '1.jpg',
          mime_type: 'image/jpeg',
          size_bytes: 1024,
          width: 800,
          height: 1200,
          url: '/api/v1/comics/c1/pages/1',
          created_at: '2026-12-12T00:00:00Z',
        },
        {
          id: 'p2',
          comic_id: 'c1',
          page_number: 2,
          original_filename: '2.jpg',
          mime_type: 'image/jpeg',
          size_bytes: 1024,
          width: 800,
          height: 1200,
          url: '/api/v1/comics/c1/pages/2',
          created_at: '2026-12-12T00:00:00Z',
        },
      ],
    };

    const nextComic = { ...sampleComic, id: 'c2', title: 'Mùa gió mới', last_read_page: 2 };
    let patchedFavorite: boolean | undefined;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.startsWith('/api/v1/comics?')) {
        return new Response(
          JSON.stringify({ items: [sampleComic, nextComic], has_more: false, total_items: 2, page: 1, limit: 24, total_pages: 1 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.startsWith('/api/v1/comics/c2') && (!init?.method || init.method === 'GET')) {
        return Response.json(nextComic);
      }
      if (url.startsWith('/api/v1/comics/c1') && (!init?.method || init.method === 'GET')) {
        return new Response(JSON.stringify(sampleComic), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url === '/api/v1/comics/c1' && init?.method === 'PATCH') {
        const body = JSON.parse(String(init.body));
        patchedFavorite = body.is_favorite;
        return new Response(JSON.stringify({ ...sampleComic, is_favorite: body.is_favorite, pages: undefined }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    render(
      <MemoryRouter initialEntries={['/comics']}>
        <Routes>
          <Route path="/comics" element={<ComicsPage />} />
          <Route path="/comics/:id" element={<ComicReaderPage />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByText('Hành trình phương Bắc')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Chỉnh sửa/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Xóa/i })).toBeNull();

    fireEvent.click(screen.getByRole('link', { name: 'Đọc Hành trình phương Bắc' }));
    expect(await screen.findByText('Trang 1 / 2')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Chỉnh sửa/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Xóa/i })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Yêu thích' }));
    await waitFor(() => expect(patchedFavorite).toBe(true));
    // Verify pages remained rendered even though PATCH response omitted pages
    expect(screen.getByText('Trang 1 / 2')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Tùy chọn' }));
    fireEvent.click(screen.getByRole('button', { name: 'Truyện sau' }));
    expect(await screen.findByRole('heading', { name: 'Mùa gió mới' })).toBeInTheDocument();
    expect(screen.getByText('Trang 2 / 2')).toBeInTheDocument();
  });

  it('supports Video and Comic CRUD + bulk delete on dedicated ManagePage', async () => {
    const videoItem = {
      id: 'v1',
      title: 'Video Gốc',
      description: '',
      original_filename: 'goc.mp4',
      container: 'mp4',
      mime_type: 'video/mp4',
      size_bytes: 2048,
      duration_ms: 10000,
      width: 1280,
      height: 720,
      video_codec: 'h264',
      video_bitrate: 1000000,
      audio_codec: 'aac',
      audio_channels: 2,
      audio_bitrate: 128000,
      metadata_status: 'ready',
      thumbnail_status: 'ready',
      media_status: 'ready',
      is_favorite: false,
      thumbnail_version: 1,
      created_at: '2026-12-12T00:00:00Z',
      updated_at: '2026-12-12T00:00:00Z',
      collections: [],
      tags: [],
    };
    const comicItem = {
      id: 'c1',
      title: 'Truyện Gốc',
      description: '',
      source_folder: '1-20/TruyenGoc',
      storage_dir: 'truyen_goc__c1',
      page_count: 2,
      size_bytes: 2048,
      cover_page_index: 1,
      cover_url: '/api/v1/comics/c1/cover',
      is_favorite: false,
      last_read_page: 0,
      created_at: '2026-12-12T00:00:00Z',
      updated_at: '2026-12-12T00:00:00Z',
      pages: [
        {
          id: 'p1',
          comic_id: 'c1',
          page_number: 1,
          original_filename: '1.jpg',
          mime_type: 'image/jpeg',
          size_bytes: 1024,
          width: 800,
          height: 1200,
          url: '/api/v1/comics/c1/pages/1',
          created_at: '2026-12-12T00:00:00Z',
        },
        {
          id: 'p2',
          comic_id: 'c1',
          page_number: 2,
          original_filename: '2.jpg',
          mime_type: 'image/jpeg',
          size_bytes: 1024,
          width: 800,
          height: 1200,
          url: '/api/v1/comics/c1/pages/2',
          created_at: '2026-12-12T00:00:00Z',
        },
      ],
    };

    let patchedVideoTitle = '';
    let bulkDeletedVideos: string[] = [];
    let patchedCoverIndex = 1;
    let deletedComicPage = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.startsWith('/api/v1/collections') || url.startsWith('/api/v1/tags')) {
        return new Response(JSON.stringify({ items: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.startsWith('/api/v1/media?')) {
        return new Response(
          JSON.stringify({
            items: [{ ...videoItem, title: patchedVideoTitle || videoItem.title }],
            has_more: false,
            total_items: 1,
            page: 1,
            limit: 12,
            total_pages: 1,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === '/api/v1/media/v1' && (!init?.method || init.method === 'GET')) {
        return new Response(JSON.stringify({ ...videoItem, title: patchedVideoTitle || videoItem.title }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url === '/api/v1/media/v1' && init?.method === 'PATCH') {
        const body = JSON.parse(String(init.body));
        patchedVideoTitle = body.title;
        return new Response(JSON.stringify({ ...videoItem, title: patchedVideoTitle }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url === '/api/v1/media/bulk-delete') {
        bulkDeletedVideos = JSON.parse(String(init?.body)).ids;
        return new Response(JSON.stringify({ deleted: bulkDeletedVideos.length, failed: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.startsWith('/api/v1/comics?')) {
        return new Response(
          JSON.stringify({ items: [comicItem], has_more: false, total_items: 1, page: 1, limit: 12, total_pages: 1 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.startsWith('/api/v1/comics/c1') && (!init?.method || init.method === 'GET')) {
        return new Response(
          JSON.stringify({
            ...comicItem,
            cover_page_index: patchedCoverIndex,
            pages: comicItem.pages.filter((p) => p.page_number !== deletedComicPage),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === '/api/v1/comics/c1' && init?.method === 'PATCH') {
        const body = JSON.parse(String(init.body));
        if (typeof body.cover_page_index === 'number') patchedCoverIndex = body.cover_page_index;
        return new Response(JSON.stringify({ ...comicItem, cover_page_index: patchedCoverIndex }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url === '/api/v1/comics/c1/pages/2' && init?.method === 'DELETE') {
        deletedComicPage = 2;
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    render(
      <MemoryRouter initialEntries={['/manage']}>
        <Routes>
          <Route path="/manage" element={<ManagePage />} />
          <Route path="/manage/videos/:id" element={<ManageVideoDetailPage />} />
          <Route path="/manage/comics/:id" element={<ManageComicDetailPage />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByText('Video Gốc')).toBeInTheDocument();

    // Navigate to dedicated video edit detail page
    fireEvent.click(screen.getByRole('link', { name: 'Chỉnh sửa' }));
    const titleInput = await screen.findByLabelText('Tiêu đề video');
    fireEvent.change(titleInput, { target: { value: 'Video Đã Đổi Tên' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu thay đổi' }));
    await waitFor(() => expect(patchedVideoTitle).toBe('Video Đã Đổi Tên'));

    // Return to ManagePage and bulk delete video via ConfirmDialog
    fireEvent.click(screen.getByRole('link', { name: /Quay lại Quản lý/i }));
    expect(await screen.findByText('Video Đã Đổi Tên')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: /Chọn Video Đã Đổi Tên/i }));
    fireEvent.click(screen.getByRole('button', { name: /Xóa \(1\)/i }));
    fireEvent.click(await screen.findByRole('button', { name: 'Xóa 1 video' }));
    await waitFor(() => expect(bulkDeletedVideos).toEqual(['v1']));

    // Switch to Quản lý Truyện tab and navigate to dedicated comic detail edit page
    fireEvent.click(screen.getByRole('tab', { name: /Quản lý Truyện/i }));
    expect(await screen.findByText('Truyện Gốc')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('link', { name: 'Chỉnh sửa' }));
    const setCoverBtn = await screen.findByRole('button', { name: 'Đặt bìa' });
    fireEvent.click(setCoverBtn);
    await waitFor(() => expect(patchedCoverIndex).toBe(2));

    fireEvent.click(screen.getByRole('button', { name: 'Xóa trang 2' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Xác nhận xóa' }));
    await waitFor(() => expect(deletedComicPage).toBe(2));
  });

  it('loads comic pages in batches of 10 in ManageComicDetailPage ("Xem thêm 10 ảnh" + "Xem tất cả") and triggers next 10 on 9th image in ComicReaderPage', async () => {
    const allPages = Array.from({ length: 25 }, (_, i) => ({
      id: `p-${i + 1}`,
      comic_id: 'c25',
      page_number: i + 1,
      original_filename: `${String(i + 1).padStart(2, '0')}.jpg`,
      mime_type: 'image/jpeg',
      size_bytes: 1024,
      width: 800,
      height: 1200,
      url: `/api/v1/comics/c25/pages/${i + 1}`,
      created_at: '2026-12-12T00:00:00Z',
    }));

    const baseComic = {
      id: 'c25',
      title: 'Bộ Dài 25 Trang',
      description: '',
      source_folder: '1-20/BoDai',
      storage_dir: 'bo_dai__c25',
      page_count: 25,
      size_bytes: 25 * 1024,
      cover_page_index: 1,
      cover_url: '/api/v1/comics/c25/cover',
      is_favorite: false,
      last_read_page: 1,
      created_at: '2026-12-12T00:00:00Z',
      updated_at: '2026-12-12T00:00:00Z',
    };

    const windowRequests: Array<{ offset: number; limit: number }> = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = new URL(String(input), 'http://localhost');
      if (url.pathname === '/api/v1/comics/c25') {
        const offset = Number(url.searchParams.get('offset') || '0');
        const limit = Number(url.searchParams.get('limit') || '10');
        windowRequests.push({ offset, limit });
        return new Response(
          JSON.stringify({ ...baseComic, pages: allPages.slice(offset, offset + limit) }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.pathname === '/api/v1/comics/c25/pages') {
        const offset = Number(url.searchParams.get('offset') || '0');
        const limit = Number(url.searchParams.get('limit') || '10');
        windowRequests.push({ offset, limit });
        const slice = allPages.slice(offset, offset + limit);
        return new Response(
          JSON.stringify({
            pages: slice,
            total_pages: 25,
            offset,
            limit,
            has_more: offset + slice.length < 25,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.pathname.endsWith('/progress')) {
        return new Response(JSON.stringify(baseComic), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      throw new Error(`Unexpected fetch: ${url.pathname}${url.search}`);
    });

    // 1. ManageComicDetailPage loads only first 10 pages, then "Xem thêm 10 ảnh" -> 20/25, then "Xem tất cả (10 ảnh/lần)" -> 25/25
    const manageMount = render(
      <MemoryRouter initialEntries={['/manage/comics/c25']}>
        <Routes>
          <Route path="/manage/comics/:id" element={<ManageComicDetailPage />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByText(/Đang hiển thị 10\/25 ảnh/i)).toBeInTheDocument();
    expect(windowRequests).toEqual([{ offset: 0, limit: 10 }]);

    fireEvent.click(screen.getByRole('button', { name: /Xem thêm 10 ảnh/i }));
    expect(await screen.findByText(/Đang hiển thị 20\/25 ảnh/i)).toBeInTheDocument();
    expect(windowRequests).toEqual([
      { offset: 0, limit: 10 },
      { offset: 10, limit: 10 },
    ]);

    fireEvent.click(screen.getByRole('button', { name: /Xem tất cả \(10 ảnh\/lần\)/i }));
    expect(await screen.findByText(/Đang hiển thị 25\/25 ảnh/i)).toBeInTheDocument();
    expect(windowRequests).toEqual([
      { offset: 0, limit: 10 },
      { offset: 10, limit: 10 },
      { offset: 20, limit: 10 },
    ]);

    manageMount.unmount();
    windowRequests.length = 0;

    // 2. ComicReaderPage loads first 10 pages, and automatically loads pages 11..20 when reaching page 9
    render(
      <MemoryRouter initialEntries={['/comics/c25']}>
        <Routes>
          <Route path="/comics/:id" element={<ComicReaderPage />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByText('Trang 1 / 25')).toBeInTheDocument();
    expect(windowRequests).toEqual([{ offset: 0, limit: 10 }]);

    // Open options and switch to single-page mode, then jump to page 8 (does NOT prefetch yet)
    fireEvent.click(screen.getByRole('button', { name: /Tùy chọn/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Từng trang' }));
    const pageSelect = screen.getByLabelText('Chọn trang');
    fireEvent.change(pageSelect, { target: { value: '8' } });
    await waitFor(() => expect(screen.getByText('Trang 8 / 25')).toBeInTheDocument());
    expect(windowRequests).toEqual([{ offset: 0, limit: 10 }]);

    // Navigate to page 9 -> triggers loading next 10 pages (offset=10, limit=10)
    fireEvent.click(screen.getAllByRole('button', { name: 'Trang sau' })[0]);
    await waitFor(() =>
      expect(windowRequests).toEqual([
        { offset: 0, limit: 10 },
        { offset: 10, limit: 10 },
      ]),
    );
  });
});
