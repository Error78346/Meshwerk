// Edit › Measure: distance between two points, the exact gap between two objects (follows the mouse),
// size, angle / face-to-face distance, circle diameter, wall thickness, and volume / area.
// Everything is in mm, in world space, and drawn on top of the model.
import * as THREE from 'three';
import { matterOf } from './matter.js';

let ctx = null;
let group = null;          // lines and dots in the scene
let layer = null;          // HTML labels over the view
let kind = null;           // which tool
let marks = [];            // kept measurements: { segments, dots, labels, rows }
let live = null;           // what follows the mouse
let picks = [];            // points / faces clicked so far
let seen = 0;              // scene version the kept measurements belong to
let pending = null;        // last mouse position waiting for the next frame

const V = () => new THREE.Vector3();
const mm = (v) => `${(Math.abs(v) < 0.005 ? 0 : v).toFixed(2)} mm`;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export const TOOLS = {
  distance: { name: 'Distance', icon: 'ruler', help: 'Click two points. They snap to corners and edge middles (hold Alt to place freely).' },
  gap: { name: 'Between objects', icon: 'gap', help: 'Move the mouse between two objects to see the shortest distance between them. Click to keep it.' },
  size: { name: 'Size', icon: 'dims', help: 'Hover an object to see how wide, deep and tall it is. Click to keep it.' },
  angle: { name: 'Angle / faces', icon: 'angle', help: 'Click two flat faces: the angle between them, or how far apart they are if parallel.' },
  diameter: { name: 'Diameter', icon: 'diameter', help: 'Click three points around a circle or hole rim.' },
  thickness: { name: 'Wall thickness', icon: 'thickness', help: 'Click a surface to see how thick the material is behind it.' },
  info: { name: 'Volume', icon: 'volume', help: 'Click an object for its volume, surface area and weight.' },
};

export function initMeasure(context) {
  ctx = context;
  group = new THREE.Group(); ctx.scene.add(group);
  layer = document.createElement('div'); layer.id = 'mlabels'; ctx.viewport.appendChild(layer);
}
export const measureGroup = () => group;
export const measureKind = () => kind;

export function openMeasure(which) {
  if (!ctx.state.objects.length) { ctx.toast('Add something to measure first', true); return; }
  reset();
  ctx.setTool('measure');
  kind = which; seen = ctx.state.version || 0;
  ctx.refreshRibbon();
  render();
}
export function hideMeasure() {
  if (!kind) return;
  kind = null; reset();
}
function reset() { marks = []; live = null; picks = []; pending = null; if (group) draw(); }

// ---------- world-space copies of the meshes (exact under any scale / rotation) ----------
const worlds = new WeakMap();
function world(m) {
  m.updateMatrixWorld(true);
  const key = m.geometry.uuid + m.matrixWorld.elements.join();
  let w = worlds.get(m);
  if (w && w.key === key) return w;
  const src = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(src.attributes.position.array), 3));
  geo.applyMatrix4(m.matrixWorld);
  geo.computeBoundingBox();
  geo.computeBoundsTree();
  w = { key, geo };
  worlds.set(m, w);
  return w;
}

// shortest distance between two meshes, with the two points it runs between
const gaps = new Map();
export function gapBetween(a, b) {
  const wa = world(a), wb = world(b);
  const key = wa.key + '|' + wb.key;
  if (gaps.has(key)) return gaps.get(key);
  let out;
  const I = new THREE.Matrix4();
  if (wa.geo.boundsTree.intersectsGeometry(wb.geo, I)) out = { distance: 0, overlap: true };
  else {
    const p = {}, q = {};
    wa.geo.boundsTree.closestPointToGeometry(wb.geo, I, p, q);
    out = { distance: p.distance, overlap: false, from: p.point.clone(), to: q.point.clone() };
  }
  if (gaps.size > 40) gaps.clear();
  gaps.set(key, out);
  return out;
}

// ---------- mouse ----------
function screen(p) {
  const r = ctx.viewport.getBoundingClientRect();
  const q = p.clone().project(ctx.cam());
  return { x: (q.x + 1) / 2 * r.width, y: (1 - q.y) / 2 * r.height, behind: q.z > 1 };
}

// the point under the mouse, snapped to a corner or edge middle that is close on screen
function point(ev) {
  const hit = ctx.pick(ev);
  if (!hit) return null;
  const out = { p: hit.point.clone(), mesh: hit.object, normal: hit.face.normal.clone().applyMatrix3(new THREE.Matrix3().getNormalMatrix(hit.object.matrixWorld)).normalize(), snapped: false };
  if (ev.altKey) return out;
  const r = ctx.viewport.getBoundingClientRect();
  const pos = hit.object.geometry.attributes.position;
  const v = [hit.face.a, hit.face.b, hit.face.c].map((i) => V().fromBufferAttribute(pos, i).applyMatrix4(hit.object.matrixWorld));
  const spots = [...v, ...[[0, 1], [1, 2], [2, 0]].map(([i, j]) => v[i].clone().add(v[j]).multiplyScalar(0.5))];
  let best = 11;
  spots.forEach((s, k) => {
    const q = screen(s);
    const d = Math.hypot(q.x - (ev.clientX - r.left), q.y - (ev.clientY - r.top)) + (k > 2 ? 2 : 0); // corners win
    if (d < best) { best = d; out.p = s; out.snapped = true; }
  });
  return out;
}

// the two objects nearest the mouse on screen
function nearestPair(ev) {
  const r = ctx.viewport.getBoundingClientRect();
  const x = ev.clientX - r.left, y = ev.clientY - r.top;
  const list = ctx.state.objects.filter((m) => m.visible).map((m) => {
    const b = ctx.worldBox([m]);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < 8; i++) {
      const q = screen(V().set(i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z));
      if (q.behind) continue;
      x0 = Math.min(x0, q.x); x1 = Math.max(x1, q.x); y0 = Math.min(y0, q.y); y1 = Math.max(y1, q.y);
    }
    const out = Math.hypot(Math.max(x0 - x, 0, x - x1), Math.max(y0 - y, 0, y - y1));
    return { m, out, mid: Math.hypot((x0 + x1) / 2 - x, (y0 + y1) / 2 - y) };
  });
  list.sort((a, b) => a.out - b.out || a.mid - b.mid);
  return list.length > 1 ? [list[0].m, list[1].m] : null;
}

export function measureHover(ev) {
  if (!kind) return;
  const first = !pending;
  pending = ev;
  if (first) requestAnimationFrame(() => { const e = pending; pending = null; if (e && kind) hover(e); });
}

function hover(ev) {
  if (kind === 'gap') {
    const pair = nearestPair(ev);
    live = pair ? gapMark(...pair) : null;
  } else if (kind === 'size') {
    const hit = ctx.pick(ev);
    live = hit ? sizeMark(hit.object) : null;
  } else if (kind === 'distance' || kind === 'diameter') {
    const at = point(ev);
    if (!at) live = null;
    else if (kind === 'distance' && picks.length === 1) live = lineMark(picks[0].p, at.p);
    else live = { dots: [at.p], segments: [], labels: [], rows: [] };
  } else return;
  render();
}

export function measureClick(ev) {
  if (!kind) return;
  if (kind === 'gap' || kind === 'size') {
    hover(ev);
    if (live && live.rows.length) marks.push(live);
    live = null;
  } else if (kind === 'info') {
    const hit = ctx.pick(ev);
    if (hit) marks = [infoMark(hit.object)];
  } else {
    const at = point(ev);
    if (!at) return;
    live = null;
    picks.push(at);
    if (kind === 'thickness') { const t = thicknessMark(at); if (t) marks.push(t); else ctx.toast('Nothing behind that spot', true); picks = []; }
    else if (kind === 'distance' && picks.length === 2) { marks.push(lineMark(picks[0].p, picks[1].p)); picks = []; }
    else if (kind === 'angle' && picks.length === 2) { marks.push(angleMark(picks[0], picks[1])); picks = []; }
    else if (kind === 'diameter' && picks.length === 3) {
      const c = circleMark(picks.map((q) => q.p));
      if (c) marks.push(c); else ctx.toast('Those three points are in a straight line', true);
      picks = [];
    }
  }
  render();
}

// ---------- the measurements ----------
function lineMark(a, b, title = 'Distance') {
  const d = b.clone().sub(a);
  return {
    segments: [[a, b, 0x111111]], dots: [a, b], labels: [{ p: a.clone().add(b).multiplyScalar(0.5), text: mm(d.length()) }],
    rows: [[title, mm(d.length())], ['X', mm(Math.abs(d.x))], ['Y', mm(Math.abs(d.y))], ['Z', mm(Math.abs(d.z))]],
  };
}

function gapMark(a, b) {
  const g = gapBetween(a, b);
  const names = `${a.name} ↔ ${b.name}`;
  const ba = ctx.worldBox([a]), bb = ctx.worldBox([b]);
  const centres = ba.getCenter(V()).distanceTo(bb.getCenter(V()));
  if (g.overlap) {
    const p = ba.clone().intersect(bb).getCenter(V());
    return { segments: [], dots: [p], labels: [{ p, text: 'Touching / overlapping' }], rows: [[names, ''], ['Gap', '0.00 mm (touching or overlapping)'], ['Centre to centre', mm(centres)]] };
  }
  const out = lineMark(g.from, g.to);
  out.rows = [[names, ''], ['Gap', mm(g.distance)], ...out.rows.slice(1), ['Centre to centre', mm(centres)]];
  return out;
}

function sizeMark(m) {
  const b = ctx.worldBox([m]);
  const s = b.getSize(V()), a = b.min, z = b.max;
  const pad = Math.max(2, s.length() * 0.04);
  const P = (x, y, h) => V().set(x, y, h);
  const segments = [], labels = [];
  // one dimension line per axis, pulled a little away from the object
  const dim = (from, to, off, color, value) => {
    const f = from.clone().add(off), t = to.clone().add(off);
    segments.push([f, t, color], [from, f, color], [to, t, color]);
    labels.push({ p: f.clone().add(t).multiplyScalar(0.5), text: mm(value), color: '#' + color.toString(16).padStart(6, '0') });
  };
  dim(P(a.x, a.y, a.z), P(z.x, a.y, a.z), P(0, -pad, 0), 0xd03b3b, s.x);
  dim(P(z.x, a.y, a.z), P(z.x, z.y, a.z), P(pad, 0, 0), 0x1f8a3b, s.y);
  dim(P(a.x, a.y, a.z), P(a.x, a.y, z.z), P(-pad, -pad, 0), 0x2563eb, s.z);
  return { segments, dots: [], labels, rows: [[m.name, ''], ['Width (X)', mm(s.x)], ['Depth (Y)', mm(s.y)], ['Height (Z)', mm(s.z)]] };
}

function angleMark(a, b) {
  const cos = THREE.MathUtils.clamp(a.normal.dot(b.normal), -1, 1);
  const dots = [a.p, b.p];
  if (Math.abs(cos) > 0.9999) {
    const d = Math.abs(b.p.clone().sub(a.p).dot(a.normal));
    const foot = a.p.clone().addScaledVector(a.normal, b.p.clone().sub(a.p).dot(a.normal));
    return { segments: [[a.p, foot, 0x111111], [foot, b.p, 0x888888]], dots, labels: [{ p: a.p.clone().add(foot).multiplyScalar(0.5), text: mm(d) }], rows: [['Parallel faces', ''], ['Apart', mm(d)]] };
  }
  const between = THREE.MathUtils.radToDeg(Math.acos(cos));
  const text = `${(180 - between).toFixed(1)}°`;
  return { segments: [[a.p, b.p, 0x888888]], dots, labels: [{ p: a.p.clone().add(b.p).multiplyScalar(0.5), text }], rows: [['Angle between faces', text], ['Turn from one to the other', `${between.toFixed(1)}°`]] };
}

function circleMark([a, b, c]) {
  const u = b.clone().sub(a), v = c.clone().sub(a);
  const n = u.clone().cross(v);
  if (n.lengthSq() < 1e-9 * u.lengthSq() * v.lengthSq() || n.lengthSq() === 0) return null;
  const centre = n.clone().cross(u).multiplyScalar(v.lengthSq()).add(v.clone().cross(n).multiplyScalar(u.lengthSq())).divideScalar(2 * n.lengthSq()).add(a);
  const r = centre.distanceTo(a);
  const x = a.clone().sub(centre).normalize(), y = n.clone().normalize().cross(x);
  const at = (k) => centre.clone().addScaledVector(x, Math.cos(k / 64 * Math.PI * 2) * r).addScaledVector(y, Math.sin(k / 64 * Math.PI * 2) * r);
  const segments = [];
  for (let k = 0; k < 64; k++) segments.push([at(k), at(k + 1), 0x111111]);
  segments.push([at(0), at(32), 0x111111]);
  return { segments, dots: [a, b, c, centre], labels: [{ p: centre, text: `⌀ ${mm(2 * r)}` }], rows: [['Diameter', mm(2 * r)], ['Radius', mm(r)], ['Around', mm(2 * Math.PI * r)]] };
}

function thicknessMark(at) {
  const dir = at.normal.clone().negate();
  // start just inside, so the face that was clicked is not found again
  const ray = new THREE.Ray(at.p.clone().addScaledVector(dir, 1e-3), dir);
  const hit = world(at.mesh).geo.boundsTree.raycastFirst(ray, THREE.DoubleSide);
  return hit ? lineMark(at.p, hit.point.clone(), 'Thickness') : null;
}

function infoMark(m) {
  const P = world(m).geo.attributes.position;
  const a = V(), b = V(), c = V(), o = V().fromBufferAttribute(P, 0);
  let vol = 0, area = 0;
  for (let i = 0; i < P.count; i += 3) {
    a.fromBufferAttribute(P, i).sub(o); b.fromBufferAttribute(P, i + 1).sub(o); c.fromBufferAttribute(P, i + 2).sub(o);
    vol += a.dot(b.clone().cross(c)) / 6;
    area += b.sub(a).cross(c.sub(a)).length() / 2;
  }
  vol = Math.abs(vol);
  const box = ctx.worldBox([m]), s = box.getSize(V());
  const cm3 = vol / 1000;
  const p = box.getCenter(V()); p.z = box.max.z;
  return {
    segments: [], dots: [], labels: [{ p, text: `${cm3.toFixed(2)} cm³` }],
    rows: [[m.name, ''], ['Volume', `${cm3.toFixed(2)} cm³`], ['Surface', `${(area / 100).toFixed(2)} cm²`], ['Size', `${s.x.toFixed(2)} × ${s.y.toFixed(2)} × ${s.z.toFixed(2)} mm`], [`Weight if solid ${matterOf(m) ? matterOf(m).name.toLowerCase() : 'PLA'}`, `${(cm3 * (matterOf(m) ? matterOf(m).density : 1.24)).toFixed(1)} g`]],
  };
}

// ---------- drawing ----------
function draw() {
  const all = [...marks, ...(live ? [live] : []), ...(picks.length ? [{ segments: [], dots: picks.map((q) => q.p), labels: [] }] : [])];
  for (const o of group.children) { o.geometry.dispose(); o.material.dispose(); }
  group.clear();
  const pos = [], col = [], dots = [];
  const c = new THREE.Color();
  for (const k of all) {
    for (const [a, b, color] of k.segments) { c.set(color); pos.push(a.x, a.y, a.z, b.x, b.y, b.z); col.push(c.r, c.g, c.b, c.r, c.g, c.b); }
    for (const d of k.dots) dots.push(d.x, d.y, d.z);
  }
  const add = (o) => { o.renderOrder = 30; o.frustumCulled = false; group.add(o); };
  if (pos.length) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    add(new THREE.LineSegments(g, new THREE.LineBasicMaterial({ vertexColors: true, depthTest: false, transparent: true })));
  }
  if (dots.length) {
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(dots, 3));
    add(new THREE.Points(g, new THREE.PointsMaterial({ color: 0xe0561f, size: 8, sizeAttenuation: false, depthTest: false, transparent: true })));
  }
  layer.replaceChildren();
  for (const k of all) for (const l of k.labels) {
    const d = document.createElement('div'); d.className = 'mlabel'; d.textContent = l.text; d.at = l.p;
    if (l.color) d.style.borderColor = l.color;
    layer.appendChild(d);
  }
  place();
  ctx.requestRender();
}

function place() {
  for (const d of layer.children) {
    const q = screen(d.at);
    d.style.display = q.behind ? 'none' : '';
    d.style.transform = `translate(${q.x}px, ${q.y}px) translate(-50%, -50%)`;
  }
}

// called after every rendered frame: labels follow the camera, and old numbers go when the model changes
export function measureFrame() {
  if (!kind) return;
  if ((ctx.state.version || 0) !== seen) { seen = ctx.state.version || 0; reset(); render(); return; }
  place();
}

function render() {
  draw();
  const t = TOOLS[kind];
  const shown = [...(live && live.rows.length ? [live] : []), ...marks.slice().reverse()];
  const need = { distance: 2, angle: 2, diameter: 3 }[kind];
  const rows = (k) => k.rows.map(([a, b]) => (b === '' ? `<div class="m-title">${esc(a)}</div>` : `<div class="m-row"><span>${esc(a)}</span><b>${esc(b)}</b></div>`)).join('');
  ctx.panel.innerHTML = `<h3>${t.name}</h3><div class="note">${t.help}</div>`
    + (need && picks.length ? `<div class="note">${picks.length} of ${need} picked</div>` : '')
    + shown.slice(0, 8).map((k) => `<div class="m-card">${rows(k)}</div>`).join('')
    + '<div class="row"><button class="btn" id="mCopy">Copy</button><button class="btn" id="mClear">Clear</button><button class="btn primary" id="mDone">Done</button></div>';
  ctx.panel.querySelector('#mClear').onclick = () => { reset(); render(); };
  ctx.panel.querySelector('#mDone').onclick = () => ctx.setTool(null);
  ctx.panel.querySelector('#mCopy').onclick = () => {
    const text = shown.map((k) => k.rows.map(([a, b]) => (b === '' ? a : `${a}: ${b}`)).join('\n')).join('\n\n');
    if (!text) return;
    navigator.clipboard.writeText(text).then(() => ctx.toast('Measurements copied'), () => ctx.toast('Could not copy', true));
  };
}
