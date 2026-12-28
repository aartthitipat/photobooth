const OVAL = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109];
const EYE_L = [33, 246, 161, 160, 159, 158, 157, 173, 133, 155, 154, 153, 145, 144, 163, 7];
const EYE_R = [263, 466, 388, 387, 386, 385, 384, 398, 362, 382, 381, 380, 374, 373, 390, 249];
const BROW_L = [70, 63, 105, 66, 107, 55, 65, 52, 53, 46];
const BROW_R = [300, 293, 334, 296, 336, 285, 295, 282, 283, 276];
const LIPS = [61, 185, 40, 39, 37, 0, 267, 269, 270, 409, 291, 375, 321, 405, 314, 17, 84, 181, 91, 146];
const MOUTH_IN = [78, 191, 80, 81, 82, 13, 312, 311, 310, 415, 308, 324, 318, 402, 317, 14, 87, 178, 88, 95];
const NOSTRIL = [98, 97, 2, 326, 327, 294, 278, 344, 440, 275, 4, 45, 220, 115, 48, 64];

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

function poly(ctx, lm, idx, w, h) {
  ctx.beginPath();
  idx.forEach((i, k) => {
    const p = lm[i];
    if (k === 0) ctx.moveTo(p.x * w, p.y * h);
    else ctx.lineTo(p.x * w, p.y * h);
  });
  ctx.closePath();
}

export class FaceMasks {
  constructor() {
    this.skin = document.createElement('canvas');
    this.feat = document.createElement('canvas');
    this.sctx = this.skin.getContext('2d', { willReadFrequently: false });
    this.fctx = this.feat.getContext('2d');
  }

  size(aspect) {
    const w = 384, h = Math.max(1, Math.round(384 / aspect));
    for (const c of [this.skin, this.feat]) {
      if (c.width !== w || c.height !== h) {
        c.width = w;
        c.height = h;
      }
    }
    return [w, h];
  }

  draw(faces, aspect) {
    const [w, h] = this.size(aspect);
    const s = this.sctx, f = this.fctx;
    s.globalCompositeOperation = 'source-over';
    s.filter = 'none';
    s.fillStyle = '#000';
    s.fillRect(0, 0, w, h);
    f.globalCompositeOperation = 'source-over';
    f.filter = 'none';
    f.fillStyle = '#000';
    f.fillRect(0, 0, w, h);
    for (const lm of faces) {
      const fw = dist(lm[234], lm[454]) * w;
      const blur = Math.max(1, fw * 0.035);
      s.filter = `blur(${blur.toFixed(1)}px)`;
      s.fillStyle = '#fff';
      poly(s, lm, OVAL, w, h);
      s.fill();
      s.fillStyle = '#000';
      s.filter = `blur(${(blur * 0.6).toFixed(1)}px)`;
      for (const part of [EYE_L, EYE_R, BROW_L, BROW_R, LIPS, NOSTRIL]) {
        poly(s, lm, part, w, h);
        s.fill();
      }
      f.globalCompositeOperation = 'lighter';
      f.filter = `blur(${(fw * 0.07).toFixed(1)}px)`;
      for (const i of [50, 280]) {
        const p = lm[i];
        f.fillStyle = 'rgb(255,0,0)';
        f.beginPath();
        f.ellipse(p.x * w, p.y * h, fw * 0.12, fw * 0.085, 0, 0, Math.PI * 2);
        f.fill();
      }
      f.filter = `blur(${Math.max(0.6, fw * 0.008).toFixed(1)}px)`;
      f.fillStyle = 'rgb(0,255,0)';
      poly(f, lm, LIPS, w, h);
      f.fill();
      f.globalCompositeOperation = 'destination-out';
      poly(f, lm, MOUTH_IN, w, h);
      f.fill();
      f.globalCompositeOperation = 'source-over';
    }
    s.filter = 'none';
    f.filter = 'none';
  }
}

export function warpParams(faces, W, H, eyeAmt, slimAmt) {
  const eyes = [], slim = [], slimR = [];
  for (const lm of faces.slice(0, 4)) {
    const P = i => ({ x: lm[i].x * W, y: lm[i].y * H });
    const fw = Math.hypot(P(234).x - P(454).x, P(234).y - P(454).y);
    if (eyeAmt > 0) {
      for (const [c, a, b] of [[468, 33, 133], [473, 362, 263]]) {
        const ce = P(c), ea = P(a), eb = P(b);
        const r = Math.hypot(ea.x - eb.x, ea.y - eb.y) * 1.25;
        eyes.push(ce.x, ce.y, r, eyeAmt * 0.32);
      }
    }
    if (slimAmt > 0) {
      const nose = P(4);
      for (const j of [132, 361, 172, 397]) {
        const c = P(j);
        const dx = nose.x - c.x, dy = nose.y - c.y;
        const d = Math.hypot(dx, dy) || 1;
        const k = fw * 0.075 * slimAmt * (j === 132 || j === 361 ? 1 : 0.8);
        slim.push(c.x, c.y, (dx / d) * k, (dy / d) * k);
        slimR.push(fw * 0.42);
      }
    }
  }
  return { eyes: eyes.slice(0, 32), slim: slim.slice(0, 32), slimR: slimR.slice(0, 8) };
}

class Smoother {
  constructor() {
    this.prev = [];
  }
  run(faces, a = 0.55) {
    const out = faces.map((lm, fi) => {
      const p = this.prev[fi];
      if (!p || p.length !== lm.length || Math.abs(p[1].x - lm[1].x) > 0.08) return lm.map(q => ({ x: q.x, y: q.y, z: q.z }));
      return lm.map((q, i) => ({ x: p[i].x + (q.x - p[i].x) * a, y: p[i].y + (q.y - p[i].y) * a, z: q.z }));
    });
    this.prev = out;
    return out;
  }
}

export const smoother = new Smoother();

export const STICKERS = [
  { id: 'none', name: 'ไม่ใช้' },
  { id: 'cat', name: 'หูแมว' },
  { id: 'bunny', name: 'หูกระต่าย' },
  { id: 'bear', name: 'หูหมี' },
  { id: 'sunglass', name: 'แว่นดำ' },
  { id: 'heartglass', name: 'แว่นหัวใจ' },
  { id: 'crown', name: 'มงกุฎ' },
  { id: 'flower', name: 'มงกุฎดอกไม้' },
  { id: 'blush', name: 'แก้มแดง' }
];

function frame(lm, W, H) {
  const P = i => ({ x: lm[i].x * W, y: lm[i].y * H });
  const el = P(468), er = P(473);
  const L = P(234), R = P(454);
  const ang = Math.atan2(er.y - el.y, er.x - el.x);
  const fw = Math.hypot(R.x - L.x, R.y - L.y);
  const top = P(10), chin = P(152);
  const fh = Math.hypot(top.x - chin.x, top.y - chin.y);
  return { P, el, er, ang, fw, fh, top, chin, nose: P(1), mid: { x: (el.x + er.x) / 2, y: (el.y + er.y) / 2 } };
}

function heartPath(ctx, x, y, s) {
  ctx.beginPath();
  ctx.moveTo(x, y + s * 0.35);
  ctx.bezierCurveTo(x - s * 1.1, y - s * 0.35, x - s * 0.5, y - s * 1.05, x, y - s * 0.45);
  ctx.bezierCurveTo(x + s * 0.5, y - s * 1.05, x + s * 1.1, y - s * 0.35, x, y + s * 0.35);
  ctx.closePath();
}

function local(ctx, f, origin) {
  ctx.translate(origin.x, origin.y);
  ctx.rotate(f.ang);
}

function drawEars(ctx, f, kind) {
  ctx.save();
  local(ctx, f, f.top);
  const u = f.fw;
  ctx.lineJoin = 'round';
  for (const side of [-1, 1]) {
    ctx.save();
    ctx.translate(side * u * 0.3, kind === 'bunny' ? -u * 0.14 : -u * 0.2);
    if (kind === 'cat') {
      ctx.rotate(side * 0.28);
      ctx.fillStyle = '#2b2522';
      ctx.beginPath();
      ctx.moveTo(-u * 0.17, 0);
      ctx.quadraticCurveTo(-u * 0.09, -u * 0.36, 0, -u * 0.42);
      ctx.quadraticCurveTo(u * 0.09, -u * 0.36, u * 0.17, 0);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#f4a6b4';
      ctx.beginPath();
      ctx.moveTo(-u * 0.09, -u * 0.04);
      ctx.quadraticCurveTo(-u * 0.04, -u * 0.26, 0, -u * 0.3);
      ctx.quadraticCurveTo(u * 0.04, -u * 0.26, u * 0.09, -u * 0.04);
      ctx.closePath();
      ctx.fill();
    } else if (kind === 'bunny') {
      ctx.rotate(side * 0.16);
      ctx.fillStyle = '#fbf7f2';
      ctx.strokeStyle = 'rgba(0,0,0,0.12)';
      ctx.lineWidth = u * 0.012;
      ctx.beginPath();
      ctx.ellipse(0, -u * 0.42, u * 0.11, u * 0.42, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#f6b3c2';
      ctx.beginPath();
      ctx.ellipse(0, -u * 0.42, u * 0.055, u * 0.32, 0, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.fillStyle = '#7a5236';
      ctx.beginPath();
      ctx.arc(0, -u * 0.06, u * 0.15, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#c99a74';
      ctx.beginPath();
      ctx.arc(0, -u * 0.06, u * 0.085, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }
  ctx.restore();
  if (kind === 'cat' || kind === 'bear') {
    ctx.save();
    local(ctx, f, f.nose);
    ctx.fillStyle = kind === 'cat' ? '#e8798f' : '#3a2a22';
    ctx.beginPath();
    ctx.ellipse(0, -f.fw * 0.01, f.fw * 0.05, f.fw * 0.035, 0, 0, Math.PI * 2);
    ctx.fill();
    if (kind === 'cat') {
      ctx.strokeStyle = 'rgba(40,30,28,0.75)';
      ctx.lineWidth = f.fw * 0.008;
      ctx.lineCap = 'round';
      for (const side of [-1, 1]) {
        for (const k of [-1, 0, 1]) {
          ctx.beginPath();
          ctx.moveTo(side * f.fw * 0.12, f.fw * 0.04 + k * f.fw * 0.025);
          ctx.lineTo(side * f.fw * 0.36, f.fw * 0.02 + k * f.fw * 0.06);
          ctx.stroke();
        }
      }
    }
    ctx.restore();
  }
}

function drawGlasses(ctx, f, kind) {
  ctx.save();
  local(ctx, f, f.mid);
  const u = f.fw;
  const half = Math.hypot(f.er.x - f.el.x, f.er.y - f.el.y) / 2;
  if (kind === 'sunglass') {
    ctx.fillStyle = 'rgba(18,18,22,0.92)';
    ctx.strokeStyle = '#111';
    ctx.lineWidth = u * 0.02;
    for (const side of [-1, 1]) {
      ctx.beginPath();
      ctx.roundRect(side * half - u * 0.18, -u * 0.1, u * 0.36, u * 0.23, u * 0.08);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = 'rgba(255,255,255,0.18)';
      ctx.beginPath();
      ctx.ellipse(side * half - u * 0.06, -u * 0.04, u * 0.05, u * 0.02, -0.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(18,18,22,0.92)';
    }
    ctx.beginPath();
    ctx.moveTo(-half + u * 0.18, -u * 0.04);
    ctx.quadraticCurveTo(0, -u * 0.08, half - u * 0.18, -u * 0.04);
    ctx.stroke();
  } else {
    for (const side of [-1, 1]) {
      heartPath(ctx, side * half, u * 0.03, u * 0.19);
      ctx.fillStyle = 'rgba(255,64,129,0.55)';
      ctx.fill();
      ctx.strokeStyle = '#ff2d7a';
      ctx.lineWidth = u * 0.022;
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.moveTo(-half + u * 0.12, -u * 0.06);
    ctx.lineTo(half - u * 0.12, -u * 0.06);
    ctx.stroke();
  }
  ctx.restore();
}

function drawCrown(ctx, f) {
  ctx.save();
  local(ctx, f, f.top);
  const u = f.fw;
  ctx.translate(0, -u * 0.16);
  const g = ctx.createLinearGradient(0, -u * 0.32, 0, 0);
  g.addColorStop(0, '#ffe58a');
  g.addColorStop(1, '#d4a12a');
  ctx.fillStyle = g;
  ctx.strokeStyle = '#a87812';
  ctx.lineWidth = u * 0.012;
  ctx.beginPath();
  ctx.moveTo(-u * 0.3, 0);
  ctx.lineTo(-u * 0.34, -u * 0.24);
  ctx.lineTo(-u * 0.17, -u * 0.12);
  ctx.lineTo(0, -u * 0.32);
  ctx.lineTo(u * 0.17, -u * 0.12);
  ctx.lineTo(u * 0.34, -u * 0.24);
  ctx.lineTo(u * 0.3, 0);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  const gems = [[-u * 0.34, -u * 0.25, '#4fc3f7'], [0, -u * 0.33, '#ef5350'], [u * 0.34, -u * 0.25, '#66bb6a'], [0, -u * 0.06, '#ab47bc']];
  for (const [x, y, c] of gems) {
    ctx.fillStyle = c;
    ctx.beginPath();
    ctx.arc(x, y, u * 0.03, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function drawFlowers(ctx, f) {
  ctx.save();
  local(ctx, f, f.top);
  const u = f.fw;
  const cols = ['#f8bbd0', '#fff59d', '#ce93d8', '#ffccbc', '#b3e5fc'];
  for (let i = 0; i < 9; i++) {
    const t = (i / 8) * Math.PI;
    const x = -Math.cos(t) * u * 0.5;
    const y = -Math.sin(t) * u * 0.14 + u * 0.02;
    ctx.fillStyle = '#7cb342';
    ctx.beginPath();
    ctx.ellipse(x + u * 0.04, y + u * 0.02, u * 0.05, u * 0.022, 0.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = cols[i % cols.length];
    for (let k = 0; k < 5; k++) {
      const a = (k / 5) * Math.PI * 2;
      ctx.beginPath();
      ctx.arc(x + Math.cos(a) * u * 0.035, y + Math.sin(a) * u * 0.035, u * 0.032, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = '#ffb300';
    ctx.beginPath();
    ctx.arc(x, y, u * 0.022, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function drawBlush(ctx, f) {
  for (const i of [50, 280]) {
    const p = f.P(i);
    const r = f.fw * 0.11;
    const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, r);
    g.addColorStop(0, 'rgba(255,105,140,0.55)');
    g.addColorStop(1, 'rgba(255,105,140,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.save();
    local(ctx, f, p);
    ctx.strokeStyle = 'rgba(230,70,110,0.7)';
    ctx.lineWidth = f.fw * 0.01;
    ctx.lineCap = 'round';
    for (const k of [-1, 0, 1]) {
      ctx.beginPath();
      ctx.moveTo(k * r * 0.35 - r * 0.08, -r * 0.18);
      ctx.lineTo(k * r * 0.35 + r * 0.08, r * 0.18);
      ctx.stroke();
    }
    ctx.restore();
  }
}

export class Particles {
  constructor() {
    this.items = [];
    this.last = 0;
  }
  spawnHearts(f, t) {
    if (t - this.last < 70) return;
    this.last = t;
    const m = f.P(13), n = f.P(14);
    const x = (m.x + n.x) / 2, y = (m.y + n.y) / 2;
    const cols = ['#ff4d8d', '#ff7aa8', '#ff2d6f', '#ffb3c8'];
    this.items.push({ kind: 'heart', x, y, vx: (Math.random() - 0.5) * f.fw * 0.012, vy: -f.fw * (0.01 + Math.random() * 0.008), s: f.fw * (0.04 + Math.random() * 0.04), life: 1, c: cols[(Math.random() * cols.length) | 0] });
  }
  spawnSparkle(f) {
    if (Math.random() > 0.35) return;
    const a = Math.random() * Math.PI * 2;
    const x = f.mid.x + Math.cos(a) * f.fw * 0.75;
    const y = f.mid.y + Math.sin(a) * f.fh * 0.7;
    this.items.push({ kind: 'spark', x, y, vx: 0, vy: -f.fw * 0.002, s: f.fw * (0.025 + Math.random() * 0.03), life: 1, c: '#fff6c2' });
  }
  draw(ctx) {
    this.items = this.items.filter(p => p.life > 0);
    for (const p of this.items) {
      p.x += p.vx;
      p.y += p.vy;
      p.life -= p.kind === 'heart' ? 0.018 : 0.04;
      ctx.globalAlpha = Math.max(0, Math.min(1, p.life * 1.4));
      ctx.fillStyle = p.c;
      if (p.kind === 'heart') {
        heartPath(ctx, p.x, p.y, p.s);
        ctx.fill();
      } else {
        ctx.beginPath();
        for (let k = 0; k < 8; k++) {
          const r = k % 2 ? p.s * 0.28 : p.s;
          const a = (k / 8) * Math.PI * 2;
          ctx.lineTo(p.x + Math.cos(a) * r, p.y + Math.sin(a) * r);
        }
        ctx.closePath();
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
  }
}

export function drawAR(ctx, faces, blends, W, H, opts, particles, t) {
  for (let i = 0; i < faces.length; i++) {
    const f = frame(faces[i], W, H);
    const st = opts.sticker;
    if (st === 'cat' || st === 'bunny' || st === 'bear') drawEars(ctx, f, st);
    else if (st === 'sunglass' || st === 'heartglass') drawGlasses(ctx, f, st);
    else if (st === 'crown') drawCrown(ctx, f);
    else if (st === 'flower') drawFlowers(ctx, f);
    else if (st === 'blush') drawBlush(ctx, f);
    const b = blends[i] || {};
    if (opts.mouthFx && (b.jawOpen || 0) > 0.32) particles.spawnHearts(f, t);
    if (opts.smileFx && ((b.mouthSmileLeft || 0) + (b.mouthSmileRight || 0)) / 2 > 0.55) particles.spawnSparkle(f);
  }
  particles.draw(ctx);
}

export function drawDots(ctx, faces, W, H) {
  ctx.fillStyle = 'rgba(91,233,190,0.9)';
  const r = Math.max(1, W / 640);
  for (const lm of faces) {
    for (const p of lm) {
      ctx.fillRect(p.x * W - r / 2, p.y * H - r / 2, r, r);
    }
  }
}
