// 打包成可分享的 zip：不依赖第三方库，路径用标准正斜杠、文件名用 UTF-8
// 用法：node tools/pack-share.mjs [输出文件名]
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const OUT_NAME = process.argv[2] || 'christmastree-share.zip';
const OUT = path.join(ROOT, OUT_NAME);

// ---------- CRC32 ----------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// ---------- 收集文件 ----------
const ROOT_FILES = ['index.html', 'styles.css', 'server.mjs', 'package.json', 'README.md', 'start.bat', 'pack-share.bat'];
const DIRS = ['src', 'vendor', 'assets', 'docs', 'tools'];
const SKIP_EXT = new Set(['.zip']);

const entries = [];
function addFile(abs, rel) {
  if (SKIP_EXT.has(path.extname(abs).toLowerCase())) return;
  if (/^\d+\.jpe?g$/i.test(rel)) return;              // 根目录里的私人照片不打包
  const st = fs.statSync(abs);
  entries.push({ rel: rel.split(path.sep).join('/'), abs, mtime: st.mtime, size: st.size });
}
function walk(dirAbs, dirRel) {
  for (const name of fs.readdirSync(dirAbs)) {
    if (name === '.git' || name === 'node_modules') continue;
    const abs = path.join(dirAbs, name);
    const rel = path.join(dirRel, name);
    const st = fs.statSync(abs);
    if (st.isDirectory()) walk(abs, rel);
    else addFile(abs, rel);
  }
}

for (const f of ROOT_FILES) {
  const abs = path.join(ROOT, f);
  if (fs.existsSync(abs)) addFile(abs, f);
  else console.log('  skip (missing):', f);
}
for (const d of DIRS) {
  const abs = path.join(ROOT, d);
  if (fs.existsSync(abs)) walk(abs, d);
}

// ---------- 组装 zip ----------
function dosTime(d) {
  const time = ((d.getHours() & 31) << 11) | ((d.getMinutes() & 63) << 5) | ((d.getSeconds() / 2) & 31);
  const date = (((d.getFullYear() - 1980) & 127) << 9) | (((d.getMonth() + 1) & 15) << 5) | (d.getDate() & 31);
  return { time: time & 0xffff, date: date & 0xffff };
}

const chunks = [];
const central = [];
let offset = 0;
let rawTotal = 0;

for (const e of entries) {
  const data = fs.readFileSync(e.abs);
  rawTotal += data.length;
  const deflated = zlib.deflateRawSync(data, { level: 9 });
  const useDeflate = deflated.length < data.length;
  const payload = useDeflate ? deflated : data;
  const method = useDeflate ? 8 : 0;
  const crc = crc32(data);
  const nameBuf = Buffer.from(e.rel, 'utf8');
  const { time, date } = dosTime(e.mtime);

  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);          // version needed
  local.writeUInt16LE(0x0800, 6);      // flag: UTF-8 文件名
  local.writeUInt16LE(method, 8);
  local.writeUInt16LE(time, 10);
  local.writeUInt16LE(date, 12);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(payload.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(nameBuf.length, 26);
  local.writeUInt16LE(0, 28);

  chunks.push(local, nameBuf, payload);

  const cen = Buffer.alloc(46);
  cen.writeUInt32LE(0x02014b50, 0);
  cen.writeUInt16LE(20, 4);            // version made by
  cen.writeUInt16LE(20, 6);            // version needed
  cen.writeUInt16LE(0x0800, 8);
  cen.writeUInt16LE(method, 10);
  cen.writeUInt16LE(time, 12);
  cen.writeUInt16LE(date, 14);
  cen.writeUInt32LE(crc, 16);
  cen.writeUInt32LE(payload.length, 20);
  cen.writeUInt32LE(data.length, 24);
  cen.writeUInt16LE(nameBuf.length, 28);
  cen.writeUInt16LE(0, 30);            // extra
  cen.writeUInt16LE(0, 32);            // comment
  cen.writeUInt16LE(0, 34);            // disk
  cen.writeUInt16LE(0, 36);            // int attrs
  cen.writeUInt32LE(0, 38);            // ext attrs
  cen.writeUInt32LE(offset, 42);       // local header offset
  central.push(cen, nameBuf);

  offset += local.length + nameBuf.length + payload.length;
}

const centralBuf = Buffer.concat(central);
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0);
end.writeUInt16LE(0, 4);
end.writeUInt16LE(0, 6);
end.writeUInt16LE(entries.length, 8);
end.writeUInt16LE(entries.length, 10);
end.writeUInt32LE(centralBuf.length, 12);
end.writeUInt32LE(offset, 16);
end.writeUInt16LE(0, 20);

fs.writeFileSync(OUT, Buffer.concat([...chunks, centralBuf, end]));

const mb = (fs.statSync(OUT).size / 1024 / 1024).toFixed(1);
console.log('');
console.log('  ✔ 打包完成');
console.log('  文件：' + path.basename(OUT));
console.log('  大小：' + mb + ' MB（原始 ' + (rawTotal / 1024 / 1024).toFixed(1) + ' MB）');
console.log('  条目：' + entries.length + ' 个');
console.log('');
console.log('  发送给朋友 → 解压 → 双击 start.bat');
console.log('');
