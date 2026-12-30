import fs from 'node:fs/promises';
import fss from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';
import { config, paths } from './config.js';

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.svg']);
const SVG_LONG_SIDE = 2400;
const STICKER_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);

const state = {
  frames: { sig: '', list: [], byId: new Map() },
  stickers: { sig: '', list: [], byId: new Map() }
};
let pending = { frames: null, stickers: null };

export const assetDirs = { frames: config.frameDir, stickers: config.stickerDir };

function idFor(name) {
  return crypto.createHash('sha1').update(name.normalize('NFC').toLowerCase()).digest('hex').slice(0, 12);
}

function prettyName(file) {
  return path.parse(file).name.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
}

async function listDir(dir, exts) {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  const files = [];
  for (const e of entries) {
    if (!e.isFile()) continue;
    const ext = path.extname(e.name).toLowerCase();
    if (!exts.has(ext) || e.name.startsWith('.')) continue;
    const stat = await fs.stat(path.join(dir, e.name)).catch(() => null);
    if (stat && stat.size > 0 && stat.size < 40 * 1024 * 1024) files.push({ name: e.name, size: stat.size, mtime: stat.mtimeMs });
  }
  return files.sort((a, b) => a.name.localeCompare(b.name, 'th', { numeric: true }));
}

function folderModeOf(dir) {
  const d = dir.toLowerCase();
  return d === 'newspaper' || d === 'news' || d === 'หนังสือพิมพ์' ? 'newspaper' : 'normal';
}

async function listFrameFiles() {
  const root = config.frameDir;
  const out = [];
  const add = async (dir, files) => {
    for (const f of files) {
      const rel = dir ? `${dir}/${f.name}` : f.name;
      const mode = dir ? folderModeOf(dir) : 'normal';
      const base = path.parse(f.name).name;
      const sidecarPath = path.join(root, dir, `${base}.json`);
      const sc = await fs.stat(sidecarPath).catch(() => null);
      out.push({ ...f, name: rel, base: f.name, dir, folderMode: mode, sidecarPath: sc ? sidecarPath : null, sidecarMtime: sc ? Math.round(sc.mtimeMs) : 0, idKey: !dir || mode === 'normal' ? f.name : rel });
    }
  };
  await add('', await listDir(root, IMAGE_EXT));
  const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith('.')) continue;
    await add(e.name, await listDir(path.join(root, e.name), IMAGE_EXT));
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, 'th', { numeric: true }));
}

async function readSidecar(file) {
  if (!file.sidecarPath) return null;
  try {
    const j = JSON.parse(await fs.readFile(file.sidecarPath, 'utf8'));
    const slots = (Array.isArray(j) ? j : j.slots || []).map(s => ({ x: Number(s.x), y: Number(s.y), w: Number(s.w), h: Number(s.h) })).filter(s => [s.x, s.y, s.w, s.h].every(Number.isFinite) && s.w > 0 && s.h > 0);
    return slots.length ? slots : null;
  } catch {
    return null;
  }
}

function signature(files) {
  return files.map(f => `${f.name}:${f.size}:${Math.round(f.mtime)}:${f.sidecarMtime || 0}`).join('|');
}

function cacheKey(kind, file, extra = '') {
  return crypto.createHash('sha1').update(`${kind}:v3:${file.name}:${file.size}:${Math.round(file.mtime)}:${extra}`).digest('hex').slice(0, 20);
}

async function openImage(filePath) {
  if (path.extname(filePath).toLowerCase() !== '.svg') return sharp(filePath, { failOn: 'none', limitInputPixels: 0 });
  const m = await sharp(filePath, { failOn: 'none' }).metadata();
  const long = Math.max(m.width || 1, m.height || 1);
  const density = Math.max(36, Math.min(1200, (72 * SVG_LONG_SIDE) / long));
  return sharp(filePath, { failOn: 'none', density, limitInputPixels: 0 });
}

async function readRaw(filePath) {
  const img = (await openImage(filePath)).rotate();
  const meta = await img.metadata();
  const { data, info } = await img.ensureAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height, channels: info.channels, hadAlpha: !!meta.hasAlpha };
}

function components(mask, w, h, minArea) {
  const labels = new Int32Array(w * h).fill(-1);
  const stack = new Int32Array(w * h);
  const out = [];
  for (let start = 0; start < w * h; start++) {
    if (!mask[start] || labels[start] !== -1) continue;
    const id = out.length;
    let sp = 0, area = 0, minX = w, minY = h, maxX = 0, maxY = 0, border = false;
    stack[sp++] = start;
    labels[start] = id;
    while (sp) {
      const p = stack[--sp];
      const x = p % w, y = (p - x) / w;
      area++;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) border = true;
      if (x > 0 && mask[p - 1] && labels[p - 1] === -1) { labels[p - 1] = id; stack[sp++] = p - 1; }
      if (x < w - 1 && mask[p + 1] && labels[p + 1] === -1) { labels[p + 1] = id; stack[sp++] = p + 1; }
      if (y > 0 && mask[p - w] && labels[p - w] === -1) { labels[p - w] = id; stack[sp++] = p - w; }
      if (y < h - 1 && mask[p + w] && labels[p + w] === -1) { labels[p + w] = id; stack[sp++] = p + w; }
    }
    out.push({ id, area, minX, minY, maxX, maxY, border, big: area >= minArea });
  }
  return { labels, comps: out };
}

function orderSlots(slots) {
  const sorted = [...slots].sort((a, b) => a.y - b.y);
  const rows = [];
  for (const s of sorted) {
    const row = rows.find(r => Math.abs(r.cy - (s.y + s.h / 2)) < Math.min(r.h, s.h) * 0.35);
    if (row) row.items.push(s);
    else rows.push({ cy: s.y + s.h / 2, h: s.h, items: [s] });
  }
  return rows.flatMap(r => r.items.sort((a, b) => a.x - b.x));
}

export function detectSlots(raw) {
  const { data, width: w, height: h } = raw;
  const total = w * h;
  const minArea = total * 0.012;
  const classes = raw.hadAlpha ? ['alpha', 'light', 'dark'] : ['light', 'dark'];
  const found = [];
  const masks = {};
  for (const cls of classes) {
    const mask = new Uint8Array(total);
    for (let i = 0, p = 0; i < total; i++, p += 4) {
      const r = data[p], g = data[p + 1], b = data[p + 2], a = data[p + 3];
      if (cls === 'alpha') { mask[i] = a < 128 ? 1 : 0; continue; }
      if (a < 128) continue;
      const max = Math.max(r, g, b), min = Math.min(r, g, b);
      const y = 0.299 * r + 0.587 * g + 0.114 * b;
      if (cls === 'light') mask[i] = y >= 212 && max - min <= 30 ? 1 : 0;
      else mask[i] = y <= 42 && max - min <= 30 ? 1 : 0;
    }
    const { labels, comps } = components(mask, w, h, minArea);
    masks[cls] = { labels };
    for (const c of comps) {
      if (!c.big) continue;
      if (cls !== 'alpha' && c.border) continue;
      const bw = c.maxX - c.minX + 1, bh = c.maxY - c.minY + 1;
      const fill = c.area / (bw * bh);
      if (fill < 0.82) continue;
      if (bw < w * 0.08 || bh < h * 0.05) continue;
      if (bw * bh > total * 0.7) continue;
      found.push({ cls, label: c.id, x: c.minX, y: c.minY, w: bw, h: bh, area: c.area });
    }
  }
  const pick = found.filter(s => s.cls === 'alpha').length ? found.filter(s => s.cls === 'alpha') : found;
  const cleaned = pick.filter(s => !pick.some(o => o !== s && o.x <= s.x && o.y <= s.y && o.x + o.w >= s.x + s.w && o.y + o.h >= s.y + s.h));
  return { slots: orderSlots(cleaned), masks };
}

function buildOverlay(raw, detected, slots) {
  const { width: w, height: h } = raw;
  const out = Buffer.from(raw.data);
  const hole = new Uint8Array(w * h);
  for (const s of slots) {
    if (s.cls && detected.masks[s.cls]) {
      const labels = detected.masks[s.cls].labels;
      for (let y = s.y; y < s.y + s.h; y++) for (let x = s.x; x < s.x + s.w; x++) {
        const i = y * w + x;
        if (labels[i] === s.label) hole[i] = 1;
      }
    } else {
      for (let y = Math.max(0, s.y); y < Math.min(h, s.y + s.h); y++) for (let x = Math.max(0, s.x); x < Math.min(w, s.x + s.w); x++) hole[y * w + x] = 1;
    }
  }
  const grown = new Uint8Array(hole);
  for (let pass = 0; pass < 2; pass++) {
    const src = new Uint8Array(grown);
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (src[i]) continue;
      if (src[i - 1] || src[i + 1] || src[i - w] || src[i + w]) grown[i] = pass === 0 ? 1 : 2;
    }
  }
  for (let i = 0; i < w * h; i++) {
    if (grown[i] === 1) out[i * 4 + 3] = 0;
    else if (grown[i] === 2) out[i * 4 + 3] = Math.min(out[i * 4 + 3], 150);
  }
  return sharp(out, { raw: { width: w, height: h, channels: 4 } }).png({ compressionLevel: 6 }).toBuffer();
}

function cutoutSticker(raw) {
  const { data, width: w, height: h } = raw;
  const out = Buffer.from(data);
  let transparentEdge = 0;
  const edge = [];
  for (let x = 0; x < w; x++) edge.push(x, (h - 1) * w + x);
  for (let y = 0; y < h; y++) edge.push(y * w, y * w + w - 1);
  for (const i of edge) if (data[i * 4 + 3] < 20) transparentEdge++;
  if (raw.hadAlpha && transparentEdge > edge.length * 0.5) return out;
  const samples = [];
  const step = Math.max(1, Math.floor(edge.length / 400));
  for (let k = 0; k < edge.length; k += step) {
    const p = edge[k] * 4;
    samples.push([data[p], data[p + 1], data[p + 2]]);
  }
  const med = [0, 1, 2].map(c => samples.map(s => s[c]).sort((a, b) => a - b)[Math.floor(samples.length / 2)]);
  const tol = 26, ramp = 34;
  const visited = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  let sp = 0;
  const dist = i => {
    const p = i * 4;
    const dr = data[p] - med[0], dg = data[p + 1] - med[1], db = data[p + 2] - med[2];
    return Math.sqrt(dr * dr * 0.9 + dg * dg * 1.2 + db * db * 0.9);
  };
  for (const i of edge) if (!visited[i] && dist(i) <= tol + ramp) { visited[i] = 1; stack[sp++] = i; }
  while (sp) {
    const i = stack[--sp];
    const d = dist(i);
    const alpha = d <= tol ? 0 : Math.round(255 * (d - tol) / ramp);
    out[i * 4 + 3] = Math.min(out[i * 4 + 3], alpha);
    if (d > tol) continue;
    const x = i % w, y = (i - x) / w;
    const nb = [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1];
    for (const n of nb) if (n >= 0 && !visited[n] && dist(n) <= tol + ramp) { visited[n] = 1; stack[sp++] = n; }
  }
  return out;
}

async function trimmedPng(buf, w, h, maxSide) {
  let minX = w, minY = h, maxX = -1, maxY = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (buf[(y * w + x) * 4 + 3] > 12) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  let img = sharp(buf, { raw: { width: w, height: h, channels: 4 } });
  if (maxX >= minX && maxY >= minY) {
    const pad = 4;
    const left = Math.max(0, minX - pad), top = Math.max(0, minY - pad);
    img = sharp(await img.extract({ left, top, width: Math.min(w - left, maxX - minX + 1 + pad * 2), height: Math.min(h - top, maxY - minY + 1 + pad * 2) }).png().toBuffer());
  }
  return img.resize({ width: maxSide, height: maxSide, fit: 'inside', withoutEnlargement: true }).png({ compressionLevel: 6 }).toBuffer();
}

function looksValid(file) {
  let fd;
  try {
    fd = fss.openSync(file, 'r');
    const b = Buffer.alloc(16);
    const n = fss.readSync(fd, b, 0, 16, 0);
    return n > 0 && b.subarray(0, n).some(x => x !== 0);
  } catch {
    return false;
  } finally {
    if (fd !== undefined) fss.closeSync(fd);
  }
}

async function ensureFile(file, producer) {
  if (looksValid(file)) return;
  const buf = await producer();
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, buf);
  await fs.rename(tmp, file);
}

async function readMeta(p) {
  try {
    const m = JSON.parse(await fs.readFile(p, 'utf8'));
    return m && m.width > 0 && m.height > 0 && Array.isArray(m.slots) ? m : null;
  } catch {
    return null;
  }
}

async function writeAtomic(file, data) {
  const tmp = `${file}.${process.pid}.${Date.now()}.part`;
  await fs.writeFile(tmp, data);
  await fs.rename(tmp, file);
}

async function processFrame(file, override) {
  const src = path.join(config.frameDir, file.name);
  const id = idFor(file.idKey || file.name);
  const sidecar = await readSidecar(file);
  const slotKey = (override?.slots ? JSON.stringify(override.slots) : 'auto') + (sidecar ? JSON.stringify(sidecar) : '');
  const key = cacheKey('frame', file, slotKey);
  const isSvg = path.extname(file.name).toLowerCase() === '.svg';
  const overlayPath = path.join(paths.cache, `frame-${key}.png`);
  const thumbPath = path.join(paths.cache, `frame-${key}-thumb.webp`);
  const metaPath = path.join(paths.cache, `frame-${key}.json`);
  const sourcePath = isSvg ? path.join(paths.cache, `frame-${key}-src.png`) : src;
  if ([overlayPath, thumbPath, metaPath, sourcePath].every(looksValid)) {
    const meta = await readMeta(metaPath);
    if (meta) return { ...meta, id, file: file.name, overlayPath, thumbPath, sourcePath };
  }
  await Promise.all([overlayPath, thumbPath, metaPath].map(f => fs.rm(f, { force: true })));
  if (isSvg && !looksValid(sourcePath)) await fs.rm(sourcePath, { force: true });
  const raw = await readRaw(src);
  if (isSvg) await ensureFile(sourcePath, () => sharp(raw.data, { raw: { width: raw.width, height: raw.height, channels: 4 } }).png({ compressionLevel: 6 }).toBuffer());
  const detected = detectSlots(raw);
  const fromSidecar = sidecar
    ? sidecar.map(s => {
        const norm = s.x <= 1 && s.y <= 1 && s.w <= 1 && s.h <= 1;
        const k = norm ? [raw.width, raw.height] : [1, 1];
        return { x: Math.round(s.x * k[0]), y: Math.round(s.y * k[1]), w: Math.round(s.w * k[0]), h: Math.round(s.h * k[1]) };
      })
    : null;
  if (fromSidecar) detected.slots = fromSidecar;
  const auto = detected.slots.map(s => ({ x: s.x, y: s.y, w: s.w, h: s.h }));
  const manual = Array.isArray(override?.slots) && override.slots.length ? override.slots : null;
  const slots = manual
    ? manual.map(s => ({ x: Math.round(s.x), y: Math.round(s.y), w: Math.round(s.w), h: Math.round(s.h) }))
    : detected.slots;
  const overlay = await buildOverlay(raw, detected, slots);
  await ensureFile(overlayPath, async () => overlay);
  await ensureFile(thumbPath, () => sharp(overlay).flatten({ background: '#d9d2c3' }).resize({ width: 420, height: 560, fit: 'inside' }).webp({ quality: 82 }).toBuffer());
  const meta = {
    width: raw.width,
    height: raw.height,
    slots: slots.map(s => ({ x: s.x, y: s.y, w: s.w, h: s.h })),
    autoSlots: auto,
    manual: !!manual
  };
  await writeAtomic(metaPath, JSON.stringify(meta));
  return { ...meta, id, file: file.name, overlayPath, thumbPath, sourcePath };
}

async function processSticker(file, opts) {
  const src = path.join(config.stickerDir, file.name);
  const id = idFor(file.name);
  const cut = opts?.cutout !== false;
  const key = cacheKey('sticker', file, cut ? 'cut' : 'raw');
  const outPath = path.join(paths.cache, `sticker-${key}.png`);
  const thumbPath = path.join(paths.cache, `sticker-${key}-thumb.webp`);
  await ensureFile(outPath, async () => {
    const raw = await readRaw(src);
    const buf = cut ? cutoutSticker(raw) : raw.data;
    return trimmedPng(buf, raw.width, raw.height, 900);
  });
  await ensureFile(thumbPath, () => sharp(outPath).resize({ width: 220, height: 220, fit: 'inside' }).webp({ quality: 80, alphaQuality: 90 }).toBuffer());
  const meta = await sharp(outPath).metadata();
  return { id, file: file.name, width: meta.width, height: meta.height, path: outPath, thumbPath, cutout: cut };
}

export async function loadFrames(overrides = {}, force = false) {
  const files = await listFrameFiles();
  const sig = signature(files) + JSON.stringify(overrides);
  if (!force && sig === state.frames.sig) return state.frames.list;
  if (pending.frames && !force) return pending.frames;
  pending.frames = (async () => {
    const list = [];
    for (const f of files) {
      const id = idFor(f.idKey || f.name);
      const o = overrides[id] || {};
      const mode = o.mode === 'newspaper' || o.mode === 'normal' ? o.mode : f.folderMode;
      try {
        const fr = await processFrame(f, o);
        list.push({ ...fr, name: o.name || prettyName(f.base || f.name), enabled: o.enabled !== false, order: o.order ?? 999, mode, folderMode: f.folderMode });
      } catch (err) {
        list.push({ id, file: f.name, name: prettyName(f.base || f.name), error: 'อ่านไฟล์ไม่ได้', enabled: false, slots: [], autoSlots: [], width: 0, height: 0, order: 999, mode, folderMode: f.folderMode });
      }
    }
    list.sort((a, b) => a.order - b.order || a.file.localeCompare(b.file, 'th', { numeric: true }));
    state.frames = { sig, list, byId: new Map(list.map(f => [f.id, f])) };
    pending.frames = null;
    return list;
  })();
  return pending.frames;
}

export async function loadStickers(overrides = {}, force = false) {
  const files = await listDir(config.stickerDir, STICKER_EXT);
  const sig = signature(files) + JSON.stringify(overrides);
  if (!force && sig === state.stickers.sig) return state.stickers.list;
  if (pending.stickers && !force) return pending.stickers;
  pending.stickers = (async () => {
    const list = [];
    for (const f of files) {
      const id = idFor(f.name);
      try {
        const st = await processSticker(f, overrides[id]);
        list.push({ ...st, name: prettyName(f.name), enabled: overrides[id]?.enabled !== false });
      } catch {
        list.push({ id, file: f.name, name: prettyName(f.name), error: 'อ่านไฟล์ไม่ได้', enabled: false });
      }
    }
    state.stickers = { sig, list, byId: new Map(list.map(s => [s.id, s])) };
    pending.stickers = null;
    return list;
  })();
  return pending.stickers;
}

export function frameById(id) {
  return state.frames.byId.get(id);
}

export function stickerById(id) {
  return state.stickers.byId.get(id);
}

export function safeUploadName(original, exts) {
  const ext = path.extname(original || '').toLowerCase();
  if (!exts.has(ext)) return null;
  const base = path.parse(original).name.normalize('NFC').replace(/[^\p{L}\p{N} ()_-]+/gu, '').trim().slice(0, 60) || 'file';
  return `${base}${ext}`;
}

export async function saveAssetUpload(kind, originalName, buffer, mode = 'normal') {
  let dir = kind === 'frames' ? config.frameDir : config.stickerDir;
  if (kind === 'frames') {
    const sub = mode === 'newspaper' ? 'newspaper' : 'normal';
    const subDir = path.join(config.frameDir, sub);
    if (mode === 'newspaper' || fss.existsSync(subDir)) {
      await fs.mkdir(subDir, { recursive: true });
      dir = subDir;
    }
  }
  const exts = kind === 'frames' ? IMAGE_EXT : STICKER_EXT;
  const name = safeUploadName(originalName, exts);
  if (!name) throw Object.assign(new Error('ชนิดไฟล์ไม่รองรับ'), { status: 400 });
  const meta = await sharp(buffer, { failOn: 'error' }).metadata().catch(() => null);
  const formats = kind === 'frames' ? ['png', 'jpeg', 'webp', 'svg'] : ['png', 'jpeg', 'webp', 'gif'];
  if (!meta || !formats.includes(meta.format)) throw Object.assign(new Error('ไฟล์รูปไม่ถูกต้อง'), { status: 400 });
  if ((meta.width || 0) > 8000 || (meta.height || 0) > 8000) throw Object.assign(new Error('รูปใหญ่เกินไป'), { status: 400 });
  let finalName = name;
  let n = 1;
  while (fss.existsSync(path.join(dir, finalName))) {
    const p = path.parse(name);
    finalName = `${p.name} (${++n})${p.ext}`;
  }
  await fs.writeFile(path.join(dir, finalName), buffer, { flag: 'wx' });
  const rel = path.relative(kind === 'frames' ? config.frameDir : config.stickerDir, path.join(dir, finalName)).split(path.sep).join('/');
  const newsSub = kind === 'frames' && rel.includes('/') && folderModeOf(rel.split('/')[0]) === 'newspaper';
  return { id: idFor(newsSub ? rel : finalName), file: rel };
}

export async function deleteAssetFile(kind, id) {
  const item = kind === 'frames' ? frameById(id) : stickerById(id);
  if (!item) return false;
  const dir = kind === 'frames' ? config.frameDir : config.stickerDir;
  const root = path.resolve(dir);
  const target = path.resolve(dir, item.file);
  if (!target.startsWith(root + path.sep)) return false;
  const trash = path.join(dir, '.deleted');
  await fs.mkdir(trash, { recursive: true });
  await fs.rename(target, path.join(trash, `${Date.now()}-${path.basename(item.file)}`));
  return true;
}
