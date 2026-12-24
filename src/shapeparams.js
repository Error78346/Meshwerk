// Shape settings: edit a primitive by its real dimensions (tube wall, inner/outer Ø, torus ring, …)
// instead of only scaling it. The shape is rebuilt in place; object scaling is folded into the numbers.
import * as THREE from 'three';
import { SHAPES, makeShape } from './shapes.js';
import { rebored, redrill } from './bore.js';

let ctx = null;
export function initShapeParams(context) { ctx = context; }
export const hasParams = (m) => !!(m && m.geometry && m.geometry.userData && m.geometry.userData.params && SHAPES[m.geometry.userData.params.kind]);

// current dimensions = stored params x the object's scale along each field's axis
function effectiveParams(m) {
  const { kind, ...p } = m.geometry.userData.params;
  const s = m.scale;
  const by = { x: s.x, y: s.y, z: s.z, xy: (s.x + s.y) / 2, xyz: (s.x + s.y + s.z) / 3 };
  const out = { ...p };
  for (const [key, , axis] of SHAPES[kind].fields) if (axis) out[key] = p[key] * by[axis];
  return { kind, p: out };
}

// the stored numbers of a shape after it was scaled by s
export function scaleParams(params, s) {
  const x = Math.abs(s.x), y = Math.abs(s.y), z = Math.abs(s.z);
  const by = { x, y, z, xy: (x + y) / 2, xyz: (x + y + z) / 3 };
  const out = { ...params };
  for (const [key, , axis] of SHAPES[params.kind].fields) if (axis) out[key] = params[key] * by[axis];
  return out;
}

// ---------- linked pairs (a box and its lid) ----------
export const isLinked = (m) => !!(hasParams(m) && m.geometry.userData.params.link);
const membersOf = (link) => ctx.state.objects.filter((o) => hasParams(o) && o.geometry.userData.params.link === link);
const GAP = 5;

// A box or lid is being stretched: work the new numbers out and rebuild the other half straight away.
// scaleOf(m) = its current scale. finish = also rebuild the stretched one itself, so walls stay true.
export function syncLinked(sources, scaleOf, finish) {
  const links = new Map();
  for (const m of sources) if (isLinked(m)) { const id = m.geometry.userData.params.link; links.set(id, [...(links.get(id) || []), m]); }
  for (const [id, stretched] of links) {
    const { kind, part, ...p } = stretched[0].geometry.userData.params;
    const def = SHAPES[kind];
    let changed = false;
    for (const m of stretched) {
      const s = scaleOf(m);
      const x = Math.abs(s.x), y = Math.abs(s.y), z = Math.abs(s.z);
      const by = { x, y, z, xy: Math.abs(x - 1) >= Math.abs(y - 1) ? x : y };
      for (const [key, axis] of Object.entries(def.stretch[m.geometry.userData.params.part])) {
        if (p[key] === undefined || Math.abs(by[axis] - 1) < 1e-4) continue;
        p[key] *= by[axis]; changed = true;
      }
    }
    if (changed) def.link(p, null);
    // the stretched one is rebuilt at the end; the other follows whenever its numbers are out of date
    let rebuilt = false;
    for (const m of membersOf(id)) {
      const now = m.geometry.userData.params;
      const stale = def.fields.some(([key]) => now[key] !== p[key]);
      if (stretched.includes(m) ? finish && changed : stale) { rebuild(m, kind, { ...p, part: now.part }, false); rebuilt = true; }
    }
    if (rebuilt) keepClear(id, stretched[0]);
  }
  if (links.size && finish) ctx.refreshAll();
}

// the two halves must not grow into each other: push the other one aside if it now overlaps
// (not when it was deliberately put on top of / inside this one)
function keepClear(id, ref) {
  const other = membersOf(id).find((o) => o !== ref);
  if (!other) return;
  const a = ctx.worldBox([ref]), b = ctx.worldBox([other]);
  const hit = a.min.x < b.max.x && a.max.x > b.min.x && a.min.y < b.max.y && a.max.y > b.min.y;
  const ca = a.getCenter(new THREE.Vector3()), cb = b.getCenter(new THREE.Vector3());
  const sa = a.getSize(new THREE.Vector3()), sb = b.getSize(new THREE.Vector3());
  const ax = Math.abs(cb.x - ca.x) / (sa.x + sb.x) >= Math.abs(cb.y - ca.y) / (sa.y + sb.y) ? 'x' : 'y';
  if (!hit || Math.abs(cb[ax] - ca[ax]) < Math.min(sa[ax], sb[ax]) / 2) return;
  other.position[ax] += cb[ax] > ca[ax] ? a.max[ax] + GAP - b.min[ax] : a.min[ax] - GAP - b.max[ax];
  other.updateMatrixWorld(true);
}

const round = (v) => Math.round(v * 100) / 100;

export function openShapeSettings() {
  const m = ctx.state.selection[0];
  if (!m || ctx.state.selection.length !== 1) { ctx.toast('Select one shape first', true); return; }
  if (!hasParams(m)) { ctx.toast('Shape settings work on the shapes from Insert (cube, tube, torus…). This object has been merged, split or imported.', true); return; }
  const { kind, p } = effectiveParams(m);
  const def = SHAPES[kind];
  ctx.setTool('shape');
  const panel = ctx.panel;
  const nonUniform = Math.abs(m.scale.x - m.scale.y) > 1e-3 && def.fields.some((f) => f[2] === 'xy' || f[2] === 'xyz');
  panel.innerHTML = `<h3>${def.label} settings</h3>
    <div class="${def.fields.length > 6 ? 'sp-two' : ''}">
    ${def.fields.map(([key, label, , min, type, options]) => (type === 'select'
      ? `<div data-row="${key}"><label>${label}</label><select data-k="${key}">${options.map(([v, t]) => `<option value="${v}" ${p[key] === v ? 'selected' : ''}>${t}</option>`).join('')}</select></div>`
      : `<div data-row="${key}"><label>${label}${type === 'int' ? '' : ' (mm)'}</label>
      <input type="number" data-k="${key}" min="${min ?? (type === 'int' ? 3 : 0.1)}" step="${type === 'int' ? 1 : key === 'clearance' ? 0.05 : 0.5}" value="${round(p[key])}"></div>`)).join('')}
    </div>
    ${nonUniform ? '<div class="note" style="color:#f5c26b">This shape was stretched unevenly; round sizes use the average.</div>' : ''}
    <div class="row"><button class="btn" id="spReset">Defaults</button><button class="btn primary" id="spDone">Done</button></div>
    <div class="note">Changes apply as you type and stay where the shape is. Ctrl+Z undoes them in one step.</div>`;

  let undoPushed = false;
  let timer = 0;
  const show = (el) => { el.value = el.tagName === 'SELECT' ? p[el.dataset.k] : round(p[el.dataset.k]); };
  const showRows = () => {
    const off = def.hide ? def.hide(p) : [];
    panel.querySelectorAll('[data-row]').forEach((row) => { row.style.display = off.includes(row.dataset.row) ? 'none' : ''; });
  };
  showRows();
  // the edited shape and, for a lid box, its other half
  const applyShape = () => {
    if (!p.link) { rebuild(m, kind, p); return; }
    for (const o of membersOf(p.link)) rebuild(o, kind, { ...p, part: o.geometry.userData.params.part }, false);
    keepClear(p.link, m);
    ctx.refreshAll();
  };
  const apply = (changed) => {
    const vals = {};
    panel.querySelectorAll('[data-k]').forEach((el) => { vals[el.dataset.k] = el.tagName === 'SELECT' ? el.value : parseFloat(el.value); });
    for (const [key, , , min, type] of def.fields) {
      let v = vals[key];
      if (type === 'select') { p[key] = v; continue; }
      if (!(v >= (min ?? 0.1))) v = p[key];
      if (type === 'int') v = Math.round(v);
      p[key] = v;
    }
    if (def.link) def.link(p, changed);
    // show linked values (e.g. tube inner Ø after changing the wall)
    panel.querySelectorAll('[data-k]').forEach((el) => { if (el.dataset.k !== changed || document.activeElement !== el) show(el); });
    showRows();
    if (!undoPushed) { ctx.pushUndo(); undoPushed = true; }
    applyShape();
  };
  panel.querySelectorAll('[data-k]').forEach((el) => {
    el.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => apply(el.dataset.k), 120); });
    el.addEventListener('change', () => { clearTimeout(timer); apply(el.dataset.k); show(el); });
    el.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') el.blur(); });
  });
  panel.querySelector('#spReset').onclick = () => {
    const { part } = p;
    Object.assign(p, def.defaults);
    if (part) p.part = part;
    panel.querySelectorAll('[data-k]').forEach(show);
    showRows();
    if (!undoPushed) { ctx.pushUndo(); undoPushed = true; }
    applyShape();
  };
  panel.querySelector('#spDone').onclick = () => ctx.setTool(null);
  setTimeout(() => { const first = panel.querySelector('input[type="number"][data-k]'); if (first) { first.focus(); first.select(); } }, 0);
}

// swap in the rebuilt geometry; keep the object's centre, and keep it on the plate if it was
function rebuild(m, kind, p, refresh = true) {
  const box = ctx.worldBox([m]);
  const wasOnPlate = box.min.z < 0.01; // on the plate (or sunk into it): keep it sitting on the plate
  const old = m.geometry;
  const g = makeShape(kind, p);
  ctx.prepGeometry(g); // centre on its bounding box + BVH, like every object
  // an object that came from a Bambu project must not look unchanged after this
  if (old.userData && old.userData.bbl) g.userData.bbl = { ...old.userData.bbl, changed: true };
  const drilled = rebored(m, old, g); // holes keep their size on the new shape
  m.geometry = g;
  m.matrixAutoUpdate = true;
  m.scale.set(1, 1, 1);
  m.updateMatrixWorld(true);
  if (wasOnPlate) ctx.dropToPlate([m]);
  else { const b = ctx.worldBox([m]); if (b.min.z < 0) { m.position.z -= b.min.z; m.updateMatrixWorld(true); } }
  if (drilled) redrill(m);
  if (refresh) ctx.refreshAll();
}
