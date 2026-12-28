import fs from 'node:fs/promises';
import fss from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';
import { config, paths } from './config.js';
import { getDb, save } from './store.js';
import { token } from './security.js';

const PRESETS = new Set(['none', 'warmfilm', 'tealorange', 'korean', 'fuji', 'summer', 'vintage', 'cool', 'mono', 'mononoir', 'custom']);
const ADJUST_KEYS = ['lutMix', 'exposure', 'contrast', 'saturation', 'warmth', 'grain', 'vignette', 'smooth', 'white', 'rosy', 'lip', 'eye', 'slim'];

function bad(msg) {
  return Object.assign(new Error(msg), { status: 400 });
}

function dayFolder(ts) {
  const d = new Date(ts);
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function sessionDir(s) {
  const dir = path.resolve(paths.sessions, s.dir);
  if (!dir.startsWith(path.resolve(paths.sessions) + path.sep)) throw bad('path');
  return dir;
}

export function lanAddress() {
  const nets = os.networkInterfaces();
  for (const list of Object.values(nets)) for (const n of list || []) if (n.family === 'IPv4' && !n.internal && /^(192\.168|10\.|172\.(1[6-9]|2\d|3[01]))/.test(n.address)) return n.address;
  return 'localhost';
}

export function shareBase() {
  const raw = String(getDb().settings.publicBaseUrl || '').trim();
  if (raw) {
    try {
      const u = new URL(raw);
      if (u.protocol === 'https:' || u.protocol === 'http:') return u.origin + u.pathname.replace(/\/+$/, '');
    } catch {}
  }
  return `http://${lanAddress()}:${config.port}`;
}

export function shareUrl(s) {
  return `${shareBase()}/p/${s.token}`;
}

function cleanMeta(input) {
  let m;
  try {
    m = JSON.parse(String(input || '{}'));
  } catch {
    throw bad('ข้อมูลไม่ถูกต้อง');
  }
  const num = (v, min, max, d = 0) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d;
  };
  const adjust = {};
  for (const k of ADJUST_KEYS) adjust[k] = Math.round(num(m.adjust?.[k], -100, 100));
  return {
    frameId: String(m.frameId || '').replace(/[^a-f0-9]/g, '').slice(0, 12),
    mode: m.mode === 'newspaper' ? 'newspaper' : 'normal',
    preset: PRESETS.has(m.preset) ? m.preset : 'custom',
    adjust,
    stickers: Math.round(num(m.stickers, 0, 200)),
    stickerIds: Array.isArray(m.stickerIds) ? m.stickerIds.map(x => String(x).replace(/[^a-f0-9]/g, '').slice(0, 12)).filter(Boolean).slice(0, 200) : [],
    startedAt: num(m.startedAt, 0, Date.now() + 60000, Date.now()),
    retakes: Math.round(num(m.retakes, 0, 50)),
    assign: Array.isArray(m.assign) ? m.assign.slice(0, 36).map(x => Math.round(num(x, -1, 35, -1))) : []
  };
}

async function verifyJpeg(buf, maxSide = 8000) {
  const meta = await sharp(buf, { failOn: 'error' }).metadata().catch(() => null);
  if (!meta || !['jpeg', 'png', 'webp'].includes(meta.format)) throw bad('ไฟล์รูปไม่ถูกต้อง');
  if (meta.width > maxSide || meta.height > maxSide) throw bad('รูปใหญ่เกินไป');
  return meta;
}

function isGif(buf) {
  const head = buf.subarray(0, 6).toString('ascii');
  return head === 'GIF89a' || head === 'GIF87a';
}

export async function createSession({ files, metaRaw, frame }) {
  const meta = cleanMeta(metaRaw);
  const photo = files.photo?.[0];
  if (!photo) throw bad('ไม่พบรูปภาพ');
  await verifyJpeg(photo.buffer);
  const db = getDb();
  const now = Date.now();
  const id = crypto.randomBytes(8).toString('hex');
  const rel = path.join(dayFolder(now), id);
  const dir = path.join(paths.sessions, rel);
  await fs.mkdir(dir, { recursive: true });
  const photoBuf = await sharp(photo.buffer).rotate().jpeg({ quality: 93, chromaSubsampling: '4:4:4', mozjpeg: true }).toBuffer();
  await fs.writeFile(path.join(dir, 'photo.jpg'), photoBuf);
  await sharp(photoBuf).resize({ width: 480, height: 480, fit: 'inside' }).webp({ quality: 78 }).toFile(path.join(dir, 'thumb.webp'));
  let bytes = photoBuf.length;
  let gif = false;
  const g = files.gif?.[0];
  if (g && db.settings.enableGif) {
    if (!isGif(g.buffer)) throw bad('ไฟล์ GIF ไม่ถูกต้อง');
    await fs.writeFile(path.join(dir, 'anim.gif'), g.buffer);
    bytes += g.buffer.length;
    gif = true;
  }
  const shots = files.shots || [];
  let n = 0;
  for (const s of shots.slice(0, 36)) {
    await verifyJpeg(s.buffer);
    const out = await sharp(s.buffer).jpeg({ quality: 92, mozjpeg: true }).toBuffer();
    await fs.writeFile(path.join(dir, `shot-${++n}.jpg`), out);
    bytes += out.length;
  }
  const session = {
    id,
    token: token(18),
    createdAt: now,
    startedAt: Math.min(meta.startedAt, now),
    durationMs: Math.max(0, now - meta.startedAt),
    frameId: frame?.id || meta.frameId,
    frameName: frame?.name || '',
    slots: frame?.slots?.length || n,
    shots: n,
    mode: meta.mode,
    preset: meta.preset,
    adjust: meta.adjust,
    stickers: meta.stickers,
    stickerIds: meta.stickerIds,
    retakes: meta.retakes,
    assign: meta.assign,
    gif,
    prints: 0,
    printJobs: [],
    views: 0,
    downloads: 0,
    lastViewAt: 0,
    expiresAt: now + Math.max(1, Number(db.settings.linkHours) || 48) * 3600 * 1000,
    dir: rel,
    bytes,
    purged: false
  };
  db.sessions.unshift(session);
  save();
  return session;
}

export function findSession(id) {
  return getDb().sessions.find(s => s.id === id);
}

export function findByToken(t) {
  if (typeof t !== 'string' || t.length < 16 || t.length > 40) return null;
  const buf = Buffer.from(t);
  return getDb().sessions.find(s => {
    const b = Buffer.from(s.token);
    return b.length === buf.length && crypto.timingSafeEqual(b, buf);
  }) || null;
}

export function recordPrint(s, copies) {
  const c = Math.max(1, Math.min(Number(getDb().settings.maxCopies) || 3, Math.round(Number(copies) || 1)));
  s.prints += c;
  s.printJobs.push({ at: Date.now(), copies: c });
  save();
  return c;
}

export async function deleteSession(id) {
  const db = getDb();
  const i = db.sessions.findIndex(s => s.id === id);
  if (i < 0) return false;
  const s = db.sessions[i];
  await fs.rm(sessionDir(s), { recursive: true, force: true });
  db.sessions.splice(i, 1);
  save();
  return true;
}

export async function purgeExpired() {
  const db = getDb();
  if (!db.settings.deleteExpiredFiles) return 0;
  const now = Date.now();
  let n = 0;
  for (const s of db.sessions) {
    if (s.purged || s.expiresAt > now) continue;
    await fs.rm(sessionDir(s), { recursive: true, force: true }).catch(() => {});
    s.purged = true;
    n++;
  }
  if (n) save();
  return n;
}

export function fileOf(s, name) {
  const allowed = new Set(['photo.jpg', 'thumb.webp', 'anim.gif']);
  if (!allowed.has(name) && !/^shot-\d{1,2}\.jpg$/.test(name)) return null;
  const f = path.join(sessionDir(s), name);
  return fss.existsSync(f) ? f : null;
}
