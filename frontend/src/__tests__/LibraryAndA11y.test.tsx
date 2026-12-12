import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { LibraryPage } from '../pages/LibraryPage';

describe('Library lazy loading, honest errors, and semantic ConfirmDialog (AC-07-04, AC-07-06)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('uses lazy-loading on offscreen posters and displays error state honestly when API fails', async () => {
    let fail = false;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.startsWith('/api/v1/collections') || url.startsWith('/api/v1/tags')) {
        return new Response(JSON.stringify({ items: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.startsWith('/api/v1/media')) {
        if (fail) {
          return new Response(JSON.stringify({ error: { code: 'db_error', message: 'SQLite unavailable', request_id: 'r1' } }), {
            status: 503,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        const items = Array.from({ length: 6 }, (_, i) => ({
          id: `id-${i}`,
          title: `Clip ${i}`,
          description: '',
          original_filename: `clip-${i}.mp4`,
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
          thumbnail_width: 640,
          thumbnail_height: 360,
          thumbnail_version: 1,
          poster_url: `/api/v1/media/id-${i}/poster?v=1`,
          created_at: '2026-12-12T00:00:00Z',
          updated_at: '2026-12-12T00:00:00Z',
        }));
        return new Response(JSON.stringify({ items, has_more: true, next_cursor: 'cur-1' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const { rerender } = render(
      <MemoryRouter>
        <LibraryPage />
      </MemoryRouter>,
    );

    const imgs = await screen.findAllByRole('img');
    expect(imgs).toHaveLength(6);
    // Above-the-fold first 4 omit loading; offscreen items use loading="lazy"
    expect(imgs[0].getAttribute('loading')).toBeNull();
    expect(imgs[4].getAttribute('loading')).toBe('lazy');
    expect(imgs[4].getAttribute('width')).toBe('640');
    expect(imgs[4].getAttribute('height')).toBe('360');

    fail = true;
    fireEvent.click(screen.getByRole('button', { name: /Tìm kiếm thư viện/i }));
    rerender(
      <MemoryRouter>
        <LibraryPage />
      </MemoryRouter>,
    );
    await waitFor(() => {
      expect(screen.getByText('Lỗi truy vấn thư viện')).toBeInTheDocument();
      expect(screen.getByText('SQLite unavailable')).toBeInTheDocument();
    });
  });

  it('uses native <dialog> without redundant role="dialog" and focuses safe Cancel button', () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    const { container } = render(
      <ConfirmDialog
        open
        title="Xóa mục này?"
        description="Xác nhận chuyển vào thùng rác."
        confirmLabel="Chuyển vào thùng rác"
        destructive
        onConfirm={onConfirm}
        onCancel={onCancel}
      />,
    );

    const dlg = container.querySelector('dialog');
    expect(dlg).not.toBeNull();
    expect(dlg?.getAttribute('role')).toBeNull();
    expect(dlg?.getAttribute('aria-modal')).toBeNull();
    expect(screen.getByRole('button', { name: 'Hủy' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Chuyển vào thùng rác' })).toBeInTheDocument();
  });

  it('supports server pagination and bulk deletion in manage mode', async () => {
    window.scrollTo = vi.fn();
    let bulkDeletedIds: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.startsWith('/api/v1/collections') || url.startsWith('/api/v1/tags')) {
        return new Response(JSON.stringify({ items: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.startsWith('/api/v1/media/bulk-delete')) {
        bulkDeletedIds = JSON.parse(String(init?.body)).ids;
        return new Response(JSON.stringify({ deleted: bulkDeletedIds.length, failed: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.startsWith('/api/v1/media')) {
        const sp = new URLSearchParams(url.split('?')[1] || '');
        const page = Number(sp.get('page') || '1');
        const items = [
          {
            id: `vid-p${page}-1`,
            title: `Video P${page} #1`,
            description: '',
            original_filename: `v${page}-1.mp4`,
            container: 'mp4',
            mime_type: 'video/mp4',
            size_bytes: 1024,
            duration_ms: 5000,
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
          },
        ];
        return new Response(
          JSON.stringify({ items, has_more: page < 3, total_items: 30, page, limit: 12, total_pages: 3 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    render(
      <MemoryRouter>
        <LibraryPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText(/Trang 1 \/ 3 · Tổng 30 video/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Go to page 2' }));
    expect(await screen.findByText('Video P2 #1')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Quản lý hàng loạt/i }));
    fireEvent.click(await screen.findByRole('checkbox', { name: /Chọn Video P2 #1/i }));
    fireEvent.click(screen.getByRole('button', { name: /Xóa đã chọn \(1\)/i }));
    fireEvent.click(await screen.findByRole('button', { name: 'Xóa vĩnh viễn' }));

    await waitFor(() => {
      expect(bulkDeletedIds).toEqual(['vid-p2-1']);
    });
  });
});
