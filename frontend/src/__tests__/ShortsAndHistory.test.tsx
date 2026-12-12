import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { HistoryPage } from '../pages/HistoryPage';
import { ShortsPage } from '../pages/ShortsPage';

function makePortraitItem(id: string, title: string, isFavorite = false) {
  return {
    id,
    title,
    description: '',
    original_filename: `${id}.mp4`,
    container: 'mp4',
    mime_type: 'video/mp4',
    size_bytes: 2097152,
    duration_ms: 28000,
    width: 1080,
    height: 1920,
    video_codec: 'h264',
    video_bitrate: 1800000,
    audio_codec: 'aac',
    audio_channels: 2,
    audio_bitrate: 128000,
    metadata_status: 'ready',
    thumbnail_status: 'ready',
    media_status: 'ready',
    is_favorite: isFavorite,
    thumbnail_width: 360,
    thumbnail_height: 640,
    thumbnail_version: 1,
    poster_url: `/api/v1/media/${id}/poster?v=1`,
    created_at: '2026-12-12T00:00:00Z',
    updated_at: '2026-12-12T00:00:00Z',
  };
}

describe('ShortsPage (9:16) and HistoryPage', () => {
  beforeEach(() => {
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('mounts only active 9:16 video, shows minimal 3-button rail only when paused without delete, and omits duplicate time overlay', async () => {
    const items = [makePortraitItem('s1', 'Vertical Clip One'), makePortraitItem('s2', 'Vertical Clip Two')];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.startsWith('/api/v1/media?') && url.includes('orientation=portrait')) {
        return new Response(JSON.stringify({ items, has_more: false, total_items: 2 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url === '/api/v1/media/s1/playback' || url === '/api/v1/media/s2/playback') {
        const id = url.includes('/s2/') ? 's2' : 's1';
        return new Response(
          JSON.stringify({
            media_id: id,
            title: id === 's1' ? 'Vertical Clip One' : 'Vertical Clip Two',
            duration_ms: 28000,
            streams: { container: 'mp4', video_codec: 'h264', audio_codec: 'aac', width: 1080, height: 1920, bitrate: 1800000 },
            available_variants: [
              {
                key: 'original',
                label: 'Original',
                container: 'mp4',
                video_codec: 'h264',
                audio_codec: 'aac',
                width: 1080,
                height: 1920,
                bitrate: 1800000,
                size_bytes: 2097152,
                mime_type: 'video/mp4',
                stream_url: `/api/v1/media/${id}/stream?variant=original`,
              },
            ],
            compatibility: { status: 'direct_play', direct_play: true, can_remux: false, reason: 'OK' },
            progress: { position_ms: 0, duration_ms: 28000, completed: false, should_resume: false },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const { container } = render(
      <MemoryRouter initialEntries={['/shorts']}>
        <Routes>
          <Route path="/shorts" element={<ShortsPage />} />
          <Route path="/shorts/:id" element={<ShortsPage />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByText('Vertical Clip One')).toBeInTheDocument();
    await waitFor(() => {
      expect(container.querySelectorAll('video')).toHaveLength(1);
    });
    const video = container.querySelector('video')!;
    expect(video.getAttribute('src')).toContain('/api/v1/media/s1/stream');

    // No duplicate duration in overlay
    expect(screen.queryByText(/0:28/)).toBeNull();

    // Action rail hidden by default while playing
    expect(screen.queryByLabelText('Thao tác Short')).toBeNull();

    // Pause reveals only the 3 pure-viewing actions (audio, speed, details — no delete)
    fireEvent.pause(video);
    expect(screen.getByLabelText('Thao tác Short')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Tắt tiếng' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Đổi tốc độ phát' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Mở trang chi tiết Vertical Clip One' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Xóa/i })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Yêu thích' })).toBeNull();

    // Play hides the action rail again
    fireEvent.play(video);
    expect(screen.queryByLabelText('Thao tác Short')).toBeNull();

    // Next slide navigation
    fireEvent.click(screen.getByRole('button', { name: 'Video tiếp theo' }));
    await waitFor(() => {
      expect(container.querySelector('video')?.getAttribute('src')).toContain('/api/v1/media/s2/stream');
    });
    expect(screen.getByText('2 / 2')).toBeInTheDocument();
  });

  it('shows honest empty state when there are no portrait Shorts', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ items: [], has_more: false, total_items: 0 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    render(
      <MemoryRouter initialEntries={['/shorts']}>
        <Routes>
          <Route path="/shorts" element={<ShortsPage />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByText('Chưa có video dọc 9:16')).toBeInTheDocument();
  });

  it('renders watch history items and honest error state on HistoryPage', async () => {
    let fail = false;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      if (fail) {
        return new Response(JSON.stringify({ error: { code: 'db_error', message: 'History DB error', request_id: 'r1' } }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(
        JSON.stringify({
          items: [
            {
              id: 'h1',
              media_id: 'm1',
              title: 'Watched Demo 16:9',
              thumbnail_status: 'ready',
              poster_url: '/api/v1/media/m1/poster?v=1',
              duration_ms: 60000,
              watched_ms: 30000,
              started_at: '2026-12-12T00:00:00Z',
              ended_at: '2026-12-12T00:01:00Z',
            },
          ],
          has_more: false,
          page: 1,
          limit: 12,
          total_items: 1,
          total_pages: 1,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const { rerender } = render(
      <MemoryRouter>
        <HistoryPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText('Watched Demo 16:9')).toBeInTheDocument();

    fail = true;
    rerender(
      <MemoryRouter key="retry">
        <HistoryPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText('Lỗi tải lịch sử xem')).toBeInTheDocument();
    expect(screen.getByText('History DB error')).toBeInTheDocument();
  });
});
