// Meshwerk renderer
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { ThreeMFLoader } from 'three/addons/loaders/3MFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { computeBoundsTree, disposeBoundsTree, acceleratedRaycast, MeshBVH } from 'three-mesh-bvh';
import { ICONS } from './icons.js';
import { SHAPES, makeShape, loadFont, makeText, getFont } from './shapes.js';
import { fontPicker, lastFont } from './fontpicker.js';
import { writeMsh, readMsh } from './project.js';
import * as PL from './plates.js';
import { MATTERS, matterOf, initMatter, dress } from './matter.js';
import { brush, BRUSHES, initSculpt, sculptDown, sculptMove, sculptUp, sculptHover, hideSculpt, sculptRing } from './sculpt.js';
import { initLaser, laserDown, laserMove, laserUp, hideLaser, laserFx, laserPanel } from './laser.js';
import { initPhysics, startPhysics, stopPhysics, physicsRunning, physicsState } from './physics.js';
import { TOOLS, initMeasure, openMeasure, hideMeasure, measureHover, measureClick, measureFrame, measureGroup, measureKind, gapBetween } from './measure.js';
import { initBore, openBore, boreHover, boreClick, hideBore, boreGhost, resizeBored, redrill, copyBore } from './bore.js';
import { initWelcome, showWelcome, hideWelcome, askName, rememberProject, fileNameFor } from './welcome.js';
import { initAddPanel, openAdd, openLibrary, openImageOptions } from './addpanel.js';
import { initInlay, openInlay, inlaysOf, attachInlayWorld, readPartsConfig, inlayPreviewReady } from './inlay.js';
import { unzipSync } from 'fflate';
import { initShapeParams, openShapeSettings, hasParams, isLinked, syncLinked, scaleParams } from './shapeparams.js';
import { flattenAppearance, hasAppearance, materialsOf, setEmissive, setWireframe, appearanceOf, textureBytes } from './appearance.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { MTLLoader } from 'three/addons/loaders/MTLLoader.js';
import { PLYLoader } from 'three/addons/loaders/PLYLoader.js';
import { initPrintPanel, showPrintPanel, slice as slicePrint, printNow, saveSliced, control as printControl, openPrinterSetup, printerStatus, hasSlice, printVia, printerInfo } from './printpanel.js';
import { initPrinterPage, showPrinterPage, toggleCamera, cameraOn } from './printerpage.js';

THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;
THREE.Mesh.prototype.raycast = acceleratedRaycast;
THREE.Object3D.DEFAULT_UP.set(0, 0, 1);

const api = window.forge;
const $ = (s) => document.querySelector(s);
const ACCENT = 0x22c55e;

// ====================================================================
// State
// ====================================================================
const state = {
  plates: 1, activePlate: 0,
  objects: [],            // THREE.Mesh[]
  selection: [],          // THREE.Mesh[] (ordered: first picked = primary)
  docPath: null,
  docName: 'Untitled',
  projectName: null,      // what you called it (saved inside the .msh); null until you say
  dirty: false,
  pristineCopy: false,    // true while the scene equals the .3mf on disk
  bambu: null,            // set while editing a Bambu Studio project (see "Bambu Studio projects")
  mode: 'translate',
  lockRatio: true,
  plate: { w: 256, d: 256 },
  wireframe: false,
  showGrid: true,
  ortho: false,
  keepOnPlate: true,
  snapObjects: true,      // moving / resizing snaps to nearby objects (magnet button; Alt = off while held)
  snap: 0,
  tool: null,             // 'split' | 'simplify' | 'text' | 'layflat' | null
  busy: false,
};
let nextId = 1;

// ====================================================================
// Renderer / scene (render on demand: zero GPU use while idle)
// ====================================================================
const viewport = $('#viewport');
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance', stencil: false });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setClearColor(0x000000, 0);
viewport.prepend(renderer.domElement);

const scene = new THREE.Scene();
const persp = new THREE.PerspectiveCamera(38, 1, 0.5, 20000);
const orthoCam = new THREE.OrthographicCamera(-1, 1, 1, -1, -10000, 10000);
let camera = persp;
for (const c of [persp, orthoCam]) c.up.set(0, 0, 1);
scene.add(persp, orthoCam);

scene.add(new THREE.HemisphereLight(0xffffff, 0x3a3f46, 0.85));
const keyLight = new THREE.DirectionalLight(0xffffff, 1.5);
keyLight.position.set(0.5, 0.6, 0.4);
const keyLight2 = keyLight.clone();
persp.add(keyLight); orthoCam.add(keyLight2);
const fill = new THREE.DirectionalLight(0xffffff, 0.5); fill.position.set(-1, 1, 0.3); scene.add(fill);

const controls = new OrbitControls(persp, renderer.domElement);
controls.enableDamping = false;
// middle-drag always orbits (even while a tool like Lay on face owns the left button)
controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.ROTATE, RIGHT: THREE.MOUSE.PAN };
controls.zoomToCursor = true;
controls.screenSpacePanning = true;
controls.addEventListener('change', () => { syncOrtho(); requestRender(); });

const transform = new TransformControls(persp, renderer.domElement);
transform.setSize(0.9); // normal size; fitGizmo() shrinks it near the edges of the view
const gizmo = transform.getHelper();
scene.add(gizmo);
const pivot = new THREE.Object3D();
scene.add(pivot);

let renderQueued = false;
function requestRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => { renderQueued = false; updateFloor(); fitGizmo(); renderer.render(scene, camera); measureFrame(); });
}
// Keep the arrows / rings / handles inside the view: near an edge the gizmo shrinks (down to about a sixth)
// just enough to fit, and grows back to normal when there's room again.
const GIZMO_SIZE = 0.9, GIZMO_MIN = 0.15;
const _gz = { v: new THREE.Vector3(), b: new THREE.Box3() };
function fitGizmo() {
  const g = transform._gizmo;
  if (!g || !transform.object || !gizmo.visible) return;
  const mode = g.gizmo[transform.mode];
  if (!mode) return;
  g.updateMatrixWorld(true);
  const W = renderer.domElement.clientWidth, H = renderer.domElement.clientHeight;
  if (!W || !H) return;
  const toPx = (v) => { const p = v.clone().project(camera); return [(p.x + 1) / 2 * W, (1 - p.y) / 2 * H, p.z]; };
  const [cx, cy, cz] = toPx(transform.object.getWorldPosition(_gz.v));
  if (cz > 1 || cz < -1) return; // centre is behind the camera: nothing sensible to fit
  // screen rectangle of the handles that are showing now
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  mode.traverseVisible((o) => {
    if (!o.geometry) return;
    if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
    const bb = _gz.b.copy(o.geometry.boundingBox).applyMatrix4(o.matrixWorld);
    for (let i = 0; i < 8; i++) {
      const [x, y] = toPx(new THREE.Vector3(i & 1 ? bb.max.x : bb.min.x, i & 2 ? bb.max.y : bb.min.y, i & 4 ? bb.max.z : bb.min.z));
      if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
  });
  if (!Number.isFinite(minX)) return;
  // room from the centre to each edge (the bottom bar covers ~70 px at the bottom)
  const pad = 10;
  const room = [cx - pad, W - pad - cx, cy - pad, H - 72 - cy];
  const need = [cx - minX, maxX - cx, cy - minY, maxY - cy];
  let fit = Infinity;
  for (let i = 0; i < 4; i++) if (need[i] > 1) fit = Math.min(fit, room[i] / need[i]);
  if (!Number.isFinite(fit)) return;
  const want = Math.min(GIZMO_SIZE, Math.max(GIZMO_MIN, transform.size * fit));
  if (Math.abs(want - transform.size) > 0.005) transform.size = want; // fires 'change' → one more frame
}
transform.addEventListener('change', requestRender);
transform.addEventListener('dragging-changed', (e) => { controls.enabled = !e.value; });

function resize() {
  const w = viewport.clientWidth, h = viewport.clientHeight;
  renderer.setSize(w, h, false);
  renderer.domElement.style.width = w + 'px';
  renderer.domElement.style.height = h + 'px';
  persp.aspect = w / h; persp.updateProjectionMatrix();
  syncOrtho();
  requestRender();
}
new ResizeObserver(resize).observe(viewport);

function syncOrtho() {
  if (!state.ortho) return;
  const w = viewport.clientWidth, h = viewport.clientHeight;
  const dist = persp.position.distanceTo(controls.target);
  const halfH = dist * Math.tan(THREE.MathUtils.degToRad(persp.fov / 2));
  orthoCam.left = -halfH * (w / h); orthoCam.right = halfH * (w / h);
  orthoCam.top = halfH; orthoCam.bottom = -halfH;
  orthoCam.position.copy(persp.position);
  orthoCam.quaternion.copy(persp.quaternion);
  orthoCam.updateProjectionMatrix();
}

// ---------- build plate ----------
const plateGroup = new THREE.Group();
scene.add(plateGroup);
const floorMat = new THREE.ShaderMaterial({
  transparent: true,
  depthWrite: false,
  side: THREE.DoubleSide,
  polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
  uniforms: {
    uCam: { value: new THREE.Vector3() },
    uFade: { value: 1000 },
    uPlate: { value: new THREE.Vector2(128, 128) },
    uCols: { value: 1 }, uCount: { value: 1 },
  },
  vertexShader: /* glsl */`
    varying vec3 vWorld;
    void main() {
      vec4 wp = modelMatrix * vec4(position, 1.0);
      vWorld = wp.xyz;
      gl_Position = projectionMatrix * viewMatrix * wp;
    }`,
  fragmentShader: /* glsl */`
    uniform vec3 uCam; uniform float uFade; uniform vec2 uPlate; uniform float uCols; uniform float uCount;
    varying vec3 vWorld;
    float gridLine(vec2 p, float size, float width) {
      vec2 c = p / size;
      vec2 g = abs(fract(c - 0.5) - 0.5) / (fwidth(c) * width);
      return 1.0 - min(min(g.x, g.y), 1.0);
    }
    void main() {
      vec2 p = vWorld.xy;
      float minor = gridLine(p, 10.0, 1.0);
      float major = gridLine(p, 50.0, 1.4);
      float dist = length(p - uCam.xy);
      float fade = 1.0 - smoothstep(uFade * 0.35, uFade, dist);
      vec2 stride = uPlate * 2.4;
      vec2 cell = floor(p / stride + 0.5);
      float idx = -cell.y * uCols + cell.x;
      vec2 local = abs(p - cell * stride);
      bool onBed = local.x <= uPlate.x && local.y <= uPlate.y && cell.x >= 0.0 && cell.x < uCols && cell.y <= 0.0 && idx < uCount;
      vec3 base = onBed ? vec3(0.86, 0.91, 0.87) : vec3(0.80, 0.82, 0.83);
      vec3 col = mix(base, vec3(0.50, 0.57, 0.53), max(minor * 0.55, major * 0.9));
      float a = (onBed ? 0.93 : 0.80) * fade;
      if (a < 0.003) discard;
      gl_FragColor = vec4(col, a);
    }`,
});
// keep the fade centred on what you're looking at
let floorMesh = null;
function updateFloor() {
  const cam = camera;
  floorMat.uniforms.uCam.value.copy(controls.target);
  const dist = cam.position.distanceTo(controls.target);
  floorMat.uniforms.uFade.value = Math.max(300, dist * 1.8);
  if (floorMesh) {
    const S = Math.max(4000, dist * 40);
    const snap = 500; // keep the grid pattern still while it follows
    floorMesh.scale.set(S, S, 1);
    floorMesh.position.set(Math.round(controls.target.x / snap) * snap, Math.round(controls.target.y / snap) * snap, 0);
    floorMesh.updateMatrixWorld(true);
  }
  // near/far follow the zoom, so a 5 mm part and a 2 km city area both draw cleanly
  const near = Math.max(0.1, dist / 2000), far = Math.max(20000, dist * 60);
  if (persp.near !== near || persp.far !== far) { persp.near = near; persp.far = far; persp.updateProjectionMatrix(); }
  if (orthoCam.far !== far) { orthoCam.near = -far; orthoCam.far = far; orthoCam.updateProjectionMatrix(); }
}
function buildPlate() {
  plateGroup.clear();
  const { w, d } = state.plate;
  // infinite floor: one big quad, grid drawn per-pixel on the GPU and faded with distance
  // unit square, resized and moved under the camera every frame (updateFloor): looks infinite,
  // stays precise (one giant quad shimmers because the GPU runs out of float precision)
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), floorMat);
  floorMesh = floor;
  floorMat.uniforms.uPlate.value.set(w / 2, d / 2);
  floor.renderOrder = -2;
  floor.frustumCulled = false;
  plateGroup.add(floor);
  const lines = (arr, color, opacity) => {
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3));
    const l = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color, transparent: true, opacity, depthWrite: false }));
    l.renderOrder = -1; return l;
  };
  floorMat.uniforms.uCols.value = PL.columns(state.plates);
  floorMat.uniforms.uCount.value = state.plates;
  for (let i = 0; i < state.plates; i++) {
    const o = PL.origin(i, state.plates, state.plate);
    const active = i === state.activePlate;
    const x0 = o.x - w / 2, x1 = o.x + w / 2, y0 = o.y - d / 2, y1 = o.y + d / 2;
    plateGroup.add(lines([x0, y0, 0.02, x1, y0, 0.02, x1, y0, 0.02, x1, y1, 0.02, x1, y1, 0.02, x0, y1, 0.02, x0, y1, 0.02, x0, y0, 0.02], active ? 0x16a34a : 0x7d8a82, 1));
    // little front marker
    const tri = new THREE.Mesh(new THREE.CircleGeometry(4, 3).rotateZ(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: active ? 0x16a34a : 0x7d8a82 }));
    tri.position.set(o.x, y0 - 7, 0.02); plateGroup.add(tri);
    if (state.plates > 1) {
      const c = document.createElement('canvas'); c.width = c.height = 64;
      const x = c.getContext('2d'); x.fillStyle = active ? '#16a34a' : '#6b7770'; x.font = 'bold 48px sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText(String(i + 1), 32, 34);
      const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
      const label = new THREE.Mesh(new THREE.PlaneGeometry(22, 22), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false }));
      label.position.set(x0 + 12, y0 - 12, 0.02); plateGroup.add(label);
    }
  }
  renderPlateBar();
  plateGroup.visible = state.showGrid;
  requestRender();
}

// selection box
const selBox = new THREE.Box3Helper(new THREE.Box3(), ACCENT);
selBox.material.depthTest = false; selBox.material.transparent = true; selBox.material.opacity = 0.75;
selBox.renderOrder = 10; selBox.visible = false;
scene.add(selBox);

// split plane preview
const splitPlane = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ color: ACCENT, transparent: true, opacity: 0.28, side: THREE.DoubleSide, depthWrite: false }));
splitPlane.visible = false; splitPlane.renderOrder = 5;
scene.add(splitPlane);
// arrow on the split plane: points to "side 1" (the top, for a flat cut)
const splitArrow = new THREE.ArrowHelper(new THREE.Vector3(0, 0, 1), new THREE.Vector3(), 10, ACCENT);
splitArrow.visible = false; splitArrow.renderOrder = 6;
splitArrow.traverse((o) => { if (o.material) { o.material.depthTest = false; o.material.transparent = true; } });
scene.add(splitArrow);

// ====================================================================
// Worker jobs + busy UI (hammer + anvil)
// ====================================================================
// One worker per core (minus one for the UI). Jobs queue up and run in parallel.
const CORES = Math.max(2, Math.min(32, (navigator.hardwareConcurrency || 4) - 1));
const pool = { workers: [], idle: [], queue: [], seq: 0, jobs: new Map() };
function spawnWorker() {
  const w = new Worker('worker.js');
  w.onmessage = (e) => {
    const m = e.data; const j = pool.jobs.get(m.id); if (!j) return;
    if (m.progress !== undefined) { if (j.onProgress) j.onProgress(m.progress); return; }
    pool.jobs.delete(m.id);
    if (m.error) j.reject(new Error(m.error)); else j.resolve(m.result);
    pool.idle.push(w); pump();
  };
  pool.workers.push(w);
  return w;
}
function pump() {
  while (pool.queue.length) {
    let w = pool.idle.pop();
    if (!w && pool.workers.length < CORES) w = spawnWorker();
    if (!w) return;
    const t = pool.queue.shift();
    pool.jobs.set(t.id, t);
    w.postMessage({ id: t.id, type: t.type, payload: t.payload }, t.transfers);
  }
}
function job(type, payload, transfers = [], onProgress = null) {
  return new Promise((resolve, reject) => {
    pool.queue.push({ id: ++pool.seq, type, payload, transfers, onProgress, resolve, reject });
    pump();
  });
}
// progress for n parallel jobs -> one bar
function tracker(label, n) {
  const parts = new Array(n).fill(0);
  setBusy(label, 0);
  return (i) => (p) => { parts[i] = p; setBusy(label, parts.reduce((a, b) => a + b, 0) / n); };
}
// warm a few workers up front so the first job starts instantly
requestIdleCallback(() => { while (pool.workers.length < Math.min(CORES, 4)) pool.idle.push(spawnWorker()); });

let busyTimer = null, busyShownAt = 0, busyDepth = 0;
function setBusy(label, p) {
  if (label) $('#busyLabel').textContent = label;
  const bar = $('#busyBar');
  if (p === undefined || p === null) bar.classList.add('indet');
  else { bar.classList.remove('indet'); bar.style.width = Math.round(Math.max(0, Math.min(1, p)) * 100) + '%'; }
}
async function busy(label, fn) {
  busyDepth++;
  state.busy = true;
  setBusy(label, null);
  if (busyDepth === 1) {
    busyTimer = setTimeout(() => { $('#busy').classList.remove('hidden'); busyShownAt = performance.now(); }, 90);
  }
  try {
    await nextFrame();
    return await fn();
  } finally {
    busyDepth--;
    if (busyDepth === 0) {
      clearTimeout(busyTimer);
      const shown = !$('#busy').classList.contains('hidden');
      const wait = shown ? Math.max(0, 450 - (performance.now() - busyShownAt)) : 0;
      setTimeout(() => { if (busyDepth === 0) { $('#busy').classList.add('hidden'); $('#busyBar').style.width = '0'; } }, wait);
      state.busy = false;
    }
  }
}
const nextFrame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));

// ====================================================================
// Objects
// ====================================================================
const PALETTE = ['#d9d9d9', '#f2f2f2', '#3c3c3c', '#16a34a', '#22c55e', '#86efac', '#0ea5e9', '#2563eb', '#7c3aed', '#db2777',
  '#ef4444', '#f97316', '#f59e0b', '#facc15', '#a3e635', '#14b8a6', '#8b5a2b', '#c0c0c0', '#d4af37', '#111111'];
let colorCursor = 0;
const DEFAULT_COLORS = ['#cfd4d8', '#7fc8a9', '#e8b04b', '#7aa6e0', '#e07a7a', '#b391e0', '#94d36b', '#e0a07a'];

function makeMaterial(color) {
  return new THREE.MeshStandardMaterial({ color, roughness: 0.55, metalness: 0.05, side: THREE.FrontSide, wireframe: state.wireframe });
}

function prepGeometry(g) {
  // center geometry around its bbox center; return the offset
  g.computeBoundingBox();
  const c = new THREE.Vector3(); g.boundingBox.getCenter(c);
  g.translate(-c.x, -c.y, -c.z);
  g.computeBoundingBox(); g.computeBoundingSphere();
  g.computeBoundsTree();
  return c;
}

function geometryFromArrays(r) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(r.position, 3));
  if (r.normal) g.setAttribute('normal', new THREE.BufferAttribute(r.normal, 3)); else g.computeVertexNormals();
  if (r.bvh) {
    // centred + BVH already built on a worker core
    g.boundsTree = MeshBVH.deserialize(r.bvh, g, { setIndex: true });
    g.userData.center = new THREE.Vector3().fromArray(r.center);
    g.computeBoundingBox(); g.computeBoundingSphere();
  }
  return g;
}

function createObject(geometry, { name, color, position, keepWorld, look } = {}) {
  let c;
  if (geometry.userData.center) { c = geometry.userData.center; delete geometry.userData.center; }
  else c = prepGeometry(geometry);
  // look: { materials, appearance } from src/appearance.js keeps textures / vertex colors / per-part materials
  const mat = look && look.appearance ? look.materials : makeMaterial(color || DEFAULT_COLORS[(nextId - 1) % DEFAULT_COLORS.length]);
  const mesh = new THREE.Mesh(geometry, mat);
  if (look && look.appearance) {
    mesh.userData.appearance = look.appearance;
    if (state.wireframe) setWireframe(mesh, true);
    // textures keep decoding after the model is in: redraw as each one arrives (rendering is on demand)
    for (const mt of [].concat(mat)) {
      const img = mt.map && mt.map.image;
      if (img && img.addEventListener && !img.complete) img.addEventListener('load', () => { mt.map.needsUpdate = true; requestRender(); }, { once: true });
    }
    setTimeout(requestRender, 300);
  }
  mesh.userData.id = nextId++;
  mesh.name = name || 'Object ' + mesh.userData.id;
  mesh.userData.color = look && look.appearance ? (color || look.color || '#cccccc') : '#' + mesh.material.color.getHexString();
  if (keepWorld) mesh.position.copy(c);
  else if (position) mesh.position.copy(position);
  mesh.updateMatrixWorld(true);
  return mesh;
}

function addObjects(meshes, { select = true, place = true } = {}) {
  for (const m of meshes) {
    if (place) placeNew(m);
    scene.add(m);
    state.objects.push(m);
  }
  if (select) setSelection(meshes);
  refreshAll();
}

function removeObjects(meshes) {
  for (const m of meshes) {
    scene.remove(m);
    const i = state.objects.indexOf(m); if (i >= 0) state.objects.splice(i, 1);
  }
  setSelection(state.selection.filter((m) => !meshes.includes(m)));
}

// Exact world bbox. The rotated/scaled box is cached per mesh, so moving
// a 5M-triangle model only costs a vector add per frame.
const _tmpBox = new THREE.Box3();
function meshBox(m) {
  m.updateMatrixWorld(true);
  const q = m.quaternion, s = m.scale;
  const key = `${m.geometry.uuid}|${q.x.toFixed(6)},${q.y.toFixed(6)},${q.z.toFixed(6)},${q.w.toFixed(6)}|${s.x},${s.y},${s.z}`;
  let c = m.userData._box;
  if (!c || c.key !== key) {
    const box = new THREE.Box3();
    const identityRot = Math.abs(q.w) > 0.999999;
    if (identityRot) {
      box.copy(m.geometry.boundingBox);
      box.min.multiply(s); box.max.multiply(s);
      const mn = box.min.clone().min(box.max), mx = box.min.clone().max(box.max); box.set(mn, mx);
    } else {
      const M = new THREE.Matrix4().compose(new THREE.Vector3(), q, s);
      const pos = m.geometry.attributes.position; const v = new THREE.Vector3();
      for (let i = 0; i < pos.count; i++) { v.fromBufferAttribute(pos, i).applyMatrix4(M); box.expandByPoint(v); }
    }
    c = m.userData._box = { key, box };
  }
  return _tmpBox.copy(c.box).translate(m.position);
}
function worldBox(meshes) {
  const b = new THREE.Box3();
  for (const m of meshes) b.union(meshBox(m));
  return b;
}

function placeNew(mesh) {
  // drop to plate and find a free spot near the center
  dropToPlate([mesh]);
  const size = new THREE.Vector3(); worldBox([mesh]).getSize(size);
  const home = PL.origin(state.activePlate, state.plates, state.plate);
  const others = state.objects.filter((o) => o.visible);
  if (!others.length) { mesh.position.x = home.x; mesh.position.y = home.y; mesh.updateMatrixWorld(true); return; }
  const tryAt = (x, y) => {
    mesh.position.x = x; mesh.position.y = y; mesh.updateMatrixWorld(true);
    const b = worldBox([mesh]).expandByScalar(2);
    return !others.some((o) => worldBox([o]).intersectsBox(b));
  };
  const step = Math.max(size.x, size.y) + 5;
  for (let ring = 0; ring < 12; ring++) {
    for (let i = -ring; i <= ring; i++) for (let j = -ring; j <= ring; j++) {
      if (Math.max(Math.abs(i), Math.abs(j)) !== ring) continue;
      if (tryAt(home.x + i * step, home.y + j * step)) return;
    }
  }
}

function dropToPlate(meshes) {
  for (const m of meshes) {
    const b = worldBox([m]);
    m.position.z -= b.min.z; m.updateMatrixWorld(true);
  }
}

// bake a world-space matrix into a fresh geometry (handles mirror / shear)
function bake(mesh, M) {
  const g = mesh.geometry.clone();
  g.disposeBoundsTree && (g.boundsTree = null);
  const full = M.clone().multiply(mesh.matrixWorld);
  g.applyMatrix4(full);
  if (full.determinant() < 0) flipWinding(g);
  const c = prepGeometry(g);
  // same triangles, only transformed: a Bambu object keeps its parts and painting
  setLineage(g, mesh.geometry.userData.bbl, new THREE.Matrix4().makeTranslation(-c.x, -c.y, -c.z).multiply(full));
  mesh.geometry = g;
  mesh.position.copy(c); mesh.quaternion.identity(); mesh.scale.set(1, 1, 1);
  mesh.updateMatrixWorld(true);
}
function flipWinding(g) {
  if (g.index) {
    const a = g.index.array; for (let i = 0; i < a.length; i += 3) { const t = a[i + 1]; a[i + 1] = a[i + 2]; a[i + 2] = t; }
    g.index.needsUpdate = true;
  } else {
    for (const name of ['position', 'normal']) {
      const at = g.attributes[name]; if (!at) continue;
      const a = at.array;
      for (let i = 0; i < a.length; i += 9) for (let k = 0; k < 3; k++) { const t = a[i + 3 + k]; a[i + 3 + k] = a[i + 6 + k]; a[i + 6 + k] = t; }
      at.needsUpdate = true;
    }
  }
}

function worldArrays(mesh) {
  // world-space non-indexed positions
  mesh.updateMatrixWorld(true);
  let g = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone();
  g.applyMatrix4(mesh.matrixWorld);
  if (mesh.matrixWorld.determinant() < 0) flipWinding(g);
  return { position: g.attributes.position.array, normal: g.attributes.normal ? g.attributes.normal.array : null };
}
function localItem(mesh) {
  const g = mesh.geometry;
  return {
    position: new Float32Array(g.attributes.position.array),
    normal: g.attributes.normal ? new Float32Array(g.attributes.normal.array) : null,
    index: g.index ? new Uint32Array(g.index.array) : null,
    matrix: mesh.matrixWorld.toArray(),
  };
}
const itemTransfers = (items) => items.flatMap((i) => [i.position.buffer, i.normal && i.normal.buffer, i.index && i.index.buffer].filter(Boolean));

function triCount(m) { const g = m.geometry; return (g.index ? g.index.count : g.attributes.position.count) / 3; }

// ====================================================================
// Undo / redo (snapshot of references, cheap)
// ====================================================================
const undoStack = [], redoStack = [];
function snapshot() {
  return {
    objects: state.objects.map((m) => ({ m, g: m.geometry, p: m.position.clone(), q: m.quaternion.clone(), s: m.scale.clone(), c: m.userData.color, e: m.userData.extruder, n: m.name, v: m.visible, mk: m.userData.matter, sc: m.userData.scorch, gr: m.userData.group, mat: m.material, ap: m.userData.appearance })),
    selection: state.selection.slice(),
    plates: state.plates, activePlate: state.activePlate,
  };
}
function pushUndo() {
  undoStack.push(snapshot());
  if (undoStack.length > 60) undoStack.shift();
  redoStack.length = 0;
  markDirty();
}
function restore(snap) {
  for (const m of state.objects) scene.remove(m);
  state.objects = [];
  for (const o of snap.objects) {
    const m = o.m;
    m.geometry = o.g; m.position.copy(o.p); m.quaternion.copy(o.q); m.scale.copy(o.s);
    m.name = o.n; m.visible = o.v; m.userData.extruder = o.e; m.userData.matter = o.mk; m.userData.scorch = o.sc; m.userData.group = o.gr;
    // material(s) back as they were (keeps textures / per-part colors), then the plain color
    if (o.mat) { m.material = o.mat; m.userData.appearance = o.ap; m.userData.color = o.c; if (!o.ap && m.material.color) m.material.color.set(o.c); }
    else setColor(m, o.c);
    m.updateMatrixWorld(true);
    scene.add(m); state.objects.push(m);
  }
  setSelection(snap.selection.filter((m) => state.objects.includes(m)));
  if (snap.plates !== state.plates) { state.plates = snap.plates; state.activePlate = snap.activePlate; buildPlate(); }
  markDirty();
  refreshAll();
  for (const m of state.objects) redrill(m);
}
function undo() { if (!undoStack.length || state.busy) return; redoStack.push(snapshot()); restore(undoStack.pop()); }
function redo() { if (!redoStack.length || state.busy) return; undoStack.push(snapshot()); restore(redoStack.pop()); }

function markDirty() {
  state.version = (state.version || 0) + 1; // lets the Print tab tell when a slice is out of date
  state.dirty = true; state.pristineCopy = false;
  api.setDirty(true); updateTitle();
  hideWelcome();
  queueRecovery();
}
function markClean() {
  state.dirty = false; api.setDirty(false); updateTitle();
  clearTimeout(recoveryTimer); recoveryTimer = 0;
  api.recoveryClear();
}

// ----- recovery file: a copy of unsaved work, written shortly after each change -----
let recoveryTimer = 0, recoveryWaiting = 0;
function queueRecovery(delay = 1200) {
  // while changes keep coming, still write at least every 15 seconds
  if (recoveryTimer && performance.now() - recoveryWaiting > 15000) return;
  if (!recoveryTimer) recoveryWaiting = performance.now();
  clearTimeout(recoveryTimer);
  recoveryTimer = setTimeout(writeRecovery, delay);
}
async function writeRecovery() {
  recoveryTimer = 0;
  if (!state.dirty) return;
  // not in the middle of a drag, a long job, or the physics walk (objects are only visiting then)
  if (state.busy || mouseHeld || physicsRunning()) { queueRecovery(800); return; }
  try {
    if (!state.objects.length) { await api.recoveryClear(); return; }
    const bytes = await writeMsh(projectData());
    if (state.dirty) await api.recoveryWrite(bytes, { name: state.docName, projectName: state.projectName, docPath: state.docPath, keepFormat: !!state.keepFormat });
  } catch (e) { console.error(e); }
}
const projectData = () => ({ name: state.projectName, objects: state.objects, plates: state.plates, inlaysOf, camera: persp.position.toArray(), target: controls.target.toArray(), bambu: state.bambu });

async function loadRecovery(rid) {
  const r = await api.recoveryRead(rid);
  if (!r) return false;
  if (!(await importFiles([{ name: `${r.meta.name || 'Recovered'}.msh`, data: r.data, path: null }], { replace: true }))) return false;
  state.docPath = r.meta.docPath || null;
  state.projectName = r.meta.projectName || null;
  state.docName = r.meta.name || 'Untitled';
  state.keepFormat = !!r.meta.keepFormat;
  if (state.bambu && state.docPath && extOf(state.docPath) === '3mf') await noteDisk(state.docPath);
  await api.recoveryClaim(rid);
  undoStack.length = 0; redoStack.length = 0;
  markDirty();
  toast('Recovered your unsaved work');
  return true;
}
async function offerRecovery(found, busyWindow) {
  const names = found.map((f) => `“${f.name}” (${new Date(f.time).toLocaleString()})`).join(', ');
  const r = await ask('Load your recovered work?', `Meshwerk didn't close properly. There are unsaved changes in ${names}.`, ['Load', 'Delete', 'Not now']);
  if (r === 1) for (const f of found) await api.recoveryDiscard(f.rid);
  if (r !== 0) return;
  const here = busyWindow ? null : found[0];
  for (const f of found) if (f !== here) await api.newWindow(f.rid);
  if (here) await loadRecovery(here.rid);
}

// ----- new project -----
async function newProject() {
  if (!(await confirmDiscard())) return;
  const name = await askName({ ok: 'Create', skip: true });
  if (name === null) return;
  clearScene();
  state.docPath = null; state.projectName = name || null; state.docName = name || 'Untitled'; markClean(); state.pristineCopy = false;
  homeView(); refreshAll(); hideWelcome();
}
async function rememberOpen() {
  if (state.docPath) await rememberProject(state.docPath, state.docName, await makeThumbnail());
}
function updateTitle() {
  $('#docname').textContent = state.docName + (state.dirty ? ' •' : '');
  api.setTitle(`${state.docName}${state.dirty ? ' •' : ''} - Meshwerk`);
  $('#undoBtn').disabled = !undoStack.length; $('#redoBtn').disabled = !redoStack.length;
}

// ====================================================================
// Selection
// ====================================================================
function setSelection(list) {
  if (state.toolTargets && !state.toolTargets.every((m) => list.includes(m) && m.visible !== false)) setTool(null);
  for (const m of state.objects) setEmissive(m, 0x000000);
  // picking one of a group picks them all
  state.selection = [...new Set(list.flatMap(mates))].filter((m) => m.visible !== false);
  for (const m of state.selection) setEmissive(m, 0x0b3d1c);
  updateGizmo();
  refreshUI();
}
const mates = (m) => (m.userData.group ? state.objects.filter((o) => o.userData.group === m.userData.group) : [m]);
function groupSel() {
  if (state.selection.length < 2) { toast('Select two or more objects (Ctrl+click), then Group', true); return; }
  pushUndo();
  const id = `g${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  for (const m of state.selection) m.userData.group = id;
  refreshAll(); toast(`Grouped ${state.selection.length} objects`);
}
function ungroupSel() {
  if (!state.selection.some((m) => m.userData.group)) { toast('Nothing grouped is selected', true); return; }
  pushUndo();
  for (const m of state.selection) delete m.userData.group;
  refreshAll(); toast('Ungrouped');
}
// what it is made of. In a Bambu project the colour is the filament, so it stays.
function setMatter(key) {
  if (!needSel()) return;
  pushUndo();
  for (const m of state.selection) {
    if (key) m.userData.matter = key; else delete m.userData.matter;
    if (key && !state.bambu) setColor(m, MATTERS[key].color);
  }
  refreshAll();
}
// a mesh whose triangles were changed by hand: shape settings and textures no longer apply
function freeForm(m) {
  if (hasAppearance(m)) { m.material = makeMaterial(m.userData.color); delete m.userData.appearance; }
  if (state.selection.includes(m)) setEmissive(m, 0x0b3d1c);
}

function updateGizmo() {
  const sel = state.selection;
  if (!sel.length || ownMouse()) { transform.detach(); selBox.visible = false; requestRender(); return; }
  const b = worldBox(sel);
  selBox.box.copy(b); selBox.visible = true;
  const c = new THREE.Vector3(); b.getCenter(c);
  pivot.position.copy(c); pivot.quaternion.identity(); pivot.scale.set(1, 1, 1);
  pivot.updateMatrixWorld(true);
  transform.attach(pivot);
  transform.setMode(state.mode);
  transform.setSpace('world');
  requestRender();
}

// ---------- snap to other objects while moving ----------
// The moving selection's box snaps to nearby objects: touching side by side (my max to its min),
// flush edges (min to min, max to max), centres lined up, stacked on top; and its bottom to the plate.
// Resizing snaps too (resizeSnap). The magnet button turns snapping on/off; holding Alt switches it
// off until you let go. A green outline shows the face or line it snapped to.
let altDown = false, ctrlDown = false, lastPointer = null;
function setAlt(on) {
  if (on === altDown) return;
  altDown = on;
  if (on) hideSnapGuide();
  syncSnapBtn();
}
// the button shows what's in effect right now: dark while snapping is off (or Alt is held)
function syncSnapBtn() {
  const b = $('#snapBtn'); if (!b) return;
  b.classList.toggle('active', state.snapObjects && !altDown);
  b.title = state.snapObjects ? 'Snapping is on (hold Alt to switch it off)' : 'Snapping is off (click to turn it on)';
}
window.addEventListener('keydown', (e) => { if (e.key === 'Alt') setAlt(true); if (e.key === 'Control') ctrlDown = true; }, true);
window.addEventListener('keyup', (e) => { if (e.key === 'Alt') setAlt(false); if (e.key === 'Control') ctrlDown = false; }, true);
window.addEventListener('blur', () => { setAlt(false); ctrlDown = false; });
for (const t of ['pointerdown', 'pointermove', 'pointerup']) window.addEventListener(t, (e) => { setAlt(e.altKey); ctrlDown = e.ctrlKey || e.metaKey; lastPointer = { x: e.clientX, y: e.clientY }; }, true);
const snapGuide = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: ACCENT, depthTest: false, transparent: true }));
snapGuide.renderOrder = 7; snapGuide.visible = false; snapGuide.frustumCulled = false;
scene.add(snapGuide);
function snapTargets(moving) {
  const skip = new Set(moving);
  const links = new Set(state.mode === 'scale' ? moving.filter(isLinked).map((o) => o.geometry.userData.params.link) : []);
  return state.objects.filter((o) => o.visible && !skip.has(o) && !(isLinked(o) && links.has(o.geometry.userData.params.link))).map((o) => worldBox([o]));
}
// how far (mm) counts as "close": about 10 screen pixels at the current zoom
function snapReach() {
  const dist = camera.position.distanceTo(controls.target);
  const h = renderer.domElement.clientHeight || 800;
  const perPx = camera.isPerspectiveCamera ? 2 * dist * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) / h : (camera.top - camera.bottom) / camera.zoom / h;
  return Math.min(10, Math.max(0.2, perPx * 10));
}
function isNear(box, t, reach) {
  return t.min.x - reach <= box.max.x && t.max.x + reach >= box.min.x && t.min.y - reach <= box.max.y && t.max.y + reach >= box.min.y && t.min.z - reach <= box.max.z && t.max.z + reach >= box.min.z;
}
// guide: the rectangle in the snapped plane (axis ax at `at`) covering both boxes
function snapRect(lines, ax, at, box, target) {
  const u = new THREE.Box3().copy(box);
  if (target) u.union(target);
  const [p, q] = ['x', 'y', 'z'].filter((a) => a !== ax);
  const corner = (pv, qv) => { const v = new THREE.Vector3(); v[ax] = at; v[p] = pv; v[q] = qv; return v; };
  const c = [corner(u.min[p], u.min[q]), corner(u.max[p], u.min[q]), corner(u.max[p], u.max[q]), corner(u.min[p], u.max[q])];
  for (let i = 0; i < 4; i++) lines.push(c[i], c[(i + 1) % 4]);
}
// Resizing: a face that moves snaps to another object's face or centre (or the plate, for the bottom).
// fixed = the point that stays put; s = scale factors (changed in place); axes = axes being scaled;
// main = the axis being dragged; locked = all three scale together.
function resizeSnap(box0, fixed, s, axes, main, locked, targets) {
  snapGuide.visible = false;
  if (!state.snapObjects || altDown || !targets.length) return;
  const reach = snapReach();
  const resized = () => {
    const b = new THREE.Box3();
    for (const a of ['x', 'y', 'z']) { b.min[a] = fixed[a] + s[a] * (box0.min[a] - fixed[a]); b.max[a] = fixed[a] + s[a] * (box0.max[a] - fixed[a]); }
    return b;
  };
  const now = resized();
  const close = targets.filter((t) => isNear(now, t, reach));
  let best = null;
  for (const a of ['x', 'y', 'z']) {
    if (!axes.includes(a)) continue;
    for (const c0 of [box0.min[a], box0.max[a]]) {
      const arm = c0 - fixed[a];
      if (Math.abs(arm) < 1e-6) continue; // this face stays put
      const at = fixed[a] + s[a] * arm;
      const tryAt = (to, t) => {
        // faces that only follow along (locked) don't hold on to what they were already lined up with
        if (main && a !== main && Math.abs(to - c0) < 1e-3) return;
        const d = to - at, k = (to - fixed[a]) / arm;
        if (Math.abs(d) <= reach && k > 1e-3 && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, k, a, to, t };
      };
      for (const t of close) { tryAt(t.min[a], t); tryAt(t.max[a], t); tryAt((t.min[a] + t.max[a]) / 2, t); }
      if (a === 'z') tryAt(0, null);
    }
  }
  if (!best) return;
  if (locked) s.set(best.k, best.k, best.k); else s[best.a] = best.k;
  const lines = [];
  snapRect(lines, best.a, best.to, resized(), best.t);
  snapGuide.geometry.setFromPoints(lines); snapGuide.visible = true;
}
// box = where the selection would be; axes = which axes may move ('xy' on the plate, or the gizmo's axes)
// returns the correction to add, and draws the guide
function objectSnap(box, targets, axes) {
  snapGuide.visible = false;
  if (!state.snapObjects || altDown || !targets.length) return new THREE.Vector3();
  const reach = snapReach();
  const out = new THREE.Vector3();
  const lines = [];
  const close = targets.filter((t) => isNear(box, t, reach));
  for (const ax of ['x', 'y', 'z']) {
    if (!axes.includes(ax)) continue;
    let best = null;
    const lo = box.min[ax], hi = box.max[ax], mid = (lo + hi) / 2;
    const tryPair = (mine, theirs, t, kind) => { const d = theirs - mine; if (Math.abs(d) <= reach && (!best || Math.abs(d) < Math.abs(best.d) - 1e-9 || (Math.abs(Math.abs(d) - Math.abs(best.d)) < 1e-9 && kind < best.kind))) best = { d, at: theirs, t, kind }; };
    for (const t of close) {
      const tm = (t.min[ax] + t.max[ax]) / 2;
      tryPair(hi, t.min[ax], t, 0); tryPair(lo, t.max[ax], t, 0); // touching
      tryPair(lo, t.min[ax], t, 1); tryPair(hi, t.max[ax], t, 1); // flush
      tryPair(mid, tm, t, 2); // centred
    }
    if (ax === 'z') tryPair(lo, 0, null, 0); // back onto the plate
    if (!best) continue;
    out[ax] = best.d;
    const moved = box.clone(); moved.min[ax] += best.d; moved.max[ax] += best.d;
    snapRect(lines, ax, best.at, moved, best.t);
  }
  if (lines.length) { snapGuide.geometry.setFromPoints(lines); snapGuide.visible = true; }
  return out;
}
function hideSnapGuide() { if (snapGuide.visible) { snapGuide.visible = false; requestRender(); } }

// ---------- gizmo drag: apply pivot delta to all selected ----------
let drag = null;
transform.addEventListener('mouseDown', () => {
  pushUndo();
  pivot.updateMatrixWorld(true);
  drag = {
    pivot0: pivot.matrixWorld.clone(), inv0: pivot.matrixWorld.clone().invert(),
    starts: state.selection.map((m) => ({ m, M: m.matrixWorld.clone(), onPlate: Math.abs(worldBox([m]).min.z) < 0.01 })),
    box0: worldBox(state.selection), p0: pivot.position.clone(), targets: snapTargets(state.selection),
  };
  drag.side = state.mode === 'scale' ? grabbedSide(transform.axis) : null;
});
// Scale handle on one axis: which end did you grab? The opposite face then stays put, so only the side
// you pull grows (hold Ctrl to stretch both sides from the middle).
function grabbedSide(axis) {
  if (!['X', 'Y', 'Z'].includes(axis)) return null;
  const ax = axis.toLowerCase();
  const b = drag.box0;
  let sign = 1;
  if (lastPointer) {
    const r = renderer.domElement.getBoundingClientRect();
    const toScreen = (v) => { const p = v.clone().project(camera); return new THREE.Vector2((p.x + 1) / 2 * r.width + r.left, (1 - p.y) / 2 * r.height + r.top); };
    const c = drag.p0.clone();
    const dir = new THREE.Vector3(); dir[ax] = 1;
    const sc = toScreen(c), sa = toScreen(c.clone().add(dir.multiplyScalar(Math.max(1, b.getSize(new THREE.Vector3())[ax])))).sub(sc);
    const sp = new THREE.Vector2(lastPointer.x, lastPointer.y).sub(sc);
    if (sa.lengthSq() > 1e-6 && sp.dot(sa) < 0) sign = -1;
  }
  // grabbed the + end: keep the min face; grabbed the − end: keep the max face
  // a fixed plane through the start point that contains the axis and faces the camera: the mouse is
  // measured on it, so the measurement doesn't drift as the object (and the gizmo) grows
  const dirA = new THREE.Vector3(); dirA[ax] = 1;
  const view = camera.getWorldDirection(new THREE.Vector3());
  const n = view.clone().sub(dirA.clone().multiplyScalar(view.dot(dirA)));
  if (n.lengthSq() < 1e-8) n.set(ax === 'z' ? 1 : 0, 0, ax === 'z' ? 0 : 1);
  const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(n.normalize(), drag.p0);
  const hit0 = lastPointer ? pointerOnPlane(lastPointer, plane) : null;
  return { ax, sign, anchor: sign > 0 ? b.min[ax] : b.max[ax], plane, hit0 };
}
function pointerOnPlane(pt, plane) {
  const r = renderer.domElement.getBoundingClientRect();
  raycaster.setFromCamera(new THREE.Vector2((pt.x - r.left) / r.width * 2 - 1, -((pt.y - r.top) / r.height) * 2 + 1), camera);
  return raycaster.ray.intersectPlane(plane, new THREE.Vector3());
}
transform.addEventListener('objectChange', () => {
  if (!drag) return;
  pivot.updateMatrixWorld(true);
  if (state.snap && !altDown && state.mode === 'translate') {
    pivot.position.x = Math.round(pivot.position.x / state.snap) * state.snap;
    pivot.position.y = Math.round(pivot.position.y / state.snap) * state.snap;
    pivot.updateMatrixWorld(true);
  }
  if (state.mode === 'translate') {
    const moved = pivot.position.clone().sub(drag.p0);
    const axes = (transform.axis || 'XYZ').toLowerCase();
    const fix = objectSnap(drag.box0.clone().translate(moved), drag.targets, axes);
    if (fix.lengthSq()) { pivot.position.add(fix); pivot.updateMatrixWorld(true); }
  }
  // one axis handle: the face follows the mouse 1:1 (the library's own factor is a ratio measured from the
  // centre to the handle tip, so the face moved slower than the mouse). Ctrl = both sides, each 1:1.
  if (state.mode === 'scale' && drag.side) {
    const { ax, sign, plane, hit0 } = drag.side;
    const hit = hit0 && lastPointer ? pointerOnPlane(lastPointer, plane) : null;
    const moved = (hit ? hit[ax] - hit0[ax] : transform.pointEnd[ax] - transform.pointStart[ax]) * sign;
    const size0 = Math.max(1e-6, drag.box0.max[ax] - drag.box0.min[ax]);
    const f = Math.max(0.01 / size0, (size0 + moved * (ctrlDown ? 2 : 1)) / size0);
    if (state.lockRatio) pivot.scale.set(f, f, f);
    else { pivot.scale.set(1, 1, 1); pivot.scale[ax] = f; }
    pivot.updateMatrixWorld(true);
  } else if (state.mode === 'scale' && state.lockRatio) {
    // lock on, other handles: scale evenly (use whichever axis moved the most)
    const sc = pivot.scale;
    const f = [sc.x, sc.y, sc.z].reduce((best, v) => (Math.abs(v - 1) > Math.abs(best - 1) ? v : best), 1);
    if (sc.x !== f || sc.y !== f || sc.z !== f) { sc.set(f, f, f); pivot.updateMatrixWorld(true); }
  }
  if (state.mode === 'scale') {
    // one-sided stretch: the far face (and the bottom) stay where they were; otherwise the middle stays
    const fixed = drag.p0.clone();
    if (drag.side && !ctrlDown) {
      fixed[drag.side.ax] = drag.side.anchor;
      if (drag.side.ax !== 'z') fixed.z = drag.box0.min.z; // locked: grows up, not into the plate
    }
    const axes = state.lockRatio ? 'xyz' : drag.side ? drag.side.ax : (transform.axis || 'XYZ').toLowerCase();
    resizeSnap(drag.box0, fixed, pivot.scale, axes, drag.side && drag.side.ax, state.lockRatio, drag.targets);
    for (const a of ['x', 'y', 'z']) pivot.position[a] = drag.p0[a] + (1 - pivot.scale[a]) * (fixed[a] - drag.p0[a]);
    pivot.updateMatrixWorld(true);
  }
  const delta = pivot.matrixWorld.clone().multiply(drag.inv0);
  for (const s of drag.starts) {
    const M = delta.clone().multiply(s.M);
    s.m.matrixAutoUpdate = false;
    s.m.matrix.copy(M); s.m.matrixWorld.copy(M);
  }
  // a box or lid being stretched: the other half follows as you drag
  if (state.mode === 'scale') syncLinked(state.selection, (m) => new THREE.Vector3().setFromMatrixScale(m.matrix), false);
  refreshSizeFields();
  requestRender();
});
function boxFromMatrices() {
  const b = new THREE.Box3();
  for (const m of state.selection) {
    const gb = m.geometry.boundingBox.clone().applyMatrix4(m.matrixWorld); b.union(gb);
  }
  return b;
}
transform.addEventListener('mouseUp', () => {
  hideSnapGuide();
  if (!drag) return;
  const delta = pivot.matrixWorld.clone().multiply(drag.inv0);
  finishTransform(drag.starts, delta, state.mode);
  drag = null;
});

// mode 'translate' = the user is placing it on purpose (e.g. lifting it onto another part): never snap back down
function finishTransform(starts, delta, mode = 'other') {
  const pos = new THREE.Vector3(), quat = new THREE.Quaternion(), scl = new THREE.Vector3();
  for (const s of starts) {
    const m = s.m;
    m.matrixAutoUpdate = true;
    const M = delta.clone().multiply(s.M);
    // a drilled object that is being scaled cuts its holes again at their own size (lid boxes do that below)
    if (!isLinked(m) && resizeBored(m, s.M, M)) {
      if (mode !== 'translate' && state.keepOnPlate && s.onPlate) dropToPlate([m]);
      continue;
    }
    // shear or mirror? bake into the mesh, otherwise just decompose.
    M.decompose(pos, quat, scl);
    const recomposed = new THREE.Matrix4().compose(pos, quat, scl);
    const shear = !matricesClose(recomposed, M) || M.determinant() < 0;
    // (a linked box / lid is rebuilt from its numbers below, so it keeps its turn instead of being baked)
    if (shear && !isLinked(m)) {
      m.position.set(0, 0, 0); m.quaternion.identity(); m.scale.set(1, 1, 1); m.updateMatrixWorld(true);
      // M maps local->world; bake(m, M) applies M * identity
      bake(m, M);
    } else {
      m.position.copy(pos); m.quaternion.copy(quat); m.scale.copy(scl);
      m.updateMatrixWorld(true);
    }
    // moves never snap back: an object may sit below the plate while you edit (e.g. to cut it there).
    // rotate/scale keep a plate-resting object on the plate, if "Keep objects on plate" is on
    if (mode !== 'translate' && state.keepOnPlate && s.onPlate) dropToPlate([m]);
  }
  if (mode !== 'translate') syncLinked(starts.map((s) => s.m), (m) => m.scale, true);
  updateGizmo();
  refreshAll();
}
function matricesClose(a, b) {
  for (let i = 0; i < 16; i++) if (Math.abs(a.elements[i] - b.elements[i]) > 1e-4 * Math.max(1, Math.abs(b.elements[i]))) return false;
  return true;
}
// apply a world matrix about the selection (used by buttons & size fields)
function applyDelta(delta, meshes = state.selection, mode = 'other') {
  if (!meshes.length) return;
  pushUndo();
  const starts = meshes.map((m) => ({ m, M: m.matrixWorld.clone(), onPlate: Math.abs(worldBox([m]).min.z) < 0.01 }));
  finishTransform(starts, delta, mode);
}
function aroundCenter(M, meshes = state.selection, bottom = false) {
  const b = worldBox(meshes); const c = new THREE.Vector3(); b.getCenter(c);
  if (bottom) c.z = b.min.z;
  return new THREE.Matrix4().makeTranslation(c.x, c.y, c.z).multiply(M).multiply(new THREE.Matrix4().makeTranslation(-c.x, -c.y, -c.z));
}

// ====================================================================
// Picking & direct drag on the plate
// ====================================================================
const raycaster = new THREE.Raycaster();
raycaster.firstHitOnly = true;
const ndc = new THREE.Vector2();
function pick(ev) {
  if (ev.ray) raycaster.set(ev.ray.origin, ev.ray.direction);
  else {
    const r = renderer.domElement.getBoundingClientRect();
    ndc.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
  }
  // in the physics sim there are also placed things and cut pieces, which are only in the scene
  const list = physicsRunning() ? scene.children.filter((o) => o.isMesh && o.visible && o.geometry.boundsTree && o.userData.id !== undefined) : state.objects.filter((o) => o.visible);
  const hits = raycaster.intersectObjects(list, false);
  return hits[0] || null;
}
function rayToZPlane(ev, z) {
  const r = renderer.domElement.getBoundingClientRect();
  ndc.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  const p = new THREE.Vector3();
  return raycaster.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 0, 1), -z), p) ? p : null;
}

// middle click (no drag) on an object: move it to the middle of the plate (X 0, Y 0; height stays).
// on a selected object it centres the whole selection as one group. Middle drag still orbits.
let midDown = null;
viewport.addEventListener('pointerdown', (ev) => {
  if (ev.button === 1 && ev.target === renderer.domElement) midDown = { x: ev.clientX, y: ev.clientY, t: performance.now() };
}, true);
window.addEventListener('pointerup', (ev) => {
  if (ev.button !== 1 || !midDown) return;
  const d = midDown; midDown = null;
  if (Math.hypot(ev.clientX - d.x, ev.clientY - d.y) > 4 || performance.now() - d.t > 600 || state.busy || ownMouse()) return;
  const hit = pick(ev); if (!hit) return;
  const group = state.selection.includes(hit.object) ? state.selection.slice() : [hit.object];
  if (group !== state.selection) setSelection(group);
  centerOnPlate(group);
});
function centerOnPlate(meshes) {
  const c = new THREE.Vector3(); worldBox(meshes).getCenter(c);
  if (Math.abs(c.x) < 1e-6 && Math.abs(c.y) < 1e-6) return;
  applyDelta(new THREE.Matrix4().makeTranslation(-c.x, -c.y, 0), meshes, 'translate');
}

const ownMouse = () => ['layflat', 'bore', 'measure', 'sculpt', 'laser'].includes(state.tool);
let down = null;
viewport.addEventListener('pointerdown', (ev) => {
  if (ev.target !== renderer.domElement || state.busy || physicsRunning()) return;
  if (ev.button !== 0) return;
  if (transform.dragging || transform.axis) { controls.enabled = false; down = { x: ev.clientX, y: ev.clientY, gizmo: true }; return; } // gizmo has it
  const hit = pick(ev);
  down = { x: ev.clientX, y: ev.clientY, hit, moved: false };
  if (state.tool === 'sculpt' || state.tool === 'laser') {
    // on an object the tool works; beside it, dragging orbits
    down = { x: ev.clientX, y: ev.clientY, moved: false, gizmo: true };
    if (!hit) return;
    controls.enabled = false;
    renderer.domElement.setPointerCapture(ev.pointerId);
    if (state.tool === 'laser') { down.laser = true; laserDown(ev); } else down.sculpt = sculptDown(ev, hit);
    return;
  }
  if (state.tool === 'measure') { down = { x: ev.clientX, y: ev.clientY, moved: false, gizmo: true, measure: true }; return; } // drag still orbits
  if (state.tool === 'bore') { down = { x: ev.clientX, y: ev.clientY, moved: false, gizmo: true, bore: hit }; return; } // drag still orbits
  if (state.tool === 'layflat') {
    // clicking a face lays it flat; dragging empty space still orbits
    if (hit) { layFlat(hit); controls.enabled = false; } else down = { x: ev.clientX, y: ev.clientY, hit: null, moved: false, gizmo: true };
    return;
  }
  if (hit) {
    const m = hit.object;
    if (ev.ctrlKey || ev.metaKey || ev.shiftKey) {
      if (state.selection.includes(m)) { const gone = mates(m); setSelection(state.selection.filter((x) => !gone.includes(x))); }
      else setSelection([...state.selection, m]);
      controls.enabled = false;
      down = null;
      return;
    }
    if (!state.selection.includes(m)) setSelection([m]);
    // start dragging selected objects along the plate
    controls.enabled = false;
    const start = rayToZPlane(ev, hit.point.z);
    down.drag = { z: hit.point.z, start, orig: state.selection.map((o) => o.position.clone()), undoPushed: false, box0: worldBox(state.selection), targets: snapTargets(state.selection) };
    renderer.domElement.setPointerCapture(ev.pointerId);
  }
}, true);

viewport.addEventListener('pointermove', (ev) => {
  if (state.tool === 'bore' && ev.target === renderer.domElement && !ev.buttons && !state.busy) boreHover(pick(ev));
  if (state.tool === 'measure' && ev.target === renderer.domElement && !ev.buttons && !state.busy) measureHover(ev);
  if (state.tool === 'sculpt') { if (down && down.sculpt) sculptMove(ev); else if (!ev.buttons && ev.target === renderer.domElement) sculptHover(pick(ev)); }
  if (state.tool === 'laser' && (down ? down.laser : !ev.buttons && ev.target === renderer.domElement)) laserMove(ev);
  if (!down) return;
  if (Math.hypot(ev.clientX - down.x, ev.clientY - down.y) > 3) down.moved = true;
  const d = down.drag;
  if (d && down.moved && d.start) {
    const p = rayToZPlane(ev, d.z); if (!p) return;
    if (!d.undoPushed) { pushUndo(); d.undoPushed = true; }
    let dx = p.x - d.start.x, dy = p.y - d.start.y;
    if (state.snap && !altDown) { dx = Math.round(dx / state.snap) * state.snap; dy = Math.round(dy / state.snap) * state.snap; }
    const fix = objectSnap(d.box0.clone().translate(new THREE.Vector3(dx, dy, 0)), d.targets, 'xy');
    dx += fix.x; dy += fix.y;
    state.selection.forEach((o, i) => { o.position.x = d.orig[i].x + dx; o.position.y = d.orig[i].y + dy; o.updateMatrixWorld(true); });
    updateGizmo(); refreshSizeFields(); requestRender();
  }
});

window.addEventListener('pointerup', (ev) => {
  hideSnapGuide();
  if (!down) { controls.enabled = true; return; }
  if (down.sculpt) sculptUp();
  if (down.laser) laserUp();
  if (!down.gizmo && !down.moved && !down.hit && ev.target === renderer.domElement && state.tool !== 'layflat') setSelection([]);
  if (down.drag && down.drag.undoPushed) refreshAll();
  if (down.bore && !down.moved && state.tool === 'bore') boreClick(down.bore);
  if (down.measure && !down.moved && state.tool === 'measure' && ev.target === renderer.domElement) measureClick(ev);
  down = null;
  controls.enabled = true;
});

// lay-on-face: rotate so the clicked face points down
function layFlat(hit) {
  const m = hit.object;
  const n = hit.face.normal.clone().transformDirection(m.matrixWorld).normalize();
  const q = new THREE.Quaternion().setFromUnitVectors(n, new THREE.Vector3(0, 0, -1));
  const R = new THREE.Matrix4().makeRotationFromQuaternion(q);
  applyDelta(aroundCenter(R, [m]), [m]);
  dropToPlate([m]); refreshAll();
  setTool(null);
  setSelection([m]);
  toast('Laid flat on the selected face');
}

// ====================================================================
// Commands
// ====================================================================
function needSel(n = 1, msg) {
  if (state.selection.length < n) { toast(msg || (n === 1 ? 'Select an object first' : `Select at least ${n} objects`), true); return false; }
  return true;
}

function insertShape(kind) {
  pushUndo();
  if (SHAPES[kind].pair) {
    // two separate objects that share their numbers
    const link = newLink();
    const [box, lid] = ['box', 'lid'].map((part) => createObject(makeShape(kind, { part, link }), { name: part === 'box' ? 'Box' : 'Lid' }));
    addObjects([box]);
    addObjects([lid]);
    setSelection([box]);
    return;
  }
  const g = makeShape(kind);
  const m = createObject(g, { name: SHAPES[kind].label });
  addObjects([m]);
}

const newLink = () => Math.random().toString(36).slice(2, 10);
// copies of a box + lid are linked to each other, not to the originals
function relink(meshes) {
  const ids = new Map();
  for (const m of meshes) {
    if (!isLinked(m)) continue;
    const params = m.geometry.userData.params;
    if (!ids.has(params.link)) ids.set(params.link, newLink());
    const g = m.geometry.clone();
    g.userData = { ...m.geometry.userData, params: { ...params, link: ids.get(params.link) } };
    prepGeometry(g);
    copyBore(m.geometry, g);
    m.geometry = g;
  }
}
function duplicate() {
  if (!needSel()) return;
  pushUndo();
  const b = worldBox(state.selection); const size = new THREE.Vector3(); b.getSize(size);
  const regroup = new Map();
  const clones = state.selection.map((m) => {
    // textured / multi-color objects keep their look (materials cloned, textures shared)
    const c = new THREE.Mesh(m.geometry, hasAppearance(m) ? materialsOf(m).map((x) => x.clone()) : makeMaterial(m.userData.color));
    if (hasAppearance(m)) c.userData.appearance = m.userData.appearance;
    c.position.copy(m.position); c.quaternion.copy(m.quaternion); c.scale.copy(m.scale);
    c.position.x += size.x + 5;
    c.userData.matter = m.userData.matter;
    c.userData.scorch = m.userData.scorch;
    // the copies of a group form their own group
    if (m.userData.group) c.userData.group = regroup.get(m.userData.group) || regroup.set(m.userData.group, `${m.userData.group}.${nextId}`).get(m.userData.group);
    c.userData.id = nextId++; c.userData.color = m.userData.color; c.userData.extruder = m.userData.extruder; c.name = m.name + ' copy';
    for (const k of inlaysOf(m)) c.add(k.clone()); // bottom inlays come along
    c.updateMatrixWorld(true);
    return c;
  });
  relink(clones);
  addObjects(clones, { place: false });
}

function deleteSel() {
  if (!needSel()) return;
  pushUndo();
  removeObjects(state.selection.slice());
  refreshAll();
}

function mirror(axis) {
  if (!needSel()) return;
  const S = new THREE.Matrix4().makeScale(axis === 'x' ? -1 : 1, axis === 'y' ? -1 : 1, axis === 'z' ? -1 : 1);
  applyDelta(aroundCenter(S));
}

function rotate90(axis) {
  if (!needSel()) return;
  const R = new THREE.Matrix4();
  if (axis === 'x') R.makeRotationX(Math.PI / 2); else if (axis === 'y') R.makeRotationY(Math.PI / 2); else R.makeRotationZ(Math.PI / 2);
  applyDelta(aroundCenter(R));
}

function dropSel() {
  const list = state.selection.length ? state.selection : state.objects;
  if (!list.length) return;
  pushUndo(); dropToPlate(list); updateGizmo(); refreshAll();
}

function centerSel() {
  const list = state.selection.length ? state.selection : state.objects;
  if (!list.length) return;
  pushUndo();
  const b = worldBox(list); const c = new THREE.Vector3(); b.getCenter(c);
  for (const m of list) { m.position.x -= c.x; m.position.y -= c.y; m.updateMatrixWorld(true); }
  updateGizmo(); refreshAll();
}

function arrange() {
  const list = (state.selection.length > 1 ? state.selection : state.objects).filter((m) => m.visible);
  if (!list.length) return;
  pushUndo();
  const gap = 6;
  // a selection is tidied on the plate you're on; everything at once fills plate after plate
  if (state.selection.length <= 1) {
    const boxes = list.map((m) => worldBox([m]));
    const spots = PL.pack(boxes.map((b) => ({ w: b.max.x - b.min.x, d: b.max.y - b.min.y })), state.plate, gap);
    const need = Math.max(...spots.map((s) => s.plate)) + 1;
    if (need > 1 || state.plates > 1) {
      if (need > state.plates) { state.plates = need; buildPlate(); }
      list.forEach((m, i) => {
        const o = PL.origin(spots[i].plate, state.plates, state.plate);
        const c = new THREE.Vector3(); boxes[i].getCenter(c);
        m.position.x += o.x + spots[i].x - c.x; m.position.y += o.y + spots[i].y - c.y;
        m.updateMatrixWorld(true);
      });
      dropToPlate(list);
      updateGizmo(); refreshAll(); frameAll();
      toast(`Arranged ${list.length} objects on ${need} plate${need > 1 ? 's' : ''}`);
      return;
    }
  }
  const home = PL.origin(state.activePlate, state.plates, state.plate);
  const items = list.map((m) => { const b = worldBox([m]); const s = new THREE.Vector3(); b.getSize(s); return { m, b, s }; })
    .sort((a, b) => b.s.y - a.s.y);
  const totalArea = items.reduce((a, i) => a + (i.s.x + gap) * (i.s.y + gap), 0);
  const rowW = Math.max(Math.sqrt(totalArea) * 1.15, Math.max(...items.map((i) => i.s.x)));
  let x = 0, y = 0, rowH = 0; const placed = [];
  for (const it of items) {
    if (x > 0 && x + it.s.x > rowW) { x = 0; y += rowH + gap; rowH = 0; }
    placed.push({ it, x, y }); x += it.s.x + gap; rowH = Math.max(rowH, it.s.y);
  }
  const W = Math.max(...placed.map((p) => p.x + p.it.s.x)), H = y + rowH;
  for (const p of placed) {
    const c = new THREE.Vector3(); p.it.b.getCenter(c);
    p.it.m.position.x += home.x + (p.x + p.it.s.x / 2 - W / 2) - c.x;
    p.it.m.position.y += home.y + (H / 2 - p.y - p.it.s.y / 2) - c.y;
    p.it.m.updateMatrixWorld(true);
  }
  dropToPlate(list);
  updateGizmo(); refreshAll();
  toast(`Arranged ${list.length} object${list.length > 1 ? 's' : ''}`);
}

async function boolean(op) {
  const sel = state.selection.filter((m) => m.visible);
  if (sel.some((m) => inlaysOf(m).length)) { toast('Remove the bottom inlays first (Edit › Bottom inlay), then merge, and add them again', true); return; }
  if (sel.length < 2) { toast(op === 'subtract' ? 'Select the object to keep first, then the cutters (Ctrl+click)' : 'Select two or more objects (Ctrl+click)', true); return; }
  const verb = { union: 'Merging', subtract: 'Subtracting', intersect: 'Intersecting' }[op];
  await busy(`${verb} ${sel.length} objects`, async () => {
    const items = sel.map(localItem);
    try {
      const t0 = performance.now();
      let r;
      if (op === 'subtract') {
        // A − (B ∪ C ∪ …): the cutters are unioned in parallel first
        const cutters = items.slice(1);
        const cutter = cutters.length > 1 ? await reduceCsg('union', cutters, `${verb}: combining ${cutters.length} cutters`, false) : cutters[0];
        setBusy(`${verb}`, null);
        [r] = await job('csg', { op, items: [items[0], cutter], final: true }, itemTransfers([items[0], cutter]));
      } else {
        r = await reduceCsg(op, items, `${verb} ${items.length} objects`, true);
      }
      console.log(`${op} of ${items.length} objects: ${Math.round(performance.now() - t0)} ms on up to ${CORES} cores`);
      pushUndo();
      const keep = sel[0];
      const m = createObject(geometryFromArrays(r), { name: keep.name, color: keep.userData.color, keepWorld: true });
      inherit(m, sel.find((x) => x.geometry.userData.bbl) || keep);
      removeObjects(sel);
      addObjects([m], { place: false });
      toast(`${verb.replace(/ing$/, 'ed')} into “${m.name}” · ${triCount(m).toLocaleString()} triangles`);
    } catch (e) { toast(e.message, true); }
  });
}

// Pairwise tree reduction: n objects -> ceil(log2 n) rounds, each round's pairs run on separate cores.
async function reduceCsg(op, items, label, final) {
  let level = items;
  const total = items.length - 1;
  let done = 0, round = 0;
  while (level.length > 1) {
    round++;
    const pairs = [];
    const next = [];
    for (let i = 0; i < level.length; i += 2) {
      if (i + 1 < level.length) pairs.push([level[i], level[i + 1]]); else next.push(level[i]);
    }
    const last = level.length === 2;
    const partial = new Array(pairs.length).fill(0);
    const show = () => setBusy(`${label} · round ${round}, ${pairs.length} on ${Math.min(pairs.length, CORES)} core${pairs.length > 1 ? 's' : ''}`, (done + partial.reduce((a, b) => a + b, 0)) / total);
    show();
    const results = await Promise.all(pairs.map(([a, b], i) =>
      job('csg', { op, items: [a, b], final: final && last }, itemTransfers([a, b]), (p) => { partial[i] = p; show(); })
        .then(([r]) => { done++; partial[i] = 0; show(); return r; })));
    level = [...results, ...next];
  }
  return level[0];
}

// cut: a number (flat cut at that height) or { point:[x,y,z], normal:[x,y,z] } for a plane at any angle
async function doSplit(cut, keep) {
  const m = state.selection[0];
  const plane = typeof cut === 'number' ? { z: cut } : cut;
  const n = new THREE.Vector3().fromArray(plane.normal || [0, 0, 1]).normalize();
  const flatish = Math.abs(n.z) > 0.7;
  await busy('Splitting', async () => {
    try {
      // top and bottom are cut at the same time on two cores
      const sides = keep === 'both' ? ['top', 'bottom'] : [keep];
      const tr = tracker(`Splitting on ${sides.length} core${sides.length > 1 ? 's' : ''}`, sides.length);
      const parts = (await Promise.all(sides.map((part, i) => {
        const item = localItem(m);
        return job('split', { item, ...plane, part }, itemTransfers([item]), tr(i));
      }))).flat();
      if (!parts.length) throw new Error('The cut plane does not pass through the object.');
      pushUndo();
      const label = (part) => flatish === (n.z > 0) ? part : (part === 'top' ? 'bottom' : 'top');
      const made = parts.map((p) => {
        const x = createObject(geometryFromArrays(p), { name: `${m.name} (${flatish ? label(p.part) : p.part === 'top' ? 'side 1' : 'side 2'})`, color: m.userData.color, keepWorld: true });
        x.userData.splitSide = p.part; return x;
      });
      for (const x of made) inherit(x, m);
      removeObjects([m]);
      addObjects(made, { place: false });
      // separate the halves a little (along the cut's normal) so you can see the cut
      const front = made.find((x) => x.userData.splitSide === 'top');
      if (front && made.length === 2) { front.position.add(n.clone().multiplyScalar(4)); front.updateMatrixWorld(true); }
      for (const x of made) delete x.userData.splitSide;
      if (keep !== 'both' || state.keepOnPlate) dropToPlate(made);
      updateGizmo(); refreshAll();
      toast(`Split into ${made.length} part${made.length > 1 ? 's' : ''}`);
    } catch (e) { toast(e.message, true); }
  });
}

async function doSimplify(ratio) {
  const targets = state.selection.slice();
  await busy('Simplifying', async () => {
    pushUndo();
    await perObject(targets, 'simplify', { ratio }, `Simplifying ${targets.length} object${targets.length > 1 ? 's' : ''}`, (m, r, before) =>
      toast(`${m.name}: ${before.toLocaleString()} → ${triCount(m).toLocaleString()} triangles`));
    updateGizmo(); refreshAll();
  });
}

// run a mesh job for each object in parallel (one core each), then swap the geometry in place
async function perObject(targets, type, extra, label, onDone) {
  const tr = tracker(label, targets.length);
  await Promise.all(targets.map(async (m, i) => {
    const item = localItem(m);
    const before = triCount(m);
    try {
      const [r] = await job(type, { item: { ...item, matrix: null }, ...extra }, itemTransfers([item]), tr(i));
      // nothing to repair: leave the mesh alone so Bambu painting survives
      if (type === 'repair' && !r.removed && m.geometry.userData.bbl) { onDone(m, r, before); return; }
      const g = geometryFromArrays(r);
      const off = g.userData.center; delete g.userData.center;
      setLineage(g, m.geometry.userData.bbl, new THREE.Matrix4().makeTranslation(-off.x, -off.y, -off.z), true);
      m.geometry = g;
      // keep the object where it was (the result comes back re-centred)
      m.position.add(off.multiply(m.scale).applyQuaternion(m.quaternion));
      m.updateMatrixWorld(true);
      onDone(m, r, before);
    } catch (e) { toast(`${m.name}: ${e.message}`, true); }
  }));
}

async function doRepair() {
  if (!needSel()) return;
  const targets = state.selection.slice();
  await busy('Repairing', async () => {
    pushUndo();
    await perObject(targets, 'repair', {}, `Repairing ${targets.length} object${targets.length > 1 ? 's' : ''}`, (m, r) =>
      toast(r.removed ? `${m.name}: removed ${r.removed.toLocaleString()} bad triangles` : `${m.name}: no problems found`));
    updateGizmo(); refreshAll();
  });
}

// Extrude down: fill from the object's underside straight down to the plate (like 3D Builder).
// The lowest downward-facing triangles (nothing of the object below them) are replaced by
// walls down to the plate plus a copy of them flattened onto the plate: a closed mesh, no CSG needed.
function extrudeDownGeometry(m) {
  m.updateMatrixWorld(true);
  const src = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry;
  const P = src.attributes.position;
  const n = P.count, W = new Float32Array(n * 3);
  const v = new THREE.Vector3();
  for (let i = 0; i < n; i++) { v.fromBufferAttribute(P, i).applyMatrix4(m.matrixWorld); W[i * 3] = v.x; W[i * 3 + 1] = v.y; W[i * 3 + 2] = v.z; }
  if (m.matrixWorld.determinant() < 0) for (let t = 0; t < n; t += 3) for (let k = 0; k < 3; k++) { const a = W[(t + 1) * 3 + k]; W[(t + 1) * 3 + k] = W[(t + 2) * 3 + k]; W[(t + 2) * 3 + k] = a; }
  const box = new THREE.Box3(); box.setFromArray(W);
  const size = box.getSize(new THREE.Vector3());
  const eps = Math.max(1e-4, size.length() * 1e-6);
  const base = Math.min(0, box.min.z);
  // which triangles face down and have nothing of the object underneath them
  const tris = n / 3, down = new Uint8Array(tris);
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), nrm = new THREE.Vector3();
  const rc = new THREE.Raycaster(); rc.firstHitOnly = true;
  const inv = m.matrixWorld.clone().invert();
  const dirLocal = new THREE.Vector3(0, 0, -1).transformDirection(inv);
  const saved = m.material; m.material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }); // hit faces from either side
  let count = 0;
  for (let t = 0; t < tris; t++) {
    a.fromArray(W, t * 9); b.fromArray(W, t * 9 + 3); c.fromArray(W, t * 9 + 6);
    nrm.subVectors(c, b).cross(a.clone().sub(b)).normalize();
    if (!(nrm.z < -0.02)) continue;
    if (a.z - base < eps && b.z - base < eps && c.z - base < eps) continue; // already on the plate
    const o = a.clone().add(b).add(c).divideScalar(3); o.z -= eps * 10;
    // cast in the object's own frame (BVH lives there)
    rc.ray.origin.copy(o).applyMatrix4(inv); rc.ray.direction.copy(dirLocal);
    rc.far = Infinity;
    const hits = []; m.raycast(rc, hits);
    if (hits.some((h) => h.point.z > base + eps)) continue; // something of the object below: not the underside
    down[t] = 1; count++;
  }
  m.material = saved;
  if (!count) return null;
  // weld positions to find the outline of the underside
  const key = (i) => `${Math.round(W[i * 3] / eps)},${Math.round(W[i * 3 + 1] / eps)},${Math.round(W[i * 3 + 2] / eps)}`;
  const edges = new Set();
  for (let t = 0; t < tris; t++) if (down[t]) for (let k = 0; k < 3; k++) edges.add(key(t * 3 + k) + '|' + key(t * 3 + (k + 1) % 3));
  const out = [];
  const push = (x, y, z) => out.push(x, y, z);
  const tri = (p, q, r) => {
    // skip zero-area triangles (wall ends that already touch the plate)
    const ux = q[0] - p[0], uy = q[1] - p[1], uz = q[2] - p[2], vx = r[0] - p[0], vy = r[1] - p[1], vz = r[2] - p[2];
    const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
    if (cx * cx + cy * cy + cz * cz < 1e-18) return;
    push(...p); push(...q); push(...r);
  };
  const pt = (i) => [W[i * 3], W[i * 3 + 1], W[i * 3 + 2]];
  const flat = (i) => [W[i * 3], W[i * 3 + 1], base];
  for (let t = 0; t < tris; t++) {
    const i0 = t * 3, i1 = i0 + 1, i2 = i0 + 2;
    if (!down[t]) { push(...pt(i0)); push(...pt(i1)); push(...pt(i2)); continue; }
    tri(flat(i0), flat(i1), flat(i2)); // the same triangle on the plate, still facing down
    for (let k = 0; k < 3; k++) {
      const p = i0 + k, q = i0 + (k + 1) % 3;
      if (edges.has(key(q) + '|' + key(p))) continue; // inner edge of the underside
      // wall down from the outline edge p→q
      tri(pt(p), pt(q), flat(q));
      tri(pt(p), flat(q), flat(p));
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(out, 3));
  g.computeVertexNormals();
  return { geometry: g, filled: count };
}
async function extrudeDown() {
  if (!needSel()) return;
  const targets = state.selection.slice();
  await busy('Extruding down', async () => {
    const done = [];
    for (const m of targets) {
      if (inlaysOf(m).length) { toast(`${m.name}: remove the bottom inlays first`, true); continue; }
      const r = extrudeDownGeometry(m);
      if (!r) { toast(`${m.name}: already sits flat on the plate`); continue; }
      done.push([m, r]);
    }
    if (!done.length) return;
    pushUndo();
    const made = done.map(([m, r]) => {
      const x = createObject(r.geometry, { name: m.name, color: m.userData.color, keepWorld: true });
      inherit(x, m);
      return x;
    });
    removeObjects(done.map(([m]) => m));
    addObjects(made, { place: false });
    setSelection(made);
    updateGizmo(); refreshAll();
    toast(made.length === 1 ? `${made[0].name}: extruded down to the plate` : `Extruded ${made.length} objects down to the plate`);
  });
}

function setColor(m, hex) {
  // painting a textured / multi-color object makes it one solid color (undo brings the look back)
  if (hasAppearance(m)) {
    const sel = state.selection.includes(m);
    m.material = makeMaterial(hex);
    delete m.userData.appearance;
    if (sel) setEmissive(m, 0x0b3d1c);
  }
  m.userData.color = hex; m.material.color.set(hex);
}
function paint(hex) {
  if (!needSel()) return;
  pushUndo();
  for (const m of state.selection) setColor(m, hex);
  refreshAll();
}

// ====================================================================
// Tools (side panel)
// ====================================================================
const panel = $('#toolpanel');
function setTool(t) {
  // commit whatever is being typed in the panel before it goes away, and give the keyboard back
  if (panel.contains(document.activeElement)) document.activeElement.blur();
  state.tool = t;
  if (t !== 'bore') hideBore();
  if (t !== 'measure') hideMeasure();
  if (t !== 'sculpt') hideSculpt();
  if (t !== 'laser') hideLaser();
  laserPanel(t === 'laser');
  // panels that configure particular objects close by themselves when those are deselected
  state.toolTargets = ['shape', 'split', 'simplify', 'inlay'].includes(t) ? state.selection.slice() : null;
  splitPlane.visible = splitArrow.visible = false;
  panel.classList.toggle('hidden', !t || t === 'layflat' || t === 'sculpt' || t === 'laser');
  renderer.domElement.style.cursor = ownMouse() ? 'crosshair' : '';
  if (t === 'layflat') toast('Click the face that should sit on the plate (Esc to cancel)');
  updateGizmo();
  buildRibbon();
  requestRender();
}

function openSplit() {
  if (!needSel(1, 'Select one object to split')) return;
  const m = state.selection[0];
  if (inlaysOf(m).length) { toast('Remove the bottom inlays first (Edit › Bottom inlay), then split', true); return; }
  setSelection([m]);
  setTool('split');
  const b = worldBox([m]);
  const c = new THREE.Vector3(); b.getCenter(c);
  const r = Math.max(b.getBoundingSphere(new THREE.Sphere()).radius, 1);
  // the plane: tilt around X (front/back) and Y (left/right), then slide it along its normal
  let tx = 0, ty = 0, off = 0, keep = 'both';
  const normal = () => new THREE.Vector3(0, 0, 1).applyEuler(new THREE.Euler(THREE.MathUtils.degToRad(tx), THREE.MathUtils.degToRad(ty), 0, 'XYZ')).normalize();
  const flat = () => Math.abs(normal().z) > 0.7;
  const place = () => {
    const n = normal();
    splitPlane.position.copy(c).add(n.clone().multiplyScalar(off));
    splitPlane.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
    splitPlane.scale.set(r * 2.4 + 10, r * 2.4 + 10, 1);
    splitPlane.visible = true;
    splitArrow.position.copy(splitPlane.position); splitArrow.setDirection(n); splitArrow.setLength(r * 0.6 + 5, (r * 0.6 + 5) * 0.25, (r * 0.6 + 5) * 0.12);
    splitArrow.visible = true;
    // keep buttons say Top/Bottom for a flat-ish cut, Side 1/Side 2 (1 = the arrow's side) for a steep one
    const [t1, t2] = flat() ? ['Top', 'Bottom'] : ['Side 1 (arrow)', 'Side 2'];
    $('#spK [data-k=top]').textContent = t1; $('#spK [data-k=bottom]').textContent = t2;
    $('#spZ').textContent = off.toFixed(2); $('#spTX').textContent = tx; $('#spTY').textContent = ty;
    requestRender();
  };
  panel.innerHTML = `<h3>Split</h3>
    <label>Tilt front/back: <b id="spTX"></b>°</label>
    <input id="spRX" type="range" min="-90" max="90" step="1" value="0">
    <label>Tilt left/right: <b id="spTY"></b>°</label>
    <input id="spRY" type="range" min="-90" max="90" step="1" value="0">
    <div class="seg" id="spP"><button data-p="0,0" class="on" title="Horizontal cut">Flat</button><button data-p="90,0" title="Upright, cuts front from back">Front</button><button data-p="0,90" title="Upright, cuts left from right">Side</button><button data-p="45,0" title="45° front/back">45°</button></div>
    <label>Position: <b id="spZ"></b> mm from the middle</label>
    <input id="spR" type="range" min="${-r}" max="${r}" step="0.01" value="0">
    <label>Keep</label>
    <div class="seg" id="spK"><button data-k="both" class="on">Both</button><button data-k="top">Top</button><button data-k="bottom">Bottom</button></div>
    <div class="row"><button class="btn" id="spC">Cancel</button><button class="btn primary" id="spGo">Split</button></div>
    <div class="note">Tilt the plane to cut at any angle; the arrow shows side 1.</div>`;
  const syncPresets = () => panel.querySelectorAll('#spP button').forEach((x) => x.classList.toggle('on', x.dataset.p === `${tx},${ty}`));
  $('#spRX').oninput = (e) => { tx = +e.target.value; syncPresets(); place(); };
  $('#spRY').oninput = (e) => { ty = +e.target.value; syncPresets(); place(); };
  panel.querySelectorAll('#spP button').forEach((bt) => bt.onclick = () => {
    [tx, ty] = bt.dataset.p.split(',').map(Number); $('#spRX').value = tx; $('#spRY').value = ty; syncPresets(); place();
  });
  $('#spR').oninput = (e) => { off = +e.target.value; place(); };
  panel.querySelectorAll('#spK button').forEach((bt) => bt.onclick = () => {
    keep = bt.dataset.k; panel.querySelectorAll('#spK button').forEach((x) => x.classList.toggle('on', x === bt));
  });
  $('#spC').onclick = () => setTool(null);
  $('#spGo').onclick = () => {
    const n = normal(), p = c.clone().add(n.clone().multiplyScalar(off));
    setTool(null);
    doSplit({ point: p.toArray(), normal: n.toArray() }, keep);
  };
  place();
}

function openSimplify() {
  if (!needSel()) return;
  setTool('simplify');
  const tris = state.selection.reduce((a, m) => a + triCount(m), 0);
  let pct = 50;
  panel.innerHTML = `<h3>Simplify</h3>
    <label>Keep <b id="smP">50</b>% of triangles</label>
    <input id="smR" type="range" min="2" max="95" value="50">
    <div class="note">Now: ${tris.toLocaleString()} triangles → about <b id="smT"></b></div>
    <div class="row"><button class="btn" id="smC">Cancel</button><button class="btn primary" id="smGo">Simplify</button></div>`;
  const upd = () => { $('#smP').textContent = pct; $('#smT').textContent = Math.round(tris * pct / 100).toLocaleString(); };
  $('#smR').oninput = (e) => { pct = +e.target.value; upd(); };
  $('#smC').onclick = () => setTool(null);
  $('#smGo').onclick = () => { setTool(null); doSimplify(pct / 100); };
  upd();
}

async function openText() {
  setTool('text');
  panel.innerHTML = `<h3>3D Text</h3>
    <label>Text</label><input id="txT" type="text" value="Meshwerk" spellcheck="false">
    <div id="txFont"></div>
    <label>Height (mm)</label><input id="txS" type="number" value="12" min="1" step="1">
    <label>Thickness (mm)</label><input id="txD" type="number" value="4" min="0.4" step="0.5">
    <div class="row"><button class="btn" id="txC">Cancel</button><button class="btn primary" id="txGo">Add text</button></div>`;
  $('#txT').focus(); $('#txT').select();
  $('#txC').onclick = () => setTool(null);
  const picker = fontPicker($('#txFont'), api, { initial: await lastFont(api), text: $('#txT').value });
  $('#txT').addEventListener('input', () => picker.setText($('#txT').value));
  const go = async () => {
    const text = $('#txT').value.trim(); if (!text) return;
    const size = +$('#txS').value || 12, depth = +$('#txD').value || 4;
    const fontFile = picker.file();
    setTool(null);
    await busy('Shaping text', async () => {
      let font;
      try { font = await getFont(api, fontFile); } catch (e) { toast(e.message, true); return; }
      const g = makeText(font, text, size * 1.35, depth);
      if (!g) { toast('Nothing to add', true); return; }
      pushUndo();
      addObjects([createObject(g, { name: `Text “${text}”` })]);
    });
  };
  $('#txGo').onclick = go;
  $('#txT').onkeydown = (e) => { if (e.key === 'Enter') go(); };
}

// ====================================================================
// Files
// ====================================================================
const extOf = (n) => n.split('.').pop().toLowerCase();
const stem = (n) => n.replace(/\.[^.]+$/, '');

async function importFiles(files, { replace = false } = {}) {
  if (!files.length) return 0;
  const label = files.length > 1 ? `Opening ${files.length} files` : `Opening ${files[0].name}`;
  return await busy(label, async () => {
    // every file parses (and builds its BVH) on its own core
    const tr = tracker(label, files.length);
    const results = await Promise.all(files.map(async (f, i) => {
      try {
        const ext = extOf(f.name);
        const data = f.data instanceof Uint8Array ? f.data : new Uint8Array(f.data);
        if (ext === 'msh') return await openMsh(data, replace && files.length === 1);
        if (ext === '3mf') return await parse3mf(data, f.name, tr(i), replace && files.length === 1);
        // formats with their own look (textures / colors) load on the main thread
        if (ext === 'glb' || ext === 'gltf') return await parseGltf(data, f.name, f.path);
        if (ext === 'obj') return await parseObj(data, f.name, f.path);
        if (ext === 'ply') return await parsePly(data, f.name);
        if (['stl'].includes(ext)) {
          const copy = data.slice();
          const [r] = await job('parse', { ext, data: copy, name: f.name }, [copy.buffer], tr(i));
          return [createObject(geometryFromArrays(r), { name: stem(f.name) })];
        }
        toast(`Unsupported file: ${f.name}`, true);
      } catch (e) { console.error(e); toast(`Could not open ${f.name}: ${e.message}`, true); }
      return [];
    }));
    const made = results.flat();
    if (!made.length) return 0;
    if (replace) { clearScene(); } else pushUndo();
    const project = made[0].userData.project;
    if (project) useProject(project);
    for (const m of made) delete m.userData.project;
    const fromProject = made.some((m) => m.userData.fromProject);
    const view = made[0].userData.view;
    delete made[0].userData.view;
    if (replace) state.loadedName = (view && view.name) || null;
    if (view && replace && view.plates > 1) { state.plates = view.plates; buildPlate(); }
    addObjects(made, { place: !fromProject && made.length === 1 });
    if (!fromProject && made.length > 1) { dropToPlate(made); }
    for (const m of made) redrill(m);
    frameAll();
    // a project opens looking the way you left it
    if (view && replace) { persp.position.fromArray(view.camera); controls.target.fromArray(view.target); controls.update(); syncOrtho(); requestRender(); }
    // say so when something is bigger than the plate (it's shown at its real size, not shrunk)
    const big = made.find((m) => { const s = new THREE.Vector3(); worldBox([m]).getSize(s); return s.x > state.plate.w || s.y > state.plate.d; });
    if (big) {
      const s = new THREE.Vector3(); worldBox([big]).getSize(s);
      const fmt = (v) => (v >= 10000 ? (v / 1000).toFixed(1) + ' m' : Math.round(v) + ' mm');
      toast(`“${big.name}” is ${fmt(s.x)} × ${fmt(s.y)}, bigger than the ${state.plate.w} mm plate. It's shown at its real size; scale it down to print it.`);
    }
    const tris = made.reduce((a, m) => a + triCount(m), 0);
    toast(`Loaded ${made.length} object${made.length > 1 ? 's' : ''} · ${tris.toLocaleString()} triangles`
      + (project ? ' · Bambu project, print settings kept' : ''));
    return made.length;
  });
}

// .msh: our own project format (src/project.js). Positions are kept exactly as saved.
async function openMsh(data, asProject) {
  const r = await readMsh(data, { makeMaterial, nextId: () => nextId++ });
  for (const m of r.meshes) { m.userData.fromProject = true; if (state.wireframe) setWireframe(m, true); }
  if (!r.meshes.length) return [];
  if (asProject) {
    if (r.bambu) r.meshes[0].userData.project = r.bambu;
    r.meshes[0].userData.view = { camera: r.camera, target: r.target, plates: r.plates, name: r.name };
  } else {
    // added into another scene: its boxes must not link to ones already here, and it is no Bambu project
    relink(r.meshes);
    for (const m of r.meshes) delete m.geometry.userData.bbl;
  }
  return r.meshes;
}

async function parse3mf(data, name, onProgress = () => {}, asProject = false) {
  onProgress(0.1);
  const copy = data.slice();
  const { project } = await job('bambuRead', { data: copy }, [copy.buffer]);
  if (project && project.items.length) return await bambuObjects(project, data, name, asProject, onProgress);
  const group = new ThreeMFLoader().parse(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
  group.updateMatrixWorld(true);
  onProgress(0.4);
  await nextFrame();
  const pending = [];
  // our own multi-part objects (body + bottom inlays): which filament each part uses;
  // and the file's unit (3MF can be micron … meter), so sizes come in right
  let partsCfg = new Map();
  let unitScale = 1, unitName = 'millimeter';
  try {
    const z = unzipSync(data, { filter: (f) => f.name === 'Metadata/model_settings.config' || f.name === '3D/3dmodel.model' });
    if (z['Metadata/model_settings.config']) partsCfg = readPartsConfig(new TextDecoder().decode(z['Metadata/model_settings.config']));
    if (z['3D/3dmodel.model']) {
      const head = new TextDecoder().decode(z['3D/3dmodel.model'].subarray(0, 4096));
      const u = (head.match(/<model\b[^>]*\bunit="([^"]+)"/i) || [])[1];
      if (u) { unitName = u.toLowerCase(); unitScale = { micron: 0.001, millimeter: 1, centimeter: 10, inch: 25.4, foot: 304.8, meter: 1000 }[unitName] || 1; }
    }
  } catch {}
  const toMm = new THREE.Matrix4().makeScale(unitScale, unitScale, unitScale);
  const roots = group.children.length ? group.children : [group];
  for (const root of roots) {
    const geos = []; let color = null;
    const partColors = [];
    root.updateMatrixWorld(true);
    // anything with a real look (textures, vertex colors, several materials) keeps it
    const partList0 = partsCfg.get(root.name);
    if (!partList0) {
      const flat = flattenAppearance(root, toMm);
      if (!flat) continue;
      const objName = root.name || stem(name);
      if (flat.appearance) {
        pending.push(Promise.resolve(createObject(flat.geometry, { name: objName, keepWorld: true, look: flat, color: flat.color === '#ffffff' ? null : flat.color })));
        continue;
      }
      // plain single color: centre + BVH on a worker core, as before
      const item = { position: new Float32Array(flat.geometry.attributes.position.array), normal: new Float32Array(flat.geometry.attributes.normal.array) };
      const c0 = flat.color === '#ffffff' ? null : flat.color;
      pending.push(job('prep', { item }, itemTransfers([item])).then(([r]) => createObject(geometryFromArrays(r), { name: objName, color: c0, keepWorld: true })));
      continue;
    }
    root.traverse((o) => {
      if (!o.isMesh) return;
      let g = o.geometry.clone();
      g.applyMatrix4(toMm.clone().multiply(o.matrixWorld));
      if (o.matrixWorld.determinant() < 0) flipWinding(g);
      for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal') g.deleteAttribute(k);
      if (g.index) g = g.toNonIndexed();
      g.clearGroups();
      g.computeVertexNormals();
      geos.push(g);
      const pmat = Array.isArray(o.material) ? o.material[0] : o.material;
      partColors.push(pmat && pmat.color ? '#' + pmat.color.getHexString() : null);
      if (!color) {
        const mat = Array.isArray(o.material) ? o.material[0] : o.material;
        if (mat && mat.color) color = '#' + mat.color.getHexString();
      }
    });
    if (!geos.length) continue;
    const partList = partsCfg.get(root.name);
    if (partList && partList.length === geos.length) {
      // body first, then its inlays as separate parts with their own filament
      const [bodyGeo, ...inlayGeos] = geos;
      const item = { position: new Float32Array(bodyGeo.attributes.position.array), normal: new Float32Array(bodyGeo.attributes.normal.array) };
      const objName = root.name || stem(name);
      pending.push(job('prep', { item }, itemTransfers([item])).then(([r]) => {
        const host = createObject(geometryFromArrays(r), { name: objName, color: partColors[0], keepWorld: true });
        host.userData.extruder = partList[0].extruder;
        inlayGeos.forEach((ig, i) => attachInlayWorld(host, ig, { name: partList[i + 1].name, extruder: partList[i + 1].extruder, color: partColors[i + 1] || '#1a1a1a' }));
        return host;
      }));
      continue;
    }
    const g = geos.length === 1 ? geos[0] : mergeGeometries(geos, false);
    if (color === '#ffffff') color = null;
    // centre + BVH for each object on its own core
    const item = { position: new Float32Array(g.attributes.position.array), normal: new Float32Array(g.attributes.normal.array) };
    const objName = root.name || stem(name);
    pending.push(job('prep', { item }, itemTransfers([item]))
      .then(([r]) => createObject(geometryFromArrays(r), { name: objName, color, keepWorld: true })));
  }
  const out = await Promise.all(pending);
  onProgress(1);
  if (!out.length) throw new Error('no meshes found');
  if (unitScale !== 1) toast(`${name}: file is in ${unitName}s; shown at real size in mm`);
  return placeImported(out);
}

// ---------- formats that carry their own look: glTF/GLB, OBJ+MTL, PLY ----------
const ab = (u8) => u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', bmp: 'image/bmp', gif: 'image/gif' };
// referenced files → blob: URLs, so loaders can fetch them (the page can't read the disk itself)
async function nearFiles(filePath, names) {
  const map = new Map();
  if (!filePath) return map;
  await Promise.all([...new Set(names)].filter((n) => n && !/^(data|blob):/i.test(n)).map(async (n) => {
    const bytes = await api.readNear(filePath, n).catch(() => null);
    if (bytes) map.set(n, URL.createObjectURL(new Blob([bytes], { type: MIME[extOf(n)] || 'application/octet-stream' })));
  }));
  return map;
}
function managerFor(map) {
  const m = new THREE.LoadingManager();
  m.setURLModifier((u) => {
    const key = [...map.keys()].find((k) => u === k || u.endsWith('/' + k) || decodeURIComponent(u).endsWith(k.replace(/\\/g, '/')));
    return key ? map.get(key) : u;
  });
  return m;
}
const Y_UP_TO_Z_UP = new THREE.Matrix4().makeRotationX(Math.PI / 2);

async function parseGltf(data, name, filePath) {
  let map = new Map();
  if (extOf(name) === 'gltf') {
    // external .bin buffers and images live next to the .gltf
    const json = JSON.parse(new TextDecoder().decode(data));
    map = await nearFiles(filePath, [...(json.buffers || []), ...(json.images || [])].map((x) => x.uri).filter(Boolean));
  }
  const loader = new GLTFLoader(managerFor(map));
  const gltf = await loader.parseAsync(extOf(name) === 'gltf' ? new TextDecoder().decode(data) : ab(data), '');
  // glTF is metres, Y up → Meshwerk's millimetres, Z up
  const toScene = Y_UP_TO_Z_UP.clone().multiply(new THREE.Matrix4().makeScale(1000, 1000, 1000));
  const flat = flattenAppearance(gltf.scene, toScene);
  for (const u of map.values()) setTimeout(() => URL.revokeObjectURL(u), 60000);
  if (!flat) throw new Error('no meshes found');
  return [createObject(flat.geometry, { name: stem(name), look: flat, color: flat.appearance ? null : flat.color, keepWorld: true })];
}

async function parseObj(data, name, filePath) {
  const text = new TextDecoder().decode(data);
  const ours = text.startsWith('# Meshwerk') || text.startsWith('# Forge3D'); // ours are Z up already
  const loader = new OBJLoader();
  const libs = [...text.matchAll(/^\s*mtllib\s+(.+?)\s*$/gm)].map((m) => m[1]);
  if (libs.length && filePath) {
    const mtlFiles = await nearFiles(filePath, libs);
    for (const [lib, url] of mtlFiles) {
      const mtlText = await (await fetch(url)).text();
      URL.revokeObjectURL(url);
      // texture files named in the .mtl (relative to the .obj's folder)
      const maps = [...mtlText.matchAll(/^\s*(?:map_\w+|bump|disp|decal|norm)\s+(?:-\S+\s+\S+\s+)*(.+?)\s*$/gim)].map((m) => m[1]);
      const texFiles = await nearFiles(filePath, maps);
      const mtl = new MTLLoader(managerFor(texFiles)).parse(mtlText, '');
      mtl.preload();
      loader.setMaterials(mtl);
    }
  }
  const root = loader.parse(text);
  const flat = flattenAppearance(root, ours ? new THREE.Matrix4() : Y_UP_TO_Z_UP);
  if (!flat) throw new Error('no meshes found');
  // OBJ has no unit: millimetres
  return [createObject(flat.geometry, { name: stem(name), look: flat })];
}

async function parsePly(data, name) {
  const g = new PLYLoader().parse(ab(data));
  const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: 0xffffff }));
  const flat = flattenAppearance(mesh);
  if (!flat) throw new Error('no meshes found');
  return [createObject(flat.geometry, { name: stem(name), look: flat })];
}

function placeImported(out) {
  // Coordinates are usually plate-corner based (0..W). Bring them to our centered plate.
  const b = worldBox(out); const c = new THREE.Vector3(); b.getCenter(c);
  const dx = (b.min.x >= -0.5 && b.min.y >= -0.5) ? -state.plate.w / 2 : -c.x;
  const dy = (b.min.x >= -0.5 && b.min.y >= -0.5) ? -state.plate.d / 2 : -c.y;
  for (const m of out) { m.position.x += dx; m.position.y += dy; m.position.z -= b.min.z; m.updateMatrixWorld(true); m.userData.fromProject = true; }
  // if it lands off the plate, center it
  const b2 = worldBox(out);
  if (b2.max.x < -state.plate.w / 2 || b2.min.x > state.plate.w / 2 || b2.max.y < -state.plate.d / 2 || b2.min.y > state.plate.d / 2) {
    const c2 = new THREE.Vector3(); b2.getCenter(c2);
    for (const m of out) { m.position.x -= c2.x; m.position.y -= c2.y; m.updateMatrixWorld(true); }
  }
  return out;
}

function clearScene() {
  if (state.bambu) { state.plate = state.bambu.userPlate; state.bambu = null; }
  state.plates = 1; state.activePlate = 0; buildPlate();
  for (const m of state.objects) scene.remove(m);
  state.objects = []; state.selection = [];
  undoStack.length = 0; redoStack.length = 0;
  setSelection([]);
}

async function confirmDiscard() {
  if (!state.dirty || !state.objects.length) return true;
  const r = await ask('Save changes?', `Do you want to save changes to “${state.docName}”?`, ['Save', "Don't save", 'Cancel']);
  if (r === 0) return await save();
  return r === 1;
}

async function openFile() {
  const files = await api.openDialog({ title: 'Open' });
  if (!files.length) return;
  if (!(await confirmDiscard())) return;
  await openLoaded(files[0]);
}
// Import: a 3MF comes in as a new project of its own, saved straight away as a .msh
async function importProject(file) {
  const f = file || (await api.openDialog({ title: 'Import 3MF', kind: '3mf' }))[0];
  if (!f || !(await confirmDiscard())) return false;
  if (!(await openLoaded(f))) return false;
  const path = await api.newProjectPath(fileNameFor(stem(f.name)));
  state.projectName = state.docName = stem(path.split(/[\\/]/).pop());
  state.docPath = path; state.keepFormat = true;
  updateTitle();
  return await save();
}
async function openLoaded(f) {
  // a file that failed to load must not become the save target of the scene still on screen
  if (!(await importFiles([f], { replace: true }))) return false;
  hideWelcome();
  state.projectName = extOf(f.name) === 'msh' ? state.loadedName : null;
  state.docName = state.projectName || stem(f.name);
  state.docPath = ['3mf', 'msh'].includes(extOf(f.name)) ? f.path || null : null;
  state.keepFormat = false;
  if (state.bambu && state.docPath && extOf(state.docPath) === '3mf') await noteDisk(state.docPath);
  markClean();
  state.pristineCopy = !!state.docPath && extOf(state.docPath) === '3mf';
  undoStack.length = 0; redoStack.length = 0; updateTitle();
  rememberOpen();
  return true;
}
async function importDialog() {
  const files = await api.openDialog({ title: 'Add to scene', multi: true });
  await importFiles(files);
}

// local mesh + matrix; the workers do the world transform themselves
// bodies and their bottom inlays (partOf = index of the body in this list)
// with a texture list, objects that carry a look (colours / textures) are written with it (build3mf)
function lookItem(m, textures) {
  const a = appearanceOf(m);
  if (!a) return null;
  const g = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry; // the BVH index keeps groups in place
  const A = g.attributes;
  return {
    position: new Float32Array(A.position.array), normal: null, index: null,
    appearance: {
      groups: a.groups,
      uv: A.uv ? new Float32Array(A.uv.array) : null,
      color: A.color ? new Float32Array(A.color.array) : null,
      materials: a.materials.map((mt) => {
        let texture = null;
        if (mt.texture) { texture = textures.indexOf(mt.texture); if (texture < 0) texture = textures.push(mt.texture) - 1; }
        return { color: mt.color, vertexColors: !!mt.vertexColors, texture, flipV: !!mt.texture && mt.texture.flipY === false };
      }),
    },
  };
}

// layout: null = as it is on screen, or a Map(object -> [dx, dy]) of the objects to write, each moved by that much
function exportPayload(textures = null, layout = null) {
  const out = [];
  for (const m of state.objects.filter((o) => (layout ? layout.has(o) : o.visible))) {
    const body = out.length;
    const [dx, dy] = layout ? layout.get(m) : [0, 0];
    const at = (o) => { const item = localItem(o); item.matrix = item.matrix.slice(); item.matrix[12] += dx; item.matrix[13] += dy; return item; };
    out.push({ name: m.name, color: m.userData.color, extruder: m.userData.extruder || 1, src: m, ...at(m), ...((textures && lookItem(m, textures)) || {}) });
    for (const p of inlaysOf(m)) out.push({ name: p.name, color: p.userData.inlay.color, extruder: p.userData.inlay.extruder, partOf: body, ...at(p) });
  }
  return out;
}

const plateOf = (m) => { const c = new THREE.Vector3(); worldBox([m]).getCenter(c); return PL.indexAt(c.x, c.y, state.plates, state.plate); };

// what goes into an exported 3MF when there are several plates. Empty plates are left out, so the
// others close ranks. only: just that plate, moved to the middle.
function plateLayout(only = null) {
  if (state.plates < 2) return { layout: null, groups: null };
  const visible = state.objects.filter((o) => o.visible);
  const used = (only === null ? [...Array(state.plates).keys()] : [only]).map((i) => ({ i, list: visible.filter((m) => plateOf(m) === i) })).filter((g) => g.list.length);
  const layout = new Map();
  used.forEach((g, j) => {
    const from = PL.origin(g.i, state.plates, state.plate), to = PL.origin(j, used.length, state.plate);
    for (const m of g.list) layout.set(m, [to.x - from.x, to.y - from.y]);
  });
  return { layout, groups: used.length > 1 ? used.map((g) => g.list) : null };
}

// the printer / process / filament settings Bambu Studio needs before it will keep plates apart
async function projectSettings(objects) {
  const count = Math.max(...objects.map((o) => o.extruder || 1));
  const saved = settingsCache.filamentSlots || [];
  const filaments = [...Array(count).keys()].map((i) => {
    const used = objects.find((o) => (o.extruder || 1) === i + 1);
    return { type: (saved[i] && saved[i].type) || 'PLA', color: (used && used.color) || (saved[i] && saved[i].color) || '#f2f2f2' };
  });
  try { return await api.projectConfig({ plate: state.plate, settings: settingsCache.printSettings || {}, filaments }); }
  catch (e) { console.error(e); return null; }
}

async function build3mf(withThumb = true, { only = null } = {}) {
  const textureObjects = [];
  const { layout, groups } = plateLayout(only);
  const objects = exportPayload(textureObjects, layout);
  if (!objects.length) throw new Error('There is nothing on that plate');
  const project = groups ? await projectSettings(objects) : null;
  if (groups && !project) toast('Bambu Studio\'s printer profiles were not found, so the plates will be merged when it opens this file', true);
  // which build items go on which plate
  const sources = objects.map((o) => o.src);
  for (const o of objects) delete o.src;
  // texture images become files in the package; one that cannot be read leaves its parts a flat colour
  const textures = [];
  const texSlot = [];
  for (const t of textureObjects) { const d = await textureBytes(t); texSlot.push(d ? textures.push(d) - 1 : null); }
  for (const o of objects) if (o.appearance) for (const mt of o.appearance.materials) if (mt.texture !== null) mt.texture = texSlot[mt.texture];
  const thumbP = withThumb ? makeThumbnail() : Promise.resolve(null);
  const ox = state.plate.w / 2, oy = state.plate.d / 2;
  // each object is welded + written to XML on its own core
  const tr = tracker(`Saving ${objects.length} object${objects.length > 1 ? 's' : ''}`, objects.length + 1);
  const made = await Promise.all(objects.map((o, oi) =>
    job('objXml', { o, oi, ox, oy }, itemTransfers([o]), tr(oi))));
  const chunks = made.map((r) => r.bytes);
  const resChunks = made.map((r) => r.res).filter((r) => r && r.length);
  const thumbnail = await thumbP;
  const meta = objects.map((o) => ({ name: o.name, color: o.color }));
  // objects with inlays become one object made of parts, each part with its own filament
  let nextId = objects.length + 2;
  const assemblies = [];
  const items = [];
  const singles = [];
  const itemSource = [];
  objects.forEach((o, k) => {
    if (o.partOf !== undefined) return;
    itemSource.push(sources[k]);
    const parts = objects.map((p, j) => ({ p, j })).filter(({ p }) => p.partOf === k);
    if (!parts.length) { items.push(k + 2); singles.push({ id: k + 2, name: o.name, extruder: o.extruder }); return; }
    const id = nextId++;
    assemblies.push({ id, name: o.name, extruder: o.extruder, parts: [{ id: k + 2, name: o.name, extruder: o.extruder }, ...parts.map(({ p, j }) => ({ id: j + 2, name: p.name, extruder: p.extruder }))] });
    items.push(id);
  });
  const transfers = [...chunks, ...resChunks, ...textures.map((t) => t.bytes)].map((c) => c.buffer);
  if (thumbnail) transfers.push(thumbnail.buffer);
  const plates = project ? groups.map((list) => items.filter((_id, k) => list.includes(itemSource[k]))) : null;
  const r = await job('pack3mf', { meta, chunks, thumbnail, ox, oy, assemblies, items, resChunks, textures, project, plates, singles }, transfers, tr(objects.length));
  return r.bytes;
}

async function save() {
  if (!state.docPath) return await saveAs();
  if (!state.objects.length) { toast('Nothing to save', true); return false; }
  const fileName = () => state.docPath.split(/[\\/]/).pop();
  if (extOf(state.docPath) === 'msh') {
    return await busy('Saving', async () => {
      try {
        await api.writeFile(state.docPath, await writeMsh(projectData()));
      } catch (e) { console.error(e); toast(`Could not save: ${e.message}`, true); return false; }
      markClean(); state.pristineCopy = false;
      rememberOpen();
      toast(`Saved ${fileName()}`);
      return true;
    });
  }
  // an opened 3MF (not a Bambu project) is saved as a .msh unless you pick 3MF yourself
  if (!state.bambu && !state.keepFormat) return await saveAs();
  if (state.bambu) {
    const sameFile = state.docPath === state.bambu.path;
    // nothing edited: leave the file exactly as it is on disk
    if (sameFile && !state.dirty) { toast(`Saved ${state.docName}.3mf`); return true; }
    if (sameFile && await changedOnDisk()) {
      const r = await ask('File changed outside Meshwerk', `“${state.docName}.3mf” was saved by another program (Bambu Studio?) after you opened it. Overwriting replaces those changes, including print settings.`, ['Cancel', 'Overwrite', 'Discard my edits and reload']);
      if (r === 2) await reloadProject();
      if (r !== 1) return false;
    }
  }
  return await busy('Saving', async () => {
    try {
      const bytes = state.bambu ? await buildBambu() : await build3mf();
      await api.writeFile(state.docPath, bytes);
      if (state.bambu) await noteDisk(state.docPath);
    } catch (e) { console.error(e); toast(`Could not save: ${e.message}`, true); return false; }
    markClean(); state.pristineCopy = true;
    rememberOpen();
    toast(`Saved ${state.docName}.3mf`);
    return true;
  });
}
async function saveAs() {
  if (!state.objects.length) { toast('Nothing to save', true); return false; }
  if (!state.projectName) {
    const name = await askName({ ok: 'Save', value: state.docName === 'Untitled' ? '' : state.docName });
    if (!name) return false;
    state.projectName = state.docName = name; updateTitle();
  }
  let p = await api.saveDialog(fileNameFor(state.projectName) + '.msh', 'msh');
  if (!p) return false;
  if (!['msh', '3mf'].includes(extOf(p))) p += '.msh';
  const file = stem(p.split(/[\\/]/).pop());
  // a different file name picked in the Save box becomes the project's name
  if (file !== fileNameFor(state.projectName)) state.projectName = file;
  state.docPath = p; state.docName = state.projectName;
  state.keepFormat = true;
  return await save();
}

async function exportAs(ext) {
  if (!state.objects.length) { toast('Nothing to export', true); return; }
  const p = await api.saveDialog(state.docName + '.' + ext, ext);
  if (!p) return;
  await busy(`Exporting ${ext.toUpperCase()}`, async () => {
    let bytes;
    if (ext === '3mf') bytes = state.bambu ? await buildBambu() : await build3mf();
    else {
      const objects = exportPayload();
      const r = await job(ext === 'stl' ? 'exportStl' : 'exportObj', { objects }, itemTransfers(objects));
      bytes = r.bytes;
    }
    await api.writeFile(p, bytes);
    toast(`Exported ${p.split(/[\\/]/).pop()}`);
  });
}

// ----- the Bambu Studio button -----
async function launchInBambu(path) {
  const shortName = path.split(/[\\/]/).pop();
  const r = await api.openInBambu(path);
  if (r.ok) toast(`Opened ${shortName} in Bambu Studio`);
  else toast(r.error || 'Could not start Bambu Studio', true);
}

// without Bambu Studio on the computer, the button at the top is a Save button instead
let noBambu = false;
const bambuButton = $('#bambuBtn').innerHTML;
async function syncBambuButton() {
  noBambu = !(await api.bambuPath());
  const b = $('#bambuBtn');
  b.innerHTML = noBambu ? document.querySelector('#menu [data-cmd="save"] svg').outerHTML + '<span>Save</span>' : bambuButton;
  b.title = noBambu ? 'Save (Ctrl+S)' : 'Copy to Meshwerk/bambu/<name>_bambu.3mf and open it in Bambu Studio (Ctrl+P)';
  document.querySelector('#menu [data-cmd="bambu"]').classList.toggle('hidden', noBambu);
}
// installed while Meshwerk was open: notice when you come back to it
window.addEventListener('focus', () => { if (noBambu) syncBambuButton(); });

async function openInBambu() {
  if (noBambu) { await save(); return; }
  if (!state.objects.length) { toast('Add something to the scene first', true); return; }
  // a Bambu project already carries its print settings: open the file itself, not a copy
  if (state.bambu && state.docPath && extOf(state.docPath) === '3mf') {
    if (state.dirty && !(await save())) return;
    await launchInBambu(state.docPath);
    return;
  }
  if (!state.docPath) {
    toast('Save your scene first, the Bambu copy goes next to it');
    if (!(await saveAs())) return;
  }
  const target = await api.bambuCopyPath(state.docPath);
  const shortName = target.split(/[\\/]/).pop();
  await busy(`Preparing ${shortName}`, async () => {
    if (state.pristineCopy && !state.dirty && extOf(state.docPath) === '3mf') {
      setBusy(`Copying to ${shortName}`, 0.5);
      await api.copyFile(state.docPath, target);
    } else {
      const bytes = state.bambu ? await buildBambu() : await build3mf();
      setBusy(`Writing ${shortName}`, 0.95);
      await api.writeFile(target, bytes);
    }
    setBusy('Launching Bambu Studio', 1);
    await launchInBambu(target);
  });
}

// ====================================================================
// Bambu Studio projects
// Saving starts from the file as it was opened and rewrites only geometry and
// placement, so print / filament / printer settings come through untouched.
// ====================================================================
// geometry.userData.bbl = { item, A, changed }: which object of the project this
// mesh is, the matrix from that object's own frame to the mesh's local space,
// and whether the triangles are still the original ones. It lives on the
// geometry so that undo and duplicate carry it along.
function setLineage(geometry, from, step, changed = false) {
  geometry.userData = from ? { bbl: { item: from.item, A: step.clone().multiply(from.A), changed: from.changed || changed } } : {};
}
// a new mesh made out of an existing one (merge, split) keeps its object settings
function inherit(mesh, source) {
  mesh.userData.extruder = source.userData.extruder;
  mesh.userData.matter = source.userData.matter;
  source.updateMatrixWorld(true); mesh.updateMatrixWorld(true);
  const toLocal = mesh.matrixWorld.clone().invert().multiply(source.matrixWorld);
  setLineage(mesh.geometry, source.geometry.userData.bbl, toLocal, true);
}

async function bambuObjects(project, data, name, asProject, onProgress) {
  const plate = project.plate || state.plate;
  const doc = {
    bytes: data.slice(), plate, plates: project.plates || 1, userPlate: state.plate, filaments: project.filaments,
    ox: plate.w / 2, oy: plate.d / 2, items: new Map(), path: null, stamp: null,
  };
  const toScene = new THREE.Matrix4().makeTranslation(-doc.ox, -doc.oy, 0);
  const out = await Promise.all(project.items.map(async (it) => {
    const M = toScene.clone().multiply(new THREE.Matrix4().fromArray(it.transform));
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(it.position, 3));
    g.applyMatrix4(M);
    if (M.determinant() < 0) flipWinding(g);
    const item = { position: new Float32Array(g.attributes.position.array) };
    const [r] = await job('prep', { item }, itemTransfers([{ ...item, normal: null, index: null }]));
    const mesh = createObject(geometryFromArrays(r), { name: it.name || stem(name), color: project.filaments[it.extruder - 1], keepWorld: true });
    if (asProject) {
      const c = mesh.position;
      mesh.geometry.userData.bbl = { item: it.key, A: new THREE.Matrix4().makeTranslation(-c.x, -c.y, -c.z).multiply(M), changed: false };
      mesh.userData.extruder = it.extruder;
      mesh.userData.project = doc;
      mesh.userData.fromProject = true;
      doc.items.set(it.key, { name: mesh.name, extruder: it.extruder });
    }
    return mesh;
  }));
  onProgress(1);
  // added to another scene: only the shapes come along, placed like any other 3MF
  return asProject ? out : placeImported(out);
}

function useProject(doc) {
  state.bambu = doc;
  doc.userPlate = state.plate;
  state.plate = doc.plate;
  state.plates = doc.plates || 1; state.activePlate = 0;
  buildPlate();
}

async function noteDisk(path) { state.bambu.path = path; state.bambu.stamp = await api.fileStamp(path); }
async function changedOnDisk() {
  const doc = state.bambu;
  if (!doc || !doc.path) return false;
  const stamp = await api.fileStamp(doc.path);
  return !!stamp && stamp !== doc.stamp;
}
async function reloadProject() {
  const view = { p: persp.position.clone(), t: controls.target.clone() };
  await openLoaded(await api.readFile(state.bambu.path));
  persp.position.copy(view.p); controls.target.copy(view.t); controls.update();
}
// coming back from Bambu Studio: pick up what was saved there, unless there are unsaved edits here
let reloading = false;
window.addEventListener('focus', async () => {
  if (reloading || state.busy || state.dirty || state.tool || !state.bambu) return;
  reloading = true;
  try {
    if (state.bambu.path === state.docPath && await changedOnDisk()) { await reloadProject(); toast('Reloaded the changes saved in Bambu Studio'); }
  } catch (e) { console.warn('reload failed', e); } finally { reloading = false; }
});

async function buildBambu() {
  const doc = state.bambu;
  const O = new THREE.Matrix4().makeTranslation(doc.ox, doc.oy, 0);
  // hidden objects are still part of the project
  const entries = state.objects.map((m) => {
    m.updateMatrixWorld(true);
    const lin = m.geometry.userData.bbl;
    const info = lin && doc.items.get(lin.item);
    const box = worldBox([m]); const c = new THREE.Vector3(); box.getCenter(c);
    let mesh = null;
    // bottom inlays (src/inlay.js) go out as extra parts; the body mesh must then always be sent
    const inl = inlaysOf(m);
    const toPlate = (arr) => { const a = new Float32Array(arr); for (let i = 0; i < a.length; i += 3) { a[i] += doc.ox; a[i + 1] += doc.oy; } return a; };
    if (!info || lin.changed || inl.length) {
      mesh = toPlate(worldArrays(m).position);
    }
    const parts = inl.length ? inl.map((p) => ({ mesh: toPlate(worldArrays(p).position), extruder: p.userData.inlay.extruder, name: p.name })) : undefined;
    const extruder = m.userData.extruder || 1;
    return {
      parts,
      item: info ? lin.item : null,
      frame: info ? O.clone().multiply(m.matrixWorld).multiply(lin.A).toArray() : null,
      mesh,
      name: info && m.name === info.name ? null : m.name,
      extruder: info && extruder === info.extruder ? null : extruder,
      center: [c.x + doc.ox, c.y + doc.oy],
    };
  });
  setBusy('Saving Bambu project', null);
  const data = doc.bytes.slice();
  const r = await job('bambuWrite', { data, entries, plateCount: state.plates }, [data.buffer, ...entries.filter((e) => e.mesh).map((e) => e.mesh.buffer),
    ...entries.flatMap((e) => (e.parts || []).map((p) => p.mesh.buffer))]);
  return r.bytes;
}

// in a Bambu project a colour is a filament slot
function paintFilament(i) {
  if (!needSel()) return;
  pushUndo();
  for (const m of state.selection) { setColor(m, state.bambu.filaments[i]); m.userData.extruder = i + 1; }
  refreshAll();
}

async function makeThumbnail() {
  try {
    const size = 256;
    const rt = new THREE.WebGLRenderTarget(size, size, { samples: 4 });
    const cam = new THREE.PerspectiveCamera(30, 1, 0.5, 20000); cam.up.set(0, 0, 1);
    const b = worldBox(state.objects.filter((m) => m.visible));
    const c = new THREE.Vector3(); b.getCenter(c);
    const r = b.getBoundingSphere(new THREE.Sphere()).radius || 10;
    const dist = r / Math.sin(THREE.MathUtils.degToRad(15)) * 1.05;
    cam.position.copy(c).add(new THREE.Vector3(0.55, -0.8, 0.55).normalize().multiplyScalar(dist));
    cam.near = Math.max(0.5, dist / 2000); cam.far = dist + r * 4; cam.updateProjectionMatrix(); // huge models (e.g. a 349 m city area)
    cam.lookAt(c);
    const light = keyLight.clone(); cam.add(light); scene.add(cam);
    const vis = [plateGroup.visible, selBox.visible, gizmo.visible, splitPlane.visible, splitArrow.visible, boreGhost().visible, measureGroup().visible, sculptRing().visible, laserFx().visible];
    plateGroup.visible = selBox.visible = gizmo.visible = splitPlane.visible = splitArrow.visible = boreGhost().visible = measureGroup().visible = sculptRing().visible = laserFx().visible = false;
    for (const m of state.selection) setEmissive(m, 0);
    renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 0); renderer.clear();
    renderer.render(scene, cam);
    const px = new Uint8Array(size * size * 4);
    renderer.readRenderTargetPixels(rt, 0, 0, size, size, px);
    renderer.setRenderTarget(null);
    [plateGroup.visible, selBox.visible, gizmo.visible, splitPlane.visible, splitArrow.visible, boreGhost().visible, measureGroup().visible, sculptRing().visible, laserFx().visible] = vis;
    for (const m of state.selection) setEmissive(m, 0x0b3d1c);
    scene.remove(cam); rt.dispose();
    const canvas = new OffscreenCanvas(size, size);
    const ctx = canvas.getContext('2d');
    const img = ctx.createImageData(size, size);
    for (let y = 0; y < size; y++) img.data.set(px.subarray((size - 1 - y) * size * 4, (size - y) * size * 4), y * size * 4);
    ctx.putImageData(img, 0, 0);
    const blob = await canvas.convertToBlob({ type: 'image/png' });
    requestRender();
    return new Uint8Array(await blob.arrayBuffer());
  } catch (e) { console.warn('thumbnail failed', e); return null; }
}

// ====================================================================
// Views
// ====================================================================
function frameBox(b, dir) {
  if (b.isEmpty()) b = new THREE.Box3(new THREE.Vector3(-state.plate.w / 2, -state.plate.d / 2, 0), new THREE.Vector3(state.plate.w / 2, state.plate.d / 2, 20));
  const c = new THREE.Vector3(); b.getCenter(c);
  const r = Math.max(b.getBoundingSphere(new THREE.Sphere()).radius, 5);
  const d = dir || persp.position.clone().sub(controls.target).normalize();
  const dist = r / Math.sin(THREE.MathUtils.degToRad(persp.fov / 2)) * 1.1;
  controls.target.copy(c);
  persp.position.copy(c).add(d.multiplyScalar(dist));
  persp.lookAt(c);
  controls.update();
}
const HOME_DIR = () => new THREE.Vector3(0, -1, 0.75).normalize();
function homeView() {
  const plateBox = new THREE.Box3(new THREE.Vector3(-state.plate.w / 2, -state.plate.d / 2, 0), new THREE.Vector3(state.plate.w / 2, state.plate.d / 2, 10));
  const objs = state.objects.filter((m) => m.visible);
  frameBox(objs.length ? worldBox(objs).union(new THREE.Box3(new THREE.Vector3(-60, -60, 0), new THREE.Vector3(60, 60, 0))) : plateBox, HOME_DIR());
}
function frameAll() { homeView(); }
function frameSel() { frameBox(worldBox(state.selection.length ? state.selection : state.objects)); }
function viewDir(v) {
  const dirs = { top: new THREE.Vector3(0, -0.0001, 1), front: new THREE.Vector3(0, -1, 0.0001), right: new THREE.Vector3(1, 0, 0.0001), iso: new THREE.Vector3(1, -1, 0.9) };
  const objs = state.objects.filter((m) => m.visible);
  frameBox(objs.length ? worldBox(objs) : new THREE.Box3(new THREE.Vector3(-state.plate.w / 2, -state.plate.d / 2, 0), new THREE.Vector3(state.plate.w / 2, state.plate.d / 2, 10)), dirs[v].normalize());
}
function zoom(f) {
  const off = persp.position.clone().sub(controls.target).multiplyScalar(f);
  persp.position.copy(controls.target).add(off); controls.update();
}
function setOrtho(on) {
  state.ortho = on;
  camera = on ? orthoCam : persp;
  transform.camera = camera;
  syncOrtho(); requestRender(); buildRibbon();
}
function setWire(on) {
  state.wireframe = on;
  for (const m of state.objects) setWireframe(m, on);
  requestRender(); buildRibbon();
}

// ====================================================================
// UI: ribbon
// ====================================================================
const TABS = {
  insert: () => [
    btn(ICONS.add, 'Add', () => openAdd()),
    sep(),
    ...Object.keys(SHAPES).filter((k) => !/box|lid/.test(k)).map((k) => btn(ICONS[k], SHAPES[k].label, () => insertShape(k))), // boxes are under More
    btn(ICONS.more, 'More', () => openLibrary()),
    sep(),
    btn(ICONS.text, 'Text', openText, state.tool === 'text'),
    btn(ICONS.inlay, 'Bottom inlay', openInlay, state.tool === 'inlay', state.selection.length !== 1),
  ],
  object: () => [
    btn(ICONS.group, 'Group', groupSel, false, state.selection.length < 2),
    btn(ICONS.ungroup, 'Ungroup', ungroupSel, false, !state.selection.some((m) => m.userData.group)),
    sep(),
    btn(ICONS.duplicate, 'Duplicate', duplicate, false, !state.selection.length),
    btn(ICONS.delete, 'Delete', deleteSel, false, !state.selection.length),
    btn(ICONS.selectAll, 'Select all', () => setSelection(state.objects.filter((m) => m.visible))),
    sep(),
    btn(ICONS.mirrorX, 'Mirror X', () => mirror('x'), false, !state.selection.length),
    btn(ICONS.mirrorY, 'Mirror Y', () => mirror('y'), false, !state.selection.length),
    btn(ICONS.mirrorZ, 'Mirror Z', () => mirror('z'), false, !state.selection.length),
    sep(),
    btn(ICONS.merge, 'Merge', () => boolean('union'), false, state.selection.length < 2),
    btn(ICONS.subtract, 'Subtract', () => boolean('subtract'), false, state.selection.length < 2),
    btn(ICONS.intersect, 'Intersect', () => boolean('intersect'), false, state.selection.length < 2),
    sep(),
    btn(ICONS.layflat, 'Lay on face', () => { if (needSel()) setTool(state.tool === 'layflat' ? null : 'layflat'); }, state.tool === 'layflat', !state.selection.length),
    btn(ICONS.drop, 'Drop to plate', dropSel),
    btn(ICONS.center, 'Center', centerSel),
    btn(ICONS.arrange, 'Arrange', arrange),
  ],
  edit: () => [
    btn(ICONS.sliders, 'Shape settings', openShapeSettings, state.tool === 'shape', !(state.selection.length === 1 && hasParams(state.selection[0]))),
    btn(ICONS.inlay, 'Bottom inlay', openInlay, state.tool === 'inlay', state.selection.length !== 1),
    btn(ICONS.bore, 'Bore hole', openBore, state.tool === 'bore', !state.objects.length),
    btn(ICONS.split, 'Split', openSplit, state.tool === 'split', state.selection.length !== 1),
    btn(ICONS.simplify, 'Simplify', openSimplify, state.tool === 'simplify', !state.selection.length),
    btn(ICONS.repair, 'Repair', doRepair, false, !state.selection.length),
    btn(ICONS.extrude, 'Extrude down', extrudeDown, false, !state.selection.length),
    sep(),
    btn(ICONS.rotate, 'Rotate X 90°', () => rotate90('x'), false, !state.selection.length),
    btn(ICONS.rotate, 'Rotate Y 90°', () => rotate90('y'), false, !state.selection.length),
    btn(ICONS.rotate, 'Rotate Z 90°', () => rotate90('z'), false, !state.selection.length),
    egg(),
    sep(),
    field('Snap (mm)', `<select id="snapSel">${[0, 0.5, 1, 2, 5, 10].map((v) => `<option value="${v}" ${state.snap === v ? 'selected' : ''}>${v || 'Off'}</option>`).join('')}</select>`, (el) => {
      el.querySelector('select').onchange = (e) => { state.snap = +e.target.value; saveSettings(); };
    }),
    field('Options', `<label class="rb-check"><input type="checkbox" id="kop" ${state.keepOnPlate ? 'checked' : ''}> Keep objects on plate</label><label class="rb-check" title="Moving and resizing snap to nearby objects. Hold Alt to switch it off."><input type="checkbox" id="snapObj" ${state.snapObjects ? 'checked' : ''}> Snap to objects</label>`, (el) => {
      el.querySelector('#kop').onchange = (e) => { state.keepOnPlate = e.target.checked; saveSettings(); };
      el.querySelector('#snapObj').onchange = (e) => { state.snapObjects = e.target.checked; saveSettings(); syncSnapBtn(); };
    }),
  ],
  paint: () => {
    const cur = state.selection[0] && state.selection[0].userData.color;
    const sw = document.createElement('div'); sw.className = 'swatches';
    if (state.bambu) {
      const slot = state.selection[0] && (state.selection[0].userData.extruder || 1);
      state.bambu.filaments.forEach((c, i) => {
        const b = document.createElement('button'); b.className = 'swatch' + (slot === i + 1 ? ' on' : ''); b.style.background = c; b.title = `Filament ${i + 1}`;
        b.onclick = () => paintFilament(i); sw.appendChild(b);
      });
      // any colour, for looking at the model: only the filament slots above decide what gets printed
      const free = document.createElement('div'); free.className = 'swatches';
      for (const c of PALETTE) {
        const b = document.createElement('button'); b.className = 'swatch' + (cur === c ? ' on' : ''); b.style.background = c; b.title = c;
        b.onclick = () => paint(c); free.appendChild(b);
      }
      const wrap = (label, el) => { const f = field(label, ''); f.appendChild(el); return f; };
      return [
        matterField(), sep(),
        wrap('Filament (what prints)', sw), sep(),
        wrap('Any color (view only)', free),
        field('Custom color', `<input type="color" value="${cur || '#16a34a'}">`, (el) => {
          el.querySelector('input').onchange = (e) => paint(e.target.value);
        }),
        field('', `<div class="note" style="max-width:240px">Filaments set which AMS slot prints an object. Other colors only change how it looks here and are not saved in a Bambu project.</div>`),
      ];
    }
    for (const c of PALETTE) {
      const b = document.createElement('button'); b.className = 'swatch' + (cur === c ? ' on' : ''); b.style.background = c; b.title = c;
      b.onclick = () => paint(c); sw.appendChild(b);
    }
    return [
      matterField(), sep(),
      sw, sep(),
      field('Custom color', `<input type="color" value="${cur || '#16a34a'}">`, (el) => {
        el.querySelector('input').onchange = (e) => paint(e.target.value);
      }),
      field('', `<div class="note" style="max-width:220px">Colors are saved in the 3MF and show up in Bambu Studio as object colors.</div>`),
    ];
  },
  sculpt: () => [
    ...Object.entries(BRUSHES).map(([k, name]) => btn(ICONS[`sc_${k}`], name, () => { brush.kind = k; setTool('sculpt'); }, state.tool === 'sculpt' && brush.kind === k, !state.objects.length)),
    sep(),
    field('Brush size (mm)', `<input type="range" min="1" max="60" step="0.5" value="${brush.radius}"><output>${brush.radius}</output>`, (el) => {
      el.querySelector('input').oninput = (e) => { brush.radius = +e.target.value; el.querySelector('output').textContent = brush.radius; };
    }),
    field('Strength', `<input type="range" min="0.1" max="1" step="0.05" value="${brush.strength}">`, (el) => {
      el.querySelector('input').oninput = (e) => { brush.strength = +e.target.value; };
    }),
    field('Options', `<label class="rb-check" title="Do the same on the other side of the object (left / right)"><input type="checkbox" ${brush.mirror ? 'checked' : ''}> Mirror X</label>`, (el) => {
      el.querySelector('input').onchange = (e) => { brush.mirror = e.target.checked; };
    }),
    ...(state.tool === 'sculpt' ? [btn(ICONS.check, 'Done', () => setTool(null))] : []),
    field('', `<div class="note" style="max-width:190px">Drag on an object to sculpt, beside it to turn the view. Ctrl reverses Pull and Push.</div>`),
  ],
  measure: () => Object.entries(TOOLS).map(([k, t]) => btn(ICONS[t.icon], t.name, () => openMeasure(k), state.tool === 'measure' && measureKind() === k, !state.objects.length)),
  view: () => [
    btn(ICONS.home, 'Home', homeView),
    btn(ICONS.top, 'Top', () => viewDir('top')),
    btn(ICONS.front, 'Front', () => viewDir('front')),
    btn(ICONS.right, 'Right', () => viewDir('right')),
    btn(ICONS.iso, 'Iso', () => viewDir('iso')),
    sep(),
    btn(ICONS.persp, state.ortho ? 'Orthographic' : 'Perspective', () => setOrtho(!state.ortho), state.ortho),
    btn(ICONS.wire, 'Wireframe', () => setWire(!state.wireframe), state.wireframe),
    btn(ICONS.grid, 'Build plate', () => { state.showGrid = !state.showGrid; plateGroup.visible = state.showGrid; requestRender(); buildRibbon(); }, state.showGrid),
    sep(),
    field('Plate size', `<select id="plateSel">
      ${[['256x256', 'X1 / P1 / A1 (256)'], ['180x180', 'A1 mini (180)'], ['350x320', 'H2D (350×320)'], ['220x220', 'Generic 220']].map(([v, l]) => `<option value="${v}" ${`${state.plate.w}x${state.plate.d}` === v ? 'selected' : ''}>${l}</option>`).join('')}
    </select>`, (el) => {
      el.querySelector('select').onchange = (e) => {
        const [w, d] = e.target.value.split('x').map(Number); state.plate = { w, d }; buildPlate(); saveSettings(); homeView();
      };
    }),
  ],
  printer: () => {
    const ps = printerStatus();
    const info = printerInfo() || {};
    return [
      btn(ICONS.wifi, info.ip ? 'Printer settings' : 'Set up printer', () => openPrinterSetup(), !!ps.connected),
      btn(ICONS.camera, cameraOn() ? 'Camera off' : 'Camera on', () => toggleCamera(), cameraOn(), !info.ip),
      sep(),
      field('', `<div class="note" style="max-width:260px">${ps.connected ? `Connected to ${info.name || 'the printer'}.` : info.ip ? 'Connecting to the printer…' : 'Connect your printer to see its status here.'} To start a print, use <b>Slice › Print</b>.</div>`),
    ];
  },
  slice: () => {
    const ps = printerStatus();
    const lan = printVia() === 'lan';
    const busyPrint = lan && (ps.state === 'RUNNING' || ps.state === 'PAUSE' || ps.state === 'PREPARE');
    const viaLabel = { connect: 'Bambu Connect', studio: 'Bambu Studio', lan: 'printer' }[printVia()];
    return [
      btn(ICONS.slice, 'Slice', () => slicePrint()),
      btn(ICONS.printer, hasSlice() ? 'Print' : 'Slice & print', () => printNow(), false, busyPrint),
      btn(ICONS.save, 'Save sliced file', () => saveSliced()),
      field('', `<div class="note" style="max-width:150px">Print sends to <b>${viaLabel}</b>. Change it under “When printing”.</div>`),
      ...(!lan ? [] : [sep()]),
      ...(busyPrint ? [
        ps.state === 'PAUSE' ? btn(ICONS.play, 'Resume', () => printControl('resume')) : btn(ICONS.pause, 'Pause', () => printControl('pause')),
        btn(ICONS.stop, 'Stop', () => printControl('stop')),
        sep(),
      ] : []),
      ...(lan ? [btn(ICONS.wifi, ps.connected ? 'Printer' : 'Set up printer', () => openPrinterSetup(), ps.connected)] : []),
    ];
  },
  help: () => [
    btn(ICONS.keys, 'Shortcuts', showShortcuts),
    btn(ICONS.printer, 'Bambu path', locateBambu),
    btn(ICONS.update, 'Check for updates', () => api.checkUpdates()),
    btn(ICONS.info, 'About', async () => ask('Meshwerk ' + (await api.version()), 'A fast 3D builder.\n\nRendering only happens when something changes, picking and booleans use BVH acceleration, and heavy jobs run on every CPU core.\n\n“Open in Bambu Studio” opens a Bambu project file itself (saving your edits into it, print settings kept). For other files it writes <name>_bambu.3mf into 3D Objects/Meshwerk/bambu and opens that.', ['OK'])),
  ],
};
let currentTab = 'insert';
function matterField() {
  const cur = (state.selection[0] && state.selection[0].userData.matter) || '';
  return field('Material', `<select ${state.selection.length ? '' : 'disabled'}><option value="">Not set</option>${Object.entries(MATTERS).map(([k, t]) => `<option value="${k}" ${k === cur ? 'selected' : ''}>${t.name}</option>`).join('')}</select>`, (el) => {
    el.querySelector('select').onchange = (e) => setMatter(e.target.value);
  });
}
function egg() {
  const b = document.createElement('button');
  b.id = 'egg'; b.innerHTML = ICONS.pointer; b.className = state.tool === 'laser' ? 'on' : '';
  b.onclick = () => { if (state.tool === 'laser') setTool(null); else if (state.objects.length) setTool('laser'); };
  return b;
}
function btn(icon, label, fn, on = false, disabled = false) {
  const b = document.createElement('button');
  b.className = 'rb' + (on ? ' on' : ''); b.innerHTML = icon + `<span>${label}</span>`; b.disabled = disabled;
  b.onclick = fn; return b;
}
function sep() { const d = document.createElement('div'); d.className = 'rb-sep'; return d; }
function field(label, html, init) {
  const d = document.createElement('div'); d.className = 'rb-field';
  d.innerHTML = (label ? `<span>${label}</span>` : '') + html; if (init) init(d); return d;
}
function buildRibbon() {
  const r = $('#ribbon'); r.replaceChildren(...TABS[currentTab]());
}
// Top row: Edit / Slice / Print / Help. Edit has its own row of tabs (Insert, Object, Modify, …).
let uiMode = 'edit', lastEditTab = 'insert';
document.body.classList.add('mode-edit');
function dropTabTool(leaving = false) {
  const home = { sculpt: 'sculpt', laser: 'edit' }[state.tool];
  if (home && (leaving || currentTab !== home)) setTool(null);
}
function setUiMode(mode) {
  uiMode = mode;
  for (const m of ['edit', 'slice', 'print', 'physics', 'help']) document.body.classList.toggle('mode-' + m, m === mode);
  if (mode !== 'edit') dropTabTool(true);
  if (mode !== 'physics') stopPhysics();
  document.querySelectorAll('#tabs button').forEach((x) => x.classList.toggle('active', x.dataset.mode === mode));
  currentTab = { edit: lastEditTab, slice: 'slice', print: 'printer', help: 'help', physics: 'view' }[mode];
  if (mode !== 'edit' && state.tool) setTool(null);
  buildRibbon();
  window.dispatchEvent(new CustomEvent('meshwerk-mode', { detail: mode }));
  resize();
  if (mode === 'physics') startPhysics();
}
document.querySelectorAll('#tabs button').forEach((b) => b.onclick = () => setUiMode(b.dataset.mode));
document.querySelectorAll('#subtabs button').forEach((b) => b.onclick = () => {
  currentTab = lastEditTab = b.dataset.tab;
  dropTabTool();
  document.querySelectorAll('#subtabs button').forEach((x) => x.classList.toggle('active', x === b));
  buildRibbon();
});

// ====================================================================
// UI: bottom object bar, list, stats
// ====================================================================
document.querySelectorAll('#objbar .mode').forEach((b) => b.onclick = () => setMode(b.dataset.mode));
function setMode(mode) {
  state.mode = mode;
  document.querySelectorAll('#objbar .mode').forEach((x) => x.classList.toggle('active', x.dataset.mode === mode));
  $('#rotBtns').classList.toggle('hidden', mode !== 'rotate');
  transform.setMode(mode);
  refreshSizeFields();
  requestRender();
}
document.querySelectorAll('#rotBtns button').forEach((b) => b.onclick = () => rotate90(b.dataset.rot));
$('#lockBtn').onclick = () => { state.lockRatio = !state.lockRatio; $('#lockBtn').classList.toggle('active', state.lockRatio); };
$('#dropBtn').onclick = dropSel;
$('#dupBtn').onclick = duplicate;
$('#delBtn').onclick = deleteSel;

// The three boxes follow the tool, like 3D Builder:
//   Move   → X / Y = where the selection's middle is, Z = height of its bottom (mm)
//   Rotate → Roll / Pitch / Yaw (degrees, of the first selected object)
//   Scale  → X / Y / Z size (mm), with the lock
// Drag sideways on a box to change it live; click to type a value.
const sizeInputs = ['x', 'y', 'z'].map((a) => $('#size' + a.toUpperCase()));
const DIM_LABELS = { translate: ['X', 'Y', 'Z'], rotate: ['Roll', 'Pitch', 'Yaw'], scale: ['X', 'Y', 'Z'] };
const R2D = 180 / Math.PI;
function eulerOf(m) {
  return new THREE.Euler().setFromRotationMatrix(new THREE.Matrix4().extractRotation(m.matrixWorld), 'XYZ');
}
function fieldValues(b) {
  const mode = state.mode;
  if (mode === 'rotate') { const e = eulerOf(state.selection[0]); return [e.x * R2D, e.y * R2D, e.z * R2D].map((v) => (Math.abs(v) < 0.005 ? 0 : v)); }
  if (mode === 'translate') { const c = new THREE.Vector3(); b.getCenter(c); return [c.x, c.y, b.min.z].map((v) => (Math.abs(v) < 0.005 ? 0 : v)); }
  const s = new THREE.Vector3(); b.getSize(s); return s.toArray();
}
function refreshSizeFields() {
  const bar = $('#objbar');
  for (const m of ['translate', 'rotate', 'scale']) bar.classList.toggle('m-' + m, state.mode === m);
  DIM_LABELS[state.mode].forEach((t, i) => { $(['#lblX', '#lblY', '#lblZ'][i]).textContent = t; });
  $('#dimUnit').textContent = state.mode === 'rotate' ? '°' : 'mm';
  if (!state.selection.length) return;
  const b = drag ? boxFromMatrices() : worldBox(state.selection);
  if (drag) selBox.box.copy(b);
  const vals = fieldValues(b);
  const digits = state.mode === 'rotate' ? 1 : 2;
  sizeInputs.forEach((inp, i) => { if (document.activeElement !== inp) inp.value = (+vals[i].toFixed(digits)).toString(); });
  const lift = $('#liftZ');
  if (lift && document.activeElement !== lift) lift.value = (Math.abs(b.min.z) < 0.005 ? 0 : b.min.z).toFixed(2);
}
// set box i to v (no undo step: callers push one). Returns false if the value can't be used.
function setField(i, v) {
  if (!state.selection.length || !Number.isFinite(v)) return false;
  const sel = state.selection;
  const b = worldBox(sel);
  const mode = state.mode;
  const cur = fieldValues(b)[i];
  if (Math.abs(v - cur) < 1e-6) return true;
  let delta, how = 'other';
  if (mode === 'translate') {
    const t = [0, 0, 0]; t[i] = v - cur; delta = new THREE.Matrix4().makeTranslation(...t); how = 'translate';
  } else if (mode === 'rotate') {
    const m = sel[0];
    const e = eulerOf(m); const want = [e.x, e.y, e.z]; want[i] = v / R2D;
    const qNow = new THREE.Quaternion().setFromEuler(e);
    const qWant = new THREE.Quaternion().setFromEuler(new THREE.Euler(want[0], want[1], want[2], 'XYZ'));
    const dq = qWant.multiply(qNow.invert());
    delta = aroundCenter(new THREE.Matrix4().makeRotationFromQuaternion(dq), sel);
  } else {
    if (!(v > 0.001)) return false;
    const f = v / cur;
    const S = state.lockRatio ? new THREE.Matrix4().makeScale(f, f, f)
      : new THREE.Matrix4().makeScale(i === 0 ? f : 1, i === 1 ? f : 1, i === 2 ? f : 1);
    delta = aroundCenter(S, sel, true);
  }
  const starts = sel.map((m) => ({ m, M: m.matrixWorld.clone(), onPlate: Math.abs(worldBox([m]).min.z) < 0.01 }));
  finishTransform(starts, delta, how);
  return true;
}
// Lift: height of the selection's bottom above the plate (type a value, or PgUp / PgDn)
function liftBy(dz) {
  if (!state.selection.length || !dz) return;
  applyDelta(new THREE.Matrix4().makeTranslation(0, 0, dz), state.selection, 'translate');
}
{
  const lift = $('#liftZ');
  const commit = () => {
    if (!state.selection.length) return;
    const v = parseFloat(lift.value);
    if (!Number.isFinite(v)) { refreshSizeFields(); return; }
    liftBy(v - worldBox(state.selection).min.z);
  };
  lift.addEventListener('change', commit);
  lift.addEventListener('keydown', (e) => { if (e.key === 'Enter') { commit(); lift.blur(); } e.stopPropagation(); });
}
sizeInputs.forEach((inp, i) => {
  const commit = () => {
    if (!state.selection.length) return;
    const v = parseFloat(inp.value);
    const cur = fieldValues(worldBox(state.selection))[i];
    if (!Number.isFinite(v) || Math.abs(v - cur) < 1e-6 || (state.mode === 'scale' && !(v > 0))) { refreshSizeFields(); return; }
    pushUndo();
    setField(i, v);
  };
  inp.addEventListener('change', commit);
  inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { commit(); inp.blur(); } if (e.key === 'Escape') { refreshSizeFields(); inp.blur(); } e.stopPropagation(); });
  // drag sideways to scrub the value; a plain click puts the cursor in the box to type
  let scrub = null;
  inp.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || document.activeElement === inp || !state.selection.length) return;
    e.preventDefault();
    const start = parseFloat(inp.value);
    const size = new THREE.Vector3(); worldBox(state.selection).getSize(size);
    // how much one pixel is worth: fine near the start, Shift = 10× finer
    const per = state.mode === 'rotate' ? 0.5 : state.mode === 'scale' ? Math.max(0.01, start * 0.004) : Math.max(0.05, Math.max(size.x, size.y, size.z) * 0.01);
    scrub = { x: e.clientX, start, per, moved: false, undo: false, box0: worldBox(state.selection), targets: snapTargets(state.selection) };
    inp.setPointerCapture(e.pointerId);
  });
  inp.addEventListener('pointermove', (e) => {
    if (!scrub) return;
    const dx = e.clientX - scrub.x;
    if (!scrub.moved && Math.abs(dx) < 3) return;
    scrub.moved = true; inp.classList.add('scrub');
    if (!scrub.undo) { pushUndo(); scrub.undo = true; }
    let v = scrub.start + dx * scrub.per * (e.shiftKey ? 0.1 : 1);
    v = state.mode === 'rotate' ? Math.round(v * 10) / 10 : Math.round(v * 100) / 100;
    if (state.mode === 'scale') {
      v = Math.max(0.01, v);
      // same snapping as the handles: the box scales about the middle of its bottom
      const size0 = scrub.box0.max.getComponent(i) - scrub.box0.min.getComponent(i);
      const fixed = scrub.box0.getCenter(new THREE.Vector3()); fixed.z = scrub.box0.min.z;
      const axis = ['x', 'y', 'z'][i];
      const s = new THREE.Vector3(1, 1, 1);
      if (state.lockRatio) s.setScalar(v / size0); else s[axis] = v / size0;
      resizeSnap(scrub.box0, fixed, s, state.lockRatio ? 'xyz' : axis, axis, state.lockRatio, scrub.targets);
      v = s[axis] * size0;
    }
    setField(i, v);
    inp.value = +v.toFixed(2);
  });
  const end = (e) => {
    if (!scrub) return;
    const s = scrub; scrub = null;
    inp.classList.remove('scrub');
    hideSnapGuide();
    try { inp.releasePointerCapture(e.pointerId); } catch { /* already released */ }
    if (!s.moved) { inp.focus(); inp.select(); } else refreshAll();
  };
  inp.addEventListener('pointerup', end);
  inp.addEventListener('pointercancel', end);
});

function refreshUI() {
  const has = state.selection.length > 0;
  $('#objbar').classList.toggle('hidden', !has);
  $('#shapeBtn').classList.toggle('hidden', !(state.selection.length === 1 && hasParams(state.selection[0])));
  refreshSizeFields();
  refreshList();
  refreshStats();
  buildRibbon();
  $('#hint').classList.toggle('hidden', state.objects.length > 0);
  updateTitle();
  requestRender();
}
function refreshAll() {
  if (state.selection.length) { selBox.box.copy(worldBox(state.selection)); }
  for (const m of state.objects) dress(m);
  requestRender();
  refreshUI();
  renderPlateBar();
}

const EYE = ICONS.eye, EYE_OFF = ICONS.eyeOff;
function refreshList() {
  const ul = $('#objlist');
  const row = (m) => {
    const li = document.createElement('li');
    li.className = (state.selection.includes(m) ? 'sel' : '') + (m.visible ? '' : ' hid');
    li.innerHTML = `<span class="dot" style="background:${m.userData.color}"></span><span class="nm" title="${escapeHtml(m.name)}">${escapeHtml(m.name)}</span><span class="tri">${fmtTri(triCount(m))}</span><button class="vis" title="Show / hide">${m.visible ? EYE : EYE_OFF}</button>`;
    li.onclick = (e) => {
      if (e.target.closest('.vis')) return;
      if (!m.visible) return;
      if (e.ctrlKey || e.metaKey || e.shiftKey) setSelection(state.selection.includes(m) ? state.selection.filter((x) => x !== m) : [...state.selection, m]);
      else setSelection([m]);
    };
    li.ondblclick = async () => {
      const n = await prompt('Rename', m.name); if (n && n !== m.name) { pushUndo(); m.name = n; refreshAll(); }
    };
    li.querySelector('.vis').onclick = () => {
      pushUndo(); m.visible = !m.visible;
      if (!m.visible) setSelection(state.selection.filter((x) => x !== m)); else refreshAll();
    };
    return li;
  };
  if (state.plates < 2) { ul.replaceChildren(...state.objects.map(row)); return; }
  // several plates: the objects are listed under the plate they are on
  const on = state.objects.map(plateOf);
  ul.replaceChildren(...[...Array(state.plates).keys()].flatMap((i) => {
    const list = state.objects.filter((_m, k) => on[k] === i);
    const head = document.createElement('li');
    head.className = 'plate-head' + (i === state.activePlate ? ' active' : '');
    head.innerHTML = `<span>Plate ${i + 1}</span><span>${list.length || 'empty'}</span>`;
    head.title = `Go to plate ${i + 1}`;
    head.onclick = () => goToPlate(i);
    return [head, ...list.map(row)];
  }));
}
const fmtTri = (n) => n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(n);
const escapeHtml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function refreshStats() {
  const tris = state.objects.reduce((a, m) => a + triCount(m), 0);
  let s = `${state.objects.length} object${state.objects.length === 1 ? '' : 's'} · ${tris.toLocaleString()} triangles`;
  if (state.selection.length) {
    const outside = state.selection.some((m) => { const o = PL.origin(plateOf(m), state.plates, state.plate); const b = worldBox([m]).translate(new THREE.Vector3(-o.x, -o.y, 0)); return b.min.x < -state.plate.w / 2 - 0.01 || b.max.x > state.plate.w / 2 + 0.01 || b.min.y < -state.plate.d / 2 - 0.01 || b.max.y > state.plate.d / 2 + 0.01; });
    s += ` · ${state.selection.length} selected` + (outside ? ' · ⚠ outside plate' : '');
  }
  $('#stats').textContent = s;
}
$('#sideToggle').onclick = () => { $('#side').classList.toggle('collapsed'); };

document.querySelectorAll('#viewctl button').forEach((b) => b.onclick = () => {
  ({ home: homeView, fit: frameSel, in: () => zoom(0.75), out: () => zoom(1.33) })[b.dataset.view]();
});

// ====================================================================
// Menu, modal, toasts, shortcuts
// ====================================================================
const menu = $('#menu');
$('#menuBtn').onclick = () => menu.classList.toggle('hidden');
menu.onclick = (e) => { if (e.target === menu) menu.classList.add('hidden'); };
const COMMANDS = {
  new: newProject, welcome: () => showWelcome(), newwin: () => api.newWindow(), open: openFile, import: importDialog, save, saveas: saveAs,
  'export-stl': () => exportAs('stl'), 'export-obj': () => exportAs('obj'), 'export-3mf': () => exportAs('3mf'),
  bambu: openInBambu, 'locate-bambu': locateBambu, exit: () => window.close(),
};
// Alt also means "no snapping" while held, so the menu only opens on a short tap with nothing else going on
let altTap = 0, mouseHeld = false;
window.addEventListener('keydown', (e) => {
  if (e.key !== 'Alt') { altTap = 0; return; }
  if (!e.repeat) altTap = mouseHeld || e.target.matches('input, select, textarea') || !$('#modal').classList.contains('hidden') ? 0 : performance.now();
});
window.addEventListener('keyup', (e) => {
  if (e.key !== 'Alt') return;
  e.preventDefault();
  if (altTap && performance.now() - altTap < 400) menu.classList.toggle('hidden');
  altTap = 0;
});
window.addEventListener('pointerdown', () => { mouseHeld = true; altTap = 0; }, true);
window.addEventListener('pointerup', () => { mouseHeld = false; }, true);
window.addEventListener('wheel', () => { altTap = 0; }, true);
window.addEventListener('blur', () => { altTap = 0; mouseHeld = false; });
$('#snapBtn').onclick = () => {
  state.snapObjects = !state.snapObjects;
  saveSettings(); syncSnapBtn(); buildRibbon();
  toast(state.snapObjects ? 'Snapping on' : 'Snapping off');
};
menu.querySelectorAll('[data-cmd]').forEach((b) => b.onclick = () => { menu.classList.add('hidden'); COMMANDS[b.dataset.cmd](); });
$('#bambuBtn').onclick = openInBambu;
$('#undoBtn').onclick = undo;
$('#redoBtn').onclick = redo;

async function locateBambu() {
  const p = await api.locateBambu();
  await syncBambuButton();
  toast(p ? `Bambu Studio: ${p}` : 'Bambu Studio not set', !p);
}

function toast(msg, err = false) {
  const t = document.createElement('div'); t.className = 'toast' + (err ? ' err' : ''); t.textContent = msg;
  $('#toasts').appendChild(t);
  setTimeout(() => t.remove(), err ? 4200 : 2600);
}

function ask(title, msg, buttons) {
  return new Promise((resolve) => {
    const modal = $('#modal'); const card = modal.querySelector('.modal-card');
    card.innerHTML = `<h2>${escapeHtml(title)}</h2><p>${escapeHtml(msg)}</p><div class="row"></div>`;
    buttons.forEach((label, i) => {
      const b = document.createElement('button'); b.className = 'btn' + (i === 0 ? ' primary' : ''); b.textContent = label;
      b.onclick = () => { modal.classList.add('hidden'); resolve(i); };
      card.querySelector('.row').appendChild(b);
    });
    modal.classList.remove('hidden');
    card.querySelector('.btn').focus();
  });
}
function prompt(title, value) {
  return new Promise((resolve) => {
    const modal = $('#modal'); const card = modal.querySelector('.modal-card');
    card.innerHTML = `<h2>${escapeHtml(title)}</h2><p><input id="pIn" class="dim" style="width:100%;height:32px;background:#151515;color:#fff;border:1px solid #555;border-radius:3px;padding:0 8px"></p><div class="row"><button class="btn" id="pC">Cancel</button><button class="btn primary" id="pO">OK</button></div>`;
    const inp = card.querySelector('#pIn'); inp.value = value;
    const done = (v) => { modal.classList.add('hidden'); resolve(v); };
    card.querySelector('#pO').onclick = () => done(inp.value.trim());
    card.querySelector('#pC').onclick = () => done(null);
    inp.onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Enter') done(inp.value.trim()); if (e.key === 'Escape') done(null); };
    modal.classList.remove('hidden'); inp.focus(); inp.select();
  });
}

function showShortcuts() {
  ask('Keyboard shortcuts', [
    'Ctrl+N  New scene            Ctrl+Shift+N  New window',
    'Ctrl+O  Open',
    'Ctrl+S  Save                 Ctrl+Shift+S  Save as',
    'Ctrl+I  Add model            Ctrl+P  Open in Bambu Studio',
    'Ctrl+Z / Ctrl+Y  Undo / Redo',
    'Ctrl+D  Duplicate            Del  Delete',
    'Ctrl+A  Select all           Esc  Deselect / cancel tool',
    'W / E / R  Move / Rotate / Scale',
    'Ctrl+M  Merge     End  Drop to plate     F  Zoom to selection',
    'Home  Home view   Arrow keys  Nudge 1 mm (Shift = 10 mm)',
    'PgUp / PgDn  Lift / lower 1 mm (Shift = 10 mm)',
    '',
    'Mouse: left-drag empty space or middle-drag = orbit, right-drag = pan, wheel = zoom,',
    'drag an object = move it on the plate, Ctrl+click = multi-select,',
    'middle-click an object = center it (or the whole selection) at X 0, Y 0.',
    'Moving and resizing snap to nearby objects (magnet button, bottom right); hold Alt to switch it off.',
    'Scale handles stretch only the side you pull; hold Ctrl to stretch both sides.',
    'Double-click an object = center the view on it.',
    'Modify › Bore hole = click a face to drill a round hole (for wires).',
  ].join('\n'), ['OK']);
}

window.addEventListener('keydown', (e) => {
  if (e.target.matches('input, select, textarea')) return;
  if (!$('#modal').classList.contains('hidden')) return;
  const k = e.key.toLowerCase();
  if (e.ctrlKey || e.metaKey) { // Cmd on macOS
    const map = { n: e.shiftKey ? () => api.newWindow() : newProject, o: openFile, i: importDialog, s: e.shiftKey ? saveAs : save, p: openInBambu, z: e.shiftKey ? redo : undo, y: redo, d: duplicate, m: () => boolean('union'),
      a: () => setSelection(state.objects.filter((m) => m.visible)) };
    if (map[k]) { e.preventDefault(); map[k](); }
    return;
  }
  if (state.busy) return;
  switch (k) {
    case 'delete': case 'backspace': deleteSel(); break;
    case 'g': if (e.ctrlKey || e.metaKey) { e.preventDefault(); (e.shiftKey ? ungroupSel : groupSel)(); } break;
    case 'escape': if (state.tool) setTool(null); else if (!menu.classList.contains('hidden')) menu.classList.add('hidden'); else setSelection([]); break;
    case 'w': setMode('translate'); break;
    case 'e': setMode('rotate'); break;
    case 'r': setMode('scale'); break;
    case 'f': frameSel(); break;
    case 'home': homeView(); break;
    case 'end': dropSel(); break;
    case 'pageup': e.preventDefault(); liftBy(e.shiftKey ? 10 : 1); break;
    case 'pagedown': e.preventDefault(); liftBy(-(e.shiftKey ? 10 : 1)); break;
    case 'alt': e.preventDefault(); break; // the menu opens on a quick tap (see below)
    case 'arrowleft': case 'arrowright': case 'arrowup': case 'arrowdown': {
      if (!state.selection.length) return;
      e.preventDefault();
      const d = e.shiftKey ? 10 : 1;
      const v = { arrowleft: [-d, 0], arrowright: [d, 0], arrowup: [0, d], arrowdown: [0, -d] }[k];
      applyDelta(new THREE.Matrix4().makeTranslation(v[0], v[1], 0), state.selection, 'translate');
      break;
    }
  }
});

// drag & drop files
let dragDepth = 0;
window.addEventListener('dragenter', (e) => { e.preventDefault(); dragDepth++; $('#drop').classList.remove('hidden'); });
window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('#drop').classList.add('hidden'); } });
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', async (e) => {
  e.preventDefault(); dragDepth = 0; $('#drop').classList.add('hidden');
  const files = await Promise.all([...e.dataTransfer.files].map(async (f) => ({ name: f.name, path: api.pathForFile(f), data: new Uint8Array(await f.arrayBuffer()) })));
  if (!state.objects.length && files.length === 1 && ['3mf', 'msh'].includes(extOf(files[0].name))) {
    await openLoaded(files[0]);
    if (!state.bambu && extOf(files[0].name) === '3mf') { state.docPath = null; state.pristineCopy = false; }
  } else importFiles(files);
});

// ====================================================================
// Settings & startup
// ====================================================================
function saveSettings() {
  api.setSettings({ plate: state.plate, snap: state.snap, keepOnPlate: state.keepOnPlate, snapObjects: state.snapObjects });
}

api.onOpenPath(async (p) => {
  if (physicsRunning()) setUiMode('edit');
  if (!(await confirmDiscard())) return;
  openLoaded(await api.readFile(p));
});
api.onSaveAndClose(async () => { if (physicsRunning()) setUiMode('edit'); if (await save()) api.closeNow(); });
api.onUpdateProgress((label, p) => {
  if (label === null) { $('#busy').classList.add('hidden'); return; }
  $('#busy').classList.remove('hidden');
  setBusy(label, p);
});
api.onUpdateBeforeQuit(async () => {
  const ok = await confirmDiscard();
  if (ok) await api.recoveryClear(); // chosen: don't offer it again after the update
  if (!ok) $('#busy').classList.add('hidden');
  return ok;
});

// platform look: room for the macOS traffic lights, Cmd instead of Ctrl in labels
document.body.classList.add('plat-' + api.platform);
if (api.platform === 'darwin') {
  document.querySelectorAll('kbd').forEach((k) => { k.textContent = k.textContent.replace(/Ctrl\+/g, '⌘').replace(/Shift\+/g, '⇧'); });
  document.querySelectorAll('[title]').forEach((el) => { el.title = el.title.replace(/Ctrl\+/g, '⌘'); });
}

(async function init() {
  const s = await api.getSettings();
  if (s.plate) state.plate = s.plate;
  if (typeof s.snap === 'number') state.snap = s.snap;
  if (typeof s.keepOnPlate === 'boolean') state.keepOnPlate = s.keepOnPlate;
  if (typeof s.snapObjects === 'boolean') state.snapObjects = s.snapObjects;
  syncSnapBtn();
  buildPlate();
  homeView();
  resize();
  refreshUI();
  initWelcome({ api, toast, newProject, openFile, importProject: () => importProject(), open: async (f) => { if (await confirmDiscard()) await openLoaded(f); } });
  const info = await api.startupInfo();
  const f = await api.startupFile();
  if (info.recover) await loadRecovery(info.recover);
  else if (info.orphans.length) await offerRecovery(info.orphans, !!f);
  if (f) await openLoaded(f);
  else if (!state.objects.length && info.welcome) await showWelcome();
  Object.assign(window.__forge, { writeRecovery, newProject, save, showWelcome, importProject });
})();

// debug hook for automated checks
// ----- plates -----
function goToPlate(i) {
  state.activePlate = i;
  state.version = (state.version || 0) + 1; // the Print tab slices the plate you're on
  buildPlate();
  refreshList();
  const o = PL.origin(i, state.plates, state.plate);
  frameBox(new THREE.Box3(new THREE.Vector3(o.x - state.plate.w / 2, o.y - state.plate.d / 2, 0), new THREE.Vector3(o.x + state.plate.w / 2, o.y + state.plate.d / 2, 10)));
}
// changes the number of plates; objects travel with their plate. drop: index of an empty plate to remove
function setPlates(n, drop = null) {
  const old = state.plates;
  const where = state.objects.map((m) => [m, plateOf(m)]);
  pushUndo();
  state.plates = n;
  for (const [m, i] of where) {
    const j = drop !== null && i > drop ? i - 1 : i;
    const from = PL.origin(i, old, state.plate), to = PL.origin(j, n, state.plate);
    m.position.x += to.x - from.x; m.position.y += to.y - from.y; m.updateMatrixWorld(true);
  }
  state.activePlate = Math.min(state.activePlate, n - 1);
  updateGizmo(); refreshAll();
}
function addPlate() { setPlates(state.plates + 1); goToPlate(state.plates - 1); }
function removePlate() {
  const i = state.activePlate;
  if (state.plates < 2) return;
  if (state.objects.some((m) => plateOf(m) === i)) { toast(`Move or delete what's on plate ${i + 1} first`, true); return; }
  setPlates(state.plates - 1, i); goToPlate(Math.max(0, i - 1));
}
function moveToPlate(i) {
  if (!state.selection.length) return;
  pushUndo();
  // the selection keeps its layout, centred on the new plate
  const c = new THREE.Vector3(); worldBox(state.selection).getCenter(c);
  const o = PL.origin(i, state.plates, state.plate);
  for (const m of state.selection) { m.position.x += o.x - c.x; m.position.y += o.y - c.y; m.updateMatrixWorld(true); }
  updateGizmo(); refreshAll(); goToPlate(i);
}
function renderPlateBar() {
  const bar = $('#platebar');
  const numbers = (cls, title) => [...Array(state.plates).keys()].map((i) => `<button class="${cls}${cls === 'go' && i === state.activePlate ? ' active' : ''}" data-i="${i}" title="${title} ${i + 1}">${i + 1}</button>`).join('');
  bar.innerHTML = `<div class="plate-row"><span>Plate</span>${numbers('go', 'Go to plate')}<button id="plateAdd" title="Add a plate">+</button>${state.plates > 1 ? '<button id="plateDel" title="Remove this plate (it must be empty)">−</button>' : ''}</div>`
    + (state.plates > 1 && state.selection.length ? `<div class="plate-row"><span>Move selected to</span>${numbers('move', 'Move to plate')}</div>` : '');
  for (const b of bar.querySelectorAll('.go')) b.onclick = () => goToPlate(+b.dataset.i);
  for (const b of bar.querySelectorAll('.move')) b.onclick = () => moveToPlate(+b.dataset.i);
  bar.querySelector('#plateAdd').onclick = addPlate;
  const del = bar.querySelector('#plateDel'); if (del) del.onclick = removePlate;
}

syncBambuButton();
window.__forge = { syncBambuButton, addPlate, removePlate, moveToPlate, goToPlate, plateOf, state, openShapeSettings, openLoaded, save, buildBambu, paintFilament, undo, insertShape, boolean, doSplit, doSimplify, doRepair, mirror, duplicate, setSelection, arrange, build3mf, openSplit, openText, makeText, loadFont, api, setBusy, busy, job, THREE };

// Insert › Add window, icon/SVG tracing and the shape library (src/addpanel.js)
initAddPanel({
  api, job, busy, setBusy, toast, importFiles, insertShape,
  addResult: (r, name) => { pushUndo(); addObjects([createObject(geometryFromArrays(r), { name })]); },
  addGeometry: (g, name) => { pushUndo(); addObjects([createObject(g, { name })]); },
});
Object.assign(window.__forge, { openAdd, openLibrary, openImageOptions, liftBy, centerOnPlate, extrudeDown, cam: () => camera, controls });

// materials, sculpting, the extra, and the physics sim
initMatter(renderer);
const rayFrom = (ev) => {
  if (ev.ray) return ev.ray.clone();
  const r = renderer.domElement.getBoundingClientRect();
  ndc.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  return raycaster.ray.clone();
};
const changed = () => { refreshAll(); };
initSculpt({ scene, requestRender, toast, pushUndo, worldBox, inlaysOf, freeForm, rayFrom, dress, cam: () => camera, done: changed });
initLaser({ scene, state, requestRender, toast, pushUndo, pick, rayFrom, inlaysOf, localItem, itemTransfers, job, geometryFromArrays, flipWinding, freeForm, removeObjects, cam: () => camera, done: changed, separate,
  saved: async () => (await api.getSettings()).laser, save: (laser) => api.setSettings({ laser }) });
// splits an object into its unconnected bodies; the biggest stays the object it was
// (`loose`: in the physics sim the new pieces go in the scene only, and are handed back to it)
async function separate(mesh, loose) {
  if (mesh.parent !== scene) return;
  const item = localItem(mesh);
  const parts = await job('pieces', { item }, itemTransfers([item]));
  if (parts.length < 2 || mesh.parent !== scene) return;
  mesh.updateMatrixWorld(true);
  const was = mesh.matrixWorld.clone(), spots = mesh.userData.scorch;
  const extras = [];
  parts.forEach((r, i) => {
    const g = geometryFromArrays(r);
    const centre = g.userData.center; delete g.userData.center;
    g.userData = {};
    const at = centre.clone().applyMatrix4(was);
    // scorch marks are in the object's own frame, which has just moved to this piece's centre
    const marks = spots && spots.map((s) => [s[0] - centre.x, s[1] - centre.y, s[2] - centre.z, ...s.slice(3)]);
    let m = mesh;
    if (i) {
      m = new THREE.Mesh(g, makeMaterial(mesh.userData.color));
      m.userData = { ...mesh.userData, id: nextId++ };
      delete m.userData.group;
      m.name = `${mesh.name} ${i + 1}`;
      m.quaternion.copy(mesh.quaternion); m.scale.copy(mesh.scale);
      extras.push(m);
    } else m.geometry = g;
    m.userData.scorch = marks;
    m.position.copy(at);
    m.updateMatrixWorld(true);
    dress(m);
  });
  if (loose) for (const m of extras) scene.add(m); else addObjects(extras, { place: false, select: false });
  changed(mesh);
  toast(`It came apart into ${parts.length} pieces`);
  return extras;
}
let physCam = null;
initPhysics({
  state, scene, worldBox, viewport, canvas: renderer.domElement, skin: () => api.skin(), dress, toast, pick, refresh: () => refreshAll(),
  laser: { down: laserDown, up: laserUp, panel: laserPanel },
  clone: (m) => {
    const c = new THREE.Mesh(m.geometry, hasAppearance(m) ? materialsOf(m).map((x) => x.clone()) : makeMaterial(m.userData.color));
    c.userData = { ...m.userData, id: nextId++ }; delete c.userData.group;
    c.name = m.name; c.scale.copy(m.scale);
    for (const k of inlaysOf(m)) c.add(k.clone());
    dress(c);
    return c;
  },
  newBlock: (size) => {
    const g = new THREE.BoxGeometry(size, size, size).toNonIndexed(); g.computeBoundsTree();
    const c = createObject(g, { name: 'Block', color: '#b07a45' });
    c.userData.matter = 'wood'; c.userData.isBlock = true; dress(c);
    return c;
  },
  enter: (cam) => {
    const view = { camera, target: controls.target.clone(), position: persp.position.clone(), selection: state.selection.slice() };
    setSelection([]);
    camera = physCam = cam; controls.enabled = false;
    resize();
    return () => {
      camera = view.camera; controls.enabled = true; controls.target.copy(view.target); persp.position.copy(view.position); controls.update();
      physCam = null;
      setSelection(view.selection.filter((m) => state.objects.includes(m)));
      resize();
    };
  },
  // the overhead view is the editor's own camera and mouse controls
  overhead: (on, at, height) => {
    if (on) {
      camera = persp; controls.enabled = true;
      controls.target.copy(at);
      persp.position.set(at.x, at.y - height * 3, at.z + height * 4.5);
      controls.update();
    } else { camera = physCam; controls.enabled = false; }
    requestRender();
  },
  follow: (step) => { if (step.lengthSq() > 1e-8) { persp.position.add(step); controls.target.add(step); controls.update(); } },
  heading: () => Math.atan2(controls.target.y - persp.position.y, controls.target.x - persp.position.x),
  rayFrom,
  savedView: async () => (await api.getSettings()).physView,
  saveView: (v) => api.setSettings({ physView: v }),
  shapes: () => Object.entries(SHAPES).map(([kind, t]) => ({ kind, name: t.label, pair: !!t.pair })),
  newShape: (kind) => {
    if (!SHAPES[kind].pair) return [createObject(makeShape(kind), { name: SHAPES[kind].label })];
    const link = newLink();
    const [box, lid] = ['box', 'lid'].map((part) => createObject(makeShape(kind, { part, link }), { name: part === 'box' ? 'Box' : 'Lid' }));
    lid.position.z = worldBox([box]).max.z + worldBox([lid]).getSize(new THREE.Vector3()).z / 2 + 0.2;
    lid.updateMatrixWorld(true);
    return [box, lid];
  },
  frame: (cam) => {
    if (!cam) { requestRender(); return; }
    const a = viewport.clientWidth / viewport.clientHeight;
    if (Math.abs(cam.aspect - a) > 1e-3) { cam.aspect = a; cam.updateProjectionMatrix(); }
    controls.target.set(cam.position.x, cam.position.y, 0); // the floor grid follows you
    requestRender();
  },
  leave: (keep) => { stopPhysics(keep); setUiMode('edit'); },
  keep: (after, added, removed, burnt) => {
    pushUndo();
    for (const b of burnt) { b.m.geometry = b.g; b.m.material = b.mat; b.m.userData.scorch = b.sc; b.m.userData.appearance = b.ap; dress(b.m); }
    if (removed.length) removeObjects(removed);
    if (added.length) addObjects(added, { place: false });
    for (const o of after) { o.m.position.copy(o.p); o.m.quaternion.copy(o.q); o.m.updateMatrixWorld(true); }
    refreshAll(); updateGizmo();
  },
});
Object.assign(window.__forge, { setUiMode, groupSel, ungroupSel, setMatter, brush, physicsState, setTool });

// Edit › Measure (src/measure.js)
initMeasure({ state, scene, viewport, panel, setTool: (t) => setTool(t), toast, pick, worldBox, requestRender, cam: () => camera, refreshRibbon: () => buildRibbon() });
Object.assign(window.__forge, { openMeasure, gapBetween });

// Modify › Bore hole (src/bore.js)
initBore({
  state, scene, panel, setTool, toast, busy, job, localItem, itemTransfers, geometryFromArrays, createObject, inherit, pushUndo,
  removeObjects, addObjects, worldBox, requestRender, inlaysOf, snapReach, snapping: () => state.snapObjects && !altDown,
  setSelection, refreshAll, flipWinding, scaleParams,
  plain: (m) => { if (hasAppearance(m)) { m.material = makeMaterial(m.userData.color); delete m.userData.appearance; } },
});
Object.assign(window.__forge, { openBore });

// Edit › Bottom inlay: text / logos cut into the bottom in another filament (src/inlay.js)
initInlay({
  api, job, busy, setBusy, toast, state, scene, panel, setTool, requestRender, worldBox, localItem, itemTransfers,
  geometryFromArrays, createObject, inherit, pushUndo, removeObjects, addObjects, setSelection, makeMaterial, flipWinding,
  viewBottom: (m) => frameBox(worldBox([m]), new THREE.Vector3(0.25, -0.35, -1).normalize()),
});
Object.assign(window.__forge, { openInlay, inlaysOf, inlayPreviewReady });

// Edit › Shape settings: real dimensions for primitives (src/shapeparams.js)
initShapeParams({ state, panel, setTool, toast, pushUndo, worldBox, prepGeometry, dropToPlate, refreshAll });
$('#shapeBtn').onclick = openShapeSettings;
// double-click a shape to open its settings
viewport.addEventListener('dblclick', (ev) => {
  if (ev.target !== renderer.domElement || state.busy || ownMouse() || physicsRunning()) return;
  const hit = pick(ev);
  if (!hit) return;
  // double-click an object: the view glides to centre on it (same zoom and angle)
  const group = state.selection.includes(hit.object) ? state.selection.slice() : [hit.object];
  if (group.length === 1 && !state.selection.includes(hit.object)) setSelection(group);
  centerViewOn(group);
  if (hasParams(hit.object) && group.length === 1) openShapeSettings();
});
let viewGlide = 0;
function centerViewOn(meshes) {
  const c = new THREE.Vector3(); worldBox(meshes).getCenter(c);
  const from = controls.target.clone(), off = c.clone().sub(from);
  if (off.lengthSq() < 1e-8) return;
  const cam0 = persp.position.clone(), t0 = performance.now(), id = ++viewGlide, ms = 280;
  const step = () => {
    if (id !== viewGlide) return;
    const k = Math.min(1, (performance.now() - t0) / ms), e = 1 - Math.pow(1 - k, 3);
    const d = off.clone().multiplyScalar(e);
    controls.target.copy(from).add(d); persp.position.copy(cam0).add(d);
    controls.update(); syncOrtho(); requestRender();
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
Object.assign(window.__forge, { openShapeSettings, hasParams, centerViewOn });

// keep the 3D view alive if the graphics driver resets (e.g. after sleep)
renderer.domElement.addEventListener('webglcontextlost', (e) => { e.preventDefault(); });
renderer.domElement.addEventListener('webglcontextrestored', () => { resize(); requestRender(); });

// Print tab: settings, slicing and sending to the printer (src/printpanel.js)
const settingsCache = {};
api.getSettings().then((s) => Object.assign(settingsCache, s));
initPrintPanel({
  api, state, toast, busy, setBusy, ask, build3mf, buildBambu, markDirty, refreshAll, setColor, pushUndo, inlaysOf, settingsCache,
  refreshRibbon: () => { if (currentTab === 'slice' || currentTab === 'printer') buildRibbon(); },
});
initPrinterPage({ api, toast, openPrinterSetup, printVia, printControl, printerInfo, refreshRibbon: () => { if (currentTab === 'printer') buildRibbon(); } });
window.addEventListener('meshwerk-mode', (e) => { showPrintPanel(e.detail === 'slice'); showPrinterPage(e.detail === 'print'); });
Object.assign(window.__forge, { slicePrint, printNow, saveSliced, openPrinterSetup, transform, pivot, setMode });

// Questions from the main process (Save changes? on close, update available, …) shown in
// Meshwerk's own pop-up instead of Windows' plain message box. Esc = the cancel choice.
window.__meshwerkAsk = true;
api.onAsk(async (req) => {
  const text = [req.message, req.detail].filter(Boolean).join('\n\n');
  const card = $('#modal .modal-card');
  const onKey = (e) => {
    if (e.key !== 'Escape' || $('#modal').classList.contains('hidden')) return;
    e.preventDefault(); e.stopPropagation();
    const b = card.querySelectorAll('.row .btn')[req.cancelId]; if (b) b.click();
  };
  window.addEventListener('keydown', onKey, true);
  const index = await ask(req.title, text, req.buttons);
  window.removeEventListener('keydown', onKey, true);
  api.answerAsk(req.id, index);
});
Object.assign(window.__forge, { ask });
// appearance (textures / vertex colors / per-part materials): see src/appearance.js
Object.assign(window.__forge, { appearanceOf, textureBytes, hasAppearance, importFiles });
