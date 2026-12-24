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

// distances (mm, along the hole) at which the line leaves or enters the object's surface
function surfaces(m, p, inward) {
  m.updateMatrixWorld(true);
  const inv = m.matrixWorld.clone().invert();
  const start = p.clone().addScaledVector(inward, -0.01);
  const ray = new THREE.Ray(start, inward.clone()).applyMatrix4(inv);
  return m.geometry.boundsTree.raycast(ray, THREE.DoubleSide)
    .map((i) => i.point.clone().applyMatrix4(m.matrixWorld).sub(p).dot(inward))
    .filter((t) => t > 0.05).sort((a, b) => a - b);
}

// the cylinder to cut: from a little outside the face to past the depth asked for
function cylinder(a) {
  const r = opts.diameter / 2;
  const inward = a.n.clone().negate();
  const hits = surfaces(a.m, a.p, inward);
  let depth = opts.custom, past = 0;
  if (opts.depth !== 'custom') {
    depth = (opts.depth === 'wall' ? hits[0] : hits[hits.length - 1]) ?? opts.custom;
    past = 0.5 + r * 0.3; // clears a curved inner wall
  }
  const out = 0.5 + r * 0.5;
  const len = out + depth + past;
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), inward);
  return { len, depth, q, mid: a.p.clone().addScaledVector(inward, len / 2 - out) };
}

export function boreHover(hit) {
  if (!hit) { hideBore(); return; }
  const a = aim(hit), c = cylinder(a);
  ghost.position.copy(c.mid); ghost.quaternion.copy(c.q); ghost.scale.set(opts.diameter, c.len, opts.diameter);
  ghost.visible = true;
  const at = ctx.panel.querySelector('#brAt');
  if (at) at.textContent = a.side ? `Height ${a.p.z.toFixed(1)} mm · ${Math.abs(a.across) < 0.05 ? 'centred' : Math.abs(a.across).toFixed(1) + ' mm off centre'} · ${c.depth.toFixed(1)} mm deep` : `${c.depth.toFixed(1)} mm deep`;
  ctx.requestRender();
}

export async function boreClick(hit) {
  const a = aim(hit), m = a.m;
  if (ctx.inlaysOf(m).length) { ctx.toast('Remove the bottom inlays first (Edit › Bottom inlay), then drill, and add them again', true); return; }
  const c = cylinder(a);
  const tool = new THREE.CylinderGeometry(opts.diameter / 2, opts.diameter / 2, c.len, Math.max(32, Math.min(96, Math.round(opts.diameter * 8))));
  const cutter = {
    position: new Float32Array(tool.attributes.position.array), normal: new Float32Array(tool.attributes.normal.array),
    index: new Uint32Array(tool.index.array), matrix: new THREE.Matrix4().compose(c.mid, c.q, new THREE.Vector3(1, 1, 1)).toArray(),
  };
  hideBore();
  await ctx.busy('Drilling', async () => {
    try {
      const items = [ctx.localItem(m), cutter];
      const [r] = await ctx.job('csg', { op: 'subtract', items, final: true }, ctx.itemTransfers(items));
      if (!r || !r.position.length) throw new Error('That hole would remove the whole object.');
      const hadSettings = !!m.geometry.userData.params;
      ctx.pushUndo();
      const made = ctx.createObject(ctx.geometryFromArrays(r), { name: m.name, color: m.userData.color, keepWorld: true });
      ctx.inherit(made, m);
      ctx.removeObjects([m]);
      ctx.addObjects([made], { place: false });
      ctx.toast(hadSettings ? `Hole drilled. ${made.name}’s shape settings no longer apply (Ctrl+Z brings them back)` : 'Hole drilled');
    } catch (e) { ctx.toast(e.message, true); }
  });
}
