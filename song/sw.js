const CACHE_NAME = 'song-offline-v2';
const SONG_URL = new URL('song.mp3', self.registration.scope).href;
const LYRICS_URL = new URL('lyrics.lrc', self.registration.scope).href;

self.addEventListener('install', event => {
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter(name => name.startsWith('song-offline-') && name !== CACHE_NAME).map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

async function notifyClients(message) {
  const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  for (const client of clients) client.postMessage({ type: 'CACHE_STATUS', message });
}

async function prefetchSong() {
  const cache = await caches.open(CACHE_NAME);
  const existing = await cache.match(SONG_URL);
  if (existing) {
    await notifyClients('歌曲已缓存到本机，下次打开可离线播放。');
    return;
  }
  await notifyClients('歌曲可立即播放，正在后台同步缓存整首歌曲；请保持页面打开…');
  try {
    const response = await fetch(SONG_URL, { cache: 'no-store' });
    if (!response.ok || response.status !== 200) throw new Error('歌曲下载响应异常：' + response.status);
    await cache.put(SONG_URL, response);
    try {
      const lyricsResponse = await fetch(LYRICS_URL, { cache: 'no-store' });
      if (lyricsResponse.ok) await cache.put(LYRICS_URL, lyricsResponse);
    } catch (_) {}
    await notifyClients('歌曲已完整缓存到本机，之后播放和拖动进度条会更稳定。');
  } catch (error) {
    await notifyClients('歌曲暂未缓存成功；可继续在线播放，网络稳定后重新打开页面再试。');
    console.warn('Song pre-cache failed:', error);
  }
}

self.addEventListener('message', event => {
  if (event.data?.type === 'PREFETCH_SONG') event.waitUntil(prefetchSong());
});

function rangeResponse(cached, rangeHeader) {
  return cached.blob().then(blob => {
    const size = blob.size;
    const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader || '');
    if (!match) return new Response(blob, { status: 200, headers: { 'Content-Type': blob.type || 'audio/mpeg', 'Content-Length': String(size), 'Accept-Ranges': 'bytes' } });
    let start, end;
    if (match[1] === '') {
      const suffixLength = Number(match[2]);
      start = Math.max(0, size - suffixLength);
      end = size - 1;
    } else {
      start = Number(match[1]);
      end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
    }
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= size || start > end) {
      return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + size, 'Accept-Ranges': 'bytes' } });
    }
    const part = blob.slice(start, end + 1, blob.type || 'audio/mpeg');
    return new Response(part, {
      status: 206,
      headers: {
        'Content-Type': blob.type || 'audio/mpeg',
        'Content-Length': String(end - start + 1),
        'Content-Range': 'bytes ' + start + '-' + end + '/' + size,
        'Accept-Ranges': 'bytes'
      }
    });
  });
}

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  if (url.href === SONG_URL) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(SONG_URL);
      if (cached) {
        const range = event.request.headers.get('Range');
        return range ? rangeResponse(cached, range) : cached;
      }
      return fetch(event.request);
    })());
  } else if (url.href === LYRICS_URL) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      return (await cache.match(LYRICS_URL)) || fetch(event.request);
    })());
  }
});
