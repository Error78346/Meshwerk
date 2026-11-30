// Primitive generators. Everything is Z-up, millimetres.
import * as THREE from 'three';
import opentype from 'opentype.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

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

export const SHAPES = {
  cube: { label: 'Cube', make: () => new THREE.BoxGeometry(20, 20, 20) },
  cylinder: { label: 'Cylinder', make: () => new THREE.CylinderGeometry(10, 10, 20, 96, 1).rotateX(Math.PI / 2) },
  sphere: { label: 'Sphere', make: () => new THREE.SphereGeometry(10, 72, 36) },
  cone: { label: 'Cone', make: () => new THREE.CylinderGeometry(0, 10, 20, 96, 1).rotateX(Math.PI / 2) },
  torus: { label: 'Torus', make: () => new THREE.TorusGeometry(10, 3.5, 36, 108) },
  pyramid: { label: 'Pyramid', make: () => new THREE.ConeGeometry(14.14, 20, 4, 1).rotateY(Math.PI / 4).rotateX(Math.PI / 2) },
  tube: {
    label: 'Tube',
    make: () => {
      const sh = new THREE.Shape().absarc(0, 0, 10, 0, Math.PI * 2, false);
      sh.holes.push(new THREE.Path().absarc(0, 0, 7, 0, Math.PI * 2, true));
      return new THREE.ExtrudeGeometry(sh, { depth: 20, bevelEnabled: false, curveSegments: 96 });
    },
  },
  wedge: {
    label: 'Wedge',
    make: () => {
      const sh = new THREE.Shape([new THREE.Vector2(0, 0), new THREE.Vector2(20, 0), new THREE.Vector2(0, 20)]);
      return new THREE.ExtrudeGeometry(sh, { depth: 20, bevelEnabled: false }).rotateX(Math.PI / 2);
    },
  },
  star: { label: 'Star', make: () => new THREE.ExtrudeGeometry(starShape(12, 5.5, 5), { depth: 5, bevelEnabled: false }) },
};

export function makeShape(kind) {
  return tidy(SHAPES[kind].make());
}

let fontCache = null;
export async function loadFont(bytes) {
  if (fontCache) return fontCache;
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  fontCache = opentype.parse(u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength));
  return fontCache;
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
