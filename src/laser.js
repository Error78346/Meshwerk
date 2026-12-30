// A little something extra: hold the mouse on an object and it burns its way in.
import * as THREE from 'three';
import { ConvexGeometry } from 'three/addons/geometries/ConvexGeometry.js';
import { MAX_SPOTS } from './scorch.js';
import { dress } from './matter.js';

let ctx = null;
let fx = null;
let beam = null;   // { ev, held, cuts }
// a fine diode-laser spot: a narrow kerf with a wider blackened edge
const MAX_STEPS = 96;
const DEFAULTS = { watts: 10, color: '#2f6bff', power: 50, spot: 0.6, scorch: 100, mode: 'cut', air: false };
const COLOURS = [['#2f6bff', 'Blue diode'], ['#ff1a1a', 'Red'], ['#22e05a', 'Green'], ['#b23bff', 'Violet'], ['#ffd21a', 'Yellow']];
let set = { ...DEFAULTS };
let panel = null;
// what the settings mean for the burn
const WATTS = [1, 5, 10, 25, 100];
// how well each material takes up a visible beam and an infrared (1064 nm) one, before its colour
const TAKES = {
  plastic: [1, 0.35], wood: [1.3, 0.4], rubber: [1.1, 0.5], foam: [1.8, 0.8], stone: [0.45, 0.4],
  steel: [0.3, 0.9], iron: [0.35, 1], aluminium: [0.1, 0.5], copper: [0.5, 0.1], gold: [0.5, 0.08],
  glass: [0.03, 0.05], ice: [0.06, 0.6],
};
const radius = () => set.spot / 2;
// share of the beam this object soaks up: a coloured light is bounced back by its own colour
function absorbs(mesh) {
  const [vis, ir] = TAKES[mesh.userData.matter] || TAKES.plastic;
  if (set.color === 'ir') return ir; // infrared hardly cares what colour it is
  const beam = new THREE.Color(set.color), body = new THREE.Color(mesh.userData.color || '#cccccc');
  const sum = beam.r + beam.g + beam.b || 1;
  const bounced = (beam.r * body.r + beam.g * body.g + beam.b * body.b) / sum;
  return Math.min(1, vis * (1 - 0.9 * bounced));
}
const effect = (mesh) => set.watts * (set.power / 100) * absorbs(mesh); // watts that end up in the object
const bite = (e) => Math.min(2.5, 0.04 + Math.sqrt(e) * 0.2);           // mm deeper per shot
const charRadius = () => radius() + (set.scorch / 100) * 1.0 * (set.air ? 0.4 : 1) + 0.05;
const darkness = (e) => Math.min(1, 0.2 + e / 5) * (set.air ? 0.8 : 1);
const verdict = (e) => (e < 0.08 ? 'none' : e < 0.6 || set.mode !== 'cut' ? 'mark' : 'cut');

export function initLaser(context) {
  ctx = context;
  fx = new THREE.Group(); fx.visible = false;
  const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]),
    new THREE.LineBasicMaterial({ color: 0xff1a1a, depthTest: false, transparent: true }));
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const x = c.getContext('2d'); const g = x.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.3, 'rgba(255,255,255,0.85)'); g.addColorStop(1, 'rgba(255,255,255,0)');
  x.fillStyle = g; x.fillRect(0, 0, 64, 64);
  const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthTest: false, transparent: true, blending: THREE.AdditiveBlending }));
  line.frustumCulled = false; line.renderOrder = glow.renderOrder = 40;
  fx.add(line, glow);
  fx.userData = { line, glow };
  ctx.scene.add(fx);
  buildPanel();
  Promise.resolve(ctx.saved()).then((s) => { set = { ...DEFAULTS, ...(s || {}) }; showSettings(); });
}

function buildPanel() {
  panel = document.createElement('div');
  panel.id = 'laserpanel'; panel.className = 'floating hidden';
  const range = (key, label, min, max, step, unit) => `<label><span>${label}</span><input type="range" data-k="${key}" min="${min}" max="${max}" step="${step}"><b data-v="${key}" data-u="${unit}"></b></label>`;
  panel.innerHTML = `<div class="lp-watts">${WATTS.map((w) => `<button data-w="${w}">${w} W</button>`).join('')}</div>
    <div class="lp-colours">${COLOURS.map(([c, n]) => `<button data-c="${c}" title="${n}" style="background:${c}"></button>`).join('')}<button data-c="ir" class="lp-ir" title="Infrared, 1064 nm (invisible): good on metal">IR</button><input type="color" data-k="color" title="Any colour"></div>
    ${range('power', 'Power', 1, 100, 1, '%')}${range('spot', 'Spot size', 0.2, 3, 0.1, ' mm')}${range('scorch', 'Scorch', 0, 200, 5, '%')}
    <label><span>Mode</span><select data-k="mode"><option value="cut">Cut</option><option value="mark">Mark only</option></select></label>
    <label><span>Air assist</span><input type="checkbox" data-k="air"></label>
    <div class="lp-read" data-read>Point at something to see how it takes the beam.</div>
    <button class="btn" data-a="reset">Reset</button>`;
  panel.addEventListener('input', (e) => {
    const el = e.target, k = el.dataset.k;
    if (!k) return;
    set[k] = el.type === 'checkbox' ? el.checked : el.type === 'range' ? +el.value : el.value;
    changed();
  });
  panel.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.c) set.color = b.dataset.c; else if (b.dataset.w) set.watts = +b.dataset.w; else if (b.dataset.a === 'reset') set = { ...DEFAULTS }; else return;
    changed();
  });
  panel.addEventListener('pointerdown', (e) => e.stopPropagation());
  document.querySelector('#viewport').appendChild(panel);
}
function changed() { showSettings(); ctx.save({ ...set }); }
function showSettings() {
  for (const el of panel.querySelectorAll('[data-k]')) { if (el.type === 'checkbox') el.checked = set[el.dataset.k]; else if (el.type !== 'color' || set.color !== 'ir') el.value = set[el.dataset.k]; }
  for (const el of panel.querySelectorAll('[data-w]')) el.classList.toggle('on', +el.dataset.w === set.watts);
  for (const el of panel.querySelectorAll('[data-v]')) el.textContent = set[el.dataset.v] + el.dataset.u;
  for (const el of panel.querySelectorAll('[data-c]')) el.classList.toggle('on', el.dataset.c === set.color);
  // infrared can't be seen: only a faint guide line, and the white-hot spot where it lands
  const ir = set.color === 'ir';
  fx.userData.line.material.color.set(ir ? '#5a1010' : set.color);
  fx.userData.line.material.opacity = ir ? 0.25 : 1;
  fx.userData.glow.material.color.set(ir ? '#ffd9a0' : set.color);
}
function readout(mesh) {
  const el = panel && panel.querySelector('[data-read]');
  if (!el || !mesh) return;
  const e = effect(mesh), says = { none: 'bounces off or passes through', mark: 'marks it', cut: 'cuts it' }[verdict(e)];
  el.textContent = `Soaks up ${Math.round(absorbs(mesh) * 100)}% · ${e.toFixed(e < 10 ? 1 : 0)} W in · ${says}`;
}
export function laserPanel(on) { if (panel) panel.classList.toggle('hidden', !on); }
export const laserFx = () => fx;
export function hideLaser() { beam = null; if (fx) fx.visible = false; }

function aim(hit) {
  if (!hit) { fx.visible = false; ctx.requestRender(); return; }
  const cam = ctx.cam();
  // the beam comes from just below the view, like a pointer in your hand
  const from = new THREE.Vector3(0.45, -0.7, 0.3).unproject(cam);
  const P = fx.userData.line.geometry.attributes.position;
  P.setXYZ(0, from.x, from.y, from.z); P.setXYZ(1, hit.point.x, hit.point.y, hit.point.z); P.needsUpdate = true;
  readout(hit.object);
  fx.userData.glow.position.copy(hit.point);
  fx.userData.glow.scale.setScalar((0.8 + set.spot * 1.5 + Math.sqrt(set.watts * set.power) / 12) * (0.85 + Math.random() * 0.3));
  fx.visible = true;
  ctx.requestRender();
}

// In the editor the beam follows the mouse. The physics sim passes its own `sim`: where it points now
// (a ray), and what to tell it while something is being burnt.
export async function laserDown(ev, sim = null) {
  beam = { ev, sim, held: true, cuts: 0, cut: new Set() };
  const mine = beam;
  while (beam === mine && mine.held) {
    const at = sim ? { ray: sim.ray() } : { clientX: mine.ev.clientX, clientY: mine.ev.clientY };
    const hit = ctx.pick(at);
    aim(hit);
    const target = hit ? hit.object : mine.last && mine.last.mesh; // just slid off an edge: finish the line
    if (target) {
      if (ctx.inlaysOf(target).length) { ctx.toast('The inlay deflects it. Remove the inlay first', true); break; }
      try { await burn(at, hit, mine); } catch (e) { console.error(e); ctx.toast('That part will not burn (try Modify › Repair)', true); break; }
    }
    await new Promise((r) => setTimeout(r, 30));
  }
  if (beam === mine) { beam = null; fx.visible = false; ctx.requestRender(); }
  // cut right through? then they are separate objects now (part of the same undo step)
  for (const mesh of mine.cut) {
    if (sim && !sim.alive()) return;
    let pieces = [];
    try { pieces = (await ctx.separate(mesh, !!sim)) || []; } catch (e) { console.error(e); }
    if (sim && sim.alive()) sim.done(mesh, pieces);
  }
}
// between two places the beam has been, and how far apart they are (in screen pixels, or as good as)
function between(a, b, t) {
  if (a.ray) return { ray: new THREE.Ray(a.ray.origin.clone().lerp(b.ray.origin, t), a.ray.direction.clone().lerp(b.ray.direction, t).normalize()) };
  return { clientX: a.clientX + (b.clientX - a.clientX) * t, clientY: a.clientY + (b.clientY - a.clientY) * t };
}
const apart = (a, b) => a.ray ? a.ray.direction.angleTo(b.ray.direction) * 900 + a.ray.origin.distanceTo(b.ray.origin) * 8 : Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY);
// one undo step per hold (the physics sim has its own way back)
function step(mine, mesh) {
  if (mine.sim) mine.sim.touch(mesh); else if (!mine.cuts) ctx.pushUndo();
  mine.cuts++;
}
export function laserMove(ev) { if (beam) { beam.ev = ev; aim(ctx.pick(ev)); } else aim(ctx.pick(ev)); }
export function laserUp() { if (beam) { beam.held = false; beam = null; } if (fx) { fx.visible = false; ctx.requestRender(); } }

// Where the beam is working for a screen position. Once it has burnt right through, it sees past the
// object: it keeps working at the depth it was at, so the walls beside the gap burn away too.
function probe(p, mesh, depthAt) {
  const h = ctx.pick(p);
  const ray = ctx.rayFrom(p);
  if (h && h.object === mesh && h.point.distanceTo(ray.origin) < depthAt + 3) return { point: h.point.clone(), through: false };
  const q = ray.origin.clone().addScaledVector(ray.direction, depthAt);
  return new THREE.Box3().setFromObject(mesh).expandByScalar(radius()).containsPoint(q) ? { point: q, through: true } : null;
}

// The places to hit between the last shot and this one, so a moving beam leaves one unbroken line
function path(at, hit, mine) {
  const shots = [];
  const from = mine.last;
  const mesh = from ? from.mesh : hit && hit.object;
  if (!mesh) return { mesh, shots };
  // how deep it was working, measured again from where the beam starts now (you may have walked)
  let depthAt = !from ? 0 : from.end ? from.end.point.distanceTo(ctx.rayFrom(at).origin) : from.depthAt;
  if (from) {
    const px = apart(from.at, at);
    const n = Math.max(1, Math.min(MAX_STEPS, Math.ceil(px / 4)));
    for (let i = 1; i <= n; i++) {
      const p = between(from.at, at, i / n);
      const found = probe(p, mesh, depthAt);
      if (!found) continue;
      depthAt = found.point.distanceTo(ctx.rayFrom(p).origin);
      shots.push({ at: p, ...found });
    }
  } else {
    depthAt = hit.point.distanceTo(ctx.rayFrom(at).origin);
    shots.push({ at, point: hit.point.clone() });
  }
  // join on to the last shot. Off the object the position is still remembered, so the next stroke
  // back on to it starts right at the edge.
  if (from && from.end && shots.length) shots.unshift(from.end);
  mine.last = { mesh, at, depthAt, end: shots.length ? shots[shots.length - 1] : null };
  return { mesh, shots };
}

// one slot-shaped cutter from shot a to shot b, along the beam
function cutterFor(a, b, depth) {
  const points = [];
  for (const { at, point, through } of [a, b]) {
    // already through here: the beam reaches whatever is left underneath
    const reach = through ? depth + 8 : depth;
    const dir = ctx.rayFrom(at).direction;
    const side = new THREE.Vector3().crossVectors(dir, Math.abs(dir.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0)).normalize();
    const up = new THREE.Vector3().crossVectors(dir, side);
    const r = radius() * (0.98 + Math.random() * 0.04); // never exactly on a face of the last cut
    for (let i = 0; i < 10; i++) {
      const t = (i / 10) * Math.PI * 2;
      const rim = side.clone().multiplyScalar(Math.cos(t) * r).addScaledVector(up, Math.sin(t) * r);
      points.push(point.clone().add(rim).addScaledVector(dir, -1), point.clone().add(rim).addScaledVector(dir, reach));
    }
  }
  const cutter = new THREE.Mesh(new ConvexGeometry(points));
  cutter.updateMatrixWorld(true);
  return cutter;
}
// a few slots are enough to follow the line; the scorch marks use every point
function slots(shots, depth) {
  if (shots.length === 1) return [cutterFor(shots[0], shots[0], depth)];
  const out = [];
  for (let i = 0; i < shots.length - 1; i += 4) out.push(cutterFor(shots[i], shots[Math.min(i + 4, shots.length - 1)], depth));
  return out;
}

// blackens around each shot
function scorch(mesh, shots, e) {
  const size = mesh.getWorldScale(new THREE.Vector3());
  const r = charRadius() / ((Math.abs(size.x) + Math.abs(size.y) + Math.abs(size.z)) / 3 || 1);
  const dark = +darkness(e).toFixed(2);
  const spots = [...(mesh.userData.scorch || [])];
  for (const { point } of shots) {
    const p = mesh.worldToLocal(point.clone());
    // going over the same place again only darkens it if this pass is stronger
    const near = spots.length - 1 - spots.slice(-60).reverse().findIndex((s) => Math.hypot(s[0] - p.x, s[1] - p.y, s[2] - p.z) < r * 0.3);
    if (near < spots.length) {
      const s = spots[near];
      if ((s[4] ?? 1) < dark || s[3] < r * 0.85) spots[near] = [s[0], s[1], s[2], Math.max(s[3], +r.toFixed(3)), Math.max(s[4] ?? 1, dark)];
      continue;
    }
    spots.push([+p.x.toFixed(3), +p.y.toFixed(3), +p.z.toFixed(3), +(r * (0.85 + Math.random() * 0.3)).toFixed(3), dark]);
  }
  mesh.userData.scorch = spots.slice(-MAX_SPOTS);
  dress(mesh);
}

async function burn(at, hit, mine) {
  const { mesh, shots } = path(at, hit, mine);
  if (!shots.length || mesh.parent !== ctx.scene) return;
  mesh.updateMatrixWorld(true);
  const e = effect(mesh), does = verdict(e);
  if (does === 'none') return;
  if (does === 'mark') { // only a mark on the surface: the shape stays as it is
    step(mine, mesh);
    scorch(mesh, shots, e);
    ctx.requestRender();
    return;
  }
  const items = [ctx.localItem(mesh), ...slots(shots, bite(e)).map((c) => ctx.localItem(c))];
  const [r] = await ctx.job('csg', { op: 'subtract', items, final: true }, ctx.itemTransfers(items));
  if (mesh.parent !== ctx.scene || (mine.sim && !mine.sim.alive())) return;
  step(mine, mesh);
  mine.cut.add(mesh);
  scorch(mesh, shots, e);
  const g = ctx.geometryFromArrays(r);
  if (!g.attributes.position.count) {
    mine.cut.delete(mesh);
    if (mine.sim) mine.sim.gone(mesh); else { ctx.removeObjects([mesh]); ctx.done(); }
    return;
  }
  mesh.updateMatrixWorld(true);
  const inv = mesh.matrixWorld.clone().invert();
  // the worker hands the result back re-centred: put it where it was, or the object creeps with every shot
  const centre = g.userData.center;
  if (centre) g.translate(centre.x, centre.y, centre.z);
  g.applyMatrix4(inv);
  if (inv.determinant() < 0) ctx.flipWinding(g);
  const old = mesh.geometry;
  ctx.freeForm(mesh);
  g.userData = old.userData.bbl ? { bbl: { ...old.userData.bbl, changed: true } } : {};
  g.computeBoundingBox(); g.computeBoundingSphere(); g.computeBoundsTree();
  mesh.geometry = g;
  ctx.done(mesh);
}
