// 3D view: terrain from the site's DEM with the current wind field draped over it.
import * as THREE from "three";
import { OrbitControls } from "./vendor/three/OrbitControls.js";

const $ = (id) => document.getElementById(id);
const host = $("view3d");
const KM = 1000;                   // scene units are kilometres

let renderer, scene, camera, controls, mesh, terrain = null, siteId = null;
let last = {}, active = false, pending = 0, ptMarker = null;
let arrowData = null, arrowObj = null, arrowTicket = 0;
const raycaster = new THREE.Raycaster();

function init() {
  renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  host.prepend(renderer.domElement);
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(40, 1, 0.05, 200);
  camera.up.set(0, 0, 1);
  controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.maxPolarAngle = Math.PI * 0.49;
  scene.add(new THREE.HemisphereLight(0xffffff, 0x8a8f99, 1.6));
  const sun = new THREE.DirectionalLight(0xffffff, 1.6);
  sun.position.set(-6, 6, 8);          // from the north-west, like a map hillshade
  scene.add(sun);
  new ResizeObserver(resize).observe(host);
  resize();
  renderer.domElement.addEventListener("pointerdown", (e) => { host._down = [e.clientX, e.clientY]; });
  renderer.domElement.addEventListener("pointerup", onClick);
  $("vex").oninput = () => { $("vexv").textContent = `${(+$("vex").value).toFixed(1)}×`; applyExaggeration(); buildArrows(); };
  $("reset3d").onclick = resetView;
  renderer.setAnimationLoop(() => { if (active) { controls.update(); renderer.render(scene, camera); placeLabels(); } });
}

function resize() {
  const w = host.clientWidth || 800, h = host.clientHeight || 600;
  renderer.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}

async function loadTerrain(id) {
  $("msg3d").textContent = "Loading terrain…";
  const t = await (await fetch(`/api/terrain3d?site_id=${id}`)).json();
  const bytes = Uint8Array.from(atob(t.z), (c) => c.charCodeAt(0));
  t.heights = new Float32Array(bytes.buffer);
  t.w = (t.nx - 1) * t.res; t.h = (t.ny - 1) * t.res;
  t.cx = t.x0 + t.w / 2; t.cy = t.y1 - t.h / 2;   // centre, local metres
  if (mesh) { scene.remove(mesh); mesh.geometry.dispose(); }
  const geo = new THREE.PlaneGeometry(t.w / KM, t.h / KM, t.nx - 1, t.ny - 1);  // rows run north -> south
  mesh = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ color: 0xcccccc }));
  scene.add(mesh);
  terrain = t;
  applyExaggeration();
  buildLabels();
  resetView();
  $("msg3d").textContent = "";
}

function applyExaggeration() {
  if (!terrain) return;
  const ex = +$("vex").value, pos = mesh.geometry.attributes.position, z = terrain.heights;
  for (let i = 0; i < z.length; i++) pos.setZ(i, (z[i] * ex) / KM);
  pos.needsUpdate = true;
  mesh.geometry.computeVertexNormals();
  mesh.geometry.computeBoundingSphere();
}

const toScene = (x, y, z) => new THREE.Vector3((x - terrain.cx) / KM, (y - terrain.cy) / KM, (z * +$("vex").value) / KM);

function resetView() {
  if (!terrain) return;
  const top = terrain.markers.find((m) => m.kind === "summit") || { x: terrain.cx, y: terrain.cy, z: terrain.zmax };
  const target = toScene(top.x, top.y, top.z * 0.75);
  controls.target.copy(target);
  camera.position.set(target.x + 2.0, target.y + 8.5, target.z + 5.0);   // from the north: north faces in view
  controls.update();
}

let labels = [];
function buildLabels() {
  $("labels3d").innerHTML = "";
  labels = terrain.markers.filter((m) => m.kind === "summit").map((m) => {
    const d = document.createElement("div");
    d.className = "lab3d"; d.textContent = m.name;
    $("labels3d").appendChild(d);
    return { m, d };
  });
  ptMarker = document.createElement("div");
  ptMarker.className = "pt3d"; ptMarker.style.display = "none";
  $("labels3d").appendChild(ptMarker);
  ptMarker._pos = null;
}

function project(v) {
  const p = v.clone().project(camera);
  return [(p.x + 1) / 2 * host.clientWidth, (1 - p.y) / 2 * host.clientHeight, p.z < 1];
}

function placeLabels() {
  if (!terrain) return;
  // north arrow: screen direction of +y on the ground
  const [ax, ay] = project(controls.target), [bx, by] = project(controls.target.clone().add(new THREE.Vector3(0, 1, 0)));
  $("north3d").style.transform = `rotate(${Math.atan2(bx - ax, -(by - ay))}rad)`;
  for (const { m, d } of labels) {
    const [x, y, vis] = project(toScene(m.x, m.y, m.z + 25));
    d.style.display = vis ? "" : "none";
    d.style.left = `${x}px`; d.style.top = `${y - 8}px`;
  }
  if (ptMarker && ptMarker._pos) {
    const [x, y, vis] = project(toScene(...ptMarker._pos));
    ptMarker.style.display = vis ? "" : "none";
    ptMarker.style.left = `${x}px`; ptMarker.style.top = `${y}px`;
  }
}

async function onClick(e) {
  if (!host._down || Math.hypot(e.clientX - host._down[0], e.clientY - host._down[1]) > 4 || !mesh) return;
  const r = renderer.domElement.getBoundingClientRect();
  raycaster.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
  const hit = raycaster.intersectObject(mesh)[0];
  if (!hit) return;
  const x = hit.point.x * KM + terrain.cx, y = hit.point.y * KM + terrain.cy;
  const res = await fetch(`/api/point?x=${x}&y=${y}&direction=${last.dir}&speed=${last.speed}&site_id=${siteId}`);
  if (!res.ok) return;
  const p = await res.json();
  ptMarker._pos = [x, y, p.elevation];
  window.renderPoint(p);
}

async function loadArrows() {
  const ticket = ++arrowTicket;
  if (!last.arrows || !last.hasResults) { arrowData = null; buildArrows(); return; }
  const r = await fetch(`/api/arrows?direction=${last.dir}&site_id=${siteId}&local=1`);
  if (!r.ok || ticket !== arrowTicket) return;
  arrowData = await r.json();
  buildArrows();
}

function buildArrows() {
  if (arrowObj) { scene.remove(arrowObj); arrowObj.geometry.dispose(); arrowObj = null; }
  if (!arrowData || !terrain) return;
  const pts = [];
  for (const [x0, y0, z0, x1, y1, z1] of arrowData) {
    const a = toScene(x0, y0, z0), b = toScene(x1, y1, z1);
    const d = b.clone().sub(a), len = d.length();
    // arrowhead: two short strokes back from the tip, in the plane of the ground
    const back = d.clone().multiplyScalar(-0.35);
    const side = new THREE.Vector3(-d.y, d.x, 0).normalize().multiplyScalar(len * 0.16);
    const h1 = b.clone().add(back).add(side), h2 = b.clone().add(back).sub(side);
    pts.push(a, b, b, h1, b, h2);
  }
  const geo = new THREE.BufferGeometry().setFromPoints(pts);
  arrowObj = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: 0x111111, transparent: true, opacity: 0.8 }));
  scene.add(arrowObj);
}

async function drawField() {
  const ticket = ++pending;
  if (!last.hasResults) { $("msg3d").textContent = "No CFD results for this site yet."; return; }
  const r = await fetch(`/api/field?direction=${last.dir}&speed=${last.speed}&field=${last.field}&site_id=${siteId}&grid=1`);
  if (!r.ok || ticket !== pending) return;
  const f = await r.json();
  new THREE.TextureLoader().load(f.png, (tex) => {
    if (ticket !== pending) return;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
    const old = mesh.material;
    mesh.material = new THREE.MeshLambertMaterial({ map: tex });
    if (old.map) old.map.dispose();
    old.dispose();
  });
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => Math.round(f.vmin + t * (f.vmax - f.vmin)));
  $("legend3d").innerHTML = `<b>${f.label}</b><div class="bar" style="background:linear-gradient(90deg,${f.stops.join(",")})"></div>
    <div class="ticks">${ticks.map((t) => `<span>${t}</span>`).join("")}</div>`;
}

document.addEventListener("windstate", async (e) => {
  const s = e.detail;
  active = s.view === "3d";
  if (!active || !s.siteId) return;
  if (!renderer) init();
  resize();
  const changed = !terrain || s.siteId !== siteId;
  const fieldChanged = changed || ["dir", "speed", "field", "hasResults"].some((k) => s[k] !== last[k]);
  const arrowsChanged = changed || ["dir", "arrows", "hasResults"].some((k) => s[k] !== last[k]);
  last = s;
  if (changed) { siteId = s.siteId; await loadTerrain(siteId); }
  if (fieldChanged) drawField();
  if (arrowsChanged) loadArrows();
});
if (window.announce) window.announce();
