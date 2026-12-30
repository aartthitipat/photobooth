import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { paths } from './config.js';

export const defaultSettings = {
  eventName: 'Photo Booth',
  welcomeText: 'แตะเพื่อเริ่มถ่ายภาพ',
  firstCountdown: 10,
  shotCountdown: 10,
  reviewSeconds: 2,
  shotMultiplier: 2,
  linkHours: 48,
  publicBaseUrl: '',
  paperSize: '4x6',
  paperSizeNews: 'same',
  stripTwoUp: true,
  maxCopies: 3,
  idleSeconds: 90,
  mirror: true,
  sound: true,
  enableGif: true,
  enableQr: true,
  enablePrint: true,
  deleteExpiredFiles: false,
  defaultPreset: 'none',
  defaultBeauty: 'off',
  enableNewspaper: true,
  shareTarget: 'local',
  driveFolderName: 'Photo Booth',
  kioskPinHash: '',
  kioskPinSalt: ''
};

const empty = () => ({ settings: { ...defaultSettings }, sessions: [], frames: {}, stickers: {}, audit: [] });

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

const db = Object.assign(empty(), readJson(paths.db, {}));
db.settings = { ...defaultSettings, ...db.settings };
if (!['none', 'warmfilm', 'tealorange', 'korean', 'fuji', 'summer', 'vintage', 'cool', 'mono', 'mononoir'].includes(db.settings.defaultPreset)) db.settings.defaultPreset = 'none';

let timer = null;
let writing = Promise.resolve();

async function writeAtomic(file, data) {
  const tmp = `${file}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, data);
  await fsp.rename(tmp, file);
}

export function save() {
  clearTimeout(timer);
  timer = setTimeout(() => {
    writing = writing.then(() => writeAtomic(paths.db, JSON.stringify(db))).catch(err => console.error('save failed', err.message));
  }, 150);
}

export async function flush() {
  clearTimeout(timer);
  await writing;
  await writeAtomic(paths.db, JSON.stringify(db));
}

export function getDb() {
  return db;
}

export function audit(type, detail = {}, ip = '') {
  db.audit.unshift({ at: Date.now(), type, ip, ...detail });
  if (db.audit.length > 400) db.audit.length = 400;
  save();
}

export function readAuth() {
  return readJson(paths.auth, null);
}

export async function writeAuth(data) {
  await writeAtomic(paths.auth, JSON.stringify(data));
}
