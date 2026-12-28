import express from 'express';
import { getDb, save } from '../store.js';
import { findByToken, fileOf } from '../sessions.js';
import { limiters } from '../security.js';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function page(title, body) {
  return `<!doctype html><html lang="th"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer"><meta name="theme-color" content="#F3EEE3"><title>${esc(title)}</title><link rel="icon" href="/favicon.svg"><link rel="stylesheet" href="/share-assets/share.css"></head><body><div class="bg" aria-hidden="true"><i></i><i></i><i></i></div><main class="wrap">${body}</main></body></html>`;
}

function remaining(ms) {
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  if (h >= 24) return `${Math.floor(h / 24)} วัน ${h % 24} ชั่วโมง`;
  if (h > 0) return `${h} ชั่วโมง ${m} นาที`;
  return `${Math.max(1, m)} นาที`;
}

function expiredPage(res, eventName) {
  res.status(410).set('Cache-Control', 'no-store').send(page('ลิงก์หมดอายุ', `<section class="card center"><p class="eyebrow">${esc(eventName)}</p><h1>ลิงก์นี้หมดอายุแล้ว</h1><p class="muted">รูปจะเปิดดูได้ในเวลาที่กำหนดเท่านั้น หากต้องการรูป โปรดติดต่อผู้จัดงาน</p></section>`));
}

export function shareRouter() {
  const r = express.Router();
  r.use(limiters.share);

  r.get('/:token', (req, res) => {
    const db = getDb();
    const s = findByToken(req.params.token);
    if (!s) return res.status(404).set('Cache-Control', 'no-store').send(page('ไม่พบรูป', `<section class="card center"><h1>ไม่พบรูปภาพ</h1><p class="muted">ลองสแกน QR อีกครั้ง</p></section>`));
    if (s.expiresAt < Date.now() || s.purged) return expiredPage(res, db.settings.eventName);
    s.views += 1;
    s.lastViewAt = Date.now();
    save();
    const t = encodeURIComponent(s.token);
    const gif = s.gif ? `<figure class="card media"><img src="/p/${t}/anim.gif" alt="ภาพเคลื่อนไหว GIF" loading="lazy"><figcaption><a class="btn ghost" href="/p/${t}/anim.gif?dl=1" download>บันทึก GIF</a></figcaption></figure>` : '';
    res.set('Cache-Control', 'no-store').send(page(`${db.settings.eventName} · รูปของคุณ`, `
      <header class="head"><p class="eyebrow">${esc(db.settings.eventName)}</p><h1>รูปของคุณพร้อมแล้ว</h1><p class="muted">ลิงก์จะหมดอายุในอีก ${esc(remaining(s.expiresAt - Date.now()))}</p></header>
      <figure class="card media"><img src="/p/${t}/photo.jpg" alt="รูปจาก Photo Booth"><figcaption><a class="btn" href="/p/${t}/photo.jpg?dl=1" download>บันทึกรูป</a></figcaption></figure>
      ${gif}
      <p class="tip">ถ้ากดบันทึกไม่ได้ ให้กดค้างที่รูปแล้วเลือก “บันทึกรูปภาพ”</p>`));
  });

  r.get('/:token/:file', (req, res) => {
    const s = findByToken(req.params.token);
    if (!s || s.expiresAt < Date.now() || s.purged) return res.sendStatus(410);
    const name = req.params.file;
    if (!['photo.jpg', 'anim.gif'].includes(name)) return res.sendStatus(404);
    const f = fileOf(s, name);
    if (!f) return res.sendStatus(404);
    if (req.query.dl === '1') {
      s.downloads += 1;
      save();
      const ext = name.endsWith('.gif') ? 'gif' : 'jpg';
      res.attachment(`photobooth-${s.id.slice(0, 6)}.${ext}`);
    }
    res.set('Cache-Control', 'private, no-store');
    res.sendFile(f);
  });

  return r;
}
