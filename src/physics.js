// Physics tab: the models drop into a simulation and you walk around them in first person.
// Each object is its own body; grouped objects (and merged ones, being one mesh) move as one.
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { matterOf } from './matter.js';
import { makePlayer } from './player.js';

let ctx = null;
let ready = null;
let sim = null;
const VIEWS = ['first', 'third', 'over'];
let view = null; // the camera you used last (kept in the settings)
export let yourHeight = 45; // mm: how tall you are next to the models

export function initPhysics(context) { ctx = context; }
export const physicsRunning = () => !!sim;

const vec = (v) => ({ x: v.x, y: v.y, z: v.z });

export async function startPhysics() {
  if (sim) return;
  const s = { keys: new Set(), yaw: Math.PI / 2, pitch: -0.36, fall: 0, bodies: [], k: 1.7 / yourHeight };
  sim = s;
  ready ||= RAPIER.init();
  await ready;
  const skin = await loadSkin();
  view ||= (await ctx.savedView()) || 'first';
  if (sim !== s) return;
  const objects = ctx.state.objects.filter((m) => m.visible);
  const world = s.world = new RAPIER.World({ x: 0, y: 0, z: -9.81 });
  world.createCollider(RAPIER.ColliderDesc.cuboid(500, 500, 0.5).setTranslation(0, 0, -0.5).setFriction(0.7));

  // what moves together
  const sets = new Map();
  for (const m of objects) { const key = m.userData.group || m; if (!sets.has(key)) sets.set(key, []); sets.get(key).push(m); }
  const k = s.k;
  for (const list of sets.values()) addBody(s, list);
  s.home = new Map(objects.map((m) => [m, { p: m.position.clone(), q: m.quaternion.clone() }]));
  s.originals = new Set(objects); s.mined = new Set(); s.placed = new Set(); s.burnt = new Set();
  s.before = new Map(objects.map((m) => [m, shapeOf(m)]));
  s.inv = [blockItem()]; s.slot = 0; s.view = 'first'; s.swing = 0; s.strike = 0;

  // you: a capsule standing just in front of everything
  const box = ctx.worldBox(objects);
  const centre = box.isEmpty() ? new THREE.Vector3() : box.getCenter(new THREE.Vector3());
  const start = { x: centre.x * k, y: ((box.isEmpty() ? 0 : box.min.y) - yourHeight * 1.6) * k, z: 0.95 };
  s.me = world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(start.x, start.y, start.z));
  const upright = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2);
  s.capsule = world.createCollider(RAPIER.ColliderDesc.capsule(0.55, 0.35).setRotation(upright), s.me);
  const walker = s.walker = world.createCharacterController(0.02);
  walker.setUp({ x: 0, y: 0, z: 1 });
  walker.enableAutostep(0.45, 0.2, true);
  walker.enableSnapToGround(0.2);
  walker.setApplyImpulsesToDynamicBodies(true);
  walker.setCharacterMass(120);

  s.cam = new THREE.PerspectiveCamera(75, 1, 0.3, 40000); s.cam.up.set(0, 0, 1);
  s.restore = ctx.enter(s.cam);
  s.last = s.seen = performance.now(); s.acc = 0;
  s.player = makePlayer(skin, yourHeight);
  s.skinFrom = skin ? skin.from : null;
  s.cam.add(s.player.hand);
  ctx.scene.add(s.cam, s.player.figure);
  listen(s);
  hud(s);
  bar(s);
  setView(s, view);
  const frame = (now) => {
    if (sim !== s) return;
    s.acc += Math.min(0.1, (now - s.last) / 1000); s.last = now;
    while (s.acc >= 1 / 60) { step(s, 1 / 60); s.acc -= 1 / 60; }
    dig(s, Math.min(0.1, (now - s.seen) / 1000)); 
    place(s, Math.min(0.1, (now - s.seen) / 1000)); s.seen = now;
    s.raf = requestAnimationFrame(frame);
  };
  s.raf = requestAnimationFrame(frame);
}

// what a mesh looks like, so it can be put back (or kept)
const shapeOf = (m) => ({ m, g: m.geometry, mat: m.material, sc: m.userData.scorch, ap: m.userData.appearance });

// one body for a set of meshes that move together
function addBody(s, list) {
  const world = s.world, k = s.k;
  const centre = ctx.worldBox(list).getCenter(new THREE.Vector3());
  const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(centre.x * k, centre.y * k, centre.z * k).setCcdEnabled(true));
    for (const m of list) {
      m.updateMatrixWorld(true);
      const g = m.geometry, P = g.attributes.position;
      const verts = new Float32Array(P.count * 3), v = new THREE.Vector3();
      for (let i = 0; i < P.count; i++) {
        v.fromBufferAttribute(P, i).applyMatrix4(m.matrixWorld).sub(centre).multiplyScalar(k);
        verts[i * 3] = v.x; verts[i * 3 + 1] = v.y; verts[i * 3 + 2] = v.z;
      }
      const indices = g.index ? new Uint32Array(g.index.array) : Uint32Array.from({ length: P.count }, (_, i) => i);
      const matter = matterOf(m);
      const dress = (d) => d.setDensity(((matter && matter.density) || 1.24) * 40).setFriction(matter ? matter.friction : 0.5).setRestitution(matter ? matter.bounce : 0.2);
      // hollow shapes (boxes, tubes) need several convex pieces; a single hull is the fallback
      let desc = null;
      try { desc = indices.length / 3 <= 60000 ? RAPIER.ColliderDesc.convexDecomposition(verts, indices) : null; } catch (e) { console.warn(e); }
      desc ||= RAPIER.ColliderDesc.convexHull(verts);
      if (desc) world.createCollider(dress(desc), body);
    }
    s.bodies.push({
      body, centre,
      parts: list.map((m) => ({ m, p: m.position.clone(), q: m.quaternion.clone() })),
    });
  return s.bodies[s.bodies.length - 1];
}

// ---------- your skin ----------
async function loadSkin() {
  try {
    const found = await ctx.skin();
    if (!found) return null;
    const image = new Image();
    image.src = `data:image/png;base64,${found.data}`;
    await image.decode();
    return { image, slim: found.slim, from: found.from };
  } catch { return null; }
}

// ---------- mining and placing ----------
const MINE_MS = 600;
// the building block you always have
function blockItem() { return { name: 'Block', count: Infinity, block: true }; }

// ---------- views ----------
function setView(s, name) {
  s.view = view = VIEWS.includes(name) ? name : 'first';
  ctx.saveView(s.view);
  s.holding = null; s.grab = null; ceasefire(s);
  if (s.view === 'over' && document.pointerLockElement) document.exitPointerLock();
  const eye = eyeOf(s);
  ctx.overhead(s.view === 'over', eye, yourHeight);
  s.followed = eye;
  s.hud.classList.toggle('over', s.view === 'over');
}

// what is under the crosshair, or along a ray from the mouse
function aim(s, from) {
  const k = s.k, eye = from ? from.origin : eyeOf(s), d = from ? from.direction : look(s);
  const ray = new RAPIER.Ray({ x: eye.x * k, y: eye.y * k, z: eye.z * k }, vec(d));
  const hit = s.world.castRayAndGetNormal(ray, from ? 400 : 6, true, undefined, undefined, undefined, s.me);
  if (!hit) return null;
  const parent = hit.collider.parent();
  const entry = parent && s.bodies.find((b) => b.body.handle === parent.handle);
  const point = ray.pointAt(hit.timeOfImpact);
  return { entry, point: new THREE.Vector3(point.x / k, point.y / k, point.z / k), normal: new THREE.Vector3(hit.normal.x, hit.normal.y, hit.normal.z) };
}

// ---------- the laser ----------
const laserItem = () => ({ name: 'Laser', laser: true, count: Infinity, color: '#2f6bff' });
const lasing = (s) => !!(s.inv[s.slot] && s.inv[s.slot].laser);
const entryOf = (s, mesh) => s.bodies.find((b) => b.parts.some((p) => p.m === mesh));
function laserPanel(s, on) { s.panel = on; ctx.laser.panel(on); if (on && document.pointerLockElement) document.exitPointerLock(); }
// point is a mouse event (overhead); without one the beam goes where you look
function fire(s, point) {
  s.firing = true;
  let at = point ? { clientX: point.clientX, clientY: point.clientY } : null;
  s.pointAt = (e) => { if (at) at = { clientX: e.clientX, clientY: e.clientY }; };
  ctx.laser.down(null, {
    ray: () => at ? ctx.rayFrom(at) : new THREE.Ray(eyeOf(s), look(s)),
    alive: () => sim === s,
    // held still under the beam, so the cut lines up; it drops when you let go
    touch(mesh) {
      const entry = entryOf(s, mesh);
      if (entry && !entry.held) { entry.held = true; entry.body.setBodyType(RAPIER.RigidBodyType.Fixed, true); }
      s.burnt.add(mesh);
    },
    // the new shape gets a new collider, and whatever came off it falls on its own
    done(mesh, pieces) {
      const entry = entryOf(s, mesh);
      if (!entry) return;
      const list = entry.parts.map((p) => p.m);
      drop(s, entry);
      addBody(s, list);
      for (const m of pieces) { s.placed.add(m); addBody(s, [m]); }
      for (const b of s.bodies) b.body.wakeUp();
    },
    gone(mesh) {
      const entry = entryOf(s, mesh);
      if (!entry) return;
      const rest = entry.parts.map((p) => p.m).filter((m) => m !== mesh);
      drop(s, entry);
      ctx.scene.remove(mesh);
      if (s.originals.has(mesh)) s.mined.add(mesh); else s.placed.delete(mesh);
      if (rest.length) addBody(s, rest);
      for (const b of s.bodies) b.body.wakeUp();
    },
  }).then(release.bind(null, s));
}
function drop(s, entry) { s.world.removeRigidBody(entry.body); s.bodies.splice(s.bodies.indexOf(entry), 1); }
// anything only scorched is let go here (cut things were already rebuilt)
function release(s) {
  if (sim !== s || s.firing) return;
  for (const b of s.bodies) if (b.held) { b.held = false; b.body.setBodyType(RAPIER.RigidBodyType.Dynamic, true); }
}
function ceasefire(s) {
  if (!s.firing) return;
  s.firing = false;
  ctx.laser.up();
  release(s);
}

// takes the object out of the world and into your bar
function mine(s, entry) {
  s.world.removeRigidBody(entry.body);
  s.bodies.splice(s.bodies.indexOf(entry), 1);
  const items = entry.parts.map((p) => ({ source: p.m, offset: p.p.clone().sub(entry.centre), q: p.q.clone() }));
  for (const p of entry.parts) {
    ctx.scene.remove(p.m);
    if (s.originals.has(p.m)) s.mined.add(p.m); else s.placed.delete(p.m);
  }
  const block = entry.parts.length === 1 && entry.parts[0].m.userData.isBlock;
  if (!block) {
    const key = entry.parts.map((p) => `${p.m.geometry.uuid}|${p.m.scale.toArray()}|${p.m.userData.color}`).join();
    const same = s.inv.find((i) => i.key === key);
    if (same) same.count++;
    else s.inv.push({ name: entry.parts.length > 1 ? `${entry.parts[0].m.name} +${entry.parts.length - 1}` : entry.parts[0].m.name, count: 1, key, parts: items, color: entry.parts[0].m.userData.color });
  }
  for (const b of s.bodies) b.body.wakeUp(); // whatever rested on it falls
  bar(s);
}

// puts the chosen item against the face you're looking at, lined up on a grid of its own size
function put(s, from) {
  const at = aim(s, from), item = s.inv[s.slot];
  if (!at || !item || item.laser) return;
  const size = yourHeight / 1.7; // a block is about a metre to you
  const meshes = item.block ? [ctx.newBlock(size)] : item.kind ? ctx.newShape(item.kind) : item.parts.map((p) => {
    const m = ctx.clone(p.source);
    m.position.copy(p.offset); m.quaternion.copy(p.q); m.updateMatrixWorld(true);
    return m;
  });
  if (item.block) meshes[0].position.set(0, 0, 0);
  for (const m of meshes) m.updateMatrixWorld(true);
  const box = ctx.worldBox(meshes), half = box.getSize(new THREE.Vector3()).multiplyScalar(0.5), mid = box.getCenter(new THREE.Vector3());
  const n = at.normal;
  const axis = ['x', 'y', 'z'].reduce((a, b) => (Math.abs(n[b]) > Math.abs(n[a]) ? b : a), 'x');
  const centre = at.point.clone();
  for (const a of ['x', 'y']) if (a !== axis) centre[a] = Math.round(centre[a] / (half[a] * 2)) * half[a] * 2;
  centre[axis] += Math.sign(n[axis] || 1) * (half[axis] + 0.05);
  centre.z = Math.max(centre.z, half.z + 0.05);
  // not inside yourself
  const me = s.me.translation(), k = s.k;
  if (Math.abs(centre.x - me.x / k) < half.x + 0.35 / k && Math.abs(centre.y - me.y / k) < half.y + 0.35 / k && Math.abs(centre.z - me.z / k) < half.z + 0.9 / k) return;
  for (const m of meshes) { m.position.add(centre).sub(mid); m.updateMatrixWorld(true); ctx.scene.add(m); s.placed.add(m); }
  // a box and its lid stay two separate things
  if (item.apart) for (const m of meshes) addBody(s, [m]); else addBody(s, meshes);
  s.strike = 1;
  if (--item.count <= 0) { s.inv.splice(s.slot, 1); s.slot = Math.max(0, s.slot - 1); }
  bar(s);
}

// E: everything you can take, plus what you have mined
function inventory(s, open = !s.inventory) {
  if (s.inventory) { s.inventory.remove(); s.inventory = null; }
  if (!open) return;
  s.keys.clear(); s.holding = null; ceasefire(s);
  if (document.pointerLockElement) document.exitPointerLock();
  const shapes = ctx.shapes();
  const mined = s.inv.filter((i) => i.parts);
  const button = (label, attrs, color) => `<button class="btn" ${attrs}><i style="background:${color}"></i>${escapeHtml(label)}</button>`;
  const el = s.inventory = document.createElement('div');
  el.id = 'phInv'; el.className = 'floating';
  el.innerHTML = `<h3>Inventory <span>E or Esc closes</span></h3><div class="grid">${button('Block', 'data-block', '#b07a45')}${button('Laser', 'data-laser', '#2f6bff')}${shapes.map((t) => button(t.name, `data-kind="${t.kind}"`, '#8fa3b8')).join('')}</div>`
    + (mined.length ? `<h3>Mined</h3><div class="grid">${mined.map((it, i) => button(`${it.name} ×${it.count}`, `data-mined="${i}"`, it.color)).join('')}</div>` : '');
  el.onclick = (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.mined !== undefined) take(s, mined[+b.dataset.mined]);
    else if (b.dataset.kind) { const t = shapes.find((x) => x.kind === b.dataset.kind); take(s, s.inv.find((i) => i.kind === t.kind) || { name: t.name, kind: t.kind, apart: t.pair, count: Infinity, color: '#8fa3b8' }); }
    else if (b.dataset.laser !== undefined) { take(s, s.inv.find((i) => i.laser) || laserItem()); ctx.toast('Hold to fire · right-click for its settings'); }
    else take(s, s.inv.find((i) => i.block) || blockItem());
    inventory(s, false);
  };
  s.hud.appendChild(el);
}
// puts the item in your bar and picks it
function take(s, item) {
  let i = s.inv.indexOf(item);
  if (i < 0) i = s.inv.push(item) - 1;
  if (i > 8) { const to = Math.min(s.slot, 8); [s.inv[to], s.inv[i]] = [s.inv[i], s.inv[to]]; i = to; }
  s.slot = i;
  bar(s);
}

// ---------- picking things up (overhead) ----------
function pickUp(s, e) {
  const from = ctx.rayFrom(e);
  const at = aim(s, from);
  if (!at || !at.entry) return false;
  const k = s.k, t = at.entry.body.translation();
  s.grab = {
    entry: at.entry,
    plane: new THREE.Plane().setFromNormalAndCoplanarPoint(from.direction.clone(), at.point),
    offset: new THREE.Vector3(t.x / k, t.y / k, t.z / k).sub(at.point),
    target: new THREE.Vector3(t.x / k, t.y / k, t.z / k + yourHeight * 0.15), // lifted a little off the floor
  };
  return true;
}
function carry(s, e) {
  const p = ctx.rayFrom(e).intersectPlane(s.grab.plane, new THREE.Vector3());
  if (!p) return;
  s.grab.target.copy(p).add(s.grab.offset);
  s.grab.target.z = Math.max(s.grab.target.z + yourHeight * 0.15, yourHeight * 0.1);
}
// steer it towards the cursor; let go and it keeps its speed, which is the throw
function haul(s) {
  const g = s.grab, body = g.entry.body, k = s.k;
  if (!s.bodies.includes(g.entry)) { s.grab = null; return; }
  const t = body.translation();
  const v = new THREE.Vector3(g.target.x * k - t.x, g.target.y * k - t.y, g.target.z * k - t.z).multiplyScalar(14).clampLength(0, 30);
  body.setLinvel(vec(v), true);
  const w = body.angvel();
  body.setAngvel({ x: w.x * 0.9, y: w.y * 0.9, z: w.z * 0.9 }, true);
}

function bar(s) {
  const el = s.hud && s.hud.querySelector('#phBar');
  if (!el) return;
  if (!lasing(s)) { ceasefire(s); if (s.panel) laserPanel(s, false); }
  el.innerHTML = s.inv.slice(0, 9).map((it, i) => `<div class="slot${i === s.slot ? ' on' : ''}" title="${escapeHtml(it.name)}"><i style="background:${it.block ? '#b07a45' : it.color}"></i><span>${escapeHtml(it.name)}</span><b>${it.count === Infinity ? '∞' : it.count}</b></div>`).join('');
}
const escapeHtml = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// holding the button on something digs it up
function dig(s, dt) {
  const ring = s.hud.querySelector('.dig');
  let done = 0;
  if (s.holding && !s.holding.used && !lasing(s)) {
    const at = aim(s);
    if (at && at.entry) {
      if (s.holding.entry !== at.entry) { s.holding.entry = at.entry; s.holding.time = 0; }
      s.holding.time += dt * 1000;
      done = s.holding.time / MINE_MS;
      s.strike = (s.holding.time % 250) / 250;
      if (done >= 1) { mine(s, at.entry); s.holding.used = true; done = 0; }
    } else s.holding.entry = null;
  }
  ring.style.width = `${Math.min(1, done) * 40}px`;
}

function step(s, dt) {
  const K = s.keys;
  const f = (K.has('KeyW') || K.has('ArrowUp') ? 1 : 0) - (K.has('KeyS') || K.has('ArrowDown') ? 1 : 0);
  const r = (K.has('KeyD') || K.has('ArrowRight') ? 1 : 0) - (K.has('KeyA') || K.has('ArrowLeft') ? 1 : 0);
  const speed = (K.has('ShiftLeft') || K.has('ShiftRight') ? 6 : 3) * dt;
  // overhead, forward is away from the camera and you turn the way you walk
  const face = s.view === 'over' ? ctx.heading() : s.yaw;
  const dir = new THREE.Vector3(Math.cos(face) * f + Math.sin(face) * r, Math.sin(face) * f - Math.cos(face) * r, 0);
  if (s.view === 'over' && dir.lengthSq()) s.yaw = Math.atan2(dir.y, dir.x);
  if (s.grab) haul(s);
  if (dir.lengthSq()) dir.normalize().multiplyScalar(speed);
  if (s.grounded && K.has('Space')) s.fall = 4.2; else if (s.grounded) s.fall = Math.max(s.fall, -0.5);
  s.fall -= 9.81 * dt;
  s.walker.computeColliderMovement(s.capsule, { x: dir.x, y: dir.y, z: s.fall * dt });
  const move = s.walker.computedMovement();
  s.grounded = s.walker.computedGrounded();
  const at = s.me.translation();
  s.me.setNextKinematicTranslation({ x: at.x + move.x, y: at.y + move.y, z: at.z + move.z });
  s.world.step();
}

const look = (s) => new THREE.Vector3(Math.cos(s.pitch) * Math.cos(s.yaw), Math.cos(s.pitch) * Math.sin(s.yaw), Math.sin(s.pitch));

function eyeOf(s) { const at = s.me.translation(), k = s.k; return new THREE.Vector3(at.x / k, at.y / k, (at.z + 0.7) / k); }

function place(s, dt = 0) {
  const k = s.k, q = new THREE.Quaternion(), v = new THREE.Vector3();
  for (const b of s.bodies) {
    const t = b.body.translation(), r = b.body.rotation();
    q.set(r.x, r.y, r.z, r.w);
    for (const part of b.parts) {
      v.copy(part.p).sub(b.centre).applyQuaternion(q);
      part.m.position.set(t.x / k + v.x, t.y / k + v.y, t.z / k + v.z);
      part.m.quaternion.copy(q).multiply(part.q);
      part.m.updateMatrixWorld(true);
    }
  }
  const eye = eyeOf(s), d = look(s);
  const walking = ['KeyW', 'KeyA', 'KeyS', 'KeyD'].some((c) => s.keys.has(c));
  s.swing = walking ? s.swing + dt * 9 : s.swing * 0.8;
  if (!s.holding || s.holding.used) s.strike = Math.max(0, s.strike - dt * 4);
  const feet = eye.clone(); feet.z -= yourHeight * 0.953;
  s.player.pose(feet, s.yaw, s.view === 'over' ? 0 : s.pitch, s.swing, s.strike);
  s.player.figure.visible = s.view !== 'first'; s.player.hand.visible = s.view === 'first';
  if (s.view === 'over') {
    ctx.follow(eye.clone().sub(s.followed)); // the camera comes along when you walk
    s.followed = eye;
    ctx.frame(null);
    return;
  }
  if (s.view === 'third') {
    s.cam.position.copy(eye).addScaledVector(d, -yourHeight * 2.2);
    s.cam.position.z = Math.max(s.cam.position.z + yourHeight * 0.3, 2);
  } else s.cam.position.copy(eye);
  s.cam.lookAt(eye.clone().add(d.multiplyScalar(s.view === 'third' ? 0 : 1)));
  ctx.frame(s.cam);
}

// a push where you are looking
function shove(s) {
  const at = eyeOf(s), k = s.k, d = look(s);
  const ray = new RAPIER.Ray({ x: at.x * k, y: at.y * k, z: at.z * k }, vec(d));
  const hit = s.world.castRay(ray, 40, true, undefined, undefined, undefined, s.me);
  const body = hit && hit.collider.parent();
  if (!body || !body.isDynamic()) return;
  const point = ray.pointAt(hit.timeOfImpact);
  const power = Math.min(body.mass(), 80) * 4 + body.mass();
  body.applyImpulseAtPoint({ x: d.x * power, y: d.y * power, z: (d.z + 0.25) * power }, point, true);
}

function listen(s) {
  const canvas = ctx.canvas;
  const key = (e) => {
    e.stopImmediatePropagation(); e.preventDefault();
    if (e.type === 'keyup') { s.keys.delete(e.code); return; }
    if (e.code === 'Escape') { if (s.inventory) inventory(s, false); else ctx.leave(); return; }
    if (e.code === 'KeyE') { if (!e.repeat) inventory(s); return; }
    if (s.inventory) return;
    if (e.code === 'F5') { if (!e.repeat) setView(s, VIEWS[(VIEWS.indexOf(s.view) + 1) % VIEWS.length]); return; }
    if (e.code === 'KeyR') { reset(); return; }
    if (/^Digit[1-9]$/.test(e.code)) { s.slot = Math.min(s.inv.length - 1, +e.code.slice(5) - 1); bar(s); return; }
    s.keys.add(e.code);
  };
  let drag = null;
  let right = null;
  const down = (e) => {
    if (s.view === 'over') {
      // on an object: pick it up. Anywhere else the mouse moves the view, as in the editor.
      if (e.button === 2) right = { x: e.clientX, y: e.clientY };
      else if (e.button === 0 && lasing(s)) { if (ctx.pick(e)) { e.stopImmediatePropagation(); e.preventDefault(); fire(s, e); } }
      else if (e.button === 0 && pickUp(s, e)) { e.stopImmediatePropagation(); e.preventDefault(); }
      return;
    }
    e.stopImmediatePropagation(); e.preventDefault();
    if (e.button === 2) { if (lasing(s)) laserPanel(s, !s.panel); else put(s); return; }
    if (e.button !== 0) return;
    if (document.pointerLockElement !== canvas) drag = { x: e.clientX, y: e.clientY, moved: 0 };
    if (lasing(s)) { fire(s); return; }
    s.holding = { at: performance.now(), time: 0, used: false };
  };
  const wheel = (e) => { if (s.view === 'over') return; e.stopImmediatePropagation(); e.preventDefault(); s.slot = (s.slot + (e.deltaY > 0 ? 1 : -1) + s.inv.length) % s.inv.length; bar(s); };
  const menu = (e) => e.preventDefault();
  const move = (e) => {
    if (s.view === 'over') { if (s.grab) carry(s, e); if (s.firing) s.pointAt(e); return; }
    const locked = document.pointerLockElement === canvas;
    if (!locked && !drag) return;
    const dx = locked ? e.movementX : e.clientX - drag.x, dy = locked ? e.movementY : e.clientY - drag.y;
    if (drag) { drag.x = e.clientX; drag.y = e.clientY; drag.moved += Math.abs(dx) + Math.abs(dy); if (drag.moved > 8 && s.holding) s.holding.used = true; } // looking around, not digging
    s.yaw -= dx * 0.0032; s.pitch = Math.max(-1.5, Math.min(1.5, s.pitch - dy * 0.0032));
  };
  const up = (e) => {
    if (s.view === 'over') {
      if (e.button === 0) { s.grab = null; ceasefire(s); }
      if (e.button === 2 && right && Math.hypot(e.clientX - right.x, e.clientY - right.y) < 5) { if (lasing(s)) laserPanel(s, !s.panel); else put(s, ctx.rayFrom(e)); }
      if (e.button === 2) right = null;
      return;
    }
    if (e.button !== 0) return;
    if (s.firing) {
      ceasefire(s);
      if (drag && !s.panel && canvas.requestPointerLock) Promise.resolve(canvas.requestPointerLock()).catch(() => {});
      drag = null;
      return;
    }
    // a quick tap pushes
    if (s.holding && !s.holding.used && performance.now() - s.holding.at < 250) {
      shove(s); s.strike = 1;
      if (drag && canvas.requestPointerLock) Promise.resolve(canvas.requestPointerLock()).catch(() => {});
    }
    s.holding = null;
    drag = null;
  };
  const blur = () => { s.keys.clear(); ceasefire(s); };
  const on = [[window, 'keydown', key], [window, 'keyup', key], [canvas, 'pointerdown', down], [window, 'pointermove', move], [window, 'pointerup', up], [window, 'blur', blur], [canvas, 'wheel', wheel], [canvas, 'contextmenu', menu]];
  for (const [t, n, fn] of on) t.addEventListener(n, fn, true);
  s.unlisten = () => { for (const [t, n, fn] of on) t.removeEventListener(n, fn, true); };
}

function hud(s) {
  const el = s.hud = document.createElement('div'); el.id = 'physhud';
  el.innerHTML = `<div class="cross"></div><div class="dig"></div>
    <div id="phBar"></div>
    <div class="phbar floating">
      <span><b>WASD</b> walk · <b>Space</b> jump · <b>Click</b> push · <b>Hold</b> mine (overhead: pick up and throw) · <b>Right-click</b> place · <b>E</b> inventory · <b>F5</b> view · <b>Esc</b> leave</span>
      <label>Your size <input type="range" id="phSize" min="15" max="200" value="${yourHeight}"></label>
      <button class="btn" id="phReset">Reset (R)</button>
      <button class="btn" id="phKeep" title="Leave the objects as they ended up (you can undo it)">Keep changes</button>
      <button class="btn primary" id="phExit">Exit</button>
    </div>`;
  ctx.viewport.appendChild(el);
  el.querySelector('#phReset').onclick = () => { el.querySelector('#phReset').blur(); reset(); };
  el.querySelector('#phKeep').onclick = () => ctx.leave(true);
  el.querySelector('#phExit').onclick = () => ctx.leave();
  el.querySelector('#phSize').onchange = (e) => { yourHeight = +e.target.value; e.target.blur(); reset(); };
}

function reset() { stopPhysics(); startPhysics(); }

// keep: the objects stay where the sim left them
export function stopPhysics(keep = false) {
  const s = sim;
  if (!s) return;
  sim = null;
  if (!s.restore) return; // still loading
  cancelAnimationFrame(s.raf);
  s.unlisten();
  ceasefire(s);
  if (s.panel) ctx.laser.panel(false);
  if (document.pointerLockElement) document.exitPointerLock();
  s.hud.remove();
  const parts = s.bodies.flatMap((b) => b.parts);
  const after = parts.filter((p) => s.originals.has(p.m)).map((p) => ({ m: p.m, p: p.m.position.clone(), q: p.m.quaternion.clone() }));
  const added = parts.filter((p) => s.placed.has(p.m)).map((p) => p.m);
  const burnt = [...s.burnt].filter((m) => s.originals.has(m) && !s.mined.has(m)).map(shapeOf);
  // back as it was: where it stood, and unburnt
  for (const m of s.originals) {
    const was = s.home.get(m), shape = s.before.get(m);
    if (s.burnt.has(m)) { m.geometry = shape.g; m.material = shape.mat; m.userData.scorch = shape.sc; m.userData.appearance = shape.ap; ctx.dress(m); }
    m.position.copy(was.p); m.quaternion.copy(was.q); m.updateMatrixWorld(true);
  }
  // mined things go back where they were; placed things go away (unless kept, below)
  for (const m of s.mined) ctx.scene.add(m);
  for (const m of s.placed) ctx.scene.remove(m);
  ctx.scene.remove(s.cam, s.player.figure);
  s.player.dispose();
  s.world.free();
  s.restore();
  if (keep) ctx.keep(after, added, [...s.mined], burnt); else if (s.burnt.size) ctx.refresh();
}
export const physicsState = () => sim && { skin: sim.skinFrom, view: sim.view, grabbed: !!sim.grab, inventory: (sim.inv || []).map((i) => `${i.name}×${i.count}`), bodies: sim.bodies.length, me: sim.me && sim.me.translation(), yaw: sim.yaw };
