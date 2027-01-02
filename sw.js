// Network first, so a new upload shows up straight away. Cache is the offline fallback.
const NAME = 'nameless-27';
const FILES = ['./', 'index.html', 'style.css', 'app.js', 'sync.js', 'manifest.webmanifest', 'icon-180.png', 'icon-192.png', 'icon-512.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(NAME).then(c => c.addAll(FILES))); self.skipWaiting(); });
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(n => n !== NAME).map(n => caches.delete(n)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return; // never touches OpenRouter
  e.respondWith(fetch(e.request).then(r => {
    if (r.ok && !r.redirected) { const c = r.clone(); caches.open(NAME).then(x => x.put(e.request, c)); }
    // host paused or broken: open the saved copy instead of its error page
    if (!r.ok) return caches.match(e.request, { ignoreSearch: true }).then(c => c || (e.request.mode === 'navigate' ? caches.match('index.html') : null) || r);
    return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match('index.html'))));
});
