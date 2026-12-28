export const OUTPUT_LONG_SIDE = 1800;

export function outputScale(frame) {
  return Math.max(1, OUTPUT_LONG_SIDE / Math.max(frame.width, frame.height));
}

export function coverCrop(sw, sh, dw, dh) {
  const sr = sw / sh, dr = dw / dh;
  if (sr > dr) {
    const w = sh * dr;
    return { sx: (sw - w) / 2, sy: 0, sw: w, sh };
  }
  const h = sw / dr;
  return { sx: 0, sy: (sh - h) / 2, sw, sh: h };
}

export function drawCover(ctx, src, sw, sh, x, y, w, h, mirror = false) {
  if (!sw || !sh) return;
  const c = coverCrop(sw, sh, w, h);
  ctx.save();
  if (mirror) {
    ctx.translate(x + w, y);
    ctx.scale(-1, 1);
    ctx.drawImage(src, c.sx, c.sy, c.sw, c.sh, 0, 0, w, h);
  } else {
    ctx.drawImage(src, c.sx, c.sy, c.sw, c.sh, x, y, w, h);
  }
  ctx.restore();
}

export function captureShot(video, slot, mirror, maxLong = 2000) {
  const vw = video.videoWidth, vh = video.videoHeight;
  const aspect = slot.w / slot.h;
  const crop = coverCrop(vw, vh, aspect * 1000, 1000);
  const scale = Math.min(1, maxLong / Math.max(crop.sw, crop.sh));
  const c = document.createElement('canvas');
  c.width = Math.round(crop.sw * scale);
  c.height = Math.round(crop.sh * scale);
  const ctx = c.getContext('2d');
  if (mirror) {
    ctx.translate(c.width, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(video, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, c.width, c.height);
  return c;
}

export function captureFrame(video, mirror, maxLong = 2200) {
  const vw = video.videoWidth, vh = video.videoHeight;
  const k = Math.min(1, maxLong / Math.max(vw, vh));
  const c = document.createElement('canvas');
  c.width = Math.round(vw * k);
  c.height = Math.round(vh * k);
  const ctx = c.getContext('2d');
  if (mirror) {
    ctx.translate(c.width, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(video, 0, 0, c.width, c.height);
  return c;
}

export function cropForSlot(src, slot, maxLong = 1700) {
  const crop = coverCrop(src.width, src.height, slot.w, slot.h);
  const k = Math.min(1, maxLong / Math.max(crop.sw, crop.sh));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(crop.sw * k));
  c.height = Math.max(1, Math.round(crop.sh * k));
  const ctx = c.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, c.width, c.height);
  return c;
}

export function slotRect(slot, scale, bleed = 2) {
  return {
    x: (slot.x - bleed) * scale,
    y: (slot.y - bleed) * scale,
    w: (slot.w + bleed * 2) * scale,
    h: (slot.h + bleed * 2) * scale
  };
}

export function drawFrameScene(ctx, { frame, overlay, scale, contents, video, mirror, videoFilter = 'none', active = -1, pulse = 0, dimFuture = false, labels = false, dim = -1 }) {
  const W = Math.round(frame.width * scale), H = Math.round(frame.height * scale);
  ctx.save();
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = '#1b1a18';
  ctx.fillRect(0, 0, W, H);
  frame.slots.forEach((slot, i) => {
    const r = slotRect(slot, scale);
    const shot = contents?.[i];
    if (shot) {
      ctx.drawImage(shot, r.x, r.y, r.w, r.h);
    } else if (video && video.videoWidth) {
      ctx.save();
      ctx.filter = videoFilter;
      drawCover(ctx, video, video.videoWidth, video.videoHeight, r.x, r.y, r.w, r.h, mirror);
      ctx.restore();
      if (dimFuture && active >= 0 && i !== active) {
        ctx.fillStyle = 'rgba(17,17,17,0.55)';
        ctx.fillRect(r.x, r.y, r.w, r.h);
      }
    } else {
      ctx.fillStyle = '#2a2724';
      ctx.fillRect(r.x, r.y, r.w, r.h);
      if (labels) {
        const fs = Math.min(r.w, r.h) * 0.34;
        ctx.fillStyle = 'rgba(243,238,227,0.55)';
        ctx.font = `700 ${fs}px "Plex Thai", sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(i + 1), r.x + r.w / 2, r.y + r.h / 2);
      }
    }
    if (i === dim) {
      ctx.fillStyle = 'rgba(17,17,17,0.55)';
      ctx.fillRect(r.x, r.y, r.w, r.h);
    }
  });
  if (overlay) ctx.drawImage(overlay, 0, 0, W, H);
  if (active >= 0 && frame.slots[active]) {
    const s = frame.slots[active];
    const lw = Math.max(3, 4 * scale);
    ctx.lineWidth = lw;
    ctx.strokeStyle = `rgba(217, 84, 30, ${0.65 + 0.35 * Math.sin(pulse)})`;
    ctx.setLineDash([lw * 3, lw * 2]);
    ctx.lineDashOffset = -pulse * lw * 4;
    ctx.strokeRect(s.x * scale + lw / 2, s.y * scale + lw / 2, s.w * scale - lw, s.h * scale - lw);
  }
  ctx.restore();
}

export function renderFinal({ frame, overlay, shots, stickers, scale }) {
  const c = document.createElement('canvas');
  c.width = Math.round(frame.width * scale);
  c.height = Math.round(frame.height * scale);
  const ctx = c.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  drawFrameScene(ctx, { frame, overlay, scale, contents: shots });
  for (const s of stickers || []) drawSticker(ctx, s, scale);
  return c;
}

export function drawSticker(ctx, s, scale) {
  const w = s.w * scale, h = s.h * scale;
  ctx.save();
  ctx.translate(s.x * scale, s.y * scale);
  ctx.rotate(s.rot);
  ctx.scale(s.flip ? -1 : 1, 1);
  ctx.drawImage(s.img, -w / 2, -h / 2, w, h);
  ctx.restore();
}

export function canvasToBlob(canvas, type = 'image/jpeg', quality = 0.93) {
  return new Promise((resolve, reject) => canvas.toBlob(b => (b ? resolve(b) : reject(new Error('แปลงรูปไม่สำเร็จ'))), type, quality));
}

export function fitShot(src, maxLong) {
  const s = Math.min(1, maxLong / Math.max(src.width, src.height));
  if (s === 1) return src;
  const c = document.createElement('canvas');
  c.width = Math.round(src.width * s);
  c.height = Math.round(src.height * s);
  const ctx = c.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, c.width, c.height);
  return c;
}
