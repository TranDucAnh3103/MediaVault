const SHELL_CACHE = 'mediavault-shell-v2';
const APP_SHELL_URLS = ['/', '/index.html', '/manifest.webmanifest', '/icons/icon.svg', '/icons/icon-192.png', '/icons/icon-512.png'];

export function shouldCacheRequest(request) {
  if (!request || request.method !== 'GET') {
    return false;
  }
  const url = new URL(request.url, self.location ? self.location.origin : 'http://localhost');
  if (self.location && url.origin !== self.location.origin) {
    return false;
  }
  // Never cache API endpoints, media streams, or Range requests.
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/_media_internal/')) {
    return false;
  }
  if (request.headers && request.headers.has('range')) {
    return false;
  }
  if (request.destination === 'video' || request.destination === 'audio') {
    return false;
  }
  return true;
}

export function shouldCacheResponse(response) {
  if (!response || response.status !== 200) {
    return false;
  }
  if (response.type && response.type !== 'basic' && response.type !== 'default') {
    return false;
  }
  const contentType = (response.headers && response.headers.get('content-type')) || '';
  if (contentType.startsWith('video/') || contentType.startsWith('audio/')) {
    return false;
  }
  return true;
}

if (typeof self !== 'undefined' && typeof self.addEventListener === 'function' && 'caches' in self) {
  self.addEventListener('install', (event) => {
    event.waitUntil(
      caches.open(SHELL_CACHE).then((cache) => cache.addAll(APP_SHELL_URLS)).then(() => self.skipWaiting()),
    );
  });

  self.addEventListener('activate', (event) => {
    event.waitUntil(
      caches
        .keys()
        .then((keys) => Promise.all(keys.filter((k) => k !== SHELL_CACHE).map((k) => caches.delete(k))))
        .then(() => self.clients.claim()),
    );
  });

  self.addEventListener('fetch', (event) => {
    const { request } = event;
    if (!shouldCacheRequest(request)) {
      return;
    }

    // Navigation requests fall back to cached App Shell index.html when offline.
    if (request.mode === 'navigate') {
      event.respondWith(
        fetch(request)
          .then((res) => {
            if (shouldCacheResponse(res)) {
              const copy = res.clone();
              caches.open(SHELL_CACHE).then((c) => c.put('/index.html', copy));
            }
            return res;
          })
          .catch(() => caches.match('/index.html')),
      );
      return;
    }

    event.respondWith(
      caches.match(request).then((cached) => {
        if (cached) {
          return cached;
        }
        return fetch(request).then((res) => {
          if (shouldCacheResponse(res)) {
            const copy = res.clone();
            caches.open(SHELL_CACHE).then((c) => c.put(request, copy));
          }
          return res;
        });
      }),
    );
  });
}
