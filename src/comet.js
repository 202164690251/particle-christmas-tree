// 开场彗星：沿圣诞树的螺旋缎带自下而上飞行，拖出光带并甩出火花
import * as THREE from 'three';

const TAU = Math.PI * 2;

function makeCoreTexture() {
  const s = 128;
  const c = document.createElement('canvas');
  c.width = c.height = s;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.18, 'rgba(255,252,238,0.95)');
  g.addColorStop(0.4, 'rgba(255,238,190,0.45)');
  g.addColorStop(1, 'rgba(255,220,150,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, s, s);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// 带水平光芒的星芒（开场第一帧那种闪）
function makeFlareTexture() {
  const s = 256;
  const c = document.createElement('canvas');
  c.width = c.height = s;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s * 0.22);
  g.addColorStop(0, 'rgba(255,255,255,0.95)');
  g.addColorStop(1, 'rgba(255,240,210,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, s, s);
  // 横向光芒
  const lg = ctx.createLinearGradient(0, s / 2, s, s / 2);
  lg.addColorStop(0, 'rgba(255,245,220,0)');
  lg.addColorStop(0.5, 'rgba(255,255,255,0.85)');
  lg.addColorStop(1, 'rgba(255,245,220,0)');
  ctx.fillStyle = lg;
  ctx.fillRect(0, s / 2 - 1.5, s, 3);
  // 纵向短光
  const vg = ctx.createLinearGradient(s / 2, 0, s / 2, s);
  vg.addColorStop(0, 'rgba(255,245,220,0)');
  vg.addColorStop(0.5, 'rgba(255,255,255,0.6)');
  vg.addColorStop(1, 'rgba(255,245,220,0)');
  ctx.fillStyle = vg;
  ctx.fillRect(s / 2 - 1, 0, 2, s);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

const SPARK_VERT = /* glsl */ `
  attribute float aLife;
  attribute float aSeed;
  varying float vA;
  varying float vSeed;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = clamp((3.0 + 7.0 * aLife) * (12.0 / max(-mv.z, 1.0)) * 2.6, 1.0, 26.0);
    vA = aLife;
    vSeed = aSeed;
  }
`;

const SPARK_FRAG = /* glsl */ `
  varying float vA;
  varying float vSeed;
  void main() {
    vec2 q = gl_PointCoord - 0.5;
    float d = length(q);
    float a = pow(smoothstep(0.5, 0.02, d), 2.2) * pow(vA, 1.7);
    if (a < 0.01) discard;
    vec3 col = mix(vec3(1.7, 1.65, 1.4), vec3(1.4, 1.8, 1.6), vSeed);
    gl_FragColor = vec4(col * (0.7 + 0.9 * vA), a);
  }
`;

export function createComet(scene, opts) {
  const H = opts.H;
  const turns = () => (opts.turns ? opts.turns() : opts.turnsValue || 2.6);
  const radiusAt = opts.radiusAt;

  const group = new THREE.Group();
  group.visible = false;
  scene.add(group);

  const coreTex = makeCoreTexture();
  const core = new THREE.Sprite(new THREE.SpriteMaterial({
    map: coreTex, transparent: true, blending: THREE.AdditiveBlending,
    depthWrite: false, depthTest: false, opacity: 1,
  }));
  core.scale.setScalar(0.5);
  group.add(core);

  const glow = new THREE.Sprite(new THREE.SpriteMaterial({
    map: coreTex, transparent: true, blending: THREE.AdditiveBlending,
    depthWrite: false, depthTest: false, opacity: 0.35,
  }));
  glow.scale.setScalar(1.6);
  group.add(glow);

  const flare = new THREE.Sprite(new THREE.SpriteMaterial({
    map: makeFlareTexture(), transparent: true, blending: THREE.AdditiveBlending,
    depthWrite: false, depthTest: false, opacity: 0,
  }));
  flare.scale.setScalar(2.0);
  group.add(flare);

  // ---------------- 火花 ----------------
  const N = 300;
  const pos = new Float32Array(N * 3);
  const life = new Float32Array(N);
  const seed = new Float32Array(N);
  const vel = new Float32Array(N * 3);
  const maxLife = new Float32Array(N);
  const size = new Float32Array(N);
  const phase = new Float32Array(N);
  for (let i = 0; i < N; i++) { seed[i] = Math.random(); size[i] = 1; phase[i] = Math.random(); }

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('aLife', new THREE.BufferAttribute(life, 1));
  g.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));

  const sparkMat = new THREE.ShaderMaterial({
    vertexShader: SPARK_VERT,
    fragmentShader: SPARK_FRAG,
    transparent: true,
    depthWrite: false,
    depthTest: false,
    blending: THREE.AdditiveBlending,
  });
  const sparks = new THREE.Points(g, sparkMat);
  sparks.frustumCulled = false;
  group.add(sparks);

  let cursor = 0;
  let emitAcc = 0;
  let active = false;
  let fade = 0;          // 收尾淡出 1 → 0
  const head = new THREE.Vector3();   // 彗星头当前的世界坐标（供外部读取）
  const headU = { v: 0 };

  function spiralPoint(u, out) {
    const r = (radiusAt ? radiusAt(u) : opts.R * (1 - u)) + 0.34;
    const a = u * turns() * TAU;
    return out.set(Math.cos(a) * r, H * u, Math.sin(a) * r);
  }

  const _a = new THREE.Vector3();
  const _b = new THREE.Vector3();

  function emit(n) {
    const u = Math.max(0, Math.min(1, headU.v || 0));
    for (let k = 0; k < n; k++) {
      const i = cursor;
      cursor = (cursor + 1) % N;

      // 起点：沿彗星身后一小段随机取点，天然形成尾巴
      const uu = Math.max(0, u - Math.random() * 0.035);
      spiralPoint(uu, _a);
      pos[i * 3] = _a.x + (Math.random() - 0.5) * 0.12;
      pos[i * 3 + 1] = _a.y + (Math.random() - 0.5) * 0.12;
      pos[i * 3 + 2] = _a.z + (Math.random() - 0.5) * 0.12;

      // 速度：主要沿"来路"往回甩，再加一点向外和向上
      spiralPoint(Math.max(0, uu - 0.02), _b);
      const back = _b.clone().sub(_a).normalize();
      const out = new THREE.Vector3(_a.x, 0, _a.z).normalize();
      const sp = 0.9 + Math.random() * 1.5;
      vel[i * 3] = back.x * sp + out.x * 0.35 * Math.random() + (Math.random() - 0.5) * 0.5;
      vel[i * 3 + 1] = back.y * sp * 0.35 + 0.08 + Math.random() * 0.22;
      vel[i * 3 + 2] = back.z * sp + out.z * 0.35 * Math.random() + (Math.random() - 0.5) * 0.5;

      maxLife[i] = 0.35 + Math.random() * 0.55;
      life[i] = 1;
      seed[i] = Math.random();
    }
    g.attributes.position.needsUpdate = true;
    g.attributes.aLife.needsUpdate = true;
    g.attributes.aSeed.needsUpdate = true;
  }

  function setProgress(u) {
    active = true;
    fade = Math.min(1, fade + 0.15);
    const uu = Math.max(0, Math.min(1, u));
    spiralPoint(uu, head);          // 世界坐标
    headU.v = uu;
    // 精灵跟着走；Group 固定在原点，火花坐标因此不用额外补偿
    core.position.copy(head);
    glow.position.copy(head);
    flare.position.copy(head);
    group.visible = true;

    // 越到顶部越亮一点
    const boost = 0.7 + 0.6 * u;
    core.scale.setScalar((0.52 + 0.08 * Math.sin(performance.now() * 0.02)) * boost);
    glow.scale.setScalar(1.65 * boost);
    glow.material.opacity = 0.30 * fade;
    core.material.opacity = fade;
    // 起手/收尾各闪一下星芒
    const flareK = Math.max(0, 1 - Math.abs(u - 0.02) * 12) + Math.max(0, 1 - Math.abs(u - 0.99) * 8);
    flare.material.opacity = Math.min(1, flareK) * 0.9 * fade;
    flare.scale.setScalar(1.9 + flareK * 1.8);
  }

  function update(dt) {
    if (!group.visible) return;

    // 火花物理
    let dirty = false;
    for (let i = 0; i < N; i++) {
      if (life[i] <= 0) continue;
      dirty = true;
      life[i] -= dt / maxLife[i];
      if (life[i] < 0) life[i] = 0;
      pos[i * 3] += vel[i * 3] * dt;
      pos[i * 3 + 1] += vel[i * 3 + 1] * dt;
      pos[i * 3 + 2] += vel[i * 3 + 2] * dt;
      vel[i * 3 + 1] -= 2.2 * dt;             // 轻微重力，火花会下坠
      vel[i * 3] *= 0.985;
      vel[i * 3 + 2] *= 0.985;
    }
    if (dirty) {
      g.attributes.position.needsUpdate = true;
      g.attributes.aLife.needsUpdate = true;
    }

    // 发射
    if (active) {
      emitAcc += dt;
      const interval = 1 / 120;
      while (emitAcc > interval) {
        emitAcc -= interval;
        emit(2);
      }
    }

    // 收尾淡出
    if (!active) {
      fade -= dt * 2.2;
      core.material.opacity = Math.max(0, fade);
      glow.material.opacity = Math.max(0, 0.30 * fade);
      flare.material.opacity *= 0.9;
      if (fade <= 0) { group.visible = false; fade = 0; }
    }
    active = false;   // 每帧都要重新 setProgress 才算"仍在推进"
  }

  function reset() {
    for (let i = 0; i < N; i++) life[i] = 0;
    g.attributes.aLife.needsUpdate = true;
    group.visible = false;
    fade = 0;
  }

  return { group, head, setProgress, update, reset, emit };
}
