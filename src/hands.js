import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';
import { clamp, damp, smoothstep } from './utils.js';

// ---------------- OK 手势阈值（想更松/更严就改这里） ----------------
const OK_PINCH_MAX = 0.46;        // 拇指食指距离 / 手掌尺度，越小越严格
const OK_STRAIGHT = [1.45, 1.45, 1.35, 1.20];  // 伸直的倍数阈值（食/中/无名/小指）
const OK_FRAMES = 2;              // 连续多少帧才确认
const OK_RELEASE_PINCH = 0.62;    // 松开判定（回差）

// 21 个关键点的骨骼连线
const CONNECTIONS = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];

const MODEL_PATH = './assets/models/hand_landmarker.task';

// 把 MediaPipe 的 C++ 报错翻译成人话
export function friendlyGestureError(err) {
  const msg = String((err && err.message) || err || '');
  if (/NotAllowedError|Permission denied|Permission/i.test(msg)) return '摄像头权限被拒绝，请在地址栏的权限图标里允许摄像头';
  if (/NotFoundError|DevicesNotFound|Requested device not found/i.test(msg)) return '没有检测到摄像头设备';
  if (/NotReadableError|TrackStartError|Could not start/i.test(msg)) return '摄像头被其它程序占用，先关掉会议/直播软件再试';
  if (/没有画面|6 秒超时/i.test(msg)) return '摄像头没有画面输出，检查是否被占用或换成外接摄像头';
  if (/GRAPH|graph|model_asset|subgraph|validated_graph|calculator/i.test(msg)) return '手势模型加载失败（模型文件损坏），请重新下载 assets/models/hand_landmarker.task';
  if (/wasm|WebAssembly|Failed to fetch|fetch/i.test(msg)) return '手势引擎资源加载失败，请确认 vendor/mediapipe/wasm 下的文件完整';
  return '手势初始化失败：' + msg.slice(0, 80);
}

// 预读模型并校验（.task 是 zip 包，必须以 PK 开头）
async function loadModelBuffer(onStatus) {
  onStatus && onStatus('读取手势模型…');
  const res = await fetch(MODEL_PATH, { cache: 'no-cache' });
  if (!res.ok) throw new Error('模型文件读取失败 HTTP ' + res.status);
  const buf = new Uint8Array(await res.arrayBuffer());
  // .task 是 zip 包；个别下载源会在头部多几个填充字节，所以在前 16 字节内找 PK 签名
  let zipSigAt = -1;
  for (let i = 0; i < Math.min(16, buf.length - 1); i++) {
    if (buf[i] === 0x50 && buf[i + 1] === 0x4b) { zipSigAt = i; break; }
  }
  if (buf.length < 100000) {
    throw new Error('手势模型没有下载完整（只有 ' + buf.length + ' 字节，应约 7.8MB）');
  }
  if (zipSigAt < 0) {
    throw new Error('手势模型不是有效的 .task 包（缺少 zip 头），请重新下载 assets/models/hand_landmarker.task');
  }
  return buf;
}

export class HandTracker {
  constructor(opts = {}) {
    this.video = opts.video;
    this.canvas = opts.canvas;
    this.ctx = this.canvas ? this.canvas.getContext('2d') : null;
    // 摄像头预览美颜：on=开关，strength=0..1
    this.beauty = { on: true, strength: 0.55 };
    this.onStatus = opts.onStatus || (() => {});
    this.running = false;
    this.ready = false;
    this.lastTime = -1;
    this.result = null;
    this.drawSkeleton = true;

    // 推理节流 + 降采样：手势不需要 60fps，把渲染帧率留给圣诞树
    this.detectCanvas = document.createElement('canvas');
    this.detectCanvas.width = 480;
    this.detectCanvas.height = 360;
    this.detectCtx = this.detectCanvas.getContext('2d', { willReadFrequently: true });
    this.minInterval = 1000 / 24;
    this.lastDetectAt = 0;
  }

  async start() {
    if (this.running) return;
    this.onStatus('初始化手势模型…');

    const vision = await FilesetResolver.forVisionTasks('./vendor/mediapipe/wasm');
    const modelBuffer = await loadModelBuffer(this.onStatus);

    const create = (delegate) => HandLandmarker.createFromOptions(vision, {
      baseOptions: { modelAssetBuffer: modelBuffer, delegate },
      runningMode: 'VIDEO',
      numHands: 2,
      minHandDetectionConfidence: 0.5,
      minHandPresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
    });

    // GPU 偶尔在部分显卡/驱动上初始化失败，失败就干净地回退到 CPU
    try {
      this.landmarker = await create('GPU');
    } catch (e) {
      console.warn('[gesture] GPU delegate 失败，回退 CPU:', e);
      const badge = this.onStatus;
      badge && badge('GPU 不可用，切换到 CPU 模式…');
      this.landmarker = await create('CPU');
    }
    this.ready = true;
    this.onStatus('请求摄像头权限…');
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' },
      audio: false,
    });
    this.stream = stream;
    this.video.srcObject = stream;

    // 摄像头可能迟迟没有画面（被占用/驱动异常），不能让 UI 一直卡在"请求权限"
    await Promise.race([
      this.video.play(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('摄像头没有画面输出（6 秒超时）')), 6000)),
    ]);
    if (this.video.videoWidth === 0) {
      await new Promise((r) => setTimeout(r, 400));
    }
    this.running = true;
    this.onStatus('手势已就绪');
  }

  dispose() {
    try { this.landmarker && this.landmarker.close(); } catch (e) { /* ignore */ }
    this.landmarker = null;
    this.ready = false;
    this.result = null;
  }

  stop() {
    this.running = false;
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    if (this.video) this.video.srcObject = null;
  }

  detect(now) {
    if (!this.running || !this.ready) return null;
    const v = this.video;
    if (v.readyState < 2 || v.videoWidth === 0) return null;
    if (now - this.lastDetectAt < this.minInterval) return this.result;
    if (v.currentTime === this.lastTime) return this.result;
    this.lastTime = v.currentTime;
    this.lastDetectAt = now;
    try {
      // 缩到 480x360 再送入推理：模型输入本来就只有 224，缩图省掉大量纹理上传
      this.detectCtx.drawImage(v, 0, 0, this.detectCanvas.width, this.detectCanvas.height);
      this.result = this.landmarker.detectForVideo(this.detectCanvas, now);
    } catch (e) {
      /* 偶发帧错误忽略 */
    }
    return this.result;
  }

  // ============ 摄像头预览 ============
  // beauty: { on, strength } —— 原画质 + 磨皮/提亮/轻饱和度
  _ensureBeauty() {
    if (this._blurCanvas) return;
    this._blurCanvas = document.createElement('canvas');
    this._blurCanvas.width = 128;
    this._blurCanvas.height = 96;
    this._blurCtx = this._blurCanvas.getContext('2d');

    this._maskCanvas = document.createElement('canvas');
    this._maskCanvas.width = 80;
    this._maskCanvas.height = 60;
    this._maskCtx = this._maskCanvas.getContext('2d');

    this._layerCanvas = document.createElement('canvas');
    this._layerCanvas.width = this.canvas.width;
    this._layerCanvas.height = this.canvas.height;
    this._layerCtx = this._layerCanvas.getContext('2d');
  }

  // 肤色蒙版：低分辨率上按颜色规则算 alpha，再放大时自然被平滑
  _skinMask(video) {
    const mw = this._maskCanvas.width, mh = this._maskCanvas.height;
    this._maskCtx.drawImage(video, 0, 0, mw, mh);
    const img = this._maskCtx.getImageData(0, 0, mw, mh);
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i], g = d[i + 1], b = d[i + 2];
      const rb = r - b;
      const v = Math.max(r, g, b);
      let a = 0;
      if (rb > 10 && r > 55 && g > 28) {
        a = Math.min(1, (rb - 10) / 42) * Math.min(1, (v - 55) / 55);
      }
      const val = Math.round(a * 255);
      d[i] = val; d[i + 1] = val; d[i + 2] = val; d[i + 3] = 255;
    }
    this._maskCtx.putImageData(img, 0, 0);
    return this._maskCanvas;
  }

  _drawPreview(ctx, w, h) {
    const v = this.video;
    if (!v || v.readyState < 2) return;
    const b = this.beauty || { on: true, strength: 0.55 };
    this._ensureBeauty();

    const k = b.on ? Math.max(0, Math.min(1, b.strength)) : 0;

    ctx.save();
    ctx.translate(w, 0);
    ctx.scale(-1, 1);

    if (k <= 0.001) {
      // 原相机：不做任何处理，直接满不透明画出来
      try { ctx.drawImage(v, 0, 0, w, h); } catch (e) { /* ignore */ }
      ctx.restore();
      return;
    }

    // 1) 底图：提亮 + 对比 + 饱和（轻度美颜）
    const bright = 1 + 0.10 * k;
    const contrast = 1 + 0.08 * k;
    const sat = 1 + 0.14 * k;
    ctx.filter = `brightness(${bright.toFixed(3)}) contrast(${contrast.toFixed(3)}) saturate(${sat.toFixed(3)})`;
    try { ctx.drawImage(v, 0, 0, w, h); } catch (e) { /* ignore */ }
    ctx.filter = 'none';

    // 2) 磨皮层：模糊过的画面，只保留肤色区域，再叠回底图
    const bw = this._blurCanvas.width, bh = this._blurCanvas.height;
    this._blurCtx.filter = `blur(2.2px) brightness(${(1 + 0.12 * k).toFixed(3)}) saturate(0.96)`;
    this._blurCtx.drawImage(v, 0, 0, bw, bh);
    this._blurCtx.filter = 'none';

    const lc = this._layerCtx;
    lc.setTransform(1, 0, 0, 1, 0, 0);
    lc.clearRect(0, 0, this._layerCanvas.width, this._layerCanvas.height);
    lc.imageSmoothingEnabled = true;
    lc.imageSmoothingQuality = 'high';
    lc.drawImage(this._blurCanvas, 0, 0, this._layerCanvas.width, this._layerCanvas.height);

    // 用肤色蒙版裁掉背景（放大时自动羽化）
    lc.globalCompositeOperation = 'destination-in';
    lc.filter = 'blur(3px)';
    lc.drawImage(this._skinMask(v), 0, 0, this._layerCanvas.width, this._layerCanvas.height);
    lc.filter = 'none';
    lc.globalCompositeOperation = 'source-over';

    ctx.globalAlpha = 0.35 + 0.5 * k;      // 磨皮强度
    ctx.drawImage(this._layerCanvas, 0, 0, w, h);
    ctx.globalAlpha = 1;

    // 3) 柔光：高光泛一点，皮肤更透
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = 0.10 * k;
    this._blurCtx.filter = 'blur(6px) brightness(1.25)';
    this._blurCtx.drawImage(v, 0, 0, bw, bh);
    this._blurCtx.filter = 'none';
    ctx.drawImage(this._blurCanvas, 0, 0, w, h);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';

    ctx.restore();
  }

  draw(overrideHands) {
    const ctx = this.ctx;
    if (!ctx || !this.canvas) return;
    const w = this.canvas.width, h = this.canvas.height;
    ctx.clearRect(0, 0, w, h);

    if (!overrideHands && !this.running) return;

    if (!overrideHands) {
      this._drawPreview(ctx, w, h);
    }

    const hands = overrideHands || (this.result && this.result.landmarks) || [];
    for (const lm of hands) {
      // 骨骼
      ctx.strokeStyle = 'rgba(160,235,255,0.85)';
      ctx.lineWidth = 2;
      for (const [a, b] of CONNECTIONS) {
        ctx.beginPath();
        ctx.moveTo((1 - lm[a].x) * w, lm[a].y * h);
        ctx.lineTo((1 - lm[b].x) * w, lm[b].y * h);
        ctx.stroke();
      }
      // 关节点
      for (let i = 0; i < lm.length; i++) {
        const isTip = i === 4 || i === 8 || i === 12 || i === 16 || i === 20;
        ctx.beginPath();
        ctx.arc((1 - lm[i].x) * w, lm[i].y * h, isTip ? 4.2 : 2.6, 0, Math.PI * 2);
        ctx.fillStyle = isTip ? 'rgba(255,255,255,1)' : 'rgba(140,220,255,0.9)';
        ctx.fill();
      }
    }
  }
}

// 把关键点翻译成“手势意图”
export class GestureEngine {
  constructor() {
    this.out = {
      expand: 0,
      suck: 0,
      grab: 0,
      open: 0,
      pinch: 0,
      fist: 0,
      spinVel: 0,
      zoom: 0,
      wind: 0,
      hasHand: false,
      label: '等待手势…',
      icon: '🖐',
    };
    this.prevPalm = null;
    this.smooth = { expand: 0, suck: 0, grab: 0, open: 0, pinch: 0, fist: 0, wind: 0 };
    this.rotSens = 1.2;       // 旋转灵敏度：越大，手轻轻一动树转得越快
    this._pose = null;        // 当前稳定姿势
    this._poseCandidate = null;
    this._poseSince = 0;
    this.onPose = null;       // 姿势切换回调（1/2/3/4 指、握拳）
    this.onHandLost = null;   // 手离开画面
    this.onOkStart = null;    // 👌 捏出 OK（拇指食指相扣 + 其余三指展开）
    this.onOkEnd = null;      // 松开 OK
    this.allowWritingPose = false;  // 单指写字手势开关（默认关）
    this._ok = false;
    this._okFrames = 0;
    this._okRelease = 0;
    this._wasPinch = false;
    this._wasOpen = false;
    this._wasIndex = false;
    // 回调：捏合 / 张开变化 / 单指变化
    this.onPinch = null;
    this.onOpenChange = null;
    this.onIndexOnly = null;
    this.onExplode = null;
  }

  static metrics(hand) {
    const lm = hand;
    const dist = (a, b) => Math.hypot(
      (lm[a].x - lm[b].x), (lm[a].y - lm[b].y), (lm[a].z - lm[b].z) * 0.6,
    );
    const palmIdx = [0, 5, 9, 13, 17];
    let px = 0, py = 0, pz = 0;
    for (const i of palmIdx) { px += lm[i].x; py += lm[i].y; pz += lm[i].z; }
    px /= 5; py /= 5; pz /= 5;

    const handScale = Math.max(dist(0, 9), 1e-4);
    const pinchRaw = dist(4, 8) / handScale;

    // 食指 / 中指 / 无名指 / 小指是否伸直：指尖离手腕比中间关节更远
    const pairs = [[8, 6], [12, 10], [16, 14], [20, 18]];
    const fingers = pairs.map(([tip, pip]) => dist(0, tip) > dist(0, pip) * 1.12);
    // “三指伸直”判据，专门给 OK 手势用（阈值见文件顶部常量）
    const straight = [[8, 5, OK_STRAIGHT[0]], [12, 9, OK_STRAIGHT[1]],
      [16, 13, OK_STRAIGHT[2]], [20, 17, OK_STRAIGHT[3]]]
      .map(([tip, mcp, k]) => dist(0, tip) > dist(0, mcp) * k);
    // 拇指是否张开（OK 手势里拇指要立起来去碰食指）
    const thumbOpen = dist(0, 4) > dist(0, 2) * 1.05 && dist(4, 5) > handScale * 0.55;
    // 拇指是否"舒展"：指尖离食指根够远（🤟 用）
    const thumbOut = dist(4, 5) > handScale * 0.85;
    const extended = fingers.filter(Boolean).length;
    const indexOnly = fingers[0] && !fingers[1] && !fingers[2] && !fingers[3];

    return {
      palm: { x: 1 - px, y: py, z: pz },   // x 镜像，符合"照镜子"的直觉
      scale: handScale,
      pinchRaw,
      extended,
      openness: extended / 4,
      fingers,
      straight,
      thumbOpen,
      thumbOut,
      indexOnly,
    };
  }

  update(result, dt) {
    const hands = (result && result.landmarks) || [];
    const o = this.out;
    const s = this.smooth;

    let tPinch = 0, tOpen = 0, tFist = 0, tSuck = 0, indexOnly = false;
    let spinVel = 0, wind = 0, zoom = 0;
    let twoHand = false, spanRaw = 0;

    if (hands.length > 0) {
      o.hasHand = true;
      const m = GestureEngine.metrics(hands[0]);

      tPinch = 1 - smoothstep(0.26, 0.52, m.pinchRaw);      // 越接近 0 越像捏合
      tOpen = smoothstep(0.55, 0.999, m.openness);
      tFist = m.extended === 0 ? 1 : 0;
      indexOnly = !!m.indexOnly && tPinch < 0.5;
      // 握拳不再做"收紧"效果（收起来的树不好看），保留字段但恒为 0
      tSuck = 0;

      // 手掌横向移动 → 转动
      if (this.prevPalm) {
        const dx = m.palm.x - this.prevPalm.x;
        // 手掌横向位移 → 角速度。基数给大，手轻轻一动就能带起来
        spinVel = clamp(-dx * 60 * this.rotSens, -4.5, 4.5);
        wind = clamp(spinVel * 0.05, -1, 1);
      }
      this.prevPalm = m.palm;

      // ---------- 双手：用"两掌间距"直接映射镜头远近 ----------
      // 0 = 两只手并在一起（镜头拉远、树变小），1 = 张到最开（镜头拉近、树变大）
      if (hands.length > 1) {
        const m2 = GestureEngine.metrics(hands[1]);
        const d = Math.hypot(m.palm.x - m2.palm.x, (m.palm.y - m2.palm.y) * 1.3);
        twoHand = true;
        spanRaw = clamp((d - 0.08) / (0.62 - 0.08), 0, 1);
      }

      // ---------- 👌 OK 手势：拇指食指相扣 + 其余三指展开 ----------
      // 旧逻辑只看"拇指食指距离"，握拳时指尖也会靠在一起 → 误判。加上三指展开才算数。
      const [fI, fM, fR, fP] = m.fingers;
      // 必须：拇指食指相扣 + 中指/无名指/小指三指伸直（三指都伸才不是握拳/半握）
      const okRaw = !twoHand
        && m.pinchRaw < OK_PINCH_MAX
        && m.straight[1] && m.straight[2] && m.straight[3];

      if (okRaw) { this._okFrames++; this._okRelease = 0; }
      else { this._okFrames = 0; this._okRelease++; }

      if (!this._ok && this._okFrames >= OK_FRAMES) {
        this._ok = true;
        this.onOkStart && this.onOkStart();
      } else if (this._ok && (m.pinchRaw > OK_RELEASE_PINCH || !m.straight[1] || this._okRelease >= 3)) {
        this._ok = false;
        this.onOkEnd && this.onOkEnd();
      }
      o.ok = this._ok ? 1 : 0;
      o.pinchRaw = m.pinchRaw;
      o.straightCount = (m.straight[1] ? 1 : 0) + (m.straight[2] ? 1 : 0) + (m.straight[3] ? 1 : 0);

      // ---------- 姿势判定：手指数量 → 粒子形态 ----------
      let pose = null;
      if (twoHand) pose = null;          // 双手只用来缩放，不参与形态切换
      else if (this._ok) pose = 'ok';
      // 🤟 烟花：食指 + 小指伸直、中指/无名指收、拇指舒展（"我爱你"手势）
      else if (fI && !fM && !fR && fP && m.thumbOut) pose = 'love';
      else if (fI && !fM && !fR && !fP) pose = this.allowWritingPose ? 'one' : null;   // ☝️ 写字（可关）
      else if (fI && fM && !fR && !fP) pose = 'two';      // ✌️ 爱心
      else if (fI && fM && fR && !fP) pose = 'three';     // 三指 花环
      else if (fI && fM && fR && fP) pose = 'four';       // 🖐 星光云
      else if (!fI && !fM && !fR && !fP) pose = 'fist';   // ✊ 圣诞树

      const now = performance.now();
      if (pose !== this._poseCandidate) { this._poseCandidate = pose; this._poseSince = now; }
      // 稳定 320ms 才算数，避免摆手/过渡过程里乱切形态
      if (pose && pose !== this._pose && now - this._poseSince > 320) {
        this._pose = pose;
        this.onPose && this.onPose(pose);
      }
      if (!pose && this._pose && now - this._poseSince > 320) {
        // 手势松掉（变成"看不出姿势"）
        this._pose = null;
      }

      // HUD 文案
      if (twoHand) { o.icon = '🙌'; o.label = '双手 · 拉开放大 / 合拢缩小'; }
      else if (pose === 'ok') { o.icon = '👌'; o.label = 'OK · 按住看照片，松开返回'; }
      else if (pose === 'one') { o.icon = '☝️'; o.label = '单指 · 写字模式'; }
      else if (pose === 'two') { o.icon = '✌️'; o.label = '双指 · 爱心'; }
      else if (pose === 'three') { o.icon = '💫'; o.label = '三指 · 圣诞花环'; }
      else if (pose === 'love') { o.icon = '🤟'; o.label = '🤟 放烟花！'; }
      else if (pose === 'four') { o.icon = '🖐'; o.label = '张开 · 星光云'; }
      else if (pose === 'fist') { o.icon = '✊'; o.label = '握拳 · 圣诞树'; }
      else { o.icon = '👋'; o.label = '移动手掌 · 转动圣诞树'; }

      // ------- 边沿触发 -------
      if (tPinch > 0.62 && !this._wasPinch) {
        this._wasPinch = true;
        this.onPinch && this.onPinch();
      }
      if (tPinch < 0.34) this._wasPinch = false;

      const openNow = tOpen > 0.62;
      if (openNow !== this._wasOpen) {
        this._wasOpen = openNow;
        this.onOpenChange && this.onOpenChange(openNow);
      }

      const idxNow = indexOnly;
      if (idxNow !== this._wasIndex) {
        this._wasIndex = idxNow;
        this.onIndexOnly && this.onIndexOnly(idxNow);
      }
    } else {
      o.hasHand = false;
      this.prevPalm = null;
      o.icon = '🖐';
      o.label = '未检测到手 · 把手放进画面里';
      o.pinchRaw = 0;
      o.straightCount = 0;
      this._wasPinch = false;
      this._poseCandidate = null;
      if (this._ok) { this._ok = false; this._okFrames = 0; this.onOkEnd && this.onOkEnd(); }
      if (this._pose !== null) { this._pose = null; this.onHandLost && this.onHandLost(); }
      if (this._wasOpen) { this._wasOpen = false; this.onOpenChange && this.onOpenChange(false); }
      if (this._wasIndex) { this._wasIndex = false; this.onIndexOnly && this.onIndexOnly(false); }
    }

    const k = 1;
    s.expand = damp(s.expand, 0, 8 * k, dt);
    s.suck = damp(s.suck, tSuck, 8 * k, dt);
    s.grab = damp(s.grab, tPinch, 12 * k, dt);
    s.open = damp(s.open, tOpen, 10 * k, dt);
    s.pinch = damp(s.pinch, tPinch, 12 * k, dt);
    s.fist = damp(s.fist, tFist, 10 * k, dt);
    s.wind = damp(s.wind, wind, 6 * k, dt);
    s.span = damp(s.span || 0, twoHand ? spanRaw : 0, 10, dt);

    o.expand = s.expand;
    o.suck = s.suck;
    o.grab = s.grab;
    o.open = s.open;
    o.pinch = s.pinch;
    o.fist = s.fist;
    o.wind = s.wind;
    o.spinVel = spinVel;
    o.zoom = 0;                     // 旧字段，保留兼容
    o.twoHand = twoHand;
    o.span = s.span;
    o.spanRaw = spanRaw;
    o.indexOnly = indexOnly;
    return o;
  }

  // 旋转灵敏度（手轻轻动 → 转多快）
  setRotationSensitivity(v) { this.rotSens = Math.max(0.2, Math.min(4, v)); }

  // 兼容旧调用
  setSensitivity(v) { this.setRotationSensitivity(v); }

  reset() {
    // 断开车势源时也要正常"松开 OK"，否则看图弹层会一直挂着
    if (this._ok) { this._ok = false; this.onOkEnd && this.onOkEnd(); }
    // 断开时等价于"手离开画面"，交给上层恢复默认状态
    const hadPose = this._pose !== null;
    for (const k of Object.keys(this.smooth)) this.smooth[k] = 0;
    this.prevPalm = null;
    this._wasPinch = false;
    this._wasOpen = false;
    this._wasIndex = false;
    this._pose = null;
    this._poseCandidate = null;
    this._ok = false;
    this._okFrames = 0;
    this._okRelease = 0;
    this.out.ok = 0;
    this.out.twoHand = false;
    this.out.span = 0;
    if (hadPose) this.onHandLost && this.onHandLost();
  }
}


// ------------------------------------------------------------------
// 合成手势：没有摄像头时也能预览动作映射（调试 / 演示用）
// kind: open | fist | pinch
// ------------------------------------------------------------------
const MOCK_BASE = {
  wrist: [0, 0],
  thumb: [[-0.09, -0.03], [-0.145, -0.06], [-0.17, -0.09], [-0.19, -0.12]],
  index: [[-0.075, -0.10], [-0.082, -0.165], [-0.086, -0.215], [-0.088, -0.255]],
  middle: [[-0.005, -0.115], [-0.005, -0.185], [-0.005, -0.24], [-0.005, -0.285]],
  ring: [[0.065, -0.105], [0.072, -0.17], [0.076, -0.225], [0.078, -0.265]],
  pinky: [[0.125, -0.082], [0.136, -0.135], [0.142, -0.18], [0.146, -0.215]],
};

const MOCK_EXT = {
  one:   [true,  false, false, false],   // ☝️ 写字
  two:   [true,  true,  false, false],   // ✌️ 爱心
  three: [true,  true,  true,  false],   // 三指 花环
  four:  [true,  true,  true,  true],    // 🖐 星光云
  open:  [true,  true,  true,  true],
  fist:  [false, false, false, false],   // ✊ 圣诞树
  pinch: [true,  true,  true,  true],    // 🤏 看照片（靠拇指食指距离判定）
  love:  [true,  false, false, true],    // 🤟 放烟花
};

export function makeMockHand(kind = 'open', cx = 0.5, cy = 0.76) {
  const L = new Array(21);
  const put = (i, dx, dy) => { L[i] = { x: cx + dx, y: cy + dy, z: 0 }; };

  put(0, ...MOCK_BASE.wrist);
  MOCK_BASE.thumb.forEach((p, i) => put(1 + i, ...p));

  const ext = MOCK_EXT[kind] || MOCK_EXT.open;
  const chains = [
    [5, MOCK_BASE.index],
    [9, MOCK_BASE.middle],
    [13, MOCK_BASE.ring],
    [17, MOCK_BASE.pinky],
  ];

  chains.forEach(([startIdx, pts], f) => {
    const extended = ext[f];
    pts.forEach((p, i) => {
      if (i === 0 || extended) { put(startIdx + i, ...p); return; }
      // 蜷曲：指尖朝手腕折回，离手腕比中间关节更近
      const k = (i / 3) * 0.72;
      put(startIdx + i, p[0] * (1 - k * 0.4), p[1] * (1 - k));
    });
  });

  if (kind === 'pinch') {
    put(4, -0.088, -0.205);
    L[7] = { x: cx - 0.084, y: cy - 0.19, z: 0 };
    L[8] = { x: cx - 0.088, y: cy - 0.20, z: 0 };
  }

  return L;
}
