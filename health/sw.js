/*
 * Service worker: makes the app installable and usable offline.
 *
 * Strategy: precache the app shell (this app's own files) on install, then
 * for every GET request serve cache-first and fall back to network, storing
 * whatever the network returns for next time. That covers the CDN
 * dependencies (Chart.js, JSZip, Google Fonts) too -- they aren't
 * precached (no point failing install over an unrelated CDN hiccup), but
 * get cached the first time "Generate Report" actually loads them, so
 * every run after that first one works fully offline.
 *
 * CACHE_VERSION: bump this string any time an app-shell file changes, so
 * clients pick up the new version instead of serving stale cached files.
 */
const CACHE_VERSION = 'v1';
const CACHE_NAME = `health-report-${CACHE_VERSION}`;

const APP_SHELL = [
  './',
  './index.html',
  './manifest.json',
  './css/style.css',
  './js/csv.js',
  './js/extract.js',
  './js/dashboard.js',
  './js/main.js',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-192.png',
  './icons/icon-maskable-512.png',
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(names => Promise.all(
        names.filter(name => name !== CACHE_NAME).map(name => caches.delete(name))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;

  event.respondWith(
    caches.match(req).then(cached => {
      const fetchAndCache = fetch(req).then(res => {
        // opaque (no-cors cross-origin) responses are still cacheable and
        // usable -- we just can't inspect their status, so only skip
        // caching on responses we KNOW failed.
        if (res && (res.ok || res.type === 'opaque')) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(req, copy)).catch(() => {});
        }
        return res;
      }).catch(() => cached);
      return cached || fetchAndCache;
    })
  );
});
