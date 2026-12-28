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
