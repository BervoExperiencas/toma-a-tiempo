/* Al publicar cambios, sube el número de CACHE y el ?v= de index.html y privacidad/.
   Guarda los archivos de la app para que abra sin internet. No guarda datos personales. */
const CACHE = 'toma-a-tiempo-v6';
const FILES = ['./', 'styles.css', 'config.js', 'app.js', 'manifest.webmanifest', 'privacidad/',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith('toma-a-tiempo-') && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Primero la red, para tener siempre la última versión; sin conexión, la copia guardada.
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || !url.href.startsWith(self.registration.scope)) return;
  e.respondWith(fetch(e.request).then((res) => {
    if (res.ok && !res.redirected) { const copy = res.clone(); e.waitUntil(caches.open(CACHE).then((c) => c.put(e.request, copy))); }
    return res;
  }).catch(async () => (await caches.match(e.request, { ignoreSearch: true })) ||
    (e.request.mode === 'navigate' ? caches.match('./') : Response.error())));
});
