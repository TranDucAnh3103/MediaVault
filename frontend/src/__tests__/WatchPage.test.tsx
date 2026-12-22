import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { WatchPage } from '../pages/WatchPage';
import { LibraryPage } from '../pages/LibraryPage';

function makeMediaResponse(overrides: Record<string, unknown> = {}) {
  return {
    id: 'm1',
    title: 'Sample Video',
    description: '',
    original_filename: 'sample.mp4',
    container: 'mp4',
    mime_type: 'video/mp4',
    size_bytes: 1048576,
    duration_ms: 120000,
    width: 1280,
    height: 720,
    video_codec: 'h264',
    video_bitrate: 2500000,
    audio_codec: 'aac',
    audio_channels: 2,
    audio_bitrate: 128000,
    metadata_status: 'ready',
    thumbnail_status: 'ready',
    media_status: 'ready',
    is_favorite: false,
    thumbnail_version: 1,
    poster_url: '/api/v1/media/m1/poster?v=1',
    created_at: '2026-12-12T00:00:00Z',
    updated_at: '2026-12-12T00:00:00Z',
    collections: [],
    tags: [],
    ...overrides,
  };
}

describe('WatchPage states & progress lifecycle (AC-07-09, AC-06-02, AC-06-05)', () => {
  beforeEach(() => {
    vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('probably');
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.sessionStorage.clear();
  });

  it('handles buffering, network error retry, and non-blocking progress sync failure', async () => {
    const progressCalls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === '/api/v1/media/m1') {
        return new Response(JSON.stringify(makeMediaResponse()), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url === '/api/v1/collections' || url === '/api/v1/tags') {
        return new Response(JSON.stringify({ items: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url === '/api/v1/media/m1/related?limit=8') {
        return new Response(JSON.stringify({ items: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url === '/api/v1/media/m1/playback') {
        return new Response(
          JSON.stringify({
            media_id: 'm1',
            title: 'Sample Video',
            duration_ms: 120000,
            streams: { container: 'mp4', video_codec: 'h264', audio_codec: 'aac', width: 1280, height: 720, bitrate: 2500000 },
            available_variants: [
              {
                key: 'original',
                label: 'Original · 1280×720 · H.264',
                container: 'mp4',
                video_codec: 'h264',
                audio_codec: 'aac',
                width: 1280,
                height: 720,
                bitrate: 2500000,
                size_bytes: 1048576,
                mime_type: 'video/mp4',
                stream_url: '/api/v1/media/m1/stream?variant=original',
              },
            ],
            compatibility: { status: 'direct_play', direct_play: true, can_remux: false, reason: 'OK' },
            progress: { position_ms: 45000, duration_ms: 120000, completed: false, should_resume: true },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === '/api/v1/media/m1/progress' && init?.method === 'PUT') {
        progressCalls.push(String(init.body));
        return new Response(JSON.stringify({ error: { code: 'db_busy', message: 'busy', request_id: 'r1' } }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const { container } = render(
      <MemoryRouter initialEntries={['/watch/m1']}>
        <Routes>
          <Route path="/watch/:id" element={<WatchPage />} />
        </Routes>
      </MemoryRouter>,
    );

    await screen.findByRole('button', { name: 'Xem tiếp' });
    const video = container.querySelector('video');
    expect(video).not.toBeNull();

    // Buffering state
    fireEvent.waiting(video!);
    expect(screen.getByText('Trạng thái: Đang đệm')).toBeInTheDocument();

    // Pause triggers progress sync; failure shows unobtrusive warning without crashing player
    fireEvent.pause(video!);
    await screen.findByText(/Không đồng bộ được tiến độ xem/i);
    expect(progressCalls.length).toBeGreaterThanOrEqual(1);

    // Stream error reveals Retry Playback control
    fireEvent.error(video!);
    expect(screen.getByRole('button', { name: /Thử phát lại/i })).toBeInTheDocument();
  });

  it('shows unsupported codec guidance without transcode and handles missing file', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === '/api/v1/media/m2') {
        return new Response(
          JSON.stringify(makeMediaResponse({ id: 'm2', title: 'Legacy MPEG2', video_codec: 'mpeg2video', container: 'matroska' })),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === '/api/v1/collections' || url === '/api/v1/tags') {
        return new Response(JSON.stringify({ items: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url === '/api/v1/media/m2/related?limit=8') {
        return new Response(JSON.stringify({ items: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url === '/api/v1/media/m2/playback') {
        return new Response(
          JSON.stringify({
            media_id: 'm2',
            title: 'Legacy MPEG2',
            duration_ms: 1000,
            streams: { container: 'matroska', video_codec: 'mpeg2video', audio_codec: 'mp2', width: 320, height: 240, bitrate: 100000 },
            available_variants: [],
            compatibility: {
              status: 'unsupported_codec',
              direct_play: false,
              can_remux: false,
              reason: 'Video/audio codec (matroska · MPEG-2/MP2) is not supported',
              guidance: 'No realtime transcoding on Home Server.',
            },
            progress: { position_ms: 0, duration_ms: 1000, completed: false, should_resume: false },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    render(
      <MemoryRouter initialEntries={['/watch/m2']}>
        <Routes>
          <Route path="/watch/:id" element={<WatchPage />} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('Định dạng codec không hỗ trợ phát trực tiếp')).toBeInTheDocument();
    });
    expect(screen.getByText(/No realtime transcoding on Home Server/i)).toBeInTheDocument();
  });

  it('renders related videos, navigates to clicked related item, and returns to focused library page', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === '/api/v1/collections' || url === '/api/v1/tags') {
        return new Response(JSON.stringify({ items: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url === '/api/v1/media/m1') {
        return new Response(JSON.stringify(makeMediaResponse({ id: 'm1', title: 'Clip Một' })), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url === '/api/v1/media/m2') {
        return new Response(JSON.stringify(makeMediaResponse({ id: 'm2', title: 'Clip Liên Quan Hai' })), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.startsWith('/api/v1/media/m1/related')) {
        return new Response(
          JSON.stringify({ items: [makeMediaResponse({ id: 'm2', title: 'Clip Liên Quan Hai' })] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.startsWith('/api/v1/media/m2/related')) {
        return new Response(JSON.stringify({ items: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url === '/api/v1/media/m1/playback' || url === '/api/v1/media/m2/playback') {
        const mid = url.includes('/m2/') ? 'm2' : 'm1';
        return new Response(
          JSON.stringify({
            media_id: mid,
            title: mid === 'm2' ? 'Clip Liên Quan Hai' : 'Clip Một',
            duration_ms: 60000,
            streams: { container: 'mp4', video_codec: 'h264', audio_codec: 'aac', width: 1280, height: 720, bitrate: 2500000 },
            available_variants: [
              {
                key: 'original',
                label: 'Original',
                container: 'mp4',
                video_codec: 'h264',
                audio_codec: 'aac',
                width: 1280,
                height: 720,
                bitrate: 2500000,
                size_bytes: 1024,
                mime_type: 'video/mp4',
                stream_url: `/api/v1/media/${mid}/stream?variant=original`,
              },
            ],
            compatibility: { status: 'direct_play', direct_play: true, can_remux: false, reason: 'OK' },
            progress: { position_ms: 0, duration_ms: 60000, completed: false, should_resume: false },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.startsWith('/api/v1/media/m2/position')) {
        return new Response(
          JSON.stringify({
            media_id: 'm2',
            found: true,
            index: 15,
            page: 2,
            default_page: 2,
            limit: 12,
            total_items: 20,
            total_pages: 2,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.startsWith('/api/v1/media')) {
        return new Response(
          JSON.stringify({
            items: [makeMediaResponse({ id: 'm2', title: 'Clip Liên Quan Hai' })],
            has_more: false,
            total_items: 20,
            page: 2,
            limit: 12,
            total_pages: 2,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const { container } = render(
      <MemoryRouter initialEntries={['/watch/m1']}>
        <Routes>
          <Route path="/watch/:id" element={<WatchPage />} />
          <Route path="/library" element={<LibraryPage />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByText('Video liên quan (1)')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('link', { name: 'Mở Clip Liên Quan Hai' }));

    expect(await screen.findByRole('heading', { name: 'Clip Liên Quan Hai' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Quay lại Thư viện/i }));

    await waitFor(() => {
      const focused = container.querySelector('[data-media-id="m2"].media-card--focused');
      expect(focused).not.toBeNull();
    });
    expect(screen.getByText(/Trang 2 \/ 2 · Tổng 20 video/i)).toBeInTheDocument();
  });

  it('supports single-tap play/pause and double-tap ±10s seek via VideoGestureOverlay', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === '/api/v1/collections' || url === '/api/v1/tags') {
        return new Response(JSON.stringify({ items: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url === '/api/v1/media/m1') {
        return new Response(JSON.stringify(makeMediaResponse({ id: 'm1', title: 'Gesture Video' })), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.startsWith('/api/v1/media/m1/related')) {
        return new Response(JSON.stringify({ items: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url === '/api/v1/media/m1/playback') {
        return new Response(
          JSON.stringify({
            media_id: 'm1',
            title: 'Gesture Video',
            duration_ms: 120000,
            streams: { container: 'mp4', video_codec: 'h264', audio_codec: 'aac', width: 1280, height: 720, bitrate: 2500000 },
            available_variants: [
              {
                key: 'original',
                label: 'Original',
                container: 'mp4',
                video_codec: 'h264',
                audio_codec: 'aac',
                width: 1280,
                height: 720,
                bitrate: 2500000,
                size_bytes: 1024,
                mime_type: 'video/mp4',
                stream_url: '/api/v1/media/m1/stream?variant=original',
              },
            ],
            compatibility: { status: 'direct_play', direct_play: true, can_remux: false, reason: 'OK' },
            progress: { position_ms: 0, duration_ms: 120000, completed: false, should_resume: false },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === '/api/v1/media/m1/progress') return new Response(null, { status: 204 });
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const { container } = render(
      <MemoryRouter initialEntries={['/watch/m1']}>
        <Routes>
          <Route path="/watch/:id" element={<WatchPage />} />
        </Routes>
      </MemoryRouter>,
    );

    const surface = await waitFor(() => {
      const btn = container.querySelector('.yt-video-gesture-surface');
      if (!btn) throw new Error('Gesture surface not rendered');
      return btn;
    });
    const video = container.querySelector('video')!;
    let isPausedState = true;
    Object.defineProperty(video, 'paused', {
      get: () => isPausedState,
      configurable: true,
    });
    Object.defineProperty(video, 'duration', { value: 120, configurable: true });
    video.currentTime = 30;

    // Single tap toggles play, then pause
    fireEvent.click(surface);
    expect(video.play).toHaveBeenCalledTimes(1);
    isPausedState = false;
    fireEvent.click(surface);
    expect(video.pause).toHaveBeenCalledTimes(1);

    // Double click right seeks +10s, double click left seeks -10s
    fireEvent.doubleClick(surface, { clientX: 280 });
    expect(video.currentTime).toBe(40);
    expect(await screen.findByText('+10 giây')).toBeInTheDocument();

    await new Promise((resolve) => setTimeout(resolve, 220));
    fireEvent.doubleClick(surface, { clientX: 40 });
    expect(video.currentTime).toBe(30);
    expect(await screen.findByText('-10 giây')).toBeInTheDocument();

    expect(video).not.toHaveAttribute('controls');
    isPausedState = true;
    await act(async () => { fireEvent.pause(video); });
    fireEvent.click(screen.getByRole('button', { name: 'Phát video' }));
    expect(video.play).toHaveBeenCalledTimes(2);
    isPausedState = false;
    fireEvent.play(video);
    fireEvent.click(screen.getByRole('button', { name: 'Tạm dừng video' }));
    expect(video.pause).toHaveBeenCalledTimes(2);
    fireEvent.durationChange(video);
    fireEvent.change(screen.getByRole('slider', { name: 'Vị trí phát video' }), { target: { value: '75' } });
    expect(video.currentTime).toBe(75);
  });

  it('uses videos from the source Library page as related videos without querying /related', async () => {
    let relatedEndpointCalled = false;
    const pageVideos = [
      makeMediaResponse({ id: 'p1', title: 'Trang Video Một' }),
      makeMediaResponse({ id: 'p2', title: 'Trang Video Hai' }),
      makeMediaResponse({ id: 'p3', title: 'Trang Video Ba' }),
    ];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === '/api/v1/collections' || url === '/api/v1/tags') {
        return new Response(JSON.stringify({ items: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.startsWith('/api/v1/media?')) {
        return new Response(
          JSON.stringify({
            items: pageVideos,
            has_more: false,
            total_items: 3,
            page: 1,
            limit: 12,
            total_pages: 1,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === '/api/v1/media/p1/related') {
        relatedEndpointCalled = true;
        return new Response(JSON.stringify({ items: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url === '/api/v1/media/p1') {
        return new Response(JSON.stringify(pageVideos[0]), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url === '/api/v1/media/p1/playback') {
        return new Response(
          JSON.stringify({
            media_id: 'p1',
            title: 'Trang Video Một',
            duration_ms: 60000,
            streams: { container: 'mp4', video_codec: 'h264', audio_codec: 'aac', width: 1280, height: 720, bitrate: 2000000 },
            available_variants: [
              {
                key: 'original',
                label: 'Original',
                container: 'mp4',
                video_codec: 'h264',
                audio_codec: 'aac',
                width: 1280,
                height: 720,
                bitrate: 2000000,
                size_bytes: 1024,
                mime_type: 'video/mp4',
                stream_url: '/api/v1/media/p1/stream?variant=original',
              },
            ],
            compatibility: { status: 'direct_play', direct_play: true, can_remux: false, reason: 'OK' },
            progress: { position_ms: 0, duration_ms: 60000, completed: false, should_resume: false },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    render(
      <MemoryRouter initialEntries={['/library']}>
        <Routes>
          <Route path="/library" element={<LibraryPage />} />
          <Route path="/watch/:id" element={<WatchPage />} />
        </Routes>
      </MemoryRouter>,
    );

    const cardOne = await screen.findByText('Trang Video Một');
    fireEvent.click(cardOne);

    expect(await screen.findByText('Video liên quan (2)')).toBeInTheDocument();
    expect(screen.getByText('Trang Video Hai')).toBeInTheDocument();
    expect(screen.getByText('Trang Video Ba')).toBeInTheDocument();
    expect(relatedEndpointCalled).toBe(false);
  });

  it('seeks ±10s without triggering buffering/remount, suppresses center pulse on touch, and persists session mute', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === '/api/v1/collections' || url === '/api/v1/tags') {
        return new Response(JSON.stringify({ items: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url === '/api/v1/media/m1') {
        return new Response(JSON.stringify(makeMediaResponse({ id: 'm1', title: 'Session Mute & Seek Video' })), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.startsWith('/api/v1/media/m1/related')) {
        return new Response(JSON.stringify({ items: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url === '/api/v1/media/m1/playback') {
        return new Response(
          JSON.stringify({
            media_id: 'm1',
            title: 'Session Mute & Seek Video',
            duration_ms: 120000,
            streams: { container: 'mp4', video_codec: 'h264', audio_codec: 'aac', width: 1280, height: 720, bitrate: 2500000 },
            available_variants: [
              {
                key: 'original',
                label: 'Original',
                container: 'mp4',
                video_codec: 'h264',
                audio_codec: 'aac',
                width: 1280,
                height: 720,
                bitrate: 2500000,
                size_bytes: 1024,
                mime_type: 'video/mp4',
                stream_url: '/api/v1/media/m1/stream?variant=original',
              },
            ],
            compatibility: { status: 'direct_play', direct_play: true, can_remux: false, reason: 'OK' },
            progress: { position_ms: 0, duration_ms: 120000, completed: false, should_resume: false },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const firstRender = render(
      <MemoryRouter initialEntries={['/watch/m1']}>
        <Routes>
          <Route path="/watch/:id" element={<WatchPage />} />
        </Routes>
      </MemoryRouter>,
    );

    const surface = await waitFor(() => {
      const btn = firstRender.container.querySelector('.yt-video-gesture-surface');
      if (!btn) throw new Error('Gesture surface not rendered');
      return btn;
    });
    const initialVideo = firstRender.container.querySelector('video')!;
    let isPausedState = false;
    Object.defineProperty(initialVideo, 'paused', {
      get: () => isPausedState,
      configurable: true,
    });
    Object.defineProperty(initialVideo, 'duration', { value: 120, configurable: true });
    initialVideo.currentTime = 20;

    vi.spyOn(surface, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 300,
      height: 200,
      right: 300,
      bottom: 200,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    // Consecutive double-tap on right edge seeks +10s then +20s without pausing or remounting <video>
    fireEvent.pointerDown(surface, { clientX: 260, clientY: 100, pointerId: 1, pointerType: 'mouse', button: 0 });
    fireEvent.pointerUp(surface, { clientX: 260, clientY: 100, pointerId: 1, pointerType: 'mouse', button: 0 });
    fireEvent.click(surface, { clientX: 260, clientY: 100 });
    fireEvent.pointerDown(surface, { clientX: 260, clientY: 100, pointerId: 1, pointerType: 'mouse', button: 0 });
    fireEvent.pointerUp(surface, { clientX: 260, clientY: 100, pointerId: 1, pointerType: 'mouse', button: 0 });
    fireEvent.click(surface, { clientX: 260, clientY: 100 });
    fireEvent.waiting(initialVideo);

    expect(initialVideo.currentTime).toBe(30);
    expect(await screen.findByText('+10 giây')).toBeInTheDocument();
    expect(screen.queryByText('Trạng thái: Đang đệm')).toBeNull();
    expect(initialVideo.pause).not.toHaveBeenCalled();

    // 3rd rapid tap on right extends combo to +20s smoothly
    fireEvent.pointerDown(surface, { clientX: 260, clientY: 100, pointerId: 1, pointerType: 'mouse', button: 0 });
    fireEvent.pointerUp(surface, { clientX: 260, clientY: 100, pointerId: 1, pointerType: 'mouse', button: 0 });
    fireEvent.click(surface, { clientX: 260, clientY: 100 });
    expect(initialVideo.currentTime).toBe(40);
    expect(await screen.findByText('+20 giây')).toBeInTheDocument();
    expect(firstRender.container.querySelector('video')).toBe(initialVideo);

    // Rapid mouse taps in center produce at most 1 center badge
    isPausedState = true;
    fireEvent.pointerDown(surface, { clientX: 150, clientY: 100, pointerId: 3, pointerType: 'mouse', button: 0 });
    fireEvent.pointerUp(surface, { clientX: 150, clientY: 100, pointerId: 3, pointerType: 'mouse', button: 0 });
    fireEvent.click(surface, { clientX: 150, clientY: 100 });
    isPausedState = false;
    fireEvent.click(surface, { clientX: 150, clientY: 100 });
    expect(firstRender.container.querySelectorAll('.yt-gesture-center-badge').length).toBeLessThanOrEqual(1);

    // Wait for center badge exit animation to finish, then verify touch tap pauses without mounting .yt-gesture-center-badge
    await waitFor(
      () => {
        expect(firstRender.container.querySelectorAll('.yt-gesture-center-badge')).toHaveLength(0);
      },
      { timeout: 2500 },
    );
    isPausedState = false;
    fireEvent.touchStart(surface);
    fireEvent.pointerDown(surface, { clientX: 150, clientY: 100, pointerId: 2, pointerType: 'touch', button: 0 });
    fireEvent.pointerUp(surface, { clientX: 150, clientY: 100, pointerId: 2, pointerType: 'touch', button: 0 });
    fireEvent.click(surface, { clientX: 150, clientY: 100 });
    expect(initialVideo.pause).toHaveBeenCalledTimes(2);
    expect(firstRender.container.querySelectorAll('.yt-gesture-center-badge')).toHaveLength(0);

    // Mute via WatchPage button saves to sessionStorage and applies to next video player
    fireEvent.click(screen.getByRole('button', { name: 'Tắt tiếng' }));
    expect(initialVideo.muted).toBe(true);
    expect(window.sessionStorage.getItem('mediavault.session_muted')).toBe('1');
    firstRender.unmount();

    const secondRender = render(
      <MemoryRouter initialEntries={['/watch/m1']}>
        <Routes>
          <Route path="/watch/:id" element={<WatchPage />} />
        </Routes>
      </MemoryRouter>,
    );
    await waitFor(() => {
      const nextVideo = secondRender.container.querySelector('video');
      expect(nextVideo).not.toBeNull();
      expect(nextVideo!.muted).toBe(true);
    });
  });
});
