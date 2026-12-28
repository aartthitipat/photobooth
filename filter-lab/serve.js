import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { exec } from 'node:child_process';

const root = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 4100;
const MODELS = [
  ['face_landmarker.task', 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task'],
  ['selfie_segmenter.tflite', 'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/latest/selfie_segmenter.tflite']
];
const MOUNTS = [
  ['/mp/', path.join(root, 'node_modules', '@mediapipe', 'tasks-vision')],
  ['/fonts/', path.join(root, 'node_modules', '@fontsource', 'ibm-plex-sans-thai')],
  ['/models/', path.join(root, 'models')],
  ['/', path.join(root, 'public')]
];
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.task': 'application/octet-stream',
  '.tflite': 'application/octet-stream',
  '.cube': 'text/plain; charset=utf-8'
};

function download(url, dest, redirects = 0) {
  return new Promise((resolve, reject) => {
    https.get(url, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects < 5) {
        res.resume();
        return resolve(download(new URL(res.headers.location, url).href, dest, redirects + 1));
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode}`));
      }
      const total = Number(res.headers['content-length']) || 0;
      let got = 0;
      const tmp = `${dest}.part`;
      const out = fs.createWriteStream(tmp);
      res.on('data', chunk => {
        got += chunk.length;
        if (total) process.stdout.write(`\r  ${path.basename(dest)} ${Math.round((got / total) * 100)}%   `);
      });
      res.pipe(out);
      out.on('finish', () => out.close(async () => {
        await fsp.rename(tmp, dest);
        process.stdout.write('\n');
        resolve();
      }));
      out.on('error', reject);
    }).on('error', reject);
  });
}

async function ensureModels() {
  await fsp.mkdir(path.join(root, 'models'), { recursive: true });
  for (const [name, url] of MODELS) {
    const dest = path.join(root, 'models', name);
    try {
      const st = await fsp.stat(dest);
      if (st.size > 1000) continue;
    } catch {}
    console.log(`กำลังดาวน์โหลดโมเดล ${name} …`);
    try {
      await download(url, dest);
    } catch (err) {
      console.log(`  ดาวน์โหลด ${name} ไม่สำเร็จ (${err.message}) ฟิลเตอร์หน้า/พื้นหลังจะใช้ไม่ได้จนกว่าจะต่อเน็ตแล้วเปิดใหม่`);
    }
  }
}

function resolveFile(urlPath) {
  for (const [prefix, dir] of MOUNTS) {
    if (!urlPath.startsWith(prefix)) continue;
    const rel = decodeURIComponent(urlPath.slice(prefix.length)) || 'index.html';
    const file = path.normalize(path.join(dir, rel));
    if (!file.startsWith(dir + path.sep) && file !== dir) return null;
    return file;
  }
  return null;
}

const server = http.createServer(async (req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405).end();
    return;
  }
  const urlPath = new URL(req.url, 'http://x').pathname;
  const file = resolveFile(urlPath);
  if (!file) {
    res.writeHead(404).end('not found');
    return;
  }
  try {
    const st = await fsp.stat(file);
    if (!st.isFile()) throw new Error('dir');
    res.writeHead(200, {
      'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' 'unsafe-eval'; style-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; connect-src 'self'; worker-src 'self' blob:; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
      'Referrer-Policy': 'no-referrer'
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  } catch {
    res.writeHead(404).end('not found');
  }
});

await ensureModels();
server.listen(PORT, '127.0.0.1', () => {
  console.log('');
  console.log('  Filter Lab พร้อมใช้งาน');
  console.log(`  เปิดเบราว์เซอร์ที่ http://localhost:${PORT}`);
  console.log('');
  if (process.platform === 'win32' && !process.env.NO_OPEN) exec(`start "" http://localhost:${PORT}`);
});
