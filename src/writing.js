// 手势写字：食指在空中写英文，停顿自动分段，模板匹配识别（纯本地，无需联网）
const GLYPHS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
const GW = 44;                // 识别网格宽
const GH = 30;                // 识别网格高（按高度归一化，宽高比才对得上）
const CANVAS_W = 600;
const CANVAS_H = 240;
const LETTER_GAP_MS = 600;    // 停顿超过这个时间 → 一个字母结束
const MERGE_GAP_MS = 560;     // 两笔间隔小于这个时间 → 视为同一个字母的笔画

let el = null;
let ctx = null;
let active = false;
let onApplyCb = null;

// 笔迹模型：letters = [{ strokes: [ [ {x,y}... ] ] }]
let letters = [];
let curPen = null;            // 正在画的笔画
let lastPenUpAt = 0;
let lastStrokeBox = null;
let templates = null;
let conf = [];
let mouseDrawing = false;     // 鼠标/触摸正在画时，忽略摄像头笔尖
let userEdited = false;       // 用户改过输入框，就别再自动覆盖

/* ---------------- 字模 ---------------- */
function inkFromCanvas(canvas) {
  const w = canvas.width, h = canvas.height;
  const d = canvas.getContext('2d').getImageData(0, 0, w, h).data;
  const ink = new Uint8Array(w * h);
  let minX = w, maxX = -1, minY = h, maxY = -1, count = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (d[(y * w + x) * 4 + 3] > 110) {
        ink[y * w + x] = 1; count++;
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
      }
    }
  }
  if (count < 8) return null;
  return { ink, w, h, minX, maxX, minY, maxY, count };
}

// 关键：按高度归一化（保持宽高比），水平居中
function normalizeInk(src) {
  const out = new Uint8Array(GW * GH);
  const bw = Math.max(1, src.maxX - src.minX + 1);
  const bh = Math.max(1, src.maxY - src.minY + 1);
  let scale = (GH - 4) / bh;
  if (bw * scale > GW - 4) scale = (GW - 4) / bw;   // 特别宽的字母兜底
  const dw = bw * scale, dh = bh * scale;
  const ox = (GW - dw) / 2, oy = (GH - dh) / 2;
  for (let y = 0; y < GH; y++) {
    for (let x = 0; x < GW; x++) {
      const sx = src.minX + (x + 0.5 - ox) / scale;
      const sy = src.minY + (y + 0.5 - oy) / scale;
      if (sx < src.minX || sy < src.minY || sx > src.maxX + 1 || sy > src.maxY + 1) continue;
      const ix = Math.floor(sx), iy = Math.floor(sy);
      if (ix < 0 || iy < 0 || ix >= src.w || iy >= src.h) continue;
      if (src.ink[iy * src.w + ix]) out[y * GW + x] = 1;
    }
  }
  // 投影剖面：区分"M(3 条竖峰) vs H(2 条)"、"E(3 条横条) vs C"这类形近字母
  const profC = new Float32Array(GW);
  const profR = new Float32Array(GH);
  let sum = 0;
  for (let y = 0; y < GH; y++) {
    for (let x = 0; x < GW; x++) {
      if (out[y * GW + x]) { profC[x] += 1; profR[y] += 1; sum += 1; }
    }
  }
  for (let i = 0; i < GW; i++) profC[i] /= Math.max(1, sum);
  for (let i = 0; i < GH; i++) profR[i] /= Math.max(1, sum);
  return { ink: out, aspect: bw / bh, profC, profR };
}

// 两遍倒角距离变换（近似欧氏距离）
function distanceField(ink) {
  const INF = 1e6;
  const d = new Float32Array(GW * GH);
  for (let i = 0; i < d.length; i++) d[i] = ink[i] ? 0 : INF;
  const D1 = 1, D2 = Math.SQRT2;
  for (let y = 0; y < GH; y++) {
    for (let x = 0; x < GW; x++) {
      const i = y * GW + x;
      let v = d[i];
      if (y > 0) v = Math.min(v, d[i - GW] + D1);
      if (x > 0) v = Math.min(v, d[i - 1] + D1);
      if (x > 0 && y > 0) v = Math.min(v, d[i - GW - 1] + D2);
      if (x < GW - 1 && y > 0) v = Math.min(v, d[i - GW + 1] + D2);
      d[i] = v;
    }
  }
  for (let y = GH - 1; y >= 0; y--) {
    for (let x = GW - 1; x >= 0; x--) {
      const i = y * GW + x;
      let v = d[i];
      if (y < GH - 1) v = Math.min(v, d[i + GW] + D1);
      if (x < GW - 1) v = Math.min(v, d[i + 1] + D1);
      if (x < GW - 1 && y < GH - 1) v = Math.min(v, d[i + GW + 1] + D2);
      if (x > 0 && y < GH - 1) v = Math.min(v, d[i + GW - 1] + D2);
      d[i] = v;
    }
  }
  return d;
}

const FONT_VARIANTS = [
  'bold {S}px Arial, "Segoe UI", Helvetica, sans-serif',
  'bold {S}px Verdana, Tahoma, Geneva, sans-serif',
  'bold {S}px Georgia, "Times New Roman", serif',
  '{S}px "Comic Sans MS", "Chalkboard SE", "Segoe Print", cursive',
];

function buildTemplates() {
  if (templates) return templates;
  templates = [];
  for (let v = 0; v < FONT_VARIANTS.length; v++) {
    for (const ch of GLYPHS) {
      const S = 96;
      const cv = document.createElement('canvas');
      cv.width = cv.height = S;
      const g = cv.getContext('2d');
      g.fillStyle = '#fff';
      g.font = FONT_VARIANTS[v].replace('{S}', String(Math.round(S * 0.8)));
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(ch, S / 2, S / 2 + 2);
      const src = inkFromCanvas(cv);
      if (!src) continue;
      const norm = normalizeInk(src);
      templates.push({
        ch, ink: norm.ink, aspect: norm.aspect,
        profC: norm.profC, profR: norm.profR,
        df: distanceField(norm.ink),
        font: v,
      });
    }
  }
  return templates;
}

/* ---------------- 笔画收集 ---------------- */
function boxOf(stroke) {
  let minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9;
  for (const p of stroke) {
    minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
  }
  return { minX, maxX, minY, maxY, w: maxX - minX, h: maxY - minY };
}

function penUp() {
  if (!curPen || curPen.length < 2) { curPen = null; return; }
  const box = boxOf(curPen);
  const now = performance.now();
  const last = letters[letters.length - 1];
  const gap = now - lastPenUpAt;

  // 判断"这一笔是不是上一个字母的第二笔"：
  // 以时间为主（同一字母内下笔快），中心距兜底，避免把相邻字母并进来
  let sameLetter = false;
  if (last && lastStrokeBox) {
    const cNew = (box.minX + box.maxX) / 2;
    const cOld = (lastStrokeBox.minX + lastStrokeBox.maxX) / 2;
    const span = Math.max(box.h, lastStrokeBox.h, 30);
    sameLetter = gap < MERGE_GAP_MS && Math.abs(cNew - cOld) < span * 1.15;
  }

  if (last && sameLetter) {
    last.strokes.push(curPen);
  } else {
    letters.push({ strokes: [curPen] });
  }
  lastStrokeBox = box;
  lastPenUpAt = now;
  curPen = null;
  draw();
  updateStatus();
}

// 外部每帧喂入笔尖位置（0..1，已镜像）；null = 抬手
export function feedPen(x, y) {
  if (!active || mouseDrawing) return;
  if (x == null) { if (curPen) penUp(); return; }
  // 摄像头画面中取中间区域放大到画布，避免手要挥很大
  const nx = Math.min(1, Math.max(0, (x - 0.12) / 0.76));
  const ny = Math.min(1, Math.max(0, (y - 0.18) / 0.64));
  const px = 24 + nx * (CANVAS_W - 48);
  const py = 20 + ny * (CANVAS_H - 40);
  if (!curPen) curPen = [];
  const last = curPen[curPen.length - 1];
  if (!last || Math.hypot(px - last.x, py - last.y) > 1.6) {
    curPen.push({ x: px, y: py });
    draw();
  }
}

/* ---------------- 绘制 ---------------- */
function draw() {
  if (!ctx) return;
  ctx.clearRect(0, 0, CANVAS_W, CANVAS_H);

  // 参考线
  ctx.save();
  ctx.strokeStyle = 'rgba(255,255,255,0.10)';
  ctx.lineWidth = 1;
  ctx.setLineDash([5, 7]);
  ctx.beginPath();
  ctx.moveTo(20, CANVAS_H * 0.62);
  ctx.lineTo(CANVAS_W - 20, CANVAS_H * 0.62);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.restore();

  const all = [...letters.map((l) => l.strokes), curPen ? [curPen] : []].flat();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const stroke of all) {
    if (!stroke || stroke.length < 2) continue;
    // 外发光
    ctx.strokeStyle = 'rgba(150,220,255,0.25)';
    ctx.lineWidth = 9;
    ctx.beginPath();
    ctx.moveTo(stroke[0].x, stroke[0].y);
    for (let i = 1; i < stroke.length; i++) ctx.lineTo(stroke[i].x, stroke[i].y);
    ctx.stroke();
    // 笔迹
    ctx.strokeStyle = 'rgba(255,255,255,0.95)';
    ctx.lineWidth = 3.4;
    ctx.beginPath();
    ctx.moveTo(stroke[0].x, stroke[0].y);
    for (let i = 1; i < stroke.length; i++) ctx.lineTo(stroke[i].x, stroke[i].y);
    ctx.stroke();
  }
}

function updateStatus() {
  if (!el) return;
  el.status.textContent = letters.length
    ? `已写 ${letters.length} 个字母 · 换字母请停顿约 0.6s`
    : '把食指举到画面里，在空中写字';
}

/* ---------------- 识别 ---------------- */
function renderLetterToCanvas(letter) {
  const S = 96;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d');
  // 全部笔画并集的包围盒
  let minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9;
  for (const stroke of letter.strokes) {
    const b = boxOf(stroke);
    minX = Math.min(minX, b.minX); maxX = Math.max(maxX, b.maxX);
    minY = Math.min(minY, b.minY); maxY = Math.max(maxY, b.maxY);
  }
  const bw = Math.max(1, maxX - minX), bh = Math.max(1, maxY - minY);
  const scale = (S - 8) / Math.max(bw, bh);
  const ox = (S - bw * scale) / 2;
  const oy = (S - bh * scale) / 2;
  g.strokeStyle = '#fff';
  g.lineWidth = 7;
  g.lineCap = 'round';
  g.lineJoin = 'round';
  for (const stroke of letter.strokes) {
    g.beginPath();
    for (let i = 0; i < stroke.length; i++) {
      const x = ox + (stroke[i].x - minX) * scale;
      const y = oy + (stroke[i].y - minY) * scale;
      if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
    }
    g.stroke();
  }
  return c;
}

function classify(letter) {
  const tpl = buildTemplates();
  const src = inkFromCanvas(renderLetterToCanvas(letter));
  if (!src) return { ch: '', score: 1, conf: 0 };
  const norm = normalizeInk(src);
  const ink = norm.ink;

  const scored = [];
  for (const t of tpl) {
    // 用户笔迹 → 模板：平均倒角距离
    let sumA = 0, cntA = 0;
    for (let i = 0; i < ink.length; i++) {
      if (ink[i]) { sumA += t.df[i]; cntA++; }
    }
    const distA = sumA / Math.max(1, cntA);
    // 模板 → 用户笔迹：漏画的部分惩罚（用 0/1 近似，避免再算一次距离场）
    let missB = 0, cntB = 0;
    for (let i = 0; i < t.ink.length; i++) {
      if (t.ink[i]) { cntB++; if (!ink[i]) missB++; }
    }
    const missRate = missB / Math.max(1, cntB);
    // 宽高比差异（保留字母形状的"胖瘦"信息）
    const aspectPen = Math.abs(Math.log((norm.aspect + 0.08) / (t.aspect + 0.08))) * 1.6;

    // 投影剖面差异：M/H、E/C、O/Q 这类主要靠"笔画落在哪几条线上"区分
    let profD = 0;
    for (let i = 0; i < GW; i++) profD += Math.abs(norm.profC[i] - t.profC[i]);
    for (let i = 0; i < GH; i++) profD += Math.abs(norm.profR[i] - t.profR[i]);
    profD *= 0.5;

    const score = distA + missRate * 4.5 + aspectPen + profD * 26;
    scored.push({ ch: t.ch, score });
  }
  scored.sort((a, b) => a.score - b.score);
  const best = scored[0];
  const second = scored[1] ? scored[1].score : best.score + 1;
  const conf2 = Math.max(0, Math.min(1, (second - best.score) / Math.max(1e-3, second)));
  return { ch: best.ch, score: best.score, conf: conf2 };
}

function recognizeAll() {
  if (curPen) penUp();
  buildTemplates();
  conf = [];
  let out = '';
  for (const letter of letters) {
    const r = classify(letter);
    out += r.ch;
    conf.push(r.conf);
  }
  return out;
}

/* ---------------- UI ---------------- */
function ensureUI() {
  if (el) return el;
  const root = document.createElement('div');
  root.className = 'write-overlay';
  root.innerHTML = `
    <div class="write-panel">
      <div class="write-head">
        <span class="wt">✍️ 写字模式</span>
        <span class="wh">只举起食指在空中写；停下约 0.8 秒即分出一个字母</span>
      </div>
      <canvas width="${CANVAS_W}" height="${CANVAS_H}" data-el="canvas"></canvas>
      <div class="write-out">
        <input type="text" data-el="input" maxlength="28" placeholder="识别结果会出现在这里，可自行修改" />
        <button data-el="apply" class="mini primary">套用</button>
      </div>
      <div class="write-tools">
        <span class="write-status" data-el="status">把食指举到画面里，在空中写字</span>
        <span class="grow"></span>
        <button data-el="undo" class="mini">撤销</button>
        <button data-el="clear" class="mini">清空</button>
        <button data-el="recog" class="mini">识别</button>
        <button data-el="reset" class="mini">重置</button>
        <button data-el="close" class="mini">退出</button>
      </div>
    </div>`;
  document.body.appendChild(root);
  const map = {};
  root.querySelectorAll('[data-el]').forEach((n) => { map[n.dataset.el] = n; });
  el = { root, ...map };
  ctx = el.canvas.getContext('2d');

  el.undo.addEventListener('click', () => { if (curPen) curPen = null; else letters.pop(); draw(); updateStatus(); });
  el.clear.addEventListener('click', () => { letters = []; curPen = null; lastStrokeBox = null; draw(); updateStatus(); el.input.value = ''; });
  el.recog.addEventListener('click', () => {
    const text = recognizeAll();
    el.input.value = text;
    updateStatus();
    if (!text) el.status.textContent = '没写出东西，再试一次';
  });
  el.reset.addEventListener('click', () => { letters = []; curPen = null; el.input.value = ''; userEdited = false; draw(); updateStatus(); });
  el.input.addEventListener('input', () => { userEdited = true; });
  el.apply.addEventListener('click', () => {
    const v = el.input.value.trim();
    if (!v) { el.status.textContent = '先写点东西或直接输入'; return; }
    onApplyCb && onApplyCb(v);
    el.status.textContent = '已套用：' + v;
  });
  el.close.addEventListener('click', () => setWritingMode(false));

  // 鼠标/触摸也能写（没有摄像头时兜底）
  let mouseDown = false;
  el.canvas.addEventListener('pointerdown', (e) => {
    mouseDown = true;
    mouseDrawing = true;
    curPen = [];
    const r = el.canvas.getBoundingClientRect();
    const x = (e.clientX - r.left) * (CANVAS_W / r.width);
    const y = (e.clientY - r.top) * (CANVAS_H / r.height);
    curPen.push({ x, y });
    try { el.canvas.setPointerCapture(e.pointerId); } catch (err) { /* 合成事件没有真实 pointerId */ }
    draw();
  });
  el.canvas.addEventListener('pointermove', (e) => {
    if (!mouseDown || !curPen) return;
    const r = el.canvas.getBoundingClientRect();
    const x = (e.clientX - r.left) * (CANVAS_W / r.width);
    const y = (e.clientY - r.top) * (CANVAS_H / r.height);
    const last = curPen[curPen.length - 1];
    if (!last || Math.hypot(x - last.x, y - last.y) > 1.6) { curPen.push({ x, y }); draw(); }
  });
  el.canvas.addEventListener('pointerup', () => { mouseDown = false; mouseDrawing = false; penUp(); });
  el.canvas.addEventListener('pointercancel', () => { mouseDown = false; mouseDrawing = false; penUp(); });

  return el;
}

export function setWritingMode(on, onApply) {
  if (onApply) onApplyCb = onApply;
  ensureUI();
  active = !!on;
  el.root.classList.toggle('show', active);
  if (active) {
    letters = []; curPen = null; lastStrokeBox = null;
    el.input.value = '';
    userEdited = false;
    draw(); updateStatus();
  }
}

export function writingActive() { return active; }

// 调试：直接对一组折线笔画分类（用于离线评估权重）
export function debugClassify(strokes) {
  buildTemplates();
  const l = { strokes };
  const src = inkFromCanvas(renderLetterToCanvas(l));
  if (!src) return null;
  const norm = normalizeInk(src);
  const out = [];
  for (const t of templates) {
    let sumA = 0, cntA = 0;
    for (let i = 0; i < norm.ink.length; i++) if (norm.ink[i]) { sumA += t.df[i]; cntA++; }
    const distA = sumA / Math.max(1, cntA);
    let missB = 0, cntB = 0;
    for (let i = 0; i < t.ink.length; i++) if (t.ink[i]) { cntB++; if (!norm.ink[i]) missB++; }
    const missRate = missB / Math.max(1, cntB);
    const aspectPen = Math.abs(Math.log((norm.aspect + 0.08) / (t.aspect + 0.08))) * 1.6;
    let profD = 0;
    for (let i = 0; i < GW; i++) profD += Math.abs(norm.profC[i] - t.profC[i]);
    for (let i = 0; i < GH; i++) profD += Math.abs(norm.profR[i] - t.profR[i]);
    profD *= 0.5;
    out.push({ ch: t.ch, distA: +distA.toFixed(2), miss: +missRate.toFixed(2), asp: +aspectPen.toFixed(2), prof: +(profD * 26).toFixed(2) });
  }
  out.sort((a, b) => (a.distA + a.miss * 4.5 + a.asp + a.prof) - (b.distA + b.miss * 4.5 + b.asp + b.prof));
  return out.slice(0, 4);
}

// 调试：返回每个字母的识别细节与字模统计
export function debugRecognize() {
  if (curPen) penUp();
  const tpl = buildTemplates();
  return {
    letterCount: letters.length,
    perLetter: letters.map((l) => {
      const src = inkFromCanvas(renderLetterToCanvas(l));
      if (!src) return { strokes: l.strokes.length, empty: true };
      const norm = normalizeInk(src);
      const r = classify(l);
      return {
        strokes: l.strokes.length, inkPx: src.count,
        aspect: +norm.aspect.toFixed(2), best: r.ch,
        score: +r.score.toFixed(2), conf: +r.conf.toFixed(2),
      };
    }),
    tplAspect: Object.fromEntries(tpl.filter(t => 'MLINOX'.includes(t.ch)).map(t => [t.ch, +t.aspect.toFixed(2)])),
  };
}

// 停顿太久 → 自动识别，把结果填进输入框
let autoTimer = null;
export function tickAutoRecognize() {
  if (!active || !letters.length || userEdited) return;
  const idle = performance.now() - lastPenUpAt;
  if (curPen || idle < 1400) return;
  if (autoTimer && performance.now() - autoTimer < 1200) return;
  autoTimer = performance.now();
  const text = recognizeAll();
  if (text && el.input.value !== text) {
    el.input.value = text;
    el.status.textContent = '识别结果：' + text + '（可修改后套用）';
  }
}
