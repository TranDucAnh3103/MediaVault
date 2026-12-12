import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ComicReaderPage } from '../pages/ComicReaderPage';
import { ComicsPage } from '../pages/ComicsPage';
import { ManagePage } from '../pages/ManagePage';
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

    let patchedFavorite: boolean | undefined;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.startsWith('/api/v1/comics?')) {
        return new Response(
          JSON.stringify({ items: [sampleComic], has_more: false, total_items: 1, page: 1, limit: 24, total_pages: 1 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === '/api/v1/comics/c1' && (!init?.method || init.method === 'GET')) {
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
          JSON.stringify({ items: [videoItem], has_more: false, total_items: 1, page: 1, limit: 12, total_pages: 1 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === '/api/v1/media/v1' && (!init?.method || init.method === 'GET')) {
        return new Response(JSON.stringify(videoItem), { status: 200, headers: { 'Content-Type': 'application/json' } });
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
      if (url === '/api/v1/comics/c1' && (!init?.method || init.method === 'GET')) {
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
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByText('Video Gốc')).toBeInTheDocument();

    // Edit video title
    fireEvent.click(screen.getByRole('button', { name: 'Chỉnh sửa' }));
    const titleInput = await screen.findByLabelText('Tiêu đề video');
    fireEvent.change(titleInput, { target: { value: 'Video Đã Đổi Tên' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu thay đổi' }));
    await waitFor(() => expect(patchedVideoTitle).toBe('Video Đã Đổi Tên'));

    // Bulk delete video via ConfirmDialog
    fireEvent.click(screen.getByRole('checkbox', { name: /Chọn Video Đã Đổi Tên/i }));
    fireEvent.click(screen.getByRole('button', { name: /Xóa \(1\)/i }));
    fireEvent.click(await screen.findByRole('button', { name: 'Xóa 1 video' }));
    await waitFor(() => expect(bulkDeletedVideos).toEqual(['v1']));

    // Switch to Quản lý Truyện tab
    fireEvent.click(screen.getByRole('tab', { name: /Quản lý Truyện/i }));
    expect(await screen.findByText('Truyện Gốc')).toBeInTheDocument();

    // Edit comic cover & delete page 2
    fireEvent.click(screen.getByRole('button', { name: 'Chỉnh sửa' }));
    const setCoverBtn = await screen.findByRole('button', { name: 'Đặt bìa' });
    fireEvent.click(setCoverBtn);
    await waitFor(() => expect(patchedCoverIndex).toBe(2));

    fireEvent.click(screen.getByRole('button', { name: 'Xóa trang 2' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Xóa trang' }));
    await waitFor(() => expect(deletedComicPage).toBe(2));
  });
});
