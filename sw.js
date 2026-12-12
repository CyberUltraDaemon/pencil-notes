// Offline support. Bump VERSION whenever any app file changes so iPads update.
const VERSION = 'pencil-notes-v4';
const CORE = [
  './', './index.html', './styles.css', './manifest.webmanifest',
  './app.js', './editor.js', './ink.js', './paper.js', './store.js', './pdfdocs.js',
  './pagerender.js', './exporter.js', './backup.js', './items.js', './shapes.js', './zoomwin.js',
  './ui.js', './audio.js', './study.js', './calc.js', './chem.js', './glossary.js',
  './icons/favicon.svg', './icons/icon-192.png', './icons/icon-512.png', './icons/maskable-512.png', './icons/apple-touch-icon.png',
  './lib/pdfjs/pdf.min.js', './lib/pdfjs/pdf.worker.min.js', './lib/pdf-lib/pdf-lib.esm.min.js',
];
const EXTRA = [
  './lib/pdfjs/cmaps.pack',
  './lib/pdfjs/wasm/openjpeg.wasm', './lib/pdfjs/wasm/openjpeg_nowasm_fallback.js',
  './lib/pdfjs/wasm/jbig2.wasm', './lib/pdfjs/wasm/jbig2_nowasm_fallback.js',
  ...[
    'FoxitDingbats.pfb', 'FoxitFixed.pfb', 'FoxitFixedBold.pfb', 'FoxitFixedBoldItalic.pfb', 'FoxitFixedItalic.pfb',
    'FoxitSerif.pfb', 'FoxitSerifBold.pfb', 'FoxitSerifBoldItalic.pfb', 'FoxitSerifItalic.pfb', 'FoxitSymbol.pfb',
    'LiberationSans-Bold.ttf', 'LiberationSans-BoldItalic.ttf', 'LiberationSans-Italic.ttf', 'LiberationSans-Regular.ttf',
  ].map((f) => './lib/pdfjs/standard_fonts/' + f),
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(VERSION);
    await cache.addAll(CORE);
    await Promise.all(EXTRA.map((u) => cache.add(u).catch(() => {})));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key !== VERSION && key.startsWith('pencil-notes')) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  event.respondWith((async () => {
    const cache = await caches.open(VERSION);
    if (req.mode === 'navigate') {
      const shell = await cache.match(new URL('index.html', self.registration.scope).href);
      if (shell) return shell;
    }
    const hit = await cache.match(req, { ignoreSearch: true });
    if (hit) return hit;
    const res = await fetch(req);
    if (res.ok && res.type === 'basic') cache.put(req, res.clone()).catch(() => {});
    return res;
  })());
});
