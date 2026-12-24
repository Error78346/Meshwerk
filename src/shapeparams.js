// Shape settings: edit a primitive by its real dimensions (tube wall, inner/outer Ø, torus ring, …)
// instead of only scaling it. The shape is rebuilt in place; object scaling is folded into the numbers.
import * as THREE from 'three';
import { SHAPES, makeShape } from './shapes.js';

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
    ${def.fields.map(([key, label, , min, type]) => (type === 'bool'
      ? `<label class="rb-check"><input type="checkbox" data-k="${key}" ${p[key] ? 'checked' : ''}> ${label}</label>`
      : `<div data-row="${key}"><label>${label}${type === 'int' ? '' : ' (mm)'}</label>
      <input type="number" data-k="${key}" min="${min ?? (type === 'int' ? 3 : 0.1)}" step="${type === 'int' ? 1 : key === 'clearance' ? 0.05 : 0.5}" value="${round(p[key])}"></div>`)).join('')}
    </div>
    ${nonUniform ? '<div class="note" style="color:#f5c26b">This shape was stretched unevenly; round sizes use the average.</div>' : ''}
    <div class="row"><button class="btn" id="spReset">Defaults</button><button class="btn primary" id="spDone">Done</button></div>
    <div class="note">Changes apply as you type and stay where the shape is. Ctrl+Z undoes them in one step.</div>`;

  let undoPushed = false;
  let timer = 0;
  const show = (el) => { if (el.type === 'checkbox') el.checked = !!p[el.dataset.k]; else el.value = round(p[el.dataset.k]); };
  const showLidRows = () => (def.lidOnly || []).forEach((k) => { panel.querySelector(`[data-row="${k}"]`).style.display = p.lid ? '' : 'none'; });
  showLidRows();
  const apply = (changed) => {
    const vals = {};
    panel.querySelectorAll('input[data-k]').forEach((el) => { vals[el.dataset.k] = el.type === 'checkbox' ? el.checked : parseFloat(el.value); });
    for (const [key, , , min, type] of def.fields) {
      let v = vals[key];
      if (type === 'bool') { p[key] = v; continue; }
      if (!(v >= (min ?? 0.1))) v = p[key];
      if (type === 'int') v = Math.round(v);
      p[key] = v;
    }
    if (def.link) def.link(p, changed);
    // show linked values (e.g. tube inner Ø after changing the wall)
    panel.querySelectorAll('input[data-k]').forEach((el) => { if (el.dataset.k !== changed || document.activeElement !== el) show(el); });
    showLidRows();
    if (!undoPushed) { ctx.pushUndo(); undoPushed = true; }
    rebuild(m, kind, p);
  };
  panel.querySelectorAll('input[data-k]').forEach((el) => {
    el.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => apply(el.dataset.k), 120); });
    el.addEventListener('change', () => { clearTimeout(timer); apply(el.dataset.k); show(el); });
    el.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') el.blur(); });
  });
  panel.querySelector('#spReset').onclick = () => {
    Object.assign(p, def.defaults);
    panel.querySelectorAll('input[data-k]').forEach(show);
    showLidRows();
    if (!undoPushed) { ctx.pushUndo(); undoPushed = true; }
    rebuild(m, kind, p);
  };
  panel.querySelector('#spDone').onclick = () => ctx.setTool(null);
  setTimeout(() => { const first = panel.querySelector('input[type="number"][data-k]'); if (first) { first.focus(); first.select(); } }, 0);
}

// swap in the rebuilt geometry; keep the object's centre, and keep it on the plate if it was
function rebuild(m, kind, p) {
  const box = ctx.worldBox([m]);
  const wasOnPlate = box.min.z < 0.01; // on the plate (or sunk into it): keep it sitting on the plate
  const old = m.geometry;
  // shapes with something beside them (a box's lid): keep the main part where it is
  const off = SHAPES[kind].offset;
  if (off) {
    const { kind: _k, ...was } = old.userData.params;
    const shift = off(p) - off(was) * m.scale.x;
    if (shift) m.position.add(new THREE.Vector3(shift, 0, 0).applyQuaternion(m.quaternion));
  }
  const g = makeShape(kind, p);
  ctx.prepGeometry(g); // centre on its bounding box + BVH, like every object
  // an object that came from a Bambu project must not look unchanged after this
  if (old.userData && old.userData.bbl) g.userData.bbl = { ...old.userData.bbl, changed: true };
  m.geometry = g;
  m.scale.set(1, 1, 1);
  m.updateMatrixWorld(true);
  if (wasOnPlate) ctx.dropToPlate([m]);
  else { const b = ctx.worldBox([m]); if (b.min.z < 0) { m.position.z -= b.min.z; m.updateMatrixWorld(true); } }
  ctx.refreshAll();
}
