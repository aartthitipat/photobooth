import { $, $$, el, api, toast, fmtDate, fmtNum, fmtBytes, svg, debounce } from '../shared/dom.js';

let csrf = '';
let current = '';
let refreshTimer = null;
const cache = { frames: [], settings: null };

const PRESET_LABEL = { none: 'ต้นฉบับ', warmfilm: 'ฟิล์มอุ่น', tealorange: 'ซีเนม่า', korean: 'เกาหลีละมุน', fuji: 'ฟูจิคลาสสิก', summer: 'ซัมเมอร์สดใส', cool: 'โทนเย็น', mononoir: 'ขาวดำนุ่ม', natural: 'ธรรมชาติ', glow: 'หน้าใส', soft: 'ผิวเนียน', warm: 'อบอุ่น', cool: 'เย็นตา', vintage: 'วินเทจ', film: 'ฟิล์ม', mono: 'ขาวดำ', vivid: 'สดใส', custom: 'ปรับเอง' };
const AUDIT_LABEL = {
  admin_setup: 'ตั้งรหัสผ่านครั้งแรก',
  login: 'เข้าสู่ระบบ',
  login_failed: 'รหัสผ่านผิด',
  password_changed: 'เปลี่ยนรหัสผ่าน',
  settings_updated: 'แก้ไขการตั้งค่า',
  kiosk_pin_set: 'ตั้ง PIN ตู้',
  kiosk_pin_cleared: 'ลบ PIN ตู้',
  kiosk_pin_failed: 'ใส่ PIN ตู้ผิด',
  kiosk_unlocked: 'เปิดเมนูตั้งค่าตู้',
  session_deleted: 'ลบรูป',
  link_extended: 'ต่ออายุลิงก์',
  link_revoked: 'ปิดลิงก์',
  frame_updated: 'แก้ไขกรอบ',
  frame_uploaded: 'เพิ่มกรอบ',
  frame_deleted: 'ลบกรอบ',
  sticker_updated: 'แก้ไขสติกเกอร์',
  sticker_uploaded: 'เพิ่มสติกเกอร์',
  sticker_deleted: 'ลบสติกเกอร์'
};
const BAD_EVENTS = new Set(['login_failed', 'kiosk_pin_failed']);

function icon(name) {
  return svg('svg', { class: 'i', 'aria-hidden': 'true' }, svg('use', { href: `/icons/sprite.svg#${name}` }));
}

async function call(url, opts = {}) {
  try {
    return await api(url, { ...opts, headers: { ...(opts.headers || {}), 'X-CSRF-Token': csrf } });
  } catch (err) {
    if (err.status === 401) showAuth(false);
    throw err;
  }
}

function confirmBox(text, yes = 'ยืนยัน') {
  return new Promise(resolve => {
    const d = $('#confirmDialog');
    $('#cfText').textContent = text;
    $('#cfYes').textContent = yes;
    d.returnValue = '';
    d.addEventListener('close', () => resolve(d.returnValue === 'yes'), { once: true });
    d.showModal();
  });
}

function showAuth(setup) {
  clearInterval(refreshTimer);
  $('#app').hidden = true;
  $('#auth').hidden = false;
  $('#authTitle').textContent = setup ? 'ตั้งรหัสผ่านผู้ดูแล' : 'เข้าสู่ระบบหลังบ้าน';
  $('#authHint').textContent = setup ? 'ครั้งแรกเท่านั้น ตั้งรหัสผ่านอย่างน้อย 8 ตัวอักษร' : 'ใส่รหัสผ่านผู้ดูแลระบบ';
  $('#authConfirmWrap').hidden = !setup;
  $('#authPass2').required = setup;
  $('#authPass').autocomplete = setup ? 'new-password' : 'current-password';
  $('#authBtn').textContent = setup ? 'ตั้งรหัสผ่านและเข้าสู่ระบบ' : 'เข้าสู่ระบบ';
  $('#authForm').dataset.mode = setup ? 'setup' : 'login';
  $('#authPass').focus();
}

async function onAuth(e) {
  e.preventDefault();
  const mode = $('#authForm').dataset.mode;
  const password = $('#authPass').value;
  $('#authError').textContent = '';
  if (mode === 'setup' && password !== $('#authPass2').value) {
    $('#authError').textContent = 'รหัสผ่านทั้งสองช่องไม่ตรงกัน';
    return;
  }
  try {
    const r = await api(`/api/admin/${mode === 'setup' ? 'setup' : 'login'}`, { method: 'POST', body: { password } });
    csrf = r.csrf;
    $('#authPass').value = '';
    $('#authPass2').value = '';
    enterApp();
  } catch (err) {
    $('#authError').textContent = err.message;
  }
}

function enterApp() {
  $('#auth').hidden = true;
  $('#app').hidden = false;
  route();
}

function route() {
  const tab = (location.hash || '#dashboard').slice(1);
  const valid = ['dashboard', 'gallery', 'frames', 'stickers', 'settings', 'security'];
  const t = valid.includes(tab) ? tab : 'dashboard';
  current = t;
  for (const v of valid) $(`#tab-${v}`).hidden = v !== t;
  $$('.nav a').forEach(a => (a.dataset.tab === t ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
  clearInterval(refreshTimer);
  const loaders = { dashboard: loadDashboard, gallery: loadGallery, frames: loadFrames, stickers: loadStickers, settings: loadSettings, security: loadSecurity };
  loaders[t]().catch(err => toast(err.message, 'error'));
  if (t === 'dashboard') refreshTimer = setInterval(() => { if (!document.hidden) loadDashboard().catch(() => {}); }, 30000);
  window.scrollTo({ top: 0 });
}

function kpi(label, iconName, value, sub = '', variant = '') {
  return el('div', { class: `kpi glass ${variant}` },
    el('span', { class: 'label' }, icon(iconName), label),
    el('span', { class: 'value', text: value }),
    sub ? el('span', { class: 'sub', text: sub }) : null);
}

function barChart(container, values, labels, { second = null, every = 1 } = {}) {
  const W = 640, H = 260, padL = 30, padB = 28, padT = 16;
  const max = Math.max(1, ...values, ...(second || []));
  const nice = Math.ceil(max / 4) * 4 || 4;
  const n = values.length;
  const bw = (W - padL) / n;
  const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'กราฟ' });
  for (let g = 0; g <= 4; g++) {
    const y = padT + ((H - padT - padB) * g) / 4;
    root.append(svg('line', { class: 'grid-line', x1: padL, x2: W, y1: y, y2: y }));
    root.append(svg('text', { class: 'axis', x: padL - 6, y: y + 4, 'text-anchor': 'end' }, String(Math.round(nice - (nice * g) / 4))));
  }
  values.forEach((v, i) => {
    const h = ((H - padT - padB) * v) / nice;
    const x = padL + i * bw;
    const w = second ? bw * 0.36 : bw * 0.62;
    const x1 = second ? x + bw * 0.12 : x + (bw - w) / 2;
    root.append(svg('rect', { class: `bar-a${v ? '' : ' zero'}`, x: x1, y: H - padB - Math.max(h, 2), width: w, height: Math.max(h, 2), rx: Math.min(6, w / 2) }, svg('title', {}, `${labels[i]}: ${v}`)));
    if (second) {
      const v2 = second[i];
      const h2 = ((H - padT - padB) * v2) / nice;
      root.append(svg('rect', { class: 'bar-b', x: x1 + w + bw * 0.04, y: H - padB - Math.max(h2, v2 ? 2 : 0), width: w, height: Math.max(h2, v2 ? 2 : 0), rx: Math.min(6, w / 2) }, svg('title', {}, `${labels[i]} พิมพ์: ${v2}`)));
    }
    if (i % every === 0) root.append(svg('text', { class: 'axis', x: x + bw / 2, y: H - 8, 'text-anchor': 'middle' }, labels[i]));
  });
  container.replaceChildren(root);
}

function barsList(container, items, labelFn = x => x.label) {
  if (!items.length) {
    container.replaceChildren(el('p', { class: 'empty', text: 'ยังไม่มีข้อมูล' }));
    return;
  }
  const max = Math.max(...items.map(i => i.count));
  container.replaceChildren(...items.map(i => {
    const fill = el('div', { class: 'fill' });
    fill.style.setProperty('--w', `${(i.count / max) * 100}%`);
    return el('div', { class: 'bar-row' }, el('div', { class: 'top' }, el('span', { text: labelFn(i) }), el('b', { text: fmtNum(i.count) })), el('div', { class: 'track' }, fill));
  }));
}

function shotCard(s) {
  const tags = el('div', { class: 'tags' },
    s.prints ? el('span', { class: 'badge dark', text: `พิมพ์ ${s.prints}` }) : null,
    s.views ? el('span', { class: 'badge ok', text: `สแกน ${s.views}` }) : null,
    s.gif ? el('span', { class: 'badge muted', text: 'GIF' }) : null,
    s.expired ? el('span', { class: 'badge muted', text: 'หมดอายุ' }) : null);
  const b = el('button', { class: 'shot-card', type: 'button', 'aria-label': `เปิดรูป ${fmtDate(s.createdAt)}` },
    el('span', { class: 'ph' }, el('img', { src: s.thumb, alt: '', loading: 'lazy' })),
    el('span', { class: 'meta' }, el('b', { text: fmtDate(s.createdAt) }), el('span', { class: 'muted', text: s.frameName || '-' }), tags));
  b.addEventListener('click', () => openSession(s.id));
  return b;
}

async function loadDashboard() {
  const st = await call('/api/admin/stats');
  $('#todayLabel').textContent = fmtDate(Date.now(), { dateStyle: 'full', timeStyle: undefined });
  $('#lastUpdate').textContent = `อัปเดต ${fmtDate(Date.now(), { dateStyle: undefined, timeStyle: 'short' })}`;
  $('#warnings').replaceChildren(...st.warnings.map(w => el('div', { class: 'warning', role: 'note' }, icon('shield'), w)));
  $('#kpis').replaceChildren(
    kpi('เซสชันวันนี้', 'camera', fmtNum(st.today.sessions), `รวมทั้งหมด ${fmtNum(st.total.sessions)}`, 'accent'),
    kpi('พิมพ์วันนี้', 'printer', fmtNum(st.today.prints), `รวม ${fmtNum(st.total.prints)} แผ่น`, 'dark'),
    kpi('เปิดลิงก์ QR วันนี้', 'qr', fmtNum(st.today.views), `ดาวน์โหลด ${fmtNum(st.today.downloads)} ครั้ง`),
    kpi('อัตราการสแกน', 'eye', `${Math.round(st.scanRate * 100)}%`, 'เซสชันที่มีคนเปิดลิงก์'),
    kpi('เวลาเฉลี่ยต่อคน', 'clock', st.avgDurationSec ? `${Math.floor(st.avgDurationSec / 60)}:${String(st.avgDurationSec % 60).padStart(2, '0')}` : '-', 'นาที:วินาที'),
    kpi('ลิงก์ที่ยังใช้ได้', 'link', fmtNum(st.activeLinks), `ทั้งหมด ${fmtNum(st.total.photos)} รูปย่อย`),
    kpi('พื้นที่ที่ใช้', 'image', fmtBytes(st.total.bytes), `GIF ${fmtNum(st.total.gifs)} ไฟล์`)
  );
  barChart($('#chartHourly'), st.hourly, st.hourly.map((_, h) => String(h).padStart(2, '0')), { every: 3 });
  barChart($('#chartDaily'), st.daily.map(d => d.sessions), st.daily.map(d => d.date.slice(8) + '/' + d.date.slice(5, 7)), { second: st.daily.map(d => d.prints), every: 2 });
  barsList($('#topFrames'), st.topFrames);
  barsList($('#topPresets'), st.topPresets, i => PRESET_LABEL[i.key] || i.key);
  barsList($('#topModes'), st.topModes || []);
  barsList($('#topStickers'), st.topStickers);
  $('#recent').replaceChildren(...(st.recent.length ? st.recent.map(shotCard) : [el('p', { class: 'empty', text: 'ยังไม่มีรูป' })]));
}

let galPage = 1;
async function loadGallery() {
  if (!cache.frames.length) cache.frames = await call('/api/admin/frames');
  const sel = $('#fFrame');
  if (sel.options.length <= 1) sel.append(...cache.frames.map(f => el('option', { value: f.id, text: f.name })));
  const q = new URLSearchParams({ page: galPage, per: 24, date: $('#fDate').value, frame: sel.value, status: $('#fStatus').value });
  const r = await call(`/api/admin/sessions?${q}`);
  $('#galCount').textContent = `พบ ${fmtNum(r.total)} รายการ`;
  $('#gallery').replaceChildren(...(r.items.length ? r.items.map(shotCard) : [el('p', { class: 'empty', text: 'ไม่พบรูปตามตัวกรอง' })]));
  const pages = Math.max(1, Math.ceil(r.total / r.per));
  const prev = el('button', { class: 'btn sm', type: 'button', disabled: galPage <= 1 }, icon('arrow-left'), 'ก่อนหน้า');
  const next = el('button', { class: 'btn sm', type: 'button', disabled: galPage >= pages }, 'ถัดไป', icon('arrow-right'));
  prev.addEventListener('click', () => { galPage--; loadGallery(); });
  next.addEventListener('click', () => { galPage++; loadGallery(); });
  $('#galPager').replaceChildren(el('div', { class: 'pager' }, prev, el('span', { class: 'muted small', text: `หน้า ${galPage} / ${pages}` }), next));
}

let openId = '';
async function openSession(id) {
  const s = await call(`/api/admin/sessions/${id}`);
  openId = id;
  $('#sdImg').src = `/api/admin/sessions/${id}/file/photo.jpg`;
  const rows = [
    ['เวลา', fmtDate(s.createdAt)],
    ['โหมด', s.mode === 'newspaper' ? 'หนังสือพิมพ์' : 'ปกติ'],
    ['กรอบ', s.frameName || '-'],
    ['จำนวนรูป', `${s.shots} รูป${s.retakes ? ` (ถ่ายใหม่ ${s.retakes} ครั้ง)` : ''}`],
    ['ฟิลเตอร์', PRESET_LABEL[s.preset] || s.preset],
    ['สติกเกอร์', `${s.stickers} ชิ้น`],
    ['พิมพ์', `${s.prints} แผ่น`],
    ['เปิดลิงก์ / ดาวน์โหลด', `${s.views} / ${s.downloads}`],
    ['ใช้เวลา', `${Math.round(s.durationMs / 1000)} วินาที`],
    ['ลิงก์', s.purged ? 'ลบไฟล์แล้ว' : s.expired ? `หมดอายุ ${fmtDate(s.expiresAt)}` : `ใช้ได้ถึง ${fmtDate(s.expiresAt)}`],
    ['ขนาดไฟล์', fmtBytes(s.bytes)]
  ];
  const DRIVE_LABEL = { pending: 'รออัปโหลด', uploading: 'กำลังอัปโหลด', done: 'อัปแล้ว', error: 'อัปไม่สำเร็จ' };
  const dd = el('dd');
  if (s.drive?.status === 'done' && s.drive.link) dd.append(el('a', { href: s.drive.link, target: '_blank', rel: 'noopener noreferrer', text: 'เปิดใน Google Drive' }));
  else dd.append(s.drive ? `${DRIVE_LABEL[s.drive.status] || s.drive.status}${s.drive.error ? ` · ${s.drive.error}` : ''}` : 'ไม่ได้ส่งขึ้น Drive');
  if (!s.purged && s.drive?.status !== 'done') {
    const b = el('button', { class: 'btn sm ghost', type: 'button', text: s.drive ? 'ลองอัปใหม่' : 'ส่งขึ้น Drive' });
    b.addEventListener('click', async () => {
      try {
        await call(`/api/admin/sessions/${id}/drive`, { method: 'POST' });
        toast('เข้าคิวอัปโหลดแล้ว');
        setTimeout(() => openSession(id), 2500);
      } catch (err) {
        toast(err.message, 'error');
      }
    });
    dd.append(' ', b);
  }
  $('#sdInfo').replaceChildren(...rows.flatMap(([k, v]) => [el('dt', { text: k }), el('dd', { text: v })]), el('dt', { text: 'Google Drive' }), dd);
  $('#sdFiles').replaceChildren(...s.files.map(f => el('a', { class: 'btn sm ghost', href: `/api/admin/sessions/${id}/file/${f}?dl=1`, download: '' }, icon('download'), f)));
  $('#sdCopy').onclick = async () => {
    try {
      await navigator.clipboard.writeText(s.shareUrl);
      toast('คัดลอกลิงก์แล้ว');
    } catch {
      toast(s.shareUrl, 'info', 6000);
    }
  };
  $('#sdExtend').onclick = async () => {
    await call(`/api/admin/sessions/${id}/extend`, { method: 'POST', body: { hours: 24 } });
    toast('ต่ออายุลิงก์ 24 ชั่วโมงแล้ว');
    openSession(id);
  };
  $('#sdRevoke').onclick = async () => {
    if (!(await confirmBox('ปิดลิงก์นี้ทันที แขกจะเปิดรูปไม่ได้อีก', 'ปิดลิงก์'))) return;
    await call(`/api/admin/sessions/${id}/expire`, { method: 'POST' });
    toast('ปิดลิงก์แล้ว');
    openSession(id);
  };
  $('#sdDelete').onclick = async () => {
    if (!(await confirmBox('ลบรูปชุดนี้ออกจากเครื่องถาวร (กู้คืนไม่ได้)', 'ลบถาวร'))) return;
    await call(`/api/admin/sessions/${id}`, { method: 'DELETE' });
    $('#sessionDialog').close();
    toast('ลบแล้ว');
    current === 'gallery' ? loadGallery() : loadDashboard();
  };
  if (!$('#sessionDialog').open) $('#sessionDialog').showModal();
}

async function loadFrames() {
  const list = await call('/api/admin/frames');
  cache.frames = list;
  const st = cache.settings || (cache.settings = await call('/api/admin/settings'));
  $('#framesDir').textContent = '';
  if (!list.length) {
    $('#frameList').replaceChildren(el('p', { class: 'empty', text: 'ยังไม่มีไฟล์กรอบในโฟลเดอร์ frame' }));
    return;
  }
  $('#frameList').replaceChildren(...list.map(f => {
    const name = el('input', { class: 'input', value: f.name, maxlength: 40, 'aria-label': 'ชื่อกรอบ' });
    name.addEventListener('change', async () => {
      await call(`/api/admin/frames/${f.id}`, { method: 'PATCH', body: { name: name.value } });
      toast('บันทึกชื่อแล้ว');
    });
    const on = el('input', { type: 'checkbox', checked: f.enabled });
    on.addEventListener('change', async () => {
      await call(`/api/admin/frames/${f.id}`, { method: 'PATCH', body: { enabled: on.checked } });
      card.classList.toggle('off', !on.checked);
    });
    const mode = el('select', { class: 'input sm', 'aria-label': 'ใช้กับโหมด' },
      el('option', { value: 'normal', text: 'ปกติ' }),
      el('option', { value: 'newspaper', text: 'หนังสือพิมพ์' }));
    mode.value = f.mode || 'normal';
    mode.addEventListener('change', async () => {
      await call(`/api/admin/frames/${f.id}`, { method: 'PATCH', body: { mode: mode.value } });
      modeBadge.textContent = mode.value === 'newspaper' ? 'หนังสือพิมพ์' : 'ปกติ';
      modeBadge.classList.toggle('accent', mode.value === 'newspaper');
      toast(mode.value === 'newspaper' ? 'ตั้งเป็นกรอบหนังสือพิมพ์แล้ว' : 'ตั้งเป็นกรอบโหมดปกติแล้ว');
    });
    const modeBadge = el('span', { class: `badge${f.mode === 'newspaper' ? ' accent' : ''}`, text: f.mode === 'newspaper' ? 'หนังสือพิมพ์' : 'ปกติ' });
    const edit = el('button', { class: 'btn sm', type: 'button', disabled: !!f.error }, icon('edit'), 'แก้ช่องรูป');
    edit.addEventListener('click', () => openSlotEditor(f));
    const del = el('button', { class: 'btn sm ghost danger', type: 'button' }, icon('trash'), 'ลบ');
    del.addEventListener('click', async () => {
      if (!(await confirmBox(`ย้ายไฟล์ “${f.file}” ไปไว้ในโฟลเดอร์ .deleted`, 'ลบกรอบ'))) return;
      await call(`/api/admin/frames/${f.id}`, { method: 'DELETE' });
      toast('ลบกรอบแล้ว');
      loadFrames();
    });
    const slotsBadge = f.error ? el('span', { class: 'badge', text: f.error }) : el('span', { class: f.slots.length ? 'badge dark' : 'badge', text: f.slots.length ? `${f.slots.length} ช่อง${f.manual ? ' · กำหนดเอง' : ''}` : 'ไม่พบช่องรูป' });
    const card = el('article', { class: `asset glass${f.enabled ? '' : ' off'}` },
      el('div', { class: 'ph' }, f.error ? null : el('img', { src: `/api/admin/frames/${f.id}/thumb.webp?t=${Date.now()}`, alt: '', loading: 'lazy' })),
      el('div', { class: 'title' }, name),
      el('div', { class: 'row between' }, el('div', { class: 'row' }, slotsBadge, modeBadge), el('span', { class: 'muted small', text: f.width ? `${f.width}×${f.height}` : '' })),
      el('p', { class: 'file', text: f.file }),
      el('label', { class: 'field' }, el('span', { text: 'ใช้กับโหมด' }), mode),
      el('label', { class: 'switch' }, el('span', { text: 'แสดงที่หน้าตู้' }), on),
      el('div', { class: 'actions' }, edit, del));
    return card;
  }));
  void st;
}

function openSlotEditor(frame) {
  const d = $('#slotDialog');
  const img = $('#slotImg');
  const layer = $('#slotLayer');
  let slots = frame.slots.map(s => ({ ...s }));
  let sel = -1;
  $('#slotTitle').textContent = `แก้ช่องรูป · ${frame.name}`;
  img.src = `/api/admin/frames/${frame.id}/source`;
  const draw = () => {
    layer.replaceChildren(...slots.map((s, i) => {
      const box = el('div', { class: `slot-box${i === sel ? ' sel' : ''}`, dataset: { i } }, String(i + 1), el('span', { class: 'h', dataset: { h: '1' } }));
      box.style.left = `${(s.x / frame.width) * 100}%`;
      box.style.top = `${(s.y / frame.height) * 100}%`;
      box.style.width = `${(s.w / frame.width) * 100}%`;
      box.style.height = `${(s.h / frame.height) * 100}%`;
      return box;
    }));
    $('#slotDel').disabled = sel < 0;
  };
  const toFrame = e => {
    const r = layer.getBoundingClientRect();
    return { x: Math.max(0, Math.min(frame.width, ((e.clientX - r.left) / r.width) * frame.width)), y: Math.max(0, Math.min(frame.height, ((e.clientY - r.top) / r.height) * frame.height)) };
  };
  let drag = null;
  layer.onpointerdown = e => {
    layer.setPointerCapture(e.pointerId);
    const p = toFrame(e);
    const box = e.target.closest('.slot-box');
    if (box) {
      sel = Number(box.dataset.i);
      const s = slots[sel];
      drag = e.target.dataset.h ? { mode: 'resize', s, p } : { mode: 'move', s, dx: p.x - s.x, dy: p.y - s.y };
    } else {
      const s = { x: p.x, y: p.y, w: 1, h: 1 };
      slots.push(s);
      sel = slots.length - 1;
      drag = { mode: 'new', s, p };
    }
    draw();
  };
  layer.onpointermove = e => {
    if (!drag) return;
    const p = toFrame(e);
    const s = drag.s;
    if (drag.mode === 'move') {
      s.x = Math.max(0, Math.min(frame.width - s.w, p.x - drag.dx));
      s.y = Math.max(0, Math.min(frame.height - s.h, p.y - drag.dy));
    } else if (drag.mode === 'resize') {
      s.w = Math.max(10, p.x - s.x);
      s.h = Math.max(10, p.y - s.y);
    } else {
      s.x = Math.min(drag.p.x, p.x);
      s.y = Math.min(drag.p.y, p.y);
      s.w = Math.abs(p.x - drag.p.x);
      s.h = Math.abs(p.y - drag.p.y);
    }
    draw();
  };
  layer.onpointerup = () => {
    if (drag?.mode === 'new' && (drag.s.w < 12 || drag.s.h < 12)) {
      slots.splice(slots.indexOf(drag.s), 1);
      sel = -1;
    }
    drag = null;
    draw();
  };
  $('#slotDel').onclick = () => {
    if (sel < 0) return;
    slots.splice(sel, 1);
    sel = -1;
    draw();
  };
  $('#slotAuto').onclick = async () => {
    await call(`/api/admin/frames/${frame.id}`, { method: 'PATCH', body: { slots: null } });
    toast('ใช้ช่องรูปอัตโนมัติแล้ว');
    d.close();
    loadFrames();
  };
  $('#slotSave').onclick = async () => {
    if (!slots.length) return toast('ต้องมีอย่างน้อย 1 ช่อง', 'error');
    await call(`/api/admin/frames/${frame.id}`, { method: 'PATCH', body: { slots: slots.map(s => ({ x: Math.round(s.x), y: Math.round(s.y), w: Math.round(s.w), h: Math.round(s.h) })) } });
    toast('บันทึกช่องรูปแล้ว');
    d.close();
    loadFrames();
  };
  draw();
  d.showModal();
}

async function loadStickers() {
  const list = await call('/api/admin/stickers');
  if (!list.length) {
    $('#stickerList').replaceChildren(el('p', { class: 'empty', text: 'ยังไม่มีไฟล์สติกเกอร์ในโฟลเดอร์ sticker' }));
    return;
  }
  $('#stickerList').replaceChildren(...list.map(s => {
    const img = el('img', { src: `/api/admin/stickers/${s.id}/thumb.webp?t=${Date.now()}`, alt: '', loading: 'lazy' });
    const on = el('input', { type: 'checkbox', checked: s.enabled });
    on.addEventListener('change', async () => {
      await call(`/api/admin/stickers/${s.id}`, { method: 'PATCH', body: { enabled: on.checked } });
      card.classList.toggle('off', !on.checked);
    });
    const cut = el('input', { type: 'checkbox', checked: s.cutout });
    cut.addEventListener('change', async () => {
      await call(`/api/admin/stickers/${s.id}`, { method: 'PATCH', body: { cutout: cut.checked } });
      img.src = `/api/admin/stickers/${s.id}/thumb.webp?t=${Date.now()}`;
    });
    const del = el('button', { class: 'btn sm ghost danger', type: 'button' }, icon('trash'), 'ลบ');
    del.addEventListener('click', async () => {
      if (!(await confirmBox(`ย้ายไฟล์ “${s.file}” ไปไว้ในโฟลเดอร์ .deleted`, 'ลบสติกเกอร์'))) return;
      await call(`/api/admin/stickers/${s.id}`, { method: 'DELETE' });
      loadStickers();
    });
    const card = el('article', { class: `asset glass${s.enabled ? '' : ' off'}` },
      el('div', { class: 'ph' }, s.error ? el('span', { class: 'badge', text: s.error }) : img),
      el('p', { class: 'file', text: s.file }),
      el('label', { class: 'field' }, el('span', { text: 'ใช้กับโหมด' }), mode),
      el('label', { class: 'switch' }, el('span', { text: 'แสดงที่หน้าตู้' }), on),
      el('label', { class: 'switch' }, el('span', { text: 'ตัดพื้นหลัง' }), cut),
      el('div', { class: 'actions' }, del));
    return card;
  }));
}

async function uploadAsset(kind, input) {
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  if (file.size > 40 * 1024 * 1024) return toast('ไฟล์ใหญ่เกิน 40 MB', 'error');
  const fd = new FormData();
  if (kind === 'frames') fd.append('mode', $('#frameUploadMode').value);
  fd.append('file', file);
  if (kind === 'frames' && /\.svg$/i.test(file.name)) toast('กำลังแปลงไฟล์ SVG อาจใช้เวลาสักครู่…');
  try {
    await call(`/api/admin/${kind}`, { method: 'POST', body: fd });
    toast('อัปโหลดแล้ว');
    kind === 'frames' ? loadFrames() : loadStickers();
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function loadSettings() {
  const st = await call('/api/admin/settings');
  cache.settings = st;
  const form = $('#settingsForm');
  for (const input of form.elements) {
    if (!input.name || !(input.name in st)) continue;
    if (input.type === 'checkbox') input.checked = !!st[input.name];
    else input.value = st[input.name] ?? '';
  }
  $('#shareBaseInfo').textContent = st.shareTarget === 'drive' ? 'ตอนนี้ QR จะลิงก์ไปที่ Google Drive (ลิงก์นี้ใช้เป็นลิงก์สำรองตอนเน็ตช้า)' : `ตอนนี้ QR จะลิงก์ไปที่ ${st.shareBase}/p/…`;
  $('#sideEvent').textContent = st.eventName;
  loadDrive();
}

async function loadDrive() {
  const d = await call('/api/admin/google').catch(() => null);
  if (!d) return;
  const badge = $('#driveBadge');
  badge.className = `badge ${d.connected ? 'ok' : d.configured ? 'warn' : ''}`;
  badge.textContent = d.connected ? 'เชื่อมต่อแล้ว' : d.configured ? 'ยังไม่ได้เชื่อมต่อบัญชี' : 'ยังไม่ได้ตั้งค่า';
  $('#driveInfo').textContent = d.connected
    ? `บัญชี ${d.email || d.name || 'Google'} · รูปจะขึ้นโฟลเดอร์ “${cache.settings?.driveFolderName || 'Photo Booth'}” แยกตามวัน${cache.settings?.shareTarget === 'drive' ? '' : ' (เปิดใช้โดยเลือก “ที่เก็บรูปสำหรับ QR: Google Drive” ด้านบน)'}`
    : `เชื่อมต่อบัญชี Google เพื่อให้รูปขึ้น Drive และ QR เปิดรูปจาก Drive ได้${d.local ? '' : ' · ต้องกดเชื่อมต่อจากเครื่องที่รันตู้ (localhost)'}`;
  if (document.activeElement !== $('#driveClientId')) $('#driveClientId').value = d.clientId;
  $('#driveSecret').placeholder = d.secretSet ? 'บันทึกไว้แล้ว (เว้นว่างได้ถ้าไม่เปลี่ยน)' : 'GOCSPX-…';
  $('#driveConnect').disabled = !d.configured;
  $('#driveConnect').lastChild.textContent = d.connected ? 'เชื่อมต่อใหม่' : 'เชื่อมต่อบัญชี Google';
  $('#driveDisconnect').hidden = !d.connected;
  $('#driveQueue').textContent = d.pending ? `รออัปขึ้น Drive ${d.pending} ชุด${d.lastError ? ` · ล่าสุด: ${d.lastError}` : ''}` : d.lastError ? `ล่าสุด: ${d.lastError}` : '';
}

async function saveSettings(e) {
  e.preventDefault();
  const form = $('#settingsForm');
  const body = {};
  for (const input of form.elements) {
    if (!input.name) continue;
    body[input.name] = input.type === 'checkbox' ? input.checked : input.type === 'number' ? Number(input.value) : input.value;
  }
  try {
    const st = await call('/api/admin/settings', { method: 'PUT', body });
    cache.settings = st;
    $('#settingsMsg').textContent = `บันทึกแล้ว ${fmtDate(Date.now(), { dateStyle: undefined, timeStyle: 'medium' })} · หน้าตู้จะใช้ค่าใหม่เมื่อเริ่มรอบถัดไป`;
    $('#shareBaseInfo').textContent = `ตอนนี้ QR จะลิงก์ไปที่ ${st.shareBase}/p/…`;
    $('#sideEvent').textContent = st.eventName;
    toast('บันทึกการตั้งค่าแล้ว');
  } catch (err) {
    $('#settingsMsg').textContent = err.message;
    toast(err.message, 'error');
  }
}

async function loadSecurity() {
  const st = await call('/api/admin/settings');
  $('#pinState').textContent = st.pinSet ? 'ตั้ง PIN แล้ว' : 'ยังไม่ได้ตั้ง';
  $('#pinState').className = st.pinSet ? 'badge ok' : 'badge';
  await loadAudit();
}

async function loadAudit() {
  const rows = await call('/api/admin/audit');
  const tbody = $('#auditTable tbody');
  if (!rows.length) {
    tbody.replaceChildren(el('tr', {}, el('td', { colspan: 4, class: 'empty', text: 'ยังไม่มีบันทึก' })));
    return;
  }
  tbody.replaceChildren(...rows.map(r => {
    const { at, type, ip, ...rest } = r;
    const detail = Object.entries(rest).map(([k, v]) => `${k}: ${v}`).join(', ');
    return el('tr', { class: BAD_EVENTS.has(type) ? 'bad' : '' }, el('td', { text: fmtDate(at, { dateStyle: 'short', timeStyle: 'medium' }) }), el('td', { class: 'ev', text: AUDIT_LABEL[type] || type }), el('td', { text: detail || '-' }), el('td', { text: ip || '-' }));
  }));
}

function bind() {
  $('#authForm').addEventListener('submit', onAuth);
  $('#driveSave').addEventListener('click', async () => {
    try {
      await call('/api/admin/google/client', { method: 'PUT', body: { clientId: $('#driveClientId').value, clientSecret: $('#driveSecret').value } });
      $('#driveSecret').value = '';
      toast('บันทึก Client แล้ว');
      loadDrive();
    } catch (err) {
      toast(err.message, 'error');
    }
  });
  $('#driveConnect').addEventListener('click', async () => {
    try {
      const r = await call('/api/admin/google/connect', { method: 'POST' });
      location.href = r.url;
    } catch (err) {
      toast(err.message, 'error');
    }
  });
  $('#driveDisconnect').addEventListener('click', async () => {
    if (!(await confirmBox('ยกเลิกการเชื่อมต่อ Google Drive? รูปใหม่จะไม่ขึ้น Drive จนกว่าจะเชื่อมต่ออีกครั้ง', 'ยกเลิกการเชื่อมต่อ'))) return;
    await call('/api/admin/google/disconnect', { method: 'POST' });
    toast('ยกเลิกการเชื่อมต่อแล้ว');
    loadDrive();
  });
  window.addEventListener('hashchange', () => { if (!$('#app').hidden) route(); });
  $('#btnLogout').addEventListener('click', async () => {
    await call('/api/admin/logout', { method: 'POST' }).catch(() => {});
    csrf = '';
    showAuth(false);
  });
  $('#btnRefresh').addEventListener('click', () => loadDashboard().then(() => toast('อัปเดตแล้ว')));
  const reGal = debounce(() => { galPage = 1; loadGallery(); }, 150);
  $('#galFilters').addEventListener('change', reGal);
  $('#galFilters').addEventListener('reset', () => setTimeout(reGal, 0));
  $('#frameUpload').addEventListener('change', e => uploadAsset('frames', e.target));
  $('#stickerUpload').addEventListener('change', e => uploadAsset('stickers', e.target));
  $('#btnRescan').addEventListener('click', async () => {
    const r = await call('/api/admin/assets/rescan', { method: 'POST' });
    toast(`พบกรอบ ${r.frames} แบบ สติกเกอร์ ${r.stickers} ชิ้น`);
    loadFrames();
  });
  $('#settingsForm').addEventListener('submit', saveSettings);
  $('#pwForm').addEventListener('submit', async e => {
    e.preventDefault();
    $('#pwMsg').textContent = '';
    if ($('#pwNext').value !== $('#pwNext2').value) {
      $('#pwMsg').textContent = 'รหัสผ่านใหม่ทั้งสองช่องไม่ตรงกัน';
      return;
    }
    try {
      const r = await call('/api/admin/password', { method: 'POST', body: { current: $('#pwCurrent').value, next: $('#pwNext').value } });
      csrf = r.csrf;
      e.target.reset();
      toast('เปลี่ยนรหัสผ่านแล้ว อุปกรณ์อื่นจะถูกออกจากระบบ');
      loadAudit();
    } catch (err) {
      $('#pwMsg').textContent = err.message;
    }
  });
  $('#pinForm').addEventListener('submit', async e => {
    e.preventDefault();
    $('#pinMsg').textContent = '';
    try {
      await call('/api/admin/kiosk-pin', { method: 'PUT', body: { pin: $('#pinNew').value } });
      $('#pinNew').value = '';
      toast('บันทึก PIN แล้ว');
      loadSecurity();
    } catch (err) {
      $('#pinMsg').textContent = err.message;
    }
  });
  $('#pinClear').addEventListener('click', async () => {
    if (!(await confirmBox('ลบ PIN แล้วใครก็เปิดเมนูตั้งค่าที่ตู้ได้', 'ลบ PIN'))) return;
    await call('/api/admin/kiosk-pin', { method: 'PUT', body: { pin: '' } });
    loadSecurity();
  });
  $('#btnAudit').addEventListener('click', loadAudit);
  $$('dialog [data-close]').forEach(b => b.addEventListener('click', () => b.closest('dialog').close()));
}

async function init() {
  bind();
  try {
    const st = await api('/api/admin/status');
    const g = new URLSearchParams(location.search).get('google');
    if (g) {
      history.replaceState(null, '', `/admin${location.hash}`);
      setTimeout(() => toast(g === 'ok' ? 'เชื่อมต่อ Google Drive แล้ว' : g === 'denied' ? 'ยกเลิกการเชื่อมต่อ Google' : 'เชื่อมต่อ Google Drive ไม่สำเร็จ ลองใหม่อีกครั้ง', g === 'ok' ? 'info' : 'error', 5000), 400);
    }
    if (st.loggedIn) {
      csrf = st.csrf;
      enterApp();
      call('/api/admin/settings').then(s => { cache.settings = s; $('#sideEvent').textContent = s.eventName; }).catch(() => {});
    } else showAuth(st.setupNeeded);
    if (st.setupNeeded && !st.local) $('#authHint').textContent = 'ต้องตั้งรหัสผ่านครั้งแรกจากเครื่องหน้าตู้ (localhost) เท่านั้น';
  } catch (err) {
    showAuth(false);
    $('#authError').textContent = 'เชื่อมต่อระบบไม่ได้';
  }
}

init();
