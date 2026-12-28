export const LUT_SIZE = 33;

const clamp = v => (v < 0 ? 0 : v > 1 ? 1 : v);
const mix = (a, b, t) => a + (b - a) * t;
const luma = (r, g, b) => r * 0.2126 + g * 0.7152 + b * 0.0722;
const smooth = (e0, e1, x) => {
  const t = clamp((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};
const sCurve = (x, k) => {
  const y = x < 0.5 ? 0.5 * Math.pow(2 * x, k) : 1 - 0.5 * Math.pow(2 * (1 - x), k);
  return clamp(y);
};
const sat = (r, g, b, s) => {
  const l = luma(r, g, b);
  return [l + (r - l) * s, l + (g - l) * s, l + (b - l) * s];
};
const fade = (v, lift, cap) => lift + v * (cap - lift);

function rgbToHsl(r, g, b) {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  const l = (mx + mn) / 2;
  if (mx === mn) return [0, 0, l];
  const d = mx - mn;
  const s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
  let h;
  if (mx === r) h = (g - b) / d + (g < b ? 6 : 0);
  else if (mx === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return [h / 6, s, l];
}

function hslToRgb(h, s, l) {
  if (s === 0) return [l, l, l];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const f = t => {
    t = ((t % 1) + 1) % 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return [f(h + 1 / 3), f(h), f(h - 1 / 3)];
}

function hueShift(r, g, b, center, width, shift, satMul = 1) {
  const [h, s, l] = rgbToHsl(r, g, b);
  let d = Math.abs(h - center);
  d = Math.min(d, 1 - d);
  const w = 1 - smooth(0, width, d);
  if (w <= 0) return [r, g, b];
  return hslToRgb(h + shift * w, clamp(s * mix(1, satMul, w)), l);
}

export const PRESETS = [
  { id: 'none', name: 'ต้นฉบับ', fn: (r, g, b) => [r, g, b] },
  {
    id: 'warmfilm',
    name: 'ฟิล์มอุ่น',
    fn: (r, g, b) => {
      [r, g, b] = [sCurve(r, 1.25), sCurve(g, 1.2), sCurve(b, 1.15)];
      const l = luma(r, g, b);
      r += 0.06 * l; g += 0.025 * l; b -= 0.05 * l;
      [r, g, b] = sat(r, g, b, 0.9);
      return [fade(r, 0.06, 0.97), fade(g, 0.05, 0.96), fade(b, 0.05, 0.92)];
    }
  },
  {
    id: 'tealorange',
    name: 'ซีเนม่า',
    fn: (r, g, b) => {
      const l = luma(r, g, b);
      const sh = 1 - smooth(0.0, 0.55, l), hi = smooth(0.45, 1.0, l);
      r += -0.07 * sh + 0.07 * hi;
      g += 0.02 * sh + 0.02 * hi;
      b += 0.08 * sh - 0.08 * hi;
      [r, g, b] = [sCurve(clamp(r), 1.35), sCurve(clamp(g), 1.35), sCurve(clamp(b), 1.35)];
      return sat(r, g, b, 1.05);
    }
  },
  {
    id: 'korean',
    name: 'เกาหลีละมุน',
    fn: (r, g, b) => {
      [r, g, b] = hueShift(r, g, b, 0.3, 0.12, 0.04, 0.6);
      [r, g, b] = [Math.pow(r, 0.85), Math.pow(g, 0.86), Math.pow(b, 0.84)];
      r += 0.025; b += 0.015;
      [r, g, b] = sat(r, g, b, 0.82);
      return [fade(r, 0.05, 1), fade(g, 0.05, 0.99), fade(b, 0.06, 1)];
    }
  },
  {
    id: 'fuji',
    name: 'ฟูจิคลาสสิก',
    fn: (r, g, b) => {
      [r, g, b] = hueShift(r, g, b, 0.33, 0.14, 0.05, 0.85);
      [r, g, b] = hueShift(r, g, b, 0.0, 0.08, 0.01, 0.9);
      const l = luma(r, g, b);
      const sh = 1 - smooth(0, 0.4, l);
      r += 0.03 * sh; b += 0.04 * sh; g -= 0.01 * sh;
      [r, g, b] = [sCurve(clamp(r), 1.15), sCurve(clamp(g), 1.18), sCurve(clamp(b), 1.12)];
      [r, g, b] = sat(r, g, b, 0.85);
      return [fade(r, 0.04, 0.98), fade(g, 0.04, 0.98), fade(b, 0.05, 0.97)];
    }
  },
  {
    id: 'summer',
    name: 'ซัมเมอร์สดใส',
    fn: (r, g, b) => {
      [r, g, b] = [Math.pow(r, 0.9), Math.pow(g, 0.92), Math.pow(b, 0.95)];
      [r, g, b] = hueShift(r, g, b, 0.55, 0.12, -0.02, 1.3);
      r += 0.03; g += 0.01;
      [r, g, b] = [sCurve(clamp(r), 1.12), sCurve(clamp(g), 1.12), sCurve(clamp(b), 1.12)];
      return sat(r, g, b, 1.28);
    }
  },
  {
    id: 'vintage',
    name: 'วินเทจ',
    fn: (r, g, b) => {
      const l = luma(r, g, b);
      let nr = mix(r, l * 1.08 + 0.05, 0.45), ng = mix(g, l * 0.98 + 0.03, 0.45), nb = mix(b, l * 0.82, 0.45);
      [nr, ng, nb] = [sCurve(clamp(nr), 0.9), sCurve(clamp(ng), 0.9), sCurve(clamp(nb), 0.9)];
      return [fade(nr, 0.12, 0.95), fade(ng, 0.1, 0.92), fade(nb, 0.1, 0.84)];
    }
  },
  {
    id: 'cool',
    name: 'โทนเย็น',
    fn: (r, g, b) => {
      r -= 0.035; b += 0.045; g += 0.005;
      [r, g, b] = [sCurve(clamp(r), 1.1), sCurve(clamp(g), 1.1), sCurve(clamp(b), 1.1)];
      [r, g, b] = sat(r, g, b, 0.92);
      return [fade(r, 0.03, 0.98), fade(g, 0.03, 0.99), fade(b, 0.05, 1)];
    }
  },
  {
    id: 'mono',
    name: 'ขาวดำคม',
    fn: (r, g, b) => {
      const l = clamp(r * 0.45 + g * 0.42 + b * 0.13);
      const v = sCurve(l, 1.45);
      return [v, v, v * 0.985];
    }
  },
  {
    id: 'mononoir',
    name: 'ขาวดำนุ่ม',
    fn: (r, g, b) => {
      const l = clamp(luma(r, g, b));
      const v = fade(sCurve(l, 0.95), 0.07, 0.95);
      return [v * 1.01, v, v * 0.96];
    }
  }
];

export function buildLut(fn, size = LUT_SIZE) {
  const data = new Uint8Array(size * size * size * 4);
  let i = 0;
  for (let b = 0; b < size; b++) {
    for (let g = 0; g < size; g++) {
      for (let r = 0; r < size; r++) {
        const out = fn(r / (size - 1), g / (size - 1), b / (size - 1));
        data[i++] = Math.round(clamp(out[0]) * 255);
        data[i++] = Math.round(clamp(out[1]) * 255);
        data[i++] = Math.round(clamp(out[2]) * 255);
        data[i++] = 255;
      }
    }
  }
  return { size, data };
}

export function parseCube(text) {
  let size = 0;
  let dmin = [0, 0, 0], dmax = [1, 1, 1];
  const values = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split(/\s+/);
    const key = parts[0].toUpperCase();
    if (key === 'LUT_3D_SIZE') size = parseInt(parts[1], 10);
    else if (key === 'LUT_1D_SIZE') throw new Error('รองรับเฉพาะ 3D LUT');
    else if (key === 'DOMAIN_MIN') dmin = parts.slice(1, 4).map(Number);
    else if (key === 'DOMAIN_MAX') dmax = parts.slice(1, 4).map(Number);
    else if (/^[-+0-9.eE]/.test(parts[0]) && parts.length >= 3) values.push(Number(parts[0]), Number(parts[1]), Number(parts[2]));
  }
  if (!size || size < 2 || size > 128) throw new Error('ไม่พบขนาด LUT_3D_SIZE');
  if (values.length < size * size * size * 3) throw new Error('ข้อมูลในไฟล์ไม่ครบ');
  const data = new Uint8Array(size * size * size * 4);
  for (let i = 0, j = 0; i < size * size * size; i++) {
    for (let c = 0; c < 3; c++) data[j++] = Math.round(clamp((values[i * 3 + c] - dmin[c]) / (dmax[c] - dmin[c] || 1)) * 255);
    data[j++] = 255;
  }
  return { size, data };
}

export function sampleLut(lut, r, g, b) {
  const n = lut.size - 1;
  const ri = Math.round(clamp(r) * n), gi = Math.round(clamp(g) * n), bi = Math.round(clamp(b) * n);
  const i = (ri + gi * lut.size + bi * lut.size * lut.size) * 4;
  return [lut.data[i] / 255, lut.data[i + 1] / 255, lut.data[i + 2] / 255];
}

const SWATCH = [
  [0.46, 0.66, 0.86], [0.62, 0.78, 0.92], [0.93, 0.76, 0.64], [0.82, 0.6, 0.48],
  [0.55, 0.36, 0.28], [0.35, 0.55, 0.3], [0.85, 0.3, 0.25], [0.15, 0.14, 0.16]
];

export function drawSwatch(canvas, lut) {
  const ctx = canvas.getContext('2d');
  const w = canvas.width, h = canvas.height;
  const bw = w / SWATCH.length;
  SWATCH.forEach((c, i) => {
    const top = sampleLut(lut, c[0], c[1], c[2]);
    const bot = sampleLut(lut, c[0] * 0.6, c[1] * 0.6, c[2] * 0.6);
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, `rgb(${top.map(v => Math.round(v * 255)).join(',')})`);
    g.addColorStop(1, `rgb(${bot.map(v => Math.round(v * 255)).join(',')})`);
    ctx.fillStyle = g;
    ctx.fillRect(Math.floor(i * bw), 0, Math.ceil(bw) + 1, h);
  });
}
