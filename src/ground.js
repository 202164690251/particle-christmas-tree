import * as THREE from 'three';
import { TAU, mulberry32 } from './utils.js';

const RING_FRAG = /* glsl */ `
  uniform vec3 uColor, uColor2;
  uniform float uTime, uSize, uIntensity;
  varying vec2 vUv;

  void main() {
    vec2 p = (vUv - 0.5) * 2.0 * uSize;
    float r = length(p);
    float ang = atan(p.y, p.x);

    float acc = 0.0;
    for (int i = 0; i < 3; i++) {
      float fi = float(i);
      float R = 2.72 + fi * 0.78;
      float w = 0.020 + fi * 0.010;
      float ring = exp(-pow((r - R) / w, 2.0));
      float seg = pow(0.5 + 0.5 * cos(ang * 2.0 - uTime * 0.9 + fi * 2.1), 5.0);
      acc += ring * (0.10 + 0.85 * seg);
    }

    float haze = exp(-pow(r / 2.3, 2.0)) * 0.05;
    float fade = smoothstep(uSize * 0.98, uSize * 0.30, r);

    vec3 col = uColor * acc * uIntensity * 0.85 + uColor2 * haze;
    float a = clamp(acc * 0.85 + haze, 0.0, 1.0) * fade;
    if (a < 0.003) discard;
    gl_FragColor = vec4(col, a);
  }
`;

const FIBER_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const FIBER_FRAG = /* glsl */ `
  uniform vec3 uColor;
  uniform float uTime, uOpacity;
  varying vec2 vUv;
  void main() {
    float f = fract(vUv.x - uTime * 0.07);
    float pulse = pow(1.0 - abs(f - 0.5) * 2.0, 16.0);
    float a = uOpacity * (0.10 + 2.6 * pulse);
    if (a < 0.004) discard;
    gl_FragColor = vec4(uColor * (0.5 + 3.0 * pulse), a);
  }
`;

export class Ground {
  constructor(scene, theme) {
    this.scene = scene;
    this.time = 0;

    // ---- 地面光环 ----
    this.ringUniforms = {
      uColor: { value: new THREE.Color(theme.ring) },
      uColor2: { value: new THREE.Color(theme.accent) },
      uTime: { value: 0 },
      uSize: { value: 12.0 },
      uIntensity: { value: 1.0 },
    };
    const plane = new THREE.PlaneGeometry(24, 24, 1, 1);
    const mat = new THREE.ShaderMaterial({
      uniforms: this.ringUniforms,
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
      `,
      fragmentShader: RING_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.rings = new THREE.Mesh(plane, mat);
    this.rings.rotation.x = -Math.PI / 2;
    this.rings.position.y = 0.002;
    this.rings.renderOrder = -1;
    this.scene.add(this.rings);

    this._buildFibers(theme);
  }

  _buildFibers(theme) {
    this.fiberUniforms = {
      uColor: { value: new THREE.Color(theme.accent) },
      uTime: { value: 0 },
      uOpacity: { value: 0.32 },
    };
    const mat = new THREE.ShaderMaterial({
      uniforms: this.fiberUniforms,
      vertexShader: FIBER_VERT,
      fragmentShader: FIBER_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    const rnd = mulberry32(31337);
    const group = new THREE.Group();
    const count = 4;
    for (let i = 0; i < count; i++) {
      const R = 2.55 + i * 0.42 + rnd() * 0.3;
      const wob = 0.25 + rnd() * 0.45;
      const pts = [];
      const N = 120;
      const phase = rnd() * TAU;
      for (let k = 0; k <= N; k++) {
        const a = (k / N) * TAU;
        const rr = R + Math.sin(a * 2 + phase) * wob + Math.sin(a * 5 + phase * 1.7) * wob * 0.35;
        pts.push(new THREE.Vector3(
          Math.cos(a) * rr,
          0.012 + Math.sin(a * 3 + phase) * 0.01,
          Math.sin(a) * rr,
        ));
      }
      const curve = new THREE.CatmullRomCurve3(pts, true);
      const geo = new THREE.TubeGeometry(curve, 220, 0.009 + rnd() * 0.006, 4, true);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.renderOrder = 0;
      group.add(mesh);
    }
    this.fibers = group;
    this.scene.add(group);
  }

  setTheme(theme) {
    this.ringUniforms.uColor.value.set(theme.ring);
    this.ringUniforms.uColor2.value.set(theme.accent);
    this.fiberUniforms.uColor.value.set(theme.accent);
  }

  update(dt, { expand = 0, reveal = 1 } = {}) {
    this.time += dt;
    this.ringUniforms.uTime.value = this.time;
    this.fiberUniforms.uTime.value = this.time;
    this.ringUniforms.uIntensity.value = (0.35 + 0.65 * reveal) * (1.0 + expand * 0.9);
    this.fiberUniforms.uOpacity.value = (0.12 + 0.18 * reveal) + expand * 0.45;
    this.rings.scale.setScalar(1 + expand * 0.06);
  }
}
