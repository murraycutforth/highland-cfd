const $ = (id) => document.getElementById(id);
const NAMES = ["N","NNE","NE","ENE","E","ESE","SE","SSE","S","SSW","SW","WSW","W","WNW","NW","NNW"];
const dirName = (d) => NAMES[Math.round(((d % 360) + 360) % 360 / 22.5) % 16];

const state = { view: "2d", siteId: null, siteLayers: null, dir: 225, speed: 40, field: "speed", site: null, overlay: null, arrows: null, marker: null, lastPt: null };

const map = L.map("map", { zoomControl: true });
const bases = {
  otm: L.tileLayer("https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png", { maxZoom: 17, attribution: "© OpenStreetMap contributors, SRTM | © OpenTopoMap (CC-BY-SA)" }),
  osm: L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "© OpenStreetMap contributors" }),
};
let base = null;          // default background: 100 m contours only (drawn by drawContours)
map.getContainer().classList.add("contours-bg");
map.createPane("contourPane");                       // above the wind overlay, below arrows/markers
map.getPane("contourPane").style.zIndex = 450;
map.getPane("contourPane").style.pointerEvents = "none";
state.contours = null;
async function drawContours() {
  if (state.contours) { map.removeLayer(state.contours); state.contours = null; }
  if ($("base").value !== "contours" || !state.siteId) return;
  const cs = await (await fetch(`/api/contours?interval=100&site_id=${state.siteId}`)).json();
  const layers = [];
  for (const c of cs) {
    for (const line of c.lines) {
      const pl = L.polyline(line, { pane: "contourPane", color: "#5b3a1e", weight: c.major ? 1.6 : 0.7, opacity: c.major ? 0.9 : 0.6, interactive: false });
      layers.push(pl);
    }
  }
  state.contours = L.layerGroup(layers).addTo(map);
}
$("base").onchange = (e) => {
  if (base) map.removeLayer(base);
  base = bases[e.target.value] || null;
  if (base) base.addTo(map).bringToBack();
  map.getContainer().classList.toggle("contours-bg", e.target.value === "contours");
  drawContours();
  refresh();      // contours mode drops the hillshade from the wind colours
};

const legend = L.control({ position: "bottomright" });
legend.onAdd = () => { const d = L.DomUtil.create("div"); d.id = "legend"; return d; };
legend.addTo(map);

// ---------------------------------------------------------------- compass
const POINTS = [0, 22, 45, 68, 90, 112, 135, 158, 180, 202, 225, 248, 270, 292, 315, 338];   // as the CFD runs are named
const LONG = ["North", "North-north-east", "North-east", "East-north-east", "East", "East-south-east", "South-east", "South-south-east",
  "South", "South-south-west", "South-west", "West-south-west", "West", "West-north-west", "North-west", "North-north-west"];
function drawCompass() {               // a ring of 16 directions; the arrow points the way the wind blows
  const svg = $("compass"), done = state.site?.directions || [], focus = svg.contains(document.activeElement);
  const p = (r, a) => `${(r * Math.sin(a)).toFixed(1)} ${(-r * Math.cos(a)).toFixed(1)}`;
  let s = "";
  POINTS.forEach((d, k) => {
    const a = (k * 22.5 - 10) * Math.PI / 180, b = (k * 22.5 + 10) * Math.PI / 180, on = d === state.dir, ok = done.includes(d);
    s += `<g data-d="${d}" role="button" tabindex="0" aria-label="${LONG[k]}" aria-pressed="${on}"><title>${LONG[k]} (${d}°)${ok ? "" : ", not computed yet"}</title>
      <path d="M${p(25, a)}L${p(46, a)}A46 46 0 0 1 ${p(46, b)}L${p(25, b)}A25 25 0 0 0 ${p(25, a)}Z" fill="${on ? "#2a6f97" : ok ? "#cfe0ea" : "#efeeea"}"/></g>`;
  });
  "NESW".split("").forEach((c, k) => { s += `<text x="${55 * Math.sin(k * Math.PI / 2)}" y="${-55 * Math.cos(k * Math.PI / 2) + 4}" text-anchor="middle" font-size="11" fill="#5f5f5a">${c}</text>`; });
  svg.innerHTML = s + `<path transform="rotate(${state.dir})" d="M0 19L-8 5L-2.5 5L-2.5 -19L2.5 -19L2.5 5L8 5Z" fill="#1d1d1b" pointer-events="none"/>`;
  if (focus) svg.querySelector('[aria-pressed="true"]')?.focus();
}
const pickDir = (e) => { const g = e.target.closest("g[data-d]"); if (g) setDir(+g.dataset.d); };
$("compass").onclick = pickDir;
$("compass").onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pickDir(e); } };
function stepDir(step) {                // to the next computed direction, round the compass
  const dirs = state.site?.directions?.length ? state.site.directions : POINTS;
  const next = step > 0 ? dirs.find((d) => d > state.dir) : dirs.findLast((d) => d < state.dir);
  setDir(next ?? (step > 0 ? dirs[0] : dirs[dirs.length - 1]));
}
$("prevdir").onclick = () => stepDir(-1);
$("nextdir").onclick = () => stepDir(1);
addEventListener("keydown", (e) => {    // the base map keeps its own arrow keys while it has the focus
  const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
  if (!step || e.altKey || e.ctrlKey || e.metaKey || /INPUT|SELECT/.test(e.target.tagName) || $("map").contains(e.target)) return;
  e.preventDefault();
  stepDir(step);
});
function setDir(d) {
  state.dir = ((Math.round(d) % 360) + 360) % 360;
  $("dir").value = state.dir; $("dirname").textContent = `${LONG[Math.round(state.dir / 22.5) % 16]} wind`; $("rundir").textContent = state.dir;
  drawCompass(); refresh();
}
$("dir").onchange = (e) => setDir(+e.target.value);

// ---------------------------------------------------------------- inputs
const setSpeed = (v) => { state.speed = +v; $("speed").value = v; $("speedr").value = v; refresh(); };
$("speed").onchange = (e) => setSpeed(e.target.value);
$("speedr").oninput = (e) => setSpeed(e.target.value);
document.querySelectorAll("#fieldseg button").forEach((b) => b.onclick = () => {
  document.querySelectorAll("#fieldseg button").forEach((x) => x.classList.toggle("on", x === b));
  state.field = b.dataset.f; refresh();
});
$("opacity").oninput = (e) => state.overlay && state.overlay.setOpacity(e.target.value / 100);
$("arrows").onchange = () => { refresh(); announce(); };

// ---------------------------------------------------------------- data
let pending = null;
function refresh() {
  clearTimeout(pending);
  pending = setTimeout(doRefresh, 120);
}
function announce() {   // tell the 2D and 3D views what to draw
  if (!state.site) return;             // the site's details are still loading
  document.dispatchEvent(new CustomEvent("windstate", { detail: {
    siteId: state.siteId, dir: state.dir, speed: state.speed, field: state.field,
    view: state.view, results: `${state.finished || 0}:${state.site?.directions}`, focusBox: state.site?.focus_box, arrows: $("arrows").checked, hasResults: !!(state.site && state.site.directions.length),
    flowDirs: state.site?.flow_directions, cragBox: state.site?.crag_box, flowCentre: state.site?.flow_centre } }));
}
window.announce = announce;
function showBlend(b) {           // say when the direction shown is not a computed one
  if (b.approx) {
    const used = b.used.map(([d, w]) => `${d}° (${Math.round(w * 100)}%)`).join(" + ");
    $("blendnote").innerHTML = `<div class="warn">${state.dir}° has not been computed. Showing ${b.note ? b.note : "a blend of " + used}.</div>`;
  } else $("blendnote").innerHTML = "";
}
window.showBlend = showBlend;
async function doRefresh() {
  if (!state.site) return;
  announce();
  const q = `direction=${state.dir}&speed=${state.speed}&site_id=${state.siteId}`;
  if (!state.site.directions.length) {
    $("blendnote").innerHTML = `<div class="warn">No CFD results yet.</div>`;
    return;
  }
  if (state.view === "2d") return;       // flat.js loads and draws its own data
  const r = await fetch(`/api/field?${q}&field=${state.field}&shade=${$("base").value === "contours" ? 0 : 1}`);
  if (!r.ok) return;
  const f = await r.json();
  if (state.overlay) map.removeLayer(state.overlay);
  state.overlay = L.imageOverlay(f.png, f.bounds, { opacity: $("opacity").value / 100, interactive: false }).addTo(map);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => Math.round(f.vmin + t * (f.vmax - f.vmin)));
  $("legend").innerHTML = `<b>${f.label}</b><div class="bar" style="background:linear-gradient(90deg,${f.stops.join(",")})"></div>
    <div class="ticks">${ticks.map((t) => `<span>${t}</span>`).join("")}</div>`;
  showBlend(f.blend);
  if (state.arrows) { map.removeLayer(state.arrows); state.arrows = null; }
  if ($("arrows").checked) {
    const a = await (await fetch(`/api/arrows?direction=${state.dir}&site_id=${state.siteId}`)).json();
    state.arrows = L.layerGroup(a.map(([la0, lo0, la1, lo1]) => {
      const ang = Math.atan2(la1 - la0, (lo1 - lo0) * Math.cos(la1 * Math.PI / 180));
      const hl = 0.35 * Math.hypot(la1 - la0, (lo1 - lo0) * Math.cos(la1 * Math.PI / 180));
      const k = Math.cos(la1 * Math.PI / 180);
      const h1 = [la1 - hl * Math.sin(ang - 0.45), lo1 - hl * Math.cos(ang - 0.45) / k];
      const h2 = [la1 - hl * Math.sin(ang + 0.45), lo1 - hl * Math.cos(ang + 0.45) / k];
      return L.polyline([[la0, lo0], [la1, lo1], h1, [la1, lo1], h2], { color: "#111", weight: 1.2, opacity: 0.75, interactive: false });
    })).addTo(map);
  }
  if (state.lastPt) showPoint(state.lastPt);
}

async function showPoint(ll) {
  state.lastPt = ll;
  const r = await fetch(`/api/point?lat=${ll.lat}&lon=${ll.lng}&direction=${state.dir}&speed=${state.speed}&site_id=${state.siteId}`);
  if (!r.ok) return;
  const p = await r.json();
  if (state.marker) map.removeLayer(state.marker);
  state.marker = L.circleMarker(ll, { radius: 6, color: "#111", weight: 2, fillColor: "white", fillOpacity: 1 }).addTo(map);
  renderPoint(p);
  state.marker.bindTooltip(p.speed_mph !== undefined ? `${p.speed_mph} mph · ${p.ratio_pct}%` : `${p.elevation} m`, { permanent: true, direction: "right" }).openTooltip();
}
function renderPoint(p) {
  const rows = [["Grid ref", `E${p.easting} N${p.northing}`], ["Elevation", `${p.elevation} m`]];
  if (p.speed_mph !== undefined) rows.push(
    ["Wind 10 m AGL", `${p.speed_mph} mph (${Math.round(p.speed_mph * 1.609)} km/h)`],
    ["Exposure", `${p.ratio_pct}% of forecast`],
    ["Local wind from", `${p.local_from_deg}° (${dirName(p.local_from_deg)})`],
    ["Turbulence int.", `${p.ti_pct}%`]);
  $("pt").innerHTML = rows.map(([k, v]) => `<b>${k}</b><span>${v}</span>`).join("");
  $("pt").closest("details").open = true;
}
window.renderPoint = renderPoint;
map.on("click", (e) => showPoint(e.latlng));

// ---------------------------------------------------------------- runs
$("runbtn").onclick = async () => {
  await fetch("/api/run", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ direction: state.dir, site_id: state.siteId }) });
  pollJobs();
};
let pollTimer = null;
async function pollJobs() {
  clearTimeout(pollTimer);
  const jobs = await (await fetch("/api/jobs")).json();
  $("jobs").innerHTML = jobs.slice().reverse().map((j) => {
    let s = j.state;
    if (j.state === "running") s = `running: ${j.step || ""}${j.iteration ? ` (iteration ${j.iteration})` : ""}, ${Math.round(j.elapsed / 60)} min`;
    if (j.state === "done") s = `done in ${Math.round((j.finished - j.started) / 60)} min`;
    if (j.state === "failed") s = `failed: ${(j.error || "").split("\n")[0]}`;
    return `<div>${j.site}: ${j.direction}° ${dirName(j.direction)} – ${s}</div>`;
  }).join("");
  const active = jobs.some((j) => j.state === "queued" || j.state === "running");
  const finished = jobs.filter((j) => j.state === "done").length;
  if (finished !== state.finished) { state.finished = finished; await loadSite(false); }
  if (active) pollTimer = setTimeout(pollJobs, 5000);
}

async function loadSite(fit = true) {
  const s = await (await fetch(`/api/site?site_id=${state.siteId}`)).json();
  state.site = s;
  if (fit) {
    if (state.overlay) { map.removeLayer(state.overlay); state.overlay = null; }
    if (state.arrows) { map.removeLayer(state.arrows); state.arrows = null; }
    if (state.marker) { map.removeLayer(state.marker); state.marker = null; }
    state.lastPt = null;
    $("pt").innerHTML = `<span class="note">Click the map.</span>`;
    if (state.siteLayers) map.removeLayer(state.siteLayers);
    // only summits carry a permanent label; other places show their name on hover
    state.siteLayers = L.layerGroup(s.markers.map((m) => m.kind === "summit"
      ? L.marker([m.lat, m.lon], { icon: L.divIcon({ className: "summit", html: "&#9650;", iconSize: [12, 12], iconAnchor: [6, 8] }), keyboard: false })
          .bindTooltip(m.name, { permanent: true, direction: "top", offset: [0, -6], className: "mk" })
      : L.circleMarker([m.lat, m.lon], { radius: 3, color: "#111", weight: 1, fillColor: "#fff", fillOpacity: 1 })
          .bindTooltip(m.name, { direction: "top" }))).addTo(map);
    map.fitBounds(s.bounds);
    map.setZoom(map.getZoom() + 1);
    document.title = `${s.title}: wind shelter`;
    drawContours();
    document.querySelectorAll(".refz").forEach((e) => e.textContent = Math.round(s.ref_z));
  }
  const runs = Object.values(s.runs || {});
  const per = runs.length ? Math.round(runs.reduce((a, r) => a + Object.values(r.timings || {}).reduce((x, y) => x + y, 0), 0) / runs.length / 60) : null;
  $("runnote").textContent = `Uses ${s.cpus} CPU cores.` + (per ? ` Recent runs took about ${per} min each.` : "");
  if (s.mesh) $("meshinfo").textContent = `Mesh: ${(s.mesh.cells / 1e6).toFixed(2)}M cells, built in ${Math.round(Object.values(s.mesh.timings).reduce((a, b) => a + b, 0))} s on ${s.mesh.nproc} cores.`;
  drawCompass();
  refresh();
}

function showView() {
  document.querySelectorAll("#viewseg button").forEach((x) => x.classList.toggle("on", x.dataset.v === state.view));
  $("view2d").style.display = state.view === "2d" ? "block" : "none";
  $("view3d").style.display = state.view === "3d" ? "block" : "none";
  document.querySelectorAll(".maponly").forEach((e) => e.style.display = state.view === "map" ? "" : "none");
  $("flowset").classList.toggle("in3d", state.view === "3d");
  $("arrowlabel").textContent = state.view === "2d" ? "Flow lines" : "Flow arrows";
  if (state.view === "map") map.invalidateSize();
}
document.querySelectorAll("#viewseg button").forEach((b) => b.onclick = () => { state.view = b.dataset.v; showView(); doRefresh(); });

async function init() {
  const r = await (await fetch("/api/sites")).json();
  $("site").innerHTML = r.sites.map((x) => `<option value="${x.id}">${x.title}</option>`).join("");
  state.siteId = new URLSearchParams(location.search).get("site") || r.default;
  $("site").value = state.siteId;
  $("site").onchange = (e) => {
    state.siteId = e.target.value; state.site = null;
    history.replaceState(null, "", `?site=${state.siteId}`);
    loadSite();
  };
  showView();
  setDir(225);
  await loadSite();
  pollJobs();
}
init();
