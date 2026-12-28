const VS = `#version 300 es
in vec2 aPos;
uniform float uFlip;
out vec2 vUv;
void main() {
  vUv = vec2(aPos.x * 0.5 + 0.5, 0.5 + aPos.y * 0.5 * uFlip);
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

const FS_BILATERAL = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uTex;
uniform vec2 uTexel;
uniform vec2 uDir;
uniform float uSpread;
uniform float uRange;
out vec4 outColor;
void main() {
  vec3 c0 = texture(uTex, vUv).rgb;
  vec3 sum = c0;
  float wsum = 1.0;
  float inv = 1.0 / (2.0 * uRange * uRange);
  for (int i = 1; i <= 7; i++) {
    float fi = float(i);
    float ws = exp(-fi * fi / 24.0);
    vec2 o = uDir * uTexel * fi * uSpread;
    vec3 a = texture(uTex, vUv + o).rgb;
    vec3 b = texture(uTex, vUv - o).rgb;
    vec3 da = a - c0, db = b - c0;
    float wa = ws * exp(-dot(da, da) * inv);
    float wb = ws * exp(-dot(db, db) * inv);
    sum += a * wa + b * wb;
    wsum += wa + wb;
  }
  outColor = vec4(sum / wsum, 1.0);
}`;

const FS_BLUR = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uTex;
uniform vec2 uTexel;
uniform vec2 uDir;
uniform float uSpread;
out vec4 outColor;
void main() {
  vec3 sum = texture(uTex, vUv).rgb * 0.1585;
  float w[6] = float[6](0.1465, 0.1157, 0.0784, 0.0456, 0.0228, 0.0098);
  for (int i = 0; i < 6; i++) {
    vec2 o = uDir * uTexel * float(i + 1) * uSpread;
    sum += (texture(uTex, vUv + o).rgb + texture(uTex, vUv - o).rgb) * w[i];
  }
  outColor = vec4(sum / 0.8961, 1.0);
}`;

const FS_MAIN = `#version 300 es
precision highp float;
precision highp sampler3D;
in vec2 vUv;
uniform sampler2D uVideo;
uniform sampler2D uSmoothTex;
uniform sampler2D uBlurTex;
uniform sampler2D uSkin;
uniform sampler2D uFeat;
uniform sampler2D uSeg;
uniform sampler2D uBg;
uniform sampler3D uLut;
uniform vec2 uRes;
uniform vec2 uBgScale;
uniform vec2 uSegTexel;
uniform float uMirror;
uniform float uSplit;
uniform int uEyeN;
uniform vec4 uEye[8];
uniform int uSlimN;
uniform vec4 uSlim[8];
uniform float uSlimR[8];
uniform float uBeauty;
uniform float uSmooth;
uniform float uWhite;
uniform float uRosy;
uniform float uLip;
uniform int uBgMode;
uniform float uEdge;
uniform float uSegOn;
uniform float uExposure;
uniform float uContrast;
uniform float uSaturation;
uniform float uWarmth;
uniform float uLutMix;
uniform float uLutSize;
uniform float uGrain;
uniform float uVignette;
uniform float uTime;
uniform int uDebug;
out vec4 outColor;

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float segAt(vec2 uv) {
  float m = texture(uSeg, uv).r * 0.25;
  m += texture(uSeg, uv + vec2(uSegTexel.x, 0.0)).r * 0.125;
  m += texture(uSeg, uv - vec2(uSegTexel.x, 0.0)).r * 0.125;
  m += texture(uSeg, uv + vec2(0.0, uSegTexel.y)).r * 0.125;
  m += texture(uSeg, uv - vec2(0.0, uSegTexel.y)).r * 0.125;
  m += texture(uSeg, uv + uSegTexel).r * 0.0625;
  m += texture(uSeg, uv - uSegTexel).r * 0.0625;
  m += texture(uSeg, uv + vec2(uSegTexel.x, -uSegTexel.y)).r * 0.0625;
  m += texture(uSeg, uv + vec2(-uSegTexel.x, uSegTexel.y)).r * 0.0625;
  return m;
}

vec2 warp(vec2 p) {
  vec2 px = p * uRes;
  for (int i = 0; i < 8; i++) {
    if (i >= uSlimN) break;
    vec4 s = uSlim[i];
    vec2 d = px - s.xy;
    float r = uSlimR[i];
    float dd = dot(d, d) / (r * r);
    if (dd < 1.0) {
      float w = 1.0 - dd;
      px -= s.zw * w * w;
    }
  }
  for (int i = 0; i < 8; i++) {
    if (i >= uEyeN) break;
    vec4 e = uEye[i];
    vec2 d = px - e.xy;
    float dd = dot(d, d) / (e.z * e.z);
    if (dd < 1.0) {
      float k = 1.0 - e.w * (1.0 - dd) * (1.0 - dd);
      px = e.xy + d * k;
    }
  }
  return px / uRes;
}

vec3 adjust(vec3 c) {
  c *= exp2(uExposure);
  c = (c - 0.5) * uContrast + 0.5;
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = mix(vec3(l), c, uSaturation);
  c += vec3(0.06, 0.01, -0.06) * uWarmth;
  return clamp(c, 0.0, 1.0);
}

void main() {
  vec2 s = vUv;
  vec2 p = uMirror > 0.5 ? vec2(1.0 - s.x, s.y) : s;
  if (s.x < uSplit) {
    outColor = vec4(texture(uVideo, p).rgb, 1.0);
    return;
  }
  vec2 src = warp(p);
  vec3 col = texture(uVideo, src).rgb;
  vec3 c = col;
  float skin = texture(uSkin, src).r * uBeauty;
  vec4 feat = texture(uFeat, src) * uBeauty;
  if (uSmooth > 0.0 && skin > 0.001) {
    vec3 sm = texture(uSmoothTex, src).rgb;
    c = mix(c, sm, skin * uSmooth);
    c += (col - sm) * skin * uSmooth * 0.18;
  }
  if (uWhite > 0.0) {
    float beta = 1.0 + uWhite * 5.0;
    vec3 w = log(c * (beta - 1.0) + 1.0) / log(beta);
    c = mix(c, w, clamp(skin * 1.1, 0.0, 1.0));
  }
  if (uRosy > 0.0) {
    vec3 rosy = mix(c, c * vec3(1.02, 0.8, 0.84) + vec3(0.07, 0.0, 0.02), 0.85);
    c = mix(c, rosy, clamp(feat.r * uRosy, 0.0, 1.0));
  }
  if (uLip > 0.0) {
    float l = dot(c, vec3(0.299, 0.587, 0.114));
    vec3 lip = clamp(vec3(0.78, 0.16, 0.26) * (l * 1.6 + 0.15), 0.0, 1.0);
    lip = mix(lip, c, 0.25);
    c = mix(c, lip, clamp(feat.g * uLip * 0.8, 0.0, 1.0));
  }
  float person = 1.0;
  if (uSegOn > 0.5) {
    float m = segAt(src);
    person = smoothstep(0.5 - uEdge, 0.5 + uEdge, m);
    if (uBgMode == 1) {
      vec3 bg = texture(uBlurTex, src).rgb;
      c = mix(bg, c, person);
    } else if (uBgMode == 2) {
      vec2 bgUv = (s - 0.5) * uBgScale + 0.5;
      vec3 bg = texture(uBg, bgUv).rgb;
      c = mix(bg, c, person);
    }
  }
  c = adjust(c);
  if (uLutMix > 0.0) {
    vec3 lc = texture(uLut, c * ((uLutSize - 1.0) / uLutSize) + 0.5 / uLutSize).rgb;
    c = mix(c, lc, uLutMix);
  }
  if (uVignette > 0.0) {
    vec2 q = s - 0.5;
    float v = smoothstep(0.85, 0.2, length(q * vec2(1.0, uRes.y / uRes.x) * 1.35));
    c *= mix(1.0, v, uVignette);
  }
  if (uGrain > 0.0) {
    float n = hash(s * uRes + fract(uTime) * 91.7) - 0.5;
    c += n * uGrain * 0.16;
  }
  if (uDebug == 1) {
    c = mix(c * 0.35, vec3(1.0, 0.55, 0.4), skin) + vec3(feat.r, feat.g * 0.2, feat.g) * 0.6;
  } else if (uDebug == 2) {
    float m = uSegOn > 0.5 ? segAt(src) : 0.0;
    c = mix(c * 0.25, vec3(0.35, 0.85, 0.6), m * 0.85);
  }
  outColor = vec4(clamp(c, 0.0, 1.0), 1.0);
}`;

function compile(gl, type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
  return sh;
}

function program(gl, fs) {
  const p = gl.createProgram();
  gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, VS));
  gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fs));
  gl.bindAttribLocation(p, 0, 'aPos');
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  const uniforms = {};
  const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < n; i++) {
    const info = gl.getActiveUniform(p, i);
    const name = info.name.replace(/\[0\]$/, '');
    uniforms[name] = gl.getUniformLocation(p, info.name);
  }
  return { p, u: uniforms };
}

export class Renderer {
  constructor(canvas) {
    const gl = canvas.getContext('webgl2', { preserveDrawingBuffer: true, premultipliedAlpha: false, antialias: false });
    if (!gl) throw new Error('เบราว์เซอร์นี้ไม่รองรับ WebGL2');
    this.gl = gl;
    this.canvas = canvas;
    this.progMain = program(gl, FS_MAIN);
    this.progBil = program(gl, FS_BILATERAL);
    this.progBlur = program(gl, FS_BLUR);
    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.tex = {
      video: this.makeTex(),
      skin: this.makeTex(),
      feat: this.makeTex(),
      seg: this.makeTex(),
      bg: this.makeTex()
    };
    for (const k of ['skin', 'feat', 'seg', 'bg']) this.upload(k, new Uint8Array([0, 0, 0, 255]), 1, 1);
    this.lutTex = gl.createTexture();
    this.lutSize = 2;
    this.targets = {};
    this.w = 0;
    this.h = 0;
  }

  makeTex() {
    const gl = this.gl;
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  upload(name, src, w, h) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.tex[name]);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    if (src instanceof Uint8Array) {
      const ch = src.length / (w * h);
      const fmt = ch === 1 ? gl.RED : gl.RGBA;
      const ifmt = ch === 1 ? gl.R8 : gl.RGBA8;
      gl.texImage2D(gl.TEXTURE_2D, 0, ifmt, w, h, 0, fmt, gl.UNSIGNED_BYTE, src);
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
    }
  }

  setLut(lut) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_3D, this.lutTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, lut.size, lut.size, lut.size, 0, gl.RGBA, gl.UNSIGNED_BYTE, lut.data);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, p, gl.CLAMP_TO_EDGE);
    this.lutSize = lut.size;
  }

  target(name, w, h) {
    const gl = this.gl;
    let t = this.targets[name];
    if (t && t.w === w && t.h === h) return t;
    if (t) {
      gl.deleteTexture(t.tex);
      gl.deleteFramebuffer(t.fb);
    }
    const tex = this.makeTex();
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    t = { tex, fb, w, h };
    this.targets[name] = t;
    return t;
  }

  pass(prog, out, inputTex, setup) {
    const gl = this.gl;
    gl.useProgram(prog.p);
    gl.bindFramebuffer(gl.FRAMEBUFFER, out ? out.fb : null);
    gl.viewport(0, 0, out ? out.w : this.canvas.width, out ? out.h : this.canvas.height);
    gl.uniform1f(prog.u.uFlip, out ? 1 : -1);
    if (inputTex) {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, inputTex);
      gl.uniform1i(prog.u.uTex, 0);
    }
    setup(gl, prog.u);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  separable(prog, src, a, b, spread, extra) {
    this.pass(prog, a, src, (gl, u) => {
      gl.uniform2f(u.uTexel, 1 / a.w, 1 / a.h);
      gl.uniform2f(u.uDir, 1, 0);
      gl.uniform1f(u.uSpread, spread);
      if (extra) extra(gl, u);
    });
    this.pass(prog, b, a.tex, (gl, u) => {
      gl.uniform2f(u.uTexel, 1 / b.w, 1 / b.h);
      gl.uniform2f(u.uDir, 0, 1);
      gl.uniform1f(u.uSpread, spread);
      if (extra) extra(gl, u);
    });
  }

  render(source, sw, sh, st) {
    const gl = this.gl;
    if (this.canvas.width !== sw || this.canvas.height !== sh) {
      this.canvas.width = sw;
      this.canvas.height = sh;
    }
    gl.bindVertexArray(this.vao);
    this.upload('video', source);
    let smoothTex = this.tex.video;
    if (st.beauty && st.smooth > 0) {
      const hw = Math.max(1, Math.round(sw / 2)), hh = Math.max(1, Math.round(sh / 2));
      const a = this.target('bilA', hw, hh), b = this.target('bilB', hw, hh);
      const range = 0.06 + st.smooth * 0.1;
      this.separable(this.progBil, this.tex.video, a, b, 1.0 + st.smooth * 0.8, (g, u) => g.uniform1f(u.uRange, range));
      this.separable(this.progBil, b.tex, a, b, 0.7, (g, u) => g.uniform1f(u.uRange, range * 0.8));
      smoothTex = b.tex;
    }
    let blurTex = this.tex.video;
    if (st.segOn && st.bgMode === 1) {
      const qw = Math.max(1, Math.round(sw / 4)), qh = Math.max(1, Math.round(sh / 4));
      const a = this.target('blA', qw, qh), b = this.target('blB', qw, qh);
      const spread = 0.6 + st.bgBlur * 2.4;
      this.separable(this.progBlur, this.tex.video, a, b, spread);
      this.separable(this.progBlur, b.tex, a, b, spread * 1.4);
      blurTex = b.tex;
    }
    const m = this.progMain;
    this.pass(m, null, null, (g, u) => {
      const bind = (unit, tex, name, kind = g.TEXTURE_2D) => {
        g.activeTexture(g.TEXTURE0 + unit);
        g.bindTexture(kind, tex);
        g.uniform1i(u[name], unit);
      };
      bind(0, this.tex.video, 'uVideo');
      bind(1, smoothTex, 'uSmoothTex');
      bind(2, blurTex, 'uBlurTex');
      bind(3, this.tex.skin, 'uSkin');
      bind(4, this.tex.feat, 'uFeat');
      bind(5, this.tex.seg, 'uSeg');
      bind(6, this.tex.bg, 'uBg');
      bind(7, this.lutTex, 'uLut', g.TEXTURE_3D);
      g.uniform2f(u.uRes, sw, sh);
      g.uniform2f(u.uBgScale, st.bgScale[0], st.bgScale[1]);
      g.uniform2f(u.uSegTexel, st.segTexel[0], st.segTexel[1]);
      g.uniform1f(u.uMirror, st.mirror ? 1 : 0);
      g.uniform1f(u.uSplit, st.compare ? st.split : -1);
      g.uniform1i(u.uEyeN, st.eyes.length / 4);
      if (st.eyes.length) g.uniform4fv(u.uEye, st.eyes);
      g.uniform1i(u.uSlimN, st.slim.length / 4);
      if (st.slim.length) {
        g.uniform4fv(u.uSlim, st.slim);
        g.uniform1fv(u.uSlimR, st.slimR);
      }
      g.uniform1f(u.uBeauty, st.beauty ? 1 : 0);
      g.uniform1f(u.uSmooth, st.smooth);
      g.uniform1f(u.uWhite, st.white);
      g.uniform1f(u.uRosy, st.rosy);
      g.uniform1f(u.uLip, st.lip);
      g.uniform1i(u.uBgMode, st.bgMode);
      g.uniform1f(u.uEdge, 0.04 + st.edge * 0.3);
      g.uniform1f(u.uSegOn, st.segOn ? 1 : 0);
      g.uniform1f(u.uExposure, st.exposure);
      g.uniform1f(u.uContrast, st.contrast);
      g.uniform1f(u.uSaturation, st.saturation);
      g.uniform1f(u.uWarmth, st.warmth);
      g.uniform1f(u.uLutMix, st.lutMix);
      g.uniform1f(u.uLutSize, this.lutSize);
      g.uniform1f(u.uGrain, st.grain);
      g.uniform1f(u.uVignette, st.vignette);
      g.uniform1f(u.uTime, st.time);
      g.uniform1i(u.uDebug, st.debug);
    });
  }
}
