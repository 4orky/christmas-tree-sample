// 手势资源本地缓存：第一次打开时在后台把模型/wasm 存进 Cache Storage，
// 之后每次打开都从本机直接读，不再走网络。缓存名带版本号，换模型时改版本号即可失效旧缓存。
const CACHE = 'gesture-assets-v1';
const ASSETS = [
    './assets/vendor/mediapipe/vision_bundle.mjs',
    './assets/vendor/mediapipe/wasm/vision_wasm_internal.js',
    './assets/vendor/mediapipe/wasm/vision_wasm_internal.wasm',
    './assets/vendor/mediapipe/wasm/vision_wasm_nosimd_internal.js',
    './assets/vendor/mediapipe/wasm/vision_wasm_nosimd_internal.wasm',
    './assets/hand_landmarker.task',
];

self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(CACHE)
            .then((cache) => cache.addAll(ASSETS))
            .then(() => self.skipWaiting())
            .catch(() => self.skipWaiting())
    );
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys()
            .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
            .then(() => self.clients.claim())
    );
});

self.addEventListener('fetch', (event) => {
    const url = new URL(event.request.url);
    const hit = ASSETS.some((a) => url.pathname.endsWith(a.replace('./', '/')));
    if (!hit) return;
    event.respondWith(
        caches.match(event.request, { ignoreSearch: true })
            .then((cached) => cached || fetch(event.request))
    );
});
