// Sculpt tab: pull, push, smooth, inflate, flatten, pinch and grab. The mesh gets finer under the brush
// as you work, so a plain cube can be sculpted. Everything is in mm, in the object's baked position.
import * as THREE from 'three';

let ctx = null;
let ring = null;
let stroke = null;
export const brush = { kind: 'pull', radius: 8, strength: 0.5, mirror: false };
export const BRUSHES = { pull: 'Pull', push: 'Push', grab: 'Grab', smooth: 'Smooth', inflate: 'Inflate', flatten: 'Flatten', pinch: 'Pinch' };
const MAX_TRIS = 600000;

export function initSculpt(context) {
  ctx = context;
  const pts = Array.from({ length: 65 }, (_, i) => new THREE.Vector3(Math.cos(i / 64 * Math.PI * 2), Math.sin(i / 64 * Math.PI * 2), 0));
  ring = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: 0x0a7d33, depthTest: false, transparent: true }));
  ring.renderOrder = 20; ring.visible = false;
  ctx.scene.add(ring);
}
export const sculptRing = () => ring;
export function hideSculpt() { if (ring) ring.visible = false; stroke = null; }

function showRing(p, n) {
  ring.position.copy(p);
  ring.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
  ring.scale.setScalar(brush.radius);
  ring.visible = true;
  ctx.requestRender();
}
export function sculptHover(hit) {
  if (!hit) { ring.visible = false; ctx.requestRender(); return; }
  showRing(hit.point, hit.face.normal.clone().applyNormalMatrix(new THREE.Matrix3().getNormalMatrix(hit.object.matrixWorld)));
}

// ---------- mesh with shared corners ----------
function weld(mesh) {
  const g = mesh.geometry;
  const P = g.attributes.position, I = g.index;
  const M = mesh.matrixWorld, flip = M.determinant() < 0;
  const map = new Map(), pos = [], idx = [], remap = new Int32Array(P.count);
  const v = new THREE.Vector3();
  for (let i = 0; i < P.count; i++) {
    v.fromBufferAttribute(P, i).applyMatrix4(M);
    const key = `${Math.round(v.x * 1e4)},${Math.round(v.y * 1e4)},${Math.round(v.z * 1e4)}`;
    let id = map.get(key);
    if (id === undefined) { id = pos.length / 3; map.set(key, id); pos.push(v.x, v.y, v.z); }
    remap[i] = id;
  }
  const n = I ? I.count : P.count;
  for (let i = 0; i < n; i += 3) {
    const a = remap[I ? I.getX(i) : i], b = remap[I ? I.getX(i + 1) : i + 1], c = remap[I ? I.getX(i + 2) : i + 2];
    if (a === b || b === c || a === c) continue;
    if (flip) idx.push(a, c, b); else idx.push(a, b, c);
  }
  return { pos, idx };
}

// splits every edge near the brush that is longer than the target; neighbours are split to match (no cracks)
function refine(s, centres) {
  const { pos } = s;
  const target = Math.max(brush.radius / 5, 0.3), reach = brush.radius * 1.25;
  for (let pass = 0; pass < 8; pass++) {
    const idx = s.idx;
    if (idx.length / 3 > MAX_TRIS) return;
    const mid = new Map();
    const key = (a, b) => (a < b ? a * 4194304 + b : b * 4194304 + a);
    const mark = (a, b) => {
      const k = key(a, b);
      if (mid.has(k)) return;
      const ax = pos[a * 3], ay = pos[a * 3 + 1], az = pos[a * 3 + 2];
      const dx = pos[b * 3] - ax, dy = pos[b * 3 + 1] - ay, dz = pos[b * 3 + 2] - az;
      const len2 = dx * dx + dy * dy + dz * dz;
      if (len2 <= target * target) return;
      // closest point of the edge to a brush centre
      for (const c of centres) {
        const t = Math.max(0, Math.min(1, ((c.x - ax) * dx + (c.y - ay) * dy + (c.z - az) * dz) / len2));
        const x = ax + dx * t - c.x, y = ay + dy * t - c.y, z = az + dz * t - c.z;
        if (x * x + y * y + z * z < reach * reach) { mid.set(k, pos.length / 3); pos.push(ax + dx / 2, ay + dy / 2, az + dz / 2); return; }
      }
    };
    for (let i = 0; i < idx.length; i += 3) { mark(idx[i], idx[i + 1]); mark(idx[i + 1], idx[i + 2]); mark(idx[i + 2], idx[i]); }
    if (!mid.size) return;
    const next = [];
    const len = (a, b) => (pos[a * 3] - pos[b * 3]) ** 2 + (pos[a * 3 + 1] - pos[b * 3 + 1]) ** 2 + (pos[a * 3 + 2] - pos[b * 3 + 2]) ** 2;
    for (let i = 0; i < idx.length; i += 3) {
      const v = [idx[i], idx[i + 1], idx[i + 2]];
      const m = [mid.get(key(v[0], v[1])), mid.get(key(v[1], v[2])), mid.get(key(v[2], v[0]))];
      const count = m.filter((x) => x !== undefined).length;
      if (!count) next.push(...v);
      else if (count === 3) next.push(v[0], m[0], m[2], m[0], v[1], m[1], m[2], m[1], v[2], m[0], m[1], m[2]);
      else {
        // turn the triangle so the split edges come first
        let r = 0;
        while (!(m[r] !== undefined && (count === 1 || m[(r + 1) % 3] !== undefined))) r++;
        const a = v[r], b = v[(r + 1) % 3], c = v[(r + 2) % 3], ab = m[r], bc = m[(r + 1) % 3];
        if (count === 1) next.push(a, ab, c, ab, b, c);
        else {
          next.push(ab, b, bc);
          if (len(a, bc) < len(ab, c)) next.push(a, ab, bc, a, bc, c); else next.push(a, ab, c, ab, bc, c);
        }
      }
    }
    s.idx = next;
  }
}

function normalsOf(s) {
  const { pos, idx } = s;
  const n = new Float32Array(pos.length);
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i] * 3, b = idx[i + 1] * 3, c = idx[i + 2] * 3;
    const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2];
    const vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
    for (const k of [a, b, c]) { n[k] += x; n[k + 1] += y; n[k + 2] += z; }
  }
  for (let i = 0; i < n.length; i += 3) { const l = Math.hypot(n[i], n[i + 1], n[i + 2]) || 1; n[i] /= l; n[i + 1] /= l; n[i + 2] /= l; }
  return n;
}

function inside(s, c) {
  const { pos } = s, R = brush.radius, out = [];
  for (let i = 0; i < pos.length / 3; i++) {
    const dx = pos[i * 3] - c.x, dy = pos[i * 3 + 1] - c.y, dz = pos[i * 3 + 2] - c.z;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 < R * R) out.push([i, (1 - d2 / (R * R)) ** 2]);
  }
  return out;
}

function dab(s, c, invert) {
  const { pos } = s;
  const list = inside(s, c);
  if (!list.length) return;
  const N = normalsOf(s), R = brush.radius, str = brush.strength;
  let nx = 0, ny = 0, nz = 0, px = 0, py = 0, pz = 0, w = 0;
  for (const [i, f] of list) {
    nx += N[i * 3] * f; ny += N[i * 3 + 1] * f; nz += N[i * 3 + 2] * f;
    px += pos[i * 3] * f; py += pos[i * 3 + 1] * f; pz += pos[i * 3 + 2] * f; w += f;
  }
  const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l; px /= w || 1; py /= w || 1; pz /= w || 1;
  const sign = (brush.kind === 'push') !== invert ? -1 : 1;
  const step = R * 0.07 * str * sign;
  if (brush.kind === 'pull' || brush.kind === 'push') for (const [i, f] of list) { pos[i * 3] += nx * step * f; pos[i * 3 + 1] += ny * step * f; pos[i * 3 + 2] += nz * step * f; }
  else if (brush.kind === 'inflate') for (const [i, f] of list) { pos[i * 3] += N[i * 3] * step * f; pos[i * 3 + 1] += N[i * 3 + 1] * step * f; pos[i * 3 + 2] += N[i * 3 + 2] * step * f; }
  else if (brush.kind === 'flatten') for (const [i, f] of list) {
    const d = ((pos[i * 3] - px) * nx + (pos[i * 3 + 1] - py) * ny + (pos[i * 3 + 2] - pz) * nz) * f * str * 0.6;
    pos[i * 3] -= nx * d; pos[i * 3 + 1] -= ny * d; pos[i * 3 + 2] -= nz * d;
  } else if (brush.kind === 'pinch') for (const [i, f] of list) {
    const dx = c.x - pos[i * 3], dy = c.y - pos[i * 3 + 1], dz = c.z - pos[i * 3 + 2];
    const up = dx * nx + dy * ny + dz * nz, k = f * str * 0.15;
    pos[i * 3] += (dx - nx * up) * k; pos[i * 3 + 1] += (dy - ny * up) * k; pos[i * 3 + 2] += (dz - nz * up) * k;
  } else if (brush.kind === 'smooth') {
    const near = new Map(list.map(([i, f]) => [i, { f, x: 0, y: 0, z: 0, n: 0 }]));
    const idx = s.idx;
    for (let t = 0; t < idx.length; t += 3) for (let k = 0; k < 3; k++) {
      const a = near.get(idx[t + k]);
      if (!a) continue;
      for (const o of [idx[t + (k + 1) % 3], idx[t + (k + 2) % 3]]) { a.x += pos[o * 3]; a.y += pos[o * 3 + 1]; a.z += pos[o * 3 + 2]; a.n++; }
    }
    for (const [i, a] of near) {
      if (!a.n) continue;
      const k = Math.min(1, a.f * str * 1.5);
      pos[i * 3] += (a.x / a.n - pos[i * 3]) * k; pos[i * 3 + 1] += (a.y / a.n - pos[i * 3 + 1]) * k; pos[i * 3 + 2] += (a.z / a.n - pos[i * 3 + 2]) * k;
    }
  }
}

// puts the working arrays on screen
function show(s) {
  const m = s.mesh, c = s.centre;
  const local = new Float32Array(s.pos.length);
  for (let i = 0; i < local.length; i += 3) { local[i] = s.pos[i] - c.x; local[i + 1] = s.pos[i + 1] - c.y; local[i + 2] = s.pos[i + 2] - c.z; }
  const g = m.geometry;
  if (!g.attributes.position || g.attributes.position.count * 3 !== local.length || g.index.count !== s.idx.length) {
    const next = new THREE.BufferGeometry();
    next.userData = g.userData;
    next.setAttribute('position', new THREE.BufferAttribute(local, 3));
    next.setIndex(new THREE.BufferAttribute(new Uint32Array(s.idx), 1));
    if (s.own) g.dispose();
    m.geometry = next; s.own = true;
  } else { g.attributes.position.array.set(local); g.attributes.position.needsUpdate = true; }
  m.geometry.computeVertexNormals();
  m.geometry.boundingBox = null; m.geometry.boundingSphere = null;
  ctx.requestRender();
}

function rayHit(s, ray) {
  const { pos, idx } = s;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), p = new THREE.Vector3();
  let best = Infinity, out = null;
  for (let i = 0; i < idx.length; i += 3) {
    a.fromArray(pos, idx[i] * 3); b.fromArray(pos, idx[i + 1] * 3); c.fromArray(pos, idx[i + 2] * 3);
    if (!ray.intersectTriangle(a, b, c, true, p)) continue;
    const d = p.distanceToSquared(ray.origin);
    if (d < best) { best = d; out = { p: p.clone(), n: new THREE.Triangle(a, b, c).getNormal(new THREE.Vector3()) }; }
  }
  return out;
}

export function sculptDown(ev, hit) {
  const mesh = hit.object;
  if (ctx.inlaysOf(mesh).length) { ctx.toast('Remove the bottom inlays first, then sculpt', true); return false; }
  ctx.pushUndo();
  const { pos, idx } = weld(mesh);
  const box = ctx.worldBox([mesh]);
  const centre = box.getCenter(new THREE.Vector3());
  // the object becomes a free-form mesh: its old shape settings and drilled-hole record no longer apply
  const old = mesh.geometry;
  const plain = ctx.freeForm(mesh);
  const userData = { sculpt: true };
  if (old.userData.bbl) {
    const toLocal = new THREE.Matrix4().makeTranslation(-centre.x, -centre.y, -centre.z).multiply(mesh.matrixWorld);
    userData.bbl = { item: old.userData.bbl.item, A: toLocal.multiply(old.userData.bbl.A), changed: true };
  }
  mesh.position.copy(centre); mesh.quaternion.identity(); mesh.scale.set(1, 1, 1); mesh.updateMatrixWorld(true);
  const empty = new THREE.BufferGeometry(); empty.userData = userData;
  mesh.geometry = empty;
  stroke = { mesh, pos, idx, centre, own: false, last: null, invert: ev.ctrlKey, grab: null, plain };
  const n = hit.face.normal.clone();
  if (brush.kind === 'grab') {
    const centres = mirrored(stroke, hit.point);
    refine(stroke, centres);
    stroke.grab = { at: hit.point.clone(), lists: centres.map((c) => inside(stroke, c)), start: stroke.pos.slice(), plane: new THREE.Plane().setFromNormalAndCoplanarPoint(ctx.cam().getWorldDirection(new THREE.Vector3()), hit.point) };
    show(stroke);
  } else apply(hit.point);
  ctx.dress(mesh);
  showRing(hit.point, n.normalize());
  return true;
}

const mirrored = (s, p) => (brush.mirror ? [p, new THREE.Vector3(2 * s.centre.x - p.x, p.y, p.z)] : [p]);
function apply(p) {
  const s = stroke;
  const centres = mirrored(s, p);
  refine(s, centres);
  for (const c of centres) dab(s, c, s.invert);
  s.last = p.clone();
  show(s);
}

export function sculptMove(ev) {
  const s = stroke;
  if (!s) return;
  const ray = ctx.rayFrom(ev);
  if (s.grab) {
    const p = ray.intersectPlane(s.grab.plane, new THREE.Vector3());
    if (!p) return;
    const d = p.clone().sub(s.grab.at);
    s.pos.length = 0; for (let i = 0; i < s.grab.start.length; i++) s.pos.push(s.grab.start[i]);
    s.grab.lists.forEach((list, k) => {
      const dx = k ? -d.x : d.x;
      for (const [i, f] of list) { s.pos[i * 3] += dx * f; s.pos[i * 3 + 1] += d.y * f; s.pos[i * 3 + 2] += d.z * f; }
    });
    show(s);
    showRing(p, ring.getWorldDirection(new THREE.Vector3()));
    return;
  }
  const hit = rayHit(s, ray);
  if (!hit) return;
  showRing(hit.p, hit.n);
  // one dab per quarter brush of travel
  if (!s.last || s.last.distanceTo(hit.p) > brush.radius * 0.2) apply(hit.p);
}

export function sculptUp() {
  const s = stroke;
  if (!s) return;
  stroke = null;
  s.mesh.geometry.computeBoundingBox(); s.mesh.geometry.computeBoundingSphere(); s.mesh.geometry.computeBoundsTree();
  ctx.done(s.mesh);
}
