import express from 'express';
import path from 'node:path';
import { config, paths } from '../config.js';
import multer from 'multer';
import { getDb, save, audit, readAuth, writeAuth, defaultSettings } from '../store.js';
import { loadFrames, loadStickers, frameById, stickerById, saveAssetUpload, deleteAssetFile } from '../assets.js';
import { findSession, deleteSession, fileOf, shareUrl, shareBase } from '../sessions.js';
import { driveStatus, setClient, authUrl, finishAuth, disconnect, retrySession } from '../drive.js';
import {
  hashSecret, verifySecret, createAdminSession, destroyAdminSession, destroyAllAdminSessions, getAdminSession,
  requireAdmin, clientIp, isLoopback, limiters, loginGuard, loginFailed, loginSucceeded
} from '../security.js';

const assetUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 40 * 1024 * 1024, files: 1, fields: 3 } });
const json = express.json({ limit: '64kb' });

const SETTINGS_SCHEMA = {
  eventName: ['string', 60],
  welcomeText: ['string', 80],
  firstCountdown: ['int', 3, 30],
  shotCountdown: ['int', 2, 30],
  reviewSeconds: ['int', 0, 10],
  shotMultiplier: ['int', 1, 3],
  linkHours: ['int', 1, 720],
  publicBaseUrl: ['url'],
  paperSize: ['enum', ['4x6', '6x4', '2x6', '5x7', '6x8', 'A6', 'A5', 'A4', 'A3', 'Letter']],
  paperSizeNews: ['enum', ['same', '4x6', '6x4', '2x6', '5x7', '6x8', 'A6', 'A5', 'A4', 'A3', 'Letter']],
  stripTwoUp: ['bool'],
  maxCopies: ['int', 1, 10],
  idleSeconds: ['int', 20, 900],
  mirror: ['bool'],
  sound: ['bool'],
  enableGif: ['bool'],
  enableQr: ['bool'],
  enablePrint: ['bool'],
  deleteExpiredFiles: ['bool'],
  defaultPreset: ['enum', ['none', 'warmfilm', 'tealorange', 'korean', 'fuji', 'summer', 'vintage', 'cool', 'mono', 'mononoir']],
  defaultBeauty: ['enum', ['off', 'natural', 'strong']],
  enableNewspaper: ['bool'],
  shareTarget: ['enum', ['local', 'drive']],
  driveFolderName: ['string', 80]
};

function bad(res, msg, code = 400) {
  return res.status(code).json({ error: msg });
}

function validateSettings(input) {
  const out = {};
  for (const [key, rule] of Object.entries(SETTINGS_SCHEMA)) {
    if (!(key in input)) continue;
    const v = input[key];
    const [type, a, b] = rule;
    if (type === 'string') out[key] = String(v ?? '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, a);
    else if (type === 'int') {
      const n = Math.round(Number(v));
      if (!Number.isFinite(n)) throw new Error(`ค่า ${key} ไม่ถูกต้อง`);
      out[key] = Math.min(b, Math.max(a, n));
    } else if (type === 'bool') out[key] = v === true || v === 'true';
    else if (type === 'enum') {
      if (!a.includes(v)) throw new Error(`ค่า ${key} ไม่ถูกต้อง`);
      out[key] = v;
    } else if (type === 'url') {
      const s = String(v ?? '').trim();
      if (!s) out[key] = '';
      else {
        let u;
        try {
          u = new URL(s);
        } catch {
          throw new Error('ลิงก์สาธารณะไม่ถูกต้อง');
        }
        if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) throw new Error('ลิงก์สาธารณะต้องขึ้นต้นด้วย http:// หรือ https://');
        out[key] = (u.origin + u.pathname).replace(/\/+$/, '');
      }
    }
  }
  return out;
}

function dayKey(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function summary(s) {
  return {
    id: s.id,
    createdAt: s.createdAt,
    frameId: s.frameId,
    frameName: s.frameName,
    shots: s.shots,
    preset: s.preset,
    mode: s.mode || 'normal',
    stickers: s.stickers,
    gif: s.gif,
    prints: s.prints,
    views: s.views,
    downloads: s.downloads,
    durationMs: s.durationMs,
    retakes: s.retakes || 0,
    expiresAt: s.expiresAt,
    expired: s.expiresAt < Date.now(),
    purged: s.purged,
    bytes: s.bytes,
    shareUrl: shareUrl(s),
    drive: s.drive ? { status: s.drive.status, link: s.drive.link || '', error: s.drive.error || '' } : null,
    thumb: `/api/admin/sessions/${s.id}/file/thumb.webp`
  };
}

function computeStats() {
  const db = getDb();
  const now = Date.now();
  const today = dayKey(now);
  const list = db.sessions;
  const todays = list.filter(s => dayKey(s.createdAt) === today);
  const sum = (arr, k) => arr.reduce((a, s) => a + (Number(s[k]) || 0), 0);
  const hourly = Array(24).fill(0);
  for (const s of todays) hourly[new Date(s.createdAt).getHours()]++;
  const daily = [];
  for (let i = 13; i >= 0; i--) {
    const d = new Date(now - i * 86400000);
    const k = dayKey(d.getTime());
    const items = list.filter(s => dayKey(s.createdAt) === k);
    daily.push({ date: k, sessions: items.length, prints: sum(items, 'prints') });
  }
  const tally = (key, label) => {
    const m = new Map();
    for (const s of list) {
      const k = s[key] || '-';
      const cur = m.get(k) || { key: k, label: label(s), count: 0 };
      cur.count++;
      m.set(k, cur);
    }
    return [...m.values()].sort((a, b) => b.count - a.count).slice(0, 6);
  };
  const stickerUse = new Map();
  for (const s of list) for (const id of s.stickerIds || []) stickerUse.set(id, (stickerUse.get(id) || 0) + 1);
  const durations = list.filter(s => s.durationMs > 0 && s.durationMs < 3600000).map(s => s.durationMs);
  const viewed = list.filter(s => s.views > 0).length;
  const warnings = [];
  if (!db.settings.kioskPinHash) warnings.push('ยังไม่ได้ตั้ง PIN สำหรับเมนูตั้งค่าที่ตู้');
  if (db.settings.enableQr && !db.settings.publicBaseUrl) warnings.push('ยังไม่ได้ใส่ลิงก์สาธารณะ QR จะใช้ได้เฉพาะมือถือที่ต่อ Wi-Fi วงเดียวกับตู้');
  return {
    today: { sessions: todays.length, prints: sum(todays, 'prints'), views: sum(todays, 'views'), downloads: sum(todays, 'downloads') },
    total: {
      sessions: list.length,
      photos: sum(list, 'shots'),
      prints: sum(list, 'prints'),
      views: sum(list, 'views'),
      downloads: sum(list, 'downloads'),
      gifs: list.filter(s => s.gif).length,
      bytes: sum(list, 'bytes')
    },
    scanRate: list.length ? viewed / list.length : 0,
    avgDurationSec: durations.length ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length / 1000) : 0,
    activeLinks: list.filter(s => s.expiresAt > now && !s.purged).length,
    hourly,
    daily,
    topFrames: tally('frameId', s => s.frameName || 'ไม่ทราบ'),
    topPresets: tally('preset', s => s.preset),
    topModes: tally('mode', s => (s.mode === 'newspaper' ? 'หนังสือพิมพ์' : 'ปกติ')),
    topStickers: [...stickerUse.entries()].map(([id, count]) => ({ key: id, label: stickerById(id)?.name || id, count })).sort((a, b) => b.count - a.count).slice(0, 6),
    recent: list.slice(0, 6).map(summary),
    warnings,
    shareBase: shareBase()
  };
}

export function adminRouter() {
  const r = express.Router();

  r.get('/status', (req, res) => {
    const auth = readAuth();
    const s = getAdminSession(req);
    res.set('Cache-Control', 'no-store').json({ setupNeeded: !auth, loggedIn: Boolean(s), csrf: s?.csrf || null, local: isLoopback(clientIp(req)) });
  });

  r.post('/setup', limiters.login, json, async (req, res) => {
    if (readAuth()) return bad(res, 'ตั้งรหัสผ่านไปแล้ว', 409);
    const ip = clientIp(req);
    if (!isLoopback(ip)) return bad(res, 'ตั้งรหัสผ่านครั้งแรกได้เฉพาะจากเครื่องหน้าตู้', 403);
    const pw = String(req.body?.password || '');
    if (pw.length < 8 || pw.length > 128) return bad(res, 'รหัสผ่านต้องยาว 8–128 ตัวอักษร');
    await writeAuth(await hashSecret(pw));
    audit('admin_setup', {}, ip);
    const csrf = createAdminSession(res, ip, req.get('user-agent'));
    res.json({ ok: true, csrf });
  });

  r.post('/login', limiters.login, json, async (req, res) => {
    const ip = clientIp(req);
    const wait = loginGuard(ip);
    if (wait) return bad(res, `ล็อกชั่วคราว ลองใหม่ใน ${Math.ceil(wait / 60)} นาที`, 429);
    const auth = readAuth();
    if (!auth) return bad(res, 'ยังไม่ได้ตั้งรหัสผ่าน', 409);
    const ok = await verifySecret(String(req.body?.password || '').slice(0, 128), auth.hash, auth.salt);
    if (!ok) {
      loginFailed(ip);
      audit('login_failed', {}, ip);
      return bad(res, 'รหัสผ่านไม่ถูกต้อง', 401);
    }
    loginSucceeded(ip);
    audit('login', {}, ip);
    const csrf = createAdminSession(res, ip, req.get('user-agent'));
    res.json({ ok: true, csrf });
  });

  r.post('/logout', (req, res) => {
    destroyAdminSession(req, res);
    res.json({ ok: true });
  });

  r.get('/google/callback', async (req, res) => {
    const back = String(req.query.state || '').split('.')[1] || '';
    let origin = '';
    try {
      origin = Buffer.from(back, 'base64url').toString('utf8');
      if (!/^http:\/\/(localhost|127\.0\.0\.1|\[::1\]):\d{2,5}$/.test(origin)) origin = '';
    } catch {
      origin = '';
    }
    const to = msg => res.redirect(`${origin}/admin?google=${encodeURIComponent(msg)}#settings`);
    if (req.query.error) return to(req.query.error === 'access_denied' ? 'denied' : 'error');
    try {
      await finishAuth(req.query.code, String(req.query.state || '').split('.')[0]);
      audit('drive_connected', {}, clientIp(req));
      to('ok');
    } catch (err) {
      console.log('  Google Drive:', err.message);
      to('error');
    }
  });

  r.use(requireAdmin);

  r.post('/password', json, async (req, res) => {
    const auth = readAuth();
    const ok = await verifySecret(String(req.body?.current || ''), auth.hash, auth.salt);
    if (!ok) return bad(res, 'รหัสผ่านเดิมไม่ถูกต้อง', 401);
    const next = String(req.body?.next || '');
    if (next.length < 8 || next.length > 128) return bad(res, 'รหัสผ่านใหม่ต้องยาว 8–128 ตัวอักษร');
    await writeAuth(await hashSecret(next));
    destroyAllAdminSessions();
    audit('password_changed', {}, clientIp(req));
    const csrf = createAdminSession(res, clientIp(req), req.get('user-agent'));
    res.json({ ok: true, csrf });
  });

  r.get('/stats', async (req, res) => {
    await loadStickers(getDb().stickers);
    res.set('Cache-Control', 'no-store').json(computeStats());
  });

  r.get('/sessions', (req, res) => {
    const db = getDb();
    const per = Math.min(60, Math.max(6, Number(req.query.per) || 24));
    const page = Math.max(1, Number(req.query.page) || 1);
    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date || '')) ? req.query.date : '';
    const frame = String(req.query.frame || '');
    const status = String(req.query.status || '');
    let list = db.sessions;
    if (date) list = list.filter(s => dayKey(s.createdAt) === date);
    if (frame) list = list.filter(s => s.frameId === frame);
    if (status === 'active') list = list.filter(s => s.expiresAt > Date.now() && !s.purged);
    if (status === 'expired') list = list.filter(s => s.expiresAt <= Date.now() || s.purged);
    if (status === 'printed') list = list.filter(s => s.prints > 0);
    res.set('Cache-Control', 'no-store').json({ total: list.length, page, per, items: list.slice((page - 1) * per, page * per).map(summary) });
  });

  r.get('/sessions/export.csv', (req, res) => {
    const rows = [['id', 'created', 'mode', 'drive_link', 'frame', 'shots', 'preset', 'stickers', 'gif', 'prints', 'views', 'downloads', 'duration_sec', 'expires']];
    for (const s of getDb().sessions) rows.push([s.id, new Date(s.createdAt).toISOString(), s.mode || 'normal', s.drive?.link || '', s.frameName, s.shots, s.preset, s.stickers, s.gif ? 1 : 0, s.prints, s.views, s.downloads, Math.round(s.durationMs / 1000), new Date(s.expiresAt).toISOString()]);
    const csv = '\ufeff' + rows.map(r => r.map(v => {
      let t = String(v ?? '');
      if (/^[=+\-@\t\r]/.test(t)) t = `'${t}`;
      return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
    }).join(',')).join('\r\n');
    res.attachment(`photobooth-${dayKey(Date.now())}.csv`).type('text/csv; charset=utf-8').send(csv);
  });

  r.get('/sessions/:id', (req, res) => {
    const s = findSession(req.params.id);
    if (!s) return res.sendStatus(404);
    res.json({ ...summary(s), adjust: s.adjust, printJobs: s.printJobs, files: ['photo.jpg', 'anim.gif', ...Array.from({ length: s.shots }, (_, i) => `shot-${i + 1}.jpg`)].filter(f => fileOf(s, f)) });
  });

  r.get('/sessions/:id/file/:name', (req, res) => {
    const s = findSession(req.params.id);
    if (!s) return res.sendStatus(404);
    const f = fileOf(s, req.params.name);
    if (!f) return res.sendStatus(404);
    if (req.query.dl === '1') res.attachment(`${s.id}-${req.params.name}`);
    res.set('Cache-Control', 'private, max-age=60');
    res.sendFile(f);
  });

  r.post('/sessions/:id/extend', json, (req, res) => {
    const s = findSession(req.params.id);
    if (!s) return res.sendStatus(404);
    if (s.purged) return bad(res, 'ไฟล์ถูกลบไปแล้ว');
    const hours = Math.min(720, Math.max(1, Math.round(Number(req.body?.hours) || 24)));
    s.expiresAt = Math.max(Date.now(), s.expiresAt) + hours * 3600000;
    save();
    audit('link_extended', { session: s.id, hours }, clientIp(req));
    res.json(summary(s));
  });

  r.post('/sessions/:id/expire', (req, res) => {
    const s = findSession(req.params.id);
    if (!s) return res.sendStatus(404);
    s.expiresAt = Date.now() - 1;
    save();
    audit('link_revoked', { session: s.id }, clientIp(req));
    res.json(summary(s));
  });

  r.post('/sessions/:id/drive', (req, res) => {
    const s = findSession(req.params.id);
    if (!s) return res.sendStatus(404);
    if (s.purged) return bad(res, 'ไฟล์ถูกลบไปแล้ว');
    try {
      retrySession(s);
    } catch (err) {
      return bad(res, err.message);
    }
    res.json(summary(s));
  });

  r.get('/google', (req, res) => {
    res.set('Cache-Control', 'no-store').json({ ...driveStatus(), local: isLoopback(clientIp(req)), redirectUri: `http://127.0.0.1:${config.port}/api/admin/google/callback` });
  });

  r.put('/google/client', json, async (req, res) => {
    try {
      await setClient(req.body?.clientId, req.body?.clientSecret);
    } catch (err) {
      return bad(res, err.message);
    }
    audit('drive_client_saved', {}, clientIp(req));
    res.json(driveStatus());
  });

  r.post('/google/connect', (req, res) => {
    if (!isLoopback(clientIp(req))) return bad(res, 'ต้องเชื่อมต่อจากเครื่องที่รันตู้ (เปิดหลังบ้านผ่าน localhost)');
    const host = String(req.get('host') || '');
    const origin = /^(localhost|127\.0\.0\.1|\[::1\]):\d{2,5}$/.test(host) ? `http://${host}` : `http://127.0.0.1:${config.port}`;
    try {
      const url = authUrl(`http://127.0.0.1:${config.port}/api/admin/google/callback`);
      const u = new URL(url);
      u.searchParams.set('state', `${u.searchParams.get('state')}.${Buffer.from(origin).toString('base64url')}`);
      res.json({ url: u.toString() });
    } catch (err) {
      bad(res, err.message);
    }
  });

  r.post('/google/disconnect', async (req, res) => {
    await disconnect();
    audit('drive_disconnected', {}, clientIp(req));
    res.json(driveStatus());
  });

  r.delete('/sessions/:id', async (req, res) => {
    const ok = await deleteSession(req.params.id);
    if (!ok) return res.sendStatus(404);
    audit('session_deleted', { session: req.params.id }, clientIp(req));
    res.json({ ok: true });
  });

  r.get('/frames', async (req, res) => {
    const list = await loadFrames(getDb().frames);
    res.set('Cache-Control', 'no-store').json(list.map(f => ({ id: f.id, file: f.file, name: f.name, enabled: f.enabled, width: f.width, height: f.height, slots: f.slots, autoSlots: f.autoSlots, manual: f.manual, error: f.error || null, order: f.order, mode: f.mode })));
  });

  r.get('/frames/:id/:kind', async (req, res) => {
    await loadFrames(getDb().frames);
    const f = frameById(req.params.id);
    if (!f) return res.sendStatus(404);
    let file = null;
    if (req.params.kind === 'source' && f.sourcePath) {
      const target = path.resolve(f.sourcePath);
      const inFrames = target.startsWith(path.resolve(config.frameDir) + path.sep);
      const inCache = target.startsWith(path.resolve(paths.cache) + path.sep);
      if ((inFrames || inCache) && !/\.svg$/i.test(target)) file = target;
    } else if (req.params.kind === 'thumb.webp' && !f.error) file = f.thumbPath;
    if (!file) return res.sendStatus(404);
    res.set('Cache-Control', 'private, max-age=60');
    res.sendFile(file);
  });

  r.get('/stickers/:id/thumb.webp', async (req, res) => {
    await loadStickers(getDb().stickers);
    const s = stickerById(req.params.id);
    if (!s || s.error) return res.sendStatus(404);
    res.set('Cache-Control', 'private, max-age=60');
    res.sendFile(s.thumbPath);
  });

  r.patch('/frames/:id', json, async (req, res) => {
    const db = getDb();
    await loadFrames(db.frames);
    const f = frameById(req.params.id);
    if (!f) return res.sendStatus(404);
    const o = { ...(db.frames[f.id] || {}) };
    if ('name' in req.body) o.name = String(req.body.name || '').replace(/[<>\u0000-\u001f]/g, '').trim().slice(0, 40) || undefined;
    if ('enabled' in req.body) o.enabled = req.body.enabled !== false;
    if ('order' in req.body) o.order = Math.max(0, Math.min(999, Math.round(Number(req.body.order) || 0)));
    if ('mode' in req.body) o.mode = req.body.mode === 'newspaper' ? 'newspaper' : 'normal';
    if ('slots' in req.body) {
      if (req.body.slots === null) delete o.slots;
      else {
        if (!Array.isArray(req.body.slots) || req.body.slots.length > 12) return bad(res, 'ช่องรูปไม่ถูกต้อง');
        o.slots = req.body.slots.map(s => ({
          x: Math.max(0, Math.min(f.width - 1, Math.round(+s.x))),
          y: Math.max(0, Math.min(f.height - 1, Math.round(+s.y))),
          w: Math.max(8, Math.min(f.width, Math.round(+s.w))),
          h: Math.max(8, Math.min(f.height, Math.round(+s.h)))
        })).filter(s => Number.isFinite(s.x + s.y + s.w + s.h));
      }
    }
    db.frames[f.id] = o;
    save();
    audit('frame_updated', { frame: f.file }, clientIp(req));
    const list = await loadFrames(db.frames);
    const nf = list.find(x => x.id === f.id);
    res.json({ id: nf.id, name: nf.name, enabled: nf.enabled, slots: nf.slots, autoSlots: nf.autoSlots, manual: nf.manual, mode: nf.mode });
  });

  r.post('/frames', assetUpload.single('file'), async (req, res) => {
    if (!req.file) return bad(res, 'กรุณาเลือกไฟล์');
    const out = await saveAssetUpload('frames', req.file.originalname, req.file.buffer, req.body?.mode === 'newspaper' ? 'newspaper' : 'normal');
    audit('frame_uploaded', { frame: out.file }, clientIp(req));
    await loadFrames(getDb().frames, true);
    res.status(201).json(out);
  });

  r.delete('/frames/:id', async (req, res) => {
    await loadFrames(getDb().frames);
    const f = frameById(req.params.id);
    if (!f || !(await deleteAssetFile('frames', f.id))) return res.sendStatus(404);
    delete getDb().frames[f.id];
    save();
    audit('frame_deleted', { frame: f.file }, clientIp(req));
    await loadFrames(getDb().frames, true);
    res.json({ ok: true });
  });

  r.get('/stickers', async (req, res) => {
    const list = await loadStickers(getDb().stickers);
    res.set('Cache-Control', 'no-store').json(list.map(s => ({ id: s.id, file: s.file, name: s.name, enabled: s.enabled, cutout: s.cutout !== false, error: s.error || null })));
  });

  r.patch('/stickers/:id', json, async (req, res) => {
    const db = getDb();
    await loadStickers(db.stickers);
    const s = stickerById(req.params.id);
    if (!s) return res.sendStatus(404);
    const o = { ...(db.stickers[s.id] || {}) };
    if ('enabled' in req.body) o.enabled = req.body.enabled !== false;
    if ('cutout' in req.body) o.cutout = req.body.cutout !== false;
    db.stickers[s.id] = o;
    save();
    audit('sticker_updated', { sticker: s.file }, clientIp(req));
    await loadStickers(db.stickers);
    res.json({ ok: true });
  });

  r.post('/stickers', assetUpload.single('file'), async (req, res) => {
    if (!req.file) return bad(res, 'กรุณาเลือกไฟล์');
    const out = await saveAssetUpload('stickers', req.file.originalname, req.file.buffer);
    audit('sticker_uploaded', { sticker: out.file }, clientIp(req));
    await loadStickers(getDb().stickers, true);
    res.status(201).json(out);
  });

  r.delete('/stickers/:id', async (req, res) => {
    await loadStickers(getDb().stickers);
    const s = stickerById(req.params.id);
    if (!s || !(await deleteAssetFile('stickers', s.id))) return res.sendStatus(404);
    delete getDb().stickers[s.id];
    save();
    audit('sticker_deleted', { sticker: s.file }, clientIp(req));
    await loadStickers(getDb().stickers, true);
    res.json({ ok: true });
  });

  r.post('/assets/rescan', async (req, res) => {
    const db = getDb();
    const [f, s] = await Promise.all([loadFrames(db.frames, true), loadStickers(db.stickers, true)]);
    res.json({ frames: f.length, stickers: s.length });
  });

  r.get('/settings', (req, res) => {
    const { kioskPinHash, kioskPinSalt, ...rest } = getDb().settings;
    res.set('Cache-Control', 'no-store').json({ ...rest, pinSet: Boolean(kioskPinHash), defaults: defaultSettings, shareBase: shareBase() });
  });

  r.put('/settings', json, (req, res) => {
    let clean;
    try {
      clean = validateSettings(req.body || {});
    } catch (err) {
      return bad(res, err.message);
    }
    const db = getDb();
    Object.assign(db.settings, clean);
    save();
    audit('settings_updated', { keys: Object.keys(clean).join(',') }, clientIp(req));
    const { kioskPinHash, kioskPinSalt, ...rest } = db.settings;
    res.json({ ...rest, pinSet: Boolean(kioskPinHash), shareBase: shareBase() });
  });

  r.put('/kiosk-pin', json, async (req, res) => {
    const db = getDb();
    const pin = String(req.body?.pin ?? '');
    if (pin === '') {
      db.settings.kioskPinHash = '';
      db.settings.kioskPinSalt = '';
    } else {
      if (!/^\d{4,8}$/.test(pin)) return bad(res, 'PIN ต้องเป็นตัวเลข 4–8 หลัก');
      const { hash, salt } = await hashSecret(pin);
      db.settings.kioskPinHash = hash;
      db.settings.kioskPinSalt = salt;
    }
    save();
    audit(pin ? 'kiosk_pin_set' : 'kiosk_pin_cleared', {}, clientIp(req));
    res.json({ pinSet: Boolean(pin) });
  });

  r.get('/audit', (req, res) => {
    res.set('Cache-Control', 'no-store').json(getDb().audit.slice(0, 200));
  });

  return r;
}
