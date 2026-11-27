import * as THREE from 'three';

// 放射状烟花（对应粉色参考里树右侧的爆裂）
export class Fireworks {
  constructor(scene) {
    this.scene = scene;
    this.max = 2200;
    this.pos = new Float32Array(this.max * 2 * 3);
    this.col = new Float32Array(this.max * 2 * 3);

    this.p = new Float32Array(this.max * 3);
    this.v = new Float32Array(this.max * 3);
    this.life = new Float32Array(this.max);
    this.maxLife = new Float32Array(this.max);
    this.base = new Float32Array(this.max * 3);
    this.active = new Uint8Array(this.max);
    this.cursor = 0;

    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('color', new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage));

    const mat = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 1,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.lines = new THREE.LineSegments(g, mat);
    this.lines.frustumCulled = false;
    this.lines.renderOrder = 3;
    this.scene.add(this.lines);

    // 爆心闪光
    this.flashes = [];
    for (let i = 0; i < 6; i++) {
      const s = new THREE.Sprite(new THREE.SpriteMaterial({
        map: makeFlash(),
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        opacity: 0,
      }));
      s.scale.setScalar(1);
      s.visible = false;
      this.scene.add(s);
      this.flashes.push({ sprite: s, t: 0, dur: 0.6 });
    }
  }

  spawn(origin, colors, count = 190, power = 1) {
    for (let i = 0; i < count; i++) {
      const idx = this.cursor;
      this.cursor = (this.cursor + 1) % this.max;

      // 球面方向 + 轻微上偏
      const u = Math.random(), v = Math.random();
      const th = u * Math.PI * 2;
      const ph = Math.acos(2 * v - 1);
      let dx = Math.sin(ph) * Math.cos(th);
      let dy = Math.cos(ph) * 0.85 + 0.25;
      let dz = Math.sin(ph) * Math.sin(th);
      const len = Math.hypot(dx, dy, dz) || 1;
      dx /= len; dy /= len; dz /= len;

      const sp = (2.2 + Math.random() * 4.6) * power;
      this.p[idx * 3] = origin.x;
      this.p[idx * 3 + 1] = origin.y;
      this.p[idx * 3 + 2] = origin.z;
      this.v[idx * 3] = dx * sp;
      this.v[idx * 3 + 1] = dy * sp;
      this.v[idx * 3 + 2] = dz * sp;

      const c = new THREE.Color(colors[Math.floor(Math.random() * colors.length)]);
      this.base[idx * 3] = c.r * (1.4 + Math.random() * 1.2);
      this.base[idx * 3 + 1] = c.g * (1.4 + Math.random() * 1.2);
      this.base[idx * 3 + 2] = c.b * (1.4 + Math.random() * 1.2);

      this.maxLife[idx] = 0.9 + Math.random() * 1.5;
      this.life[idx] = this.maxLife[idx];
      this.active[idx] = 1;
    }

    // 闪光
    const f = this.flashes.find((x) => !x.sprite.visible) || this.flashes[0];
    f.sprite.visible = true;
    f.sprite.position.copy(origin);
    f.sprite.material.color.set(colors[0]);
    f.sprite.material.opacity = 0.9;
    f.t = 0;
    f.dur = 0.55;
  }

  update(dt) {
    const drag = Math.exp(-1.9 * dt);
    const grav = 3.1;

    for (let i = 0; i < this.max; i++) {
      const o = i * 6;
      if (!this.active[i]) {
        // 熄灭：两点重合且颜色为 0
        this.pos[o] = this.pos[o + 1] = this.pos[o + 2] = 0;
        this.pos[o + 3] = this.pos[o + 4] = this.pos[o + 5] = 0;
        this.col[o] = this.col[o + 1] = this.col[o + 2] = 0;
        this.col[o + 3] = this.col[o + 4] = this.col[o + 5] = 0;
        continue;
      }
      this.life[i] -= dt;
      if (this.life[i] <= 0) {
        this.active[i] = 0;
        continue;
      }

      const k = i * 3;
      this.v[k] *= drag;
      this.v[k + 1] = this.v[k + 1] * drag - grav * dt;
      this.v[k + 2] *= drag;

      this.p[k] += this.v[k] * dt;
      this.p[k + 1] += this.v[k + 1] * dt;
      this.p[k + 2] += this.v[k + 2] * dt;

      // 淡出
      const t = this.life[i] / this.maxLife[i];
      const a = Math.pow(t, 1.5);
      const trail = 0.055 + 0.09 * t;

      this.pos[o] = this.p[k];
      this.pos[o + 1] = this.p[k + 1];
      this.pos[o + 2] = this.p[k + 2];
      this.pos[o + 3] = this.p[k] - this.v[k] * trail;
      this.pos[o + 4] = this.p[k + 1] - this.v[k + 1] * trail;
      this.pos[o + 5] = this.p[k + 2] - this.v[k + 2] * trail;

      this.col[o] = this.base[k] * a;
      this.col[o + 1] = this.base[k + 1] * a;
      this.col[o + 2] = this.base[k + 2] * a;
      this.col[o + 3] = this.base[k] * a * 0.15;
      this.col[o + 4] = this.base[k + 1] * a * 0.15;
      this.col[o + 5] = this.base[k + 2] * a * 0.15;
    }

    this.lines.geometry.getAttribute('position').needsUpdate = true;
    this.lines.geometry.getAttribute('color').needsUpdate = true;

    for (const f of this.flashes) {
      if (!f.sprite.visible) continue;
      f.t += dt;
      const k = f.t / f.dur;
      if (k >= 1) { f.sprite.visible = false; continue; }
      f.sprite.material.opacity = (1 - k) * 0.9;
      f.sprite.scale.setScalar(0.8 + k * 3.4);
    }
  }
}

function makeFlash() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.25, 'rgba(255,255,255,0.6)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
