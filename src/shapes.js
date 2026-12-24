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

// ---------- box (open container) with an optional lid ----------
const LID_GAP = 5; // space between the box and its lid as they lie on the plate

// rounded rectangle, counter-clockwise, centred on 0,0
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

// One closed solid: a slab (outline `base`, up to height t) carrying a ring wall (outer / inner) up to z = top.
// The box is a floor with its wall; the lid is its top plate with the lip that fits inside the box.
function cupTriangles(out, base, outer, inner, t, top, cx) {
  const tri = (a, b, c) => out.push(a.x + cx, a.y, a.z, b.x + cx, b.y, b.z, c.x + cx, c.y, c.z);
  const at = (p, z) => new THREE.Vector3(p.x, p.y, z);
  const wall = (ring, z0, z1, outward) => {
    ring.forEach((p, i) => {
      const q = ring[(i + 1) % ring.length];
      const [a, b] = outward ? [p, q] : [q, p];
      tri(at(a, z0), at(b, z0), at(b, z1));
      tri(at(a, z0), at(b, z1), at(a, z1));
    });
  };
  const cap = (ring, hole, z, up) => {
    const contour = ring.slice(), holes = hole ? [hole.slice().reverse()] : [];
    const faces = THREE.ShapeUtils.triangulateShape(contour, holes);
    const all = contour.concat(...holes);
    for (const [i, j, k] of faces) {
      const a = all[i], b = all[j], c = all[k];
      const ccw = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x) > 0;
      if (ccw === up) tri(at(a, z), at(b, z), at(c, z)); else tri(at(a, z), at(c, z), at(b, z));
    }
  };
  cap(base, null, 0, false); // underside
  if (base === outer) wall(outer, 0, top, true);
  else { wall(base, 0, t, true); cap(base, outer, t, true); wall(outer, t, top, true); }
  cap(outer, inner, top, true); // rim
  wall(inner, t, top, false);
  cap(inner, null, t, true); // floor of the cavity
}

function makeBox(p) {
  const out = [];
  const outer = roundedRect(p.width, p.depth, p.radius);
  const inner = roundedRect(p.innerWidth, p.innerDepth, p.radius - p.wall);
  cupTriangles(out, outer, outer, inner, p.floor, p.height, 0);
  if (p.lid) {
    // lid lies beside the box, top plate down and lip up, ready to print
    const lw = p.innerWidth - 2 * p.clearance, ld = p.innerDepth - 2 * p.clearance;
    const lipWall = Math.min(p.wall, lw / 2 - 0.5, ld / 2 - 0.5);
    const r = p.radius - p.wall - p.clearance;
    cupTriangles(out, roundedRect(p.width, p.depth, p.radius), roundedRect(lw, ld, r), roundedRect(lw - 2 * lipWall, ld - 2 * lipWall, r - lipWall),
      p.lidTop, p.lidTop + p.lip, p.width + LID_GAP);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(out, 3));
  return g; // not indexed: computeVertexNormals gives crisp flat faces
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
  box: {
    label: 'Box',
    defaults: { lid: true, width: 40, depth: 30, height: 20, innerWidth: 36, innerDepth: 26, wall: 2, floor: 2, radius: 3, lidTop: 2, lip: 4, clearance: 0.2 },
    fields: [['lid', 'With a lid', null, 0, 'bool'],
      ['width', 'Outer width', 'x'], ['depth', 'Outer depth', 'y'], ['height', 'Height', 'z'],
      ['innerWidth', 'Inner width', 'x'], ['innerDepth', 'Inner depth', 'y'], ['wall', 'Wall thickness', 'xy'], ['floor', 'Floor thickness', 'z'],
      ['radius', 'Corner radius', 'xy', 0], ['lidTop', 'Lid thickness', 'z'], ['lip', 'Lid lip height', 'z'], ['clearance', 'Lid fit gap', null, 0]],
    lidOnly: ['lidTop', 'lip', 'clearance'],
    // outer = inner + 2 * wall; changing an outer size keeps the wall
    link(p, changed) {
      const small = () => Math.min(p.width, p.depth);
      if (changed === 'innerWidth') { p.innerWidth = Math.min(Math.max(2, p.innerWidth), p.width - 2 * MIN_WALL); p.wall = (p.width - p.innerWidth) / 2; }
      else if (changed === 'innerDepth') { p.innerDepth = Math.min(Math.max(2, p.innerDepth), p.depth - 2 * MIN_WALL); p.wall = (p.depth - p.innerDepth) / 2; }
      p.width = Math.max(4, p.width); p.depth = Math.max(4, p.depth); p.height = Math.max(1, p.height);
      p.wall = Math.min(Math.max(MIN_WALL, p.wall), small() / 2 - 1);
      p.innerWidth = p.width - 2 * p.wall; p.innerDepth = p.depth - 2 * p.wall;
      p.floor = Math.min(Math.max(MIN_WALL, p.floor), p.height - 0.2);
      p.radius = Math.min(Math.max(0, p.radius), small() / 2);
      p.clearance = Math.min(Math.max(0, p.clearance), Math.min(p.innerWidth, p.innerDepth) / 4);
      p.lidTop = Math.max(MIN_WALL, p.lidTop);
      p.lip = Math.min(Math.max(0.4, p.lip), Math.max(0.4, p.height - p.floor));
    },
    // the lid sits to the right of the box, so the middle of the whole thing is this far from the box's
    offset: (p) => (p.lid ? (p.width + LID_GAP) / 2 : 0),
    make: makeBox,
  },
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
