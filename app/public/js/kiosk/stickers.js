let uidSeq = 1;

export class StickerEditor extends EventTarget {
  constructor(canvas, getFrame) {
    super();
    this.canvas = canvas;
    this.getFrame = getFrame;
    this.items = [];
    this.selected = null;
    this.enabled = false;
    this.pointers = new Map();
    this.mode = null;
    this.start = null;
    canvas.addEventListener('pointerdown', e => this.onDown(e));
    canvas.addEventListener('pointermove', e => this.onMove(e));
    canvas.addEventListener('pointerup', e => this.onUp(e));
    canvas.addEventListener('pointercancel', e => this.onUp(e));
    canvas.addEventListener('wheel', e => this.onWheel(e), { passive: false });
    canvas.addEventListener('keydown', e => this.onKey(e));
  }

  changed(kind = 'change') {
    this.dispatchEvent(new CustomEvent(kind));
  }

  reset() {
    this.items = [];
    this.selected = null;
    this.changed('select');
    this.changed();
  }

  unitsPerPx() {
    const f = this.getFrame();
    const r = this.canvas.getBoundingClientRect();
    return f && r.width ? f.width / r.width : 1;
  }

  toFrame(e) {
    const f = this.getFrame();
    const r = this.canvas.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * f.width, y: ((e.clientY - r.top) / r.height) * f.height };
  }

  add(img, id) {
    const f = this.getFrame();
    const base = Math.min(f.width, f.height) * 0.32;
    const ratio = img.naturalWidth / img.naturalHeight || 1;
    const w = ratio >= 1 ? base : base * ratio;
    const h = ratio >= 1 ? base / ratio : base;
    const jitter = () => (Math.random() - 0.5) * base * 0.5;
    const item = { uid: uidSeq++, id, img, x: f.width / 2 + jitter(), y: f.height / 2 + jitter(), w, h, rot: (Math.random() - 0.5) * 0.3, flip: false };
    this.items.push(item);
    this.selected = item;
    this.changed('select');
    this.changed();
    return item;
  }

  remove(item = this.selected) {
    if (!item) return;
    this.items = this.items.filter(i => i !== item);
    if (this.selected === item) this.selected = null;
    this.changed('select');
    this.changed();
  }

  duplicate() {
    const s = this.selected;
    if (!s) return;
    const copy = { ...s, uid: uidSeq++, x: s.x + s.w * 0.15, y: s.y + s.h * 0.15 };
    this.items.push(copy);
    this.selected = copy;
    this.changed('select');
    this.changed();
  }

  flip() {
    if (!this.selected) return;
    this.selected.flip = !this.selected.flip;
    this.changed();
  }

  toFront() {
    const s = this.selected;
    if (!s) return;
    this.items = [...this.items.filter(i => i !== s), s];
    this.changed();
  }

  local(item, p) {
    const dx = p.x - item.x, dy = p.y - item.y;
    const c = Math.cos(-item.rot), s = Math.sin(-item.rot);
    return { x: dx * c - dy * s, y: dx * s + dy * c };
  }

  handles(item) {
    const c = Math.cos(item.rot), s = Math.sin(item.rot);
    const at = (lx, ly) => ({ x: item.x + lx * c - ly * s, y: item.y + lx * s + ly * c });
    return { scale: at(item.w / 2, item.h / 2), del: at(item.w / 2, -item.h / 2) };
  }

  hit(p) {
    const upp = this.unitsPerPx();
    const rad = 26 * upp;
    if (this.selected) {
      const h = this.handles(this.selected);
      if (Math.hypot(p.x - h.del.x, p.y - h.del.y) <= rad) return { item: this.selected, part: 'del' };
      if (Math.hypot(p.x - h.scale.x, p.y - h.scale.y) <= rad) return { item: this.selected, part: 'scale' };
    }
    for (let i = this.items.length - 1; i >= 0; i--) {
      const it = this.items[i];
      const l = this.local(it, p);
      if (Math.abs(l.x) <= it.w / 2 && Math.abs(l.y) <= it.h / 2) return { item: it, part: 'body' };
    }
    return null;
  }

  onDown(e) {
    if (!this.enabled) return;
    this.canvas.setPointerCapture(e.pointerId);
    const p = this.toFrame(e);
    this.pointers.set(e.pointerId, p);
    if (this.pointers.size === 2 && this.selected) {
      const [a, b] = [...this.pointers.values()];
      this.mode = 'pinch';
      this.start = { dist: Math.hypot(b.x - a.x, b.y - a.y), ang: Math.atan2(b.y - a.y, b.x - a.x), w: this.selected.w, h: this.selected.h, rot: this.selected.rot };
      return;
    }
    const hit = this.hit(p);
    if (!hit) {
      this.selected = null;
      this.mode = null;
      this.changed('select');
      this.changed();
      return;
    }
    if (hit.part === 'del') {
      this.remove(hit.item);
      this.mode = null;
      return;
    }
    if (this.selected !== hit.item) {
      this.selected = hit.item;
      this.changed('select');
    }
    const it = hit.item;
    if (hit.part === 'scale') {
      this.mode = 'scale';
      this.start = { dist: Math.hypot(p.x - it.x, p.y - it.y), ang: Math.atan2(p.y - it.y, p.x - it.x), w: it.w, h: it.h, rot: it.rot };
    } else {
      this.mode = 'move';
      this.start = { dx: p.x - it.x, dy: p.y - it.y };
    }
    this.changed();
    e.preventDefault();
  }

  clampSize(it, w, h) {
    const f = this.getFrame();
    const min = f.width * 0.06, max = Math.max(f.width, f.height) * 1.4;
    const k = Math.min(max / Math.max(w, h), Math.max(min / Math.min(w, h), 1));
    it.w = w * k;
    it.h = h * k;
  }

  onMove(e) {
    if (!this.enabled || !this.pointers.has(e.pointerId)) return;
    const p = this.toFrame(e);
    this.pointers.set(e.pointerId, p);
    const it = this.selected;
    if (!it || !this.mode) return;
    const f = this.getFrame();
    if (this.mode === 'move') {
      it.x = Math.min(f.width, Math.max(0, p.x - this.start.dx));
      it.y = Math.min(f.height, Math.max(0, p.y - this.start.dy));
    } else if (this.mode === 'scale') {
      const d = Math.hypot(p.x - it.x, p.y - it.y);
      const k = d / (this.start.dist || 1);
      this.clampSize(it, this.start.w * k, this.start.h * k);
      it.rot = this.start.rot + Math.atan2(p.y - it.y, p.x - it.x) - this.start.ang;
    } else if (this.mode === 'pinch' && this.pointers.size >= 2) {
      const [a, b] = [...this.pointers.values()];
      const k = Math.hypot(b.x - a.x, b.y - a.y) / (this.start.dist || 1);
      this.clampSize(it, this.start.w * k, this.start.h * k);
      it.rot = this.start.rot + Math.atan2(b.y - a.y, b.x - a.x) - this.start.ang;
    }
    this.changed();
  }

  onUp(e) {
    this.pointers.delete(e.pointerId);
    if (this.pointers.size === 0) this.mode = null;
    else if (this.mode === 'pinch') this.mode = null;
  }

  onWheel(e) {
    if (!this.enabled || !this.selected) return;
    e.preventDefault();
    const it = this.selected;
    if (e.shiftKey) it.rot += e.deltaY * 0.002;
    else {
      const k = Math.exp(-e.deltaY * 0.0015);
      this.clampSize(it, it.w * k, it.h * k);
    }
    this.changed();
  }

  onKey(e) {
    if (!this.enabled || !this.selected) return;
    const it = this.selected;
    const f = this.getFrame();
    const step = f.width * (e.shiftKey ? 0.05 : 0.01);
    const map = {
      ArrowLeft: () => (it.x -= step),
      ArrowRight: () => (it.x += step),
      ArrowUp: () => (it.y -= step),
      ArrowDown: () => (it.y += step),
      '+': () => this.clampSize(it, it.w * 1.08, it.h * 1.08),
      '=': () => this.clampSize(it, it.w * 1.08, it.h * 1.08),
      '-': () => this.clampSize(it, it.w / 1.08, it.h / 1.08),
      '[': () => (it.rot -= 0.08),
      ']': () => (it.rot += 0.08),
      Delete: () => this.remove(it),
      Backspace: () => this.remove(it),
      Escape: () => {
        this.selected = null;
        this.changed('select');
      }
    };
    if (map[e.key]) {
      e.preventDefault();
      map[e.key]();
      this.changed();
    }
  }

  drawUI(ctx, scale) {
    const it = this.selected;
    if (!it || !this.enabled) return;
    const upp = this.unitsPerPx();
    ctx.save();
    ctx.translate(it.x * scale, it.y * scale);
    ctx.rotate(it.rot);
    const w = it.w * scale, h = it.h * scale;
    const lw = Math.max(2, 2 * upp * scale);
    ctx.lineWidth = lw;
    ctx.setLineDash([lw * 4, lw * 3]);
    ctx.strokeStyle = 'rgba(255,255,255,0.95)';
    ctx.strokeRect(-w / 2, -h / 2, w, h);
    ctx.lineDashOffset = lw * 3.5;
    ctx.strokeStyle = '#D9541E';
    ctx.strokeRect(-w / 2, -h / 2, w, h);
    ctx.setLineDash([]);
    const r = 15 * upp * scale;
    const knob = (x, y, fill, draw) => {
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = fill;
      ctx.shadowColor = 'rgba(0,0,0,0.3)';
      ctx.shadowBlur = r * 0.6;
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = r * 0.16;
      ctx.lineCap = 'round';
      draw(x, y);
    };
    knob(w / 2, -h / 2, '#111111', (x, y) => {
      const d = r * 0.38;
      ctx.beginPath();
      ctx.moveTo(x - d, y - d);
      ctx.lineTo(x + d, y + d);
      ctx.moveTo(x + d, y - d);
      ctx.lineTo(x - d, y + d);
      ctx.stroke();
    });
    knob(w / 2, h / 2, '#D9541E', (x, y) => {
      ctx.beginPath();
      ctx.arc(x, y, r * 0.42, -Math.PI * 0.1, Math.PI * 1.3);
      ctx.stroke();
      const a = Math.PI * 1.3;
      const ex = x + Math.cos(a) * r * 0.42, ey = y + Math.sin(a) * r * 0.42;
      ctx.beginPath();
      ctx.moveTo(ex - r * 0.22, ey - r * 0.02);
      ctx.lineTo(ex, ey);
      ctx.lineTo(ex + r * 0.04, ey + r * 0.24);
      ctx.stroke();
    });
    ctx.restore();
  }
}
