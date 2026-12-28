import { Renderer } from './gl.js';
import { PRESETS, buildLut, parseCube, drawSwatch } from './luts.js';
import { FaceMasks, warpParams, smoother, STICKERS, Particles, drawAR, drawDots } from './face.js';
import { BACKDROPS, makeBackdrop } from './bg.js';

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];

const DEFAULTS = {
  mirror: true,
  compare: false,
  split: 0.5,
  lutId: 'none',
  lutMix: 1,
  exposure: 0,
  contrast: 1,
  saturation: 1,
  warmth: 0,
  grain: 0,
  vignette: 0,
  beauty: false,
  smooth: 0.55,
  white: 0.3,
  rosy: 0.25,
  lip: 0,
  eye: 0.3,
  slim: 0.3,
  sticker: 'none',
  mouthFx: false,
  smileFx: false,
  dots: false,
  bgMode: 0,
  bgBlur: 0.6,
  edge: 0.3,
  backdrop: 'studio',
  reach: 1,
  debug: 0
};

const S = { ...DEFAULTS };
const FORCE_CPU = new URLSearchParams(location.search).has('cpu');
const luts = new Map(PRESETS.map(p => [p.id, null]));
const video = document.createElement('video');
video.muted = true;
video.playsInline = true;
const glCanvas = $('#gl');
const overlay = $('#overlay');
const octx = overlay.getContext('2d');
const masks = new FaceMasks();
const particles = new Particles();
let renderer;
let source = video;
let imageCanvas = null;
let stream = null;
let faceTask = null, segTask = null, vision = null;
let faceLoading = null, segLoading = null;
let faceFailed = false, segFailed = false, segInvert = null;
let faces = [], blends = [];
let segBuf = null, segW = 0, segH = 0;
let lastVideoTime = -1, lastTs = 0;
let backdropCanvas = null, customBg = null;
let customLut = null;
let frames = 0, fpsT = performance.now();
const dcan = document.createElement('canvas');
const dctx = dcan.getContext('2d', { willReadFrequently: false });

function cropFor(W, H) {
  const cs = Math.round(Math.min(W, H) * S.reach);
  const ox = Math.round((W - cs) / 2);
  const oy = Math.round(Math.min(H - cs, Math.max(0, H * 0.45 - cs / 2)));
  const D = Math.min(cs, 720);
  if (dcan.width !== D) {
    dcan.width = D;
    dcan.height = D;
  }
  dctx.drawImage(source, ox, oy, cs, cs, 0, 0, D, D);
  return { cs, ox, oy };
}

function msg(text) {
  const m = $('#msg');
  m.hidden = !text;
  if (text) m.textContent = text;
}

function chip(id, state, text) {
  const c = $(`#${id}Chip`);
  c.classList.remove('on', 'busy', 'err');
  if (state) c.classList.add(state);
  $(`#${id}Text`).textContent = text;
}

async function loadVision() {
  if (vision) return vision;
  const mp = await import('/mp/vision_bundle.mjs');
  vision = { mp, files: await mp.FilesetResolver.forVisionTasks('/mp/wasm') };
  return vision;
}

async function create(kind, opts) {
  const { mp, files } = await loadVision();
  const Cls = kind === 'face' ? mp.FaceLandmarker : mp.ImageSegmenter;
  if (FORCE_CPU) return Cls.createFromOptions(files, { ...opts, baseOptions: { ...opts.baseOptions, delegate: 'CPU' } });
  try {
    return await Cls.createFromOptions(files, { ...opts, baseOptions: { ...opts.baseOptions, delegate: 'GPU' } });
  } catch {
    return Cls.createFromOptions(files, { ...opts, baseOptions: { ...opts.baseOptions, delegate: 'CPU' } });
  }
}

function needFace() {
  return S.beauty || S.sticker !== 'none' || S.mouthFx || S.smileFx || S.dots;
}

function needSeg() {
  return S.bgMode > 0 || S.debug === 2;
}

function ensureModels() {
  if (needFace() && !faceTask && !faceLoading && !faceFailed) {
    chip('face', 'busy', 'โมเดลหน้า: กำลังโหลด…');
    faceLoading = create('face', {
      baseOptions: { modelAssetPath: '/models/face_landmarker.task' },
      runningMode: 'VIDEO',
      numFaces: 4,
      outputFaceBlendshapes: true,
      minFaceDetectionConfidence: 0.5,
      minTrackingConfidence: 0.5
    }).then(t => {
      faceTask = t;
      chip('face', 'on', 'โมเดลหน้า: พร้อม');
    }).catch(err => {
      console.error(err);
      faceLoading = null;
      faceFailed = true;
      chip('face', 'err', 'โมเดลหน้า: โหลดไม่ได้');
      msg('โหลดโมเดลหน้าไม่ได้ ตรวจว่าโฟลเดอร์ models มีไฟล์ face_landmarker.task');
      setTimeout(() => msg(''), 4000);
    });
  }
  if (needSeg() && !segTask && !segLoading && !segFailed) {
    chip('seg', 'busy', 'โมเดลพื้นหลัง: กำลังโหลด…');
    segLoading = create('seg', {
      baseOptions: { modelAssetPath: '/models/selfie_segmenter.tflite' },
      runningMode: 'VIDEO',
      outputConfidenceMasks: true,
      outputCategoryMask: false
    }).then(t => {
      segTask = t;
      chip('seg', 'on', 'โมเดลพื้นหลัง: พร้อม');
    }).catch(err => {
      console.error(err);
      segLoading = null;
      segFailed = true;
      chip('seg', 'err', 'โมเดลพื้นหลัง: โหลดไม่ได้');
      msg('โหลดโมเดลพื้นหลังไม่ได้ ตรวจว่าโฟลเดอร์ models มีไฟล์ selfie_segmenter.tflite');
      setTimeout(() => msg(''), 4000);
    });
  }
}

function srcSize() {
  if (source === video) return [video.videoWidth, video.videoHeight];
  return [imageCanvas.width, imageCanvas.height];
}

function detect(now) {
  const fresh = source !== video || video.currentTime !== lastVideoTime;
  if (!fresh) return false;
  lastVideoTime = video.currentTime;
  const ts = Math.max(lastTs + 1, Math.round(now));
  lastTs = ts;
  let changed = false;
  if (faceTask && needFace()) {
    try {
      const [W, H] = srcSize();
      const c = cropFor(W, H);
      const r = faceTask.detectForVideo(dcan, ts);
      const mapped = (r.faceLandmarks || []).map(lm => lm.map(q => ({ x: (q.x * c.cs + c.ox) / W, y: (q.y * c.cs + c.oy) / H, z: q.z })));
      faces = smoother.run(mapped);
      blends = (r.faceBlendshapes || []).map(b => Object.fromEntries(b.categories.map(c => [c.categoryName, c.score])));
      changed = true;
    } catch (err) {
      console.error(err);
    }
  } else if (faces.length) {
    faces = [];
    blends = [];
    changed = true;
  }
  if (segTask && needSeg()) {
    try {
      segTask.segmentForVideo(source, ts, r => {
        const list = r.confidenceMasks || [];
        const m = list.length > 1 ? list[list.length - 1] : list[0];
        if (!m) return;
        const f = m.getAsFloat32Array();
        if (segInvert === null) segInvert = guessInvert(f, m.width, m.height);
        if (segInvert) for (let i = 0; i < f.length; i++) f[i] = 1 - f[i];
        if (!segBuf || segW !== m.width || segH !== m.height) {
          segW = m.width;
          segH = m.height;
          segBuf = new Uint8Array(segW * segH);
          for (let i = 0; i < f.length; i++) segBuf[i] = f[i] * 255;
        } else {
          for (let i = 0; i < f.length; i++) segBuf[i] = segBuf[i] * 0.35 + f[i] * 255 * 0.65;
        }
      });
      if (segBuf) renderer.upload('seg', segBuf, segW, segH);
    } catch (err) {
      console.error(err);
    }
  }
  return changed;
}

function guessInvert(f, w, h) {
  let edge = 0, ne = 0, mid = 0, nm = 0;
  for (let y = 0; y < h; y += 4) {
    for (let x = 0; x < w; x += 4) {
      const v = f[y * w + x];
      if (x < w * 0.08 || x > w * 0.92 || y < h * 0.06) {
        edge += v;
        ne++;
      } else if (Math.abs(x - w / 2) < w * 0.15 && Math.abs(y - h * 0.55) < h * 0.2) {
        mid += v;
        nm++;
      }
    }
  }
  return edge / (ne || 1) > mid / (nm || 1) + 0.2;
}

function bgScale(W, H) {
  const bg = S.backdrop === 'custom' && customBg ? customBg : backdropCanvas;
  if (!bg) return [1, 1];
  const A = W / H, B = bg.width / bg.height;
  return A > B ? [1, B / A] : [A / B, 1];
}

function frame(now) {
  requestAnimationFrame(frame);
  if (source === video && (video.readyState < 2 || !video.videoWidth)) return;
  const [W, H] = srcSize();
  ensureModels();
  const changed = detect(now);
  const useFaces = faceTask && needFace() ? faces : [];
  if (changed) {
    masks.draw(S.beauty ? useFaces : [], W / H);
    renderer.upload('skin', masks.skin);
    renderer.upload('feat', masks.feat);
  }
  const wp = S.beauty && useFaces.length ? warpParams(useFaces, W, H, S.eye, S.slim) : { eyes: [], slim: [], slimR: [] };
  const lutMix = S.lutId === 'none' ? 0 : S.lutMix;
  renderer.render(source, W, H, {
    ...S,
    lutMix,
    eyes: wp.eyes,
    slim: wp.slim,
    slimR: wp.slimR,
    segOn: !!segTask && needSeg() && !!segBuf,
    bgScale: bgScale(W, H),
    segTexel: segW ? [1.2 / segW, 1.2 / segH] : [0, 0],
    time: now / 1000
  });
  if (overlay.width !== W || overlay.height !== H) {
    overlay.width = W;
    overlay.height = H;
  }
  octx.setTransform(1, 0, 0, 1, 0, 0);
  octx.clearRect(0, 0, W, H);
  if (useFaces.length || particles.items.length) {
    octx.save();
    if (S.compare) {
      octx.beginPath();
      octx.rect(S.split * W, 0, W - S.split * W, H);
      octx.clip();
    }
    if (S.mirror) octx.setTransform(-1, 0, 0, 1, W, 0);
    drawAR(octx, useFaces, blends, W, H, S, particles, now);
    if (S.dots) drawDots(octx, useFaces, W, H);
    octx.restore();
  }
  const n = useFaces.length;
  $('#arStat').textContent = faceTask ? (n ? `เจอใบหน้า ${n} คน` : 'ยังไม่เจอใบหน้า ลองหันหน้าเข้ากล้อง') : 'โมเดลหน้ายังไม่ถูกโหลด';
  frames++;
  if (now - fpsT > 500) {
    $('#fps').textContent = Math.round((frames * 1000) / (now - fpsT));
    $('#fpsChip').classList.add('on');
    frames = 0;
    fpsT = now;
  }
}

async function listCameras() {
  const sel = $('#camSelect');
  const devs = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput');
  const cur = stream?.getVideoTracks()[0]?.getSettings().deviceId;
  sel.replaceChildren(...devs.map((d, i) => {
    const o = document.createElement('option');
    o.value = d.deviceId;
    o.textContent = d.label || `กล้อง ${i + 1}`;
    if (d.deviceId === cur) o.selected = true;
    return o;
  }));
}

async function startCamera(deviceId) {
  if (!navigator.mediaDevices?.getUserMedia) {
    msg('เบราว์เซอร์นี้เปิดกล้องไม่ได้ ลองใช้ Chrome ผ่าน http://localhost:4100');
    return;
  }
  msg('กำลังเปิดกล้อง…');
  stream?.getTracks().forEach(t => t.stop());
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { deviceId: deviceId ? { exact: deviceId } : undefined, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } }
    });
    video.srcObject = stream;
    await video.play();
    source = video;
    $('#btnCamera').hidden = true;
    msg('');
    listCameras();
  } catch (err) {
    console.error(err);
    msg('เปิดกล้องไม่ได้ ตรวจสิทธิ์กล้อง หรือกด "ใช้รูปแทนกล้อง" เพื่อทดลองกับรูป');
  }
}

function useImage(file) {
  const img = new Image();
  img.onload = () => {
    const k = Math.min(1, 1600 / Math.max(img.width, img.height));
    imageCanvas = document.createElement('canvas');
    imageCanvas.width = Math.round(img.width * k);
    imageCanvas.height = Math.round(img.height * k);
    imageCanvas.getContext('2d').drawImage(img, 0, 0, imageCanvas.width, imageCanvas.height);
    URL.revokeObjectURL(img.src);
    source = imageCanvas;
    smoother.prev = [];
    segBuf = null;
    segInvert = null;
    $('#btnCamera').hidden = false;
    msg('');
  };
  img.src = URL.createObjectURL(file);
}

function fmt(v, kind) {
  if (kind === 'pct') return `${Math.round(v * 100)}%`;
  if (kind === 'x') return `${v.toFixed(2)}×`;
  if (kind === 'sig') return `${v > 0 ? '+' : ''}${v.toFixed(2)}`;
  return String(v);
}

function buildSliders() {
  for (const box of $$('.slider')) {
    const key = box.dataset.key;
    const id = `sl-${key}`;
    const label = document.createElement('label');
    label.htmlFor = id;
    label.textContent = box.dataset.label;
    const out = document.createElement('output');
    out.htmlFor = id;
    const input = document.createElement('input');
    Object.assign(input, { type: 'range', id, min: box.dataset.min, max: box.dataset.max, step: box.dataset.step });
    input.addEventListener('input', () => {
      S[key] = Number(input.value);
      out.textContent = fmt(S[key], box.dataset.fmt);
    });
    input.addEventListener('dblclick', () => {
      S[key] = DEFAULTS[key];
      syncUI();
    });
    box.append(label, out, input);
  }
}

function syncUI() {
  for (const box of $$('.slider')) {
    const key = box.dataset.key;
    const input = box.querySelector('input');
    input.value = S[key];
    box.querySelector('output').textContent = fmt(S[key], box.dataset.fmt);
  }
  for (const el of $$('input[type=checkbox][data-key]')) el.checked = !!S[el.dataset.key];
  $('#optMirror').checked = S.mirror;
  $('#optCompare').checked = S.compare;
  $('#optReach').value = String(S.reach);
  $('#split').hidden = !S.compare;
  $('#split').style.left = `${S.split * 100}%`;
  $('#dbgSkin').checked = S.debug === 1;
  $('#dbgSeg').checked = S.debug === 2;
  for (const b of $$('#lutGrid .card')) b.setAttribute('aria-pressed', String(b.dataset.id === S.lutId));
  for (const b of $$('#stickerGrid button')) b.setAttribute('aria-pressed', String(b.dataset.id === S.sticker));
  for (const b of $$('#bgModes button')) b.setAttribute('aria-checked', String(Number(b.dataset.mode) === S.bgMode));
  for (const b of $$('#backdropGrid .card')) b.setAttribute('aria-pressed', String(b.dataset.id === S.backdrop));
  const beautyOff = !S.beauty;
  for (const k of ['smooth', 'white', 'rosy', 'lip', 'eye', 'slim']) $(`.slider[data-key=${k}]`).classList.toggle('off', beautyOff);
  $('.slider[data-key=bgBlur]').classList.toggle('off', S.bgMode !== 1);
  $('.slider[data-key=edge]').classList.toggle('off', S.bgMode === 0);
  $('#lutGrid').classList.toggle('custom', S.lutId === 'custom');
}

function selectLut(id) {
  S.lutId = id;
  if (id === 'custom' && customLut) renderer.setLut(customLut);
  else if (id !== 'none') {
    let l = luts.get(id);
    if (!l) {
      l = buildLut(PRESETS.find(p => p.id === id).fn);
      luts.set(id, l);
    }
    renderer.setLut(l);
  }
  syncUI();
}

function lutCard(id, name, lut) {
  const b = document.createElement('button');
  b.className = 'card';
  b.type = 'button';
  b.dataset.id = id;
  const c = document.createElement('canvas');
  c.width = 160;
  c.height = 80;
  drawSwatch(c, lut);
  const span = document.createElement('span');
  span.textContent = name;
  b.append(c, span);
  b.addEventListener('click', () => selectLut(id));
  return b;
}

function buildLutGrid() {
  const grid = $('#lutGrid');
  for (const p of PRESETS) {
    const small = buildLut(p.fn, 17);
    grid.append(lutCard(p.id, p.name, small));
  }
}

function buildStickers() {
  const grid = $('#stickerGrid');
  for (const s of STICKERS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.id = s.id;
    b.textContent = s.name;
    b.addEventListener('click', () => {
      S.sticker = s.id;
      syncUI();
    });
    grid.append(b);
  }
}

function setBackdrop(id) {
  S.backdrop = id;
  if (id === 'custom' && customBg) renderer.upload('bg', customBg);
  else {
    backdropCanvas = makeBackdrop(id);
    renderer.upload('bg', backdropCanvas);
  }
  if (S.bgMode !== 2) S.bgMode = 2;
  syncUI();
}

function buildBackdrops() {
  const grid = $('#backdropGrid');
  for (const b of BACKDROPS) {
    const btn = document.createElement('button');
    btn.className = 'card';
    btn.type = 'button';
    btn.dataset.id = b.id;
    const c = document.createElement('canvas');
    c.width = 160;
    c.height = 80;
    c.getContext('2d').drawImage(makeBackdrop(b.id, 320, 180), 0, 0, 160, 80);
    const span = document.createElement('span');
    span.textContent = b.name;
    btn.append(c, span);
    btn.addEventListener('click', () => setBackdrop(b.id));
    grid.append(btn);
  }
}

function selectTab(name) {
  for (const t of ['color', 'beauty', 'ar', 'bg']) {
    $(`#tab-${t}`).setAttribute('aria-selected', String(t === name));
    $(`#pane-${t}`).hidden = t !== name;
  }
}

function snapshot() {
  const out = document.createElement('canvas');
  out.width = glCanvas.width;
  out.height = glCanvas.height;
  const x = out.getContext('2d');
  x.drawImage(glCanvas, 0, 0);
  x.drawImage(overlay, 0, 0);
  out.toBlob(blob => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `filter-lab-${Date.now()}.jpg`;
    const img = document.createElement('img');
    img.src = url;
    img.alt = 'ภาพทดสอบ';
    a.append(img);
    $('#trayList').prepend(a);
    $('#tray').hidden = false;
    const flash = $('#viewport');
    flash.animate([{ filter: 'brightness(2)' }, { filter: 'brightness(1)' }], { duration: 300 });
  }, 'image/jpeg', 0.92);
}

function bindSplit() {
  const vp = $('#viewport');
  const split = $('#split');
  const move = e => {
    const r = glCanvas.getBoundingClientRect();
    const [W, H] = [glCanvas.width || 16, glCanvas.height || 9];
    const k = Math.min(r.width / W, r.height / H);
    const dw = W * k;
    const left = r.left + (r.width - dw) / 2;
    S.split = Math.min(0.98, Math.max(0.02, (e.clientX - left) / dw));
    split.style.left = `${((left - r.left + S.split * dw) / r.width) * 100}%`;
  };
  split.addEventListener('pointerdown', e => {
    split.setPointerCapture(e.pointerId);
    move(e);
    const up = () => {
      split.removeEventListener('pointermove', move);
      split.removeEventListener('pointerup', up);
    };
    split.addEventListener('pointermove', move);
    split.addEventListener('pointerup', up);
  });
  vp.addEventListener('dblclick', () => {
    S.compare = !S.compare;
    syncUI();
  });
}

function bind() {
  for (const t of ['color', 'beauty', 'ar', 'bg']) $(`#tab-${t}`).addEventListener('click', () => selectTab(t));
  for (const el of $$('input[type=checkbox][data-key]')) {
    el.addEventListener('change', () => {
      S[el.dataset.key] = el.checked;
      syncUI();
    });
  }
  $('#optMirror').addEventListener('change', e => {
    S.mirror = e.target.checked;
  });
  $('#optCompare').addEventListener('change', e => {
    S.compare = e.target.checked;
    syncUI();
  });
  $('#dbgSkin').addEventListener('change', e => {
    S.debug = e.target.checked ? 1 : 0;
    if (e.target.checked && !S.beauty) S.beauty = true;
    syncUI();
  });
  $('#dbgSeg').addEventListener('change', e => {
    S.debug = e.target.checked ? 2 : 0;
    syncUI();
  });
  for (const b of $$('#bgModes button')) {
    b.addEventListener('click', () => {
      S.bgMode = Number(b.dataset.mode);
      if (segFailed) {
        segFailed = false;
        chip('seg', '', 'โมเดลพื้นหลัง: ลองโหลดใหม่');
      }
      if (S.bgMode === 2 && !backdropCanvas && !customBg) setBackdrop(S.backdrop);
      syncUI();
    });
  }
  $('#camSelect').addEventListener('change', e => startCamera(e.target.value));
  $('#optReach').addEventListener('change', e => {
    S.reach = Number(e.target.value);
    smoother.prev = [];
  });
  $('#fileImage').addEventListener('change', e => {
    const f = e.target.files[0];
    if (f) useImage(f);
    e.target.value = '';
  });
  $('#btnCamera').addEventListener('click', () => {
    smoother.prev = [];
    segBuf = null;
    if (stream) {
      source = video;
      $('#btnCamera').hidden = true;
    } else startCamera();
  });
  $('#fileCube').addEventListener('change', async e => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try {
      customLut = parseCube(await f.text());
      $('#lutGrid .card[data-id=custom]')?.remove();
      const card = lutCard('custom', f.name.replace(/\.cube$/i, ''), customLut);
      $('#lutGrid').prepend(card);
      selectLut('custom');
    } catch (err) {
      msg(`อ่านไฟล์ LUT ไม่ได้: ${err.message}`);
      setTimeout(() => msg(''), 3500);
    }
  });
  $('#fileBg').addEventListener('change', e => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    const img = new Image();
    img.onload = () => {
      const k = Math.min(1, 1920 / Math.max(img.width, img.height));
      customBg = document.createElement('canvas');
      customBg.width = Math.round(img.width * k);
      customBg.height = Math.round(img.height * k);
      customBg.getContext('2d').drawImage(img, 0, 0, customBg.width, customBg.height);
      URL.revokeObjectURL(img.src);
      setBackdrop('custom');
    };
    img.src = URL.createObjectURL(f);
  });
  $('#btnShot').addEventListener('click', snapshot);
  $('#btnReset').addEventListener('click', () => {
    Object.assign(S, DEFAULTS, { mirror: S.mirror });
    syncUI();
  });
  $('#btnAll').addEventListener('click', () => {
    Object.assign(S, { beauty: true, smooth: 0.6, white: 0.35, rosy: 0.35, lip: 0.35, eye: 0.35, slim: 0.35, sticker: 'cat', mouthFx: true, smileFx: true, bgMode: 1, bgBlur: 0.7, vignette: 0.25, grain: 0.15 });
    selectLut('korean');
    syncUI();
  });
  window.addEventListener('keydown', e => {
    if (e.target.matches('input, select, textarea')) return;
    if (e.key === ' ') {
      e.preventDefault();
      snapshot();
    }
  });
  navigator.mediaDevices?.addEventListener?.('devicechange', listCameras);
  bindSplit();
}

function init() {
  try {
    renderer = new Renderer(glCanvas);
  } catch (err) {
    msg(err.message);
    return;
  }
  renderer.setLut(buildLut(PRESETS[0].fn, 2));
  buildSliders();
  buildLutGrid();
  buildStickers();
  buildBackdrops();
  bind();
  syncUI();
  window.__lab = { S, selectLut, setBackdrop, get faces() { return faces; }, get seg() { return segBuf; } };
  startCamera();
  requestAnimationFrame(frame);
}

init();
