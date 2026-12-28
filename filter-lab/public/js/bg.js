export const BACKDROPS = [
  { id: 'studio', name: 'สตูดิโอ' },
  { id: 'sunset', name: 'พระอาทิตย์ตก' },
  { id: 'pastel', name: 'พาสเทล' },
  { id: 'bokeh', name: 'ไฟโบเก้' },
  { id: 'brand', name: 'ธีมงาน' }
];

function rand(seed) {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

export function makeBackdrop(id, w = 1280, h = 720) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const x = c.getContext('2d');
  const r = rand(7 + id.length * 13);
  if (id === 'studio') {
    const g = x.createRadialGradient(w * 0.5, h * 0.42, h * 0.05, w * 0.5, h * 0.5, w * 0.75);
    g.addColorStop(0, '#e9e6e1');
    g.addColorStop(0.55, '#b9b4ad');
    g.addColorStop(1, '#5f5a55');
    x.fillStyle = g;
    x.fillRect(0, 0, w, h);
  } else if (id === 'sunset') {
    const g = x.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, '#2d1b4e');
    g.addColorStop(0.45, '#c94b6d');
    g.addColorStop(0.75, '#f59e57');
    g.addColorStop(1, '#ffd89a');
    x.fillStyle = g;
    x.fillRect(0, 0, w, h);
    const s = x.createRadialGradient(w * 0.62, h * 0.72, 0, w * 0.62, h * 0.72, h * 0.32);
    s.addColorStop(0, 'rgba(255,240,200,1)');
    s.addColorStop(0.35, 'rgba(255,210,140,0.85)');
    s.addColorStop(1, 'rgba(255,180,120,0)');
    x.fillStyle = s;
    x.fillRect(0, 0, w, h);
  } else if (id === 'pastel') {
    x.fillStyle = '#fbeef2';
    x.fillRect(0, 0, w, h);
    const cols = ['#ffd6e0', '#d9f0ff', '#e8dcff', '#fff3c4', '#d7f7e6'];
    x.filter = `blur(${Math.round(h * 0.08)}px)`;
    for (let i = 0; i < 9; i++) {
      x.fillStyle = cols[i % cols.length];
      x.beginPath();
      x.arc(r() * w, r() * h, h * (0.18 + r() * 0.25), 0, Math.PI * 2);
      x.fill();
    }
    x.filter = 'none';
  } else if (id === 'bokeh') {
    const g = x.createLinearGradient(0, 0, w, h);
    g.addColorStop(0, '#0e1324');
    g.addColorStop(1, '#2a1630');
    x.fillStyle = g;
    x.fillRect(0, 0, w, h);
    const cols = ['255,196,120', '255,140,170', '140,200,255', '255,230,160'];
    x.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 70; i++) {
      const rr = h * (0.02 + r() * 0.07);
      const cx = r() * w, cy = r() * h;
      const c0 = cols[i % cols.length];
      const rg = x.createRadialGradient(cx, cy, 0, cx, cy, rr);
      rg.addColorStop(0, `rgba(${c0},0.55)`);
      rg.addColorStop(0.7, `rgba(${c0},0.35)`);
      rg.addColorStop(1, `rgba(${c0},0)`);
      x.fillStyle = rg;
      x.beginPath();
      x.arc(cx, cy, rr, 0, Math.PI * 2);
      x.fill();
    }
    x.globalCompositeOperation = 'source-over';
  } else {
    x.fillStyle = '#F3EEE3';
    x.fillRect(0, 0, w, h);
    x.strokeStyle = 'rgba(217,84,30,0.16)';
    x.lineWidth = h * 0.012;
    for (let i = -h; i < w + h; i += h * 0.09) {
      x.beginPath();
      x.moveTo(i, 0);
      x.lineTo(i - h, h);
      x.stroke();
    }
    const g = x.createRadialGradient(w / 2, h / 2, h * 0.1, w / 2, h / 2, w * 0.6);
    g.addColorStop(0, 'rgba(243,238,227,0.95)');
    g.addColorStop(1, 'rgba(243,238,227,0)');
    x.fillStyle = g;
    x.fillRect(0, 0, w, h);
    x.fillStyle = '#111';
    x.font = `700 ${Math.round(h * 0.07)}px "IBM Plex Sans Thai", sans-serif`;
    x.textAlign = 'center';
    x.fillText('PHOTO BOOTH', w / 2, h * 0.12);
    x.fillStyle = '#D9541E';
    x.fillRect(w / 2 - h * 0.08, h * 0.15, h * 0.16, h * 0.008);
  }
  return c;
}
