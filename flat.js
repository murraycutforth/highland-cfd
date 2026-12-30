// 2D wind map (the default view): grey relief tinted by the wind, with air moving along flow lines.
// Drawn from the site's own 30 m terrain and results; x and y are local metres, as in the 3D view.
(() => {
const $ = (id) => document.getElementById(id);
const host = $("view2d"), [base, top2] = host.querySelectorAll("canvas"), readout = $("read2d");
const SIDES = ["north", "north-north-east", "north-east", "east-north-east", "east", "east-south-east", "south-east", "south-south-east",
  "south", "south-south-west", "south-west", "west-south-west", "west", "west-north-west", "north-west", "north-north-west"];
const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const CALM_TO_WINDY = ["#fbf7d5", "#b5dfb9", "#5cb9b8", "#3580b8", "#33348a"], STEADY_TO_GUSTY = ["#fbf6e6", "#f6cf94", "#e8925a", "#bb4a4a", "#5f2150"];
const FIELDS = {     // `max` is in the units of the stored grid: speed relative to the forecast, or turbulence intensity
  speed: { grid: "s", max: 1.5, ramp: CALM_TO_WINDY, label: "Wind speed 10 m above ground (mph)", tick: (v) => v * last.speed },
  ratio: { grid: "s", max: 1.5, ramp: CALM_TO_WINDY, label: "Exposure: % of forecast summit-height wind", tick: (v) => v * 100 },
  ti: { grid: "ti", max: 0.6, ramp: STEADY_TO_GUSTY, label: "Turbulence intensity (%) – gustiness proxy", tick: (v) => v * 100 },
};
const UP = 5;        // relief pixels per terrain cell (6 m)

let last = {}, active = false, terrain = null, wind = null, windKey = null, ticket = 0;
let relief = null, tint = null, lines = [], linesKey = null, hover = null, pin = null, pinTicket = 0;
let moving = !matchMedia("(prefers-reduced-motion: reduce)").matches, running = false, drawnAt = 0, queued = false;
const V = { x: 0, y: 0, m: 5 };          // view centre and metres per screen pixel
let W = 1, H = 1, dpr = 1;
const px = (x, y) => [(x - V.x) / V.m + W / 2, (V.y - y) / V.m + H / 2];
const metres = (a, b) => [(a - W / 2) * V.m + V.x, V.y - (b - H / 2) * V.m];

// ---------------------------------------------------------------- data
const bytes = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0)).buffer;
function sample(grid, x, y) {            // bilinear; NaN outside the area
  const { nx, ny, x0, y1, res } = terrain, c = (x - x0) / res, r = (y1 - y) / res;
  if (!(c >= 0 && r >= 0 && c < nx - 1 && r < ny - 1)) return NaN;
  const i = r | 0, j = c | 0, a = r - i, b = c - j, k = i * nx + j;
  return (grid[k] * (1 - b) + grid[k + 1] * b) * (1 - a) + (grid[k + nx] * (1 - b) + grid[k + nx + 1] * b) * a;
}

async function loadTerrain(id) {
  const t = await (await fetch(`/api/terrain3d?site_id=${id}`)).json();
  t.id = id;
  t.z = new Float32Array(bytes(t.z));
  t.x1 = t.x0 + (t.nx - 1) * t.res; t.y0 = t.y1 - (t.ny - 1) * t.res;
  return t;
}

function upsample(z, nx, ny) {           // Catmull-Rom, UP pixels per cell, so the relief has no visible facets
  const w = (nx - 1) * UP + 1, h = (ny - 1) * UP + 1;
  const K = Array.from({ length: UP }, (_, i) => { const t = i / UP; return [((2 - t) * t - 1) * t / 2, ((3 * t - 5) * t * t + 2) / 2, ((4 - 3 * t) * t + 1) * t / 2, (t - 1) * t * t / 2]; });
  const mid = new Float32Array(w * ny), out = new Float32Array(w * h), cl = (v, n) => (v < 0 ? 0 : v >= n ? n - 1 : v);
  for (let r = 0; r < ny; r++) for (let c = 0; c < w; c++) {
    const j = (c / UP) | 0, k = K[c % UP], o = r * nx;
    mid[r * w + c] = k[0] * z[o + cl(j - 1, nx)] + k[1] * z[o + j] + k[2] * z[o + cl(j + 1, nx)] + k[3] * z[o + cl(j + 2, nx)];
  }
  for (let r = 0; r < h; r++) {
    const i = (r / UP) | 0, k = K[r % UP], a = cl(i - 1, ny) * w, b = i * w, d = cl(i + 1, ny) * w, e = cl(i + 2, ny) * w;
    for (let c = 0; c < w; c++) out[r * w + c] = k[0] * mid[a + c] + k[1] * mid[b + c] + k[2] * mid[d + c] + k[3] * mid[e + c];
  }
  return [out, w, h];
}

function makeRelief() {                  // light from the north-west; contours every 50 m, heavier every 200 m
  const [z, w, h] = upsample(terrain.z, terrain.nx, terrain.ny), d = 2 * terrain.res / UP;
  const c = document.createElement("canvas"); c.width = w; c.height = h;
  const g = c.getContext("2d"), im = g.createImageData(w, h), q = im.data;
  for (let r = 0, k = 0; r < h; r++) for (let j = 0; j < w; j++, k++) {
    const up = r ? k - w : k, dn = r < h - 1 ? k + w : k, lf = j ? k - 1 : k, rt = j < w - 1 ? k + 1 : k;
    const gx = (z[rt] - z[lf]) / d, gy = (z[up] - z[dn]) / d;
    const s = (gx * 0.5 - gy * 0.5 + Math.SQRT1_2) / Math.sqrt(1 + gx * gx + gy * gy);
    let v = 150 + 105 * Math.pow(Math.min(1, Math.max(0, s)), 0.8);
    const a = Math.floor(z[k] / 50), b = Math.floor(z[rt] / 50), e = Math.floor(z[dn] / 50);
    if (a !== b || a !== e) { v *= 0.9; if (a >> 2 !== b >> 2 || a >> 2 !== e >> 2) v *= 0.72; }
    q[4 * k] = q[4 * k + 1] = q[4 * k + 2] = v; q[4 * k + 3] = 255;
  }
  g.putImageData(im, 0, 0);
  return c;
}

// Outside the focus area the mesh cells are bigger than the grid and show up as a check pattern.
// Smooth the colours there (about 30 m, as the other views do); inside, leave them as computed.
function calmed(a) {
  const { nx, ny, x0, y1, res, focus: [fa, fb, fc, fd] } = terrain, G = [0.4, 0.2424, 0.054, 0.0044];
  const cl = (v, n) => (v < 0 ? 0 : v >= n ? n - 1 : v), mid = new Float32Array(a.length), out = new Float32Array(a.length);
  for (let r = 0, k = 0; r < ny; r++) for (let c = 0; c < nx; c++, k++) {
    let v = G[0] * a[k]; for (let t = 1; t < 4; t++) v += G[t] * (a[r * nx + cl(c - t, nx)] + a[r * nx + cl(c + t, nx)]); mid[k] = v;
  }
  for (let r = 0, k = 0; r < ny; r++) for (let c = 0; c < nx; c++, k++) {
    let v = G[0] * mid[k]; for (let t = 1; t < 4; t++) v += G[t] * (mid[cl(r - t, ny) * nx + c] + mid[cl(r + t, ny) * nx + c]);
    const x = x0 + c * res, y = y1 - r * res, w = Math.min(1, Math.max(0, fa - x, x - fc, fb - y, y - fd) / 300);
    out[k] = a[k] + (v / 1.0032 - a[k]) * w;
  }
  return out;
}

function makeTint() {
  if (!wind) { tint = null; return; }
  const f = FIELDS[last.field], a = calmed(wind[f.grid]), R = f.ramp.map(hex), n = R.length - 1;
  tint = document.createElement("canvas"); tint.width = terrain.nx; tint.height = terrain.ny;
  const g = tint.getContext("2d"), im = g.createImageData(terrain.nx, terrain.ny);
  for (let k = 0; k < a.length; k++) {
    const t = Math.min(0.9999, Math.max(0, a[k] / f.max)) * n, i = t | 0, b = t - i;
    for (let c = 0; c < 3; c++) im.data[4 * k + c] = R[i][c] + (R[i + 1][c] - R[i][c]) * b;
    im.data[4 * k + 3] = 255;
  }
  g.putImageData(im, 0, 0);
}

// Flow lines from evenly spread points. Equal time steps, so faster air makes longer lines.
function trace() {
  if (!wind) { lines = []; linesKey = null; return; }
  const level = Math.max(-1, Math.min(3, Math.round(Math.log2(V.m * 34 / 170)))), key = `${windKey}/${level}`;
  if (key === linesKey) return;
  linesKey = key; lines = [];
  const gap = 170 * 2 ** level, sub = Math.max(1, 2 ** level), dt = 22 * 2 ** level / sub, { u, v } = wind, { x0, x1, y0, y1 } = terrain;
  let row = 0;
  for (let y = y0 + gap / 2; y < y1; y += gap) for (let x = x0 + gap / 2 + ((row++ % 2) * gap) / 2; x < x1; x += gap) {
    let q = [[x, y]];
    for (const s of [-1, 1]) {
      let a = x, b = y;
      const o = [], h = s * dt;
      walk: for (let i = 0; i < 14; i++) {
        for (let n = 0; n < sub; n++) {
          const ua = sample(u, a, b), va = sample(v, a, b);
          if (!(ua * ua + va * va > 1e-4)) break walk;
          const ub = sample(u, a + ua * h / 2, b + va * h / 2), vb = sample(v, a + ua * h / 2, b + va * h / 2);
          if (Number.isNaN(ub)) break walk;
          a += ub * h; b += vb * h;
        }
        o.push([a, b]);
      }
      q = s < 0 ? o.reverse().concat(q) : q.concat(o);
    }
    if (q.length > 3) lines.push({ q, reach: gap * 3, x, y, p: (x * 7.13 + y * 3.77) % q.length });
  }
}

// ---------------------------------------------------------------- drawing
function fit() {                         // the site's focus area, with a little room round it
  const [a, b, c, d] = terrain.focus;
  V.x = (a + c) / 2; V.y = (b + d) / 2;
  V.m = 1.08 * Math.max((c - a) / W, (d - b) / H);
  limit();
}
function limit() {
  const { x0, x1, y0, y1 } = terrain;
  V.m = Math.min(Math.max(x1 - x0, y1 - y0) / Math.min(W, H), Math.max(1, V.m));
  V.x = Math.min(x1, Math.max(x0, V.x)); V.y = Math.min(y1, Math.max(y0, V.y));
}
function size() {
  const w = host.clientWidth, h = host.clientHeight;
  if (!w || !h) return false;
  W = w; H = h; dpr = Math.min(window.devicePixelRatio || 1, 2);
  for (const c of [base, top2]) {
    if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) { c.width = Math.round(W * dpr); c.height = Math.round(H * dpr); }
  }
  return true;
}
function redraw() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => { queued = false; draw(); });
}
function draw() {
  if (!active || !terrain || !size()) return;
  const g = base.getContext("2d"), r = terrain.res;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.globalCompositeOperation = "source-over";
  g.fillStyle = "#e9e8e4"; g.fillRect(0, 0, W, H);
  g.imageSmoothingQuality = "high";
  const [a, b] = px(terrain.x0, terrain.y1), w = (terrain.x1 - terrain.x0) / V.m, h = (terrain.y1 - terrain.y0) / V.m, e = r / 2 / V.m;
  g.save();
  g.beginPath(); g.rect(a, b, w, h); g.clip();
  g.drawImage(relief, a, b, w, h);
  if (tint) { g.globalCompositeOperation = "multiply"; g.drawImage(tint, a - e, b - e, w + 2 * e, h + 2 * e); }
  g.restore();
  trace();
  if (last.arrows && lines.length) {
    g.globalCompositeOperation = "source-over"; g.lineCap = g.lineJoin = "round";
    g.beginPath();
    for (const l of seen()) path(g, l.q, 0, l.q.length - 1);
    g.strokeStyle = "rgba(20,25,30,.42)"; g.lineWidth = 1; g.stroke();
  }
  drawTop(performance.now());
}
const seen = () => {
  const [a, d] = metres(0, 0), [c, b] = metres(W, H);
  return lines.filter((l) => l.x > a - l.reach && l.x < c + l.reach && l.y > b - l.reach && l.y < d + l.reach);
};
function path(g, q, a, b) {
  const at = (z) => { const k = Math.min(q.length - 1, Math.max(0, z)), i = k | 0, m = q[i], n = q[Math.min(q.length - 1, i + 1)]; return px(m[0] + (n[0] - m[0]) * (k - i), m[1] + (n[1] - m[1]) * (k - i)); };
  g.moveTo(...at(a));
  for (let k = Math.floor(a) + 1; k <= Math.floor(b); k++) g.lineTo(...at(k));
  g.lineTo(...at(b));
}
function ring(g, x, y, r, colour) {
  const [a, b] = px(x, y);
  g.beginPath(); g.arc(a, b, r, 0, 7);
  g.strokeStyle = "#fff"; g.lineWidth = 4; g.stroke();
  g.strokeStyle = colour; g.lineWidth = 2; g.stroke();
}
function drawTop(now) {
  const g = top2.getContext("2d");
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, H);
  g.lineCap = g.lineJoin = "round";
  if (last.arrows && lines.length) {
    g.beginPath();
    for (const { q, p } of seen()) {
      const n = q.length;
      if (moving) {
        const e = (p + now / 130) % (n + 5);
        if (e - 5 < n - 1) path(g, q, Math.max(0, e - 5), Math.min(e, n - 1));
      } else {                           // standing still: arrowheads
        const [a, b] = px(...q[n - 1]), [c, d] = px(...q[n - 2]), o = Math.atan2(b - d, a - c);
        for (const t of [2.6, -2.6]) { g.moveTo(a, b); g.lineTo(a + 5 * Math.cos(o + t), b + 5 * Math.sin(o + t)); }
      }
    }
    g.strokeStyle = "rgba(10,15,20,.78)"; g.lineWidth = moving ? 3.4 : 1.3; g.stroke();
    if (moving) { g.strokeStyle = "#fff"; g.lineWidth = 1.7; g.stroke(); }
  }
  g.font = "600 12px system-ui, sans-serif";
  for (const m of terrain.markers) {
    const [a, b] = px(m.x, m.y), place = m.kind !== "summit";
    if (a < -150 || a > W + 20 || b < -20 || b > H + 20) continue;
    g.beginPath();
    if (place) g.rect(a - 4, b - 4, 8, 8);
    else { g.moveTo(a, b - 6); g.lineTo(a + 5.5, b + 4); g.lineTo(a - 5.5, b + 4); g.closePath(); }
    g.fillStyle = place ? "#c22" : "#111"; g.strokeStyle = "#fff"; g.lineWidth = 1.5; g.fill(); g.stroke();
    g.lineWidth = 3.5; g.strokeStyle = "rgba(255,255,255,.92)"; g.strokeText(m.name, a + 9, b + 4);
    g.fillStyle = "#111"; g.fillText(m.name, a + 9, b + 4);
  }
  if (pin) ring(g, pin[0], pin[1], 6, "#111");
  if (hover) ring(g, hover[0], hover[1], 7, "#c22");
  g.save();                              // which way the forecast wind blows
  g.translate(W - 36, 36);
  g.beginPath(); g.arc(0, 0, 25, 0, 7); g.fillStyle = "rgba(255,255,255,.93)"; g.fill();
  g.rotate(last.dir * Math.PI / 180);
  g.beginPath(); g.moveTo(0, 16);
  for (const [a, b] of [[-7, 3], [-2.5, 3], [-2.5, -16], [2.5, -16], [2.5, 3], [7, 3]]) g.lineTo(a, b);
  g.closePath(); g.fillStyle = "#1d1d1b"; g.fill();
  g.restore();
}
function animate() {
  if (running) return;
  running = true;
  const tick = (now) => {
    if (!active || !moving || !last.arrows || !terrain) { running = false; return; }
    if (now - drawnAt > 40) { drawTop(now); drawnAt = now; }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

function legend() {
  const f = FIELDS[last.field];
  $("legend2d").innerHTML = `<b>${f.label}</b><div class="bar" style="background:linear-gradient(90deg,${f.ramp.join(",")})"></div>
    <div class="ticks">${[0, 1, 2, 3].map((i) => `<span>${Math.round(f.tick(f.max * i / 3))}</span>`).join("")}</div>`;
}
function read() {
  let t = "Point at the map for the wind there · click to keep a spot · drag to move · scroll to zoom";
  if (hover && terrain) {
    const z = sample(terrain.z, ...hover);
    if (Number.isNaN(z)) t = "Outside the area";
    else if (!wind) t = `${Math.round(z)} m`;
    else {
      const s = sample(wind.s, ...hover), from = (Math.atan2(-sample(wind.u, ...hover), -sample(wind.v, ...hover)) * 180 / Math.PI + 360) % 360;
      const what = last.field === "ti" ? `, ${Math.round(100 * sample(wind.ti, ...hover))}% gustiness` : last.field === "ratio" ? `, ${Math.round(100 * s)}% of forecast` : "";
      t = `${Math.round(s * last.speed)} mph from ${SIDES[Math.round(from / 22.5) % 16]}${what} · ${Math.round(z)} m`;
    }
  }
  readout.textContent = t;
}
async function showPin() {
  if (!pin) return;
  const mine = ++pinTicket;
  const r = await fetch(`/api/point?x=${pin[0]}&y=${pin[1]}&direction=${last.dir}&speed=${last.speed}&site_id=${last.siteId}`);
  if (r.ok && mine === pinTicket) { const p = await r.json(); if (active && mine === pinTicket) window.renderPoint(p); }
}

// ---------------------------------------------------------------- controls
const fingers = new Map();
let pressed = null;
const at = (e) => { const r = host.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
function zoom(f, q = [W / 2, H / 2]) {
  if (!terrain) return;
  const b = metres(...q);
  V.m *= f; limit();
  const c = metres(...q);
  V.x += b[0] - c[0]; V.y += b[1] - c[1];
  limit(); redraw();
}
top2.addEventListener("pointerdown", (e) => {
  fingers.set(e.pointerId, at(e));
  top2.setPointerCapture(e.pointerId);
  pressed = fingers.size === 1 ? at(e) : null;
});
top2.addEventListener("pointermove", (e) => {
  if (!terrain) return;
  const q = at(e), p = fingers.get(e.pointerId);
  if (p) {
    const other = [...fingers].find(([id]) => id !== e.pointerId)?.[1];
    fingers.set(e.pointerId, q);
    const share = fingers.size;          // two fingers each move the map by half
    V.x -= (q[0] - p[0]) * V.m / share; V.y += (q[1] - p[1]) * V.m / share;
    limit();
    if (other) zoom(Math.hypot(p[0] - other[0], p[1] - other[1]) / Math.max(1, Math.hypot(q[0] - other[0], q[1] - other[1])), [(q[0] + other[0]) / 2, (q[1] + other[1]) / 2]);
    if (pressed && Math.hypot(q[0] - pressed[0], q[1] - pressed[1]) > 4) pressed = null;
    redraw();
  }
  hover = metres(...q); read();
  if (!running) redraw();
});
const lift = (e) => {
  if (e.type === "pointerup" && pressed && terrain) {
    const [x, y] = metres(...pressed);
    if (!Number.isNaN(sample(terrain.z, x, y))) { pin = [x, y]; showPin(); redraw(); }
  }
  pressed = null; fingers.delete(e.pointerId);
};
top2.addEventListener("pointerup", lift);
top2.addEventListener("pointercancel", lift);
top2.addEventListener("pointerleave", () => { if (!fingers.size) { hover = null; read(); if (!running) redraw(); } });
top2.addEventListener("wheel", (e) => { e.preventDefault(); zoom(Math.exp(e.deltaY * (e.deltaMode ? 0.03 : 0.0015)), at(e)); }, { passive: false });
$("in2d").onclick = () => zoom(1 / 1.5);
$("out2d").onclick = () => zoom(1.5);
$("reset2d").onclick = () => { if (terrain) { fit(); redraw(); } };
const label = () => $("move2d").setAttribute("aria-pressed", moving);
$("move2d").onclick = () => { moving = !moving; label(); redraw(); if (moving) animate(); };
label();
new ResizeObserver(redraw).observe(host);

// ---------------------------------------------------------------- state from the panel
async function update(s) {
  const mine = ++ticket, before = last, message = $("msg2d");
  last = s;
  if (!terrain || terrain.id !== s.siteId) {
    terrain = null; wind = null; windKey = null; hover = null; pin = null;
    message.textContent = "Loading terrain…";
    const t = await loadTerrain(s.siteId);
    if (mine !== ticket) return;
    const w = t.x1 - t.x0, h = t.y1 - t.y0;
    t.focus = s.focusBox || [t.x0 + w / 3, t.y0 + h / 3, t.x1 - w / 3, t.y1 - h / 3];
    terrain = t;
    relief = makeRelief();
    if (size()) fit();
  }
  const key = `${s.siteId}/${s.dir}/${s.results}`, fresh = key !== windKey;
  if (!s.hasResults) { wind = null; windKey = key; message.textContent = "No CFD results for this site yet."; }
  else if (fresh) {
    const r = await fetch(`/api/wind2d?direction=${s.dir}&site_id=${s.siteId}`);
    const f = r.ok ? await r.json() : null;
    if (mine !== ticket) return;
    message.textContent = f ? "" : "The wind could not be loaded.";
    wind = null;
    if (f) {
      const raw = new Int16Array(bytes(f.data)), n = f.nx * f.ny;
      wind = Object.fromEntries(["u", "v", "s", "ti"].map((name, i) => [name, Float32Array.from(raw.subarray(i * n, (i + 1) * n), (v) => v * f.step)]));
      window.showBlend(f.blend);
      windKey = key;
    }
  }
  if (fresh || !tint || s.field !== before.field) makeTint();
  legend(); read(); redraw(); animate();
  if (pin && (fresh || s.speed !== before.speed)) showPin();
}
document.addEventListener("windstate", (e) => {
  const s = e.detail;
  active = s.view === "2d";
  if (active && s.siteId) update(s).catch((err) => { console.error(err); $("msg2d").textContent = "The map could not be loaded."; });
});
if (window.announce) window.announce();
})();
