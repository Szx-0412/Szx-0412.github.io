const CACHE_NAME = 'xcm-offline-v2';
const PAGE_URL = new URL('./', self.registration.scope).href;
const VIDEO_URL = new URL('video.mp4', self.registration.scope).href;

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    try { await cache.add(PAGE_URL); } catch (error) {}
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith('xcm-offline-') && key !== CACHE_NAME).map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

async function notifyClients(message) {
  const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  clients.forEach(client => client.postMessage(message));
}

async function prefetchVideo() {
  const cache = await caches.open(CACHE_NAME);
  const existing = await cache.match(VIDEO_URL);
  if (existing) {
    await notifyClients({ type: 'XCM_CACHE_STATUS', status: 'cached' });
    return;
  }
  await notifyClients({ type: 'XCM_CACHE_STATUS', status: 'caching' });
  try {
    const response = await fetch(VIDEO_URL, { cache: 'reload' });
    if (!response.ok || response.status !== 200) throw new Error('Video download failed: ' + response.status);
    await cache.put(VIDEO_URL, response);
    await notifyClients({ type: 'XCM_CACHE_STATUS', status: 'cached' });
  } catch (error) {
    await notifyClients({ type: 'XCM_CACHE_STATUS', status: 'failed' });
  }
}

self.addEventListener('message', event => {
  if (!event.data) return;
  if (event.data.type === 'PREFETCH_XCM_VIDEO') {
    event.waitUntil(prefetchVideo());
  } else if (event.data.type === 'CHECK_XCM_CACHE') {
    event.waitUntil((async () => {
      const cache = await caches.open(CACHE_NAME);
      const existing = await cache.match(VIDEO_URL);
      await notifyClients({ type: 'XCM_CACHE_STATUS', status: existing ? 'cached' : 'ready' });
    })());
  }
});

async function rangeResponse(request, response) {
  const range = request.headers.get('Range');
  if (!range) return response;

  // Cache Storage stores the complete 200 response. Slice it as a Blob so
  // range requests receive a standards-compliant 206 response.
  const blob = await response.blob();
  const size = blob.size;
  const match = /^bytes=(\\d*)-(\\d*)$/.exec(range.trim());

  if (!match || (!match[1] && !match[2])) {
    return new Response(null, {
      status: 416,
      headers: { 'Content-Range': 'bytes */' + size, 'Accept-Ranges': 'bytes' }
    });
  }

  let start, end;
  if (match[1] === '') {
    const suffixLength = Number(match[2]);
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) {
      return new Response(null, {
        status: 416,
        headers: { 'Content-Range': 'bytes */' + size, 'Accept-Ranges': 'bytes' }
      });
    }
    start = Math.max(size - suffixLength, 0);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] === '' ? size - 1 : Number(match[2]);
    end = Math.min(end, size - 1);
  }

  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
      start < 0 || start >= size || start > end) {
    return new Response(null, {
      status: 416,
      headers: { 'Content-Range': 'bytes */' + size, 'Accept-Ranges': 'bytes' }
    });
  }

  const chunk = blob.slice(start, end + 1, 'video/mp4');
  const headers = new Headers();
  headers.set('Content-Type', 'video/mp4');
  headers.set('Accept-Ranges', 'bytes');
  headers.set('Content-Length', String(chunk.size));
  headers.set('Content-Range', 'bytes ' + start + '-' + end + '/' + size);

  return new Response(chunk, {
    status: 206,
    statusText: 'Partial Content',
    headers
  });
}

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate' && url.href.startsWith(self.registration.scope)) {
    event.respondWith((async () => {
      try {
        const response = await fetch(request);
        const cache = await caches.open(CACHE_NAME);
        cache.put(PAGE_URL, response.clone()).catch(() => {});
        return response;
      } catch (error) {
        const cached = await caches.match(PAGE_URL);
        return cached || Response.error();
      }
    })());
    return;
  }

  if (url.href === VIDEO_URL && request.method === 'GET') {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(VIDEO_URL);
      if (cached) return rangeResponse(request, cached);
      try {
        const response = await fetch(request);
        if (!request.headers.has('Range') && response.ok && response.status === 200) {
          cache.put(VIDEO_URL, response.clone()).catch(() => {});
        }
        return response;
      } catch (error) {
        return Response.error();
      }
    })());
  }
});
