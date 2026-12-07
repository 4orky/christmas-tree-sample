/**
 * 后台预下载手势资源（wasm + 模型），并把进度显示在开始按钮上。
 * 下载走 fetch 流式读取统计字节数；文件同时被 Service Worker 存入
 * Cache Storage，下次打开直接读本机。预下载失败不影响任何功能，
 * 点按钮时 initGestures 会自己再正常加载一遍。
 */
const CACHE = 'gesture-assets-v2';

// 浏览器是否支持 WebAssembly SIMD（MediaPipe 运行时二选一，只预下载用得上的那个）
function supportsSimd() {
    try {
        return WebAssembly.validate(new Uint8Array([
            0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 26, 11,
        ]));
    } catch {
        return false;
    }
}

export async function warmGestures(buttonId) {
    // 省流模式 / 2G 网络不预下载，别和页面抢带宽；点按钮时照常加载
    const conn = navigator.connection;
    if (conn && (conn.saveData || /2g/.test(conn.effectiveType || ''))) return;
    const btn = document.getElementById(buttonId);
    const wasmBase = './assets/vendor/mediapipe/wasm/';
    const wasmFile = supportsSimd() ? 'vision_wasm_internal.wasm' : 'vision_wasm_nosimd_internal.wasm';
    const wasmJs = supportsSimd() ? 'vision_wasm_internal.js' : 'vision_wasm_nosimd_internal.js';
    const files = [wasmBase + wasmJs, wasmBase + wasmFile, './assets/hand_landmarker.task'];

    let cache = null;
    try {
        cache = await caches.open(CACHE);
    } catch {
        cache = null; // 不支持 Cache Storage 就只暖 HTTP 缓存
    }

    // 先量总大小（用 HEAD 拿 content-length；拿不到就只显示已下载 MB）
    let total = 0;
    const sizes = [];
    for (const f of files) {
        try {
            const h = await fetch(f, { method: 'HEAD' });
            const len = Number(h.headers.get('content-length') || 0);
            sizes.push(len);
            total += len;
        } catch {
            sizes.push(0);
        }
    }

    const originalText = btn ? btn.textContent : '';
    let loaded = 0;
    const render = () => {
        if (!btn || btn.disabled) return;
        if (total > 0) {
            btn.textContent = `手势准备中 ${Math.min(99, Math.floor((loaded / total) * 100))}%`;
        } else {
            btn.textContent = `手势准备中 ${(loaded / 1048576).toFixed(1)}MB`;
        }
    };

    try {
        for (let i = 0; i < files.length; i++) {
            const f = files[i];
            if (cache && (await cache.match(f, { ignoreSearch: true }))) {
                loaded += sizes[i] || 0;
                render();
                continue;
            }
            const res = await fetch(f);
            if (!res.ok || !res.body) throw new Error(`fetch ${f} -> ${res.status}`);
            const buf = await readAll(res, (n) => {
                loaded += n;
                render();
            });
            if (cache) {
                await cache.put(f, new Response(buf, { headers: { 'content-type': res.headers.get('content-type') || 'application/octet-stream' } }));
            }
        }
        if (btn && !btn.disabled) btn.textContent = originalText;
    } catch (err) {
        console.info('[tree] 手势预下载未完成，点按钮时将正常加载', err);
        if (btn && !btn.disabled) btn.textContent = originalText;
    }
}

async function readAll(res, onChunk) {
    const reader = res.body.getReader();
    const chunks = [];
    let size = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        size += value.byteLength;
        onChunk(value.byteLength);
    }
    const buf = new Uint8Array(size);
    let off = 0;
    for (const c of chunks) {
        buf.set(c, off);
        off += c.byteLength;
    }
    return buf.buffer;
}
