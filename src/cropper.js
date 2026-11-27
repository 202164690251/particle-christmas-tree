// 上传后的照片裁剪器：拖拽平移 + 滚轮/滑块缩放，输出 4:3 画布，直接进纹理图集
const OUT_W = 512;
const OUT_H = 384;
const VIEW_W = 560;
const VIEW_H = 420;

let overlayEl = null;
let state = null;

export function loadImagesFromFiles(files) {
  const list = Array.from(files).filter((f) => f.type.startsWith('image/'));
  return Promise.all(list.map((f) => new Promise((resolve) => {
    const url = URL.createObjectURL(f);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); resolve(null); };
    img.src = url;
  }))).then((arr) => arr.filter(Boolean));
}

// 返回 Promise<HTMLCanvasElement[]>：用户确认的照片（跳过的不会出现）
export function cropImages(images) {
  if (!images.length) return Promise.resolve([]);
  return new Promise((resolve) => {
    const kept = new Array(images.length).fill(null);
    const skipped = new Array(images.length).fill(false);
    let idx = 0;

    const el = buildUI();
    overlayEl = el.root;
    document.body.appendChild(el.root);

    state = { zoom: 1, ox: 0, oy: 0, dragging: false, lastX: 0, lastY: 0, fit: true };

    function current() { return images[idx]; }

    function coverScale(img) {
      return Math.max(VIEW_W / img.width, VIEW_H / img.height);
    }

    function clampPan() {
      const img = current();
      const s = coverScale(img) * state.zoom;
      const dw = img.width * s;
      const dh = img.height * s;
      state.ox = Math.min(0, Math.max(VIEW_W - dw, state.ox));
      state.oy = Math.min(0, Math.max(VIEW_H - dh, state.oy));
    }

    function resetView() {
      const img = current();
      state.zoom = 1;
      const s = coverScale(img) * state.zoom;
      state.ox = (VIEW_W - img.width * s) / 2;
      state.oy = (VIEW_H - img.height * s) / 2;
      el.zoom.value = 100;
      clampPan();
      draw();
    }

    function fitRect(img) {
      const s = Math.min(VIEW_W / img.width, VIEW_H / img.height);
      const w = img.width * s, h = img.height * s;
      return { s, w, h, x: (VIEW_W - w) / 2, y: (VIEW_H - h) / 2 };
    }

    function draw() {
      const img = current();
      if (!img) return;
      const ctx = el.canvas.getContext('2d');
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, VIEW_W, VIEW_H);
      ctx.fillStyle = '#07080d';
      ctx.fillRect(0, 0, VIEW_W, VIEW_H);

      if (state.fit) {
        const f = fitRect(img);
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, f.x, f.y, f.w, f.h);
        // 完整显示的边框
        ctx.strokeStyle = 'rgba(255,214,140,0.8)';
        ctx.lineWidth = 2;
        ctx.strokeRect(f.x + 1, f.y + 1, f.w - 2, f.h - 2);
        el.counter.textContent = `${idx + 1} / ${images.length} · 完整`;
        el.skip.classList.toggle('on', skipped[idx]);
        return;
      }

      const s = coverScale(img) * state.zoom;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, state.ox, state.oy, img.width * s, img.height * s);

      // 三分线 + 圆形预览（挂饰就是圆的）
      ctx.save();
      ctx.strokeStyle = 'rgba(255,255,255,0.16)';
      ctx.lineWidth = 1;
      for (let i = 1; i <= 2; i++) {
        ctx.beginPath(); ctx.moveTo((VIEW_W / 3) * i, 0); ctx.lineTo((VIEW_W / 3) * i, VIEW_H); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(0, (VIEW_H / 3) * i); ctx.lineTo(VIEW_W, (VIEW_H / 3) * i); ctx.stroke();
      }
      if (el.circleOn) {
        const r = Math.min(VIEW_W, VIEW_H) / 2 - 6;
        ctx.beginPath();
        ctx.arc(VIEW_W / 2, VIEW_H / 2, r, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(255,214,140,0.75)';
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      ctx.restore();

      el.counter.textContent = `${idx + 1} / ${images.length}`;
      el.skip.classList.toggle('on', kept[idx] === null);
    }

    function confirmCurrent() {
      const img = current();

      // 完整模式：整张图不裁切，长边缩到 640
      if (state.fit) {
        const LONG = 640;
        const s = LONG / Math.max(img.width, img.height);
        const out = document.createElement('canvas');
        out.width = Math.max(1, Math.round(img.width * s));
        out.height = Math.max(1, Math.round(img.height * s));
        const ctx2 = out.getContext('2d');
        ctx2.imageSmoothingQuality = 'high';
        ctx2.drawImage(img, 0, 0, out.width, out.height);
        kept[idx] = out;
        return;
      }

      const s = coverScale(img) * state.zoom;
      const out = document.createElement('canvas');
      out.width = OUT_W;
      out.height = OUT_H;
      const ctx = out.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      const sx = -state.ox / s;
      const sy = -state.oy / s;
      const sw = VIEW_W / s;
      const sh = VIEW_H / s;
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, OUT_W, OUT_H);
      kept[idx] = out;
    }

    function go(delta) {
      // 往后翻时，如果当前既没确认也没明确跳过，就按当前取景收下，避免白丢
      if (delta > 0 && kept[idx] === null && !skipped[idx]) confirmCurrent();
      idx = Math.max(0, Math.min(images.length - 1, idx + delta));
      resetView();
    }

    function finish() {
      // 最后一张如果没确认也没跳过，按当前取景收下
      if (kept[idx] === null && !skipped[idx]) confirmCurrent();
      const out = kept.filter(Boolean);
      close();
      resolve(out);
    }

    function close() {
      if (overlayEl && overlayEl.parentElement) overlayEl.parentElement.removeChild(overlayEl);
      overlayEl = null;
      state = null;
    }

    // ---- 事件 ----
    el.canvas.addEventListener('pointerdown', (e) => {
      if (state.fit) return;
      state.dragging = true;
      state.lastX = e.clientX; state.lastY = e.clientY;
      el.canvas.setPointerCapture(e.pointerId);
    });
    el.canvas.addEventListener('pointermove', (e) => {
      if (!state.dragging) return;
      state.ox += e.clientX - state.lastX;
      state.oy += e.clientY - state.lastY;
      state.lastX = e.clientX; state.lastY = e.clientY;
      clampPan(); draw();
    });
    el.canvas.addEventListener('pointerup', () => { state.dragging = false; });
    el.canvas.addEventListener('wheel', (e) => {
      if (state.fit) return;
      e.preventDefault();
      setZoom(state.zoom * (e.deltaY > 0 ? 0.94 : 1.06), e.offsetX, e.offsetY);
    }, { passive: false });

    function setZoom(z, cx = VIEW_W / 2, cy = VIEW_H / 2) {
      const nz = Math.max(1, Math.min(4, z));
      const img = current();
      const before = coverScale(img) * state.zoom;
      const ax = (cx - state.ox) / before;
      const ay = (cy - state.oy) / before;
      state.zoom = nz;
      const after = coverScale(img) * nz;
      state.ox = cx - ax * after;
      state.oy = cy - ay * after;
      el.zoom.value = Math.round(nz * 100);
      clampPan(); draw();
    }

    el.zoom.addEventListener('input', () => {
      const img = current();
      const z = el.zoom.value / 100;
      const s = coverScale(img) * z;
      const cx = VIEW_W / 2, cy = VIEW_H / 2;
      const ax = (cx - state.ox) / (coverScale(img) * state.zoom);
      const ay = (cy - state.oy) / (coverScale(img) * state.zoom);
      state.zoom = z;
      state.ox = cx - ax * s;
      state.oy = cy - ay * s;
      clampPan(); draw();
    });

    el.plus.addEventListener('click', () => setZoom(state.zoom * 1.15));
    el.minus.addEventListener('click', () => setZoom(state.zoom / 1.15));
    el.prev.addEventListener('click', () => go(-1));
    el.next.addEventListener('click', () => go(1));
    el.skip.addEventListener('click', () => {
      kept[idx] = null;
      skipped[idx] = true;
      if (idx < images.length - 1) { idx += 1; resetView(); }
      else finish();
    });
    el.center.addEventListener('click', () => {
      const img = current();
      state.zoom = 1;
      const s = coverScale(img);
      state.ox = (VIEW_W - img.width * s) / 2;
      state.oy = (VIEW_H - img.height * s) / 2;
      el.zoom.value = 100;
      clampPan(); draw();
    });
    el.circleBtn.addEventListener('click', () => {
      el.circleOn = !el.circleOn;
      el.circleBtn.classList.toggle('on', el.circleOn);
      draw();
    });

    // 完整显示 / 裁剪 切换
    function setFit(on) {
      state.fit = on;
      el.fit.classList.toggle('on', on);
      el.fit.textContent = on ? '完整显示' : '裁剪填满';
      el.zoom.disabled = on;
      el.plus.disabled = on;
      el.minus.disabled = on;
      el.canvas.style.cursor = on ? 'default' : 'grab';
      if (on) el.circleBtn.classList.remove('on');
      draw();
    }
    el.fit.addEventListener('click', () => setFit(!state.fit));
    setFit(true);
    el.done.addEventListener('click', finish);
    el.cancel.addEventListener('click', () => { close(); resolve([]); });
    document.addEventListener('keydown', escHandler);
    function escHandler(e) {
      if (e.key === 'Escape') { document.removeEventListener('keydown', escHandler); close(); resolve([]); }
    }

    requestAnimationFrame(() => {
      if (state.fit) draw(); else resetView();
      el.root.classList.add('show');
    });
  });
}

function buildUI() {
  const root = document.createElement('div');
  root.className = 'cropper-overlay';
  root.innerHTML = `
    <div class="cropper-card">
      <div class="cropper-head">
        <div class="cropper-title">裁剪照片 <small>拖动平移 · 滚轮缩放 · 圆框内为挂饰取景</small></div>
        <div class="cropper-counter" data-el="counter">1 / 1</div>
      </div>
      <div class="cropper-stage">
        <canvas width="${VIEW_W}" height="${VIEW_H}" data-el="canvas"></canvas>
      </div>
      <div class="cropper-tools">
        <button data-el="prev" title="上一张">‹</button>
        <button data-el="minus">－</button>
        <input type="range" min="100" max="400" value="100" data-el="zoom" />
        <button data-el="plus">＋</button>
        <button data-el="next" title="下一张">›</button>
        <span class="cropper-sep"></span>
        <button data-el="fit" class="wide on">完整显示</button>
        <button data-el="center" class="wide">居中</button>
        <button data-el="circleBtn" class="wide on">圆形预览</button>
        <button data-el="skip" class="wide">跳过</button>
      </div>
      <div class="cropper-foot">
        <button class="btn" data-el="cancel">取消</button>
        <button class="btn primary" data-el="done">完成</button>
      </div>
    </div>`;
  const el = { root, circleOn: true };
  root.querySelectorAll('[data-el]').forEach((n) => { el[n.dataset.el] = n; });
  el.canvas = root.querySelector('canvas');
  return el;
}
