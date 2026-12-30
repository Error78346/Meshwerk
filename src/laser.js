// A little something extra: hold the mouse on an object and it burns its way in.
import * as THREE from 'three';

let ctx = null;
let fx = null;
let beam = null;   // { ev, held, cuts }
const RADIUS = 1.1, BITE = 1.6;

export function initLaser(context) {
  ctx = context;
  fx = new THREE.Group(); fx.visible = false;
  const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]),
    new THREE.LineBasicMaterial({ color: 0xff1a1a, depthTest: false, transparent: true }));
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const x = c.getContext('2d'); const g = x.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, 'rgba(255,255,230,1)'); g.addColorStop(0.25, 'rgba(255,170,30,0.95)'); g.addColorStop(1, 'rgba(255,40,0,0)');
  x.fillStyle = g; x.fillRect(0, 0, 64, 64);
  const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthTest: false, transparent: true, blending: THREE.AdditiveBlending }));
  line.frustumCulled = false; line.renderOrder = glow.renderOrder = 40;
  fx.add(line, glow);
  fx.userData = { line, glow };
  ctx.scene.add(fx);
}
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
  fx.userData.glow.scale.setScalar(5 + Math.random() * 3);
  fx.visible = true;
  ctx.requestRender();
}

export async function laserDown(ev) {
  beam = { ev, held: true, cuts: 0 };
  const mine = beam;
  while (beam === mine && mine.held) {
    const hit = ctx.pick(mine.ev);
    aim(hit);
    if (hit) {
      if (ctx.inlaysOf(hit.object).length) { ctx.toast('The inlay deflects it. Remove the inlay first', true); break; }
      try { await burn(hit, mine); } catch (e) { console.error(e); ctx.toast('That part will not burn (try Modify › Repair)', true); break; }
    }
    await new Promise((r) => setTimeout(r, 30));
  }
  if (beam === mine) { beam = null; fx.visible = false; ctx.requestRender(); }
}
export function laserMove(ev) { if (beam) { beam.ev = ev; aim(ctx.pick(ev)); } else aim(ctx.pick(ev)); }
export function laserUp() { if (beam) { beam.held = false; beam = null; } if (fx) { fx.visible = false; ctx.requestRender(); } }

async function burn(hit, mine) {
  const mesh = hit.object;
  const dir = ctx.rayFrom(mine.ev).direction.clone();
  const cut = new THREE.CylinderGeometry(RADIUS, RADIUS, BITE + 1, 14);
  // a little turn and wobble each time, so the next shot never lands exactly on a corner of the last cut
  cut.rotateY(Math.random() * Math.PI);
  cut.translate((Math.random() - 0.5) * 0.3, 0, (Math.random() - 0.5) * 0.3);
  cut.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir));
  cut.translate(...hit.point.clone().addScaledVector(dir, (BITE - 1) / 2).toArray());
  const cutter = new THREE.Mesh(cut);
  cutter.updateMatrixWorld(true);
  const a = ctx.localItem(mesh), b = ctx.localItem(cutter);
  const [r] = await ctx.job('csg', { op: 'subtract', items: [a, b], final: true }, ctx.itemTransfers([a, b]));
  if (!ctx.state.objects.includes(mesh)) return;
  if (!mine.cuts++) ctx.pushUndo();
  const g = ctx.geometryFromArrays(r);
  if (!g.attributes.position.count) { ctx.removeObjects([mesh]); ctx.done(); return; }
  mesh.updateMatrixWorld(true);
  const inv = mesh.matrixWorld.clone().invert();
  g.applyMatrix4(inv);
  if (inv.determinant() < 0) ctx.flipWinding(g);
  const old = mesh.geometry;
  ctx.freeForm(mesh);
  g.userData = old.userData.bbl ? { bbl: { ...old.userData.bbl, changed: true } } : {};
  g.computeBoundingBox(); g.computeBoundingSphere(); g.computeBoundsTree();
  mesh.geometry = g;
  ctx.done(mesh);
}
