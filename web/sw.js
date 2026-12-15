// hqvm service worker.
// App shell: network first, so a new build shows on the next load; the cache is only the offline fallback.
// Vendor files (noVNC, CSS, charts): cache first, refreshed in the background.
// /api/ and /mcp are never touched, and neither is anything on another origin (a remote hqvm server).
const CACHE = 'hqvm-shell-v4';
const SHELL = ['./', './app.css', './app.js', './manifest.webmanifest', './icons/icon.svg', './icons/icon-192.png',
  './vendor/css/css/profullstack.css', './vendor/css/css/tokens.css', './vendor/css/css/widgets.css', './vendor/css/css/platform.css',
  './vendor/charts/dist/charts.global.js'];

self.addEventListener('install', (e) => {
  // Best effort: one missing file must not block the install.
  e.waitUntil(caches.open(CACHE).then((c) => Promise.allSettled(SHELL.map((u) => c.add(new Request(u, { cache: 'reload' }))))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith('hqvm-') && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

const isApi = (p) => /(^|\/)(api|mcp)(\/|$)/.test(p);
const put = (req, res) => { if (res && res.ok && res.type === 'basic') { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {}); } return res; };

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || isApi(url.pathname)) return;
  const scope = new URL(self.registration.scope).pathname;
  if (!url.pathname.startsWith(scope)) return;

  if (url.pathname.startsWith(scope + 'vendor/')) {
    e.respondWith(caches.match(req).then((hit) => {
      const fresh = fetch(req).then((res) => put(req, res));
      if (hit) { fresh.catch(() => {}); return hit; }
      return fresh;
    }));
    return;
  }

  e.respondWith((async () => {
    try {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 5000);
      const res = await fetch(req, { signal: ctl.signal, cache: 'no-cache' });
      clearTimeout(timer);
      // Every navigation is the same shell, whatever its query string: keep one copy.
      return put(req.mode === 'navigate' ? new Request(self.registration.scope) : req, res);
    } catch (err) {
      const hit = req.mode === 'navigate' ? await caches.match(self.registration.scope) : await caches.match(req);
      if (hit) return hit;
      throw err;
    }
  })());
});
