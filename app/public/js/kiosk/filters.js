import { Renderer } from './gl.js';
import { PRESETS, buildLut } from './luts.js';
import { FaceMasks, warpParams } from './beautymask.js';

export const LUT_PRESETS = PRESETS.map(p => ({ id: p.id, name: p.name }));

export const TONE_SLIDERS = [
  { key: 'lutMix', label: 'ความเข้มฟิลเตอร์', min: 0, max: 100 },
  { key: 'exposure', label: 'ความสว่าง', min: -100, max: 100 },
  { key: 'contrast', label: 'คอนทราสต์', min: -100, max: 100 },
  { key: 'saturation', label: 'ความสดของสี', min: -100, max: 100 },
  { key: 'warmth', label: 'อุณหภูมิสี', min: -100, max: 100 },
  { key: 'grain', label: 'เกรนฟิล์ม', min: 0, max: 100 },
  { key: 'vignette', label: 'ขอบมืด', min: 0, max: 100 }
];

export const BEAUTY_SLIDERS = [
  { key: 'smooth', label: 'ผิวเนียน', min: 0, max: 100 },
  { key: 'white', label: 'ผิวขาวใส', min: 0, max: 100 },
  { key: 'rosy', label: 'แก้มชมพู', min: 0, max: 100 },
  { key: 'lip', label: 'ลิปสี', min: 0, max: 100 },
  { key: 'eye', label: 'ตาโต', min: 0, max: 100 },
  { key: 'slim', label: 'หน้าเรียว', min: 0, max: 100 }
];

export const BEAUTY_LEVELS = {
  off: { smooth: 0, white: 0, rosy: 0, lip: 0, eye: 0, slim: 0 },
  natural: { smooth: 45, white: 25, rosy: 20, lip: 10, eye: 15, slim: 15 },
  strong: { smooth: 75, white: 45, rosy: 40, lip: 30, eye: 35, slim: 35 }
};

export function defaultAdjust(beauty = 'off') {
  return { lutMix: 100, exposure: 0, contrast: 0, saturation: 0, warmth: 0, grain: 0, vignette: 0, ...(BEAUTY_LEVELS[beauty] || BEAUTY_LEVELS.off) };
}

export function beautyOn(a) {
  return BEAUTY_SLIDERS.some(s => (a[s.key] || 0) > 0);
}

export class FilterEngine {
  constructor() {
    this.canvas = document.createElement('canvas');
    this.renderer = null;
    this.error = '';
    this.lutId = '';
    this.luts = new Map();
    this.masks = new FaceMasks();
    try {
      this.renderer = new Renderer(this.canvas);
      this.renderer.setLut(buildLut(PRESETS[0].fn, 2));
    } catch (err) {
      this.error = err.message || 'WebGL ใช้ไม่ได้';
    }
  }

  get ok() {
    return !!this.renderer;
  }

  lut(id) {
    let l = this.luts.get(id);
    if (!l) {
      const p = PRESETS.find(x => x.id === id) || PRESETS[0];
      l = buildLut(p.fn);
      this.luts.set(id, l);
    }
    return l;
  }

  process(src, preset, a, faces = [], out) {
    const W = src.width, H = src.height;
    const dst = out && out.width === W && out.height === H ? out : document.createElement('canvas');
    dst.width = W;
    dst.height = H;
    const dctx = dst.getContext('2d');
    if (!this.renderer) {
      dctx.drawImage(src, 0, 0);
      return dst;
    }
    if (preset !== 'none' && this.lutId !== preset) {
      this.renderer.setLut(this.lut(preset));
      this.lutId = preset;
    }
    const beauty = beautyOn(a) && faces.length > 0;
    if (beauty) {
      this.masks.draw(faces, W / H);
      this.renderer.upload('skin', this.masks.skin);
      this.renderer.upload('feat', this.masks.feat);
    }
    const scale = Math.max(W, H) / 1280;
    const wp = beauty ? warpParams(faces, W, H, a.eye / 100, a.slim / 100) : { eyes: [], slim: [], slimR: [] };
    this.renderer.render(src, W, H, {
      mirror: false,
      compare: false,
      split: 0,
      eyes: wp.eyes,
      slim: wp.slim,
      slimR: wp.slimR,
      beauty,
      smooth: (a.smooth || 0) / 100,
      white: (a.white || 0) / 100,
      rosy: (a.rosy || 0) / 100,
      lip: (a.lip || 0) / 100,
      bgMode: 0,
      edge: 0,
      segOn: false,
      bgScale: [1, 1],
      segTexel: [0, 0],
      bgBlur: 0,
      exposure: (a.exposure || 0) / 100,
      contrast: 1 + (a.contrast || 0) / 200,
      saturation: 1 + (a.saturation || 0) / 100,
      warmth: (a.warmth || 0) / 100,
      lutMix: preset === 'none' ? 0 : (a.lutMix ?? 100) / 100,
      grain: (a.grain || 0) / 100 * Math.min(1.5, Math.max(0.6, scale)),
      vignette: (a.vignette || 0) / 100,
      time: 0.37,
      debug: 0
    });
    dctx.clearRect(0, 0, W, H);
    dctx.drawImage(this.canvas, 0, 0);
    return dst;
  }
}

let visionP = null;
let landmarkerP = null;
export const faceState = { status: 'idle', error: '' };

export function loadFaceModel(models) {
  if (landmarkerP) return landmarkerP;
  if (models && models.face === 'missing') {
    faceState.status = 'missing';
    return Promise.resolve(null);
  }
  faceState.status = 'loading';
  landmarkerP = (async () => {
    visionP ||= (async () => {
      const mp = await import('/vendor/mediapipe/vision_bundle.mjs');
      const files = await mp.FilesetResolver.forVisionTasks('/vendor/mediapipe/wasm');
      return { mp, files };
    })();
    const { mp, files } = await visionP;
    const opts = d => ({ baseOptions: { modelAssetPath: '/vendor/models/face_landmarker.task', delegate: d }, runningMode: 'IMAGE', numFaces: 6, minFaceDetectionConfidence: 0.45 });
    try {
      return await mp.FaceLandmarker.createFromOptions(files, opts('GPU'));
    } catch {
      return mp.FaceLandmarker.createFromOptions(files, opts('CPU'));
    }
  })().then(t => {
    faceState.status = 'ready';
    return t;
  }).catch(err => {
    console.error(err);
    faceState.status = 'error';
    faceState.error = err.message || String(err);
    landmarkerP = null;
    return null;
  });
  return landmarkerP;
}

export async function detectFaces(canvas, models) {
  const t = await loadFaceModel(models);
  if (!t) return null;
  const k = Math.min(1, 1024 / Math.max(canvas.width, canvas.height));
  let src = canvas;
  if (k < 1) {
    src = document.createElement('canvas');
    src.width = Math.round(canvas.width * k);
    src.height = Math.round(canvas.height * k);
    src.getContext('2d').drawImage(canvas, 0, 0, src.width, src.height);
  }
  try {
    const r = t.detect(src);
    return (r.faceLandmarks || []).map(lm => lm.map(q => ({ x: q.x, y: q.y, z: q.z })));
  } catch (err) {
    console.error(err);
    return [];
  }
}
