import * as THREE from 'three';
import { mulberry32, TAU } from './utils.js';

const STAR_VERT = /* glsl */ `
  uniform float uTime, uPixelRatio, uSize, uScale, uReveal, uCometPower;
  uniform vec3 uComet;
  attribute float aSize, aPhase;
  attribute vec3 aColor;
  varying vec3 vColor;
  varying float vA;
  void main() {
    // 开场彗星经过时：附近的空气粒子被点亮、并朝它轻轻聚拢
    float cd = distance(position, uComet);
    float infl = uCometPower * exp(-cd * 0.55);
    vec3 p = mix(position, uComet, infl * 0.22);

    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    float tw = 0.55 + 0.45 * sin(uTime * (0.6 + aPhase * 2.4) + aPhase * 12.0);
    gl_PointSize = clamp(aSize * uSize * uPixelRatio * (uScale / max(-mv.z, 1.0)), 0.6, 9.0) * (1.0 + infl * 2.2);
    vColor = mix(aColor, vec3(1.6, 1.55, 1.25), infl * 0.85);
    vA = (0.25 + 0.75 * tw) * uReveal * (1.0 + infl * 3.5);
  }
`;

const STAR_FRAG = /* glsl */ `
  varying vec3 vColor;
  varying float vA;
  void main() {
    vec2 q = gl_PointCoord - 0.5;
    float d = length(q);
    float a = pow(smoothstep(0.5, 0.0, d), 2.0) * vA;
    if (a < 0.01) discard;
    gl_FragColor = vec4(vColor, a);
  }
`;

export class Sky {
  constructor(scene, theme) {
    this.scene = scene;
    this.time = 0;

    const rnd = mulberry32(2026);
    const N = 2600;
    const pos = new Float32Array(N * 3);
    const size = new Float32Array(N);
    const phase = new Float32Array(N);
    const col = new Float32Array(N * 3);

    for (let i = 0; i < N; i++) {
      // 球壳分布
      const u = rnd(), v = rnd();
      const theta = u * TAU;
      const phi = Math.acos(2 * v - 1);
      const R = 34 + rnd() * 26;
      const x = Math.sin(phi) * Math.cos(theta) * R;
      const y = Math.cos(phi) * R;
      const z = Math.sin(phi) * Math.sin(theta) * R;
      pos[i * 3] = x;
      pos[i * 3 + 1] = Math.abs(y) * 0.85 + 2.0;   // 主要分布在上半空
      pos[i * 3 + 2] = z;

      const t = rnd();
      size[i] = t < 0.9 ? 0.7 + rnd() * 1.1 : 2.0 + rnd() * 2.2;
      phase[i] = rnd();

      const w = 0.75 + rnd() * 0.25;
      col[i * 3] = w;
      col[i * 3 + 1] = w;
      col[i * 3 + 2] = 1.0;
    }

    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
    g.setAttribute('aPhase', new THREE.BufferAttribute(phase, 1));
    g.setAttribute('aColor', new THREE.BufferAttribute(col, 3));

    this.uniforms = {
      uTime: { value: 0 },
      uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 2) },
      uSize: { value: 1.0 },
      uScale: { value: 55.0 },
      uReveal: { value: 1 },
      uComet: { value: new THREE.Vector3(0, -99, 0) },
      uCometPower: { value: 0 },
    };
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: STAR_VERT,
      fragmentShader: STAR_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.points = new THREE.Points(g, mat);
    this.points.frustumCulled = false;
    this.scene.add(this.points);

    this.setTheme(theme);
  }

  setTheme(theme) {
    // 星空颜色跟随主题，但保持很淡
    this.points.material.uniforms.uSize.value = 1.0;
  }

  update(dt) {
    this.time += dt;
    this.uniforms.uTime.value = this.time;
    this.points.rotation.y = this.time * 0.004;
  }
}

// 漂浮的尘埃微粒，给画面增加空气感
export class Dust {
  constructor(scene, theme) {
    this.scene = scene;
    const rnd = mulberry32(5150);
    const N = 900;
    const pos = new Float32Array(N * 3);
    const size = new Float32Array(N);
    const phase = new Float32Array(N);
    this.basePos = new Float32Array(N * 3);

    for (let i = 0; i < N; i++) {
      const a = rnd() * TAU;
      const r = 1.2 + rnd() * 7.5;
      const y = rnd() * 9.0 - 0.2;
      pos[i * 3] = Math.cos(a) * r;
      pos[i * 3 + 1] = y;
      pos[i * 3 + 2] = Math.sin(a) * r;
      size[i] = 0.6 + rnd() * 1.6;
      phase[i] = rnd();
    }
    this.basePos.set(pos);

    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
    g.setAttribute('aPhase', new THREE.BufferAttribute(phase, 1));

    const col = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) {
      col[i * 3] = 1; col[i * 3 + 1] = 1; col[i * 3 + 2] = 1;
    }
    g.setAttribute('aColor', new THREE.BufferAttribute(col, 3));

    this.uniforms = {
      uTime: { value: 0 },
      uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 2) },
      uSize: { value: 1.0 },
      uScale: { value: 34.0 },
      uReveal: { value: 1 },
      uComet: { value: new THREE.Vector3(0, -99, 0) },
      uCometPower: { value: 0 },
    };
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: STAR_VERT,
      fragmentShader: STAR_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.points = new THREE.Points(g, mat);
    this.points.frustumCulled = false;
    this.scene.add(this.points);
    this.time = 0;
    this.amount = 0.6;
  }

  update(dt, { expand = 0, wind = 0, reveal = 1, comet = null, cometPower = 0 } = {}) {
    this.time += dt;
    this.uniforms.uTime.value = this.time;
    const pos = this.points.geometry.getAttribute('position');
    const arr = pos.array;
    const n = arr.length / 3;
    for (let i = 0; i < n; i++) {
      const ph = i * 0.37;
      arr[i * 3] = this.basePos[i * 3] + Math.sin(this.time * 0.25 + ph) * 0.5 + wind * 0.8;
      arr[i * 3 + 1] = this.basePos[i * 3 + 1] + Math.sin(this.time * 0.18 + ph * 1.3) * 0.32;
      arr[i * 3 + 2] = this.basePos[i * 3 + 2] + Math.cos(this.time * 0.22 + ph) * 0.5;
    }
    pos.needsUpdate = true;
    this.points.material.uniforms.uSize.value = 0.75 + this.amount * 0.5 + expand * 0.6;
    this.points.material.uniforms.uReveal.value = 0.15 + 0.85 * reveal;
    if (this.points.material.uniforms.uComet && comet) {
      this.points.material.uniforms.uComet.value.copy(comet);
      this.points.material.uniforms.uCometPower.value = cometPower;
    }
  }
}
