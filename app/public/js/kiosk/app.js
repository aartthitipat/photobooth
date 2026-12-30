import { $, $$, el, api, toast, setFill, sleep, loadImage, fmtDate } from '../shared/dom.js';
import { Camera } from './camera.js';
import { FilterEngine, LUT_PRESETS, TONE_SLIDERS, BEAUTY_SLIDERS, BEAUTY_LEVELS, defaultAdjust, beautyOn, detectFaces, faceState } from './filters.js';
import { PRESETS as LUT_FNS, buildLut, drawSwatch } from './luts.js';
import { drawFrameScene, captureFrame, cropForSlot, renderFinal, outputScale, canvasToBlob, fitShot, drawSticker } from './compose.js';
import { StickerEditor } from './stickers.js';
import { makeGif } from './gif.js';
import { beep, shutter, chime, setSound, unlockAudio } from './sound.js';

const body = document.body;
const canvas = $('#stageCanvas');
const ctx = canvas.getContext('2d');
const stage = $('#stage');
const video = $('#video');
const camera = new Camera(video);
const fx = new FilterEngine();
const NEWS_FILTER = 'grayscale(1) contrast(1.35)';
const NEWS_TIPS = ['ทำหน้าเหมือนเป็นข่าวใหญ่!', 'โพสต์ท่าเหมือนขึ้นหน้าหนึ่ง', 'ยิ้มให้กล้องแบบคนดัง', 'ทำหน้าตกใจกับข่าวด่วน'];

const S = {
  settings: {},
  frames: [],
  stickers: [],
  assets: new Map(),
  stickerImgs: new Map(),
  view: 'home',
  frameId: '',
  shots: [],
  thumbs: [],
  assign: [],
  slotShots: [],
  slotSel: 0,
  shootTotal: 0,
  drag: null,
  processed: [],
  adjust: {},
  preset: 'none',
  mode: 'normal',
  faces: [],
  faceJob: 0,
  models: {},
  retakes: 0,
  startedAt: 0,
  shoot: null,
  scale: 1,
  dirty: true,
  final: null,
  finalUrl: '',
  session: null,
  pendingPrints: 0,
  copies: 1,
  busy: false,
  lastInput: Date.now(),
  idleOpen: false,
  toneJob: 0,
  run: 0,
  lock: false
};

const editor = new StickerEditor(canvas, () => currentFrame());

const local = {
  get mirror() {
    const v = localStorage.getItem('pb.mirror');
    return v === null ? S.settings.mirror !== false : v === '1';
  },
  set mirror(v) {
    localStorage.setItem('pb.mirror', v ? '1' : '0');
  },
  get sound() {
    const v = localStorage.getItem('pb.sound');
    return v === null ? S.settings.sound !== false : v === '1';
  },
  set sound(v) {
    localStorage.setItem('pb.sound', v ? '1' : '0');
  }
};

function newsAvailable() {
  return S.settings.enableNewspaper !== false && S.frames.some(f => f.mode === 'newspaper');
}

function syncHomeCards() {
  const news = newsAvailable();
  $('#btnStart').hidden = false;
  $('#btnNews').hidden = !news;
  $('#btnChangeMode').hidden = true;
  $('#btnNews').style.order = S.mode === 'newspaper' ? '-1' : '';
  $('#modeTitle').textContent = news ? 'เลือกแบบที่อยากถ่าย' : 'พร้อมถ่ายแล้ว';
}

function attachChooseVideos() {
  for (const v of $$('.choose-video')) {
    if (camera.stream && v.srcObject !== camera.stream) v.srcObject = camera.stream;
    v.classList.toggle('mirror', local.mirror);
    v.play().catch(() => {});
  }
}

function goChooser() {
  if (!newsAvailable()) {
    S.mode = 'normal';
    return goHome();
  }
  resetSession();
  S.mode = 'normal';
  closeDialogs();
  setView('choose');
  attachChooseVideos();
}

function framesFor(mode) {
  return S.frames.filter(f => (f.mode || 'normal') === mode);
}

function currentFrame() {
  return S.assets.get(S.frameId)?.frame || S.frames.find(f => f.id === S.frameId) || null;
}

function currentOverlay() {
  return S.assets.get(S.frameId)?.overlay || null;
}

async function ensureAsset(id) {
  if (S.assets.has(id)) return S.assets.get(id);
  const frame = S.frames.find(f => f.id === id);
  if (!frame) return null;
  const overlay = await loadImage(`/api/frames/${id}/overlay.png?v=${frame.slots.map(s => `${s.x}.${s.y}.${s.w}.${s.h}`).join('_')}`);
  const a = { frame, overlay };
  S.assets.set(id, a);
  return a;
}

async function stickerImg(id) {
  if (S.stickerImgs.has(id)) return S.stickerImgs.get(id);
  const p = loadImage(`/api/stickers/${id}/image.png`);
  S.stickerImgs.set(id, p);
  return p;
}

async function bootstrap() {
  try {
    const data = await api('/api/bootstrap');
    S.settings = data.settings;
    S.frames = data.frames;
    S.stickers = data.stickers;
    S.models = data.models || {};
    S.assets.clear();
    S.stickerImgs.clear();
  } catch (err) {
    showStageMsg(`เชื่อมต่อระบบไม่ได้: ${err.message}`, true);
    return false;
  }
  setSound(local.sound);
  $('#eventName').textContent = S.settings.eventName || 'Photo Booth';
  $('#homeTitle').textContent = S.settings.eventName || 'Photo Booth';
  $('#welcomeText').textContent = S.settings.welcomeText || 'แตะเพื่อเริ่มถ่ายภาพ';
  $('#howCount').textContent = `ถ่าย ${Number(S.settings.shotMultiplier) || 2} เท่าของช่อง เลือกรูปลงกรอบ แต่งหน้าใส ติดสติกเกอร์`;
  $('#chooseEvent').textContent = S.settings.eventName || 'Photo Booth';
  if (S.mode === 'newspaper' && !newsAvailable()) S.mode = 'normal';
  syncHomeCards();
  document.title = `${S.settings.eventName} · Photo Booth`;
  const normal = framesFor('normal');
  if (!normal.length) {
    showStageMsg('ไม่พบกรอบรูปที่ใช้งานได้ ใส่ไฟล์กรอบในโฟลเดอร์ frame แล้วกดโหลดใหม่', false);
    return false;
  }
  const pool = framesFor(S.mode);
  if (!pool.some(f => f.id === S.frameId)) S.frameId = (pool[0] || normal[0]).id;
  await ensureAsset(S.frameId).catch(() => {});
  resetTone();
  fitStage();
  return true;
}

function showStageMsg(text, retry = true) {
  $('#stageMsgText').textContent = text;
  $('#btnRetryCam').hidden = !retry;
  $('#stageMsg').hidden = false;
}

function hideStageMsg() {
  $('#stageMsg').hidden = true;
}

function setBusy(on, text = 'กำลังประมวลผล…') {
  S.busy = on;
  $('#busy').hidden = !on;
  $('#busyText').textContent = text;
}

function updateCamStatus() {
  const pill = $('#camStatus');
  pill.classList.toggle('on', camera.ready);
  pill.classList.toggle('off', !camera.ready && !!camera.error);
  pill.querySelector('span').textContent = camera.ready ? 'กล้องพร้อม' : camera.error ? 'กล้องไม่พร้อม' : 'กำลังเปิดกล้อง';
  if (camera.ready) hideStageMsg();
  else if (camera.error && ['home', '1'].includes(S.view)) showStageMsg(camera.error, true);
  if (S.view === 'choose') attachChooseVideos();
  if (S.view === '2') {
    attachShootVideo();
    $('#shootMsg').hidden = camera.ready;
    $('#shootMsgText').textContent = camera.error || 'กำลังรอกล้อง…';
  }
}

function attachShootVideo() {
  const v = $('#shootVideo');
  if (camera.stream && v.srcObject !== camera.stream) v.srcObject = camera.stream;
  v.classList.toggle('mirror', local.mirror);
  v.play().catch(() => {});
}

function fitStage() {
  const f = currentFrame();
  if (!f) return;
  const cs = getComputedStyle(stage);
  const availW = stage.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  const availH = stage.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
  if (availW <= 0 || availH <= 0) return;
  const k = Math.min(availW / f.width, availH / f.height);
  const cssW = Math.floor(f.width * k), cssH = Math.floor(f.height * k);
  canvas.style.width = `${cssW}px`;
  canvas.style.height = `${cssH}px`;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const want = (cssW * dpr) / f.width;
  const cap = 1600 / Math.max(f.width, f.height);
  S.scale = Math.max(0.25, Math.min(want, Math.max(cap, 1)));
  const W = Math.round(f.width * S.scale), H = Math.round(f.height * S.scale);
  if (canvas.width !== W || canvas.height !== H) {
    canvas.width = W;
    canvas.height = H;
  }
  S.dirty = true;
}

new ResizeObserver(() => fitStage()).observe(stage);

function stepList() {
  if (S.mode === 'newspaper') {
    const list = [];
    if (framesFor('newspaper').length > 1) list.push(['1', 'เลือกกรอบ']);
    list.push(['2', 'ถ่ายภาพ'], ['n', 'ตรวจรูป'], ['5', 'พิมพ์']);
    return list;
  }
  return [['1', 'เลือกกรอบ'], ['2', 'ถ่ายภาพ'], ['3', 'เลือกรูป'], ['4', 'ตกแต่ง'], ['5', 'พิมพ์']];
}

function renderSteps() {
  const list = stepList();
  const key = list.map(x => x[0]).join(',');
  const ol = $('.steps');
  if (ol.dataset.key === key) return list;
  ol.dataset.key = key;
  ol.replaceChildren(...list.map(([v, label], i) => el('li', { dataset: { step: v } }, el('span', { class: 'n', text: String(i + 1) }), el('span', { class: 't', text: label }))));
  return list;
}

function setView(v) {
  S.view = v;
  body.dataset.view = v;
  body.dataset.mode = S.mode;
  const list = renderSteps();
  const idx = list.findIndex(x => x[0] === v);
  $$('.steps li').forEach((li, i) => {
    li.classList.toggle('done', idx > i);
    li.classList.toggle('current', idx === i);
    if (idx === i) li.setAttribute('aria-current', 'step');
    else li.removeAttribute('aria-current');
  });
  const eb = $(`.view[data-for='${v}'] .eyebrow`);
  if (eb && idx >= 0) eb.textContent = `ขั้นตอนที่ ${idx + 1}`;
  $('#shootVideo').classList.toggle('mono', S.mode === 'newspaper');
  editor.enabled = v === '4';
  $('#stickerTools').hidden = !(v === '4' && editor.selected);
  S.lastInput = Date.now();
  S.dirty = true;
  if (v !== '2') $('#shootVideo').pause();
  if (v !== 'choose') $$('.choose-video').forEach(x => x.pause());
  if (v !== '2' && v !== 'choose') fitStage();
  if (['home', '1', '2'].includes(v)) updateCamStatus();
  else hideStageMsg();
}

let pulse = 0;
function loop(t) {
  requestAnimationFrame(loop);
  const f = currentFrame();
  const overlay = currentOverlay();
  if (!f || !overlay) return;
  if (['home', '1'].includes(S.view)) {
    drawFrameScene(ctx, {
      frame: f,
      overlay,
      scale: S.scale,
      contents: [],
      video: camera.ready ? video : null,
      mirror: local.mirror,
      videoFilter: S.mode === 'newspaper' ? NEWS_FILTER : 'none'
    });
  } else if (S.view === '3') {
    pulse = t / 260;
    const drop = S.drag?.started ? S.drag.target : -1;
    drawFrameScene(ctx, {
      frame: f,
      overlay,
      scale: S.scale,
      contents: S.slotShots,
      labels: true,
      active: drop >= 0 ? drop : S.slotSel,
      pulse,
      dim: S.drag?.started && S.drag.kind === 'slot' ? S.drag.from : -1
    });
  } else if (S.view === 'n' && S.dirty) {
    S.dirty = false;
    drawFrameScene(ctx, { frame: f, overlay, scale: S.scale, contents: S.slotShots.map((shot, i) => S.processed[i] || shot) });
  } else if (S.view === '4' && S.dirty) {
    S.dirty = false;
    drawFrameScene(ctx, { frame: f, overlay, scale: S.scale, contents: S.slotShots.map((shot, i) => S.processed[i] || shot) });
    for (const s of editor.items) drawSticker(ctx, s, S.scale);
    editor.drawUI(ctx, S.scale);
  } else if (S.view === '5' && S.dirty && S.final) {
    S.dirty = false;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(S.final, 0, 0, canvas.width, canvas.height);
  }
}

function renderFrameGrid() {
  const grid = $('#frameGrid');
  $('#step1Title').textContent = S.mode === 'newspaper' ? 'เลือกหน้าหนังสือพิมพ์' : 'เลือกกรอบรูป';
  grid.replaceChildren(...framesFor(S.mode).map(f => {
    const card = el('button', { class: 'frame-card', type: 'button', role: 'radio', 'aria-checked': String(f.id === S.frameId), 'aria-label': `${f.name} ${f.slots.length} รูป`, dataset: { id: f.id } },
      el('span', { class: 'thumb' }, el('img', { src: `/api/frames/${f.id}/thumb.webp`, alt: '', loading: 'lazy' })),
      el('span', { class: 'meta' }, el('span', { text: f.name }), el('span', { class: 'badge', text: `${f.slots.length} รูป` })),
      el('span', { class: 'tick', 'aria-hidden': 'true' }, svgIcon('check'))
    );
    card.addEventListener('click', () => selectFrame(f.id));
    return card;
  }));
}

function svgIcon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const s = document.createElementNS(ns, 'svg');
  s.setAttribute('class', 'i');
  s.setAttribute('aria-hidden', 'true');
  const u = document.createElementNS(ns, 'use');
  u.setAttribute('href', `/icons/sprite.svg#${name}`);
  s.append(u);
  return s;
}

async function selectFrame(id) {
  S.frameId = id;
  $$('#frameGrid .frame-card').forEach(c => c.setAttribute('aria-checked', String(c.dataset.id === id)));
  try {
    await ensureAsset(id);
  } catch (e) {
    toast('โหลดกรอบไม่สำเร็จ', 'error');
  }
  fitStage();
}

async function goMode(mode, opts = {}) {
  unlockAudio();
  S.mode = mode;
  const pool = framesFor(mode);
  if (!pool.length) return toast(mode === 'newspaper' ? 'ยังไม่มีกรอบหนังสือพิมพ์' : 'ยังไม่มีกรอบรูปให้เลือก', 'error');
  resetSession();
  S.startedAt = Date.now();
  if (!pool.some(f => f.id === S.frameId)) S.frameId = pool[0].id;
  if (mode === 'newspaper' && (pool.length === 1 || opts.direct)) {
    try {
      await ensureAsset(S.frameId);
    } catch {
      return toast('โหลดกรอบไม่สำเร็จ', 'error');
    }
    fitStage();
    runShoot({ wait: !!opts.wait });
    return;
  }
  renderFrameGrid();
  setView('1');
  selectFrame(S.frameId);
}

function goStep1() {
  goMode('normal');
}

async function restartMode(wait) {
  const mode = S.mode;
  const frameId = S.frameId;
  resetSession();
  closeDialogs();
  if ((await bootstrap()) === false) return goHome();
  const pool = framesFor(mode);
  if (!pool.length) return goChooser();
  if (pool.some(f => f.id === frameId)) S.frameId = frameId;
  return goMode(mode, { direct: true, wait });
}

function resetTone() {
  const p = S.settings.defaultPreset;
  S.preset = LUT_PRESETS.some(x => x.id === p) ? p : 'none';
  S.adjust = defaultAdjust(S.settings.defaultBeauty);
}

function resetSession() {
  S.run += 1;
  S.lock = false;
  if (S.shoot) S.shoot.abort = true;
  S.shoot = null;
  S.shots = [];
  S.thumbs = [];
  S.assign = [];
  S.slotShots = [];
  S.slotSel = 0;
  S.processed = [];
  S.faces = [];
  S.faceJob++;
  S.retakes = 0;
  S.clip = null;
  S.final = null;
  if (S.finalUrl) URL.revokeObjectURL(S.finalUrl);
  S.finalUrl = '';
  S.session = null;
  S.pendingPrints = 0;
  S.copies = 1;
  editor.reset();
  resetTone();
  $('#countdown').hidden = true;
  setBusy(false);
}

function goHome() {
  resetSession();
  closeDialogs();
  syncHomeCards();
  setView('home');
  bootstrap().then(async () => {
    const pool = framesFor(S.mode);
    if (pool.length && !pool.some(f => f.id === S.frameId)) S.frameId = pool[0].id;
    await ensureAsset(S.frameId).catch(() => {});
    if (S.view === 'home') setView('home');
    S.dirty = true;
  });
}

function closeDialogs() {
  $$('dialog[open]').forEach(d => d.close());
  S.idleOpen = false;
}

function copyCanvas(src, maxLong) {
  const fit = fitShot(src, maxLong);
  const c = document.createElement('canvas');
  c.width = fit.width;
  c.height = fit.height;
  c.getContext('2d').drawImage(fit, 0, 0);
  return c;
}

function shotAspect() {
  const s = S.shots.find(Boolean);
  if (s) return s.width / s.height;
  return video.videoWidth && video.videoHeight ? video.videoWidth / video.videoHeight : 1.5;
}

function renderShotStrip(active = -1) {
  const list = $('#shotList');
  const ar = String(shotAspect());
  list.replaceChildren(...Array.from({ length: S.shootTotal }, (_, i) => {
    const done = Boolean(S.thumbs[i]);
    const li = el('li', { class: `${i === active ? 'active' : ''}${done ? ' done' : ''}`, 'aria-label': `รูปที่ ${i + 1}${done ? ' ถ่ายแล้ว' : ''}` });
    li.style.setProperty('--ar', ar);
    if (done) li.append(copyCanvas(S.thumbs[i], 200));
    else li.append(String(i + 1));
    return li;
  }));
  const act = list.children[Math.max(0, active)];
  if (act && list.scrollWidth > list.clientWidth) list.scrollLeft = act.offsetLeft - list.clientWidth / 2;
}

const TIPS = ['มองที่กล้อง แล้วยิ้มกว้าง ๆ', 'ลองเปลี่ยนท่าในแต่ละรูป', 'ขยับเข้ามาใกล้กันอีกนิด', 'ทำหน้าตลก ๆ ก็ได้นะ', 'ยกมือทำท่ามินิฮาร์ต'];

function countdownStep(state, total) {
  return new Promise(resolve => {
    const bar = $('#shootBar');
    const ring = $('#countRing');
    const num = $('#countNum');
    const lbl = $('#countLabel');
    const C = 339.3;
    const startT = performance.now();
    let lastShown = -1;
    $('#countdown').hidden = false;
    state.skip = false;
    const tick = () => {
      if (state.abort) {
        $('#countdown').hidden = true;
        return resolve(false);
      }
      const elapsed = (performance.now() - startT) / 1000;
      const left = state.skip ? 0 : Math.max(0, total - elapsed);
      const show = Math.ceil(left);
      ring.style.strokeDashoffset = String(C * (1 - left / total));
      bar.style.transform = `scaleX(${(1 - left / total).toFixed(4)})`;
      if (show !== lastShown && show > 0) {
        lastShown = show;
        num.textContent = String(show);
        num.style.animation = 'none';
        void num.offsetWidth;
        num.style.animation = '';
        lbl.textContent = show <= 3 ? 'ยิ้ม!' : 'เตรียมโพส';
        if (show <= 3) beep(show === 1 ? 1180 : 880, 120);
      }
      if (left <= 0) {
        $('#countdown').hidden = true;
        return resolve(true);
      }
      requestAnimationFrame(tick);
    };
    tick();
  });
}

async function waitCamera(state) {
  if (camera.ready) return true;
  $('#shootMsg').hidden = false;
  $('#shootMsgText').textContent = camera.error || 'กำลังรอกล้อง…';
  while (!camera.ready && !state.abort) await sleep(300);
  $('#shootMsg').hidden = true;
  return !state.abort;
}

function totalShots() {
  if (S.mode === 'newspaper') return 1;
  const f = currentFrame();
  const m = Math.max(1, Math.min(3, Number(S.settings.shotMultiplier) || 2));
  return Math.max(1, Math.min(36, f.slots.length * m));
}

function waitTap(state) {
  const gate = $('#shootWait');
  gate.hidden = false;
  return new Promise(resolve => {
    const done = ok => {
      clearInterval(t);
      gate.removeEventListener('click', go);
      $('#btnShootNow').removeEventListener('click', go);
      gate.hidden = true;
      resolve(ok);
    };
    const go = () => {
      unlockAudio();
      S.lastInput = Date.now();
      done(true);
    };
    const t = setInterval(() => {
      if (state.abort || S.shoot !== state) done(false);
    }, 200);
    gate.addEventListener('click', go);
    $('#btnShootNow').addEventListener('click', go);
  });
}

async function runShoot(opts = {}) {
  const f = currentFrame();
  if (!f) return toast('ยังไม่ได้เลือกกรอบ', 'error');
  if (S.shoot) S.shoot.abort = true;
  const total = totalShots();
  S.shootTotal = total;
  S.shots = [];
  S.thumbs = [];
  S.assign = new Array(f.slots.length).fill(-1);
  S.slotShots = new Array(f.slots.length).fill(null);
  S.processed = [];
  S.faces = [];
  S.faceJob++;
  S.slotSel = 0;
  const state = { index: 0, total, abort: false, skip: false, t0: performance.now() };
  S.shoot = state;
  $('#countdown').hidden = true;
  $('#shootBar').style.transform = 'scaleX(0)';
  setView('2');
  attachShootVideo();
  if (opts.wait) {
    state.waiting = true;
    $('#shootCounter').textContent = S.mode === 'newspaper' ? 'หนังสือพิมพ์' : `รูปที่ 1 จาก ${total}`;
    $('#tipText').textContent = 'แตะหน้าจอเพื่อเริ่มถ่าย';
    renderShotStrip(-1);
    if (!(await waitTap(state))) return;
    state.waiting = false;
    state.t0 = performance.now();
  }
  for (let i = 0; i < total; i++) {
    state.index = i;
    const news = S.mode === 'newspaper';
    $('#shootCounter').textContent = news ? `หนังสือพิมพ์ · ถ่ายครั้งที่ ${S.retakes + 1}` : `รูปที่ ${i + 1} จาก ${total}`;
    $('#tipText').textContent = news ? NEWS_TIPS[S.retakes % NEWS_TIPS.length] : TIPS[i % TIPS.length];
    renderShotStrip(i);
    if (!(await waitCamera(state))) return;
    const secs = i === 0 ? Number(S.settings.firstCountdown) || 10 : Number(S.settings.shotCountdown) || 10;
    const stopClip = news && S.settings.enableGif ? startClip(state) : null;
    const ok = await countdownStep(state, secs);
    const clip = stopClip ? stopClip() : null;
    if (!ok || state.abort) return;
    if (clip) S.clip = clip;
    if (!camera.ready) {
      toast('กล้องหลุด กำลังลองใหม่', 'error');
      if (!(await waitCamera(state))) return;
    }
    if (state.abort || S.shoot !== state) return;
    const shot = captureFrame(video, local.mirror, 1920);
    S.shots[i] = shot;
    S.thumbs[i] = copyCanvas(shot, 360);
    shutter();
    const flash = $('#flash');
    flash.classList.remove('on');
    void flash.offsetWidth;
    flash.classList.add('on');
    renderShotStrip(-1);
    await sleep(Math.max(350, (Number(S.settings.reviewSeconds) || 0) * 1000));
    if (state.abort) return;
  }
  if (S.shoot !== state) return;
  S.shoot = null;
  chime();
  if (S.mode === 'newspaper') enterNewsReview();
  else enterArrange();
}

function enterNewsReview() {
  const f = currentFrame();
  f.slots.forEach((_, j) => {
    S.assign[j] = 0;
    S.slotShots[j] = cropForSlot(S.shots[0], f.slots[j]);
  });
  S.preset = 'mono';
  S.adjust = { ...defaultAdjust('off'), lutMix: 100 };
  S.processed = S.slotShots.map((c, i) => fx.process(c, 'mono', S.adjust, [], S.processed[i]));
  $('#newsTake').textContent = `ถ่ายครั้งที่ ${S.retakes + 1}`;
  setView('n');
  S.dirty = true;
}

function enterArrange() {
  setView('3');
  const empty = S.assign.indexOf(-1);
  S.slotSel = empty >= 0 ? empty : Math.min(S.slotSel, S.assign.length - 1);
  renderPicks();
  refreshArrange();
}

function renderPicks() {
  const grid = $('#pickGrid');
  const ar = String(shotAspect());
  grid.replaceChildren(...S.shots.map((shot, i) => {
    const b = el('button', { class: 'pick', type: 'button', dataset: { i } }, copyCanvas(S.thumbs[i] || shot, 360), el('span', { class: 'no', text: `#${i + 1}` }));
    b.style.setProperty('--ar', ar);
    b.style.animationDelay = `${i * 0.04}s`;
    b.addEventListener('pointerdown', e => beginDrag(e, 'shot', i, b));
    b.addEventListener('contextmenu', e => e.preventDefault());
    b.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        tapShot(i);
      }
    });
    return b;
  }));
}

function refreshArrange() {
  const f = currentFrame();
  const filled = S.assign.filter(x => x >= 0).length;
  const need = S.assign.length;
  $$('#pickGrid .pick').forEach(b => {
    const i = Number(b.dataset.i);
    const slot = S.assign.indexOf(i);
    b.classList.toggle('used', slot >= 0);
    b.setAttribute('aria-pressed', String(slot >= 0));
    b.setAttribute('aria-label', slot >= 0 ? `รูปที่ ${i + 1} อยู่ในช่อง ${slot + 1} แตะเพื่อเอาออก` : `รูปที่ ${i + 1} แตะเพื่อใส่ช่อง ${S.slotSel + 1}`);
    b.querySelector('.slot-no')?.remove();
    if (slot >= 0) b.append(el('span', { class: 'slot-no', text: String(slot + 1) }));
  });
  $('#slotChips').replaceChildren(...f.slots.map((_, j) => {
    const c = el('button', { class: `slot-chip${S.assign[j] >= 0 ? ' filled' : ''}`, type: 'button', 'aria-pressed': String(j === S.slotSel) },
      el('span', { class: 'n', text: String(j + 1) }), S.assign[j] >= 0 ? `รูป #${S.assign[j] + 1}` : 'ว่าง');
    c.addEventListener('click', () => tapSlot(j));
    return c;
  }));
  $('#arrangeInfo').textContent = filled < need ? `เลือกอีก ${need - filled} รูป · ตอนนี้กำลังเลือกให้ช่อง ${S.slotSel + 1}` : 'ครบทุกช่องแล้ว ลากสลับช่องได้ตามใจ';
  $('#next3').disabled = filled < need;
  S.dirty = true;
}

function setAssign(slot, shotIdx) {
  const f = currentFrame();
  S.faces[slot] = undefined;
  S.assign[slot] = shotIdx;
  S.slotShots[slot] = shotIdx >= 0 ? cropForSlot(S.shots[shotIdx], f.slots[slot]) : null;
  S.processed[slot] = null;
}

function nextEmpty(from) {
  const n = S.assign.length;
  for (let k = 1; k <= n; k++) {
    const j = (from + k) % n;
    if (S.assign[j] < 0) return j;
  }
  return from;
}

function placeShot(shotIdx, slot) {
  const from = S.assign.indexOf(shotIdx);
  if (from === slot) return;
  const prev = S.assign[slot];
  if (from >= 0) setAssign(from, prev);
  setAssign(slot, shotIdx);
  S.slotSel = nextEmpty(slot);
  refreshArrange();
}

function tapShot(i) {
  const at = S.assign.indexOf(i);
  if (at >= 0) {
    setAssign(at, -1);
    S.slotSel = at;
    refreshArrange();
    return;
  }
  placeShot(i, S.slotSel);
}

function tapSlot(j) {
  if (S.slotSel === j && S.assign[j] >= 0) setAssign(j, -1);
  S.slotSel = j;
  refreshArrange();
}

function swapSlots(a, b) {
  const x = S.assign[a], y = S.assign[b];
  setAssign(a, y);
  setAssign(b, x);
  S.slotSel = b;
  refreshArrange();
}

function slotAt(clientX, clientY) {
  const f = currentFrame();
  const r = canvas.getBoundingClientRect();
  if (!f || clientX < r.left || clientX > r.right || clientY < r.top || clientY > r.bottom) return -1;
  const x = ((clientX - r.left) / r.width) * f.width;
  const y = ((clientY - r.top) / r.height) * f.height;
  return f.slots.findIndex(s => x >= s.x && x <= s.x + s.w && y >= s.y && y <= s.y + s.h);
}

function beginDrag(e, kind, value, sourceEl) {
  if (S.view !== '3' || S.drag || (e.button !== undefined && e.button !== 0)) return;
  const touch = e.pointerType === 'touch';
  if (!touch) e.preventDefault();
  const d = { kind, value, from: kind === 'slot' ? value : -1, x: e.clientX, y: e.clientY, started: false, dead: false, armed: !touch || kind === 'slot', target: -1, ghost: null, id: e.pointerId, timer: 0 };
  if (!d.armed) {
    d.timer = setTimeout(() => {
      d.armed = true;
      sourceEl.classList.add('lifting');
    }, 220);
  }
  S.drag = d;
  const move = ev => {
    if (ev.pointerId !== d.id || d.dead) return;
    const dx = ev.clientX - d.x, dy = ev.clientY - d.y;
    if (!d.started && Math.hypot(dx, dy) > 10) {
      if (!d.armed && Math.abs(dx) < Math.abs(dy) * 1.2) {
        d.dead = true;
        clearTimeout(d.timer);
        return;
      }
      const src = kind === 'shot' ? S.thumbs[value] || S.shots[value] : S.slotShots[value];
      if (!src) return;
      d.started = true;
      const w = Math.min(180, Math.max(110, window.innerWidth * 0.1));
      const ghost = el('div', { class: 'drag-ghost', 'aria-hidden': 'true' }, copyCanvas(src, 360));
      ghost.style.width = `${w}px`;
      ghost.style.height = `${w * (src.height / src.width)}px`;
      document.body.append(ghost);
      d.ghost = ghost;
      d.w = w;
      d.h = w * (src.height / src.width);
    }
    if (d.started) {
      d.ghost.style.transform = `translate(${ev.clientX - d.w / 2}px, ${ev.clientY - d.h / 2}px) rotate(-3deg) scale(1.04)`;
      d.target = slotAt(ev.clientX, ev.clientY);
    }
  };
  const block = ev => {
    if (d.started || (d.armed && !d.dead)) ev.preventDefault();
  };
  const up = ev => {
    if (ev.pointerId !== d.id) return;
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', up);
    window.removeEventListener('touchmove', block);
    clearTimeout(d.timer);
    sourceEl.classList.remove('lifting');
    d.ghost?.remove();
    S.drag = null;
    if (d.dead) return;
    if (!d.started) {
      if (ev.type === 'pointerup') kind === 'shot' ? tapShot(value) : tapSlot(value);
      return;
    }
    const target = slotAt(ev.clientX, ev.clientY);
    if (kind === 'shot') {
      if (target >= 0) placeShot(value, target);
    } else if (target >= 0 && target !== value) swapSlots(value, target);
    else if (target < 0) {
      setAssign(value, -1);
      S.slotSel = value;
      refreshArrange();
    }
    S.dirty = true;
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', up);
  window.addEventListener('touchmove', block, { passive: false });
}

function autoFill() {
  const n = S.assign.length;
  const used = new Set(S.assign.filter(x => x >= 0));
  const free = S.shots.map((_, i) => i).filter(i => !used.has(i));
  const empties = S.assign.map((v, i) => (v < 0 ? i : -1)).filter(i => i >= 0);
  if (!empties.length) return;
  const step = free.length / empties.length;
  empties.forEach((slot, k) => {
    const pick = free[Math.min(free.length - 1, Math.floor(k * step))];
    if (pick !== undefined) setAssign(slot, pick);
  });
  S.slotSel = nextEmpty(n - 1);
  refreshArrange();
}

async function processAll() {
  const job = ++S.toneJob;
  const a = { ...S.adjust };
  const beauty = S.mode !== 'newspaper' && beautyOn(a);
  for (let i = 0; i < S.slotShots.length; i++) {
    if (!S.slotShots[i]) continue;
    const faces = beauty ? S.faces[i] || [] : [];
    const out = fx.process(S.slotShots[i], S.preset, a, faces, S.processed[i] || undefined);
    if (job !== S.toneJob) return;
    S.processed[i] = out;
    S.dirty = true;
    await new Promise(r => requestAnimationFrame(r));
  }
}

let toneScheduled = false;
function scheduleTone() {
  if (toneScheduled) return;
  toneScheduled = true;
  requestAnimationFrame(async () => {
    toneScheduled = false;
    if (beautyOn(S.adjust)) await ensureFaces();
    await processAll();
  });
}

function beautyMsg(text, warn = false) {
  const el2 = $('#beautyStatus');
  el2.textContent = text;
  el2.classList.toggle('warn', warn);
}

async function ensureFaces() {
  const need = S.slotShots.map((c, i) => (c && S.faces[i] === undefined ? i : -1)).filter(i => i >= 0);
  if (!need.length) return updateBeautyStatus();
  const job = S.faceJob;
  beautyMsg(faceState.status === 'ready' ? 'กำลังหาใบหน้าในรูป…' : 'กำลังเตรียมระบบหน้าใส…');
  for (const i of need) {
    const found = await detectFaces(S.slotShots[i], S.models);
    if (job !== S.faceJob) return;
    if (found === null) {
      for (const j of need) S.faces[j] = [];
      break;
    }
    S.faces[i] = found;
  }
  updateBeautyStatus();
}

function updateBeautyStatus() {
  if (faceState.status === 'missing') return beautyMsg('ยังไม่มีโมเดลหน้าใส ต่อเน็ตแล้วเปิดโปรแกรมใหม่ 1 ครั้ง', true);
  if (faceState.status === 'error') return beautyMsg('ระบบหน้าใสใช้ไม่ได้ในเครื่องนี้', true);
  if (!fx.ok) return beautyMsg(`ฟิลเตอร์ใช้ไม่ได้: ${fx.error}`, true);
  const n = S.faces.reduce((t, f) => t + (f ? f.length : 0), 0);
  const checked = S.faces.filter(f => f !== undefined).length;
  if (!checked) return beautyMsg('เลือกระดับด้านบน หรือปรับเองด้านล่าง');
  beautyMsg(n ? `เจอใบหน้า ${n} หน้า ในรูปทั้งหมด` : 'ไม่พบใบหน้าในรูป ลองถ่ายให้เห็นหน้าชัดขึ้น', !n);
}

async function enterEdit() {
  if (S.lock || S.view !== '3') return;
  if (S.assign.some(x => x < 0)) return toast('ยังเลือกรูปไม่ครบทุกช่อง', 'error');
  const run = S.run;
  S.lock = true;
  setView('4');
  setBusy(true, 'กำลังเตรียมรูป…');
  await sleep(30);
  if (!fx.ok) toast(`ฟิลเตอร์ใช้ไม่ได้: ${fx.error}`, 'error');
  if (beautyOn(S.adjust)) await ensureFaces();
  await processAll();
  S.lock = false;
  if (run !== S.run) return;
  setBusy(false);
  renderPresets();
  renderSliders();
  renderBeauty();
  renderStickers();
  S.dirty = true;
}

const swatchLuts = new Map();
function renderPresets() {
  const list = $('#presetList');
  list.replaceChildren(...LUT_PRESETS.map(p => {
    const c = el('canvas', { width: 120, height: 60, 'aria-hidden': 'true' });
    let lut = swatchLuts.get(p.id);
    if (!lut) {
      lut = buildLut(LUT_FNS.find(x => x.id === p.id).fn, 9);
      swatchLuts.set(p.id, lut);
    }
    drawSwatch(c, lut);
    const b = el('button', { class: 'lut-card', type: 'button', role: 'radio', 'aria-checked': String(S.preset === p.id), dataset: { id: p.id } }, c, el('span', { text: p.name }));
    b.addEventListener('click', () => {
      S.preset = p.id;
      $$('.lut-card', list).forEach(x => x.setAttribute('aria-checked', String(x.dataset.id === p.id)));
      syncSliders();
      scheduleTone();
      S.lastInput = Date.now();
    });
    return b;
  }));
}

function sliderRow(s, onInput) {
  const id = `sl-${s.key}`;
  const out = el('output', { for: id, text: String(S.adjust[s.key] ?? 0) });
  const input = el('input', { type: 'range', id, min: s.min, max: s.max, step: 1, value: S.adjust[s.key] ?? 0, dataset: { key: s.key } });
  setFill(input);
  input.addEventListener('input', () => {
    S.adjust[s.key] = Number(input.value);
    out.textContent = input.value;
    setFill(input);
    onInput?.();
    scheduleTone();
  });
  input.addEventListener('dblclick', () => {
    input.value = s.key === 'lutMix' ? 100 : 0;
    input.dispatchEvent(new Event('input'));
  });
  return el('label', { class: 'range' }, el('span', { class: 'range-head' }, el('span', { text: s.label }), out), input);
}

function renderSliders() {
  $('#sliders').replaceChildren(...TONE_SLIDERS.map(s => sliderRow(s)));
  syncSliders();
}

function renderBeauty() {
  $('#beautySliders').replaceChildren(...BEAUTY_SLIDERS.map(s => sliderRow(s, syncBeautyLevel)));
  syncBeautyLevel();
  updateBeautyStatus();
}

function syncBeautyLevel() {
  let level = '';
  for (const [k, v] of Object.entries(BEAUTY_LEVELS)) {
    if (BEAUTY_SLIDERS.every(s => (S.adjust[s.key] || 0) === v[s.key])) level = k;
  }
  $$('#beautyLevels button').forEach(b => b.setAttribute('aria-checked', String(b.dataset.level === level)));
}

function syncSliders() {
  $$('#sliders input[type=range], #beautySliders input[type=range]').forEach(input => {
    input.value = S.adjust[input.dataset.key] ?? 0;
    setFill(input);
    input.closest('.range').querySelector('output').textContent = input.value;
  });
  $('#sl-lutMix')?.closest('.range')?.classList.toggle('off', S.preset === 'none');
  syncBeautyLevel();
}

function renderStickers() {
  const grid = $('#stickerGrid');
  if (!S.stickers.length) {
    grid.replaceChildren(el('p', { class: 'muted small', text: 'ยังไม่มีสติกเกอร์ ใส่ไฟล์ในโฟลเดอร์ sticker' }));
    return;
  }
  grid.replaceChildren(...S.stickers.map(s => {
    const b = el('button', { class: 'sticker-btn', type: 'button', 'aria-label': `เพิ่มสติกเกอร์ ${s.name}` }, el('img', { src: `/api/stickers/${s.id}/thumb.webp`, alt: '', loading: 'lazy' }));
    b.addEventListener('click', async () => {
      try {
        const img = await stickerImg(s.id);
        editor.add(img, s.id);
        canvas.focus({ preventScroll: true });
      } catch {
        toast('โหลดสติกเกอร์ไม่สำเร็จ', 'error');
      }
    });
    return b;
  }));
}

function selectTab(name) {
  for (const t of ['tone', 'beauty', 'sticker']) {
    $(`#tab-${t}`).setAttribute('aria-selected', String(t === name));
    $(`#pane-${t}`).hidden = t !== name;
  }
}

async function enterOutput() {
  if (S.lock || (S.view !== '4' && S.view !== 'n')) return;
  if (!S.slotShots.length || S.slotShots.some(s => !s)) return toast('ยังเลือกรูปไม่ครบทุกช่อง', 'error');
  const run = S.run;
  S.lock = true;
  editor.selected = null;
  $('#stickerTools').hidden = true;
  setBusy(true, 'กำลังสร้างรูปความละเอียดสูง…');
  try {
    await processAll();
    if (run !== S.run) return;
    const f = currentFrame();
    S.final = renderFinal({ frame: f, overlay: currentOverlay(), shots: S.slotShots.map((s, i) => S.processed[i] || s), stickers: editor.items, scale: outputScale(f) });
  } catch {
    S.lock = false;
    setBusy(false);
    return toast('สร้างรูปไม่สำเร็จ ลองกดอีกครั้ง', 'error');
  }
  setView('5');
  setBusy(false);
  $('#copies').textContent = String(S.copies);
  $('#printCard').hidden = !S.settings.enablePrint;
  $('#qrCard').hidden = true;
  $('#qrImg').removeAttribute('src');
  $('#qrHint').textContent = '';
  $('#printStatus').textContent = '';
  const status = $('#saveStatus');
  status.className = 'save-status';
  status.querySelector('p').textContent = 'กำลังบันทึกรูป…';
  const photoBlob = await canvasToBlob(S.final, 'image/jpeg', 0.93);
  S.lock = false;
  if (run !== S.run) return;
  S.finalUrl = URL.createObjectURL(photoBlob);
  upload(photoBlob, run);
}

async function waitDrive(res, run) {
  const card = $('#qrCard');
  const hint = $('#qrHint');
  card.hidden = false;
  card.classList.add('wait');
  $('#qrImg').removeAttribute('src');
  $('#qrExpire').hidden = true;
  hint.textContent = 'กำลังอัปรูปขึ้น Google Drive…';
  const started = Date.now();
  let fallbackShown = false;
  while (run === S.run) {
    let st = null;
    try {
      st = await api(`/api/sessions/${res.id}/share`);
    } catch {}
    if (run !== S.run) return;
    if (st?.qr) {
      card.classList.remove('wait');
      $('#qrImg').src = `${st.qr}&t=${Date.now()}`;
      hint.textContent = st.gif ? 'สแกนเปิดรูปและ GIF ใน Google Drive' : 'สแกนเปิดรูปใน Google Drive แล้วกดดาวน์โหลด';
      $('#qrExpire').hidden = false;
      $('#qrExpire').textContent = 'เก็บไว้ใน Google Drive';
      return;
    }
    const late = Date.now() - started > 45000 || (st && st.drive === 'error' && st.tries >= 2);
    if (late && !fallbackShown) {
      fallbackShown = true;
      if (st?.fallbackQr) {
        card.classList.remove('wait');
        $('#qrImg').src = `${st.fallbackQr}&t=${Date.now()}`;
        hint.textContent = 'อินเทอร์เน็ตช้า ใช้ลิงก์สำรองนี้ไปก่อน รูปจะขึ้น Google Drive ให้ภายหลัง';
      } else {
        hint.textContent = 'ยังอัปขึ้น Google Drive ไม่ได้ (เช็กอินเทอร์เน็ต) ระบบจะลองใหม่เอง รอสักครู่หรือแจ้งเจ้าหน้าที่';
      }
    }
    await sleep(fallbackShown ? 4000 : 1500);
  }
}

const CLIP_SECONDS = 3;
const CLIP_FPS = 8;

function startClip(state) {
  const frames = [];
  const t = setInterval(() => {
    if (state.abort || !camera.ready || !video.videoWidth) return;
    const now = performance.now();
    frames.push({ t: now, c: captureFrame(video, local.mirror, 640) });
    while (frames.length && now - frames[0].t > CLIP_SECONDS * 1000) frames.shift();
  }, 1000 / CLIP_FPS);
  return () => {
    clearInterval(t);
    return frames.map(f => f.c);
  };
}

async function newsGif(clip, still) {
  const f = currentFrame();
  const overlay = currentOverlay();
  if (!f || !clip.length) return null;
  const scale = Math.min(1, 760 / Math.max(f.width, f.height));
  const adj = { ...defaultAdjust('off'), lutMix: 100 };
  const page = src => renderFinal({ frame: f, overlay, shots: f.slots.map(sl => fx.process(cropForSlot(src, sl, 700), 'mono', adj, [])), stickers: [], scale });
  const pages = [];
  for (const c of clip) {
    pages.push(page(c));
    await sleep(0);
  }
  pages.push(page(still));
  const delays = pages.map((_, i) => (i === pages.length - 1 ? 2200 : Math.round(1000 / CLIP_FPS)));
  return makeGif(pages, { maxSide: 760, bounce: false, delays });
}

async function upload(photoBlob, run) {
  const status = $('#saveStatus');
  const shots = S.shots.slice();
  const meta = {
    mode: S.mode,
    frameId: S.frameId,
    preset: S.preset,
    adjust: { ...S.adjust },
    stickers: editor.items.length,
    stickerIds: editor.items.map(i => i.id),
    startedAt: S.startedAt,
    retakes: S.retakes,
    assign: S.assign.slice()
  };
  const live = () => run === S.run;
  try {
    const fd = new FormData();
    fd.append('meta', JSON.stringify(meta));
    fd.append('photo', photoBlob, 'photo.jpg');
    if (S.settings.enableGif && S.mode === 'newspaper' && S.clip?.length && shots[0]) {
      if (live()) status.querySelector('p').textContent = 'กำลังสร้าง GIF…';
      const gif = await newsGif(S.clip, shots[0]).catch(() => null);
      if (gif) fd.append('gif', gif, 'anim.gif');
    } else if (S.settings.enableGif && shots.length > 1) {
      if (live()) status.querySelector('p').textContent = 'กำลังสร้าง GIF…';
      const toneOnly = { ...meta.adjust, smooth: 0, white: 0, rosy: 0, lip: 0, eye: 0, slim: 0 };
      const frames = shots.map(s => fx.process(fitShot(s, 560), meta.preset, toneOnly, []));
      const gif = await makeGif(frames, { label: S.settings.eventName });
      if (gif) fd.append('gif', gif, 'anim.gif');
    }
    for (const s of shots) fd.append('shots', await canvasToBlob(s, 'image/jpeg', 0.9), 'shot.jpg');
    if (live()) status.querySelector('p').textContent = 'กำลังบันทึกรูป…';
    const res = await api('/api/sessions', { method: 'POST', body: fd });
    if (!live()) return;
    S.session = res;
    status.classList.add('done');
    status.querySelector('p').textContent = 'บันทึกรูปเรียบร้อย';
    if (res.drive && S.settings.enableQr) waitDrive(res, run);
    else if (res.qr && S.settings.enableQr) {
      $('#qrCard').classList.remove('wait');
      $('#qrHint').textContent = res.gif ? 'เปิดกล้องมือถือแล้วสแกน ได้ทั้งรูปและ GIF' : 'เปิดกล้องมือถือแล้วสแกน รับรูปได้ทันที';
      $('#qrImg').src = res.qr;
      $('#qrExpire').hidden = false;
      $('#qrExpire').textContent = `ใช้ได้ถึง ${fmtDate(res.expiresAt)}`;
      $('#qrCard').hidden = false;
    }
    if (S.pendingPrints) {
      await api(`/api/sessions/${res.id}/print`, { method: 'POST', body: { copies: S.pendingPrints } }).catch(() => {});
      S.pendingPrints = 0;
    }
  } catch (err) {
    if (!live()) return;
    status.classList.add('error');
    status.querySelector('p').textContent = `บันทึกไม่สำเร็จ: ${err.message}`;
    const retry = el('button', { class: 'btn sm dark', type: 'button', text: 'ลองใหม่' });
    retry.addEventListener('click', () => {
      retry.remove();
      status.className = 'save-status';
      upload(photoBlob, run);
    });
    status.append(retry);
  }
}

function paperSpec() {
  return (S.mode === 'newspaper' && S.settings.paperNews) || S.settings.paper || { w: '4in', h: '6in' };
}

function applyPageSize() {
  const p = paperSpec();
  const root = $('#printRoot');
  root.style.setProperty('--paper-w', p.w);
  root.style.setProperty('--paper-h', p.h);
  const old = $('#printCss');
  const href = `/print.css?mode=${S.mode === 'newspaper' ? 'newspaper' : 'normal'}&t=${Date.now()}`;
  return new Promise(resolve => {
    const link = el('link', { rel: 'stylesheet', media: 'print', id: 'printCss', href });
    const done = () => {
      old?.remove();
      resolve();
    };
    link.onload = done;
    link.onerror = done;
    setTimeout(done, 1500);
    (old || document.head.lastChild).after(link);
    if (old) old.id = '';
  });
}

function paperInches() {
  const p = paperSpec();
  const toIn = v => (v.endsWith('mm') ? parseFloat(v) / 25.4 : parseFloat(v));
  return { w: toIn(p.w), h: toIn(p.h) };
}

function rotated(src) {
  const c = document.createElement('canvas');
  c.width = src.height;
  c.height = src.width;
  const x = c.getContext('2d');
  x.translate(c.width, 0);
  x.rotate(Math.PI / 2);
  x.drawImage(src, 0, 0);
  return c;
}

async function printCanvas(src, copies) {
  const paper = paperInches();
  const paperPortrait = paper.h >= paper.w;
  const imgPortrait = src.height >= src.width;
  const aspect = src.width / src.height;
  const two = S.settings.stripTwoUp && paperPortrait && aspect <= 0.5 && paper.w / paper.h > 0.55;
  const finalSrc = !two && paperPortrait !== imgPortrait ? rotated(src) : src;
  const blob = await canvasToBlob(finalSrc, 'image/jpeg', 0.95);
  const url = URL.createObjectURL(blob);
  const root = $('#printRoot');
  await applyPageSize();
  const pages = [];
  for (let i = 0; i < copies; i++) {
    const page = el('div', { class: `print-page${two ? ' two' : ''}` }, el('img', { src: url, alt: '' }));
    if (two) page.append(el('img', { src: url, alt: '' }));
    pages.push(page);
  }
  root.replaceChildren(...pages);
  await Promise.all($$('img', root).map(i => (i.complete ? null : new Promise(r => { i.onload = r; i.onerror = r; }))));
  await sleep(60);
  window.print();
  setTimeout(() => {
    root.replaceChildren();
    URL.revokeObjectURL(url);
  }, 4000);
}

async function doPrint() {
  if (!S.final) return;
  const btn = $('#btnPrint');
  btn.disabled = true;
  $('#printStatus').textContent = 'กำลังส่งไปที่เครื่องพิมพ์…';
  try {
    await printCanvas(S.final, S.copies);
    if (S.session) await api(`/api/sessions/${S.session.id}/print`, { method: 'POST', body: { copies: S.copies } }).catch(() => {});
    else S.pendingPrints += S.copies;
    $('#printStatus').textContent = `ส่งพิมพ์ ${S.copies} แผ่นแล้ว รอรับรูปที่เครื่องพิมพ์ได้เลย`;
    toast('ส่งงานพิมพ์แล้ว');
  } catch (err) {
    $('#printStatus').textContent = 'พิมพ์ไม่สำเร็จ ลองอีกครั้ง';
  } finally {
    setTimeout(() => { btn.disabled = false; }, 2500);
  }
  S.lastInput = Date.now();
}

function confirmBox(text, yes = 'ใช่') {
  return new Promise(resolve => {
    const d = $('#confirmDialog');
    $('#confirmText').textContent = text;
    $('#confirmYes').textContent = yes;
    d.returnValue = '';
    d.addEventListener('close', () => resolve(d.returnValue === 'yes'), { once: true });
    d.showModal();
  });
}

let unlockToken = '';
async function openSettings() {
  try {
    if (S.settings.pinSet) {
      const pin = await askPin();
      if (pin === null) return;
      const r = await api('/api/kiosk/unlock', { method: 'POST', body: { pin } });
      unlockToken = r.unlock;
    } else {
      const r = await api('/api/kiosk/unlock', { method: 'POST', body: {} });
      unlockToken = r.unlock;
    }
  } catch (err) {
    toast(err.message, 'error');
    return;
  }
  await fillCameraList();
  $('#resSelect').value = camera.res;
  $('#optMirror').checked = local.mirror;
  $('#optSound').checked = local.sound;
  $('#settingsDialog').showModal();
}

function askPin() {
  return new Promise(resolve => {
    const d = $('#pinDialog');
    const input = $('#pinInput');
    input.value = '';
    $('#pinError').textContent = '';
    d.returnValue = '';
    d.addEventListener('close', () => resolve(d.returnValue === 'ok' ? input.value : null), { once: true });
    d.showModal();
    input.focus();
  });
}

async function fillCameraList() {
  const sel = $('#camSelect');
  const list = await camera.devices();
  sel.replaceChildren(el('option', { value: '', text: 'อัตโนมัติ (ตัวแรกที่พบ)' }), ...list.map(d => el('option', { value: d.id, text: d.label })));
  sel.value = list.some(d => d.id === camera.deviceId) ? camera.deviceId : '';
  const info = camera.info();
  $('#camInfo').textContent = camera.ready ? `${info.label || 'กล้อง'} · ${info.width}×${info.height}` : camera.error || '';
}

function bindLongPress() {
  for (const brand of [$('#brand'), $('#chooseHead')]) {
    let timer = null;
    const cancel = () => {
      clearTimeout(timer);
      brand.classList.remove('holding');
    };
    brand.addEventListener('pointerdown', () => {
      brand.classList.add('holding');
      timer = setTimeout(() => {
        cancel();
        openSettings();
      }, 2000);
    });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach(ev => brand.addEventListener(ev, cancel));
    brand.addEventListener('contextmenu', e => e.preventDefault());
  }
  window.addEventListener('keydown', e => {
    if (e.ctrlKey && e.shiftKey && (e.key === 'S' || e.key === 's')) {
      e.preventDefault();
      openSettings();
    }
  });
}

function idleWatch() {
  setInterval(() => {
    const limit = (Number(S.settings.idleSeconds) || 90) * 1000;
    const idle = Date.now() - S.lastInput;
    if (S.view === '5') {
      const left = Math.ceil((limit - idle) / 1000);
      $('#autoReset').textContent = left > 0 && left <= 30 ? `เริ่มใหม่อัตโนมัติใน ${left} วินาที` : '';
    }
    if (!['1', '3', '4', 'n', '5'].includes(S.view) || S.busy || S.idleOpen || S.drag || $('#settingsDialog').open || $('#pinDialog').open) return;
    if (idle < limit) return;
    if (S.view === '5') return restartMode(true);
    showIdle();
  }, 1000);
}

function showIdle() {
  const d = $('#idleDialog');
  S.idleOpen = true;
  let n = 10;
  $('#idleCount').textContent = String(n);
  d.showModal();
  const t = setInterval(() => {
    n--;
    $('#idleCount').textContent = String(n);
    if (n <= 0) {
      clearInterval(t);
      restartMode(true);
    }
  }, 1000);
  d.addEventListener('close', () => {
    clearInterval(t);
    S.idleOpen = false;
    S.lastInput = Date.now();
  }, { once: true });
}

function bind() {
  ['pointerdown', 'keydown', 'wheel'].forEach(ev => window.addEventListener(ev, () => { S.lastInput = Date.now(); }, { passive: true }));
  $('#btnStart').addEventListener('click', goStep1);
  $('#btnNews').addEventListener('click', () => goMode('newspaper'));
  $('#btnNewsRetake').addEventListener('click', () => {
    if (S.view !== 'n') return;
    S.retakes += 1;
    runShoot();
  });
  $('#btnNewsUse').addEventListener('click', enterOutput);
  canvas.addEventListener('click', () => { if (S.view === 'home') goMode(S.mode); });
  $('#btnHome').addEventListener('click', async () => {
    if (S.view === 'home') return goChooser();
    if (S.shots.length && S.view !== '5' && !(await confirmBox('รูปที่ถ่ายไว้จะหายไป ต้องการกลับหน้าแรกไหม?', 'กลับหน้าแรก'))) return;
    goChooser();
  });
  $('#btnChangeMode').addEventListener('click', goChooser);
  $('#chooseNormal').addEventListener('click', () => goMode('normal'));
  $('#chooseNews').addEventListener('click', () => goMode('newspaper'));
  $('#back1').addEventListener('click', goChooser);
  $('#next1').addEventListener('click', async () => {
    if (S.lock || S.view !== '1') return;
    S.lock = true;
    try {
      await ensureAsset(S.frameId);
    } catch {
      S.lock = false;
      return toast('โหลดกรอบไม่สำเร็จ ลองเลือกกรอบใหม่', 'error');
    }
    S.lock = false;
    if (S.view === '1') runShoot();
  });
  $('#btnShootNow').addEventListener('click', () => {
    if (S.shoot && !S.shoot.waiting && performance.now() - S.shoot.t0 > 900) S.shoot.skip = true;
  });
  $('#btnCancelShoot').addEventListener('click', () => {
    const st = S.shoot;
    if (!st) return;
    st.abort = true;
    S.shoot = null;
    $('#countdown').hidden = true;
    S.shots = [];
    S.thumbs = [];
    if (S.mode === 'newspaper' && framesFor('newspaper').length <= 1) return goChooser();
    renderFrameGrid();
    setView('1');
  });
  window.addEventListener('keydown', e => {
    if (S.view !== '2' || !S.shoot || performance.now() - S.shoot.t0 < 900) return;
    if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      S.shoot.skip = true;
    }
  });
  canvas.addEventListener('pointerdown', e => {
    if (S.view !== '3') return;
    const j = slotAt(e.clientX, e.clientY);
    if (j < 0) return;
    beginDrag(e, 'slot', j, canvas);
  });
  $('#btnAutoFill').addEventListener('click', autoFill);
  $('#btnClearSlots').addEventListener('click', () => {
    S.assign.forEach((_, j) => setAssign(j, -1));
    S.slotSel = 0;
    refreshArrange();
  });
  $('#btnReshoot').addEventListener('click', async () => {
    if (!(await confirmBox('รูปที่ถ่ายไว้ทั้งหมดจะหายไป ต้องการถ่ายใหม่ไหม?', 'ถ่ายใหม่')) || S.view !== '3') return;
    S.retakes += 1;
    runShoot();
  });
  $('#next3').addEventListener('click', enterEdit);
  $('#back4').addEventListener('click', () => {
    editor.selected = null;
    enterArrange();
  });
  $('#next4').addEventListener('click', enterOutput);
  for (const t of ['tone', 'beauty', 'sticker']) $(`#tab-${t}`).addEventListener('click', () => selectTab(t));
  $$('#beautyLevels button').forEach(b => b.addEventListener('click', () => {
    Object.assign(S.adjust, BEAUTY_LEVELS[b.dataset.level]);
    syncSliders();
    scheduleTone();
  }));
  $('.tabs').addEventListener('keydown', e => {
    const order = ['tone', 'beauty', 'sticker'];
    const cur = order.findIndex(t => $(`#tab-${t}`).getAttribute('aria-selected') === 'true');
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      const next = order[(cur + (e.key === 'ArrowRight' ? 1 : order.length - 1)) % order.length];
      selectTab(next);
      $(`#tab-${next}`).focus();
    }
  });
  $('#btnResetTone').addEventListener('click', () => {
    const keep = Object.fromEntries(BEAUTY_SLIDERS.map(x => [x.key, S.adjust[x.key]]));
    resetTone();
    Object.assign(S.adjust, keep);
    renderPresets();
    syncSliders();
    scheduleTone();
  });
  $('#btnClearStickers').addEventListener('click', () => editor.reset());
  editor.addEventListener('change', () => { S.dirty = true; });
  editor.addEventListener('select', () => { $('#stickerTools').hidden = !(S.view === '4' && editor.selected); });
  $('#stickerTools').addEventListener('click', e => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'del') editor.remove();
    if (act === 'dup') editor.duplicate();
    if (act === 'flip') editor.flip();
    if (act === 'front') editor.toFront();
  });
  $('#copyMinus').addEventListener('click', () => {
    S.copies = Math.max(1, S.copies - 1);
    $('#copies').textContent = String(S.copies);
  });
  $('#copyPlus').addEventListener('click', () => {
    S.copies = Math.min(Number(S.settings.maxCopies) || 3, S.copies + 1);
    $('#copies').textContent = String(S.copies);
  });
  $('#btnPrint').addEventListener('click', doPrint);
  $('#btnRestart').addEventListener('click', () => restartMode(false));
  $('#btnRetryCam').addEventListener('click', async () => {
    hideStageMsg();
    if (!S.frames.length) await bootstrap();
    camera.start();
  });
  $('#idleStay').addEventListener('click', () => $('#idleDialog').close());
  $('#idleHome').addEventListener('click', () => restartMode(true));
  $('#btnCloseSettings').addEventListener('click', () => $('#settingsDialog').close());
  $('#camSelect').addEventListener('change', e => camera.setDevice(e.target.value).then(fillCameraList));
  $('#resSelect').addEventListener('change', e => camera.setResolution(e.target.value).then(fillCameraList));
  $('#optMirror').addEventListener('change', e => {
    local.mirror = e.target.checked;
    $('#shootVideo').classList.toggle('mirror', local.mirror);
    $$('.choose-video').forEach(v => v.classList.toggle('mirror', local.mirror));
  });
  $('#optSound').addEventListener('change', e => {
    local.sound = e.target.checked;
    setSound(local.sound);
  });
  $('#btnFullscreen').addEventListener('click', () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen?.().catch(() => toast('เปิดเต็มจอไม่ได้', 'error'));
  });
  $('#btnReloadAssets').addEventListener('click', async () => {
    await bootstrap();
    toast(`โหลดกรอบ ${S.frames.length} แบบ, สติกเกอร์ ${S.stickers.length} ชิ้น`);
  });
  $('#btnTestPrint').addEventListener('click', async () => {
    $('#settingsDialog').close();
    const c = document.createElement('canvas');
    c.width = canvas.width;
    c.height = canvas.height;
    c.getContext('2d').drawImage(canvas, 0, 0);
    await printCanvas(c, 1);
  });
  camera.addEventListener('change', updateCamStatus);
  camera.addEventListener('devices', () => { if ($('#settingsDialog').open) fillCameraList(); });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && !camera.ready) camera.start();
  });
  window.addEventListener('beforeprint', () => { S.lastInput = Date.now(); });
}

async function init() {
  bind();
  bindLongPress();
  idleWatch();
  setView('home');
  requestAnimationFrame(loop);
  const ok = await bootstrap();
  if (ok && newsAvailable()) setView('choose');
  updateCamStatus();
  await camera.start();
  if (ok) updateCamStatus();
}

init();
