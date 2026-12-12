import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { UploadQueueProvider, useUploadQueue } from '../context/UploadQueueContext';
import { UploadPage } from '../pages/UploadPage';

describe('Persistent Sequential UploadQueue (multi-file + cross-page persistence)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('queues multiple selected files sequentially without concurrent 429 collisions and preserves progress across route changes', async () => {
    let activeCreateCalls = 0;
    let activeServerSessions = 0;
    let releaseFirstPatch!: () => void;
    const firstPatchGate = new Promise<void>((resolve) => {
      releaseFirstPatch = resolve;
    });

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === '/api/v1/collections' || url === '/api/v1/imports/drive') {
        return new Response(JSON.stringify({ items: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url === '/api/v1/uploads' && (init?.method || 'GET') === 'GET') {
        return new Response(JSON.stringify({ items: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url === '/api/v1/uploads' && init?.method === 'POST') {
        activeCreateCalls += 1;
        if (activeServerSessions > 0) {
          return new Response(
            JSON.stringify({ error: { code: 'too_many_uploads', message: 'another upload is already active', request_id: 'r1' } }),
            { status: 429, headers: { 'Content-Type': 'application/json' } },
          );
        }
        activeServerSessions = 1;
        const body = JSON.parse(String(init.body));
        const sid = body.original_filename === 'alpha.mp4' ? 's-alpha' : 's-beta';
        return new Response(
          JSON.stringify({
            id: sid,
            original_filename: body.original_filename,
            title: body.title,
            expected_size: body.expected_size,
            offset: 0,
            chunk_size: 1024,
            status: 'uploading',
            expires_at: '2026-12-13T00:00:00Z',
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.startsWith('/api/v1/uploads/') && init?.method === 'PATCH') {
        const sid = url.split('/').pop()!;
        if (sid === 's-alpha') {
          await firstPatchGate;
        }
        return new Response(
          JSON.stringify({
            id: sid,
            original_filename: sid === 's-alpha' ? 'alpha.mp4' : 'beta.mp4',
            title: sid,
            expected_size: 6,
            offset: 6,
            chunk_size: 1024,
            status: 'uploading',
            expires_at: '2026-12-13T00:00:00Z',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/complete') && init?.method === 'POST') {
        activeServerSessions = 0;
        const sid = url.includes('s-alpha') ? 's-alpha' : 's-beta';
        return new Response(
          JSON.stringify({
            media_id: sid === 's-alpha' ? 'med-alpha' : 'med-beta',
            title: sid,
            original_filename: sid === 's-alpha' ? 'alpha.mp4' : 'beta.mp4',
            size_bytes: 6,
            sha256: 'abc',
            mime_type: 'video/mp4',
            container: 'mp4',
            media_status: 'processing_metadata',
            metadata_status: 'pending',
            thumbnail_status: 'pending',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`Unexpected fetch: ${init?.method || 'GET'} ${url}`);
    });

    function OtherPage() {
      const { pendingTotalCount, activeEntry } = useUploadQueue();
      return (
        <div>
          <p>Other page pending: {pendingTotalCount}</p>
          <p>Active file: {activeEntry?.file.name || 'none'}</p>
          <Link to="/upload">Quay lại Tải lên</Link>
        </div>
      );
    }

    render(
      <UploadQueueProvider>
        <MemoryRouter initialEntries={['/upload']}>
          <Routes>
            <Route
              path="/upload"
              element={
                <div>
                  <Link to="/other">Đi trang khác</Link>
                  <UploadPage />
                </div>
              }
            />
            <Route path="/other" element={<OtherPage />} />
          </Routes>
        </MemoryRouter>
      </UploadQueueProvider>,
    );

    fireEvent.click(screen.getByRole('tab', { name: /Tải tệp từ máy/i }));
    const fileInput = screen.getByLabelText('Chọn tệp video');
    const file1 = new File([new Uint8Array(6)], 'alpha.mp4', { type: 'video/mp4' });
    const file2 = new File([new Uint8Array(6)], 'beta.mp4', { type: 'video/mp4' });

    fireEvent.change(fileInput, { target: { files: [file1, file2] } });

    expect(await screen.findByText(/#1 · alpha\.mp4/i)).toBeInTheDocument();
    expect(screen.getByText(/#2 · beta\.mp4/i)).toBeInTheDocument();
    expect(screen.getByText(/Đang chờ trong hàng đợi/i)).toBeInTheDocument();

    // Only 1 POST /uploads was fired while file1 is in flight (zero concurrent 429 collisions)
    await waitFor(() => {
      expect(activeCreateCalls).toBe(1);
    });

    // Navigate away while alpha.mp4 is still uploading
    fireEvent.click(screen.getByRole('link', { name: 'Đi trang khác' }));
    expect(await screen.findByText('Other page pending: 2')).toBeInTheDocument();
    expect(screen.getByText('Active file: alpha.mp4')).toBeInTheDocument();

    // Navigate back and verify queue is still preserved instead of wiped out
    fireEvent.click(screen.getByRole('link', { name: 'Quay lại Tải lên' }));
    expect(await screen.findByText(/#1 · alpha\.mp4/i)).toBeInTheDocument();

    // Finish first upload and ensure second queued file automatically advances and completes sequentially
    releaseFirstPatch();

    await waitFor(() => {
      const completedBadges = screen.getAllByText(/100%\) — Hoàn tất/i);
      expect(completedBadges).toHaveLength(2);
    });
    expect(activeCreateCalls).toBe(2);
    expect(fetchMock).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ status: 429 }));
  });

  it('persists comic folder upload queue across route navigation and creates each comic exactly once without duplicates', async () => {
    const createdTitles: string[] = [];
    let releaseFirstPages!: () => void;
    const firstPagesGate = new Promise<void>((resolve) => {
      releaseFirstPages = resolve;
    });

    const makeComicImg = (relPath: string, name: string) => {
      const f = new File([new Uint8Array(64)], name, { type: 'image/jpeg' });
      Object.defineProperty(f, 'webkitRelativePath', { value: relPath, configurable: true });
      return f;
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === '/api/v1/collections' || url === '/api/v1/imports/drive' || url === '/api/v1/uploads') {
        return new Response(JSON.stringify({ items: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url === '/api/v1/comics' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body));
        createdTitles.push(body.title);
        const comicId = `comic-${createdTitles.length}`;
        return new Response(
          JSON.stringify({
            id: comicId,
            title: body.title,
            description: '',
            source_folder: body.source_folder,
            storage_dir: `${body.title}__${comicId}`,
            page_count: 0,
            size_bytes: 0,
            cover_page_index: 1,
            is_favorite: false,
            last_read_page: 0,
            created_at: '2026-12-12T00:00:00Z',
            updated_at: '2026-12-12T00:00:00Z',
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (/^\/api\/v1\/comics\/comic-\d+\/pages$/.test(url) && init?.method === 'POST') {
        if (url.includes('/comic-1/')) {
          await firstPagesGate;
        }
        return new Response(JSON.stringify({ added_pages: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      throw new Error(`Unexpected fetch: ${init?.method || 'GET'} ${url}`);
    });

    function OtherPage() {
      const { comicPendingCount, activeComicEntry } = useUploadQueue();
      return (
        <div>
          <p>Comic pending: {comicPendingCount}</p>
          <p>Active comic: {activeComicEntry?.title || 'none'}</p>
          <Link to="/upload?tab=comics">Quay lại Truyện</Link>
        </div>
      );
    }

    render(
      <UploadQueueProvider>
        <MemoryRouter initialEntries={['/upload?tab=comics']}>
          <Routes>
            <Route
              path="/upload"
              element={
                <div>
                  <Link to="/other">Đi trang khác</Link>
                  <UploadPage />
                </div>
              }
            />
            <Route path="/other" element={<OtherPage />} />
          </Routes>
        </MemoryRouter>
      </UploadQueueProvider>,
    );

    const dirInput = screen.getByLabelText('Chọn thư mục truyện');
    fireEvent.change(dirInput, {
      target: {
        files: [
          makeComicImg('1-20/ComicA/1.jpg', '1.jpg'),
          makeComicImg('1-20/ComicA/2.jpg', '2.jpg'),
          makeComicImg('1-20/ComicB/1.jpg', '1.jpg'),
        ],
      },
    });

    expect(await screen.findByText(/Hàng đợi truyện: 0\/2 xong · 2 đang chờ/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Bắt đầu tải tất cả' }));

    await waitFor(() => {
      expect(createdTitles).toEqual(['ComicA']);
    });

    // Navigate away while ComicA pages are still uploading (UploadPage unmounts)
    fireEvent.click(screen.getByRole('link', { name: 'Đi trang khác' }));
    expect(await screen.findByText('Comic pending: 2')).toBeInTheDocument();
    expect(screen.getByText('Active comic: ComicA')).toBeInTheDocument();

    // Release gate while UploadPage is still unmounted; ComicA completes & ComicB runs once
    releaseFirstPages();

    await waitFor(() => {
      expect(createdTitles).toEqual(['ComicA', 'ComicB']);
    });
    await waitFor(() => {
      expect(screen.getByText('Comic pending: 0')).toBeInTheDocument();
    });

    // Navigate back and confirm both completed comics are still visible with no duplicates
    fireEvent.click(screen.getByRole('link', { name: 'Quay lại Truyện' }));
    expect(await screen.findByText(/Hàng đợi truyện: 2\/2 xong · 0 đang chờ/i)).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'Đọc truyện' })).toHaveLength(2);
    expect(createdTitles).toEqual(['ComicA', 'ComicB']);
  });

  it('supports selecting all comic folders and video uploads for bulk cancel', async () => {
    const makeComicImg = (relPath: string, name: string) => {
      const f = new File([new Uint8Array(64)], name, { type: 'image/jpeg' });
      Object.defineProperty(f, 'webkitRelativePath', { value: relPath, configurable: true });
      return f;
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === '/api/v1/collections' || url === '/api/v1/imports/drive' || url === '/api/v1/uploads') {
        return new Response(JSON.stringify({ items: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url === '/api/v1/uploads' || url === '/api/v1/uploads/') {
        return new Response(JSON.stringify({ items: [] }), { status: 200 });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    render(
      <UploadQueueProvider>
        <MemoryRouter initialEntries={['/upload?tab=comics']}>
          <Routes>
            <Route path="/upload" element={<UploadPage />} />
          </Routes>
        </MemoryRouter>
      </UploadQueueProvider>,
    );

    const dirInput = screen.getByLabelText('Chọn thư mục truyện');
    fireEvent.change(dirInput, {
      target: {
        files: [
          makeComicImg('1-20/BulkA/1.jpg', '1.jpg'),
          makeComicImg('1-20/BulkB/1.jpg', '1.jpg'),
          makeComicImg('1-20/BulkC/1.jpg', '1.jpg'),
        ],
      },
    });

    expect(await screen.findByText(/Chọn tất cả \(0\/3\)/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Chọn tất cả truyện tải lên' }));
    expect(screen.getByText(/Chọn tất cả \(3\/3\)/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Hủy đã chọn \(3\)/i }));
    await waitFor(() => {
      expect(screen.queryByText(/Hàng đợi truyện:/i)).toBeNull();
    });
  });
});
