/**
 * MediaPipe 手势识别。
 *
 * 设计前提：这一整块都是「锦上添花」。没有摄像头、用户拒绝授权、CDN 连不上，
 * 都只会让手势失效，绝不能影响 3D 场景的渲染 —— 旧版本把 `await initMediaPipe()`
 * 放在 init() 里且没有兜底，模型下载一失败就永远停在 loading 界面。
 */
import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';
import { CONFIG, STATE } from './config.js';
import { particleSystem } from './particle.js';
import { setStatus, setDebug } from './ui.js';

const WASM_PATH = './assets/vendor/mediapipe/wasm';
const MODEL_PATH = './assets/hand_landmarker.task';

const MODE_LABEL = {
    TREE: '握拳 · 聚成树',
    SCATTER: '张开 · 星云',
    FOCUS: '照片 · 放大',
};

// 连续出错多少帧才提示用户（偶发单帧失败不值得打扰）
const ERROR_LIMIT = 30;

let handLandmarker = null;
let video = null;
let lastVideoTime = -1;
let consecutiveErrors = 0;

/* ---------- 数字手势选图 ---------- */

// 同一个数字姿势要保持这么久才触发，防止手势切换途中的一闪而过误触
const NUMBER_HOLD_MS = 500;

let numberCandidate = 0;        // 正在计时的数字（0 = 没有候选）
let numberCandidateSince = 0;   // 候选开始保持的时间戳
let numberFired = false;        // 本次保持是否已经触发过（触发后要先松开才再次触发）

function resetNumberCandidate() {
    numberCandidate = 0;
    numberFired = false;
}


/**
 * 五指计数：四指看指尖是否高于对应 PIP 关节（图像坐标 y 向下，
 * tip.y < pip.y 算伸直）；拇指看指尖离小指指根的距离是否明显大于
 * 拇指第二节离小指指根的距离（伸直时指尖远离掌心）。
 * 返回 { four, total }：four 是四指伸直数，total 再加上拇指。
 */
function countFingers(lm) {
    const pairs = [[8, 6], [12, 10], [16, 14], [20, 18]];
    const four = pairs.filter(([tip, pip]) => lm[tip].y < lm[pip].y).length;
    const dTip = Math.hypot(lm[4].x - lm[17].x, lm[4].y - lm[17].y);
    const dIp = Math.hypot(lm[3].x - lm[17].x, lm[3].y - lm[17].y);
    return { four, total: four + (dTip > dIp * 1.08 ? 1 : 0) };
}

/**
 * 处理数字手势：保持满 NUMBER_HOLD_MS 才放大对应序号的照片。
 * 返回本次保持是否已经触发（已触发时调用方接管这一帧）。
 */
function handleNumberPose(count) {
    const now = performance.now();
    if (count !== numberCandidate) {
        numberCandidate = count;
        numberCandidateSince = now;
        numberFired = false;
    }

    const photos = particleSystem.filter((p) => p.type === 'PHOTO');
    const target = photos[count - 1];

    if (!numberFired && now - numberCandidateSince >= NUMBER_HOLD_MS) {
        numberFired = true;
        if (target) {
            STATE.mode = 'FOCUS';
            STATE.focusTarget = target.mesh;
        }
    }

    if (numberFired) {
        setStatus(target ? `第 ${count} 张照片` : `没有第 ${count} 张 · 一共 ${photos.length} 张`);
    } else {
        setStatus(`伸出 ${count} 指 · 保持一下`);
    }
    return numberFired;
}

/** @returns {Promise<boolean>} 手势是否成功启用 */
export async function initGestures() {
    video = document.getElementById('webcam');

    try {
        const vision = await FilesetResolver.forVisionTasks(WASM_PATH);
        const makeOptions = (delegate) => ({
            baseOptions: { modelAssetPath: MODEL_PATH, delegate },
            runningMode: 'VIDEO',
            numHands: 1,
        });
        try {
            handLandmarker = await HandLandmarker.createFromOptions(vision, makeOptions('GPU'));
        } catch (gpuErr) {
            console.warn('[tree] GPU 模式加载失败，改用 CPU 模式重试', gpuErr);
            handLandmarker = await HandLandmarker.createFromOptions(vision, makeOptions('CPU'));
        }
        setStatus('模型就绪，正在开启摄像头…');
    } catch (err) {
        console.warn('[tree] 手势模型加载失败，仅鼠标模式可用', err);
        disableWebcamUI('手势模型加载失败 · 鼠标仍可操作');
        return false;
    }

    if (!navigator.mediaDevices?.getUserMedia) {
        disableWebcamUI('此浏览器不支持摄像头 · 鼠标仍可操作');
        return false;
    }

    try {
        const stream = await navigator.mediaDevices.getUserMedia({
            video: { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 } },
        });
        video.srcObject = stream;
        video.addEventListener('loadeddata', predictWebcam, { once: true });
        const wrapper = document.getElementById('webcam-wrapper');
        if (wrapper) wrapper.style.display = '';
        setStatus('摄像头已开启，伸手试试');
        return true;
    } catch (err) {
        console.warn('[tree] 摄像头不可用', err);
        disableWebcamUI('摄像头不可用 · 鼠标仍可操作');
        return false;
    }
}

function disableWebcamUI(message) {
    const wrapper = document.getElementById('webcam-wrapper');
    if (wrapper) wrapper.style.display = 'none';
    setStatus(message);
}

function predictWebcam() {
    // rAF 必须排在最前：一旦 detectForVideo 抛错（video 尚未就绪、GPU 上下文
    // 丢失、ROI 异常），循环就再也排不上队，手势会在余下的整个会话里静默失效。
    requestAnimationFrame(predictWebcam);

    if (!handLandmarker || video.currentTime === lastVideoTime) return;
    lastVideoTime = video.currentTime;

    try {
        processGestures(handLandmarker.detectForVideo(video, performance.now()));
    } catch (err) {
        // 偶发一帧失败无所谓，下一帧再来；连续失败才值得提醒
        if (++consecutiveErrors === ERROR_LIMIT) {
            console.warn(`[tree] 手势识别连续 ${ERROR_LIMIT} 帧出错，已降级为鼠标操作`, err);
            setStatus('手势识别异常 · 鼠标仍可操作');
        }
        return;
    }

    consecutiveErrors = 0;
}

/**
 * 用「相对比例」而非绝对像素距离判定手势，
 * 这样手离摄像头远近不同也能稳定识别。
 */
function processGestures(result) {
    if (!result.landmarks?.length) {
        STATE.hand.detected = false;
        resetNumberCandidate();
        setStatus('未检测到手');
        setDebug('—');
        return;
    }

    const lm = result.landmarks[0];
    const wrist = lm[0];
    const middleMCP = lm[9];   // 中指指根

    // 以「手腕→中指指根」为基准长度，抵消远近带来的尺度差异。
    // 这道门槛必须在写 STATE.hand 之前：手太小说明人离得很远或识别不稳，
    // 此时的坐标抖得厉害，一旦写进去就会直接甩动 SCATTER 模式下的视角。
    const handSize = Math.hypot(middleMCP.x - wrist.x, middleMCP.y - wrist.y);
    if (handSize < CONFIG.gestures.minHandSize) {
        STATE.hand.detected = false;
        return;
    }

    STATE.hand.detected = true;

    // 取负号做镜像：预览画面用 CSS scaleX(-1) 翻转过（照镜子的直觉），
    // 而 MediaPipe 给的是未翻转的原始坐标。不翻的话，用户看着预览里手往右移，
    // 树却往反方向转 —— 画面和操作对不上。
    STATE.hand.x = -(middleMCP.x - 0.5) * 2;
    STATE.hand.y = (middleMCP.y - 0.5) * 2;

    const tips = [lm[8], lm[12], lm[16], lm[20]];
    const avgTipDist =
        tips.reduce((sum, t) => sum + Math.hypot(t.x - wrist.x, t.y - wrist.y), 0) / tips.length;

    const extensionRatio = avgTipDist / handSize;

    // 数字手势选图（2026-12-07 用户定版）：五指全数，伸几根就放大第几张，
    // 最多 5 张；捏合手势已去掉。四指一根都没伸直时不算数字，握拳时
    // 拇指翘不翘都不会误触。1–4 指命中即接管这一帧（否则平均伸展比会
    // 把它误判成张掌/握拳）；5 指就是张掌，先让它散开，保持满
    // NUMBER_HOLD_MS 才放大第 5 张。
    const { four, total } = countFingers(lm);
    const numberPose = four >= 1 ? total : 0;

    setDebug(
        `size ${handSize.toFixed(3)} · ext ${extensionRatio.toFixed(2)} · fingers ${total}`
    );

    const g = CONFIG.gestures;

    if (numberPose >= 1 && numberPose <= 4) {
        handleNumberPose(numberPose);
        return;
    }
    if (numberPose === 5) {
        if (handleNumberPose(5)) return;
        // 还没保持满：落到下面的张掌判定，这一帧先散开
    } else {
        resetNumberCandidate();
    }

    if (extensionRatio < g.fistExtensionRatio) {
        STATE.mode = 'TREE';
        STATE.focusTarget = null;
    } else if (extensionRatio > g.openExtensionRatio) {
        STATE.mode = 'SCATTER';
        STATE.focusTarget = null;
    }

    if (numberPose === 5 && STATE.mode === 'SCATTER') {
        setStatus('张开 · 星云（保持不动放大第 5 张）');
    } else {
        setStatus(MODE_LABEL[STATE.mode] ?? STATE.mode);
    }
}
