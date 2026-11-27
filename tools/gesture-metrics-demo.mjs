// 手势识别的原理演示脚本：在浏览器控制台/无摄像头环境下验证关键点→意图的换算
// 用法：node tools/gesture-metrics-demo.mjs  （纯逻辑，不依赖浏览器）

const TAU = Math.PI * 2;
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, (a.z - b.z) * 0.6);

// 与 src/hands.js 中 GestureEngine.metrics 完全一致的算法
function metrics(lm) {
  const palmIdx = [0, 5, 9, 13, 17];
  let px = 0, py = 0;
  for (const i of palmIdx) { px += lm[i].x; py += lm[i].y; }
  px /= 5; py /= 5;

  const handScale = Math.max(dist(lm[0], lm[9]), 1e-4);
  const pinchRaw = dist(lm[4], lm[8]) / handScale;

  const fingers = [[8, 6], [12, 10], [16, 14], [20, 18]];
  let extended = 0;
  for (const [tip, pip] of fingers) {
    if (dist(lm[0], lm[tip]) > dist(lm[0], lm[pip]) * 1.12) extended++;
  }
  return { handScale, pinchRaw, extended, openness: extended / 4 };
}

// 三种典型姿势（每个关键点 21 个，坐标归一到 0..1）
const base = {
  wrist: [0, 0],
  thumb: [[-0.09, -0.03], [-0.145, -0.06], [-0.17, -0.09], [-0.19, -0.12]],
  index: [[-0.075, -0.10], [-0.082, -0.165], [-0.086, -0.215], [-0.088, -0.255]],
  middle: [[-0.005, -0.115], [-0.005, -0.185], [-0.005, -0.24], [-0.005, -0.285]],
  ring: [[0.065, -0.105], [0.072, -0.17], [0.076, -0.225], [0.078, -0.265]],
  pinky: [[0.125, -0.082], [0.136, -0.135], [0.142, -0.18], [0.146, -0.215]],
};

function pose(kind, cx = 0.5, cy = 0.76) {
  const L = new Array(21);
  const put = (i, dx, dy) => { L[i] = { x: cx + dx, y: cy + dy, z: 0 }; };
  put(0, ...base.wrist);
  base.thumb.forEach((p, i) => put(1 + i, ...p));

  const chains = [[5, base.index], [9, base.middle], [13, base.ring], [17, base.pinky]];
  for (const [start, pts] of chains) {
    pts.forEach((p, i) => {
      if (i === 0) return put(start, ...p);
      if (kind === 'fist') {
        const k = (i / 3) * 0.72;            // 蜷曲：指尖朝手腕折回
        return put(start + i, p[0] * (1 - k * 0.4), p[1] * (1 - k));
      }
      put(start + i, ...p);
    });
  }
  if (kind === 'pinch') {
    put(4, -0.088, -0.205);
    L[7] = { x: cx - 0.084, y: cy - 0.19, z: 0 };
    L[8] = { x: cx - 0.088, y: cy - 0.20, z: 0 };
  }
  return L;
}

for (const kind of ['open', 'fist', 'pinch']) {
  const m = metrics(pose(kind));
  console.log(
    kind.padEnd(6),
    '手掌尺度=', m.handScale.toFixed(3),
    ' 捏合度=', m.pinchRaw.toFixed(2),
    ' 伸展数=', m.extended,
    ' → 意图=',
    m.pinchRaw < 0.52 ? '抓取/旋转' : m.extended === 0 ? '收拢' : m.extended >= 4 ? '绽放' : '悬停',
  );
}
