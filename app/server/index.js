import express from 'express';
import helmet from 'helmet';
import path from 'node:path';
import fs from 'node:fs/promises';
import { config } from './config.js';
import { getDb, flush } from './store.js';
import { loadFrames, loadStickers } from './assets.js';
import { purgeExpired, shareBase } from './sessions.js';
import { publicOnlyGate, localOnly, limiters } from './security.js';
import { ensureModels } from './models.js';
import { loadDrive, startDriveWorker } from './drive.js';
import { paths } from './config.js';
import { kioskRouter, printCss } from './routes/kiosk.js';
import { adminRouter } from './routes/admin.js';
import { shareRouter } from './routes/share.js';

const app = express();
const pub = path.join(config.root, 'public');
const nm = path.join(config.root, 'node_modules');

app.disable('x-powered-by');
app.set('trust proxy', config.trustProxy ? 'loopback' : false);
app.set('etag', 'strong');

app.use(helmet({
  contentSecurityPolicy: {
    useDefaults: false,
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'"],
      imgSrc: ["'self'", 'data:', 'blob:'],
      mediaSrc: ["'self'", 'blob:'],
      fontSrc: ["'self'"],
      connectSrc: ["'self'"],
      workerSrc: ["'self'", 'blob:'],
      objectSrc: ["'none'"],
      baseUri: ["'none'"],
      formAction: ["'self'"],
      frameAncestors: ["'none'"]
    }
  },
  strictTransportSecurity: config.secureCookies ? { maxAge: 15552000 } : false,
  crossOriginEmbedderPolicy: false,
  referrerPolicy: { policy: 'no-referrer' }
}));
app.use((req, res, next) => {
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=(), payment=(), usb=()');
  next();
});
const ASSET_VER = Date.now().toString(36);
app.use((req, res, next) => {
  const m = /^\/v\/[a-z0-9]{1,16}(\/.*)$/.exec(req.url);
  if (m) req.url = m[1];
  next();
});
app.use(publicOnlyGate);

const noCache = res => res.setHeader('Cache-Control', 'no-cache');
const staticOpts = { index: false, fallthrough: true, dotfiles: 'deny', setHeaders: noCache };
const htmlCache = new Map();
const KIOSK_CSP = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' 'unsafe-eval'; style-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self'; connect-src 'self'; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
async function sendHtml(res, file, csp) {
  const full = path.join(pub, file);
  const st = await fs.stat(full);
  let hit = htmlCache.get(file);
  if (!hit || hit.mtime !== st.mtimeMs) {
    const ver = `${ASSET_VER}${Math.round(st.mtimeMs).toString(36).slice(-4)}`;
    hit = { mtime: st.mtimeMs, html: (await fs.readFile(full, 'utf8')).replace(/(href|src)="\/(css|js)\//g, `$1="/v/${ver}/$2/`) };
    htmlCache.set(file, hit);
  }
  const html = hit.html;
  if (csp) res.setHeader('Content-Security-Policy', csp);
  res.set('Cache-Control', 'no-store').type('html').send(html);
}
app.get('/favicon.svg', (req, res) => res.sendFile(path.join(pub, 'icons', 'favicon.svg')));
app.use('/share-assets', express.static(path.join(pub, 'share'), staticOpts));
app.use('/vendor/fonts', express.static(path.join(nm, '@fontsource', 'ibm-plex-sans-thai', 'files'), { index: false, fallthrough: true, dotfiles: 'deny', maxAge: '30d' }));
app.use('/p', shareRouter());

const kioskGate = localOnly('kiosk');
const adminGate = localOnly('admin');

app.use('/css', express.static(path.join(pub, 'css'), staticOpts));
app.use('/icons', express.static(path.join(pub, 'icons'), staticOpts));
app.use('/js/shared', express.static(path.join(pub, 'js', 'shared'), staticOpts));
app.use('/js/kiosk', kioskGate, express.static(path.join(pub, 'js', 'kiosk'), staticOpts));
app.use('/js/admin', adminGate, express.static(path.join(pub, 'js', 'admin'), staticOpts));
app.use('/vendor/gifenc', kioskGate, express.static(path.join(nm, 'gifenc', 'dist'), staticOpts));
app.use('/vendor/mediapipe', kioskGate, express.static(path.join(nm, '@mediapipe', 'tasks-vision'), staticOpts));
app.use('/vendor/models', kioskGate, express.static(paths.models, { ...staticOpts, extensions: false }));
app.get('/print.css', kioskGate, printCss);
app.get('/', kioskGate, (req, res, next) => sendHtml(res, 'index.html', KIOSK_CSP).catch(next));
app.get('/admin', adminGate, (req, res, next) => sendHtml(res, 'admin.html').catch(next));

app.use('/api/admin', adminGate, limiters.api, adminRouter());
app.use('/api', kioskGate, limiters.api, kioskRouter());

app.use((req, res) => res.status(404).type('text/plain').send('Not found'));

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = err.status || err.statusCode || (err.code?.startsWith?.('LIMIT_') ? 413 : 500);
  if (status >= 500) console.error(err);
  const msg = status === 413 ? 'ไฟล์ใหญ่เกินไป' : status < 500 ? err.message || 'คำขอไม่ถูกต้อง' : 'เกิดข้อผิดพลาดในระบบ';
  if (req.path.startsWith('/api')) return res.status(status).json({ error: msg });
  res.status(status).type('text/plain').send(msg);
});

await loadDrive();
const server = app.listen(config.port, config.host, async () => {
  console.log(`Photo Booth พร้อมใช้งาน`);
  console.log(`  หน้าตู้      http://localhost:${config.port}`);
  console.log(`  หลังบ้าน     http://localhost:${config.port}/admin`);
  console.log(getDb().settings.shareTarget === 'drive' ? '  ลิงก์ QR     Google Drive' : `  ลิงก์ QR     ${shareBase()}/p/…`);
  console.log(`  กรอบรูป     ${config.frameDir}`);
  console.log(`  สติกเกอร์   ${config.stickerDir}`);
  console.log(`  เก็บรูปที่   ${config.dataDir}`);
  const db = getDb();
  const [f, s] = await Promise.all([loadFrames(db.frames), loadStickers(db.stickers)]);
  console.log(`  พบกรอบ ${f.length} แบบ (${f.filter(x => x.slots?.length).length} แบบใช้ได้), สติกเกอร์ ${s.length} ชิ้น`);
  ensureModels().catch(() => {});
  startDriveWorker();
});
server.requestTimeout = 120000;
server.headersTimeout = 30000;

setInterval(() => purgeExpired().catch(() => {}), 10 * 60 * 1000).unref();

async function shutdown() {
  server.close();
  await flush().catch(() => {});
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
