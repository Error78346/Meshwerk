// "More" shape library: simple, print-ready parts. Z-up, millimetres, sitting on z = 0.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

function tidy(g) {
  if (g.index) g = g.toNonIndexed();
  for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal') g.deleteAttribute(k);
  g.clearGroups();
  if (!g.attributes.normal) g.computeVertexNormals();
  return g;
}
const merge = (...gs) => mergeGeometries(gs.map(tidy), false);
const extrude = (shape, depth, segs = 48) => new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false, curveSegments: segs });
const circle = (x, y, r, cw = false) => new THREE.Path().absarc(x, y, r, 0, Math.PI * 2, cw);
const onPlate = (g) => { g.computeBoundingBox(); g.translate(0, 0, -g.boundingBox.min.z); return g; };

// J-shaped wall hook, printed flat, with a screw hole
function hook() {
  const w = 6, R = 11; // bar width, hook radius (centreline)
  const s = new THREE.Shape();
  s.moveTo(-w / 2, 50);
  s.lineTo(-w / 2, 0);
  s.absarc(R, 0, R + w / 2, Math.PI, Math.PI * 2, false);   // outer curve
  s.lineTo(2 * R + w / 2, 9);
  s.absarc(2 * R, 9, w / 2, 0, Math.PI, false);            // rounded tip
  s.lineTo(2 * R - w / 2, 0);
  s.absarc(R, 0, R - w / 2, 0, -Math.PI, true);            // inner curve
  s.lineTo(w / 2, 50);
  s.absarc(0, 50, w / 2, 0, Math.PI, false);               // rounded top
  s.holes.push(circle(0, 43, 1.8, true));
  return extrude(s, 5);
}

// ornament / keychain loop: a ring standing up with a stem underneath
function ornamentLoop() {
  const ring = new THREE.TorusGeometry(5, 1.4, 24, 64).rotateX(Math.PI / 2); // stands in the XZ plane
  ring.translate(0, 0, 4 + 5 + 1.4 - 0.6);
  const stem = new THREE.CylinderGeometry(2, 2, 4.6, 32).rotateX(Math.PI / 2).translate(0, 0, 2.3);
  return merge(ring, stem);
}

function washer() {
  const s = new THREE.Shape().absarc(0, 0, 10, 0, Math.PI * 2, false);
  s.holes.push(circle(0, 0, 4.2, true));
  return extrude(s, 2, 96);
}

function hexNut() {
  const s = new THREE.Shape();
  for (let i = 0; i < 6; i++) { const a = (i / 6) * Math.PI * 2; const x = Math.cos(a) * 8, y = Math.sin(a) * 8; i ? s.lineTo(x, y) : s.moveTo(x, y); }
  s.closePath();
  s.holes.push(circle(0, 0, 4, true));
  return extrude(s, 6.5, 64);
}

function lBracket() {
  const t = 4, L = 30, W = 20;
  const base = new THREE.Shape([new THREE.Vector2(0, 0), new THREE.Vector2(L, 0), new THREE.Vector2(L, W), new THREE.Vector2(0, W)]);
  base.holes.push(circle(L * 0.62, W / 2, 2, true));
  const upright = new THREE.Shape([new THREE.Vector2(0, 0), new THREE.Vector2(W, 0), new THREE.Vector2(W, L), new THREE.Vector2(0, L)]);
  upright.holes.push(circle(W / 2, L * 0.62, 2, true));
  const a = extrude(base, t);
  const b = extrude(upright, t).rotateX(Math.PI / 2).rotateZ(Math.PI / 2).translate(t, 0, 0);
  // b now spans x in [0,t], y in [0,W], z in [0,L]
  return merge(a, b.translate(-t, 0, 0));
}

function heart() {
  const s = new THREE.Shape();
  s.moveTo(0, -12);
  s.bezierCurveTo(-4, -8, -14, -2, -14, 5);
  s.bezierCurveTo(-14, 11, -8, 14, -4, 13);
  s.bezierCurveTo(-1.5, 12.4, 0, 10, 0, 8.5);
  s.bezierCurveTo(0, 10, 1.5, 12.4, 4, 13);
  s.bezierCurveTo(8, 14, 14, 11, 14, 5);
  s.bezierCurveTo(14, -2, 4, -8, 0, -12);
  return extrude(s, 5, 32);
}

function arrow() {
  const s = new THREE.Shape([[-20, -4], [6, -4], [6, -10], [20, 0], [6, 10], [6, 4], [-20, 4]].map(([x, y]) => new THREE.Vector2(x, y)));
  return extrude(s, 4);
}

function gear() {
  const teeth = 14, rRoot = 11, rTip = 13.5;
  const s = new THREE.Shape();
  for (let i = 0; i < teeth; i++) {
    const a0 = (i / teeth) * Math.PI * 2, da = (Math.PI * 2) / teeth;
    const pts = [[rRoot, a0], [rTip, a0 + da * 0.25], [rTip, a0 + da * 0.5], [rRoot, a0 + da * 0.75]];
    pts.forEach(([r, a], k) => { const x = Math.cos(a) * r, y = Math.sin(a) * r; (i === 0 && k === 0) ? s.moveTo(x, y) : s.lineTo(x, y); });
  }
  s.closePath();
  s.holes.push(circle(0, 0, 2.6, true));
  return extrude(s, 5, 48);
}

function dome() {
  const pts = [new THREE.Vector2(0, 0)];
  for (let i = 0; i <= 32; i++) { const a = (i / 32) * (Math.PI / 2); pts.push(new THREE.Vector2(Math.cos(a) * 12, Math.sin(a) * 12)); }
  return new THREE.LatheGeometry(pts, 96).rotateX(Math.PI / 2);
}

function roundedBox() { return new RoundedBoxGeometry(24, 24, 14, 6, 2.5); }

function tetrahedron() {
  const g = new THREE.TetrahedronGeometry(14);
  // put one face flat on the plate
  const p = g.attributes.position;
  const a = new THREE.Vector3().fromBufferAttribute(p, 0), b = new THREE.Vector3().fromBufferAttribute(p, 1), c = new THREE.Vector3().fromBufferAttribute(p, 2);
  const n = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a)).normalize();
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(n, new THREE.Vector3(0, 0, -1)));
  return g;
}

const ic = (d) => `<svg viewBox="0 0 24 24">${d}</svg>`;
export const LIBRARY = [
  { id: 'hook', label: 'Hook', make: hook, icon: ic('<path d="M9 2v12a5 5 0 0 0 10 0v-2"/><circle cx="9" cy="5" r="1"/>') },
  { id: 'ornament', label: 'Ornament loop', make: ornamentLoop, icon: ic('<circle cx="12" cy="8" r="5"/><path d="M10 13v8h4v-8"/>') },
  { id: 'washer', label: 'Washer', make: washer, icon: ic('<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3.5"/>') },
  { id: 'nut', label: 'Hex nut', make: hexNut, icon: ic('<path d="M7 3h10l5 9-5 9H7l-5-9z"/><circle cx="12" cy="12" r="4"/>') },
  { id: 'bracket', label: 'L bracket', make: lBracket, icon: ic('<path d="M4 3v18h17v-5H9V3z"/><circle cx="15" cy="18.5" r="1"/>') },
  { id: 'gear', label: 'Gear', make: gear, icon: ic('<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1"/><circle cx="12" cy="12" r="7"/>') },
  { id: 'heart', label: 'Heart', make: heart, icon: ic('<path d="M12 21s-8-5.5-8-11a4.5 4.5 0 0 1 8-2.8A4.5 4.5 0 0 1 20 10c0 5.5-8 11-8 11z"/>') },
  { id: 'arrow', label: 'Arrow', make: arrow, icon: ic('<path d="M2 10h12V5l8 7-8 7v-5H2z"/>') },
  { id: 'dome', label: 'Dome', make: dome, icon: ic('<path d="M3 18a9 9 0 0 1 18 0z"/>') },
  { id: 'rbox', label: 'Rounded box', make: roundedBox, icon: ic('<rect x="3" y="5" width="18" height="14" rx="4"/>') },
  { id: 'tetra', label: 'Tetrahedron', make: tetrahedron, icon: ic('<path d="M12 3L3 20h18z"/><path d="M12 3l2 17"/>') },
];

export function makeLibraryShape(id) {
  const item = LIBRARY.find((i) => i.id === id);
  return onPlate(tidy(item.make()));
}
