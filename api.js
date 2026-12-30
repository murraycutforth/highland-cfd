// Answers the UI's /api/ requests in the browser from the files in data/, so the page needs
// no server. Mirrors windapp/fields.py: change both together.
(() => {
  const netFetch = window.fetch.bind(window);
  const mod = (a, n) => ((a % n) + n) % n;
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const manifest = netFetch("./data/manifest.json", { cache: "no-cache" }).then((r) => {
    if (!r.ok) throw new Error(`manifest: ${r.status}`);
    return r.json();
  });

  // ---------------------------------------------------------------- data files
  const files = new Map();                       // most recently used last
  function file(id, m, name, decode) {
    const url = `./data/${id}/${name}?v=${m.files[name]}`;
    let p = files.get(url);
    files.delete(url);
    if (!p) {
      p = netFetch(url).then(async (r) => {
        if (!r.ok) throw new Error(`${name}: ${r.status}`);
        return decode(await new Response(r.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
      });
      p.catch(() => files.delete(url));
    }
    files.set(url, p);
    if (files.size > 16) files.delete(files.keys().next().value);
    return p;
  }
  function unpack(buf, n, steps) {               // see pack() in export.py
    const b = new Uint8Array(buf), N = n * n;
    return steps.map((step, a) => {
      const out = new Float32Array(N), o = 2 * N * a;
      for (let r = 0, i = 0; r < n; r++) {
        for (let c = 0, q = 0; c < n; c++, i++) {
          q = ((q + (b[o + i] | (b[o + N + i] << 8))) << 16) >> 16;
          out[i] = q * step;
        }
      }
      return out;
    });
  }
  const side = (m) => m.nx - 2 * m.i0;           // stored grids are square: DEM cells i0 .. nx - i0
  const terrain = (id, m) => file(id, m, "terrain.bin", (b) => unpack(b, side(m), [m.z_step])[0]);
  const load = (id, m, d) => file(id, m, `dir${String(d).padStart(3, "0")}.bin`, (b) => {
    const [ux, uy, uz, k] = unpack(b, side(m), [m.step.ux, m.step.uy, m.step.uz, m.step.k]);
    return { ux, uy, uz, k };
  });

  async function blended(id, m, direction) {
    const d = mod(direction, 360);
    const near = m.directions.map((x) => [mod(x - d + 180, 360) - 180, x]).sort((a, b) => a[0] - b[0]);
    const exact = near.find(([df]) => Math.abs(df) < 0.5);
    if (exact) return [await load(id, m, exact[1]), { used: [[exact[1], 1]], approx: false }];
    const below = near.filter(([df]) => df < 0).pop(), above = near.find(([df]) => df > 0);
    if (below && above && above[0] - below[0] <= 45 + 1e-6) {
      const gap = above[0] - below[0], wa = above[0] / gap, wb = -below[0] / gap;
      const [A, B] = await Promise.all([load(id, m, below[1]), load(id, m, above[1])]);
      const F = {};
      for (const n of Object.keys(A)) F[n] = A[n].map((v, i) => wa * v + wb * B[n][i]);
      return [F, { used: [[below[1], wa], [above[1], wb]], approx: true }];
    }
    const [, x] = near.reduce((a, b) => (Math.abs(b[0]) < Math.abs(a[0]) ? b : a));
    return [await load(id, m, x), { used: [[x, 1]], approx: true, note: `nearest computed direction is ${x}°` }];
  }

  // ---------------------------------------------------------------- sampling
  function bilinear(a, n, r, c) {                // edges clamped
    r = clamp(r, 0, n - 1); c = clamp(c, 0, n - 1);
    const r0 = Math.min(r | 0, n - 2), c0 = Math.min(c | 0, n - 2), fr = r - r0, fc = c - c0, i = r0 * n + c0;
    return (a[i] * (1 - fc) + a[i + 1] * fc) * (1 - fr) + (a[i + n] * (1 - fc) + a[i + n + 1] * fc) * fr;
  }
  const localToLl = (m, x, y) => {
    const s = (m.nodes - 1) / m.Lx;
    return [bilinear(m.lon, m.nodes, y * s, x * s), bilinear(m.lat, m.nodes, y * s, x * s)];
  };
  const R = 6378137;
  function llToIndex(m, lon, lat) {
    const [x0, y0, x1, y1] = m.merc, k = m.nodes - 1;
    const mx = R * lon * Math.PI / 180, my = R * Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360));
    const c = (mx - x0) / (x1 - x0) * k, r = (y1 - my) / (y1 - y0) * k;
    if (r < 0 || c < 0 || r > k || c > k) return null;
    return [bilinear(m.row, m.nodes, r, c), bilinear(m.col, m.nodes, r, c)];
  }

  // Gaussian, sigma 1 cell, to hide the stair-step pattern of the snapped mesh cells
  const G = [0, 1, 2, 3, 4].map((i) => Math.exp(-i * i / 2));
  const GS = G[0] + 2 * (G[1] + G[2] + G[3] + G[4]);
  function smooth(a, n) {
    let src = a;
    for (const [step, other] of [[n, 1], [1, n]]) {
      const out = new Float32Array(n * n);
      for (let j = 0; j < n; j++) {
        for (let i = 0; i < n; i++) {
          let s = 0;
          for (let t = -4; t <= 4; t++) {
            let q = i + t;
            if (q < 0) q = -q - 1; else if (q >= n) q = 2 * n - 1 - q;
            s += G[Math.abs(t)] * src[j * other + q * step];
          }
          out[j * other + i * step] = s / GS;
        }
      }
      src = out;
    }
    return src;
  }

  // ---------------------------------------------------------------- rendering
  const mag = (F, i) => Math.hypot(F.ux[i], F.uy[i], F.uz[i]);
  const FIELDS = {
    speed: { cmap: "turbo", label: "Wind speed 10 m above ground (mph)", vmax: (s) => Math.max(10, 5 * Math.ceil(1.3 * s / 5)), scale: (s) => s },
    ratio: { cmap: "turbo", label: "Exposure: % of forecast summit-height wind", vmax: () => 150, scale: () => 100 },
    ti: { cmap: "magma", label: "Turbulence intensity (%) – gustiness proxy", vmax: () => 60, scale: () => 100 },
  };
  const memo = new Map();                        // smoothed grids: changing the speed only recolours
  async function remember(key, make) {
    if (!memo.has(key)) {
      const p = make();
      memo.set(key, p);
      p.catch(() => memo.delete(key));
      if (memo.size > 6) memo.delete(memo.keys().next().value);
    }
    return memo.get(key);
  }
  const shapes = {};
  function warp(id, m) {                         // stored-grid row/col of every map image pixel
    if (shapes[id]) return shapes[id];
    const row = new Float32Array(m.W * m.H), col = new Float32Array(m.W * m.H), k = m.nodes - 1;
    for (let j = 0, i = 0; j < m.H; j++) {
      for (let q = 0; q < m.W; q++, i++) {
        const r = (j + 0.5) / m.H * k, c = (q + 0.5) / m.W * k;
        row[i] = bilinear(m.row, m.nodes, r, c) - m.i0;
        col[i] = bilinear(m.col, m.nodes, r, c) - m.i0;
      }
    }
    return (shapes[id] = { row, col });
  }
  function hillshade(m, z, n) {                  // light from the north-west, 45° high
    const out = new Float32Array(n * n), az = 315 * Math.PI / 180, s45 = Math.SQRT1_2;
    for (let r = 0, i = 0; r < n; r++) {
      for (let c = 0; c < n; c++, i++) {
        const r0 = Math.max(r - 1, 0), r1 = Math.min(r + 1, n - 1), c0 = Math.max(c - 1, 0), c1 = Math.min(c + 1, n - 1);
        const gy = (z[r1 * n + c] - z[r0 * n + c]) / ((r1 - r0) * m.res), gx = (z[r * n + c1] - z[r * n + c0]) / ((c1 - c0) * m.res);
        const slope = Math.atan(Math.hypot(gx, gy)), aspect = Math.atan2(-gx, gy);
        out[i] = clamp(s45 * Math.cos(slope) + s45 * Math.sin(slope) * Math.cos(az - aspect), 0, 1);
      }
    }
    return out;
  }
  async function field(id, m, luts, q) {
    const name = FIELDS[q.get("field")] ? q.get("field") : "ti", f = FIELDS[name];
    const speed = +q.get("speed"), direction = +q.get("direction"), n = side(m);
    const quantity = name === "ti" ? "ti" : "mag";
    const { v, info } = await remember(`${id}/${direction}/${quantity}`, async () => {
      const [F, info] = await blended(id, m, direction);
      const a = new Float32Array(n * n);
      for (let i = 0; i < a.length; i++) {
        a[i] = quantity === "mag" ? mag(F, i) : Math.sqrt(2 / 3 * Math.max(F.k[i], 0)) / Math.max(mag(F, i), 1e-3);
      }
      return { v: smooth(a, n), info };
    });
    const vmax = f.vmax(speed), scale = f.scale(speed) / vmax * 256, lut = luts[f.cmap];
    const grid = q.get("grid") === "1";
    let W, H, at, hs = null;
    if (grid) {                                  // 3D texture: the DEM grid, twice as fine
      const inner = n - 2 * m.pad, t = (inner - 1) / (2 * inner - 1);
      W = H = 2 * inner;
      at = (a, i) => bilinear(a, n, m.pad + Math.floor(i / W) * t, m.pad + (i % W) * t);
    } else {
      const w = warp(id, m);
      W = m.W; H = m.H;
      at = (a, i) => bilinear(a, n, w.row[i], w.col[i]);
      if (q.get("shade") !== "0") hs = await remember(`${id}/hillshade`, async () => hillshade(m, await terrain(id, m), n));
    }
    const canvas = document.createElement("canvas");
    canvas.width = W; canvas.height = H;
    const ctx = canvas.getContext("2d"), img = ctx.createImageData(W, H), px = img.data;
    for (let i = 0, p = 0; i < W * H; i++, p += 4) {
      const c = 3 * clamp(Math.floor(at(v, i) * scale), 0, 255), s = hs ? 0.55 + 0.45 * at(hs, i) : 1;
      px[p] = lut[c] * s; px[p + 1] = lut[c + 1] * s; px[p + 2] = lut[c + 2] * s; px[p + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    const stops = Array.from({ length: 11 }, (_, i) => {
      const c = 3 * Math.min(255, Math.floor(i / 10 * 256));
      return `rgb(${lut[c]},${lut[c + 1]},${lut[c + 2]})`;
    });
    return { png: canvas.toDataURL("image/png"), bounds: m.bounds, vmin: 0, vmax, label: f.label, stops, blend: info };
  }

  // ---------------------------------------------------------------- the other requests
  function base64(array) {
    const bytes = new Uint8Array(array.buffer);
    let s = "";
    for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode(...bytes.subarray(i, i + 32768));
    return btoa(s);
  }
  async function terrain3d(id, m) {
    const z = await terrain(id, m), n = side(m), inner = n - 2 * m.pad, out = new Float32Array(inner * inner);
    for (let r = 0; r < inner; r++) out.set(z.subarray((r + m.pad) * n + m.pad, (r + m.pad) * n + m.pad + inner), r * inner);
    const first = m.i0 + m.pad;
    return { nx: inner, ny: inner, res: m.res, x0: first * m.res, y1: (m.ny - 1 - first) * m.res,
      zmin: out.reduce((a, b) => Math.min(a, b)), zmax: out.reduce((a, b) => Math.max(a, b)), z: base64(out), markers: m.markers };
  }

  async function wind2d(id, m, q) {
    const [F, info] = await blended(id, m, +q.get("direction"));
    const n = side(m), inner = n - 2 * m.pad, N = inner * inner, step = 2e-4, out = new Int16Array(4 * N);
    for (let i = 0; i < N; i++) {
      const k = (Math.floor(i / inner) + m.pad) * n + m.pad + (i % inner), s = mag(F, k);
      [F.ux[k], F.uy[k], s, Math.sqrt(2 / 3 * Math.max(F.k[k], 0)) / Math.max(s, 1e-3)].forEach((v, a) => { out[a * N + i] = clamp(Math.round(v / step), -32767, 32767); });
    }
    return { nx: inner, ny: inner, step, data: base64(out), blend: info };
  }

  async function point(id, m, q) {
    let r, c, lon, lat;
    if (q.has("x")) {
      const x = +q.get("x"), y = +q.get("y");
      [lon, lat] = localToLl(m, x, y);
      r = (m.ny - 1) - y / m.res; c = x / m.res;
    } else {
      lon = +q.get("lon"); lat = +q.get("lat");
      const rc = llToIndex(m, lon, lat);
      if (!rc) return null;
      [r, c] = rc;
    }
    const n = side(m), i = r - m.i0, j = c - m.i0;
    if (i < 0 || j < 0 || i > n - 1 || j > n - 1) return null;
    const [z, [F, info]] = await Promise.all([terrain(id, m), blended(id, m, +q.get("direction"))]);
    const at = (get) => {                        // derive at the four cells, then interpolate, as the server does
      const r0 = Math.min(i | 0, n - 2), c0 = Math.min(j | 0, n - 2), fr = i - r0, fc = j - c0, k = r0 * n + c0;
      return (get(k) * (1 - fc) + get(k + 1) * fc) * (1 - fr) + (get(k + n) * (1 - fc) + get(k + n + 1) * fc) * fr;
    };
    const ratio = at((k) => mag(F, k));
    const ti = at((k) => Math.sqrt(2 / 3 * Math.max(F.k[k], 0)) / Math.max(mag(F, k), 1e-3));
    const from = mod(Math.atan2(-at((k) => F.ux[k]), -at((k) => F.uy[k])) * 180 / Math.PI, 360);
    return { lat, lon, elevation: Math.round(at((k) => z[k])),
      easting: Math.round(m.e0 + c * m.res), northing: Math.round(m.n0 + (m.ny - 1 - r) * m.res),
      speed_mph: Math.round(ratio * +q.get("speed") * 10) / 10, ratio_pct: Math.round(100 * ratio),
      ti_pct: Math.round(100 * ti), local_from_deg: Math.round(from) % 360, blend: info };
  }

  async function arrows(id, m, q) {
    const [[F], z] = await Promise.all([blended(id, m, +q.get("direction")), terrain(id, m)]);
    const local = q.get("local") === "1", n = side(m), spacing = 400, lift = 35, out = [];
    const step = Math.floor(spacing / m.res), first = m.i0 + m.pad, [[s0, w0], [n0, e0]] = m.bounds;
    const start = first + (local ? step >> 1 : 0);
    for (let r = start; r < m.ny - first; r += step) {
      for (let c = start; c < m.nx - first; c += step) {
        const i = (r - m.i0) * n + c - m.i0, ux = F.ux[i], uy = F.uy[i], s = Math.hypot(ux, uy);
        if (s < 1e-6) continue;
        const x = c * m.res, y = (m.ny - 1 - r) * m.res, half = (0.8 * spacing * Math.min(s, 1.5) / 1.5 + 40) / 2;
        const ends = [-half, half].map((h) => [x + h * ux / s, y + h * uy / s]);
        if (local) {
          out.push(ends.flatMap(([ex, ey]) => [ex, ey, bilinear(z, n, m.ny - 1 - ey / m.res - m.i0, ex / m.res - m.i0) + lift].map(Math.round)));
        } else {
          const ll = ends.map(([ex, ey]) => localToLl(m, ex, ey));
          if (ll.every(([lo, la]) => la > s0 && la < n0 && lo > w0 && lo < e0)) out.push(ll.flatMap(([lo, la]) => [la, lo]));
        }
      }
    }
    return out;
  }

  async function answer(path, q) {
    const { sites, luts } = await manifest, ids = Object.keys(sites);
    const fallback = sites["ben-nevis"] ? "ben-nevis" : ids[0];
    if (path === "sites") return { sites: ids.map((id) => ({ id, title: sites[id].title })), default: fallback };
    if (path === "jobs") return [];
    const id = q.get("site_id"), m = Object.hasOwn(sites, id) ? sites[id] : null;
    if (!m) return null;
    switch (path) {
      case "site": return { name: id, title: m.title, ref_z: m.ref_z, focus_box: m.focus_box, bounds: m.bounds, markers: m.markers, directions: m.directions, flow_directions: m.flow_directions, crag_box: m.crag_box, flow_centre: m.flow_centre, runs: {}, mesh: null, cpus: 0 };
      case "field": return field(id, m, luts, q);
      case "wind2d": return wind2d(id, m, q);
      case "terrain3d": return terrain3d(id, m);
      case "point": return point(id, m, q);
      case "arrows": return arrows(id, m, q);
      case "contours": return file(id, m, "contours.bin", (b) => JSON.parse(new TextDecoder().decode(b)));
      default: return null;
    }
  }

  window.fetch = async (url, opts) => {
    if (typeof url !== "string" || !url.startsWith("/api/")) return netFetch(url, opts);
    const u = new URL(url, location.origin);
    if (u.pathname === "/api/flow3d") {          // a file as it is, for streamlines.js to unpack
      const id = u.searchParams.get("site_id"), name = `dir${u.searchParams.get("direction").padStart(3, "0")}.flow`;
      return netFetch(`./data/${id}/${name}?v=${(await manifest).sites[id].files[name]}`);
    }
    const body = await answer(u.pathname.slice(5), u.searchParams);
    return { ok: body !== null, status: body === null ? 404 : 200, json: async () => body };
  };
})();
