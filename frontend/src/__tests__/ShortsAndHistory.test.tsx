import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { HistoryPage } from '../pages/HistoryPage';
import { LibraryPage } from '../pages/LibraryPage';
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
    window.sessionStorage.clear();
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

    // Action rail hidden by default while playing, and topbar/title smoothly hidden
    expect(screen.queryByLabelText('Thao tác Short')).toBeNull();
    expect(container.querySelector('.yt-shorts-topbar')?.className).toContain('is-playing-hidden');
    expect(container.querySelector('.yt-shorts-overlay-bottom')?.className).toContain('is-playing-hidden');

    // Pause reveals only the 3 pure-viewing actions (audio, speed, details — no delete) and shows topbar/title
    fireEvent.pause(video);
    expect(screen.getByLabelText('Thao tác Short')).toBeInTheDocument();
    expect(container.querySelector('.yt-shorts-topbar')?.className).not.toContain('is-playing-hidden');
    expect(container.querySelector('.yt-shorts-overlay-bottom')?.className).not.toContain('is-playing-hidden');
    expect(screen.getByRole('button', { name: 'Tắt tiếng' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Đổi tốc độ phát' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Mở trang chi tiết Vertical Clip One' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Xóa/i })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Yêu thích' })).toBeNull();

    // Play hides the action rail and overlays again
    fireEvent.play(video);
    expect(container.querySelector('.yt-shorts-topbar')?.className).toContain('is-playing-hidden');
    await waitFor(() => {
      expect(screen.queryByLabelText('Thao tác Short')).toBeNull();
    });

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

  it('returns to the exact Library page and focuses the active Short even after swiping to another Short', async () => {
    const scrollIntoViewSpy = vi.fn();
    HTMLElement.prototype.scrollIntoView = scrollIntoViewSpy;

    const s1 = makePortraitItem('s1', 'Short One');
    const s2 = makePortraitItem('s2', 'Short Two');

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === '/api/v1/collections' || url === '/api/v1/tags') {
        return new Response(JSON.stringify({ items: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.startsWith('/api/v1/media?') && url.includes('orientation=portrait')) {
        const sp = new URLSearchParams(url.split('?')[1] || '');
        if (sp.get('page') === '3') {
          return new Response(JSON.stringify({ items: [s2], has_more: false, total_items: 25, page: 3, limit: 12, total_pages: 3 }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ items: [s1, s2], has_more: false, total_items: 25, page: 2, limit: 12, total_pages: 3 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url === '/api/v1/media/s1/playback' || url === '/api/v1/media/s2/playback') {
        const id = url.includes('/s2/') ? 's2' : 's1';
        return new Response(
          JSON.stringify({
            media_id: id,
            title: id === 's1' ? 'Short One' : 'Short Two',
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
      if (url.startsWith('/api/v1/media/s2/position')) {
        return new Response(JSON.stringify({ found: true, page: 3, limit: 12, index: 24, total_items: 25, total_pages: 3, default_page: 3 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    // 1. Direct back from s1 restores /library?orientation=portrait&page=2 and highlights s1
    const firstRun = render(
      <MemoryRouter
        initialEntries={[
          {
            pathname: '/shorts/s1',
            state: { fromLibrary: true, librarySearch: 'orientation=portrait&page=2', focusMediaId: 's1' },
          },
        ]}
      >
        <Routes>
          <Route path="/shorts/:id" element={<ShortsPage />} />
          <Route path="/library" element={<LibraryPage />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByText('Short One')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Quay lại Thư viện' }));
    await waitFor(() => {
      const card = document.querySelector('[data-media-id="s1"]');
      expect(card).not.toBeNull();
      expect(card?.className).toContain('media-card--focused');
    });
    firstRun.unmount();

    // 2. Step from s1 to s2, then back resolves s2's page (page=3) and highlights s2
    render(
      <MemoryRouter
        initialEntries={[
          {
            pathname: '/shorts/s1',
            state: { fromLibrary: true, librarySearch: 'orientation=portrait&page=2', focusMediaId: 's1' },
          },
        ]}
      >
        <Routes>
          <Route path="/shorts/:id" element={<ShortsPage />} />
          <Route path="/library" element={<LibraryPage />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByText('Short One')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Video tiếp theo' }));
    expect(await screen.findByText('2 / 2')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Quay lại Thư viện' }));
    await waitFor(() => {
      const card = document.querySelector('[data-media-id="s2"]');
      expect(card).not.toBeNull();
      expect(card?.className).toContain('media-card--focused');
    });
    expect(screen.getByText('Trang 3 / 3 · Tổng 25 video')).toBeInTheDocument();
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

  it('persists session mute state across Shorts slides and reloads', async () => {
    window.sessionStorage.setItem('mediavault.session_muted', '1');
    const items = [makePortraitItem('s1', 'Muted Short One'), makePortraitItem('s2', 'Muted Short Two')];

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
            title: id === 's1' ? 'Muted Short One' : 'Muted Short Two',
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

    expect(await screen.findByText('Muted Short One')).toBeInTheDocument();
    await waitFor(() => {
      const video = container.querySelector('video');
      expect(video).not.toBeNull();
      expect(video!.muted).toBe(true);
    });

    // Unmute via keyboard shortcut updates sessionStorage and carries to slide 2
    fireEvent.keyDown(window, { key: 'm' });
    await waitFor(() => {
      expect(window.sessionStorage.getItem('mediavault.session_muted')).toBe('0');
      expect(container.querySelector('video')!.muted).toBe(false);
    });

    // Pause, toggle mute back on via Shorts rail button, then advance to slide 2
    fireEvent.pause(container.querySelector('video')!);
    fireEvent.click(screen.getByRole('button', { name: 'Tắt tiếng' }));
    expect(window.sessionStorage.getItem('mediavault.session_muted')).toBe('1');

    fireEvent.click(screen.getByRole('button', { name: 'Video tiếp theo' }));
    await waitFor(() => {
      const v2 = container.querySelector('video');
      expect(v2?.getAttribute('src')).toContain('/api/v1/media/s2/stream');
      expect(v2?.muted).toBe(true);
    });
  });

  it('supports unified history filters (video, short, comic, image), single delete, and clear history dialog', async () => {
    let historyItems = [
      {
        id: 'h-v1',
        item_type: 'video',
        item_id: 'v1',
        media_id: 'v1',
        title: 'Demo Movie',
        thumbnail_status: 'ready',
        poster_url: '/api/v1/media/v1/poster?v=1',
        duration_ms: 60000,
        watched_ms: 30000,
        started_at: '2026-12-13T00:00:00Z',
        ended_at: '2026-12-13T00:01:00Z',
      },
      {
        id: 'h-c1',
        item_type: 'comic',
        item_id: 'c1',
        media_id: 'c1',
        title: 'Manga Adventure',
        thumbnail_status: 'ready',
        poster_url: '/api/v1/comics/c1/cover',
        duration_ms: 0,
        watched_ms: 0,
        last_page: 12,
        total_pages: 44,
        started_at: '2026-12-13T00:00:00Z',
        ended_at: '2026-12-13T00:02:00Z',
      },
      {
        id: 'h-i1',
        item_type: 'image',
        item_id: 'i1',
        media_id: 'i1',
        title: 'Night Skyline',
        thumbnail_status: 'ready',
        poster_url: '/api/v1/images/i1/thumb',
        duration_ms: 0,
        watched_ms: 0,
        started_at: '2026-12-13T00:00:00Z',
        ended_at: '2026-12-13T00:03:00Z',
      },
    ];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = new URL(String(input), 'http://localhost');
      const method = init?.method || 'GET';
      if (url.pathname === '/api/v1/history' && method === 'GET') {
        const typeParam = url.searchParams.get('type') || 'all';
        const filtered = typeParam === 'all' ? historyItems : historyItems.filter((x) => x.item_type === typeParam);
        return new Response(
          JSON.stringify({
            items: filtered,
            has_more: false,
            page: 1,
            limit: 12,
            total_items: filtered.length,
            total_pages: 1,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.pathname.startsWith('/api/v1/history/') && method === 'DELETE') {
        const delId = url.pathname.split('/').pop()!;
        historyItems = historyItems.filter((x) => x.id !== delId);
        return new Response(null, { status: 204 });
      }
      if (url.pathname === '/api/v1/history' && method === 'DELETE') {
        const typeParam = url.searchParams.get('type');
        historyItems = typeParam ? historyItems.filter((x) => x.item_type !== typeParam) : [];
        return new Response(JSON.stringify({ deleted: 2 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      throw new Error(`Unexpected fetch: ${method} ${url.pathname}`);
    });

    render(
      <MemoryRouter>
        <HistoryPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText('Manga Adventure')).toBeInTheDocument();
    expect(screen.getByText('Trang 12 / 44')).toBeInTheDocument();
    expect(screen.getByText('Night Skyline')).toBeInTheDocument();

    // Filter to Truyện
    fireEvent.click(screen.getByRole('tab', { name: 'Truyện' }));
    await waitFor(() => expect(screen.queryByText('Demo Movie')).toBeNull());
    expect(screen.getByText('Manga Adventure')).toBeInTheDocument();

    // Back to Tất cả, delete Night Skyline row
    fireEvent.click(screen.getByRole('tab', { name: 'Tất cả' }));
    expect(await screen.findByText('Night Skyline')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Xóa khỏi lịch sử: Night Skyline' }));
    await waitFor(() => expect(screen.queryByText('Night Skyline')).toBeNull());

    // Clear all history via ConfirmDialog
    fireEvent.click(screen.getByRole('button', { name: 'Xóa toàn bộ lịch sử' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Xóa lịch sử' }));
    expect(await screen.findByText('Chưa có lịch sử xem')).toBeInTheDocument();
  });
});
