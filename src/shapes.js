// Primitive generators. Everything is Z-up, millimetres.
import * as THREE from 'three';
import opentype from 'opentype.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

function tidy(g) {
  for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal') g.deleteAttribute(k);
  g.clearGroups();
  if (!g.attributes.normal) g.computeVertexNormals();
  return g;
}

function starShape(outer, inner, points) {
  const sh = new THREE.Shape();
  for (let i = 0; i < points * 2; i++) {
    const r = i % 2 ? inner : outer;
    const a = (i / (points * 2)) * Math.PI * 2 + Math.PI / 2;
    const x = Math.cos(a) * r, y = Math.sin(a) * r;
    if (i === 0) sh.moveTo(x, y); else sh.lineTo(x, y);
  }
  sh.closePath();
  return sh;
}

// ---------- boxes: square or round, open or with a separate lid ----------
// A lid box is TWO objects (part 'box' and part 'lid') that share a link id and the same numbers, so a
// change to one rebuilds both (see shapeparams.js).
function roundedRect(w, d, r) {
  r = Math.max(0, Math.min(r, w / 2, d / 2));
  const hw = w / 2, hd = d / 2;
  if (r < 0.01) return [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]].map(([x, y]) => new THREE.Vector2(x, y));
  const pts = [];
  const corners = [[hw - r, -hd + r, -0.5], [hw - r, hd - r, 0], [-hw + r, hd - r, 0.5], [-hw + r, -hd + r, 1]];
  for (const [cx, cy, a0] of corners) {
    for (let i = 0; i <= 12; i++) {
      const a = (a0 + (i / 12) * 0.5) * Math.PI;
      const p = new THREE.Vector2(cx + r * Math.cos(a), cy + r * Math.sin(a));
      if (!pts.length || pts[pts.length - 1].distanceTo(p) > 1e-6) pts.push(p);
    }
  }
  if (pts[0].distanceTo(pts[pts.length - 1]) < 1e-6) pts.pop();
  return pts;
}
const circlePoints = (d, n = 96) => Array.from({ length: n }, (_, i) => new THREE.Vector2(Math.cos(i / n * Math.PI * 2) * d / 2, Math.sin(i / n * Math.PI * 2) * d / 2));
// the box's footprint, pulled in by `inset` mm
const footprint = (p, round, inset) => (round ? circlePoints(p.diameter - 2 * inset) : roundedRect(p.width - 2 * inset, p.depth - 2 * inset, p.radius - inset));

// triangle soup builder for closed solids made of flat caps, walls and lofts (all outlines counter-clockwise)
function solid() {
  const out = [];
  const tri = (a, b, c) => out.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
  const at = (p, z) => new THREE.Vector3(p.x, p.y, z);
  // sides between two outlines with the same number of points
  const loft = (r0, z0, r1, z1, outward = true) => {
    for (let i = 0; i < r0.length; i++) {
      const j = (i + 1) % r0.length;
      const a = at(r0[i], z0), b = at(r0[j], z0), c = at(r1[j], z1), d = at(r1[i], z1);
      if (outward) { tri(a, b, c); tri(a, c, d); } else { tri(b, a, d); tri(b, d, c); }
    }
  };
  const cap = (ring, holes, z, up) => {
    const contour = ring.slice(), hs = holes.map((h) => h.slice());
    const faces = THREE.ShapeUtils.triangulateShape(contour, hs);
    const all = contour.concat(...hs);
    for (const [i, j, k] of faces) {
      const a = all[i], b = all[j], c = all[k];
      const ccw = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x) > 0;
      if (ccw === up) tri(at(a, z), at(b, z), at(c, z)); else tri(at(a, z), at(c, z), at(b, z));
    }
  };
  const geometry = () => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(out, 3));
    return g; // not indexed: computeVertexNormals gives crisp flat faces
  };
  return { tri, loft, cap, geometry, wall: (ring, z0, z1, outward) => loft(ring, z0, ring, z1, outward) };
}

// open container: underside, outer wall, rim, inner wall, floor
function cup(s, outer, inner, floor, top) {
  s.cap(outer, [], 0, false);
  s.wall(outer, 0, top, true);
  s.cap(outer, [inner], top, true);
  s.wall(inner, floor, top, false);
  s.cap(inner, [], floor, true);
}

// handles: each one closes the lid's top face (at height z) around itself
export const HANDLES = [['none', 'No handle'], ['ball', 'Ball knob'], ['bar', 'Bar handle'], ['square', 'Square knob'], ['round', 'Round knob']];
function handle(s, p, top, z) {
  const S = p.handleSize, H = p.handleHeight;
  if (p.handle === 'square' || p.handle === 'round') {
    // a stem with a wider cap on it
    const make = (d) => (p.handle === 'round' ? circlePoints(d, 64) : roundedRect(d, d, 0));
    const stem = make(S * 0.42), cap = make(S), under = z + H * 0.7;
    s.cap(top, [stem], z, true);
    s.wall(stem, z, under, true);
    s.cap(cap, [stem], under, false);
    s.wall(cap, under, z + H, true);
    s.cap(cap, [], z + H, true);
  } else if (p.handle === 'ball') {
    const R = S / 2, a0 = -Math.asin(0.8), zc = z + 0.8 * R, rings = 18;
    let prev = circlePoints(1.2 * R, 48), pz = z;
    s.cap(top, [prev], z, true);
    for (let k = 1; k < rings; k++) {
      const a = a0 + (Math.PI / 2 - a0) * (k / rings);
      const ring = circlePoints(2 * R * Math.cos(a), 48), rz = zc + R * Math.sin(a);
      s.loft(prev, pz, ring, rz);
      prev = ring; pz = rz;
    }
    const pole = new THREE.Vector3(0, 0, zc + R);
    for (let i = 0; i < prev.length; i++) { const u = prev[i], v = prev[(i + 1) % prev.length]; s.tri(new THREE.Vector3(u.x, u.y, pz), new THREE.Vector3(v.x, v.y, pz), pole); }
  } else if (p.handle === 'bar') {
    // a round rod bent into an arch, both ends standing on the lid
    const r = Math.max(0.8, Math.min(S * 0.09, H * 0.22));
    const a = S / 2 - r, h = H - r, c = Math.max(r * 1.3, Math.min(a, h) * 0.6);
    const path = [{ x: -a, z: 0, tx: 0, tz: 1 }];
    for (let i = 0; i <= 10; i++) { const t = Math.PI - (i / 10) * (Math.PI / 2); path.push({ x: -a + c + c * Math.cos(t), z: h - c + c * Math.sin(t), tx: Math.sin(t), tz: -Math.cos(t) }); }
    for (let i = 0; i <= 10; i++) { const t = Math.PI / 2 - (i / 10) * (Math.PI / 2); path.push({ x: a - c + c * Math.cos(t), z: h - c + c * Math.sin(t), tx: Math.sin(t), tz: -Math.cos(t) }); }
    path.push({ x: a, z: 0, tx: 0, tz: -1 });
    const n = 24;
    // cross-section: e1 = +Y, e2 = tangent x e1
    const ring = (q) => Array.from({ length: n }, (_, i) => {
      const t = i / n * Math.PI * 2, sn = r * Math.sin(t);
      return new THREE.Vector3(q.x - q.tz * sn, r * Math.cos(t), z + q.z + q.tx * sn);
    });
    const rings = path.map(ring);
    const foot = (rg) => rg.map((v) => new THREE.Vector2(v.x, v.y));
    s.cap(top, [foot(rings[0]), foot(rings[rings.length - 1])], z, true);
    for (let k = 0; k + 1 < rings.length; k++) {
      const A = rings[k], B = rings[k + 1];
      if (A[0].distanceTo(B[0]) < 1e-6) continue;
      for (let i = 0; i < n; i++) { const j = (i + 1) % n; s.tri(A[i], A[j], B[j]); s.tri(A[i], B[j], B[i]); }
    }
  } else s.cap(top, [], z, true);
}

function makeBox(p, round) {
  const s = solid();
  const outer = footprint(p, round, 0);
  if (p.part !== 'lid') { cup(s, outer, footprint(p, round, p.wall), p.floor, p.height); return s.geometry(); }
  const lipOut = footprint(p, round, p.wall + p.clearance);
  const lipWall = Math.min(p.wall, (round ? p.diameter : Math.min(p.width, p.depth)) / 2 - p.wall - p.clearance - 0.5);
  const lipIn = footprint(p, round, p.wall + p.clearance + Math.max(0.4, lipWall));
  if (p.handle === 'none') {
    // no handle: lies top-down with the lip up, ready to print
    s.cap(outer, [], 0, false); s.wall(outer, 0, p.lidTop, true); s.cap(outer, [lipOut], p.lidTop, true);
    s.wall(lipOut, p.lidTop, p.lidTop + p.lip, true); s.cap(lipOut, [lipIn], p.lidTop + p.lip, true);
    s.wall(lipIn, p.lidTop, p.lidTop + p.lip, false); s.cap(lipIn, [], p.lidTop, true);
  } else {
    // with a handle: the way it sits on the box, lip down and handle up
    const top = p.lip + p.lidTop;
    s.cap(lipOut, [lipIn], 0, false); s.wall(lipOut, 0, p.lip, true); s.wall(lipIn, 0, p.lip, false);
    s.cap(lipIn, [], p.lip, false); s.cap(outer, [lipOut], p.lip, false); s.wall(outer, p.lip, top, true);
    handle(s, p, outer, top);
  }
  return s.geometry();
}

// fields / limits shared by the four box shapes
function boxShape(label, round, pair) {
  const size = round
    ? [['diameter', 'Outer Ø', 'xy'], ['innerDiameter', 'Inner Ø', 'xy'], ['height', 'Height', 'z']]
    : [['width', 'Outer width', 'x'], ['depth', 'Outer depth', 'y'], ['height', 'Height', 'z'], ['innerWidth', 'Inner width', 'x'], ['innerDepth', 'Inner depth', 'y']];
  const fields = [...size, ['wall', 'Wall thickness', 'xy'], ['floor', 'Floor thickness', 'z']];
  if (!round) fields.push(['radius', 'Corner radius', 'xy', 0]);
  if (pair) fields.push(['lidTop', 'Lid thickness', 'z'], ['lip', 'Lid lip height', 'z'], ['clearance', 'Lid fit gap', null, 0],
    ['handle', 'Lid handle', null, 0, 'select', HANDLES], ['handleSize', 'Handle width', 'xy'], ['handleHeight', 'Handle height', 'z']);
  const base = round ? { diameter: 40, innerDiameter: 36, height: 25 } : { width: 40, depth: 30, height: 20, innerWidth: 36, innerDepth: 26, radius: 3 };
  return {
    label, pair,
    defaults: { ...base, wall: 2, floor: 2, ...(pair ? { lidTop: 2, lip: 4, clearance: 0.2, handle: 'ball', handleSize: 12, handleHeight: 10, part: 'box' } : {}) },
    fields,
    // what stretching a linked box / lid with the scale handles changes (walls and fit stay as they are)
    stretch: { box: { width: 'x', depth: 'y', diameter: 'xy', height: 'z' }, lid: { width: 'x', depth: 'y', diameter: 'xy', lidTop: 'z', lip: 'z', handleHeight: 'z' } },
    hide: (p) => (p.handle === 'none' ? ['handleSize', 'handleHeight'] : p.handle === 'ball' ? ['handleHeight'] : []),
    // outer = inner + 2 * wall; changing an outer size keeps the wall
    link(p, changed) {
      let small;
      if (round) {
        p.diameter = Math.max(4, p.diameter);
        if (changed === 'innerDiameter') p.wall = (p.diameter - Math.min(Math.max(2, p.innerDiameter), p.diameter - 2 * MIN_WALL)) / 2;
        small = p.diameter;
      } else {
        p.width = Math.max(4, p.width); p.depth = Math.max(4, p.depth);
        if (changed === 'innerWidth') p.wall = (p.width - Math.min(Math.max(2, p.innerWidth), p.width - 2 * MIN_WALL)) / 2;
        if (changed === 'innerDepth') p.wall = (p.depth - Math.min(Math.max(2, p.innerDepth), p.depth - 2 * MIN_WALL)) / 2;
        small = Math.min(p.width, p.depth);
      }
      p.wall = Math.min(Math.max(MIN_WALL, p.wall), small / 2 - 1);
      if (round) p.innerDiameter = p.diameter - 2 * p.wall;
      else { p.innerWidth = p.width - 2 * p.wall; p.innerDepth = p.depth - 2 * p.wall; p.radius = Math.min(Math.max(0, p.radius), small / 2); }
      p.height = Math.max(1, p.height);
      p.floor = Math.min(Math.max(MIN_WALL, p.floor), p.height - 0.2);
      if (!pair) return;
      p.clearance = Math.min(Math.max(0, p.clearance), (small - 2 * p.wall) / 4);
      p.lidTop = Math.max(MIN_WALL, p.lidTop);
      p.lip = Math.min(Math.max(0.4, p.lip), Math.max(0.4, p.height - p.floor));
      p.handleSize = Math.min(Math.max(4, p.handleSize), Math.max(4, small * 0.9));
      p.handleHeight = Math.max(3, p.handleHeight);
    },
    make: (p) => makeBox(p, round),
  };
}

// Every primitive is built from named dimensions (mm). fields drive the Shape settings panel;
// axis says which way object scaling stretches a value; link() keeps related values consistent.
const MIN_WALL = 0.2;
export const SHAPES = {
  cube: {
    label: 'Cube',
    defaults: { width: 20, depth: 20, height: 20, radius: 0 },
    fields: [['width', 'Width', 'x'], ['depth', 'Depth', 'y'], ['height', 'Height', 'z'], ['radius', 'Corner radius', 'xy', 0]],
    link(p) { p.radius = Math.min(Math.max(0, p.radius), Math.min(p.width, p.depth, p.height) / 2 - 0.01); },
    make: (p) => p.radius > 0.01 ? new RoundedBoxGeometry(p.width, p.depth, p.height, 6, p.radius) : new THREE.BoxGeometry(p.width, p.depth, p.height),
  },
  box: boxShape('Box', false, false),
  boxlid: boxShape('Box + lid', false, true),
  roundbox: boxShape('Round box', true, false),
  roundlid: boxShape('Round + lid', true, true),
  cylinder: {
    label: 'Cylinder',
    defaults: { diameter: 20, height: 20, sides: 96 },
    fields: [['diameter', 'Diameter', 'xy'], ['height', 'Height', 'z'], ['sides', 'Sides', null, 3, 'int']],
    make: (p) => new THREE.CylinderGeometry(p.diameter / 2, p.diameter / 2, p.height, p.sides, 1).rotateX(Math.PI / 2),
  },
  sphere: {
    label: 'Sphere',
    defaults: { diameter: 20 },
    fields: [['diameter', 'Diameter', 'xyz']],
    make: (p) => new THREE.SphereGeometry(p.diameter / 2, 72, 36),
  },
  cone: {
    label: 'Cone',
    defaults: { bottom: 20, top: 0, height: 20, sides: 96 },
    fields: [['bottom', 'Bottom Ø', 'xy', 0], ['top', 'Top Ø', 'xy', 0], ['height', 'Height', 'z'], ['sides', 'Sides', null, 3, 'int']],
    link(p) { if (p.bottom < 0.1 && p.top < 0.1) p.bottom = 0.1; },
    make: (p) => new THREE.CylinderGeometry(p.top / 2, p.bottom / 2, p.height, p.sides, 1).rotateX(Math.PI / 2),
  },
  torus: {
    label: 'Torus',
    defaults: { outer: 27, inner: 13, thickness: 7 },
    fields: [['outer', 'Outer Ø', 'xy'], ['inner', 'Inner Ø (hole)', 'xy', 0], ['thickness', 'Ring thickness', 'z']],
    // outer = inner + 2 * thickness
    link(p, changed) {
      if (changed === 'outer') p.inner = Math.max(0, p.outer - 2 * p.thickness);
      else if (changed === 'inner') p.outer = p.inner + 2 * p.thickness;
      else p.inner = Math.max(0, p.outer - 2 * p.thickness);
      if (p.inner === 0) p.thickness = p.outer / 2;
    },
    make: (p) => new THREE.TorusGeometry((p.outer - p.thickness) / 2, p.thickness / 2, 36, 108),
  },
  pyramid: {
    label: 'Pyramid',
    defaults: { width: 20, height: 20, sides: 4 },
    fields: [['width', 'Base width', 'xy'], ['height', 'Height', 'z'], ['sides', 'Sides', null, 3, 'int']],
    link(p) { p.sides = Math.min(64, Math.max(3, Math.round(p.sides))); },
    // width = distance across the flats of the base
    make: (p) => new THREE.ConeGeometry(p.width / 2 / Math.cos(Math.PI / p.sides), p.height, p.sides, 1).rotateY(Math.PI / p.sides).rotateX(Math.PI / 2),
  },
  tube: {
    label: 'Tube',
    defaults: { outer: 20, inner: 14, wall: 3, height: 20 },
    fields: [['outer', 'Outer Ø', 'xy'], ['inner', 'Inner Ø', 'xy'], ['wall', 'Wall thickness', 'xy'], ['height', 'Height', 'z']],
    // outer = inner + 2 * wall; changing the outer keeps the wall
    link(p, changed) {
      if (changed === 'inner') { p.inner = Math.min(p.inner, p.outer - 2 * MIN_WALL); p.wall = (p.outer - p.inner) / 2; }
      else if (changed === 'wall') { p.wall = Math.min(Math.max(MIN_WALL, p.wall), p.outer / 2 - 0.05); p.inner = p.outer - 2 * p.wall; }
      else { p.wall = Math.min(p.wall, p.outer / 2 - 0.05); p.inner = p.outer - 2 * p.wall; }
    },
    make: (p) => {
      const sh = new THREE.Shape().absarc(0, 0, p.outer / 2, 0, Math.PI * 2, false);
      sh.holes.push(new THREE.Path().absarc(0, 0, p.inner / 2, 0, Math.PI * 2, true));
      return new THREE.ExtrudeGeometry(sh, { depth: p.height, bevelEnabled: false, curveSegments: 96 });
    },
  },
  wedge: {
    label: 'Wedge',
    defaults: { width: 20, depth: 20, height: 20 },
    fields: [['width', 'Width', 'x'], ['depth', 'Depth', 'y'], ['height', 'Height', 'z']],
    make: (p) => {
      const sh = new THREE.Shape([new THREE.Vector2(0, 0), new THREE.Vector2(p.width, 0), new THREE.Vector2(0, p.height)]);
      return new THREE.ExtrudeGeometry(sh, { depth: p.depth, bevelEnabled: false }).rotateX(Math.PI / 2);
    },
  },
  star: {
    label: 'Star',
    defaults: { outer: 24, inner: 11, points: 5, thickness: 5 },
    fields: [['outer', 'Outer Ø', 'xy'], ['inner', 'Inner Ø', 'xy'], ['points', 'Points', null, 3, 'int'], ['thickness', 'Thickness', 'z']],
    link(p) { p.inner = Math.min(p.inner, p.outer - 0.2); p.points = Math.min(64, Math.max(3, Math.round(p.points))); },
    make: (p) => new THREE.ExtrudeGeometry(starShape(p.outer / 2, p.inner / 2, p.points), { depth: p.thickness, bevelEnabled: false }),
  },
};

// params are remembered on the geometry, so undo and duplicate carry them along
export function makeShape(kind, params) {
  const p = { ...SHAPES[kind].defaults, ...(params || {}) };
  const g = tidy(SHAPES[kind].make(p));
  g.userData.params = { kind, ...p };
  return g;
}

// parsed fonts, one per font file (key = file path, '' = the default font)
const fontCache = new Map();
export async function loadFont(bytes, key = '') {
  if (fontCache.has(key)) return fontCache.get(key);
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const font = opentype.parse(u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength));
  fontCache.set(key, font);
  return font;
}
export const hasFont = (key = '') => fontCache.has(key);
export const cachedFont = (key = '') => fontCache.get(key);

// fetch + parse a font by file ('' = default), via the main process
export async function getFont(api, file = '') {
  if (fontCache.has(file)) return fontCache.get(file);
  const bytes = await api.loadFont(file || null);
  if (!bytes) throw new Error('That font could not be loaded');
  return loadFont(bytes, file);
}

// small 2D preview of text in a font, drawn from the real glyph outlines
export function drawFontPreview(canvas, font, text) {
  const g = canvas.getContext('2d');
  const W = canvas.width, H = canvas.height;
  g.clearRect(0, 0, W, H);
  if (!font || !text.trim()) return;
  let size = H * 0.7;
  const width = font.getAdvanceWidth(text, size);
  if (width > W * 0.94) size *= (W * 0.94) / width;
  const x = (W - font.getAdvanceWidth(text, size)) / 2;
  const p = font.getPath(text, x, H / 2 + size * 0.33, size);
  p.fill = '#e9efe9';
  p.draw(g);
}

export function makeText(font, text, size = 12, depth = 4) {
  const path = font.getPath(text, 0, 0, size);
  const shapes = [];
  let sp = new THREE.ShapePath();
  const flush = () => { if (sp.subPaths.length) shapes.push(...sp.toShapes(false)); sp = new THREE.ShapePath(); };
  // Each glyph contour; y flipped because opentype is y-down
  let glyphStart = true;
  for (const c of path.commands) {
    switch (c.type) {
      case 'M': if (glyphStart) { /* noop */ } sp.moveTo(c.x, -c.y); break;
      case 'L': sp.lineTo(c.x, -c.y); break;
      case 'Q': sp.quadraticCurveTo(c.x1, -c.y1, c.x, -c.y); break;
      case 'C': sp.bezierCurveTo(c.x1, -c.y1, c.x2, -c.y2, c.x, -c.y); break;
      case 'Z': break;
    }
  }
  flush();
  if (!shapes.length) return null;
  return tidy(new THREE.ExtrudeGeometry(shapes, { depth, bevelEnabled: false, curveSegments: 8 }));
}

function pathShapes(path) {
  const sp = new THREE.ShapePath();
  for (const c of path.commands) {
    if (c.type === 'M') sp.moveTo(c.x, -c.y);
    else if (c.type === 'L') sp.lineTo(c.x, -c.y);
    else if (c.type === 'Q') sp.quadraticCurveTo(c.x1, -c.y1, c.x, -c.y);
    else if (c.type === 'C') sp.bezierCurveTo(c.x1, -c.y1, c.x2, -c.y2, c.x, -c.y);
  }
  return sp.subPaths.length ? sp.toShapes(false) : [];
}

// Text bent along an arc. bend = total sweep in degrees: > 0 arches up (like the top of a badge),
// < 0 curves down (a smile). Each letter is placed and turned on the arc, so letters stay crisp.
export function makeCurvedText(font, text, size = 12, depth = 1, bend = 0) {
  if (Math.abs(bend) < 1) return makeText(font, text, size, depth);
  const scale = size / font.unitsPerEm;
  const glyphs = font.stringToGlyphs(text);
  const xs = []; let x = 0;
  glyphs.forEach((g, i) => {
    xs.push(x);
    x += (g.advanceWidth || 0) * scale;
    if (i < glyphs.length - 1) x += font.getKerningValue(g, glyphs[i + 1]) * scale;
  });
  const W = x;
  if (!(W > 0)) return null;
  const sweep = THREE.MathUtils.degToRad(Math.min(340, Math.abs(bend)));
  const R = W / sweep;
  const up = bend > 0;
  const parts = [];
  glyphs.forEach((g, i) => {
    const shapes = pathShapes(g.getPath(0, 0, size));
    if (!shapes.length) return;
    const adv = (g.advanceWidth || 0) * scale;
    const geo = new THREE.ExtrudeGeometry(shapes, { depth, bevelEnabled: false, curveSegments: 8 });
    geo.translate(-adv / 2, 0, 0); // turn each letter about its own middle
    const th = (xs[i] + adv / 2 - W / 2) / R;
    if (up) geo.rotateZ(-th).translate(R * Math.sin(th), R * Math.cos(th) - R, 0);
    else geo.rotateZ(th).translate(R * Math.sin(th), R - R * Math.cos(th), 0);
    parts.push(tidy(geo.index ? geo.toNonIndexed() : geo));
  });
  if (!parts.length) return null;
  return mergeGeometries(parts, false);
}

// little 2D details for inlays, size = overall width in mm
export const DETAIL_SHAPES = {
  circle: { label: 'Circle', shape: (s) => new THREE.Shape().absarc(0, 0, s / 2, 0, Math.PI * 2, false) },
  ring: { label: 'Ring', shape: (s) => { const sh = new THREE.Shape().absarc(0, 0, s / 2, 0, Math.PI * 2, false); sh.holes.push(new THREE.Path().absarc(0, 0, s * 0.32, 0, Math.PI * 2, true)); return sh; } },
  square: { label: 'Square', shape: (s) => new THREE.Shape([[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => new THREE.Vector2(x * s / 2, y * s / 2))) },
  rounded: { label: 'Rounded', shape: (s) => { const r = s * 0.2, h = s / 2, sh = new THREE.Shape(); sh.moveTo(-h + r, -h); sh.lineTo(h - r, -h); sh.absarc(h - r, -h + r, r, -Math.PI / 2, 0); sh.lineTo(h, h - r); sh.absarc(h - r, h - r, r, 0, Math.PI / 2); sh.lineTo(-h + r, h); sh.absarc(-h + r, h - r, r, Math.PI / 2, Math.PI); sh.lineTo(-h, -h + r); sh.absarc(-h + r, -h + r, r, Math.PI, Math.PI * 1.5); return sh; } },
  triangle: { label: 'Triangle', shape: (s) => new THREE.Shape([[0, 0.5], [-0.5, -0.366], [0.5, -0.366]].map(([x, y]) => new THREE.Vector2(x * s, y * s + s * 0.067))) },
  star: { label: 'Star', shape: (s) => starShape(s / 2, s * 0.2, 5) },
  heart: { label: 'Heart', shape: (s) => { const k = s / 28, sh = new THREE.Shape(); sh.moveTo(0, -12 * k); sh.bezierCurveTo(-4 * k, -8 * k, -14 * k, -2 * k, -14 * k, 5 * k); sh.bezierCurveTo(-14 * k, 11 * k, -8 * k, 14 * k, -4 * k, 13 * k); sh.bezierCurveTo(-1.5 * k, 12.4 * k, 0, 10 * k, 0, 8.5 * k); sh.bezierCurveTo(0, 10 * k, 1.5 * k, 12.4 * k, 4 * k, 13 * k); sh.bezierCurveTo(8 * k, 14 * k, 14 * k, 11 * k, 14 * k, 5 * k); sh.bezierCurveTo(14 * k, -2 * k, 4 * k, -8 * k, 0, -12 * k); return sh; } },
  hexagon: { label: 'Hexagon', shape: (s) => { const sh = new THREE.Shape(); for (let i = 0; i < 6; i++) { const a = i * Math.PI / 3; const p = [Math.cos(a) * s / 2, Math.sin(a) * s / 2]; i ? sh.lineTo(...p) : sh.moveTo(...p); } sh.closePath(); return sh; } },
  diamond: { label: 'Diamond', shape: (s) => new THREE.Shape([[0, 0.5], [0.35, 0], [0, -0.5], [-0.35, 0]].map(([x, y]) => new THREE.Vector2(x * s, y * s))) },
};

export function makeDetail(kind, size, depth) {
  return tidy(new THREE.ExtrudeGeometry(DETAIL_SHAPES[kind].shape(size), { depth, bevelEnabled: false, curveSegments: 48 }));
}
