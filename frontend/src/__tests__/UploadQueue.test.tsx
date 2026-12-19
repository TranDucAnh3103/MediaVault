import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { UploadQueueProvider, useUploadQueue } from '../context/UploadQueueContext';
import { api } from '../api/client';
import { UploadPage } from '../pages/UploadPage';
import { UPLOAD_SESSION_STORAGE_KEY } from '../utils/uploadSessionStore';

describe('Persistent Sequential UploadQueue (multi-file + cross-page persistence)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.sessionStorage.clear();
  });

  it('keeps the smart tab open and queues videos in selection order across orientations', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      if (!init?.method || init.method === 'GET') {
        return Response.json({ items: [] });
      }
      return Response.json({ error: { message: 'test upload stopped' } }, { status: 400 });
    });

    render(
      <UploadQueueProvider retryConfig={{ maxRetries: 0 }}>
        <MemoryRouter initialEntries={['/upload']}><UploadPage /></MemoryRouter>
      </UploadQueueProvider>,
    );

    fireEvent.click(screen.getByRole('tab', { name: 'Tải thông minh' }));
    const input = await screen.findByLabelText('Chọn nhiều tệp đa phương tiện');
    const portrait = new File(['1'], 'clip-short.mp4', { type: 'video/mp4' });
    const landscape = new File(['2'], 'movie.mp4', { type: 'video/mp4' });
    fireEvent.change(input, { target: { files: [portrait] } });
    fireEvent.change(input, { target: { files: [landscape, portrait] } });
    const start = await screen.findByRole('button', { name: /Bắt đầu tải tất cả \(2 video/ });
    await waitFor(() => expect(start).toBeEnabled());
    fireEvent.click(start);
    expect(screen.getByRole('tab', { name: 'Tải thông minh' })).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Xem hàng đợi Video' }));
    expect(await screen.findByText(/#1 · clip-short\.mp4/)).toBeInTheDocument();
    expect(screen.getByText(/#2 · movie\.mp4/)).toBeInTheDocument();
  });

  it('imports multiple X files and pasted JSON in order and retries a failed entry', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input).endsWith('/x/status')) {
        return Response.json({ connection: { group_multi_photos_as_comic: true }, jobs: [] });
      }
      return Response.json({ items: [] });
    });
    let rejectFirst!: (error: Error) => void;
    const firstImport = new Promise<never>((_, reject) => { rejectFirst = reject; });
    const importJSON = vi.spyOn(api, 'importXCatalogJSON')
      .mockReturnValueOnce(firstImport)
      .mockResolvedValue({ imported: 1, skipped: 0, total: 1 });

    render(
      <UploadQueueProvider>
        <MemoryRouter initialEntries={['/upload?panel=x']}><UploadPage /></MemoryRouter>
      </UploadQueueProvider>,
    );

    function jsonFile(name: string, content: string) {
      const file = new File([content], name, { type: 'application/json' });
      Object.defineProperty(file, 'text', { value: async () => content });
      return file;
    }
    const input = screen.getByLabelText('Tệp JSON từ X');
    fireEvent.change(input, { target: { files: [jsonFile('first.json', '[1]'), jsonFile('second.json', '[2]')] } });
    fireEvent.change(screen.getByLabelText('Dán nội dung file JSON xuất từ X'), { target: { value: '[3]' } });
    fireEvent.click(screen.getByRole('button', { name: 'Nhập JSON vào kho' }));

    await waitFor(() => expect(importJSON).toHaveBeenCalledTimes(1));
    const queue = screen.getByRole('region', { name: 'Hàng chờ nhập JSON từ X' });
    expect(within(queue).getAllByText('Đang chờ nhập')).toHaveLength(2);

    fireEvent.click(screen.getByRole('tab', { name: 'Tải thông minh' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Hàng chờ nhập JSON từ X' })).not.toBeInTheDocument());
    rejectFirst(new Error('Máy chủ bận'));
    await waitFor(() => expect(importJSON.mock.calls.map(([raw]) => raw)).toEqual(['[1]', '[2]', '[3]']));

    fireEvent.click(screen.getByRole('tab', { name: 'Đồng bộ X' }));
    expect(await screen.findByText('Lỗi: Máy chủ bận')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
    await waitFor(() => expect(importJSON).toHaveBeenLastCalledWith('[1]'));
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
          <p>Active file: {activeEntry?.filename || activeEntry?.file?.name || 'none'}</p>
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

  it('automatically retries transient createComic and uploadComicPages failures without duplicating comics', async () => {
    const makeComicImg = (relPath: string, name: string) => {
      const f = new File([new Uint8Array(64)], name, { type: 'image/jpeg' });
      Object.defineProperty(f, 'webkitRelativePath', { value: relPath, configurable: true });
      return f;
    };

    let createCalls = 0;
    let pageCalls = 0;
    const createdComicIds: string[] = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === '/api/v1/collections' || url === '/api/v1/imports/drive' || url === '/api/v1/uploads') {
        return new Response(JSON.stringify({ items: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url === '/api/v1/comics' && init?.method === 'POST') {
        createCalls += 1;
        if (createCalls === 1) {
          return new Response(
            JSON.stringify({ error: { code: 'service_unavailable', message: 'busy' } }),
            { status: 503, headers: { 'Content-Type': 'application/json' } },
          );
        }
        const body = JSON.parse(String(init.body));
        const id = `comic-retry-${createdComicIds.length + 1}`;
        createdComicIds.push(id);
        return new Response(
          JSON.stringify({
            id,
            title: body.title,
            page_count: 0,
            total_size_bytes: 0,
            is_favorite: false,
            created_at: '2026-12-12T00:00:00Z',
            updated_at: '2026-12-12T00:00:00Z',
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/pages') && init?.method === 'POST') {
        pageCalls += 1;
        if (pageCalls === 1) {
          throw new TypeError('Failed to fetch');
        }
        if (pageCalls === 2) {
          return new Response(
            JSON.stringify({ error: { code: 'too_many_requests', message: 'slow down' } }),
            { status: 429, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      throw new Error(`Unexpected fetch: ${init?.method} ${url}`);
    });

    // 8 images splits into 2 batches (6 + 2) because COMIC_BATCH_MAX_FILES is 6.
    const files = Array.from({ length: 8 }, (_, idx) =>
      makeComicImg(`SeriesRetry/Chapter1/${String(idx + 1).padStart(2, '0')}.jpg`, `${idx + 1}.jpg`),
    );

    render(
      <UploadQueueProvider retryConfig={{ maxRetries: 4, baseDelayMs: 1 }}>
        <MemoryRouter initialEntries={['/upload?tab=comics']}>
          <Routes>
            <Route path="/upload" element={<UploadPage />} />
          </Routes>
        </MemoryRouter>
      </UploadQueueProvider>,
    );

    const dirInput = screen.getByLabelText('Chọn thư mục truyện');
    fireEvent.change(dirInput, { target: { files } });
    fireEvent.click(await screen.findByRole('button', { name: /Bắt đầu tải tất cả/i }));

    expect(await screen.findByText(/Hàng đợi truyện: 1\/1 xong · 0 đang chờ/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Đọc truyện' })).toHaveAttribute('href', '/comics/comic-retry-1');
    expect(createCalls).toBe(2);
    expect(createdComicIds).toEqual(['comic-retry-1']);
    expect(pageCalls).toBe(4);
  });

  it('allows F5 reload without beforeunload prompt, removes finished items from sessionStorage, and keeps failed notes across reload', async () => {
    let failFirstVideo = true;
    let relinkUploadPatchedOffset: string | null = null;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === '/api/v1/collections' || url === '/api/v1/imports/drive' || url === '/api/v1/uploads') {
        if (init?.method === 'POST' && url === '/api/v1/uploads') {
          const body = JSON.parse(String(init.body));
          const isBad = body.original_filename === 'bad.mp4';
          return new Response(
            JSON.stringify({
              id: isBad ? 'sess-bad' : 'sess-good',
              original_filename: body.original_filename,
              title: body.title,
              expected_size: body.expected_size,
              offset: 0,
              chunk_size: 4,
              status: 'uploading',
              expires_at: '2026-12-13T00:00:00Z',
            }),
            { status: 201, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify({ items: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url === '/api/v1/uploads/sess-bad' && (init?.method || 'GET') === 'GET') {
        return new Response(
          JSON.stringify({
            id: 'sess-bad',
            original_filename: 'bad.mp4',
            title: 'bad',
            expected_size: 8,
            offset: 4,
            chunk_size: 4,
            status: 'uploading',
            expires_at: '2026-12-13T00:00:00Z',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.startsWith('/api/v1/uploads/sess-bad') && init?.method === 'PATCH') {
        if (failFirstVideo) {
          return new Response(
            JSON.stringify({ error: { code: 'storage_quota_exceeded', message: 'Het han muc luu tru' } }),
            { status: 507, headers: { 'Content-Type': 'application/json' } },
          );
        }
        relinkUploadPatchedOffset =
          (init.headers as Record<string, string>)['Upload-Offset'] ?? null;
        return new Response(
          JSON.stringify({
            id: 'sess-bad',
            original_filename: 'bad.mp4',
            title: 'bad',
            expected_size: 8,
            offset: 8,
            chunk_size: 4,
            status: 'uploading',
            expires_at: '2026-12-13T00:00:00Z',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.startsWith('/api/v1/uploads/sess-good') && init?.method === 'PATCH') {
        return new Response(
          JSON.stringify({
            id: 'sess-good',
            original_filename: 'good.mp4',
            title: 'good',
            expected_size: 4,
            offset: 4,
            chunk_size: 4,
            status: 'uploading',
            expires_at: '2026-12-13T00:00:00Z',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/complete') && init?.method === 'POST') {
        const isBad = url.includes('sess-bad');
        return new Response(
          JSON.stringify({
            media_id: isBad ? 'med-bad' : 'med-good',
            title: isBad ? 'bad' : 'good',
            original_filename: isBad ? 'bad.mp4' : 'good.mp4',
            size_bytes: isBad ? 8 : 4,
            sha256: 'abc',
            mime_type: 'video/mp4',
            container: 'mp4',
            media_status: 'ready',
            metadata_status: 'ready',
            thumbnail_status: 'ready',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`Unexpected fetch: ${init?.method} ${url}`);
    });

    const firstMount = render(
      <UploadQueueProvider retryConfig={{ maxRetries: 0, baseDelayMs: 0 }}>
        <MemoryRouter initialEntries={['/upload']}>
          <Routes>
            <Route path="/upload" element={<UploadPage />} />
          </Routes>
        </MemoryRouter>
      </UploadQueueProvider>,
    );

    const fileBad = new File([new Uint8Array(8)], 'bad.mp4', { type: 'video/mp4' });
    const fileGood = new File([new Uint8Array(4)], 'good.mp4', { type: 'video/mp4' });

    fireEvent.click(screen.getByRole('tab', { name: /Tải tệp từ máy/i }));
    const input = await screen.findByLabelText('Chọn tệp video');
    fireEvent.change(input, { target: { files: [fileBad, fileGood] } });

    // Even while uploads run / fail, F5 reload (beforeunload) must NOT prompt "Reload site? Changes you made may not be saved."
    const beforeUnloadEvent = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(beforeUnloadEvent);
    expect(beforeUnloadEvent.defaultPrevented).toBe(false);

    // bad.mp4 fails permanently while good.mp4 continues down the queue and completes
    expect(await screen.findByText(/Hàng đợi tải tuần tự: 1\/2 xong · 0 đang chờ/i)).toBeInTheDocument();
    expect(screen.getByText(/Het han muc luu tru/i)).toBeInTheDocument();

    // sessionStorage removed completed good.mp4 and kept only failed bad.mp4 with error note
    const storedAfterRun = JSON.parse(window.sessionStorage.getItem(UPLOAD_SESSION_STORAGE_KEY)!);
    expect(storedAfterRun.videos).toHaveLength(1);
    expect(storedAfterRun.videos[0]).toMatchObject({
      filename: 'bad.mp4',
      status: 'error',
      errorMessage: 'Het han muc luu tru',
      sessionId: 'sess-bad',
    });
    expect(storedAfterRun.videos[0].failedAt).toBeTruthy();

    // Simulate browser F5 reload
    firstMount.unmount();

    render(
      <UploadQueueProvider retryConfig={{ maxRetries: 0, baseDelayMs: 0 }}>
        <MemoryRouter initialEntries={['/upload']}>
          <Routes>
            <Route path="/upload" element={<UploadPage />} />
          </Routes>
        </MemoryRouter>
      </UploadQueueProvider>,
    );

    // Failed item and its error note reappear automatically after F5; completed item was deleted
    expect(await screen.findByText(/#1 · bad\.mp4/i)).toBeInTheDocument();
    expect(screen.queryByText(/good\.mp4/i)).toBeNull();
    expect(screen.getByText(/Het han muc luu tru/i)).toBeInTheDocument();

    // Re-pick bad.mp4 to relink and finish uploading from saved session offset (4 -> 8)
    failFirstVideo = false;
    fireEvent.change(screen.getByLabelText('Chọn tệp video'), {
      target: { files: [new File([new Uint8Array(8)], 'bad.mp4', { type: 'video/mp4' })] },
    });

    expect(await screen.findByRole('link', { name: 'Mở video' })).toHaveAttribute('href', '/watch/med-bad');
    expect(relinkUploadPatchedOffset).toBe('4');

    // Completed item is cleaned out of sessionStorage ("push xong thì xóa ở session")
    await waitFor(() => {
      expect(window.sessionStorage.getItem(UPLOAD_SESSION_STORAGE_KEY)).toBeNull();
    });
  });

  it('deduplicates identical video/comic queue selections and stops immediately on 409 duplicate errors', async () => {
    let createUploadCalls = 0;
    let createComicCalls = 0;
    let comicManifestSent: string[] | undefined;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === '/api/v1/collections' || url === '/api/v1/imports/drive' || (url === '/api/v1/uploads' && (init?.method || 'GET') === 'GET')) {
        return new Response(JSON.stringify({ items: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url === '/api/v1/uploads' && init?.method === 'POST') {
        createUploadCalls += 1;
        return new Response(
          JSON.stringify({
            error: {
              code: 'duplicate_media',
              message: 'Video "same.mp4" đã tồn tại trong thư viện (trùng tên tệp và dung lượng).',
            },
          }),
          { status: 409, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === '/api/v1/comics' && init?.method === 'POST') {
        createComicCalls += 1;
        const body = JSON.parse(String(init.body));
        comicManifestSent = body.page_manifest;
        return new Response(
          JSON.stringify({
            error: {
              code: 'duplicate_comic',
              message: 'Truyện "DupSeries" đã tồn tại trong thư viện (trùng tên hoặc toàn bộ ảnh bên trong).',
            },
          }),
          { status: 409, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`Unexpected fetch: ${init?.method} ${url}`);
    });

    render(
      <UploadQueueProvider retryConfig={{ maxRetries: 3, baseDelayMs: 1 }}>
        <MemoryRouter initialEntries={['/upload']}>
          <Routes>
            <Route path="/upload" element={<UploadPage />} />
          </Routes>
        </MemoryRouter>
      </UploadQueueProvider>,
    );

    fireEvent.click(screen.getByRole('tab', { name: /Tải tệp từ máy/i }));
    const videoInput = await screen.findByLabelText('Chọn tệp video');

    // Selecting the exact same video twice in one batch or successively only queues 1 item
    const dupVideoA = new File([new Uint8Array(12)], 'same.mp4', { type: 'video/mp4' });
    const dupVideoB = new File([new Uint8Array(12)], 'same.mp4', { type: 'video/mp4' });
    fireEvent.change(videoInput, { target: { files: [dupVideoA, dupVideoB] } });

    expect(await screen.findByText(/Video "same\.mp4" đã tồn tại trong thư viện/i)).toBeInTheDocument();
    expect(createUploadCalls).toBe(1);
    expect(screen.getByText(/Hàng đợi tải tuần tự: 0\/1 xong/i)).toBeInTheDocument();

    // Switch to comics tab and select two folders with identical title + image manifest
    const makeComicImg = (relPath: string, name: string) => {
      const f = new File([new Uint8Array(32)], name, { type: 'image/jpeg' });
      Object.defineProperty(f, 'webkitRelativePath', { value: relPath, configurable: true });
      return f;
    };
    fireEvent.click(screen.getByRole('tab', { name: /Thư mục truyện/i }));
    const comicInput = await screen.findByLabelText('Chọn thư mục truyện');
    fireEvent.change(comicInput, {
      target: { files: [makeComicImg('dirA/DupSeries/01.jpg', '01.jpg')] },
    });
    fireEvent.change(comicInput, {
      target: { files: [makeComicImg('dirB/DupSeries/01.jpg', '01.jpg')] },
    });

    expect(await screen.findByText(/Hàng đợi truyện: 0\/1 xong/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Bắt đầu tải tất cả/i }));

    expect(await screen.findByText(/Truyện "DupSeries" đã tồn tại trong thư viện/i)).toBeInTheDocument();
    expect(createComicCalls).toBe(1);
    expect(comicManifestSent).toEqual(['01.jpg:32']);
  });
});
