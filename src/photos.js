import * as THREE from 'three';
import { mulberry32, TAU, clamp } from './utils.js';
import { radiusAt, TREE } from './tree.js';
import { photoPositions } from './formations.js';

const ATLAS = 3;          // 3x3 九宫格图集
const SLOT_W = 512;       // 每格像素（4:3 横向，更像照片）
const SLOT_H = 384;
const ATLAS_W = ATLAS * SLOT_W;
const ATLAS_H = ATLAS * SLOT_H;

const PHOTO_VERT = /* glsl */ `
  uniform float uBillboard, uTime, uExpand, uMorph, uReveal;
  attribute vec3 aPos, aNormal, aCloud, aWreath, aHeart;
  attribute vec2 aSize;
  attribute float aRot, aPhase, aBorder, aFade, aShape;
  attribute vec4 aAtlas;
  varying vec2 vUv;
  varying vec4 vAtlas;
  varying float vBorder, vFade, vShape;

  void main() {
    vUv = position.xy + 0.5;
    vAtlas = aAtlas;
    vBorder = aBorder;
    // 跟随开场进度：照片卡按高度逐层出现
    float rh = clamp(aPos.y / 6.4, 0.0, 1.0);
    vFade = aFade * (1.0 - smoothstep(uReveal - 0.06, uReveal + 0.03, rh));
    vShape = aShape;

    // 与粒子同一套形态插值，照片跟着一起迁移
    vec3 A, B; float f;
    if (uMorph < 1.0)      { A = aPos;   B = aCloud;  f = uMorph; }
    else if (uMorph < 2.0) { A = aCloud; B = aWreath; f = uMorph - 1.0; }
    else                   { A = aWreath; B = aHeart; f = clamp(uMorph - 2.0, 0.0, 1.0); }
    float dm = clamp((f - aPhase * 0.3) / 0.7, 0.0, 1.0);
    dm = dm * dm * (3.0 - 2.0 * dm);
    vec3 base = mix(A, B, dm);

    vec3 worldPos = (modelMatrix * vec4(base, 1.0)).xyz;
    worldPos += normalize(vec3(base.x, 0.0, base.z) + vec3(1e-5)) * (0.03 + uExpand * 1.4);
    worldPos.y += uExpand * (aPhase - 0.4) * 1.1;
    // 轻微漂浮
    worldPos.y += sin(uTime * 0.9 + aPhase * 6.28) * 0.035;
    worldPos += vec3(sin(uTime * 0.6 + aPhase * 3.1), 0.0, cos(uTime * 0.55 + aPhase * 4.7)) * 0.02;

    vec3 toCam = normalize(cameraPosition - worldPos);
    vec3 n = normalize(mix(normalize(mat3(modelMatrix) * aNormal), toCam, uBillboard));

    vec3 upRef = vec3(0.0, 1.0, 0.0);
    vec3 right = normalize(cross(upRef, n));
    vec3 upv = normalize(cross(n, right));

    float c = cos(aRot), s = sin(aRot);
    vec2 q = vec2(c * position.x - s * position.y, s * position.x + c * position.y);

    worldPos += right * (q.x * aSize.x) + upv * (q.y * aSize.y);
    gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
  }
`;

const PHOTO_FRAG = /* glsl */ `
  uniform sampler2D uAtlas;
  uniform vec3 uBorderColor;
  uniform float uOpacity;
  varying vec2 vUv;
  varying vec4 vAtlas;
  varying float vBorder, vFade, vShape;

  void main() {
    vec2 uv = vAtlas.xy + clamp(vUv, 0.0, 1.0) * vAtlas.zw;
    vec3 col = texture2D(uAtlas, uv).rgb;
    vec2 p = vUv - 0.5;

    // ---------- 圆形挂饰 ----------
    if (vShape > 0.5) {
      float rr = length(p) * 2.0;                        // 0 中心 → 1 边缘
      float disc = 1.0 - smoothstep(0.70, 0.75, rr);     // 照片圆盘
      float ring = smoothstep(0.68, 0.74, rr) * (1.0 - smoothstep(0.90, 0.96, rr));
      float glow = exp(-pow((rr - 1.0) * 5.0, 2.0)) * 0.42 * vBorder;
      vec3 photo = col * (0.82 + 0.26 * (1.0 - rr));
      vec3 outCol = photo * disc + uBorderColor * (ring * 1.15 + glow * 0.9);
      float a = (disc + ring * 0.9 + glow) * vFade * uOpacity;
      a *= 1.0 - smoothstep(1.02, 1.22, rr);             // 方片四角全部淡出
      if (a < 0.008) discard;
      gl_FragColor = vec4(outCol, a);
      return;
    }

    float r = 0.06;
    vec2 b = vec2(0.5 - r);
    vec2 q = abs(p) - b;
    float sd = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;

    float inside = 1.0 - smoothstep(-0.004, 0.004, sd);
    float border = smoothstep(-0.095, -0.005, sd) * inside;
    float halo = exp(-max(sd, 0.0) * 26.0) * step(0.0, sd) * vBorder;

    vec3 outCol = mix(col * 1.08, uBorderColor * 1.28, border);
    outCol += uBorderColor * halo * 1.7;

    float a = inside * vFade * uOpacity;
    if (a < 0.008) discard;
    gl_FragColor = vec4(outCol, a);
  }
`;

export class PhotoManager {
  constructor(scene, treeGroup, theme) {
    this.treeGroup = treeGroup;
    this.theme = theme;
    this.time = 0;
    this.mode = 'frames';
    this.images = [];      // 每个槽的 source（HTMLCanvasElement / Image）
    this.used = 0;

    // 图集画布
    this.canvas = document.createElement('canvas');
    this.canvas.width = ATLAS_W;
    this.canvas.height = ATLAS_H;
    this.ctx = this.canvas.getContext('2d');
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.minFilter = THREE.LinearMipmapLinearFilter;
    this.texture.magFilter = THREE.LinearFilter;
    this.texture.anisotropy = 4;

    this.uniforms = {
      uAtlas: { value: this.texture },
      uBorderColor: { value: new THREE.Color('#ffffff') },
      uBillboard: { value: 0.85 },
      uTime: { value: 0 },
      uOpacity: { value: 1.0 },
      uExpand: { value: 0.0 },
      uMorph: { value: 0.0 },
      uReveal: { value: 1 },
    };

    this.material = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: PHOTO_VERT,
      fragmentShader: PHOTO_FRAG,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      side: THREE.DoubleSide,
    });

    // 基础四边形
    const quad = new THREE.InstancedBufferGeometry();
    quad.setAttribute('position', new THREE.BufferAttribute(new Float32Array([
      -0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0,
    ]), 3));
    quad.setIndex([0, 1, 2, 0, 2, 3]);
    this.quad = quad;

    this.framesMesh = new THREE.Mesh(new THREE.BufferGeometry(), this.material);
    this.framesMesh.frustumCulled = false;
    this.framesMesh.renderOrder = 2;
    this.treeGroup.add(this.framesMesh);

    this.mosaicMesh = new THREE.Mesh(new THREE.BufferGeometry(), this.material);
    this.mosaicMesh.frustumCulled = false;
    this.mosaicMesh.renderOrder = 1;
    this.treeGroup.add(this.mosaicMesh);

    this.isDemo = true;
    this.setTheme(theme);
    this.loadDemo();
  }

  setTheme(theme) {
    this.theme = theme;
    this.uniforms.uBorderColor.value.set(theme.ribbon);
    // 只有“示例照片”才跟随主题重绘；用户上传的照片必须保留
    if (this.isDemo) this.loadDemo();
    else this._redrawAtlas();
  }

  // ---------- 图集绘制 ----------
  _slotRect(i) {
    const col = i % ATLAS, row = Math.floor(i / ATLAS);
    return { x: col * SLOT_W, y: row * SLOT_H, w: SLOT_W, h: SLOT_H };
  }

  _redrawAtlas() {
    this.ctx.clearRect(0, 0, ATLAS_W, ATLAS_H);
    this.ctx.fillStyle = '#0a0a12';
    this.ctx.fillRect(0, 0, ATLAS_W, ATLAS_H);

    // 每张图按原图比例完整放进格子（不裁切），并记下 UV 子矩形
    this.rects = [];
    for (let i = 0; i < this.used; i++) {
      const src = this.images[i];
      if (!src) continue;
      const { x, y, w, h } = this._slotRect(i);
      const iw = src.width || src.videoWidth;
      const ih = src.height || src.videoHeight;
      const s = Math.min(w / iw, h / ih);
      const dw = iw * s, dh = ih * s;
      const dx = x + (w - dw) / 2, dy = y + (h - dh) / 2;
      this.ctx.imageSmoothingQuality = 'high';
      this.ctx.drawImage(src, dx, dy, dw, dh);

      this.rects[i] = {
        u0: dx / ATLAS_W,
        v0: 1 - (dy + dh) / ATLAS_H,
        du: dw / ATLAS_W,
        dv: dh / ATLAS_H,
        aspect: dw / dh,
      };
    }

    this.texture.needsUpdate = true;
    this.rebuild();
    this.onChange && this.onChange(this.used);
  }

  // 示例照片：与主题同色的抽象卡片 + 节日符号
  loadDemo() {
    const emojis = ['🎄', '❄️', '🎁', '⭐', '🔔', '☃️', '🕯️', '🦌', '❤️'];
    this.isDemo = true;
    this.used = 6;
    this.images = [];
    for (let i = 0; i < this.used; i++) {
      const c = document.createElement('canvas');
      c.width = SLOT_W;
      c.height = SLOT_H;
      const ctx = c.getContext('2d');
      const stops = this.theme.stops;
      const g = ctx.createLinearGradient(0, 0, SLOT_W, SLOT_H);
      g.addColorStop(0, stops[0]);
      g.addColorStop(0.45 + (i % 3) * 0.12, stops[1 + (i % 2)]);
      g.addColorStop(1, stops[2]);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, SLOT_W, SLOT_H);
      ctx.fillStyle = 'rgba(0,0,0,0.16)';
      ctx.fillRect(0, 0, SLOT_W, SLOT_H);
      // 散景光斑
      for (let k = 0; k < 14; k++) {
        const rx = Math.random() * SLOT_W, ry = Math.random() * SLOT_H;
        const rad = 18 + Math.random() * 90;
        const rg = ctx.createRadialGradient(rx, ry, 0, rx, ry, rad);
        rg.addColorStop(0, 'rgba(255,255,255,' + (0.10 + Math.random() * 0.2).toFixed(2) + ')');
        rg.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = rg;
        ctx.beginPath();
        ctx.arc(rx, ry, rad, 0, Math.PI * 2);
        ctx.fill();
      }
      // 中心符号
      ctx.save();
      ctx.translate(SLOT_W / 2, SLOT_H / 2 + 6);
      ctx.globalAlpha = 0.92;
      ctx.shadowColor = 'rgba(255,255,255,0.85)';
      ctx.shadowBlur = 40;
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = '190px "Segoe UI Emoji", "Apple Color Emoji", sans-serif';
      ctx.fillText(emojis[i % emojis.length], 0, 0);
      ctx.restore();
      this.images.push(c);
    }
    this._redrawAtlas();
    this.onChange && this.onChange(this.used);
  }

  async addFiles(files) {
    const list = Array.from(files).filter((f) => f.type.startsWith('image/'));
    if (!list.length) return 0;
    // 第一次上传时清掉示例照片
    if (this.isDemo) {
      this.isDemo = false;
      this.used = 0;
      this.images = [];
    }
    let added = 0;
    for (const f of list) {
      if (this.used >= ATLAS * ATLAS) break;
      const img = await loadImageFile(f);
      this.images[this.used] = img;
      this.used++;
      added++;
    }
    this.isDemo = false;
    this._redrawAtlas();
    this.onChange && this.onChange(this.used);
    return added;
  }

  // 裁剪器产出的画布（已是 4:3），直接写入图集
  addCanvases(canvases) {
    if (!canvases || !canvases.length) return 0;
    if (this.isDemo) {
      this.isDemo = false;
      this.used = 0;
      this.images = [];
    }
    let added = 0;
    for (const c of canvases) {
      if (this.used >= ATLAS * ATLAS) break;
      this.images[this.used] = c;
      this.used++;
      added++;
    }
    this._redrawAtlas();
    this.onChange && this.onChange(this.used);
    return added;
  }

  // 删除某一张（索引会重排）
  removeAt(i) {
    if (i < 0 || i >= this.used) return false;
    this.images.splice(i, 1);
    this.used = this.images.length;
    this.isDemo = false;
    this._redrawAtlas();
    return true;
  }

  // 清空全部
  clearAll() {
    this.images = [];
    this.used = 0;
    this.isDemo = false;
    this._redrawAtlas();
  }

  // 从 assets/photos/ 自动读取照片（1.jpg … 9.jpg / .png / .webp）  // —— 这样"打包发给别人"时，照片会跟着包一起走
  async loadFromFolder(max = 9) {
    const exts = ['jpg', 'jpeg', 'png', 'webp'];
    const found = [];
    for (let i = 1; i <= max; i++) {
      for (const ext of exts) {
        const url = `./assets/photos/${i}.${ext}`;
        try {
          const r = await fetch(url, { cache: 'no-cache' });
          if (!r.ok) continue;
          const blob = await r.blob();
          if (blob.size < 512) continue;                 // 占位小文件跳过
          found.push(await blobToImage(blob));
          break;                                          // 这个编号找到了，换下一个
        } catch (e) { /* 404 很正常，继续试 */ }
      }
    }
    if (!found.length) return 0;
    this.isDemo = false;
    this.images = found.slice(0, 9);
    this.used = this.images.length;
    this._redrawAtlas();
    this.onChange && this.onChange(this.used);
    return this.used;
  }

  // ---------- 实例生成 ----------
  rebuild() {
    if (this.used <= 0) {
      this._clearFrames();
      this._clearMosaic();
      this.onChange && this.onChange(0);
      return;
    }
    const nPhotos = Math.max(1, this.used);
    const pics = [];
    for (let i = 0; i < nPhotos; i++) {
      const r = this.rects && this.rects[i];
      if (r) pics.push([r.u0, r.v0, r.du, r.dv, r.aspect]);
      else {
        const col = i % ATLAS, row = Math.floor(i / ATLAS);
        pics.push([col / ATLAS, 1 - (row + 1) / ATLAS, 1 / ATLAS, 1 / ATLAS, SLOT_W / SLOT_H]);
      }
    }

    if (this.mode !== 'mosaic') this._buildFrames(pics);
    else this._clearFrames();

    if (this.mode === 'mosaic' || this.mode === 'both') this._buildMosaic(pics);
    else this._clearMosaic();
  }

  _clearFrames() {
    this.framesMesh.geometry.dispose();
    this.framesMesh.geometry = new THREE.BufferGeometry();
  }
  _clearMosaic() {
    this.mosaicMesh.geometry.dispose();
    this.mosaicMesh.geometry = new THREE.BufferGeometry();
  }

  _instancedGeo(attrs, count) {
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute('position', this.quad.getAttribute('position'));
    g.setIndex(this.quad.index);
    g.instanceCount = count;
    for (const [name, arr, itemSize] of attrs) {
      g.setAttribute(name, new THREE.InstancedBufferAttribute(arr, itemSize));
    }
    return g;
  }

  // 照片挂饰 / 相框：四套形态坐标 + 圆形或方形
  _buildFrames(pics) {
    const isOrb = this.mode === 'orbs' || this.mode === 'bothOrbs';
    const nPhotos = Math.max(1, this.used);
    const count = isOrb ? Math.min(18, Math.max(9, nPhotos)) : Math.min(9, Math.max(5, nPhotos));
    const turns = this.turns || 2.6;
    const rnd = mulberry32(4242);

    const pTree = photoPositions('tree', count, turns);
    const pCloud = photoPositions('cloud', count, turns);
    const pWreath = photoPositions('wreath', count, turns);
    const pHeart = photoPositions('heart', count, turns);

    const aPos = new Float32Array(count * 3);
    const aCloud = new Float32Array(count * 3);
    const aWreath = new Float32Array(count * 3);
    const aHeart = new Float32Array(count * 3);
    const aNormal = new Float32Array(count * 3);
    const aSize = new Float32Array(count * 2);
    const aRot = new Float32Array(count);
    const aPhase = new Float32Array(count);
    const aBorder = new Float32Array(count);
    const aFade = new Float32Array(count);
    const aShape = new Float32Array(count);
    const aAtlas = new Float32Array(count * 4);

    aPos.set(pTree);
    aCloud.set(pCloud);
    aWreath.set(pWreath);
    aHeart.set(pHeart);

    for (let i = 0; i < count; i++) {
      const x = pTree[i * 3], y = pTree[i * 3 + 1], z = pTree[i * 3 + 2];
      const nx = Math.cos(Math.atan2(z, x)), nz = Math.sin(Math.atan2(z, x));
      aNormal[i * 3] = nx;
      aNormal[i * 3 + 1] = 0.16;
      aNormal[i * 3 + 2] = nz;

      // 方框按原图比例：长边固定、短边随比例 —— 整张图完整可见，不裁切也不拉伸
      const asp = (pics[i % pics.length][4]) || 1.33;
      if (isOrb) {
        const s0 = 0.40 + rnd() * 0.12;
        aSize[i * 2] = s0;
        aSize[i * 2 + 1] = s0;
      } else {
        const LONG = 1.06 + rnd() * 0.08;
        if (asp >= 1) { aSize[i * 2] = LONG; aSize[i * 2 + 1] = LONG / asp; }
        else { aSize[i * 2 + 1] = LONG; aSize[i * 2] = LONG * asp; }
      }

      aRot[i] = (rnd() - 0.5) * 0.12;
      aPhase[i] = rnd();
      aBorder[i] = 1.0;
      aFade[i] = 1.0;
      aShape[i] = isOrb ? 1 : 0;

      const pic = pics[i % pics.length];
      aAtlas.set([pic[0], pic[1], pic[2], pic[3]], i * 4);   // 第 5 位是宽高比，不写进 UV
      void y;
    }

    this.framesMesh.geometry.dispose();
    this.framesMesh.geometry = this._instancedGeo([
      ['aPos', aPos, 3], ['aCloud', aCloud, 3], ['aWreath', aWreath, 3], ['aHeart', aHeart, 3],
      ['aNormal', aNormal, 3], ['aSize', aSize, 2],
      ['aRot', aRot, 1], ['aPhase', aPhase, 1], ['aBorder', aBorder, 1],
      ['aFade', aFade, 1], ['aShape', aShape, 1], ['aAtlas', aAtlas, 4],
    ], count);
  }

  // 照片碎屑粒子：把树“做”成照片
  _buildMosaic(pics) {
    const count = 820;
    const turns = this.turns || 2.6;
    const rnd = mulberry32(9911);

    const aPos = new Float32Array(count * 3);
    const aNormal = new Float32Array(count * 3);
    const aSize = new Float32Array(count * 2);
    const aRot = new Float32Array(count);
    const aPhase = new Float32Array(count);
    const aBorder = new Float32Array(count);
    const aFade = new Float32Array(count);
    const aAtlas = new Float32Array(count * 4);

    for (let i = 0; i < count; i++) {
      const u = clamp(Math.pow(rnd(), 1.35), 0, 0.995);
      // 沿缎带螺旋分布，留出间隙让粒子树透出来
      const ang = u * turns * TAU + (rnd() - 0.5) * 1.5;
      const rMax = radiusAt(u);
      // 主要贴在表面，少量向内
      const r = rMax * (rnd() < 0.82 ? 0.97 + rnd() * 0.05 : Math.pow(rnd(), 0.6) * 0.9);
      aPos[i * 3] = Math.cos(ang) * r;
      aPos[i * 3 + 1] = TREE.H * u;
      aPos[i * 3 + 2] = Math.sin(ang) * r;

      aNormal[i * 3] = Math.cos(ang);
      aNormal[i * 3 + 1] = (rnd() - 0.5) * 0.5;
      aNormal[i * 3 + 2] = Math.sin(ang);

      const s = 0.06 + rnd() * 0.075;
      aSize[i * 2] = s;
      aSize[i * 2 + 1] = s * (0.9 + rnd() * 0.2);
      aRot[i] = rnd() * TAU;
      aPhase[i] = rnd();
      aBorder[i] = 0.0;
      aFade[i] = (0.5 + rnd() * 0.5) * Math.min(1, Math.max(0, (u - 0.02) / 0.1));

      // 取照片里的随机小窗口，形成马赛克碎屑
      const p = pics[Math.floor(rnd() * pics.length)];
      const win = 0.22;
      const ox = p[0] + rnd() * (p[2] - p[2] * win);
      const oy = p[1] + rnd() * (p[3] - p[3] * win);
      aAtlas[i * 4] = ox;
      aAtlas[i * 4 + 1] = oy;
      aAtlas[i * 4 + 2] = p[2] * win;
      aAtlas[i * 4 + 3] = p[3] * win;
    }

    this.mosaicMesh.geometry.dispose();
    this.mosaicMesh.geometry = this._instancedGeo([
      ['aPos', aPos, 3], ['aNormal', aNormal, 3], ['aSize', aSize, 2],
      ['aRot', aRot, 1], ['aPhase', aPhase, 1], ['aBorder', aBorder, 1],
      ['aFade', aFade, 1], ['aAtlas', aAtlas, 4],
    ], count);
  }

  setMode(mode) {
    this.mode = mode;
    this.rebuild();
  }

  setTurns(t) {
    this.turns = t;
    this.rebuild();
  }

  update(dt, { expand = 0, morph = 0, reveal = 1 } = {}) {
    this.time += dt;
    this.uniforms.uTime.value = this.time;
    this.uniforms.uExpand.value = expand;
    this.uniforms.uMorph.value = morph;
    this.uniforms.uReveal.value = reveal;
    // 张开手掌时照片向外飞散一点（靠 billboard 值做出“飘开”感）
    this.uniforms.uBillboard.value = 0.85 + expand * 0.12;
    this.uniforms.uOpacity.value = 1.0 - expand * 0.15;
    this.framesMesh.scale.setScalar(1);
  }
}

// ---------------- helpers ----------------
// 旧的 cover 裁切（现在不用了，保留以免其它地方引用）
function drawCover(ctx, img, dx, dy, dw, dh) {
  const iw = img.width || img.videoWidth;
  const ih = img.height || img.videoHeight;
  const scale = Math.max(dw / iw, dh / ih);
  const sw = dw / scale, sh = dh / scale;
  const sx = (iw - sw) / 2, sy = (ih - sh) / 2;
  ctx.save();
  ctx.beginPath();
  ctx.rect(dx, dy, dw, dh);
  ctx.clip();
  ctx.drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh);
  ctx.restore();
}

function loadImageFile(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = (e) => { URL.revokeObjectURL(url); reject(e); };
    img.src = url;
  });
}

function blobToImage(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = (e) => { URL.revokeObjectURL(url); reject(e); };
    img.src = url;
  });
}
