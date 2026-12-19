/* 科探 PWA Service Worker：
 * - 缓存界面外壳（HTML / CSS / JS / 图标 / 清单），断网时也能打开界面；
 * - /api/ 与 /uploads/ 始终走网络（由本机后台处理），不做缓存；
 * - 静态资源用“网络优先、失败读缓存”，保证本机后台运行时总是拿到最新文件。
 */
const CACHE_NAME = 'ketan-shell-v1';
const PRECACHE = [
  '/',
  '/manifest.webmanifest',
  '/static/css/styles.css',
  '/static/js/utils.js',
  '/static/js/api.js',
  '/static/js/widgets.js',
  '/static/js/questions.js',
  '/static/js/teacher.js',
  '/static/js/app.js',
  '/static/icons/icon-192.png',
  '/static/icons/icon-512.png',
  '/static/icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE))
      .catch(() => undefined)
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/uploads/')) return;
  event.respondWith(networkFirst(req));
});

async function networkFirst(req) {
  try {
    const res = await fetch(req);
    if (res && res.ok) {
      const cache = await caches.open(CACHE_NAME);
      cache.put(req, res.clone());
    }
    return res;
  } catch (err) {
    const cached = await caches.match(req);
    if (cached) return cached;
    if (req.mode === 'navigate') {
      const shell = await caches.match('/');
      if (shell) return shell;
    }
    throw err;
  }
}
