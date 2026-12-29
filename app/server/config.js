import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const envFile = path.join(root, '.env');
if (fs.existsSync(envFile) && typeof process.loadEnvFile === 'function') process.loadEnvFile(envFile);

const base = process.env.BOOTH_HOME || path.resolve(root, '..');

export const config = {
  root,
  port: Number(process.env.PORT || 3000),
  host: process.env.HOST || '0.0.0.0',
  frameDir: path.resolve(process.env.FRAME_DIR || path.join(base, 'frame')),
  stickerDir: path.resolve(process.env.STICKER_DIR || path.join(base, 'sticker')),
  dataDir: path.resolve(process.env.DATA_DIR || path.join(base, 'data')),
  trustProxy: process.env.TRUST_PROXY === '1',
  allowLanAdmin: process.env.ALLOW_LAN_ADMIN !== '0',
  allowLanKiosk: process.env.ALLOW_LAN_KIOSK === '1',
  secureCookies: process.env.SECURE_COOKIES === '1'
};

for (const dir of [config.frameDir, config.stickerDir, config.dataDir]) fs.mkdirSync(dir, { recursive: true });
export const paths = {
  sessions: path.join(config.dataDir, 'sessions'),
  cache: path.join(config.dataDir, 'cache'),
  db: path.join(config.dataDir, 'db.json'),
  auth: path.join(config.dataDir, 'auth.json'),
  models: path.join(config.dataDir, 'models'),
  google: path.join(config.dataDir, 'google.json')
};
for (const dir of [paths.sessions, paths.cache, paths.models]) fs.mkdirSync(dir, { recursive: true });
