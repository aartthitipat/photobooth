import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { paths } from './config.js';
import { getDb, save, audit } from './store.js';
import { sessionDir } from './sessions.js';

const OAUTH = process.env.GOOGLE_OAUTH_BASE || 'https://accounts.google.com';
const TOKEN_URL = process.env.GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token';
const API = process.env.GOOGLE_API_BASE || 'https://www.googleapis.com';
const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const FOLDER = 'application/vnd.google-apps.folder';

let cfg = {};
let access = { token: '', exp: 0 };
let lastError = '';
let busy = false;
let timer = null;
const states = new Map();

async function persist() {
  const tmp = `${paths.google}.${process.pid}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(cfg), { mode: 0o600 });
  await fs.rename(tmp, paths.google);
}

export async function loadDrive() {
  try {
    cfg = JSON.parse(await fs.readFile(paths.google, 'utf8')) || {};
  } catch {
    cfg = {};
  }
  cfg.folders ||= {};
}

export function driveReady() {
  return Boolean(cfg.clientId && cfg.clientSecret && cfg.refreshToken);
}

export function driveWanted() {
  return getDb().settings.shareTarget === 'drive' && driveReady();
}

export function driveStatus() {
  const db = getDb();
  const pending = db.sessions.filter(s => s.drive && s.drive.status !== 'done').length;
  return {
    configured: Boolean(cfg.clientId && cfg.clientSecret),
    connected: Boolean(cfg.refreshToken),
    email: cfg.email || '',
    name: cfg.name || '',
    clientId: cfg.clientId || '',
    secretSet: Boolean(cfg.clientSecret),
    pending,
    lastError
  };
}

export async function setClient(clientId, clientSecret) {
  const id = String(clientId || '').trim();
  const secret = String(clientSecret || '').trim();
  if (!/^[\w.-]{10,200}\.apps\.googleusercontent\.com$/.test(id)) throw Object.assign(new Error('Client ID ไม่ถูกต้อง (ต้องลงท้ายด้วย .apps.googleusercontent.com)'), { status: 400 });
  if (secret && !/^[\w-]{10,120}$/.test(secret)) throw Object.assign(new Error('Client secret ไม่ถูกต้อง'), { status: 400 });
  if (id !== cfg.clientId) {
    cfg.refreshToken = '';
    cfg.email = '';
    cfg.rootId = '';
    cfg.folders = {};
    access = { token: '', exp: 0 };
  }
  cfg.clientId = id;
  if (secret) cfg.clientSecret = secret;
  await persist();
}

export function authUrl(redirectUri) {
  if (!cfg.clientId || !cfg.clientSecret) throw Object.assign(new Error('กรอก Client ID และ Client secret ก่อน'), { status: 400 });
  const state = crypto.randomBytes(24).toString('base64url');
  const now = Date.now();
  for (const [k, v] of states) if (v.exp < now) states.delete(k);
  states.set(state, { redirectUri, exp: now + 10 * 60000 });
  const q = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: SCOPE,
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
    state
  });
  return `${OAUTH}/o/oauth2/v2/auth?${q}`;
}

async function tokenRequest(params) {
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: cfg.clientId, client_secret: cfg.clientSecret, ...params }),
    signal: AbortSignal.timeout(20000)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error_description || data.error || `HTTP ${res.status}`), { code: data.error });
  return data;
}

export async function finishAuth(code, state) {
  const st = states.get(String(state || ''));
  states.delete(String(state || ''));
  if (!st || st.exp < Date.now()) throw new Error('ลิงก์เชื่อมต่อหมดอายุ กรุณากดเชื่อมต่อใหม่');
  const data = await tokenRequest({ code: String(code || ''), grant_type: 'authorization_code', redirect_uri: st.redirectUri });
  if (!data.refresh_token) throw new Error('Google ไม่ส่ง refresh token มา กรุณาลองเชื่อมต่อใหม่');
  cfg.refreshToken = data.refresh_token;
  access = { token: data.access_token, exp: Date.now() + (data.expires_in || 3600) * 1000 };
  cfg.rootId = '';
  cfg.folders = {};
  try {
    const about = await gapi('GET', '/drive/v3/about?fields=user(displayName,emailAddress)');
    cfg.email = about.user?.emailAddress || '';
    cfg.name = about.user?.displayName || '';
  } catch {
    cfg.email = '';
  }
  lastError = '';
  await persist();
  kick();
  return driveStatus();
}

export async function disconnect() {
  const t = cfg.refreshToken;
  cfg.refreshToken = '';
  cfg.email = '';
  cfg.name = '';
  cfg.rootId = '';
  cfg.folders = {};
  access = { token: '', exp: 0 };
  await persist();
  if (t) fetch(`${TOKEN_URL.replace(/\/token$/, '')}/revoke?token=${encodeURIComponent(t)}`, { method: 'POST', signal: AbortSignal.timeout(8000) }).catch(() => {});
}

async function accessToken() {
  if (access.token && Date.now() < access.exp - 60000) return access.token;
  if (!driveReady()) throw new Error('ยังไม่ได้เชื่อมต่อ Google Drive');
  try {
    const data = await tokenRequest({ refresh_token: cfg.refreshToken, grant_type: 'refresh_token' });
    access = { token: data.access_token, exp: Date.now() + (data.expires_in || 3600) * 1000 };
    return access.token;
  } catch (err) {
    if (err.code === 'invalid_grant') {
      cfg.refreshToken = '';
      await persist();
      throw new Error('การเชื่อมต่อ Google Drive หมดอายุ กรุณาเชื่อมต่อใหม่ที่หลังบ้าน');
    }
    throw err;
  }
}

async function gapi(method, url, { json, body, headers = {} } = {}) {
  const token = await accessToken();
  const res = await fetch(API + url, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(json ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: json ? JSON.stringify(json) : body,
    signal: AbortSignal.timeout(120000)
  });
  const text = await res.text();
  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {}
  if (res.status === 401) access = { token: '', exp: 0 };
  if (!res.ok) throw new Error(`Google Drive ${res.status}: ${data.error?.message || text.slice(0, 120)}`);
  return data;
}

async function createFolder(name, parent) {
  const f = await gapi('POST', '/drive/v3/files?fields=id', { json: { name, mimeType: FOLDER, ...(parent ? { parents: [parent] } : {}) } });
  return f.id;
}

async function folderAlive(id) {
  try {
    const f = await gapi('GET', `/drive/v3/files/${encodeURIComponent(id)}?fields=id,trashed`);
    return f.id && !f.trashed;
  } catch {
    return false;
  }
}

async function rootFolder() {
  const name = (getDb().settings.driveFolderName || 'Photo Booth').slice(0, 80);
  if (cfg.rootId && cfg.rootName === name && (await folderAlive(cfg.rootId))) return cfg.rootId;
  cfg.rootId = await createFolder(name);
  cfg.rootName = name;
  cfg.folders = {};
  await persist();
  return cfg.rootId;
}

async function dayFolder(day) {
  const root = await rootFolder();
  const key = `${root}:${day}`;
  if (cfg.folders[key] && (await folderAlive(cfg.folders[key]))) return cfg.folders[key];
  cfg.folders[key] = await createFolder(day, root);
  await persist();
  return cfg.folders[key];
}

async function uploadFile(name, mime, buf, parent) {
  const boundary = `pb${crypto.randomBytes(12).toString('hex')}`;
  const meta = Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name, parents: [parent] })}\r\n--${boundary}\r\nContent-Type: ${mime}\r\n\r\n`);
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  return gapi('POST', '/upload/drive/v3/files?uploadType=multipart&fields=id,webViewLink', {
    body: Buffer.concat([meta, buf, tail]),
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }
  });
}

async function shareAnyone(id) {
  await gapi('POST', `/drive/v3/files/${encodeURIComponent(id)}/permissions?fields=id`, { json: { role: 'reader', type: 'anyone', allowFileDiscovery: false } });
}

function stamp(t) {
  const d = new Date(t);
  const p = n => String(n).padStart(2, '0');
  return { day: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`, time: `${p(d.getHours())}.${p(d.getMinutes())}.${p(d.getSeconds())}` };
}

async function uploadSession(s) {
  const dir = sessionDir(s);
  const { day, time } = stamp(s.createdAt);
  const base = `${time} ${s.id.slice(0, 6)}`;
  const parent = await dayFolder(day);
  const photo = await fs.readFile(path.join(dir, 'photo.jpg'));
  let gif = null;
  if (s.gif) gif = await fs.readFile(path.join(dir, 'anim.gif')).catch(() => null);
  if (gif) {
    if (!s.drive.folderId) {
      s.drive.folderId = await createFolder(base, parent);
      save();
    }
    const folderId = s.drive.folderId;
    if (!s.drive.shared) {
      await shareAnyone(folderId);
      s.drive.shared = true;
      save();
    }
    if (!s.drive.fileId) {
      s.drive.fileId = (await uploadFile(`${base}.jpg`, 'image/jpeg', photo, folderId)).id;
      save();
    }
    if (!s.drive.gifId) {
      s.drive.gifId = (await uploadFile(`${base}.gif`, 'image/gif', gif, folderId)).id;
      save();
    }
    s.drive.link = `https://drive.google.com/drive/folders/${folderId}`;
  } else {
    if (!s.drive.fileId) {
      s.drive.fileId = (await uploadFile(`${base}.jpg`, 'image/jpeg', photo, parent)).id;
      save();
    }
    if (!s.drive.shared) {
      await shareAnyone(s.drive.fileId);
      s.drive.shared = true;
    }
    s.drive.link = `https://drive.google.com/file/d/${s.drive.fileId}/view`;
  }
}

export function queueSession(s) {
  if (!driveWanted() || s.purged) return false;
  s.drive = { status: 'pending', tries: 0, next: 0 };
  save();
  kick();
  return true;
}

export function retrySession(s) {
  if (!driveReady()) throw Object.assign(new Error('ยังไม่ได้เชื่อมต่อ Google Drive'), { status: 400 });
  s.drive = { ...(s.drive || {}), status: 'pending', tries: 0, next: 0, error: '' };
  save();
  kick();
}

function kick() {
  clearTimeout(timer);
  timer = setTimeout(work, 50);
}

async function work() {
  if (busy) return;
  busy = true;
  try {
    for (;;) {
      if (!driveReady()) break;
      const now = Date.now();
      const s = getDb().sessions.find(x => x.drive && x.drive.status !== 'done' && !x.purged && (x.drive.next || 0) <= now && (x.drive.tries || 0) < 60);
      if (!s) break;
      s.drive.status = 'uploading';
      try {
        await uploadSession(s);
        s.drive.status = 'done';
        s.drive.error = '';
        s.drive.at = Date.now();
        lastError = '';
        save();
      } catch (err) {
        s.drive.tries = (s.drive.tries || 0) + 1;
        s.drive.status = 'error';
        s.drive.error = String(err.message || err).slice(0, 200);
        s.drive.next = Date.now() + Math.min(10 * 60000, 5000 * 2 ** Math.min(7, s.drive.tries));
        lastError = s.drive.error;
        save();
        if (s.drive.tries === 1) audit('drive_upload_failed', { session: s.id, error: s.drive.error });
        break;
      }
    }
  } finally {
    busy = false;
    clearTimeout(timer);
    timer = setTimeout(work, 15000);
  }
}

export function startDriveWorker() {
  kick();
}
