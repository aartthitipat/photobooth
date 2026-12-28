let ctx = null;
let enabled = true;

export function setSound(on) {
  enabled = !!on;
}

function audio() {
  if (!enabled) return null;
  ctx ||= new (window.AudioContext || window.webkitAudioContext)();
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

export function unlockAudio() {
  audio();
}

export function beep(freq = 880, ms = 110, vol = 0.18) {
  const a = audio();
  if (!a) return;
  const o = a.createOscillator();
  const g = a.createGain();
  o.type = 'sine';
  o.frequency.value = freq;
  g.gain.setValueAtTime(0, a.currentTime);
  g.gain.linearRampToValueAtTime(vol, a.currentTime + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, a.currentTime + ms / 1000);
  o.connect(g).connect(a.destination);
  o.start();
  o.stop(a.currentTime + ms / 1000 + 0.02);
}

export function shutter() {
  const a = audio();
  if (!a) return;
  const len = Math.floor(a.sampleRate * 0.16);
  const buf = a.createBuffer(1, len, a.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) {
    const t = i / len;
    const click = t < 0.08 || (t > 0.45 && t < 0.52) ? 1 : 0.25;
    d[i] = (Math.random() * 2 - 1) * Math.pow(1 - t, 2.2) * click;
  }
  const src = a.createBufferSource();
  src.buffer = buf;
  const f = a.createBiquadFilter();
  f.type = 'bandpass';
  f.frequency.value = 2400;
  f.Q.value = 0.7;
  const g = a.createGain();
  g.gain.value = 0.7;
  src.connect(f).connect(g).connect(a.destination);
  src.start();
}

export function chime() {
  beep(660, 140, 0.14);
  setTimeout(() => beep(990, 220, 0.14), 120);
}
