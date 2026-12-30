// A little something extra: hold the mouse on an object and it burns its way in.
import * as THREE from 'three';
import { MAX_SPOTS } from './scorch.js';
import { dress } from './matter.js';

let ctx = null;
let fx = null;
let beam = null;   // { ev, held, cuts }
// a fine diode-laser spot: a narrow kerf with a wider blackened edge
const STEP_PX = 3, MAX_CUTS = 10;
const DEFAULTS = { color: '#2f6bff', power: 50, spot: 0.6, scorch: 100, mode: 'cut', air: false };
const COLOURS = [['#2f6bff', 'Blue diode'], ['#ff1a1a', 'Red'], ['#22e05a', 'Green'], ['#b23bff', 'Violet'], ['#ffd21a', 'Yellow']];
let set = { ...DEFAULTS };
let panel = null;
// what the settings mean for the burn
const radius = () => set.spot / 2;
const bite = () => 0.08 + (set.power / 100) * 0.9;                    // mm deeper per shot
const charRadius = () => radius() + (set.scorch / 100) * 1.0 * (set.air ? 0.4 : 1) + 0.05;
const darkness = () => Math.min(1, 0.25 + set.power / 70) * (set.air ? 0.8 : 1);
const cuts = () => set.mode === 'cut' && set.power >= 10;              // very low power only marks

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
  panel.innerHTML = `<div class="lp-colours">${COLOURS.map(([c, n]) => `<button data-c="${c}" title="${n}" style="background:${c}"></button>`).join('')}<input type="color" data-k="color" title="Any colour"></div>
    ${range('power', 'Power', 1, 100, 1, '%')}${range('spot', 'Spot size', 0.2, 3, 0.1, ' mm')}${range('scorch', 'Scorch', 0, 200, 5, '%')}
    <label><span>Mode</span><select data-k="mode"><option value="cut">Cut</option><option value="mark">Mark only</option></select></label>
    <label><span>Air assist</span><input type="checkbox" data-k="air"></label>
    <button class="btn" data-a="reset">Reset</button>`;
  panel.addEventListener('input', (e) => {
    const el = e.target, k = el.dataset.k;
    if (!k) return;
    set[k] = el.type === 'checkbox' ? el.checked : el.type === 'range' ? +el.value : el.value;
    changed();
  });
  panel.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.c) set.color = b.dataset.c; else if (b.dataset.a === 'reset') set = { ...DEFAULTS }; else return;
    changed();
  });
  panel.addEventListener('pointerdown', (e) => e.stopPropagation());
  document.querySelector('#viewport').appendChild(panel);
}
function changed() { showSettings(); ctx.save({ ...set }); }
function showSettings() {
  for (const el of panel.querySelectorAll('[data-k]')) { if (el.type === 'checkbox') el.checked = set[el.dataset.k]; else el.value = set[el.dataset.k]; }
  for (const el of panel.querySelectorAll('[data-v]')) el.textContent = set[el.dataset.v] + el.dataset.u;
  for (const el of panel.querySelectorAll('[data-c]')) el.classList.toggle('on', el.dataset.c === set.color);
  fx.userData.line.material.color.set(set.color);
  fx.userData.glow.material.color.set(set.color);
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
  fx.userData.glow.position.copy(hit.point);
  fx.userData.glow.scale.setScalar((0.8 + set.spot * 1.5 + set.power / 60) * (0.85 + Math.random() * 0.3));
  fx.visible = true;
  ctx.requestRender();
}

export async function laserDown(ev) {
  beam = { ev, held: true, cuts: 0 };
  const mine = beam;
  while (beam === mine && mine.held) {
    const at = { clientX: mine.ev.clientX, clientY: mine.ev.clientY };
    const hit = ctx.pick(at);
    aim(hit);
    if (hit) {
      if (ctx.inlaysOf(hit.object).length) { ctx.toast('The inlay deflects it. Remove the inlay first', true); break; }
      try { await burn(at, hit, mine); } catch (e) { console.error(e); ctx.toast('That part will not burn (try Modify › Repair)', true); break; }
    }
    await new Promise((r) => setTimeout(r, 30));
  }
  if (beam === mine) { beam = null; fx.visible = false; ctx.requestRender(); }
}
export function laserMove(ev) { if (beam) { beam.ev = ev; aim(ctx.pick(ev)); } else aim(ctx.pick(ev)); }
export function laserUp() { if (beam) { beam.held = false; beam = null; } if (fx) { fx.visible = false; ctx.requestRender(); } }

// the places to hit between the last shot and this one, so a moving beam draws a line, not dots
function path(at, hit, mine) {
  const shots = [];
  const from = mine.last;
  if (from && from.mesh === hit.object) {
    const n = Math.min(MAX_CUTS, Math.ceil(Math.hypot(at.clientX - from.x, at.clientY - from.y) / STEP_PX));
    for (let i = 1; i < n; i++) {
      const p = { clientX: from.x + (at.clientX - from.x) * i / n, clientY: from.y + (at.clientY - from.y) * i / n };
      const h = ctx.pick(p);
      if (h && h.object === hit.object) shots.push({ at: p, point: h.point.clone() });
    }
  }
  shots.push({ at, point: hit.point.clone() });
  mine.last = { mesh: hit.object, x: at.clientX, y: at.clientY };
  return shots;
}

function cutterFor({ at, point }) {
  const dir = ctx.rayFrom(at).direction.clone();
  const depth = bite();
  const cut = new THREE.CylinderGeometry(radius(), radius(), depth + 1, 10);
  // a little turn and wobble each time, so the next shot never lands exactly on a corner of the last cut
  cut.rotateY(Math.random() * Math.PI);
  cut.translate((Math.random() - 0.5) * 0.06, 0, (Math.random() - 0.5) * 0.06);
  cut.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir));
  cut.translate(...point.clone().addScaledVector(dir, (depth - 1) / 2).toArray());
  const cutter = new THREE.Mesh(cut);
  cutter.updateMatrixWorld(true);
  return cutter;
}

// blackens around each shot
function scorch(mesh, shots) {
  const size = mesh.getWorldScale(new THREE.Vector3());
  const r = charRadius() / ((Math.abs(size.x) + Math.abs(size.y) + Math.abs(size.z)) / 3 || 1);
  const dark = +darkness().toFixed(2);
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
  const mesh = hit.object;
  mesh.updateMatrixWorld(true);
  const shots = path(at, hit, mine);
  if (!cuts()) { // only a mark on the surface: the shape stays as it is
    if (!mine.cuts++) ctx.pushUndo();
    scorch(mesh, shots);
    ctx.requestRender();
    return;
  }
  const items = [ctx.localItem(mesh), ...shots.map((s) => ctx.localItem(cutterFor(s)))];
  const [r] = await ctx.job('csg', { op: 'subtract', items, final: true }, ctx.itemTransfers(items));
  if (!ctx.state.objects.includes(mesh)) return;
  if (!mine.cuts++) ctx.pushUndo();
  scorch(mesh, shots);
  const g = ctx.geometryFromArrays(r);
  if (!g.attributes.position.count) { ctx.removeObjects([mesh]); ctx.done(); return; }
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
