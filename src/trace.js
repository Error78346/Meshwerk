// Image / icon / SVG -> 3D: marching squares on a coverage grid, loops linked,
// simplified, nested into shapes-with-holes and extruded. Runs on a worker core.
import { Shape, Path, Vector2, ExtrudeGeometry } from 'three';

// values: Uint8Array (w*h), 0..255 coverage; threshold 0..1
export function traceGeometry({ values, w, h, threshold = 0.5, size = 50, depth = 3 }) {
  const W = w + 2, H = h + 2;
  const v = (x, y) => (x < 1 || y < 1 || x > w || y > h) ? 0 : values[(y - 1) * w + (x - 1)] / 255;
  const t = Math.min(0.99, Math.max(0.01, threshold));

  const pts = new Map(); // edge id -> [x, y]
  const adj = new Map(); // edge id -> [neighbour ids]
  const hId = (x, y) => (y * W + x) * 2;      // edge (x,y)-(x+1,y)
  const vId = (x, y) => (y * W + x) * 2 + 1;  // edge (x,y)-(x,y+1)
  const lerp = (v0, v1) => (t - v0) / ((v1 - v0) || 1e-9);
  function point(id, x, y, horiz, v0, v1) {
    if (!pts.has(id)) pts.set(id, horiz ? [x + lerp(v0, v1), y] : [x, y + lerp(v0, v1)]);
    return id;
  }
  function link(a, b) {
    let l = adj.get(a); if (!l) adj.set(a, l = []); l.push(b);
    l = adj.get(b); if (!l) adj.set(b, l = []); l.push(a);
  }

  for (let y = 0; y < H - 1; y++) {
    for (let x = 0; x < W - 1; x++) {
      const a = v(x, y), b = v(x + 1, y), c = v(x + 1, y + 1), d = v(x, y + 1);
      const ia = a >= t, ib = b >= t, ic = c >= t, id = d >= t;
      const n = ia + ib + ic + id;
      if (n === 0 || n === 4) continue;
      const T = ia !== ib ? point(hId(x, y), x, y, true, a, b) : -1;
      const B = id !== ic ? point(hId(x, y + 1), x, y + 1, true, d, c) : -1;
      const L = ia !== id ? point(vId(x, y), x, y, false, a, d) : -1;
      const R = ib !== ic ? point(vId(x + 1, y), x + 1, y, false, b, c) : -1;
      const cross = [T, R, B, L].filter((e) => e >= 0);
      if (cross.length === 2) { link(cross[0], cross[1]); continue; }
      // saddle: decide by the centre value
      const centerIn = (a + b + c + d) / 4 >= t;
      if (ia && ic) { if (centerIn) { link(T, R); link(L, B); } else { link(T, L); link(R, B); } }
      else { if (centerIn) { link(T, L); link(R, B); } else { link(T, R); link(L, B); } }
    }
  }

  // walk loops
  const loops = [];
  const used = new Set();
  for (const start of adj.keys()) {
    if (used.has(start)) continue;
    const loop = [];
    let prev = -1, cur = start;
    for (let guard = 0; guard < 5e6; guard++) {
      used.add(cur);
      const p = pts.get(cur);
      loop.push([p[0] - 1, p[1] - 1]); // remove padding
      const nb = adj.get(cur);
      const next = nb[0] !== prev ? nb[0] : nb[1];
      prev = cur; cur = next;
      if (cur === start || cur === undefined || used.has(cur)) break;
    }
    if (loop.length >= 3) loops.push(loop);
  }

  // simplify (Douglas-Peucker) and drop specks
  const simple = [];
  for (const l of loops) {
    const s = dpClosed(l, 0.35);
    if (s.length >= 3 && Math.abs(area(s)) >= 3) simple.push(s);
  }
  if (!simple.length) throw new Error('Nothing to trace. Try moving the threshold or turning on Invert.');

  // nesting depth -> solid (even) or hole (odd)
  const scale = size / Math.max(w, h);
  const info = simple.map((l) => ({ l, a: Math.abs(area(l)), depth: 0, parent: null }));
  for (const A of info) {
    let best = null;
    for (const B of info) {
      if (A === B || B.a <= A.a) continue;
      if (pointInPoly(A.l[0], B.l)) { A.depth++; if (!best || B.a < best.a) best = B; }
    }
    A.parent = best;
  }
  const toWorld = (p) => new Vector2((p[0] - w / 2) * scale, (h / 2 - p[1]) * scale);
  const shapes = new Map();
  for (const I of info.filter((i) => i.depth % 2 === 0)) {
    let p = I.l.map(toWorld);
    if (signedArea(p) < 0) p.reverse(); // solids counter-clockwise
    shapes.set(I, new Shape(p));
  }
  for (const I of info.filter((i) => i.depth % 2 === 1)) {
    const sh = I.parent && shapes.get(I.parent);
    if (!sh) continue;
    let p = I.l.map(toWorld);
    if (signedArea(p) > 0) p.reverse(); // holes clockwise
    sh.holes.push(new Path(p));
  }
  const g = new ExtrudeGeometry([...shapes.values()], { depth, bevelEnabled: false, curveSegments: 1 });
  for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal') g.deleteAttribute(k);
  g.clearGroups();
  return g;
}

function area(l) { let s = 0; for (let i = 0, j = l.length - 1; i < l.length; j = i++) s += (l[j][0] - l[i][0]) * (l[j][1] + l[i][1]); return s / 2; }
function signedArea(p) { let s = 0; for (let i = 0, j = p.length - 1; i < p.length; j = i++) s += p[j].x * p[i].y - p[i].x * p[j].y; return s / 2; }
function pointInPoly(pt, poly) {
  let inside = false; const [x, y] = pt;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], yi = poly[i][1], xj = poly[j][0], yj = poly[j][1];
    if (((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / ((yj - yi) || 1e-12) + xi)) inside = !inside;
  }
  return inside;
}
function dp(points, tol) {
  if (points.length < 3) return points;
  const keep = new Uint8Array(points.length); keep[0] = keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop();
    const [ax, ay] = points[s], [bx, by] = points[e];
    const dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy) || 1e-9;
    let maxD = 0, idx = -1;
    for (let i = s + 1; i < e; i++) {
      const d = Math.abs(dy * points[i][0] - dx * points[i][1] + bx * ay - by * ax) / len;
      if (d > maxD) { maxD = d; idx = i; }
    }
    if (maxD > tol && idx > 0) { keep[idx] = 1; stack.push([s, idx], [idx, e]); }
  }
  return points.filter((_, i) => keep[i]);
}
function dpClosed(loop, tol) {
  // split at the point farthest from the first one so both halves are open polylines
  let far = 0, fd = -1;
  for (let i = 1; i < loop.length; i++) { const d = (loop[i][0] - loop[0][0]) ** 2 + (loop[i][1] - loop[0][1]) ** 2; if (d > fd) { fd = d; far = i; } }
  const a = dp(loop.slice(0, far + 1), tol);
  const b = dp([...loop.slice(far), loop[0]], tol);
  return [...a.slice(0, -1), ...b.slice(0, -1)];
}
