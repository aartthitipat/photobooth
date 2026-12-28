import https from 'node:https';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { paths } from './config.js';

export const MODELS = {
  face: { file: 'face_landmarker.task', url: 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task' }
};

const state = { face: 'unknown' };

function download(url, dest, redirects = 0) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { timeout: 30000 }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects < 5) {
        res.resume();
        return resolve(download(new URL(res.headers.location, url).href, dest, redirects + 1));
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode}`));
      }
      const tmp = `${dest}.part`;
      const out = fs.createWriteStream(tmp);
      res.pipe(out);
      out.on('finish', () => out.close(() => fsp.rename(tmp, dest).then(resolve, reject)));
      out.on('error', reject);
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

export function modelPath(key) {
  return path.join(paths.models, MODELS[key].file);
}

export function modelStatus() {
  return { ...state };
}

export async function ensureModels() {
  for (const key of Object.keys(MODELS)) {
    const dest = modelPath(key);
    try {
      const st = await fsp.stat(dest);
      if (st.size > 100000) {
        state[key] = 'ready';
        continue;
      }
    } catch {}
    state[key] = 'downloading';
    console.log(`  กำลังดาวน์โหลดโมเดล ${MODELS[key].file} สำหรับฟิลเตอร์หน้าใส…`);
    try {
      await download(MODELS[key].url, dest);
      state[key] = 'ready';
      console.log(`  ดาวน์โหลด ${MODELS[key].file} เรียบร้อย`);
    } catch (err) {
      state[key] = 'missing';
      console.log(`  ดาวน์โหลด ${MODELS[key].file} ไม่สำเร็จ (${err.message}) ฟิลเตอร์หน้าใสจะใช้ไม่ได้จนกว่าจะต่อเน็ตแล้วเปิดใหม่`);
    }
  }
}
