import { describe, expect, it } from 'vitest';
// @ts-expect-error JS service worker module exported for unit verification
import { shouldCacheRequest, shouldCacheResponse } from '../../public/sw.js';

describe('Service Worker caching rules (AC-07-02 & AC-07-03)', () => {
  const origin = globalThis.location?.origin || 'http://localhost';

  it('allows caching static App Shell assets', () => {
    expect(shouldCacheRequest(new Request(`${origin}/`))).toBe(true);
    expect(shouldCacheRequest(new Request(`${origin}/index.html`))).toBe(true);
    expect(shouldCacheRequest(new Request(`${origin}/assets/app.js`))).toBe(true);
  });

  it('never caches API routes, internal media URIs, Range requests, or video responses', () => {
    expect(shouldCacheRequest(new Request(`${origin}/api/v1/media`))).toBe(false);
    expect(shouldCacheRequest(new Request(`${origin}/api/v1/media/abc/stream`))).toBe(false);
    expect(shouldCacheRequest(new Request(`${origin}/_media_internal/ab/cd/x.mp4`))).toBe(false);

    const rangeReq = new Request(`${origin}/assets/video.mp4`, {
      headers: { Range: 'bytes=0-1023' },
    });
    expect(shouldCacheRequest(rangeReq)).toBe(false);

    const videoRes = new Response('bytes', {
      status: 200,
      headers: { 'content-type': 'video/mp4' },
    });
    expect(shouldCacheResponse(videoRes)).toBe(false);

    const jsRes = new Response('console.log(1)', {
      status: 200,
      headers: { 'content-type': 'application/javascript' },
    });
    expect(shouldCacheResponse(jsRes)).toBe(true);
  });
});
