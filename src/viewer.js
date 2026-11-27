// 3D 照片卡：照片以一块带白边的卡片"旋转出场"，浮在粒子场景里，背景照常运行
import * as THREE from 'three';

let scene = null;
let camera = null;

let root = null;        // 整个卡片组
let cardMat = null;
let cardMesh = null;
let glowSprite = null;
let haloRing = null;
let sparkles = null;
let sparkleMat = null;

let tex = null;

const state = {
  open: false,
  t: 0,             // 0 隐藏 → 1 完全出现
  images: [],
  index: 0,
  onClose: null,
  time: 0,
};

const DIST = 8.2;   // 卡片到相机的距离

function makeGlowTexture() {
  const s = 256;
  const c = document.createElement('canvas');
  c.width = c.height = s;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
  g.addColorStop(0, 'rgba(255,255,255,0.85)');
  g.addColorStop(0.25, 'rgba(255,246,224,0.35)');
  g.addColorStop(0.6, 'rgba(255,230,180,0.08)');
  g.addColorStop(1, 'rgba(255,230,180,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, s, s);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function makeRingTexture() {
  const s = 512;
  const c = document.createElement('canvas');
  c.width = c.height = s;
  const ctx = c.getContext('2d');
  const cx = s / 2;
  // 双层光环
  for (const [r, w, a] of [[0.40, 0.012, 0.55], [0.46, 0.006, 0.35]]) {
    const g = ctx.createRadialGradient(cx, cx, cx * (r - w * 4), cx, cx, cx * (r + w * 4));
    g.addColorStop(0, 'rgba(255,236,190,0)');
    g.addColorStop(0.5, `rgba(255,240,205,${a})`);
    g.addColorStop(1, 'rgba(255,236,190,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(cx, cx, cx * (r + w * 4), 0, Math.PI * 2);
    ctx.arc(cx, cx, Math.max(1, cx * (r - w * 4)), 0, Math.PI * 2, true);
    ctx.fill();
  }
  // 环上的小刻点
  ctx.fillStyle = 'rgba(255,246,220,0.55)';
  for (let i = 0; i < 40; i++) {
    const a = (i / 40) * Math.PI * 2;
    const rr = cx * 0.43;
    ctx.beginPath();
    ctx.arc(cx + Math.cos(a) * rr, cx + Math.sin(a) * rr, 2.2, 0, Math.PI * 2);
    ctx.fill();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// 把照片画成"白边相纸"，返回画布与宽高比
function makeCardCanvas(src) {
  const iw = src.width || src.videoWidth;
  const ih = src.height || src.videoHeight;
  const LONG = 1024;
  const s = LONG / Math.max(iw, ih);
  const pw = Math.max(1, Math.round(iw * s));
  const ph = Math.max(1, Math.round(ih * s));
  const pad = Math.round(LONG * 0.038);

  const c = document.createElement('canvas');
  c.width = pw + pad * 2;
  c.height = ph + pad * 2;
  const ctx = c.getContext('2d');

  // 相纸底色（略带暖调）
  const bg = ctx.createLinearGradient(0, 0, c.width, c.height);
  bg.addColorStop(0, '#f3ecdd');
  bg.addColorStop(0.5, '#fbf7ee');
  bg.addColorStop(1, '#e6dcc8');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, c.width, c.height);

  // 照片
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, pad, pad, pw, ph);

  // 照片内描边，让边缘更清晰
  ctx.strokeStyle = 'rgba(0,0,0,0.18)';
  ctx.lineWidth = Math.max(1, Math.round(pad * 0.12));
  ctx.strokeRect(pad, pad, pw, ph);

  return { canvas: c, aspect: pw / ph };
}

function applyTexture(src) {
  const { canvas, aspect } = makeCardCanvas(src);
  if (tex) tex.dispose();
  tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  cardMat.map = tex;
  cardMat.needsUpdate = true;

  // 卡片尺寸：长边固定，短边按比例
  const LONG = 3.05;
  let w, h;
  if (aspect >= 1) { w = LONG; h = LONG / aspect; } else { h = LONG; w = LONG * aspect; }
  cardMesh.scale.set(w, h, 1);
  // 光晕随卡片大小稍微铺开
  glowSprite.scale.setScalar(Math.max(w, h) * 1.9);
  if (haloRing) haloRing.scale.setScalar(Math.max(w, h) * 1.85);
  layoutSparkles(Math.max(w, h));
}

function layoutSparkles(radius) {
  if (!sparkles) return;
  const n = 72;
  const pos = new Float32Array(n * 3);
  const ph = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + Math.random() * 0.6;
    const r = radius * (0.55 + Math.random() * 0.5);
    pos[i * 3] = Math.cos(a) * r;
    pos[i * 3 + 1] = Math.sin(a) * r * 0.72;
    pos[i * 3 + 2] = (Math.random() - 0.5) * 0.5;
    ph[i] = Math.random();
  }
  sparkles.geometry.dispose();
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('aPhase', new THREE.BufferAttribute(ph, 1));
  sparkles.geometry = g;
}

export function initViewer({ scene: sc, camera: cam, pixelRatio = 1 }) {
  scene = sc;
  camera = cam;

  root = new THREE.Group();
  root.visible = false;
  root.frustumCulled = false;
  scene.add(root);

  // 卡片本体
  cardMat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 1,
    side: THREE.DoubleSide,
    depthWrite: false,
    depthTest: true,
    toneMapped: false,
  });
  cardMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), cardMat);
  cardMesh.renderOrder = 20;
  cardMesh.frustumCulled = false;
  root.add(cardMesh);

  // 背后的柔光
  glowSprite = new THREE.Sprite(new THREE.SpriteMaterial({
    map: makeGlowTexture(),
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    depthTest: false,
    opacity: 0,
  }));
  glowSprite.renderOrder = 19;
  root.add(glowSprite);

  // 缓慢旋转的金色光环
  haloRing = new THREE.Sprite(new THREE.SpriteMaterial({
    map: makeRingTexture(),
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    depthTest: false,
    opacity: 0,
  }));
  haloRing.renderOrder = 18;
  root.add(haloRing);

  // 环绕的小星屑
  sparkleMat = new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uPixelRatio: { value: pixelRatio } },
    vertexShader: /* glsl */ `
      uniform float uTime, uPixelRatio;
      attribute float aPhase;
      varying float vA;
      void main() {
        vec3 p = position;
        float a = uTime * 0.35 + aPhase * 6.2831;
        p.xy += vec2(cos(a), sin(a)) * 0.12;
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        gl_Position = projectionMatrix * mv;
        float tw = 0.5 + 0.5 * sin(uTime * 3.0 + aPhase * 12.0);
        gl_PointSize = clamp((3.0 + 6.0 * tw) * uPixelRatio * (10.0 / max(-mv.z, 0.6)), 1.0, 14.0);
        vA = 0.25 + 0.75 * tw;
      }
    `,
    fragmentShader: /* glsl */ `
      varying float vA;
      void main() {
        vec2 q = gl_PointCoord - 0.5;
        float a = pow(smoothstep(0.5, 0.0, length(q)), 2.0) * vA;
        if (a < 0.01) discard;
        gl_FragColor = vec4(vec3(1.6, 1.55, 1.35), a);
      }
    `,
    transparent: true,
    depthWrite: false,
    depthTest: false,
    blending: THREE.AdditiveBlending,
  });
  sparkles = new THREE.Points(new THREE.BufferGeometry(), sparkleMat);
  sparkles.frustumCulled = false;
  sparkles.renderOrder = 21;
  root.add(sparkles);

  // 键盘
  window.addEventListener('keydown', (e) => {
    if (!state.open) return;
    if (e.key === 'Escape') closeViewer();
    else if (e.key === 'ArrowRight') viewerNext();
    else if (e.key === 'ArrowLeft') viewerPrev();
  });

  return true;
}

// 相机正前方的位置（卡片始终在视野中央偏上一点）
function placeInFront(out) {
  const fwd = new THREE.Vector3();
  camera.getWorldDirection(fwd);
  const up = new THREE.Vector3(0, 1, 0);
  const right = new THREE.Vector3().crossVectors(fwd, up).normalize();
  // 略偏左，给右侧面板让位
  out.copy(camera.position)
    .addScaledVector(fwd, DIST)
    .addScaledVector(up, 0.1)
    .addScaledVector(right, -0.62);
  return out;
}

export function openViewer(images, startIndex = 0, onClose) {
  if (!images || !images.length || !root) return false;
  state.images = images;
  state.index = Math.max(0, Math.min(images.length - 1, startIndex | 0));
  state.open = true;
  state.onClose = onClose || null;
  root.visible = true;
  applyTexture(images[state.index]);
  return true;
}

export function closeViewer() {
  if (!state.open) return;
  state.open = false;
  if (state.onClose) state.onClose();
}

export function viewerOpen() { return state.open; }

export function viewerNext() {
  if (!state.open || state.images.length < 2) return;
  state.index = (state.index + 1) % state.images.length;
  applyTexture(state.images[state.index]);
}

export function viewerPrev() {
  if (!state.open || state.images.length < 2) return;
  state.index = (state.index - 1 + state.images.length) % state.images.length;
  applyTexture(state.images[state.index]);
}

const _tmp = new THREE.Vector3();

export function updateViewer(dt) {
  if (!root) return;
  state.time += dt;

  // t：出现/收回的进度
  const target = state.open ? 1 : 0;
  const k = state.open ? 7.5 : 9.0;
  state.t += (target - state.t) * (1 - Math.exp(-k * dt));

  if (!state.open && state.t < 0.01) {
    root.visible = false;
    return;
  }
  root.visible = true;

  const t = Math.min(1, state.t);

  // 位置：从树的中心一路"飞"到镜头前
  placeInFront(_tmp);
  const from = new THREE.Vector3(0, 3.2, 0);
  const p = from.clone().lerp(_tmp, t * t * (3 - 2 * t));
  root.position.copy(p);

  // 朝向：先跟随相机（保证正对镜头），再叠加"入场旋转 + 轻微摆动"
  root.quaternion.copy(camera.quaternion);
  root.rotateY((1 - t) * -1.35 + Math.sin(state.time * 0.7) * 0.05 - 0.1);
  root.rotateX((1 - t) * 0.55 + Math.sin(state.time * 0.9) * 0.018);
  root.rotateZ((1 - t) * 0.18);

  // 缩放：回弹
  const back = 1 - t;
  const ease = 1 + 0.22 * Math.sin(Math.PI * Math.min(1, t)) * (1 - t * 0.4); // 轻微过冲
  const s = Math.max(0.001, t * ease);
  root.scale.setScalar(s * (1 + 0.012 * Math.sin(state.time * 1.7)));

  // 透明度
  cardMat.opacity = Math.min(1, t * 1.5);
  glowSprite.material.opacity = Math.min(1, t * 1.4) * 0.55 * (0.85 + 0.15 * Math.sin(state.time * 2.2));
  haloRing.material.opacity = Math.min(1, t * 1.3) * 0.5;
  haloRing.material.rotation = state.time * 0.22;
  sparkleMat.uniforms.uTime.value = state.time;
  if (sparkles.material) sparkles.material.opacity = 1;
  sparkles.scale.setScalar(0.9 + 0.1 * Math.sin(state.time * 1.3));

  void back;
}
