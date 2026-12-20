// Offline cache for the Gym Progress Simulator. The cache name changes whenever any file changes.
const CACHE = 'gymsim-1c295fd4e8', FILES = ["./", "index.html", "three.min.js", "body3d-6.js", "body.json", "calib.json", "body-m.json", "body-f.json", "manifest.webmanifest", "icon-192.png", "icon-512.png", "apple-touch-icon.png"];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const same = new URL(e.request.url).origin === location.origin;
  e.respondWith(caches.match(e.request, { ignoreSearch: same }).then(hit => hit || fetch(e.request).then(r => {
    if (r.ok || r.type === 'opaque') { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }   // fonts are kept after the first visit
    return r;
  })));
});
