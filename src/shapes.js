// Primitive generators. Everything is Z-up, millimetres.
import * as THREE from 'three';
import opentype from 'opentype.js';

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
