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

    const uploader = new ResumableUploader(file, 'drop', (s) => snapshots.push(s), {
      maxRetries: 0,
      baseDelayMs: 0,
    });
    await uploader.startOrResume();

    expect(snapshots[snapshots.length - 1].status).toBe('error');
    expect(snapshots[snapshots.length - 1].errorMessage).toContain('Mất kết nối mạng');

    await uploader.startOrResume();
    expect(snapshots[snapshots.length - 1].status).toBe('completed');
    expect(snapshots[snapshots.length - 1].offset).toBe(8);
  });

  it('automatically retries transient 503, network drop, 429, and 502 errors and resyncs server offset', async () => {
    const snapshots: UploadProgressSnapshot[] = [];
    const file = new File([new Uint8Array(8)], 'auto-retry.mp4', { type: 'video/mp4' });

    let createCalls = 0;
    let patchCalls = 0;
    let completeCalls = 0;
    let getCalls = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === '/api/v1/uploads' && init?.method === 'POST') {
        createCalls += 1;
        if (createCalls === 1) {
          return new Response(
            JSON.stringify({ error: { code: 'service_unavailable', message: 'busy' } }),
            { status: 503, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({
            id: 'up-retry',
            original_filename: 'auto-retry.mp4',
            title: 'auto-retry',
            expected_size: 8,
            offset: 0,
            chunk_size: 4,
            status: 'uploading',
            expires_at: '2026-12-13T00:00:00Z',
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url === '/api/v1/uploads/up-retry' && (init?.method || 'GET') === 'GET') {
        getCalls += 1;
        // Simulate server already persisted first chunk (offset 4) before TCP drop
        return new Response(
          JSON.stringify({
            id: 'up-retry',
            original_filename: 'auto-retry.mp4',
            title: 'auto-retry',
            expected_size: 8,
            offset: 4,
            chunk_size: 4,
            status: 'uploading',
            expires_at: '2026-12-13T00:00:00Z',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url === '/api/v1/uploads/up-retry' && init?.method === 'PATCH') {
        patchCalls += 1;
        if (patchCalls === 1) {
          throw new TypeError('Failed to fetch');
        }
        if (patchCalls === 2) {
          return new Response(
            JSON.stringify({ error: { code: 'too_many_uploads', message: 'rate limited' } }),
            { status: 429, headers: { 'Content-Type': 'application/json' } },
          );
        }
        expect(init.headers).toMatchObject({ 'Upload-Offset': '4' });
        return new Response(
          JSON.stringify({
            id: 'up-retry',
            original_filename: 'auto-retry.mp4',
            title: 'auto-retry',
            expected_size: 8,
            offset: 8,
            chunk_size: 4,
            status: 'uploading',
            expires_at: '2026-12-13T00:00:00Z',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url === '/api/v1/uploads/up-retry/complete' && init?.method === 'POST') {
        completeCalls += 1;
        if (completeCalls === 1) {
          return new Response(
            JSON.stringify({ error: { code: 'bad_gateway', message: 'upstream timeout' } }),
            { status: 502, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({
            media_id: 'med-retry',
            title: 'auto-retry',
            original_filename: 'auto-retry.mp4',
            size_bytes: 8,
            sha256: 'xyz',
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

    const uploader = new ResumableUploader(file, 'auto-retry', (s) => snapshots.push(s), {
      maxRetries: 3,
      baseDelayMs: 1,
    });
    await uploader.startOrResume();

    expect(createCalls).toBe(2);
    expect(patchCalls).toBe(3);
    expect(getCalls).toBeGreaterThanOrEqual(1);
    expect(completeCalls).toBe(2);
    expect(snapshots.some((s) => s.status === 'error')).toBe(false);
    expect(snapshots.some((s) => (s.retryAttempt ?? 0) >= 1)).toBe(true);
    expect(snapshots[snapshots.length - 1].status).toBe('completed');
    expect(snapshots[snapshots.length - 1].result?.media_id).toBe('med-retry');
  });

  it('does not retry permanent 507 insufficient storage failures', async () => {
    const snapshots: UploadProgressSnapshot[] = [];
    const file = new File([new Uint8Array(8)], 'disk-full.mp4', { type: 'video/mp4' });
    let patchCalls = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === '/api/v1/uploads' && init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            id: 'up-full',
            original_filename: 'disk-full.mp4',
            title: 'disk-full',
            expected_size: 8,
            offset: 0,
            chunk_size: 8,
            status: 'uploading',
            expires_at: '2026-12-13T00:00:00Z',
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === '/api/v1/uploads/up-full' && init?.method === 'PATCH') {
        patchCalls += 1;
        return new Response(
          JSON.stringify({ error: { code: 'insufficient_storage', message: 'Disk full' } }),
          { status: 507, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`Unexpected fetch: ${init?.method} ${url}`);
    });

    const uploader = new ResumableUploader(file, 'disk-full', (s) => snapshots.push(s), {
      maxRetries: 4,
      baseDelayMs: 1,
    });
    await uploader.startOrResume();

    expect(patchCalls).toBe(1);
    expect(snapshots[snapshots.length - 1].status).toBe('error');
    expect(snapshots[snapshots.length - 1].errorMessage).toBe('Disk full');
  });
});
