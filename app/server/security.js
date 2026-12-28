import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { rateLimit, ipKeyGenerator } from 'express-rate-limit';
import { config } from './config.js';

const scrypt = promisify(crypto.scrypt);
const SESSION_TTL = 8 * 60 * 60 * 1000;
const IDLE_TTL = 60 * 60 * 1000;
const sessions = new Map();
const kioskUnlocks = new Map();
const failures = new Map();

export async function hashSecret(secret, salt = crypto.randomBytes(16).toString('hex')) {
  const key = await scrypt(String(secret).normalize('NFKC'), salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return { hash: key.toString('hex'), salt };
}

export async function verifySecret(secret, hash, salt) {
  if (!hash || !salt) return false;
  const { hash: test } = await hashSecret(secret, salt);
  const a = Buffer.from(test, 'hex'), b = Buffer.from(hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function token(bytes = 24) {
  return crypto.randomBytes(bytes).toString('base64url');
}

function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function cookieFlags(maxAgeSec) {
  return `Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSec}${config.secureCookies ? '; Secure' : ''}`;
}

export function createAdminSession(res, ip, ua) {
  const sid = token(32);
  const csrf = token(24);
  const now = Date.now();
  sessions.set(sid, { csrf, created: now, seen: now, ip, ua: String(ua || '').slice(0, 200) });
  res.setHeader('Set-Cookie', `pb_admin=${sid}; ${cookieFlags(SESSION_TTL / 1000)}`);
  return csrf;
}

export function destroyAdminSession(req, res) {
  const sid = parseCookies(req).pb_admin;
  if (sid) sessions.delete(sid);
  res.setHeader('Set-Cookie', `pb_admin=; ${cookieFlags(0)}`);
}

export function destroyAllAdminSessions() {
  sessions.clear();
}

export function getAdminSession(req) {
  const sid = parseCookies(req).pb_admin;
  if (!sid) return null;
  const s = sessions.get(sid);
  if (!s) return null;
  const now = Date.now();
  if (now - s.created > SESSION_TTL || now - s.seen > IDLE_TTL) {
    sessions.delete(sid);
    return null;
  }
  s.seen = now;
  return s;
}

export function requireAdmin(req, res, next) {
  const s = getAdminSession(req);
  if (!s) return res.status(401).json({ error: 'กรุณาเข้าสู่ระบบ' });
  if (!['GET', 'HEAD'].includes(req.method)) {
    const sent = String(req.get('x-csrf-token') || '');
    const ok = sent.length === s.csrf.length && crypto.timingSafeEqual(Buffer.from(sent), Buffer.from(s.csrf));
    if (!ok) return res.status(403).json({ error: 'คำขอไม่ถูกต้อง (CSRF)' });
  }
  req.admin = s;
  next();
}

export function issueKioskUnlock() {
  const t = token(24);
  kioskUnlocks.set(t, Date.now() + 10 * 60 * 1000);
  return t;
}

export function checkKioskUnlock(req) {
  const t = String(req.get('x-kiosk-unlock') || '');
  const exp = kioskUnlocks.get(t);
  if (!exp) return false;
  if (exp < Date.now()) {
    kioskUnlocks.delete(t);
    return false;
  }
  return true;
}

export function clientIp(req) {
  return String(req.ip || req.socket.remoteAddress || '').replace(/^::ffff:/, '');
}

export function isLoopback(ip) {
  return ip === '127.0.0.1' || ip === '::1' || ip.startsWith('127.');
}

export function isPrivate(ip) {
  if (isLoopback(ip)) return true;
  if (/^10\./.test(ip) || /^192\.168\./.test(ip) || /^169\.254\./.test(ip)) return true;
  const m = ip.match(/^172\.(\d+)\./);
  if (m && +m[1] >= 16 && +m[1] <= 31) return true;
  return /^f[cd][0-9a-f]{2}:/i.test(ip) || /^fe80:/i.test(ip);
}

export function viaTunnel(req) {
  return Boolean(req.headers['cf-connecting-ip'] || req.headers['cf-ray'] || req.headers['x-forwarded-host'] || req.headers['cdn-loop']);
}

function deny(res) {
  res.status(404).type('text/plain').send('Not found');
}

export function publicOnlyGate(req, res, next) {
  if (!viaTunnel(req)) return next();
  const p = req.path;
  if (p.startsWith('/p/') || p.startsWith('/share-assets/') || p === '/favicon.svg' || p.startsWith('/vendor/fonts/')) return next();
  return deny(res);
}

export function localOnly(kind) {
  return (req, res, next) => {
    if (viaTunnel(req)) return deny(res);
    const ip = clientIp(req);
    if (isLoopback(ip)) return next();
    if (kind === 'admin' && config.allowLanAdmin && isPrivate(ip)) return next();
    if (kind === 'kiosk' && config.allowLanKiosk && isPrivate(ip)) return next();
    return deny(res);
  };
}

export function loginGuard(ip) {
  const rec = failures.get(ip);
  if (rec && rec.until > Date.now()) return Math.ceil((rec.until - Date.now()) / 1000);
  return 0;
}

export function loginFailed(ip) {
  const rec = failures.get(ip) || { count: 0, until: 0 };
  rec.count += 1;
  if (rec.count >= 5) {
    rec.until = Date.now() + 15 * 60 * 1000;
    rec.count = 0;
  }
  failures.set(ip, rec);
}

export function loginSucceeded(ip) {
  failures.delete(ip);
}

export const limiters = {
  login: rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: 'draft-8', legacyHeaders: false, message: { error: 'ลองหลายครั้งเกินไป กรุณารอสักครู่' } }),
  pin: rateLimit({ windowMs: 10 * 60 * 1000, limit: 10, standardHeaders: 'draft-8', legacyHeaders: false, message: { error: 'ลองหลายครั้งเกินไป กรุณารอสักครู่' } }),
  share: rateLimit({ windowMs: 60 * 1000, limit: 120, standardHeaders: 'draft-8', legacyHeaders: false, keyGenerator: req => ipKeyGenerator(String(req.headers['cf-connecting-ip'] || clientIp(req))) }),
  api: rateLimit({ windowMs: 60 * 1000, limit: 600, standardHeaders: 'draft-8', legacyHeaders: false })
};

setInterval(() => {
  const now = Date.now();
  for (const [k, s] of sessions) if (now - s.created > SESSION_TTL || now - s.seen > IDLE_TTL) sessions.delete(k);
  for (const [k, exp] of kioskUnlocks) if (exp < now) kioskUnlocks.delete(k);
  for (const [k, r] of failures) if (r.until && r.until < now) failures.delete(k);
}, 5 * 60 * 1000).unref();
