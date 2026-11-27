// 极简静态服务器：无需构建、离线可用
// 用法: node server.mjs [port]
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import url from 'node:url';
import { spawn } from 'node:child_process';

const ROOT = path.dirname(url.fileURLToPath(import.meta.url));
const PORT = Number(process.argv[2] || process.env.PORT || 8123);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.task': 'application/octet-stream',
  '.bin': 'application/octet-stream',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.map': 'application/json; charset=utf-8',
};

const server = http.createServer((req, res) => {
  try {
    const parsed = url.parse(req.url);
    let pathname = decodeURIComponent(parsed.pathname || '/');
    if (pathname === '/') pathname = '/index.html';

    const filePath = path.join(ROOT, path.normalize(pathname).replace(/^(\.\.[/\\])+/, ''));
    if (!filePath.startsWith(ROOT)) {
      res.writeHead(403).end('Forbidden');
      return;
    }
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('404 Not Found: ' + pathname);
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const stat = fs.statSync(filePath);
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': 'no-cache',
      // MediaPipe 的部分实现会用到 SharedArrayBuffer，需要这两个头（有则更好）
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'credentialless',
    });
    fs.createReadStream(filePath).pipe(res);
  } catch (err) {
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' }).end('500 ' + err.message);
  }
});

// 端口被占用时自动往后找，并可选自动打开浏览器（避免 start.bat 里"先开浏览器后起服务"的竞态）
const WANT_OPEN = process.argv.includes('--open');
let currentPort = PORT;
let attempts = 0;

function openBrowser(url) {
  if (!WANT_OPEN) return;
  try {
    const cmd = process.platform === 'win32' ? 'cmd' : process.platform === 'darwin' ? 'open' : 'xdg-open';
    const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
    spawn(cmd, args, { detached: true, stdio: 'ignore' }).unref();
  } catch (e) { /* 打不开就算了，控制台有地址 */ }
}

function onListening() {
  const url = 'http://127.0.0.1:' + currentPort;
  console.log('');
  console.log('  🎄  指尖圣诞树已启动');
  console.log('  ➜  ' + url);
  if (currentPort !== PORT) console.log('     （端口 ' + PORT + ' 被占用，已自动换成 ' + currentPort + '）');
  console.log('');
  console.log('  提示：手势操控需要摄像头权限，首次会弹出浏览器授权。');
  console.log('  按 Ctrl+C 停止。');
  console.log('');
  openBrowser(url);
}

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE' && attempts < 20) {
    attempts++;
    currentPort = PORT + attempts;
    console.log('  端口 ' + (currentPort - 1) + ' 被占用，改用 ' + currentPort + ' …');
    setTimeout(() => server.listen(currentPort, '127.0.0.1'), 120);
  } else {
    console.error('  启动失败：' + err.message);
    process.exit(1);
  }
});

server.on('listening', onListening);
server.listen(currentPort, '127.0.0.1');

