import { afterEach, describe, expect, it, vi } from 'vitest';
import { ResumableUploader, type UploadProgressSnapshot } from '../api/uploader';

describe('ResumableUploader (AC-07-07)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('tracks real sequential chunk offsets, handles 409 offset sync, and completes', async () => {
    const snapshots: UploadProgressSnapshot[] = [];
    const file = new File([new Uint8Array(10)], 'clip.mp4', { type: 'video/mp4' });

    let serverOffset = 0;
    let firstPatch = true;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === '/api/v1/uploads' && init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            id: 'up1',
            original_filename: 'clip.mp4',
            title: 'clip',
            expected_size: 10,
            offset: 0,
            chunk_size: 4,
            status: 'uploading',
            expires_at: '2026-12-13T00:00:00Z',
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url === '/api/v1/uploads/up1' && init?.method === 'PATCH') {
        if (firstPatch) {
          firstPatch = false;
          // Simulate server already having 4 bytes -> 409 with Upload-Offset: 4
          serverOffset = 4;
          return new Response(JSON.stringify({ error: { code: 'offset_mismatch', message: 'mismatch', request_id: 'r1' } }), {
            status: 409,
            headers: { 'Content-Type': 'application/json', 'Upload-Offset': '4' },
          });
        }
        const sentOffset = Number(new Headers(init.headers).get('Upload-Offset'));
        const body = init.body as Blob;
        serverOffset = sentOffset + body.size;
        return new Response(
          JSON.stringify({
            id: 'up1',
            original_filename: 'clip.mp4',
            title: 'clip',
            expected_size: 10,
            offset: serverOffset,
            chunk_size: 4,
            status: 'uploading',
            expires_at: '2026-12-13T00:00:00Z',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url === '/api/v1/uploads/up1/complete' && init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            media_id: 'med1',
            title: 'clip',
            original_filename: 'clip.mp4',
            size_bytes: 10,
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

      throw new Error(`Unexpected fetch: ${init?.method} ${url}`);
    });

    const uploader = new ResumableUploader(file, 'clip', (s) => snapshots.push(s));
    await uploader.startOrResume();

    const last = snapshots[snapshots.length - 1];
    expect(last.status).toBe('completed');
    expect(last.offset).toBe(10);
    expect(last.result?.media_id).toBe('med1');
  });

  it('surfaces honest error on network failure and resumes from server offset', async () => {
    const snapshots: UploadProgressSnapshot[] = [];
    const file = new File([new Uint8Array(8)], 'drop.mp4', { type: 'video/mp4' });

    let shouldDrop = true;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === '/api/v1/uploads' && init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            id: 'up2',
            original_filename: 'drop.mp4',
            title: 'drop',
            expected_size: 8,
            offset: 0,
            chunk_size: 4,
            status: 'uploading',
            expires_at: '2026-12-13T00:00:00Z',
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === '/api/v1/uploads/up2' && (init?.method || 'GET') === 'GET') {
        return new Response(
          JSON.stringify({
            id: 'up2',
            original_filename: 'drop.mp4',
            title: 'drop',
            expected_size: 8,
            offset: 4,
            chunk_size: 4,
            status: 'uploading',
            expires_at: '2026-12-13T00:00:00Z',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === '/api/v1/uploads/up2' && init?.method === 'PATCH') {
        if (shouldDrop) {
          shouldDrop = false;
          throw new TypeError('Failed to fetch');
        }
        return new Response(
          JSON.stringify({
            id: 'up2',
            original_filename: 'drop.mp4',
            title: 'drop',
            expected_size: 8,
            offset: 8,
            chunk_size: 4,
            status: 'uploading',
            expires_at: '2026-12-13T00:00:00Z',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === '/api/v1/uploads/up2/complete' && init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            media_id: 'med2',
            title: 'drop',
            original_filename: 'drop.mp4',
            size_bytes: 8,
            sha256: 'def',
            mime_type: 'video/mp4',
            container: 'mp4',
            media_status: 'processing_metadata',
            metadata_status: 'pending',
            thumbnail_status: 'pending',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`Unexpected fetch: ${init?.method} ${url}`);
    });

    const uploader = new ResumableUploader(file, 'drop', (s) => snapshots.push(s));
    await uploader.startOrResume();

    expect(snapshots[snapshots.length - 1].status).toBe('error');
    expect(snapshots[snapshots.length - 1].errorMessage).toContain('Mất kết nối mạng');

    await uploader.startOrResume();
    expect(snapshots[snapshots.length - 1].status).toBe('completed');
    expect(snapshots[snapshots.length - 1].offset).toBe(8);
  });
});
