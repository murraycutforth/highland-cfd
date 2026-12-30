// Streamlines for the 3D view: reads the 3D wind (flow3d.py writes it), traces lines through it
// and draws them. Positions are local metres: x east, y north, z above sea level.
// Wind is a fraction of the forecast summit-height wind.
import * as THREE from "three";

// ---------------------------------------------------------------- data
export async function decodeFlow(buf) {
  const n = new DataView(buf).getUint32(0, true);
  const f = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, n)));
  const gz = new Blob([new Uint8Array(buf, 4 + n)]).stream().pipeThrough(new DecompressionStream("gzip"));
  const b = new Uint8Array(await new Response(gz).arrayBuffer()), N = f.nx * f.ny;
  const layer = (a, step, base) => {               // row-wise differences, low bytes then high bytes
    const out = new Float32Array(N), o = 2 * N * a;
    for (let i = 0, q = 0; i < N; i++) {
      if (i % f.nx === 0) q = 0;
      q = ((q + (b[o + i] | (b[o + N + i] << 8))) << 16) >> 16;
      out[i] = q * step + base;
    }
    return out;
  };
  f.ground = layer(0, f.z_step, f.z_base);
  f.wind = f.agl.map((_, l) => [0, 1, 2].map((c) => layer(1 + 3 * l + c, f.step, 0)));
  f.w = (f.nx - 1) * f.res; f.h = (f.ny - 1) * f.res;
  return f;
}

export const inside = (f, x, y) => x >= f.x0 && y >= f.y0 && x < f.x0 + f.w && y < f.y0 + f.h;

export function groundAt(f, x, y) {
  const gx = Math.min(Math.max((x - f.x0) / f.res, 0), f.nx - 1.001), gy = Math.min(Math.max((y - f.y0) / f.res, 0), f.ny - 1.001);
  const i = Math.floor(gx), j = Math.floor(gy), a = gx - i, b = gy - j, k = j * f.nx + i, h = f.ground;
  return (h[k] * (1 - a) + h[k + 1] * a) * (1 - b) + (h[k + f.nx] * (1 - a) + h[k + f.nx + 1] * a) * b;
}

// Wind at a point, or null outside the box or below the ground.
export function windAt(f, x, y, z) {
  if (!inside(f, x, y)) return null;
  const h = z - groundAt(f, x, y), A = f.agl, L = A.length;
  if (!(h >= 0 && h <= A[L - 1])) return null;
  let l = 0;
  while (l < L - 1 && h > A[l]) l++;               // between level l-1 and l; below the first level the wind falls to zero
  const lo = l ? A[l - 1] : 0, c = (h - lo) / (A[l] - lo), n = f.nx;
  const gx = (x - f.x0) / f.res, gy = (y - f.y0) / f.res, i = Math.floor(gx), j = Math.floor(gy), a = gx - i, b = gy - j, k = j * n + i;
  const w = [(1 - a) * (1 - b), a * (1 - b), (1 - a) * b, a * b];
  const at = (v) => v[k] * w[0] + v[k + 1] * w[1] + v[k + n] * w[2] + v[k + n + 1] * w[3];
  return [0, 1, 2].map((q) => at(f.wind[l][q]) * c + (l ? at(f.wind[l - 1][q]) * (1 - c) : 0));
}

// ---------------------------------------------------------------- tracing
const STEP = 12;                                   // metres per integration step
const add = (p, v, s) => [p[0] + v[0] * s, p[1] + v[1] * s, p[2] + v[2] * s];

function half(f, p, sign, maxLen, maxTime) {
  const pts = [];
  for (let t = 0, len = 0; len < maxLen && Math.abs(t) < maxTime; len += STEP) {
    const v = windAt(f, ...p);
    if (!v) break;
    const s = Math.hypot(...v);
    pts.push([...p, t, s, v[2]]);
    if (s < 0.004) break;
    const h = (sign * STEP) / s;                   // fourth-order Runge-Kutta
    const v2 = windAt(f, ...add(p, v, h / 2)); if (!v2) break;
    const v3 = windAt(f, ...add(p, v2, h / 2)); if (!v3) break;
    const v4 = windAt(f, ...add(p, v3, h)); if (!v4) break;
    p = p.map((c, q) => c + (h / 6) * (v[q] + 2 * v2[q] + 2 * v3[q] + v4[q]));
    t += h;
  }
  return pts;
}

// Points [x, y, z, time, speed, vertical speed] along the line through p. Time is metres per unit of
// relative wind: divide by the summit wind in m/s to get seconds.
export function trace(f, p, { back = 12000, ahead = 12000, maxTime = 60000 } = {}) {
  return [...half(f, p, -1, back, maxTime).slice(1).reverse(), ...half(f, p, 1, ahead, maxTime)];
}

const lift = (f, x, y, h) => [x, y, groundAt(f, x, y) + h];
const long = (lines) => lines.filter((l) => l.length > 12);

// Lines crossing the tops: starts on a line through `top`, square to the wind.
export function overTheTops(f, top) {
  const a = f.direction * Math.PI / 180, cx = Math.cos(a), cy = -Math.sin(a), out = [];
  for (const h of [40, 150, 350]) for (let s = -2500; s <= 2500; s += 125) {
    const o = s + (h === 150 ? 60 : 0), x = top.x + o * cx, y = top.y + o * cy;
    if (inside(f, x, y)) out.push(trace(f, lift(f, x, y, h), { maxTime: 13000 }));
  }
  return long(out);
}

// Lines through the air close to the crags, box = [x0, y0, x1, y1].
export function nearCrags(f, box) {
  const out = [], gap = Math.max(170, Math.sqrt((box[2] - box[0]) * (box[3] - box[1]) / 100));   // wider in big areas
  for (const h of [25, 90]) for (let x = box[0]; x <= box[2]; x += gap) for (let y = box[1]; y <= box[3]; y += gap)
    if (inside(f, x, y)) out.push(trace(f, lift(f, x + (h === 90 ? gap / 2 : 0), y, h), { back: 1500, ahead: 2800 }));
  return long(out);
}

// Lines through a spot the user clicked, from 10 to 160 m above the ground.
export function release(f, x, y) {
  const out = [];
  for (const h of [10, 40, 90, 160]) for (const [dx, dy] of [[0, 0], [45, 0], [-45, 0], [0, 45], [0, -45]])
    if (inside(f, x + dx, y + dy)) out.push(trace(f, lift(f, x + dx, y + dy, h)));
  return long(out);
}

// ---------------------------------------------------------------- drawing
export const SPEED = ["#5a62c8", "#2f9fd0", "#49cfa0", "#c9e66b", "#fff6c9"], SPEED_MAX = 1.5;   // still air to strong wind
export const RISE = ["#3f8cff", "#7fb0ea", "#a9b3b5", "#f0a56a", "#ff6a2b"], RISE_MAX = 0.35;    // sinking to rising
const rgb = (cs) => cs.map((c) => new THREE.Color(c).convertLinearToSRGB());

export const uniforms = {
  clock: { value: 0 }, wind: { value: 18 }, mode: { value: 0 }, vex: { value: 1 }, px: { value: new THREE.Vector2(1, 1) },
  speedMax: { value: SPEED_MAX }, riseMax: { value: RISE_MAX }, speedCol: { value: rgb(SPEED) }, riseCol: { value: rgb(RISE) },
};

// Each piece of a line is a thin quad facing the camera; bright pulses run along it at the air's own speed.
const vertexShader = `
attribute vec4 a; attribute vec4 b; attribute vec4 val; attribute vec2 info;
uniform vec2 px; uniform float wind; uniform float vex;
varying float vT; varying vec2 vV; varying float vPhase; varying float vFade;
void main() {
  vec4 A = projectionMatrix * modelViewMatrix * vec4(a.xy, a.z * vex, 1.0);
  vec4 B = projectionMatrix * modelViewMatrix * vec4(b.xy, b.z * vex, 1.0);
  if (A.w < 0.05 || B.w < 0.05) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec2 d = (B.xy / B.w - A.xy / A.w) * px;
  d = length(d) > 1e-4 ? normalize(d) : vec2(1.0, 0.0);
  vec4 P = position.x < 0.5 ? A : B;
  P.xy += vec2(-d.y, d.x) * position.y * info.y / px * P.w;
  gl_Position = P;
  vT = mix(a.w, b.w, position.x) / wind;
  vV = mix(val.xy, val.zw, position.x);
  vPhase = info.x;
  vFade = clamp(1.25 - P.w / 22.0, 0.3, 1.0);
}`;
const fragmentShader = `
uniform float clock; uniform float mode; uniform float speedMax; uniform float riseMax;
uniform vec3 speedCol[5]; uniform vec3 riseCol[5];
varying float vT; varying vec2 vV; varying float vPhase; varying float vFade;
vec3 ramp(vec3 c[5], float t) {
  t = clamp(t, 0.0, 1.0) * 4.0;
  if (t < 1.0) return mix(c[0], c[1], t);
  if (t < 2.0) return mix(c[1], c[2], t - 1.0);
  if (t < 3.0) return mix(c[2], c[3], t - 2.0);
  return mix(c[3], c[4], t - 3.0);
}
void main() {
  float q = fract((clock - vT) / 150.0 + vPhase);
  float pulse = exp(-q * 9.0) * smoothstep(0.0, 0.01, q);
  if (mode > 1.5) { gl_FragColor = vec4(mix(vec3(0.07), vec3(1.0), smoothstep(0.25, 0.6, pulse)), (0.5 + 0.5 * pulse) * vFade); return; }
  vec3 c = mode < 0.5 ? ramp(speedCol, vV.x / speedMax) : ramp(riseCol, 0.5 + 0.5 * vV.y / riseMax);
  gl_FragColor = vec4(mix(c, vec3(1.0), pulse * 0.35), (0.42 + 0.58 * pulse) * vFade);
}`;
const quad = new Float32Array([0, -1, 0, 1, -1, 0, 1, 1, 0, 0, 1, 0]);

// flat(x, y, z) gives scene units without vertical exaggeration; the shader applies that.
export function ribbons(lines, width, flat) {
  const n = lines.reduce((s, l) => s + l.length - 1, 0);
  const a = new Float32Array(4 * n), b = new Float32Array(4 * n), val = new Float32Array(4 * n), info = new Float32Array(2 * n);
  let k = 0;
  lines.forEach((pts, m) => {
    for (let i = 0; i + 1 < pts.length; i++, k++) {
      const p = pts[i], q = pts[i + 1];
      a.set([...flat(p[0], p[1], p[2]), p[3]], 4 * k); b.set([...flat(q[0], q[1], q[2]), q[3]], 4 * k);
      val.set([p[4], p[5], q[4], q[5]], 4 * k); info.set([(m * 0.618034) % 1, width], 2 * k);
    }
  });
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(quad, 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  for (const [name, d, s] of [["a", a, 4], ["b", b, 4], ["val", val, 4], ["info", info, 2]]) g.setAttribute(name, new THREE.InstancedBufferAttribute(d, s));
  const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({ uniforms, vertexShader, fragmentShader, transparent: true, depthWrite: false, side: THREE.DoubleSide }));
  mesh.frustumCulled = false;
  return mesh;
}
