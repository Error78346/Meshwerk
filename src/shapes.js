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
