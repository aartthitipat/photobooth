import { GIFEncoder, quantize, applyPalette } from '../../vendor/gifenc/gifenc.esm.js';
import { drawCover } from './compose.js';

const yieldUi = () => new Promise(r => setTimeout(r, 0));

export async function makeGif(shots, { maxSide = 560, delay = 600, label = '', bounce = true, delays = null } = {}) {
  if (!shots.length) return null;
  const first = shots[0];
  const k = Math.min(1, maxSide / Math.max(first.width, first.height));
  const w = Math.max(2, Math.round(first.width * k / 2) * 2);
  const h = Math.max(2, Math.round(first.height * k / 2) * 2);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  const order = bounce && shots.length > 2 ? [...shots.keys(), ...[...shots.keys()].slice(1, -1).reverse()] : [...shots.keys()];
  const gif = GIFEncoder();
  for (const i of order) {
    ctx.clearRect(0, 0, w, h);
    drawCover(ctx, shots[i], shots[i].width, shots[i].height, 0, 0, w, h);
    if (label) {
      const fs = Math.round(h * 0.045);
      ctx.font = `600 ${fs}px "Plex Thai", sans-serif`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'bottom';
      ctx.fillStyle = 'rgba(0,0,0,0.35)';
      ctx.fillText(label, w - fs * 0.8 + 1, h - fs * 0.6 + 1);
      ctx.fillStyle = 'rgba(255,255,255,0.92)';
      ctx.fillText(label, w - fs * 0.8, h - fs * 0.6);
    }
    const { data } = ctx.getImageData(0, 0, w, h);
    const palette = quantize(data, 256, { format: 'rgb565' });
    const index = applyPalette(data, palette, 'rgb565');
    gif.writeFrame(index, w, h, { palette, delay: delays?.[i] ?? delay, repeat: 0 });
    await yieldUi();
  }
  gif.finish();
  return new Blob([gif.bytes()], { type: 'image/gif' });
}
