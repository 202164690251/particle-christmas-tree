// 四种粒子成形：圣诞树 / 星光云 / 圣诞花环 / 爱心
// 所有形态共享同一套粒子缓冲区，只是每颗粒子有 4 组目标坐标
import { TAU } from './utils.js';

export const FORMATIONS = [
  { id: 'tree', name: '圣诞树', icon: '🎄', sub: 'THE CHRISTMAS TREE', caption: '让美好，慢慢聚拢' },
  { id: 'cloud', name: '星光云', icon: '✨', sub: 'A SKY FULL OF MEMORIES', caption: '每一颗星，都有故事' },
  { id: 'wreath', name: '圣诞花环', icon: '❁', sub: 'A WREATH OF WARMTH', caption: '把祝福，绕成一圈' },
  { id: 'heart', name: '爱心', icon: '♥', sub: 'MADE OF LIGHT & LOVE', caption: '心跳之处，皆是星光' },
];

export const CY = 3.25;          // 各形态的垂直中心
export const TREE_H = 6.4;
export const TREE_R = 2.45;

// 爱心轮廓：归一化到"高度 = 1"，中心在原点
function heartOutline(n = 360) {
  const pts = [];
  for (let i = 0; i < n; i++) {
    const t = (i / n) * TAU;
    const x = 16 * Math.pow(Math.sin(t), 3);
    const y = 13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t);
    pts.push([x, y]);
  }
  let minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9;
  for (const [x, y] of pts) {
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minY = Math.min(minY, y); maxY = Math.max(maxY, y);
  }
  const h = maxY - minY;
  const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
  return {
    pts: pts.map(([x, y]) => [(x - cx) / h, (y - cy) / h]),
    w: (maxX - minX) / h,
  };
}
const HEART = heartOutline();
export const HEART_SIZE = 4.5;   // 高度（世界单位）

// 树形：与 tree.js 里的圆锥分布一致
function treeRadius(u) {
  const base = TREE_R * Math.pow(1 - u, 0.92);
  const ripple = 1 + 0.017 * Math.sin(u * Math.PI * 2 * 9.0);
  return base * ripple;
}

// 生成 n 颗粒子的三种额外形态
export function makeFormations(n, rnd) {
  const cloud = new Float32Array(n * 3);
  const wreath = new Float32Array(n * 3);
  const heart = new Float32Array(n * 3);

  for (let i = 0; i < n; i++) {
    // ---------- 星光云：椭球壳 + 稀疏内核 ----------
    {
      // 星云：比原来大一圈、更稀薄、横向更宽；少量粒子甩到外围，像刚爆开
      const th = rnd() * TAU;
      const ph = Math.acos(2 * rnd() - 1);
      const outer = rnd() < 0.06;
      const shell = outer ? 1.25 + rnd() * 0.55 : 0.42 + Math.pow(rnd(), 0.7) * 0.62;
      const R = 4.35 * shell;
      cloud[i * 3] = Math.sin(ph) * Math.cos(th) * R * 1.22;
      cloud[i * 3 + 1] = CY + Math.cos(ph) * R * 0.78;
      cloud[i * 3 + 2] = Math.sin(ph) * Math.sin(th) * R * 1.22;
    }

    // ---------- 圣诞花环：XY 平面的圆环（管状） ----------
    {
      const a = rnd() * TAU;             // 绕环
      const b = rnd() * TAU;             // 管截面
      const tube = 0.62 * Math.sqrt(rnd());
      const ringR = 2.42 + Math.cos(b) * tube;
      wreath[i * 3] = Math.cos(a) * ringR;
      wreath[i * 3 + 1] = CY + Math.sin(a) * ringR;
      wreath[i * 3 + 2] = Math.sin(b) * tube;
      // 环上点缀一些"松枝"似的抖动
      const spray = rnd() < 0.22 ? (rnd() - 0.5) * 0.55 : 0;
      wreath[i * 3] += Math.cos(a) * spray;
      wreath[i * 3 + 1] += Math.sin(a) * spray;
    }

    // ---------- 爱心：轮廓填充 + 中间厚边缘薄 ----------
    {
      const idx = Math.floor(rnd() * HEART.pts.length);
      const [nx, ny] = HEART.pts[idx];
      const f = Math.sqrt(rnd());                 // 0 中心 → 1 边缘
      const S = HEART_SIZE;
      heart[i * 3] = nx * S * f;
      heart[i * 3 + 1] = CY + ny * S * f;
      heart[i * 3 + 2] = (rnd() * 2 - 1) * 0.78 * Math.sqrt(Math.max(0, 1 - f * f));
    }
  }

  return { cloud, wreath, heart };
}

// 照片/挂饰在各形态下的位置（count 张，均匀分布）
export function photoPositions(formation, count, turns = 2.6) {
  const out = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const p = i / Math.max(1, count - 1);
    if (formation === 'tree') {
      const u = 0.13 + p * 0.74;
      const ang = u * turns * TAU + 0.5;
      const r = treeRadius(u) + 0.28;
      out[i * 3] = Math.cos(ang) * r;
      out[i * 3 + 1] = TREE_H * u - 0.02;
      out[i * 3 + 2] = Math.sin(ang) * r;
    } else if (formation === 'cloud') {
      // 黄金角螺旋，铺在壳上
      const a = p * TAU * 2.2 + 0.6;
      const y = (p - 0.5) * 4.6;
      const R = 3.55 * Math.sqrt(Math.max(0.05, 1 - Math.pow(y / 3.6, 2)));
      out[i * 3] = Math.cos(a) * R * 1.08;
      out[i * 3 + 1] = CY + y;
      out[i * 3 + 2] = Math.sin(a) * R * 1.08;
    } else if (formation === 'wreath') {
      const a = p * TAU + Math.PI * 0.25;
      out[i * 3] = Math.cos(a) * 2.42;
      out[i * 3 + 1] = CY + Math.sin(a) * 2.42;
      out[i * 3 + 2] = 0.34;
    } else {
      // 爱心：贴着轮廓排一圈
      const idx = Math.floor(p * (HEART.pts.length - 1));
      const [nx, ny] = HEART.pts[idx];
      out[i * 3] = nx * HEART_SIZE * 0.92;
      out[i * 3 + 1] = CY + ny * HEART_SIZE * 0.92;
      out[i * 3 + 2] = 0.42;
    }
  }
  return out;
}
