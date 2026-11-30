import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';

import { THEMES, THEME_LIST } from './themes.js';
import { ChristmasTree, TREE, radiusAt, makeGlowTexture } from './tree.js';
import { PhotoManager } from './photos.js';
import { Ground } from './ground.js';
import { Sky, Dust } from './sky.js';
import { Fireworks } from './fireworks.js';
import { HandTracker, GestureEngine, makeMockHand, friendlyGestureError } from './hands.js';
import { clamp, damp, smoothstep, lerp } from './utils.js';
import { setupUI } from './ui.js';
import { loadImagesFromFiles, cropImages } from './cropper.js';
import { FORMATIONS } from './formations.js';
import { openViewer, closeViewer, viewerOpen, viewerNext, viewerPrev, initViewer, updateViewer } from './viewer.js';
import { createComet } from './comet.js';
import { setWritingMode, writingActive, feedPen, tickAutoRecognize } from './writing.js';

// 收集运行期错误，便于排查（也可在控制台查看）
window.__errors = [];
window.addEventListener('error', (e) => window.__errors.push(String(e.message)));
window.addEventListener('unhandledrejection', (e) => window.__errors.push('rejection: ' + (e.reason && e.reason.message ? e.reason.message : e.reason)));

// ---------- 全局状态 ----------
const state = {
  themeId: 'classic',
  density: 48000,
  turns: 2.6,
  sizeScale: 1.0,
  bloom: 0.45,
  hue: 0,
  dust: 0.6,
  spin: 0.25,
  sens: 1.2,          // 旋转灵敏度（手轻轻一动 → 转多快）
  morphK: 1.0,        // 形态过渡速度（1 = 默认）
  writingGesture: false,  // 单指写字手势（默认关闭，防误触）
  showCam: true,          // 摄像头小窗是否显示（独立于 H）
  beautyOn: true,         // 摄像头美颜
  beauty: 0.55,           // 美颜强度 0..1
  introEnabled: true,     // 开场生成动画
  reveal: 1,              // 当前生成进度 0..1
  photoMode: 'frames',
  greeting: 'Merry Christmas',
  exposure: 0.95,
  treeBright: 0.38,
  mockGesture: null,   // 合成手势：open / fist / pinch
  formation: 0,        // 0 树 / 1 星云 / 2 花环 / 3 爱心
  autoMorph: true,     // 手势张开时自动切星云
  bloomThreshold: 0.78,
  bloomRadius: 0.28,
  forceExpand: 0,   // 调试用：强制固化的爆发程度
};

// ---------- 渲染器 ----------
const canvas = document.getElementById('stage');
const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: true,
  alpha: false,
  powerPreference: 'high-performance',
  preserveDrawingBuffer: true,
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setClearColor(0x000000, 1);
renderer.toneMapping = THREE.NoToneMapping;   // 色调映射放在 GradePass 里做
renderer.outputColorSpace = THREE.SRGBColorSpace;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x000000);

const camera = new THREE.PerspectiveCamera(42, window.innerWidth / window.innerHeight, 0.1, 200);

// ---------- 相机轨道 ----------
const orbit = {
  theta: 0.0,
  phi: 1.40,
  radius: 14.2,
  target: new THREE.Vector3(0, 2.55, 0),
  dragTheta: 0,
  dragPhi: 0,
};

const DEFAULT_RADIUS = orbit.radius;   // 默认机位（双手离开后回到这里）
let gestureZoom = false;               // 当前缩放是否由手势接管

function applyCamera() {
  const phi = clamp(orbit.phi + orbit.dragPhi, 0.55, 1.62);
  const theta = orbit.theta + orbit.dragTheta;
  const r = orbit.radius;
  camera.position.set(
    Math.sin(phi) * Math.sin(theta) * r,
    orbit.target.y + Math.cos(phi) * r,
    Math.sin(phi) * Math.cos(theta) * r,
  );
  camera.lookAt(orbit.target);
}
applyCamera();

// ---------- 场景内容 ----------
let theme = THEMES[state.themeId];
const tree = new ChristmasTree(scene, theme);
tree.setCamera(camera);
tree.setDensity(state.density);
tree.setTurns(state.turns);

const ground = new Ground(scene, theme);
const sky = new Sky(scene, theme);
const dust = new Dust(scene, theme);
const photos = new PhotoManager(scene, tree.group, theme);
photos.mode = state.photoMode;
tree.setRibbonDim(state.photoMode === 'frames' ? 1 : 0.5);
photos.setTurns(state.turns);
photos.rebuild();
const fireworks = new Fireworks(scene);

// 3D 照片卡
initViewer({ scene, camera, pixelRatio: Math.min(window.devicePixelRatio || 1, 2) });

// 开场彗星（沿螺旋缎带飞行）
const comet = createComet(scene, {
  H: TREE.H,
  radiusAt,
  turns: () => tree.getTurns(),
});

// ---------- 后处理 ----------
const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));

const bloomPass = new UnrealBloomPass(
  new THREE.Vector2(window.innerWidth, window.innerHeight),
  0.45,   // strength
  0.34,   // radius
  0.72,   // threshold
);
composer.addPass(bloomPass);

const GradeShader = {
  uniforms: {
    tDiffuse: { value: null },
    uExposure: { value: 1.0 },
    uTime: { value: 0 },
    uVignette: { value: 1.0 },
    uGrain: { value: 0.035 },
    uAberration: { value: 0.0035 },
    uContrast: { value: 1.12 },
    uResolution: { value: new THREE.Vector2(window.innerWidth, window.innerHeight) },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uExposure, uTime, uVignette, uGrain, uAberration, uContrast;
    uniform vec2 uResolution;
    varying vec2 vUv;

    vec3 aces(vec3 x) {
      // Narkowicz 近似 ACES
      float a = 2.51, b = 0.03, c = 2.43, d = 0.59, e = 0.14;
      return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
    }

    void main() {
      vec2 uv = vUv;
      vec2 d = uv - 0.5;
      float r2 = dot(d, d);

      // 轻微色散
      float ab = uAberration * r2 * 4.0;
      vec3 col;
      col.r = texture2D(tDiffuse, uv + d * ab).r;
      col.g = texture2D(tDiffuse, uv).g;
      col.b = texture2D(tDiffuse, uv - d * ab).b;

      col *= uExposure;
      col = aces(col);
      col = pow(col, vec3(1.0 / 2.2));
      // 轻微 S 曲线，让黑色更黑、亮点更亮
      col = clamp((col - 0.5) * uContrast + 0.5, 0.0, 4.0);

      // 暗角
      float vig = 1.0 - smoothstep(0.18, 0.95, r2 * 1.45) * 0.85;
      col *= mix(1.0, vig, uVignette);

      // 胶片颗粒
      float n = fract(sin(dot(uv * uResolution + uTime * 37.0, vec2(12.9898, 78.233))) * 43758.5453);
      col += (n - 0.5) * uGrain;

      gl_FragColor = vec4(max(col, 0.0), 1.0);
    }
  `,
};
const gradePass = new ShaderPass(GradeShader);
composer.addPass(gradePass);

// ---------- 手势 ----------
const handTracker = new HandTracker({
  video: document.getElementById('cam'),
  canvas: document.getElementById('hand-canvas'),
  onStatus: (msg) => toast(msg, 1800),
});
const gestures = new GestureEngine();

// 👌 按住 OK 看照片：每捏一次换下一张，松开就回到粒子云
let viewerIdx = -1;
gestures.onOkStart = () => {
  if (writingActive()) return;
  if (!photos.images.length) { toast('先上传照片再看', 1600); return; }
  viewerIdx = (viewerIdx + 1) % photos.images.length;
  openViewer(photos.images, viewerIdx, () => {});
};
gestures.onOkEnd = () => {
  if (viewerOpen()) closeViewer();
};

// 手指数量 → 粒子形态：☝️写字 / ✌️爱心 / 🤟花环 / 🖐星光云 / ✊圣诞树
let lastBurstAt = 0;
gestures.onPose = (pose) => {
  const now = performance.now();

  // 🤟 食指+小指伸出、中指/无名指收起 = 放烟花
  if (pose === 'love' && now - lastBurstAt > 1000) {
    lastBurstAt = now;
    burstMagic(0.9);
  }

  // 单指：进入写字模式（优先于形态切换）
  if (pose === 'one') {
    if (!writingActive()) {
      setWritingMode(true, (text) => ui.setGreeting(text));
      state.writing = true;
      toast('写字模式：用食指尖在空中写英文', 2600);
    }
    return;
  }
  // 写字时比其它手势不切形态，避免误触
  if (writingActive()) return;
  if (!state.autoMorph) return;

  if (pose === 'two') setFormation(3, true);        // ✌️ 比心 → 爱心
  else if (pose === 'three') setFormation(2, true); // 🤟 → 花环
  else if (pose === 'four') {
    // 🖐 星光云 + 快速自转 + 爆开特效
    setFormation(1, true);
    kickSpin(5.2, 2.8);
    burstSpectacle(0.95);
  }
  else if (pose === 'fist') setFormation(0, true);  // ✊ → 圣诞树
};

// 手离开画面 → 回到默认状态：圣诞树
gestures.onHandLost = () => {
  if (state.formation !== 0) setFormation(0, true);
  if (viewerOpen()) closeViewer();
};

// 无摄像头时的合成手势（键盘 1 / 2 / 3，0 关闭）
function setMockGesture(kind) {
  state.mockGesture = kind;
  ui.setHandOn(!!kind);
  // 关掉模拟/关掉摄像头时：复位手势边沿状态，并把星云收回圣诞树
  if (!kind) {
    gestures.reset();
    if (state.autoMorph && state.formation === 1) setFormation(0, true);
  }
  if (kind) {
    const label = { one: '单指·写字', two: '双指·爱心', three: '三指·花环', four: '张开·星光云', fist: '握拳·圣诞树', pinch: '捏合·看照片' }[kind] || kind;
    toast('模拟手势：' + label, 1600);
  } else {
    toast('已关闭模拟手势', 1200);
  }
}

// ---------- 烟花 / 魔法爆发 ----------
function burstMagic(strength = 0.85, at = null) {
  explode(strength);
  const colors = theme.firework;
  const n = 1;
  for (let i = 0; i < n; i++) {
    const pos = at
      ? at.clone()
      : new THREE.Vector3((Math.random() - 0.5) * 5, 3.4 + Math.random() * 3.2, (Math.random() - 0.5) * 3);
    fireworks.spawn(pos, colors, 170, 1.0);
  }
}

// ---------- 爆发动画 ----------
const explode = (() => {
  let t = 999, dur = 1.9, power = 1;
  function go(p = 1) {
    t = 0; power = p;
    // 配几发烟花
    const colors = theme.firework;
    for (let i = 0; i < 3; i++) {
      fireworks.spawn(
        new THREE.Vector3((Math.random() - 0.5) * 5, 3.2 + Math.random() * 3.4, (Math.random() - 0.5) * 3),
        colors, 150, 0.9,
      );
    }
  }
  go.update = (dt) => {
    t += dt;
    const k = clamp(t / dur, 0, 1);
    const rise = smoothstep(0, 0.2, k);
    const fall = 1 - smoothstep(0.35, 1.0, k);
    return (rise * fall) * power;
  };
  go.reset = () => { t = 999; };
  return go;
})();

// ---------- 交互：鼠标 / 触摸 ----------
let dragging = false;
let lastX = 0, lastY = 0, downX = 0, downY = 0, downT = 0;
let lastInteract = -999;

canvas.addEventListener('pointerdown', (e) => {
  dragging = true;
  lastX = downX = e.clientX;
  lastY = downY = e.clientY;
  downT = performance.now();
  try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* 合成事件没有真实 pointerId */ }
  lastInteract = performance.now();
});

canvas.addEventListener('pointermove', (e) => {
  if (!dragging) return;
  const dx = e.clientX - lastX;
  const dy = e.clientY - lastY;
  lastX = e.clientX;
  lastY = e.clientY;
  orbit.dragTheta -= dx * 0.0055;
  orbit.dragPhi = clamp(orbit.dragPhi - dy * 0.0038, -0.7, 0.32);
  lastInteract = performance.now();
});

canvas.addEventListener('pointerup', (e) => {
  dragging = false;
  const moved = Math.hypot(e.clientX - downX, e.clientY - downY);
  const dt = performance.now() - downT;
  if (moved < 8 && dt < 420 && viewerOpen()) {
    // 看图状态下，单击切换下一张
    viewerNext();
    return;
  }
  if (moved < 8 && dt < 420) {
    // 单击：在指针位置放一发烟花
    const ndc = new THREE.Vector3(
      (e.clientX / window.innerWidth) * 2 - 1,
      -(e.clientY / window.innerHeight) * 2 + 1,
      0.5,
    );
    ndc.unproject(camera);
    const dir = ndc.sub(camera.position).normalize();
    const pt = camera.position.clone().add(dir.multiplyScalar(12));
    burstMagic(0.75, pt);
  }
});

canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  orbit.radius = clamp(orbit.radius + e.deltaY * 0.012, 7.2, 22);
  gestureZoom = false;              // 用户手动缩放，不再自动回位
  lastInteract = performance.now();
}, { passive: false });

// 双指缩放
let pinchDist = 0;
canvas.addEventListener('touchmove', (e) => {
  if (e.touches.length === 2) {
    const [a, b] = e.touches;
    const d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    if (pinchDist) orbit.radius = clamp(orbit.radius + (pinchDist - d) * 0.02, 7.2, 22);
    pinchDist = d;
  }
}, { passive: true });
canvas.addEventListener('touchend', () => { pinchDist = 0; });

// ---------- 爆发特效：冲击波 + 闪光 + 快速自转 ----------
const shockMat = new THREE.MeshBasicMaterial({
  color: 0xfff2d2, transparent: true, opacity: 0,
  blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
  depthWrite: false, depthTest: false,
});
const shock = new THREE.Mesh(new THREE.RingGeometry(0.88, 1.0, 96), shockMat);
shock.rotation.x = -Math.PI / 2;
shock.position.y = 0.05;
shock.visible = false;
shock.renderOrder = 5;
scene.add(shock);

// 第二圈：稍晚出发、扩得更快，叠出层次
const shockMat2 = shockMat.clone();
shockMat2.color = new THREE.Color(0xa8e8ff);
const shock2 = new THREE.Mesh(shock.geometry, shockMat2);
shock2.rotation.x = -Math.PI / 2;
shock2.position.y = 0.05;
shock2.visible = false;
shock2.renderOrder = 5;
scene.add(shock2);

let shockT = 0;
let shock2T = -1;
let bloomPulse = 0;

// 正对镜头的爆闪（贴地冲击波在浅角度看不清，用一层爆闪补足）
const flashMat = new THREE.SpriteMaterial({
  map: makeGlowTexture(256),
  transparent: true, opacity: 0,
  blending: THREE.AdditiveBlending,
  depthWrite: false, depthTest: false,
});
const flash = new THREE.Sprite(flashMat);
flash.position.set(0, 2.4, 0);
flash.scale.setScalar(0.1);
flash.visible = false;
flash.renderOrder = 6;
scene.add(flash);
let flashT = -1;
const SHOCK_DUR = 1.6;

// 快速自转（会自然减速停下）
const spinBoost = { t: 0, dur: 0, speed: 0 };
function kickSpin(speed = 5.2, dur = 2.8) {
  spinBoost.t = 0;
  spinBoost.speed = speed;
  spinBoost.dur = dur;
}

// 一次"炸开"的全套特效
function burstSpectacle(strength = 1) {
  explode(strength);
  shockT = 0.0001;
  shock.visible = true;
  shock2T = -0.16;                 // 延迟 0.16s 出发
  shock2.visible = true;
  flashT = 0.0001;
  flash.visible = true;
  bloomPulse = 1;
  // 四向烟花，把爆点铺满一圈
  const cols = theme.firework;
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + Math.random() * 0.4;
    const pos = new THREE.Vector3(
      Math.cos(a) * (2.6 + Math.random() * 1.6),
      1.8 + Math.random() * 3.6,
      Math.sin(a) * (2.6 + Math.random() * 1.6),
    );
    fireworks.spawn(pos, cols, 150, 1.0);
  }
}

// ---------- 开场生成动画 ----------
const intro = { active: false, t: 0, dur: 2.6 };
let booted = false;

function playIntro(dur = 2.6) {
  if (!state.introEnabled) { intro.active = false; state.reveal = 1; applyReveal(1); return; }
  intro.active = true;
  intro.t = 0;
  intro.dur = dur;
}

function applyReveal(v) {
  state.reveal = v;
  tree.setReveal(v);
}

// ---------- 粒子形态 ----------
function setFormation(index, byGesture = false) {
  const i = Math.max(0, Math.min(3, index | 0));
  if (i === state.formation && !byGesture) return;
  state.formation = i;
  tree.setFormation(i);
  const info = FORMATIONS[i];
  ui.setFormation(i, info);
  if (!byGesture) toast(info.icon + ' ' + info.name + ' · ' + info.caption, 1800);
}

// ---------- 主题切换 ----------
function applyTheme(id) {
  state.themeId = id;
  const replay = booted;
  theme = THEMES[id];
  tree.setTheme(theme);
  ground.setTheme(theme);
  sky.setTheme(theme);
  photos.setTheme(theme);
  bloomPass.strength = 0.45 * theme.bloom;
  bloomPass.threshold = 0.78;
  if (replay) playIntro(1.9);
  gradePass.uniforms.uExposure.value = theme.exposure;
  state.bloom = bloomPass.strength;
}

// ---------- UI ----------
const ui = setupUI({
  state,
  themes: THEME_LIST,
  onTheme: (id) => applyTheme(id),
  onDensity: (v) => { state.density = v; tree.setDensity(v); },
  onTurns: (v) => { state.turns = v; tree.setRibbonTurns(v); photos.setTurns(v); },
  onSize: (v) => { state.sizeScale = v; tree.uniforms.uSize.value = v; },
  onBloom: (v) => { state.bloom = v; bloomPass.strength = v; },
  onHue: (v) => { state.hue = v; tree.uniforms.uHue.value = v * Math.PI * 2; },
  onDust: (v) => { state.dust = v; dust.amount = v; },
  onSpin: (v) => { state.spin = v; },
  onSens: (v) => { state.sens = v; gestures.setRotationSensitivity(v); },
  onMorphK: (v) => { state.morphK = v; tree.setMorphSpeedK(v); },
  onFormation: (i) => setFormation(i),
  onResetParams: (d) => {
    state.density = d.density; tree.setDensity(d.density);
    state.turns = d.turns; tree.setRibbonTurns(d.turns); photos.setTurns(d.turns);
    state.sizeScale = d.size; tree.uniforms.uSize.value = d.size;
    state.bloom = d.bloom; bloomPass.strength = d.bloom;
    state.hue = d.hue; tree.uniforms.uHue.value = d.hue * Math.PI * 2;
    state.dust = d.dust; dust.amount = d.dust;
    state.spin = d.spin;
    state.sens = d.sens; gestures.setRotationSensitivity(d.sens);
    state.morphK = d.morph; tree.setMorphSpeedK(d.morph);
    toast('已恢复推荐参数', 1600);
  },
  onCamToggle: () => {
    state.showCam = !state.showCam;
    ui.setCamVisible(state.showCam);
ui.setBeautyLabel(state.beautyOn);
handTracker.beauty = { on: state.beautyOn, strength: state.beauty };
    toast(state.showCam ? '摄像头小窗：显示' : '摄像头小窗：隐藏（按 C 也可切换）', 1600);
  },
  onBeautyToggle: () => {
    state.beautyOn = !state.beautyOn;
    handTracker.beauty.on = state.beautyOn;
    ui.setBeautyLabel(state.beautyOn);
    toast(state.beautyOn ? '美颜：开（可调强度）' : '美颜：关 · 原相机直出', 1600);
  },
  onBeauty: (v) => {
    state.beauty = v;
    handTracker.beauty.strength = v;
    if (v > 0 && !state.beautyOn) { state.beautyOn = true; handTracker.beauty.on = true; ui.setBeautyLabel(true); }
  },
  onIntroToggle: () => {
    state.introEnabled = !state.introEnabled;
    ui.setIntroLabel(state.introEnabled);
    if (state.introEnabled) playIntro(2.2);
    else { intro.active = false; applyReveal(1); comet.reset(); }
    toast(state.introEnabled ? '开场动画：开' : '开场动画：关', 1500);
  },
  onWritingGesture: (on) => {
    state.writingGesture = on;
    gestures.allowWritingPose = on;
    if (!on && writingActive()) setWritingMode(false);
    toast(on ? '单指写字手势：已开启（仍有 0.32s 稳定期）' : '单指写字手势：已关闭', 2200);
  },
  onWriting: () => {
    const on = !writingActive();
    setWritingMode(on, (text) => ui.setGreeting(text));
    state.writing = on;
  },
  onPhotoMode: (m) => { state.photoMode = m; photos.setMode(m); tree.setRibbonDim(m === 'frames' ? 1 : 0.5); },
  getPhotos: () => photos.images.slice(0, photos.used),
  onDeletePhoto: (i) => {
    if (viewerOpen()) closeViewer();
    if (photos.removeAt(i)) {
      toast('已删除一张照片', 1500);
      ui.refreshTray();
    }
  },
  onAddPhoto: () => document.getElementById('file').click(),
  onPhotos: async (files) => {
    const imgs = await loadImagesFromFiles(files);
    if (!imgs.length) return 0;
    const cropped = await cropImages(imgs);   // 用户自己拖拽/缩放决定取景
    if (!cropped.length) return 0;
    const wasDemo = photos.isDemo;
    const n = photos.addCanvases(cropped);
    if (wasDemo) toast('示例照片已替换为你的 ' + n + ' 张', 2200);
    return n;
  },
  onDemoPhotos: () => photos.loadDemo(),
  onHandToggle: async () => {
    if (handTracker.running) {
      handTracker.stop();
      gestures.reset();
      ui.setHandOn(false);
      if (state.autoMorph && state.formation === 1) setFormation(0, true);
      toast('手势已关闭', 1500);
    } else {
      try {
        await handTracker.start();
        ui.setHandOn(true);
        toast('手势操控已开启 ✋', 2000);
      } catch (err) {
        console.error('[gesture] 初始化失败:', err);
        const msg = friendlyGestureError(err);
        toast(msg, 4200);
        ui.setHandOn(false);
        handTracker.dispose();
        // 模型/摄像头不可用时，给出可玩下去的替代方案
        if (/模型|engine|wasm/i.test(msg)) {
          setTimeout(() => toast('可以先用键盘 1 / 2 / 3 预览手势效果', 4200), 1200);
        }
      }
    }
  },
  onExplode: () => explode(1.0),
  onShot: () => saveShot(),
  onGreeting: (text) => {
    state.greeting = text || 'Merry Christmas';
    const el = document.getElementById('greet-main');
    el.textContent = state.greeting;
    fitGreeting(el);
  },
});

function openPhotoViewer(index = 0) {
  if (!photos.images.length) { toast('先上传照片再看', 1600); return; }
  openViewer(photos.images, index, () => {});
}

gestures.setRotationSensitivity(state.sens);
gestures.allowWritingPose = state.writingGesture;
tree.setMorphSpeedK(state.morphK);

initHudDrag();

ui.syncFromState();
ui.setCamVisible(state.showCam);
ui.setBeautyLabel(state.beautyOn);
handTracker.beauty = { on: state.beautyOn, strength: state.beauty };
ui.setIntroLabel(state.introEnabled);
photos.onChange = (n) => { ui.setPhotoCount(n); ui.refreshTray(); };
ui.setPhotoCount(photos.used);
ui.refreshTray();

// ---------- 截图 ----------
function saveShot() {
  composer.render();
  const url = canvas.toDataURL('image/png');
  const a = document.createElement('a');
  a.href = url;
  a.download = `christmas-tree-${Date.now()}.png`;
  a.click();
  toast('已保存图片 📷', 1800);
}

// 祝福语太长时自动缩小字号，保证一行放得下
function fitGreeting(el) {
  const max = Math.min(window.innerWidth * 0.62, 900);
  let size = Math.min(72, Math.max(34, window.innerWidth * 0.046));
  el.style.fontSize = size + 'px';
  let guard = 0;
  while (el.scrollWidth > max && size > 18 && guard++ < 40) {
    size -= 2;
    el.style.fontSize = size + 'px';
  }
}

// ---------- Toast ----------
let toastTimer = 0;
const toastEl = document.getElementById('toast');
function toast(msg, ms = 2000) {
  // 兜底：任何超长报错都不允许撑破页面
  let text = String(msg == null ? '' : msg);
  if (text.length > 120) text = text.slice(0, 118) + '…';
  toastEl.textContent = text;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), ms);
}

// ---------- 摄像头小窗：自由拖动 ----------
function initHudDrag() {
  const hud = document.getElementById('hud');
  if (!hud) return;
  const KEY = 'xmas.hudPos';

  const place = (left, top) => {
    hud.style.left = Math.round(left) + 'px';
    hud.style.top = Math.round(top) + 'px';
    hud.style.bottom = 'auto';
    hud.style.right = 'auto';
  };

  const clamp = (left, top) => {
    const w = hud.offsetWidth || 218;
    const h = hud.offsetHeight || 220;
    return [
      Math.min(Math.max(0, left), Math.max(0, window.innerWidth - w)),
      Math.min(Math.max(0, top), Math.max(0, window.innerHeight - h)),
    ];
  };

  // 恢复上次拖到的位置
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (saved && typeof saved.left === 'number') {
      const [l, t] = clamp(saved.left, saved.top);
      place(l, t);
    }
    if (saved && typeof saved.width === 'number') {
      hud.style.width = Math.max(140, Math.min(520, saved.width)) + 'px';
    }
  } catch (e) { /* ignore */ }

  let drag = null;
  hud.addEventListener('pointerdown', (e) => {
    const r = hud.getBoundingClientRect();
    drag = { dx: e.clientX - r.left, dy: e.clientY - r.top };
    hud.classList.add('dragging');
    try { hud.setPointerCapture(e.pointerId); } catch (err) { /* 合成事件 */ }
    e.preventDefault();
    e.stopPropagation();
  });

  hud.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const [l, t] = clamp(e.clientX - drag.dx, e.clientY - drag.dy);
    place(l, t);
  });

  const endDrag = () => {
    if (!drag) return;
    drag = null;
    hud.classList.remove('dragging');
    try {
      const r = hud.getBoundingClientRect();
      localStorage.setItem(KEY, JSON.stringify({ left: Math.round(r.left), top: Math.round(r.top) }));
    } catch (e) { /* ignore */ }
  };
  hud.addEventListener('pointerup', endDrag);
  hud.addEventListener('pointercancel', endDrag);
  hud.addEventListener('lostpointercapture', endDrag);

  // ---- 拖右下角改变大小 ----
  const grip = hud.querySelector('.hud-resize');
  let resizing = null;
  if (grip) {
    grip.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      e.preventDefault();
      resizing = { startX: e.clientX, startW: hud.offsetWidth };
      hud.classList.add('resizing');
      try { grip.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    });
    grip.addEventListener('pointermove', (e) => {
      if (!resizing) return;
      const w = Math.max(140, Math.min(520, resizing.startW + (e.clientX - resizing.startX)));
      hud.style.width = Math.round(w) + 'px';
    });
    const endResize = () => {
      if (!resizing) return;
      resizing = null;
      hud.classList.remove('resizing');
      try {
        const cur = JSON.parse(localStorage.getItem(KEY) || '{}');
        cur.width = hud.offsetWidth;
        localStorage.setItem(KEY, JSON.stringify(cur));
      } catch (err) { /* ignore */ }
    };
    grip.addEventListener('pointerup', endResize);
    grip.addEventListener('pointercancel', endResize);
  }

  // 窗口尺寸变化时把小窗拉回可视区域
  window.addEventListener('resize', () => {
    if (!hud.style.left) return;
    const r = hud.getBoundingClientRect();
    const [l, t] = clamp(r.left, r.top);
    place(l, t);
  });

  // 双击回到默认位置
  hud.addEventListener('dblclick', () => {
    hud.style.left = '';
    hud.style.top = '';
    hud.style.bottom = '';
    hud.style.right = '';
    hud.style.width = '';
    try { localStorage.removeItem(KEY); } catch (e) { /* ignore */ }
    toast('摄像头小窗已回到默认位置', 1500);
  });
}

// ---------- 键盘 ----------
window.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT') return;
  if (e.key === 'h' || e.key === 'H') document.body.classList.toggle('hide-ui');
  if (e.key === 'c' || e.key === 'C') {
    state.showCam = !state.showCam;
    ui.setCamVisible(state.showCam);
    toast(state.showCam ? '摄像头小窗：显示' : '摄像头小窗：隐藏', 1400);
  }
  if (e.key === ' ') { e.preventDefault(); explode(1.0); }
  if (e.key === '1') setMockGesture('one');
  if (e.key === '2') setMockGesture('two');
  if (e.key === '3') setMockGesture('three');
  if (e.key === '4') setMockGesture('four');
  if (e.key === '5') setMockGesture('fist');
  if (e.key === '6') setMockGesture('pinch');
  if (e.key === '0') setMockGesture(null);
});

// ---------- 尺寸 ----------
function onResize() {
  const w = window.innerWidth, h = window.innerHeight;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h);
  composer.setSize(w, h);
  bloomPass.resolution.set(w, h);
  gradePass.uniforms.uResolution.value.set(w, h);
}
window.addEventListener('resize', onResize);

// ---------- 主循环 ----------
const clock = new THREE.Clock();
let elapsed = 0;
let fpsAcc = 0, fpsFrames = 0, fps = 60;
let hudAcc = 0;

function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 0.05);
  elapsed += dt;

  // 手势
  let g = gestures.out;
  const mockOn = !!state.mockGesture;
  const gestureLive = mockOn || handTracker.running;
  if (mockOn || handTracker.running) {
    let hands;
    if (mockOn) {
      if (Array.isArray(state.mockTwo)) {
        // 调试：两只假手，用来看双手缩放
        hands = state.mockTwo.map((h) => makeMockHand(h.kind || 'open', h.x, h.y ?? 0.76));
      } else {
        // 手在画面里缓慢左右移动，便于观察旋转映射
        const dx = Math.sin(elapsed * 0.9) * 0.12;
        hands = [makeMockHand(state.mockGesture, 0.5 + dx, 0.76)];
      }
    } else {
      const res = handTracker.detect(performance.now());
      hands = (res && res.landmarks) || [];
    }
    state.lastHands = hands;
    g = gestures.update({ landmarks: hands }, dt);
    handTracker.draw(mockOn ? hands : null);

    // 手势转动
    if (g.spinVel && !state.writing) orbit.theta += g.spinVel * dt * 1.6;

    // HUD 进度条
    hudAcc += dt;
    if (hudAcc > 0.05) {
      hudAcc = 0;
      ui.updateGestureHUD(g);
    }
  }

  // 爆开后的快速自转：放在外面，手一离开也能转完（越到后面越慢，自然停下）
  if (spinBoost.dur > 0) {
    spinBoost.t += dt;
    const k = Math.max(0, 1 - spinBoost.t / spinBoost.dur);
    orbit.theta += spinBoost.speed * k * k * dt;
    if (k <= 0) spinBoost.dur = 0;
  }

  // 双手缩放：放在手势分支外面，手一离开也能把镜头拉回默认
  if (gestureLive && g.twoHand) {
    const target = lerp(16.6, 7.8, clamp(g.span, 0, 1));
    orbit.radius = damp(orbit.radius, target, 6, dt);
    gestureZoom = true;
  } else if (gestureZoom) {
    orbit.radius = damp(orbit.radius, DEFAULT_RADIUS, 3.2, dt);
    if (Math.abs(orbit.radius - DEFAULT_RADIUS) < 0.06) {
      orbit.radius = DEFAULT_RADIUS;
      gestureZoom = false;
    }
  }

  // 写字：把食指尖喂给写字画布（x 镜像，符合照镜子的直觉）
  if (writingActive()) {
    const hs = state.lastHands || [];
    if (hs.length) feedPen(1 - hs[0][8].x, hs[0][8].y);
    else feedPen(null);
    tickAutoRecognize();
  }

  // 相机轻微呼吸
  const idle = (performance.now() - lastInteract) > 2600;
  if (idle) {
    orbit.dragTheta += Math.sin(elapsed * 0.12) * 0.00035;
  }
  orbit.dragPhi = damp(orbit.dragPhi, orbit.dragPhi * 0.995, 2, dt);
  applyCamera();

  // 开场生成进度
  let reveal = 1;
  if (intro.active) {
    intro.t += dt;
    const k = Math.min(1, intro.t / intro.dur);
    reveal = 1 - Math.pow(1 - k, 3);            // easeOutCubic
    if (k >= 1) intro.active = false;
    applyReveal(reveal);
    comet.setProgress(reveal);
    // 开场时镜头轻轻推近
    if (!gestureZoom) orbit.radius = DEFAULT_RADIUS * (1 + 0.16 * (1 - reveal));
  } else if (state.reveal < 1) {
    applyReveal(1);
    reveal = 1;
  }

  // 爆发 + 手势叠加
  const boom = explode.update(dt);
  const expand = Math.max(boom, state.forceExpand);
  const suck = clamp(g.suck * (1 - boom), 0, 1);

  tree.update(dt, {
    expand,
    suck,
    spinSpeed: state.spin,
    brightness: state.treeBright + expand * 0.1,
  });
  comet.update(dt);

  photos.update(dt, { expand, morph: tree.morph, reveal });
  ground.update(dt, { expand, reveal });
  sky.update(dt);
  dust.update(dt, {
    expand, wind: g.wind, reveal,
    comet: comet.group.visible ? comet.group.position : null,
    cometPower: intro.active ? 1 : 0,
  });
  fireworks.update(dt);
  updateViewer(dt);

  gradePass.uniforms.uTime.value = elapsed;
  gradePass.uniforms.uExposure.value = theme.exposure * state.exposure * (1 + expand * 0.12);
  // 冲击波扩散（两圈）
  if (shockT > 0) {
    shockT += dt;
    const k = Math.min(1, shockT / SHOCK_DUR);
    shock.scale.setScalar(1 + k * 9.5);
    shockMat.opacity = (1 - k) * (1 - k) * 1.15;
    if (k >= 1) { shock.visible = false; shockT = 0; }
  }
  if (shock2T !== -1) {
    shock2T += dt;
    if (shock2T > 0) {
      const k = Math.min(1, shock2T / (SHOCK_DUR * 0.72));
      shock2.scale.setScalar(1 + k * 12);
      shockMat2.opacity = (1 - k) * (1 - k) * 0.7;
      if (k >= 1) { shock2.visible = false; shock2T = -1; }
    }
  }
  // 爆闪：0~0.55s 迅速涨大再收掉
  if (flashT >= 0) {
    flashT += dt;
    const k = Math.min(1, flashT / 0.55);
    const rise = Math.min(1, flashT / 0.08);          // 8% 时间冲到最亮
    flash.scale.setScalar(2.0 + k * 9);
    flashMat.opacity = rise * (1 - k) * (1 - k) * 1.0;
    if (k >= 1) { flash.visible = false; flashT = -1; }
  }

  if (bloomPulse > 0) bloomPulse = Math.max(0, bloomPulse - dt * 1.5);

  bloomPass.strength = state.bloom + expand * 0.45 + bloomPulse * 0.85;
  bloomPass.threshold = state.bloomThreshold;
  bloomPass.radius = state.bloomRadius;

  ui.tick(elapsed, fps, state, expand);

  composer.render();

  fpsAcc += dt;
  fpsFrames++;
  if (fpsAcc > 0.5) {
    fps = Math.round(fpsFrames / fpsAcc);
    fpsAcc = 0; fpsFrames = 0;
  }
}

// ---------- 启动 ----------
function boot() {
  const loader = document.getElementById('loader');
  document.getElementById('load-status').textContent = '生成 48000 颗粒子…';
  requestAnimationFrame(() => {
    animate();
    // 如果 assets/photos/ 里放了 1.jpg…9.jpg，就自动用它们（打包分享时自带照片）
    photos.loadFromFolder().then((n) => {
      if (n > 0) toast(`已载入 ${n} 张自带照片`, 2200);
    });
    setTimeout(() => {
      loader.classList.add('done');
      document.getElementById('greeting').classList.remove('hidden');
      ui.reveal();
      booted = true;
      playIntro(2.8);
    }, 420);
  });
}

// 等字体就位再启动
if (document.fonts && document.fonts.ready) {
  document.fonts.ready.then(() => setTimeout(boot, 60));
} else {
  setTimeout(boot, 120);
}

// 调试/自动化入口
window.__app = {
  state, tree, photos, scene, camera, renderer, applyTheme, explode,
  bloomPass, gradePass, orbit, ground, dust, setMockGesture, gestures, handTracker, openPhotoViewer, setFormation,
  playIntro: (d) => playIntro(d),
  burstSpectacle: (s) => burstSpectacle(s),
  kickSpin: (v, d) => kickSpin(v, d),
  comet,
  stateIntro: intro,
  setMockTwo: (pair) => { state.mockTwo = pair; state.mockGesture = pair && pair.length ? 'two-hands' : null; ui.setHandOn(!!pair); },
  setGreeting: (t) => ui.setGreeting(t),
};
