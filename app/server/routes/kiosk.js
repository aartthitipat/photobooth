import { modelStatus } from '../models.js';
import { queueSession } from '../drive.js';
import express from 'express';
import multer from 'multer';
import QRCode from 'qrcode';
import { getDb, audit } from '../store.js';
import { loadFrames, loadStickers, frameById, stickerById } from '../assets.js';
import { createSession, findSession, recordPrint, shareUrl } from '../sessions.js';
import { limiters, verifySecret, issueKioskUnlock, clientIp } from '../security.js';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 30 * 1024 * 1024, files: 38, fields: 4, fieldSize: 32 * 1024, parts: 44 }
});

const PAPER = {
  '4x6': { w: '4in', h: '6in' },
  '6x4': { w: '6in', h: '4in' },
  '2x6': { w: '2in', h: '6in' },
  '5x7': { w: '5in', h: '7in' },
  '6x8': { w: '6in', h: '8in' },
  A6: { w: '105mm', h: '148mm' },
  A5: { w: '148mm', h: '210mm' },
  A4: { w: '210mm', h: '297mm' },
  A3: { w: '297mm', h: '420mm' },
  Letter: { w: '8.5in', h: '11in' }
};

export function publicSettings(settings) {
  const { kioskPinHash, kioskPinSalt, ...rest } = settings;
  const paper = PAPER[settings.paperSize] || PAPER['4x6'];
  const paperNews = PAPER[settings.paperSizeNews] || paper;
  return { ...rest, pinSet: Boolean(kioskPinHash), paper, paperNews };
}

export function kioskRouter() {
  const r = express.Router();

  r.get('/bootstrap', async (req, res) => {
    const db = getDb();
    const [frames, stickers] = await Promise.all([loadFrames(db.frames), loadStickers(db.stickers)]);
    res.json({
      settings: publicSettings(db.settings),
      frames: frames.filter(f => f.enabled && f.slots?.length).map(f => ({ id: f.id, name: f.name, width: f.width, height: f.height, slots: f.slots, mode: f.mode })),
      models: modelStatus(),
      stickers: stickers.filter(s => s.enabled && !s.error).map(s => ({ id: s.id, name: s.name, width: s.width, height: s.height }))
    });
  });

  r.get('/frames/:id/:kind', async (req, res) => {
    await loadFrames(getDb().frames);
    const f = frameById(req.params.id);
    if (!f || f.error) return res.sendStatus(404);
    const file = req.params.kind === 'overlay.png' ? f.overlayPath : req.params.kind === 'thumb.webp' ? f.thumbPath : null;
    if (!file) return res.sendStatus(404);
    res.set('Cache-Control', 'private, max-age=300');
    res.sendFile(file);
  });

  r.get('/stickers/:id/:kind', async (req, res) => {
    await loadStickers(getDb().stickers);
    const s = stickerById(req.params.id);
    if (!s || s.error) return res.sendStatus(404);
    const file = req.params.kind === 'image.png' ? s.path : req.params.kind === 'thumb.webp' ? s.thumbPath : null;
    if (!file) return res.sendStatus(404);
    res.set('Cache-Control', 'private, max-age=300');
    res.sendFile(file);
  });

  r.post('/sessions', upload.fields([{ name: 'photo', maxCount: 1 }, { name: 'gif', maxCount: 1 }, { name: 'shots', maxCount: 36 }]), async (req, res) => {
    const db = getDb();
    await loadFrames(db.frames);
    let frameId = '';
    try {
      frameId = JSON.parse(req.body.meta || '{}').frameId;
    } catch {}
    const frame = frameById(String(frameId || ''));
    const s = await createSession({ files: req.files || {}, metaRaw: req.body.meta, frame });
    const drive = db.settings.enableQr && queueSession(s);
    res.status(201).json({
      id: s.id,
      shareUrl: db.settings.enableQr && !drive ? shareUrl(s) : null,
      qr: db.settings.enableQr && !drive ? `/api/sessions/${s.id}/qr.svg` : null,
      drive: drive ? s.drive.status : null,
      gif: !!s.gif,
      expiresAt: s.expiresAt
    });
  });

  r.get('/sessions/:id/qr.svg', async (req, res) => {
    const s = findSession(req.params.id);
    if (!s) return res.sendStatus(404);
    const link = !req.query.local && s.drive?.status === 'done' && s.drive.link ? s.drive.link : shareUrl(s);
    const svg = await QRCode.toString(link, { type: 'svg', errorCorrectionLevel: 'M', margin: 1, color: { dark: '#111111', light: '#00000000' } });
    res.type('image/svg+xml').set('Cache-Control', 'no-store').send(svg);
  });

  r.get('/sessions/:id/share', (req, res) => {
    const s = findSession(req.params.id);
    if (!s) return res.sendStatus(404);
    const d = s.drive || null;
    const st = getDb().settings;
    res.set('Cache-Control', 'no-store').json({
      drive: d ? d.status : null,
      tries: d?.tries || 0,
      error: d?.error || '',
      qr: d?.status === 'done' ? `/api/sessions/${s.id}/qr.svg?d=1` : null,
      fallbackQr: st.publicBaseUrl ? `/api/sessions/${s.id}/qr.svg?local=1` : null,
      gif: !!s.gif
    });
  });

  r.post('/sessions/:id/print', express.json({ limit: '2kb' }), (req, res) => {
    const db = getDb();
    if (!db.settings.enablePrint) return res.status(403).json({ error: 'ปิดการพิมพ์อยู่' });
    const s = findSession(req.params.id);
    if (!s) return res.sendStatus(404);
    const copies = recordPrint(s, req.body?.copies);
    res.json({ ok: true, copies, total: s.prints });
  });

  r.post('/kiosk/unlock', limiters.pin, express.json({ limit: '1kb' }), async (req, res) => {
    const st = getDb().settings;
    const ip = clientIp(req);
    if (!st.kioskPinHash) return res.json({ unlock: issueKioskUnlock() });
    const pin = String(req.body?.pin || '').slice(0, 12);
    if (!(await verifySecret(pin, st.kioskPinHash, st.kioskPinSalt))) {
      audit('kiosk_pin_failed', {}, ip);
      return res.status(401).json({ error: 'PIN ไม่ถูกต้อง' });
    }
    audit('kiosk_unlocked', {}, ip);
    res.json({ unlock: issueKioskUnlock() });
  });

  return r;
}

export function printCss(req, res) {
  const st = getDb().settings;
  const base = PAPER[st.paperSize] || PAPER['4x6'];
  const p = req.query.mode === 'newspaper' ? PAPER[st.paperSizeNews] || base : base;
  res.type('text/css').set('Cache-Control', 'no-store').send(`@page{size:${p.w} ${p.h};margin:0}:root{--paper-w:${p.w};--paper-h:${p.h}}`);
}
