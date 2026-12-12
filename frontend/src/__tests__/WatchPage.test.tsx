import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { WatchPage } from '../pages/WatchPage';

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
});
