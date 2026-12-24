// Modify › Bore hole: click a face to drill a round hole into it (cable / wire holes and the like).
import * as THREE from 'three';

let ctx = null;
const opts = { diameter: 6, depth: 'wall', custom: 10, height: '' };
const ghost = new THREE.Mesh(
  new THREE.CylinderGeometry(0.5, 0.5, 1, 48),
  new THREE.MeshBasicMaterial({ color: 0x22c55e, transparent: true, opacity: 0.55, depthTest: false }),
);
ghost.renderOrder = 8; ghost.visible = false;

export function initBore(context) { ctx = context; ctx.scene.add(ghost); }
export const boreGhost = () => ghost;
export function hideBore() { if (ghost.visible) { ghost.visible = false; ctx.requestRender(); } }

export function openBore() {
  if (ctx.state.tool === 'bore') { ctx.setTool(null); return; }
  if (!ctx.state.objects.length) { ctx.toast('Add an object first', true); return; }
  ctx.setTool('bore');
  const panel = ctx.panel;
  panel.innerHTML = `<h3>Bore hole</h3>
    <label>Hole diameter (mm)</label><input type="number" id="brD" min="0.5" step="0.5" value="${opts.diameter}">
    <label>Depth</label>
    <select id="brDepth" class="br-select">
      <option value="wall">Through one wall</option>
      <option value="all">All the way through</option>
      <option value="custom">Set depth</option>
    </select>
    <div id="brCustomRow"><label>Depth (mm)</label><input type="number" id="brC" min="0.5" step="0.5" value="${opts.custom}"></div>
    <label>Height from plate (mm, for side holes)</label><input type="number" id="brH" step="0.5" placeholder="where you click" value="${opts.height}">
    <div class="note" id="brAt">Point at a face, then click to drill.</div>
    <div class="row"><button class="btn primary" id="brDone">Done</button></div>
    <div class="note">Snaps to the middle of the face (hold Alt to place freely). Ctrl+Z undoes a hole.</div>`;
  const $ = (s) => panel.querySelector(s);
  $('#brDepth').value = opts.depth;
  const rows = () => { $('#brCustomRow').style.display = opts.depth === 'custom' ? '' : 'none'; };
  rows();
  const read = () => {
    const d = parseFloat($('#brD').value), c = parseFloat($('#brC').value);
    if (d >= 0.5) opts.diameter = d;
    if (c >= 0.5) opts.custom = c;
    opts.depth = $('#brDepth').value;
    opts.height = $('#brH').value.trim();
    rows();
  };
  panel.querySelectorAll('input, select').forEach((el) => {
    el.addEventListener('input', read); el.addEventListener('change', read);
    el.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') el.blur(); if (e.key === 'Escape') ctx.setTool(null); });
  });
  $('#brDone').onclick = () => ctx.setTool(null);
}

// where the hole starts and which way it goes, for a clicked face
function aim(hit) {
  const m = hit.object;
  const n = hit.face.normal.clone().applyNormalMatrix(new THREE.Matrix3().getNormalMatrix(m.matrixWorld)).normalize();
  const side = Math.abs(n.z) < 0.35;
  if (side) { n.z = 0; n.normalize(); } // side holes go in level
  const p = hit.point.clone();
  const c = new THREE.Vector3(); ctx.worldBox([m]).getCenter(c);
  // u runs sideways along the face, v up it: snap to the middle in each
  const u = side ? new THREE.Vector3(-n.y, n.x, 0) : new THREE.Vector3(1, 0, 0);
  const v = new THREE.Vector3().crossVectors(n, u).normalize();
  if (ctx.snapping()) {
    const reach = ctx.snapReach();
    for (const axis of [u, v]) {
      const off = p.clone().sub(c).dot(axis);
      if (Math.abs(off) <= reach) p.addScaledVector(axis, -off);
    }
  }
  const h = parseFloat(opts.height);
  if (side && Number.isFinite(h)) p.z = h;
  return { m, p, n, side, across: p.clone().sub(c).dot(u) };
}

// ---------- holes are remembered, so resizing keeps their diameter ----------
// For every drilled geometry: the undrilled shape (`base`, same local frame, never scaled) and the holes
// in it. Resizing changes the base, moves the holes along with it, and drills them again at the same size.
const records = new WeakMap(); // geometry -> { base, holes: [{ p, n, d, depth, custom }], pending }
export const boreRecord = (g) => records.get(g);
export const setBoreRecord = (g, record) => records.set(g, record);
export function copyBore(from, to) { const r = records.get(from); if (r) records.set(to, r); }

// distances (mm, along dir) at which the line meets the geometry's surface
function surfaces(g, p, dir) {
  if (!g.boundsTree) g.computeBoundsTree();
  const ray = new THREE.Ray(p.clone().addScaledVector(dir, -0.01), dir.clone());
  return g.boundsTree.raycast(ray, THREE.DoubleSide)
    .map((i) => i.point.clone().sub(p).dot(dir))
    .filter((t) => t > 0.05).sort((a, b) => a - b);
}

// the cylinder to cut, in the geometry's own frame: from a little outside the face to past the depth
function cylinder(g, hole) {
  const r = hole.d / 2;
  const hits = surfaces(g, hole.p, hole.n);
  let depth = hole.custom, past = 0;
  if (hole.depth !== 'custom') {
    depth = (hole.depth === 'wall' ? hits[0] : hits[hits.length - 1]) ?? hole.custom;
    past = 0.5 + r * 0.3; // clears a curved inner wall
  }
  const out = 0.5 + r * 0.5;
  const len = out + depth + past;
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), hole.n);
  return { len, depth, q, mid: hole.p.clone().addScaledVector(hole.n, len / 2 - out) };
}

// a plain copy of a geometry (positions, normals, triangles), optionally transformed
function copyOf(g, matrix) {
  const c = new THREE.BufferGeometry();
  c.setAttribute('position', g.attributes.position.clone());
  if (g.attributes.normal) c.setAttribute('normal', g.attributes.normal.clone());
  if (g.index) c.setIndex(g.index.clone());
  if (matrix) {
    c.applyMatrix4(matrix);
    if (matrix.determinant() < 0) ctx.flipWinding(c);
    c.computeVertexNormals();
  }
  c.computeBoundingBox(); c.computeBoundingSphere(); c.computeBoundsTree();
  return c;
}
// put a hole back on the surface after the shape under it changed
function onSurface(base, hole) {
  const from = hole.p.clone().addScaledVector(hole.n, -1000);
  const hits = surfaces(base, from, hole.n);
  if (!hits.length) return;
  const t = hits.reduce((best, v) => (Math.abs(v - 1000) < Math.abs(best - 1000) ? v : best));
  hole.p.copy(from).addScaledVector(hole.n, t);
}

// the hole under the pointer (world), expressed for one object
function holeFor(a) {
  const m = a.m;
  const toLocal = new THREE.Matrix4().compose(m.position, m.quaternion, new THREE.Vector3(1, 1, 1)).invert();
  return {
    p: a.p.clone().applyMatrix4(toLocal),
    n: a.n.clone().negate().applyQuaternion(m.quaternion.clone().invert()).normalize(),
    d: opts.diameter, depth: opts.depth, custom: opts.custom,
  };
}
const scaleMatrix = (s) => new THREE.Matrix4().makeScale(s.x, s.y, s.z);

export function boreHover(hit) {
  if (!hit) { hideBore(); return; }
  const a = aim(hit), m = a.m;
  const g = m.scale.distanceTo(new THREE.Vector3(1, 1, 1)) < 1e-6 ? m.geometry : copyOf(m.geometry, scaleMatrix(m.scale));
  const c = cylinder(g, holeFor(a));
  ghost.position.copy(c.mid).applyQuaternion(m.quaternion).add(m.position);
  ghost.quaternion.copy(m.quaternion).multiply(c.q);
  ghost.scale.set(opts.diameter, c.len, opts.diameter);
  ghost.visible = true;
  const at = ctx.panel.querySelector('#brAt');
  if (at) at.textContent = a.side ? `Height ${a.p.z.toFixed(1)} mm · ${Math.abs(a.across) < 0.05 ? 'centred' : Math.abs(a.across).toFixed(1) + ' mm off centre'} · ${c.depth.toFixed(1)} mm deep` : `${c.depth.toFixed(1)} mm deep`;
  ctx.requestRender();
}

// drill all remembered holes into the base; runs again if the object changed while it was working
const running = new Map();
export function redrill(m) {
  if (running.has(m)) return running.get(m);
  if (!records.get(m.geometry)?.pending) return Promise.resolve();
  const work = (async () => {
    while (records.get(m.geometry)?.pending) {
      const g0 = m.geometry, rec = records.get(g0);
      const base = copyOf(rec.base);
      const items = [{
        position: new Float32Array(base.attributes.position.array),
        normal: base.attributes.normal ? new Float32Array(base.attributes.normal.array) : null,
        index: base.index ? new Uint32Array(base.index.array) : null,
        matrix: new THREE.Matrix4().toArray(),
      }];
      for (const hole of rec.holes) {
        const c = cylinder(base, hole);
        const tool = new THREE.CylinderGeometry(hole.d / 2, hole.d / 2, c.len, Math.max(32, Math.min(96, Math.round(hole.d * 8))));
        items.push({
          position: new Float32Array(tool.attributes.position.array), normal: new Float32Array(tool.attributes.normal.array),
          index: new Uint32Array(tool.index.array), matrix: new THREE.Matrix4().compose(c.mid, c.q, new THREE.Vector3(1, 1, 1)).toArray(),
        });
      }
      const [r] = await ctx.job('csg', { op: 'subtract', items, final: true }, ctx.itemTransfers(items));
      if (m.geometry !== g0) continue; // resized again meanwhile
      if (!r || !r.position.length) throw new Error('That hole would remove the whole object.');
      const g = ctx.geometryFromArrays(r);
      // the result is re-centred: move the object, the base and the holes to match
      const centre = g.userData.center || new THREE.Vector3();
      g.userData = { ...g0.userData, center: centre };
      records.set(g, {
        base: copyOf(rec.base, new THREE.Matrix4().makeTranslation(-centre.x, -centre.y, -centre.z)),
        holes: rec.holes.map((h) => ({ ...h, p: h.p.clone().sub(centre) })), pending: false,
      });
      m.geometry = g;
      m.position.add(centre.clone().multiply(m.scale).applyQuaternion(m.quaternion));
      m.updateMatrixWorld(true);
    }
  })().catch((e) => ctx.toast(e.message, true)).finally(() => { running.delete(m); ctx.refreshAll(); });
  running.set(m, work);
  return work;
}

// Shape settings built a new shape for a drilled object: carry its holes over (same size, same
// relative place) and drill them again.
export function rebored(m, oldGeometry, newGeometry) {
  const rec = records.get(oldGeometry);
  if (!rec) return false;
  const a = rec.base.boundingBox, b = copyOf(newGeometry);
  const ca = a.getCenter(new THREE.Vector3()), cb = b.boundingBox.getCenter(new THREE.Vector3());
  const k = b.boundingBox.getSize(new THREE.Vector3()).divide(a.getSize(new THREE.Vector3()));
  const holes = rec.holes.map((h) => {
    const hole = { ...h, p: h.p.clone().sub(ca).multiply(k).add(cb), n: h.n.clone().divide(k).normalize() };
    onSurface(b, hole);
    return hole;
  });
  records.set(newGeometry, { base: b, holes, pending: true });
  return true;
}

// A drilled object is being scaled or mirrored (from -> to, its world matrices): bake that into the
// undrilled shape instead of the object, so the holes can be cut again at their own size.
export function resizeBored(m, from, to) {
  const rec = records.get(m.geometry);
  if (!rec || ctx.inlaysOf(m).length) return false;
  const change = from.clone().invert().multiply(to);
  const x = new THREE.Vector3(), y = new THREE.Vector3(), z = new THREE.Vector3();
  change.extractBasis(x, y, z);
  const rigid = [x, y, z].every((v) => Math.abs(v.length() - 1) < 1e-5) && Math.abs(x.dot(y)) + Math.abs(y.dot(z)) + Math.abs(z.dot(x)) < 1e-5 && change.determinant() > 0;
  if (rigid) return false; // just moved or turned
  const pos = new THREE.Vector3(), quat = new THREE.Quaternion(), s0 = new THREE.Vector3();
  from.decompose(pos, quat, s0);
  const A = scaleMatrix(s0).multiply(new THREE.Matrix4().makeBasis(x, y, z));
  const nm = new THREE.Matrix3().getNormalMatrix(A);
  const base = copyOf(rec.base, A);
  const holes = rec.holes.map((h) => {
    const hole = { ...h, p: h.p.clone().applyMatrix4(A), n: h.n.clone().applyMatrix3(nm).normalize() };
    onSurface(base, hole);
    return hole;
  });
  const g = copyOf(base);
  g.userData = { ...m.geometry.userData };
  if (g.userData.params) g.userData.params = ctx.scaleParams(g.userData.params, new THREE.Vector3(x.length(), y.length(), z.length()));
  if (g.userData.bbl) g.userData.bbl = { ...g.userData.bbl, changed: true };
  records.set(g, { base, holes, pending: true });
  m.geometry = g;
  m.position.setFromMatrixPosition(to); m.quaternion.copy(quat); m.scale.set(1, 1, 1);
  m.updateMatrixWorld(true);
  redrill(m);
  return true;
}

export async function boreClick(hit) {
  const a = aim(hit), m = a.m;
  if (ctx.inlaysOf(m).length) { ctx.toast('Remove the bottom inlays first (Edit › Bottom inlay), then drill, and add them again', true); return; }
  if (running.has(m)) return;
  const old = records.get(m.geometry);
  const unit = m.scale.distanceTo(new THREE.Vector3(1, 1, 1)) < 1e-6;
  const hole = holeFor(a);
  const base = old ? old.base : copyOf(m.geometry, unit ? null : scaleMatrix(m.scale));
  const g = copyOf(unit ? m.geometry : base);
  g.userData = { ...m.geometry.userData };
  if (!unit && g.userData.params) g.userData.params = ctx.scaleParams(g.userData.params, m.scale);
  if (g.userData.bbl) g.userData.bbl = { ...g.userData.bbl, changed: true };
  records.set(g, { base, holes: [...(old ? old.holes : []), hole], pending: true });
  hideBore();
  await ctx.busy('Drilling', async () => {
    ctx.pushUndo();
    ctx.plain(m); // a cut mesh has no texture or paint any more
    m.geometry = g;
    m.scale.set(1, 1, 1);
    m.updateMatrixWorld(true);
    await redrill(m);
    ctx.setSelection([m]);
    ctx.toast('Hole drilled');
  });
}
