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
});
