import * as THREE from 'three';
import { mulberry32, TAU, sampleGradient, brighten } from './utils.js';
import { makeFormations, CY } from './formations.js';

// 树的整体尺寸（世界单位）
export const TREE = { H: 6.4, R: 2.45 };

// 圆锥半径剖面：底部最宽，向上收窄，叠加轻微的针叶分层波纹
export function radiusAt(u) {
  const base = TREE.R * Math.pow(1 - u, 0.92);
  const ripple = 1 + 0.017 * Math.sin(u * Math.PI * 2 * 9.0);
  return base * ripple;
}

const PARTICLE_VERT = /* glsl */ `
  uniform float uTime, uPixelRatio, uSize, uExpand, uSuck, uBright, uHeight, uFlow, uHue, uMorph, uMorphStagger, uReveal;
  attribute vec3 aColor, aCloud, aWreath, aHeart;
  attribute float aSize, aPhase, aKind, aRand;
  varying vec3 vColor;
  varying float vAlpha, vKind;

  // 绕灰轴旋转 = 色相偏移
  vec3 hueRotate(vec3 c, float a) {
    const vec3 k = vec3(0.57735027);
    float ca = cos(a);
    return c * ca + cross(k, c) * sin(a) + k * dot(k, c) * (1.0 - ca);
  }

  void main() {
    // ---------- 形态插值：树 → 云 → 花环 → 爱心 ----------
    vec3 A, B; float f;
    if (uMorph < 1.0)      { A = position; B = aCloud;  f = uMorph; }
    else if (uMorph < 2.0) { A = aCloud;   B = aWreath; f = uMorph - 1.0; }
    else                   { A = aWreath;  B = aHeart;  f = clamp(uMorph - 2.0, 0.0, 1.0); }

    // 每颗粒子错峰，形成"先化开、再旋着聚拢"的沙画感
    float dm = clamp((f - aRand * uMorphStagger) / max(0.05, 1.0 - uMorphStagger), 0.0, 1.0);
    dm = dm * dm * (3.0 - 2.0 * dm);
    vec3 p = mix(A, B, dm);

    // 形态过渡：先向外"炸开"再落到目标位置（f 在 0.5 附近冲得最远）
    float burst = sin(dm * 3.14159265);
    float sw = burst * (0.28 + aRand * 0.85);
    float csw = cos(sw), ssw = sin(sw);
    p.xz = vec2(csw * p.x - ssw * p.z, ssw * p.x + csw * p.z);

    vec3 outward = normalize(p - vec3(0.0, 3.25, 0.0) + vec3(0.0001));
    p += outward * burst * (0.55 + aRand * 1.35);
    p.x += cos(aRand * 6.2831) * burst * 0.55;
    p.z += sin(aRand * 6.2831) * burst * 0.55;
    p.y += (aRand - 0.5) * burst * 1.05 + burst * 0.35;

    float h = clamp(p.y / uHeight, 0.0, 1.0);

    // 缓慢盘绕的星屑
    float ang = uFlow * (0.25 + 0.75 * (1.0 - h)) * sin(uTime * 0.5 + aPhase * 6.2831);
    float cs = cos(ang), sn = sin(ang);
    p.xz = vec2(cs * p.x - sn * p.z, sn * p.x + cs * p.z);

    vec3 radial = normalize(vec3(p.x, 0.0001, p.z));

    // 朝向相机的深度层次：背面粒子更暗，正面更亮（体积感的关键）
    vec3 worldP = (modelMatrix * vec4(p, 1.0)).xyz;
    vec3 toCam = normalize(cameraPosition - worldP);
    float facing = dot(normalize(vec3(radial.x, 0.0, radial.z)), normalize(vec3(toCam.x, 0.0, toCam.z)) + vec3(1e-5));
    float depthFade = mix(0.34, 1.0, smoothstep(-0.75, 0.55, facing));

    // 张开手掌：向外绽放
    float e = uExpand;
    p += radial * e * (0.9 + 2.1 * aRand) * (0.65 + 0.55 * (1.0 - h));
    p.y += e * ((aPhase - 0.4) * 2.2 + 0.45 * sin(aPhase * 12.0));

    // 握拳：向内收拢
    p.xz *= (1.0 - 0.55 * uSuck);
    p.y += uSuck * 0.3 * (1.0 - h);

    // 呼吸微摆
    p.x += sin(uTime * 0.7 + aPhase * 8.0 + p.y * 0.8) * 0.012 * (1.0 + uExpand * 4.0);
    p.z += cos(uTime * 0.63 + aPhase * 6.0 + p.y * 0.7) * 0.012 * (1.0 + uExpand * 4.0);

    // 星光云状态：像星尘一样慢慢漂浮、缓慢绕行
    float cloudW = clamp(1.0 - abs(uMorph - 1.0), 0.0, 1.0);
    if (cloudW > 0.01) {
      float a2 = uTime * 0.07 + aPhase * 6.2831;
      p.x += sin(a2) * 0.28 * cloudW;
      p.z += cos(a2 * 0.9) * 0.28 * cloudW;
      p.y += sin(uTime * 0.23 + aPhase * 12.0) * 0.22 * cloudW;
    }

    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;

    float dist = max(-mv.z, 0.05);
    float tw = 0.55 + 0.45 * sin(uTime * (1.4 + 2.4 * aRand) + aPhase * 9.0);
    float sz = aSize * uSize * (0.62 + 0.8 * tw);
    gl_PointSize = clamp(sz * uPixelRatio * (40.0 / dist), 0.7, 24.0);

    vec3 tinted = aColor;
    if (abs(uHue) > 0.0001) tinted = clamp(hueRotate(aColor, uHue), 0.0, 4.0);
    vColor = tinted * uBright * (0.42 + 0.62 * tw) * (1.0 + uExpand * 0.4 + uSuck * 0.5);
    float baseFade = mix(0.25, 1.0, smoothstep(0.0, 0.45, p.y));

    // ---------- 开场：粒子自下而上逐层浮现 ----------
    float rh = clamp(p.y / uHeight, 0.0, 1.0);
    float rv = 1.0 - smoothstep(uReveal - 0.05, uReveal + 0.02, rh);       // 低于前沿 → 1
    float band = smoothstep(uReveal - 0.17, uReveal, rh) * step(rh, uReveal + 0.03);  // 前沿亮带
    vAlpha = (0.45 + 0.4 * tw) * depthFade * baseFade * rv;
    vColor *= (1.0 + 2.6 * band);
    gl_PointSize *= (1.0 + 0.9 * band) * (0.55 + 0.45 * rv);
    vKind = aKind;
  }
`;

const PARTICLE_FRAG = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha, vKind;

  void main() {
    vec2 q = gl_PointCoord - 0.5;
    float d = length(q);
    float core = pow(smoothstep(0.5, 0.02, d), 3.2);
    float halo = smoothstep(0.5, 0.0, d) * 0.16;
    float disc = core + halo;

    float flare = 0.0;
    if (vKind > 0.5) {
      float ax = abs(q.x), ay = abs(q.y);
      float hz = pow(max(0.0, 1.0 - ay * 11.0), 2.0) * max(0.0, 1.0 - ax * 1.15);
      float vt = pow(max(0.0, 1.0 - ax * 11.0), 2.0) * max(0.0, 1.0 - ay * 1.15);
      flare = (hz + vt) * 1.15;
    }

    float a = clamp(disc + flare, 0.0, 1.0) * vAlpha;
    if (a < 0.004) discard;
    gl_FragColor = vec4(vColor * (1.0 + flare * 1.9), a);
  }
`;

const RIBBON_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const RIBBON_FRAG = /* glsl */ `
  uniform vec3 uColor;
  uniform float uTime, uOpacity, uBright, uSpeed, uReveal;
  varying vec2 vUv;

  void main() {
    if (vUv.x > uReveal + 0.004) discard;          // 跟着树的生成进度长出来
    // 头部 16% 内渐显（硬切会让整条看着"一下冒出来"）
    float tip = 1.0 - smoothstep(uReveal - 0.16, uReveal + 0.004, vUv.x);
    // 整体也随进度提亮，开场前段更暗
    float ramp = 0.08 + 0.92 * smoothstep(0.0, 0.42, uReveal);
    float front = smoothstep(uReveal - 0.06, uReveal, vUv.x);

    // 横向柔化 + 两侧高光边，像一条发着光的绸带
    float edge = smoothstep(0.0, 0.26, vUv.y) * smoothstep(1.0, 0.74, vUv.y);
    float edgeLine = pow(smoothstep(0.02, 0.14, vUv.y) * (1.0 - smoothstep(0.86, 0.98, vUv.y)), 3.0);
    // 沿缎带流动的亮脉冲
    float f = fract(vUv.x - uTime * uSpeed);
    float pulse = pow(1.0 - abs(f - 0.5) * 2.0, 9.0);
    // 细密丝纹
    float stripes = 0.72 + 0.28 * sin(vUv.x * 420.0 + vUv.y * 3.0);
    float folds = 0.90 + 0.10 * sin(vUv.y * 13.0 + sin(vUv.x * 12.0) * 2.0);

    vec3 col = uColor * uBright * (0.14 + 2.2 * pulse + 0.7 * edgeLine) * stripes * folds;
    col += uColor * front * 2.2;
    float a = uOpacity * edge * (0.40 + 1.35 * pulse + 0.5 * edgeLine + front * 0.6) * tip * ramp;
    if (a < 0.004) discard;
    gl_FragColor = vec4(col, a);
  }
`;

export class ChristmasTree {
  constructor(scene, theme) {
    this.scene = scene;
    this.theme = theme;
    this.group = new THREE.Group();       // 整体自转
    this.scene.add(this.group);

    this.time = 0;
    this.spin = 0;
    this.expand = 0;
    this.suck = 0;

    this.uniforms = {
      uTime: { value: 0 },
      uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 2) },
      uSize: { value: 1.0 },
      uExpand: { value: 0 },
      uSuck: { value: 0 },
      uBright: { value: 1.0 },
      uHeight: { value: TREE.H },
      uFlow: { value: 0.35 },
      uHue: { value: 0 },
      uMorph: { value: 0 },
      uMorphStagger: { value: 0.30 },
      uReveal: { value: 1 },
    };

    this.params = { density: 48000, ribbonTurns: 2.6, sizeScale: 1.0 };
    this.morph = 0;          // 当前形态（0 树 / 1 云 / 2 花环 / 3 爱心）
    this.formTarget = 0;
    this.formId = 'tree';
    this.ribbonDim = 1;      // 圆形挂饰模式下把缎带压暗，别抢照片的戏
    this.morphSpeed = 4.5;   // 形态过渡速度（灵敏度滑条会改它）

    this._buildParticles();
    this._buildRibbon();
    this._buildTopper();
    this.setTheme(theme);
  }

  // ---------- 粒子 ----------
  _buildParticles() {
    this.particleMat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: PARTICLE_VERT,
      fragmentShader: PARTICLE_FRAG,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.AdditiveBlending,
    });

    this.particles = new THREE.Points(new THREE.BufferGeometry(), this.particleMat);
    this.particles.frustumCulled = false;
    this.group.add(this.particles);
  }

  _generateParticles(n) {
    const rnd = mulberry32(20251225);
    const pos = new Float32Array(n * 3);
    const col = new Float32Array(n * 3);
    const size = new Float32Array(n);
    const phase = new Float32Array(n);
    const kind = new Float32Array(n);
    const rand = new Float32Array(n);

    for (let i = 0; i < n; i++) {
      // 高度分布：越靠下粒子越多（周长更大，也更密）
      let u = Math.pow(rnd(), 1.45);
      u = Math.min(u, 0.998);
      const y = TREE.H * u;
      const rMax = radiusAt(u);

      // 72% 贴近表面，28% 填充体积
      let r;
      if (rnd() < 0.84) r = rMax * (0.925 + rnd() * 0.105);
      else r = rMax * Math.pow(rnd(), 0.9) * 0.9;

      const th = rnd() * TAU;
      const x = Math.cos(th) * r;
      const z = Math.sin(th) * r;

      // 外侧粒子略微下垂，让轮廓更像真的冷杉
      const droop = (r / Math.max(rMax, 1e-4)) * 0.07 * (1 - u);
      pos[i * 3] = x;
      pos[i * 3 + 1] = y - droop;
      pos[i * 3 + 2] = z;

      // 尺寸三档：细星尘 / 中等亮点 / 大光斑
      const tier = rnd();
      let s;
      if (tier < 0.845) s = 0.48 + rnd() * 0.38;
      else if (tier < 0.978) s = 0.95 + rnd() * 0.6;
      else s = 1.9 + rnd() * 1.0;
      size[i] = s;
      kind[i] = tier > 0.90 && tier < 0.978 ? 1 : 0;

      phase[i] = rnd();
      rand[i] = rnd();

      // 颜色：按高度取渐变，少量纯白星屑
      const c = sampleGradient(this.theme.stops, Math.pow(u, 0.85));
      let boost = 0.85 + rnd() * 0.45;
      if (rnd() < 0.045) {
        boost = 1.9;
        c[0] = c[1] = c[2] = 1;
      }
      col[i * 3] = c[0] * boost;
      col[i * 3 + 1] = c[1] * boost;
      col[i * 3 + 2] = c[2] * boost;
    }

    const forms = makeFormations(n, mulberry32(778899));
    return { pos, col, size, phase, kind, rand, ...forms };
  }

  setDensity(n, force = false) {
    if (!force && n === this.params.density) return;
    this.params.density = n;
    const d = this._generateParticles(n);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(d.pos, 3));
    g.setAttribute('aColor', new THREE.BufferAttribute(d.col, 3));
    g.setAttribute('aSize', new THREE.BufferAttribute(d.size, 1));
    g.setAttribute('aPhase', new THREE.BufferAttribute(d.phase, 1));
    g.setAttribute('aKind', new THREE.BufferAttribute(d.kind, 1));
    g.setAttribute('aRand', new THREE.BufferAttribute(d.rand, 1));
    g.setAttribute('aCloud', new THREE.BufferAttribute(d.cloud, 3));
    g.setAttribute('aWreath', new THREE.BufferAttribute(d.wreath, 3));
    g.setAttribute('aHeart', new THREE.BufferAttribute(d.heart, 3));
    this.particles.geometry.dispose();
    this.particles.geometry = g;
  }

  // ---------- 螺旋缎带 ----------
  _buildRibbon() {
    this.ribbonUniforms = {
      uColor: { value: new THREE.Color('#ffffff') },
      uTime: { value: 0 },
      uOpacity: { value: 0.15 },
      uBright: { value: 0.75 },
      uSpeed: { value: 0.045 },
      uReveal: { value: 1 },
    };
    this.ribbonMat = new THREE.ShaderMaterial({
      uniforms: this.ribbonUniforms,
      vertexShader: RIBBON_VERT,
      fragmentShader: RIBBON_FRAG,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });
    this.ribbon = new THREE.Mesh(new THREE.BufferGeometry(), this.ribbonMat);
    this.ribbon.frustumCulled = false;
    this.group.add(this.ribbon);
    this._rebuildRibbon();
  }

  _rebuildRibbon() {
    const turns = this.params.ribbonTurns;
    const N = 520;
    const halfW = 0.34;
    const positions = new Float32Array(N * 2 * 3);
    const uvs = new Float32Array(N * 2 * 2);
    const index = [];

    const P = (u) => {
      const r = radiusAt(u) + 0.22;
      const a = u * turns * TAU;
      return new THREE.Vector3(Math.cos(a) * r, TREE.H * u, Math.sin(a) * r);
    };

    for (let i = 0; i < N; i++) {
      const u = i / (N - 1);
      const p = P(u);
      const p2 = P(Math.min(1, u + 1 / N));
      const t = p2.clone().sub(p).normalize();
      const n = new THREE.Vector3(p.x, 0, p.z).normalize();
      // 宽度方向：贴合锥面
      const w = new THREE.Vector3().crossVectors(t, n).normalize().multiplyScalar(halfW);
      const a = p.clone().add(w);
      const b = p.clone().sub(w);
      positions.set([a.x, a.y, a.z], i * 6);
      positions.set([b.x, b.y, b.z], i * 6 + 3);
      uvs.set([u, 0], i * 4);
      uvs.set([u, 1], i * 4 + 2);
      if (i < N - 1) {
        const k = i * 2;
        index.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
      }
    }

    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    g.setIndex(index);
    this.ribbon.geometry.dispose();
    this.ribbon.geometry = g;
  }

  setTurns(v) {
    this.setRibbonTurns(v);
  }

  // 切换形态：0 树 / 1 星光云 / 2 花环 / 3 爱心
  setRibbonDim(v) { this.ribbonDim = v; }

  getTurns() { return this.ribbonTurns || 2.6; }
  spiralRadius(u) { return this.radiusAt ? this.radiusAt(u) : 2.45 * (1 - u); }

  // 开场生成进度 0..1
  setReveal(v) {
    const r = Math.max(0, Math.min(1.0001, v));
    this.uniforms.uReveal.value = r;
    this.ribbonUniforms.uReveal.value = r;
    this._reveal = r;
  }

  // 形态过渡速度倍率（0.5 = 慢放，1 = 默认，2 = 很快）
  setMorphSpeedK(k) {
    const v = Math.max(0.4, Math.min(2.5, k));
    this.morphSpeed = 4.6 * v;
    this.uniforms.uMorphStagger.value = 0.28 / Math.max(0.6, v);
  }

  setFormation(index) {
    this.formTarget = Math.max(0, Math.min(3, index));
  }

  setRibbonTurns(v) {
    this.params.ribbonTurns = v;
    this._rebuildRibbon();
  }

  // ---------- 树顶：星 / 心 ----------
  _buildTopper() {
    this.topperGroup = new THREE.Group();
    this.topperGroup.position.set(0, TREE.H + 0.85, 0);
    this.group.add(this.topperGroup);

    // 背后的大光晕
    this.glowSprite = new THREE.Sprite(new THREE.SpriteMaterial({
      map: makeGlowTexture(),
      color: new THREE.Color('#ffffff'),
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    }));
    this.glowSprite.scale.setScalar(0.95);
    this.topperGroup.add(this.glowSprite);

    this.topperMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 2) },
        uBright: { value: 1.0 },
        uColor: { value: new THREE.Color('#ffffff') },
      },
      vertexShader: /* glsl */ `
        uniform float uTime, uPixelRatio, uBright;
        attribute float aSize, aPhase;
        varying float vA;
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          float tw = 0.5 + 0.5 * sin(uTime * 3.0 + aPhase * 9.0);
          gl_PointSize = clamp(aSize * uPixelRatio * (70.0 / max(-mv.z, 0.1)) * (0.8 + 0.6 * tw), 0.8, 18.0);
          vA = (0.55 + 0.75 * tw) * uBright;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor;
        varying float vA;
        void main() {
          vec2 q = gl_PointCoord - 0.5;
          float a = pow(smoothstep(0.5, 0.05, length(q)), 1.6) * vA;
          if (a < 0.01) discard;
          gl_FragColor = vec4(uColor * 1.5, a);
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.topperPoints = new THREE.Points(new THREE.BufferGeometry(), this.topperMat);
    this.topperPoints.frustumCulled = false;
    this.topperGroup.add(this.topperPoints);

    this.topperMesh = null;
    this._topperType = null;
  }

  _makeStarMesh(color) {
    const shape = new THREE.Shape();
    const R = 0.52, r = 0.215, tips = 5;
    for (let i = 0; i < tips * 2; i++) {
      const rad = i % 2 === 0 ? R : r;
      const a = (i / (tips * 2)) * Math.PI * 2 + Math.PI / 2;
      const x = Math.cos(a) * rad, y = Math.sin(a) * rad;
      if (i === 0) shape.moveTo(x, y); else shape.lineTo(x, y);
    }
    shape.closePath();
    const geo = new THREE.ShapeGeometry(shape);
    const mat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 1.0,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    return new THREE.Mesh(geo, mat);
  }

  _makeHeartMesh(color) {
    const s = new THREE.Shape();
    s.moveTo(0, -0.52);
    s.bezierCurveTo(0.06, -0.40, 0.60, -0.06, 0.60, 0.26);
    s.bezierCurveTo(0.60, 0.57, 0.17, 0.63, 0, 0.36);
    s.bezierCurveTo(-0.17, 0.63, -0.60, 0.57, -0.60, 0.26);
    s.bezierCurveTo(-0.60, -0.06, -0.06, -0.40, 0, -0.52);
    const geo = new THREE.ShapeGeometry(s, 24);
    const mat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 1.0,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    return new THREE.Mesh(geo, mat);
  }

  _buildTopperShape(type) {
    if (this.topperMesh) {
      this.topperGroup.remove(this.topperMesh);
      this.topperMesh.geometry.dispose();
      this.topperMesh.material.dispose();
      this.topperMesh = null;
    }
    this.topperMesh = type === 'star'
      ? this._makeStarMesh(this.theme.topperColor)
      : this._makeHeartMesh(this.theme.topperColor);
    this.topperGroup.add(this.topperMesh);
    const rnd = mulberry32(type === 'heart' ? 777 : 888);
    const n = 760;
    const pos = new Float32Array(n * 3);
    const sz = new Float32Array(n);
    const ph = new Float32Array(n);

    const starTris = [];
    if (type === 'star') {
      const outer = 1.0, inner = 0.42, tips = 5;
      const verts = [];
      for (let i = 0; i < tips * 2; i++) {
        const r = i % 2 === 0 ? outer : inner;
        const a = (i / (tips * 2)) * TAU + Math.PI / 2;
        verts.push(new THREE.Vector2(Math.cos(a) * r, Math.sin(a) * r));
      }
      for (let i = 0; i < verts.length; i++) {
        const a = verts[i], b = verts[(i + 1) % verts.length];
        starTris.push([new THREE.Vector2(0, 0), a, b]);
      }
      const areas = starTris.map(([a, b, c]) => {
        const ab = b.clone().sub(a), ac = c.clone().sub(a);
        return Math.abs(ab.x * ac.y - ab.y * ac.x) * 0.5;
      });
      const total = areas.reduce((s, v) => s + v, 0);
      for (let i = 0; i < n; i++) {
        let pick = rnd() * total, idx = 0;
        while (pick > areas[idx]) { pick -= areas[idx]; idx++; }
        const [a, b, c] = starTris[idx];
        let x1 = rnd(), x2 = rnd();
        if (x1 + x2 > 1) { x1 = 1 - x1; x2 = 1 - x2; }
        const px = a.x + (b.x - a.x) * x1 + (c.x - a.x) * x2;
        const py = a.y + (b.y - a.y) * x1 + (c.y - a.y) * x2;
        pos[i * 3] = px * 0.62 * (0.85 + rnd() * 0.3);
        pos[i * 3 + 1] = py * 0.62 * (0.85 + rnd() * 0.3);
        pos[i * 3 + 2] = (rnd() - 0.5) * 0.06;
        sz[i] = 0.5 + rnd() * 0.95;
        ph[i] = rnd();
      }
    } else {
      for (let i = 0; i < n; i++) {
        const t = rnd() * TAU;
        const hx = 16 * Math.pow(Math.sin(t), 3);
        const hy = 13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t);
        const k = Math.pow(rnd(), 0.55) * 0.030;
        pos[i * 3] = hx * k;
        pos[i * 3 + 1] = hy * k + 0.03;
        pos[i * 3 + 2] = (rnd() - 0.5) * 0.08;
        sz[i] = 0.5 + rnd() * 0.95;
        ph[i] = rnd();
      }
    }

    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aSize', new THREE.BufferAttribute(sz, 1));
    g.setAttribute('aPhase', new THREE.BufferAttribute(ph, 1));
    this.topperPoints.geometry.dispose();
    this.topperPoints.geometry = g;
    this._topperType = type;
  }

  // ---------- 主题 ----------
  setTheme(theme) {
    this.theme = theme;
    this.setDensity(this.params.density, true);   // 重新生成颜色（位置由固定种子决定，不会跳动）
    this.ribbonUniforms.uColor.value.set(theme.ribbon);
    this.ribbonUniforms.uBright.value = theme.ribbonBright;
    this.glowSprite.material.color.set(theme.topperColor);
    this.topperMat.uniforms.uColor.value.set(theme.topperColor);
    if (this._topperType !== theme.topper) this._buildTopperShape(theme.topper);
    if (this.topperMesh) this.topperMesh.material.color.set(theme.topperColor);
    // 星/心 的粒子是纯白加法混合，靠背后光晕染色
    this.topperMat.uniforms.uBright.value = theme.id === 'classic' ? 1.0 : 1.1;
  }

  // ---------- 每帧 ----------
  update(dt, { expand = 0, suck = 0, spinSpeed = 0.2, brightness = 1 } = {}) {
    this.time += dt;

    // 开场进度：树顶星星最后才"亮起来"
    const rv = this._reveal === undefined ? 1 : this._reveal;
    const starPop = Math.max(0, Math.min(1, (rv - 0.86) / 0.14));

    // 平滑跟随手势
    const k = 1 - Math.exp(-6 * dt);
    this.expand += (expand - this.expand) * k;
    this.suck += (suck - this.suck) * k;

    // 形态过渡：速度由灵敏度控制
    this.morph += (this.formTarget - this.morph) * (1 - Math.exp(-this.morphSpeed * dt));
    this.uniforms.uMorph.value = this.morph;

    // 花环/爱心是平面造型：转到正对相机并停住，否则会被转成侧边一条线
    if (this.formTarget >= 2) {
      const nearest = Math.round(this.spin / TAU) * TAU;
      this.spin += (nearest - this.spin) * (1 - Math.exp(-3.2 * dt));
    } else {
      const spinFactor = 1 - Math.min(1, Math.abs(this.morph)) * 0.6;
      this.spin += spinSpeed * dt * spinFactor * (1 - this.suck * 0.7);
    }
    this.group.rotation.y = this.spin;

    this.uniforms.uTime.value = this.time;
    this.uniforms.uExpand.value = this.expand;
    this.uniforms.uSuck.value = this.suck;
    this.uniforms.uBright.value = brightness * (this.theme.gain || 1) * (1 + this.expand * 0.15);

    this.ribbonUniforms.uTime.value = this.time;
    this.ribbonUniforms.uOpacity.value = (0.16 - this.expand * 0.07) * Math.max(0, 1 - this.morph * 1.6) * this.ribbonDim;

    this.topperMat.uniforms.uTime.value = this.time;
    this.topperMat.uniforms.uBright.value = Math.max(0, 1 - this.morph * 2.0) * (this.theme.id === 'classic' ? 1.0 : 1.1) * starPop;
    this.topperGroup.position.y = TREE.H + 0.85 + Math.sin(this.time * 1.2) * 0.035;

    // 树顶始终面向相机
    const cam = this._camera;
    if (cam) this.topperGroup.lookAt(cam.position);
    this.glowSprite.material.opacity = (0.30 + 0.08 * Math.sin(this.time * 2.0) + this.expand * 0.16) * Math.max(0, 1 - this.morph * 2.0) * starPop;
    this.topperGroup.visible = starPop > 0.01;
    if (this.topperMesh) {
      this.topperMesh.material.opacity = Math.max(0, 1 - this.morph * 2.0) * 0.88 * starPop;
      const base = (this.theme.topper === 'heart' ? 0.86 : 0.8) * (0.35 + 0.65 * starPop);
      const s = base * (1 + Math.sin(this.time * 1.7) * 0.035 + this.expand * 0.35 + (1 - starPop) * 0.5);
      this.topperMesh.scale.setScalar(s);
      this.topperMesh.material.color.set(this.theme.topperColor);
    }
  }

  setCamera(cam) { this._camera = cam; }

  // 手势触发的一次性爆发
  burst() {
    this._burstT = 0;
  }
}

// 径向光晕贴图（树顶 / 地面雾 / 烟花共用）
export function makeGlowTexture(size = 256) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.18, 'rgba(255,255,255,0.55)');
  g.addColorStop(0.45, 'rgba(255,255,255,0.14)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function makeStarFlareTexture(size = 512) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  const cx = size / 2, cy = size / 2;

  // 中心柔光
  const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, size * 0.22);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.4, 'rgba(255,255,255,0.35)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);

  // 四向长耀斑
  for (let i = 0; i < 4; i++) {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate((i * Math.PI) / 2);
    const lg = ctx.createLinearGradient(0, 0, size * 0.5, 0);
    lg.addColorStop(0, 'rgba(255,255,255,0.95)');
    lg.addColorStop(0.35, 'rgba(255,255,255,0.18)');
    lg.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = lg;
    ctx.beginPath();
    ctx.moveTo(0, -size * 0.012);
    ctx.lineTo(size * 0.5, 0);
    ctx.lineTo(0, size * 0.012);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  // 斜向短耀斑
  for (let i = 0; i < 2; i++) {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(Math.PI / 4 + (i * Math.PI) / 2);
    const lg = ctx.createLinearGradient(0, 0, size * 0.28, 0);
    lg.addColorStop(0, 'rgba(255,255,255,0.5)');
    lg.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = lg;
    ctx.beginPath();
    ctx.moveTo(0, -size * 0.008);
    ctx.lineTo(size * 0.28, 0);
    ctx.lineTo(0, size * 0.008);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
