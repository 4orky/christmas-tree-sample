/**
 * 界面：加载遮罩、状态条、快捷键。
 *
 * 访客侧不提供任何改内容的控件（照片与文案在部署时写死），页面上只有
 * 「点这里开启手势」按钮（在 main.js 里接线）和一段使用说明，
 * 所以这里不再绑定上传 / 保存 / 帮助之类的按钮。
 */
import { STATE } from './config.js';
import { isDemoMode } from './demo.js';
import { particleSystem } from './particle.js';
import { setCustomPhotos } from './photos.js';

let statusEl = null;
let debugEl = null;

export function initUI() {
    statusEl = document.getElementById('status-info');
    debugEl = document.getElementById('debug-info');

    window.addEventListener('keydown', onKeyDown);
    initPhotoPicker();
}

/* ---------- 快捷键 ---------- */

function onKeyDown(e) {
    // 在输入框里打字时不触发快捷键
    if (e.target instanceof HTMLInputElement) return;
    // 放过一切组合键：Cmd/Ctrl+S 是「保存网页」，不该把树炸开；
    // Cmd+H 是 macOS 的隐藏窗口，Ctrl+D 是加书签，都不该被我们截胡。
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    // 演示模式接管了形态切换，按键掺和进来只会打架
    if (isDemoMode()) return;

    switch (e.key.toLowerCase()) {
        case 'h':
            // 隐藏全部 UI，方便截图 / 录屏当壁纸
            document.body.classList.toggle('ui-hidden-all');
            break;
        case 'd':
            // 手势调试数值默认藏起来，需要调阈值时按 D 打开
            document.body.classList.toggle('debug-visible');
            break;
        case 't':
            STATE.mode = 'TREE';
            STATE.focusTarget = null;
            break;
        case 's':
            STATE.mode = 'SCATTER';
            STATE.focusTarget = null;
            break;
    }
}

/* ---------- 状态显示 ---------- */

/** 面向用户的一行提示。 */
export function setStatus(text) {
    if (statusEl) statusEl.textContent = text;
}

/** 手势原始数值，只有按过 D 才可见。 */
export function setDebug(text) {
    if (debugEl) debugEl.textContent = text;
}

export function hideLoader() {
    const loader = document.getElementById('loader');
    if (!loader) return;
    loader.style.opacity = '0';
    setTimeout(() => loader.remove(), 800);
}

/* ---------- 看照片按钮（2026-12-07 用户加的）：不用手势也能选照片看 ---------- */

/**
 * 左上角「看照片」按钮：点开后按序号列出照片（最多 5 张，和数字手势同口径），
 * 点序号就把那张放大到镜头前（与手势选图共用 FOCUS 机制），
 * 点「看全景」回到圣诞树。照片是异步加载的，所以每次打开面板时现数一遍。
 */
function initPhotoPicker() {
    const style = document.createElement('style');
    style.textContent = [
        '#photo-btn { position: fixed; top: 14px; left: 14px; z-index: 90; padding: 6px 14px; border-radius: 999px; border: 1px solid rgba(255,215,130,0.55); background: rgba(5,13,26,0.55); color: #ffe9b0; font-size: 13px; cursor: pointer; }',
        '#photo-panel { position: fixed; top: 52px; left: 14px; z-index: 90; display: flex; align-items: center; gap: 8px; padding: 8px 12px; border-radius: 999px; border: 1px solid rgba(255,215,130,0.55); background: rgba(5,13,26,0.78); color: #ffe9b0; font-size: 13px; }',
        '#photo-panel[hidden] { display: none; }',
        '#photo-panel .photo-num { width: 30px; height: 30px; border-radius: 50%; border: 1px solid rgba(255,215,130,0.55); background: transparent; color: #ffe9b0; font-size: 13px; cursor: pointer; padding: 0; }',
        '#photo-panel .photo-num.active { background: rgba(255,215,130,0.85); color: #231a04; }',
        '#photo-panel .photo-all { padding: 5px 12px; border-radius: 999px; border: 1px solid rgba(255,215,130,0.55); background: transparent; color: #ffe9b0; font-size: 13px; cursor: pointer; }',
        '#photo-panel { flex-wrap: wrap; max-width: 78vw; }',
        '#photo-panel .photo-upload { padding: 5px 12px; border-radius: 999px; border: 1px solid rgba(255,215,130,0.85); background: rgba(255,215,130,0.16); color: #ffe9b0; font-size: 13px; cursor: pointer; }',
        '#photo-panel .photo-upload[disabled] { opacity: 0.5; cursor: default; }',
    ].join('\n');
    document.head.appendChild(style);

    const btn = document.createElement('button');
    btn.id = 'photo-btn';
    btn.type = 'button';
    btn.textContent = '我的照片';
    document.body.appendChild(btn);

    const panel = document.createElement('div');
    panel.id = 'photo-panel';
    panel.hidden = true;
    document.body.appendChild(panel);

    let activeNum = 0;

    const fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.accept = 'image/*';
    fileInput.multiple = true;
    fileInput.style.display = 'none';
    document.body.appendChild(fileInput);

    fileInput.addEventListener('change', async () => {
        const files = Array.from(fileInput.files || []);
        fileInput.value = '';
        if (!files.length) return;
        const uploadBtn = panel.querySelector('.photo-upload');
        if (uploadBtn) uploadBtn.disabled = true;
        setStatus('正在把你的照片放进树…');
        const n = await setCustomPhotos(files);
        if (n > 0) {
            activeNum = 0;
            STATE.mode = 'TREE';
            STATE.focusTarget = null;
            setStatus(`已放进 ${n} 张你的照片`);
        } else {
            setStatus('这几张没读出来，换 JPG / PNG 再试');
        }
        renderPanel();
    });

    function renderPanel() {
        panel.innerHTML = '';
        const upload = document.createElement('button');
        upload.type = 'button';
        upload.className = 'photo-upload';
        upload.textContent = '＋ 选照片放进树（最多 5 张）';
        upload.addEventListener('click', () => fileInput.click());
        panel.appendChild(upload);
        const photos = particleSystem.filter((p) => p.type === 'PHOTO').slice(0, 5);
        if (!photos.length) {
            const hint = document.createElement('span');
            hint.textContent = '照片加载中…';
            panel.appendChild(hint);
            return;
        }
        photos.forEach((photo, i) => {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'photo-num' + (activeNum === i + 1 ? ' active' : '');
            b.textContent = String(i + 1);
            b.addEventListener('click', () => {
                activeNum = i + 1;
                STATE.mode = 'FOCUS';
                STATE.focusTarget = photo.mesh;
                setStatus(`第 ${i + 1} 张照片`);
                renderPanel();
            });
            panel.appendChild(b);
        });
        const all = document.createElement('button');
        all.type = 'button';
        all.className = 'photo-all';
        all.textContent = '看全景';
        all.addEventListener('click', () => {
            activeNum = 0;
            STATE.mode = 'TREE';
            STATE.focusTarget = null;
            setStatus('握拳 · 聚成树');
            renderPanel();
        });
        panel.appendChild(all);
    }

    btn.addEventListener('click', () => {
        panel.hidden = !panel.hidden;
        if (!panel.hidden) renderPanel();
    });
}
