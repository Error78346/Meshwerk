// Meshwerk compute worker. The app runs one of these per CPU core and splits
// heavy jobs across them; every result comes back centred with its BVH built,
// so the UI thread never does any O(triangles) work.
import { BufferGeometry, BufferAttribute, Matrix4, BoxGeometry, Box3, Vector3, Quaternion } from 'three';
import { Brush, Evaluator, ADDITION, SUBTRACTION, INTERSECTION } from 'three-bvh-csg';
import { MeshBVH } from 'three-mesh-bvh';
import { mergeVertices, mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { MeshoptSimplifier } from 'three/addons/libs/meshopt_simplifier.module.js';
import { zipSync, strToU8 } from 'fflate';
import { readBambu, writeBambu } from './bambu.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { PLYLoader } from 'three/addons/loaders/PLYLoader.js';
import { traceGeometry } from './trace.js';

const evaluator = new Evaluator();
evaluator.attributes = ['position', 'normal'];
evaluator.useGroups = false;

let currentId = 0;
const progress = (value, label) => postMessage({ id: currentId, progress: value, label });

function toGeometry(item) {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(item.position, 3));
  if (item.normal) g.setAttribute('normal', new BufferAttribute(item.normal, 3));
  if (item.index) g.setIndex(new BufferAttribute(item.index, 1));
  if (!item.normal) g.computeVertexNormals();
  return g;
}

function brushFrom(item) {
  const b = new Brush(toGeometry(item));
  if (item.matrix) new Matrix4().fromArray(item.matrix).decompose(b.position, b.quaternion, b.scale);
  b.updateMatrixWorld(true);
  return b;
}

// world-space, non-indexed arrays (intermediate results)
function pack(geometry) {
  const g = geometry.index ? geometry.toNonIndexed() : geometry;
  if (!g.attributes.normal) g.computeVertexNormals();
  return { position: new Float32Array(g.attributes.position.array), normal: new Float32Array(g.attributes.normal.array) };
}

// final results: centre around the bbox and build the BVH here, off the UI thread
function finalize(r) {
  const pos = r.position;
  const box = new Box3();
  const v = new Vector3();
  for (let i = 0; i < pos.length; i += 3) { v.set(pos[i], pos[i + 1], pos[i + 2]); box.expandByPoint(v); }
  const c = new Vector3(); box.getCenter(c);
  for (let i = 0; i < pos.length; i += 3) { pos[i] -= c.x; pos[i + 1] -= c.y; pos[i + 2] -= c.z; }
  const g = toGeometry(r);
  const bvh = new MeshBVH(g);
  const data = MeshBVH.serialize(bvh, { cloneBuffers: false });
  return { ...r, center: [c.x, c.y, c.z], bvh: data };
}

function transfer(results) {
  const t = new Set();
  for (const r of results) {
    if (r.position) t.add(r.position.buffer);
    if (r.normal) t.add(r.normal.buffer);
    if (r.bvh) {
      for (const root of r.bvh.roots) t.add(root);
      for (const v of Object.values(r.bvh)) if (ArrayBuffer.isView(v)) t.add(v.buffer);
    }
  }
  return [...t];
}

// ---------- CSG: one pairwise (or n-ary) step ----------
const OPS = { union: ADDITION, subtract: SUBTRACTION, intersect: INTERSECTION };
function csg({ op, items, final }) {
  let acc = brushFrom(items[0]);
  for (let i = 1; i < items.length; i++) {
    progress((i - 0.5) / (items.length - 1));
    const r = evaluator.evaluate(acc, brushFrom(items[i]), OPS[op]);
    r.updateMatrixWorld(true);
    acc = r;
  }
  // three-bvh-csg returns the result in the first brush's own frame: bring it back to world space
  const out = pack(worldGeometry(acc));
  if (!out.position.length) throw new Error('The result is empty (the objects might not overlap).');
  progress(0.95);
  return [final ? finalize(out) : out];
}

function worldGeometry(brush) {
  brush.updateMatrixWorld(true);
  const g = brush.geometry.clone();
  g.applyMatrix4(brush.matrixWorld);
  return g;
}

// ---------- Split: one side per job (top and bottom run on two cores) ----------
// the cut plane: `point` + `normal` (any angle), or just `z` for a flat cut. "top" = the side the normal points to.
function split({ item, z, point, normal, part }) {
  progress(0.05);
  const src = brushFrom(item);
  const box = new Box3().setFromBufferAttribute(src.geometry.attributes.position).applyMatrix4(src.matrixWorld);
  const size = new Vector3(); box.getSize(size);
  const big = Math.max(size.x, size.y, size.z) * 4 + 100;
  const center = new Vector3(); box.getCenter(center);
  const n = normal ? new Vector3().fromArray(normal).normalize() : new Vector3(0, 0, 1);
  const at = point ? new Vector3().fromArray(point) : new Vector3(center.x, center.y, z);
  // centre the cutter on the object's centre projected onto the plane, so it always covers it, whatever the angle
  at.copy(center.clone().sub(n.clone().multiplyScalar(n.dot(center.clone().sub(at)))));
  const cutterGeo = new BoxGeometry(big, big, big);
  cutterGeo.deleteAttribute('uv');
  // bake the tilt into the cutter's vertices (a rotated brush matrix comes back rotated in the result)
  const q = new Quaternion().setFromUnitVectors(new Vector3(0, 0, 1), n);
  cutterGeo.applyMatrix4(new Matrix4().compose(at.clone().add(n.clone().multiplyScalar(big / 2)), q, new Vector3(1, 1, 1)));
  const cutter = new Brush(cutterGeo);
  cutter.updateMatrixWorld(true);
  progress(0.3);
  const res = evaluator.evaluate(src, cutter, part === 'top' ? INTERSECTION : SUBTRACTION);
  const p = pack(worldGeometry(res));
  if (!p.position.length) return [];
  progress(0.9);
  return [{ ...finalize(p), part }];
}

// ---------- the separate bodies a mesh is made of (after something has been cut right through) ----------
// Returns [] when it is still all one piece. Specks under half a cubic millimetre are left out.
function pieces({ item }) {
  const P = item.position, index = item.index;
  const count = index ? index.length : P.length / 3;
  const ids = new Map(), parent = [], corner = new Int32Array(count);
  const find = (a) => { while (parent[a] !== a) a = parent[a] = parent[parent[a]]; return a; };
  for (let i = 0; i < count; i++) {
    const v = index ? index[i] : i;
    const key = `${Math.round(P[v * 3] * 1000)},${Math.round(P[v * 3 + 1] * 1000)},${Math.round(P[v * 3 + 2] * 1000)}`;
    let id = ids.get(key);
    if (id === undefined) { id = parent.length; parent.push(id); ids.set(key, id); }
    corner[i] = id;
    if (i % 3) parent[find(id)] = find(corner[i - (i % 3)]);
  }
  const bodies = new Map();
  for (let t = 0; t < count; t += 3) {
    const root = find(corner[t]);
    let b = bodies.get(root);
    if (!b) bodies.set(root, b = { tris: [], volume: 0, box: new Box3() });
    b.tris.push(t);
    const [a, c, d] = [0, 1, 2].map((k) => new Vector3().fromArray(P, (index ? index[t + k] : t + k) * 3));
    b.box.expandByPoint(a).expandByPoint(c).expandByPoint(d);
    b.volume += a.dot(c.cross(d)) / 6;
  }
  const solids = [...bodies.values()].filter((b) => b.volume > 0.5).sort((x, y) => y.volume - x.volume);
  if (solids.length < 2) return [];
  // an inward-facing surface is a hollow inside one of the solids: it goes with that one
  for (const hole of bodies.values()) {
    if (hole.volume >= -0.5) continue;
    const host = [...solids].reverse().find((s) => s.box.containsBox(hole.box));
    if (host) for (const t of hole.tris) host.tris.push(t);
  }
  return solids.map((b) => {
    const position = new Float32Array(b.tris.length * 9);
    b.tris.forEach((t, n) => { for (let k = 0; k < 3; k++) { const v = index ? index[t + k] : t + k; position.set(P.subarray(v * 3, v * 3 + 3), n * 9 + k * 3); } });
    const g = toGeometry({ position });
    return finalize({ position, normal: g.attributes.normal.array });
  });
}

// ---------- Simplify (meshoptimizer, WASM) ----------
async function simplify({ item, ratio }) {
  progress(0.05);
  await MeshoptSimplifier.ready;
  let g = toGeometry(item);
  g.deleteAttribute('normal');
  g = mergeVertices(g, 1e-5);
  const pos = g.attributes.position.array;
  const idx = new Uint32Array(g.index.array);
  const target = Math.max(3, Math.floor((idx.length / 3) * ratio) * 3);
  progress(0.4);
  const [newIdx] = MeshoptSimplifier.simplify(idx, pos, 3, target, 0.05, ['LockBorder']);
  progress(0.8);
  const ng = new BufferGeometry();
  ng.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  ng.setIndex(new BufferAttribute(newIdx, 1));
  const flat = ng.toNonIndexed();
  flat.computeVertexNormals();
  return [finalize({ position: flat.attributes.position.array, normal: flat.attributes.normal.array })];
}

// ---------- Repair: weld, drop degenerate/duplicate triangles, fix normals ----------
function repair({ item }) {
  progress(0.1);
  let g = toGeometry(item);
  g.deleteAttribute('normal');
  g = mergeVertices(g, 1e-4);
  const pos = g.attributes.position.array;
  const idx = g.index.array;
  const keep = [];
  let removed = 0;
  progress(0.5);
  const seen = new Set();
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i], b = idx[i + 1], c = idx[i + 2];
    if (a === b || b === c || a === c) { removed++; continue; }
    const ax = pos[a * 3], ay = pos[a * 3 + 1], az = pos[a * 3 + 2];
    const ux = pos[b * 3] - ax, uy = pos[b * 3 + 1] - ay, uz = pos[b * 3 + 2] - az;
    const vx = pos[c * 3] - ax, vy = pos[c * 3 + 1] - ay, vz = pos[c * 3 + 2] - az;
    const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
    if (cx * cx + cy * cy + cz * cz < 1e-14) { removed++; continue; }
    const s = a < b ? (b < c ? `${a},${b},${c}` : a < c ? `${a},${c},${b}` : `${c},${a},${b}`) : (a < c ? `${b},${a},${c}` : b < c ? `${b},${c},${a}` : `${c},${b},${a}`);
    if (seen.has(s)) { removed++; continue; }
    seen.add(s);
    keep.push(a, b, c);
  }
  const ng = new BufferGeometry();
  ng.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  ng.setIndex(keep);
  const flat = ng.toNonIndexed();
  flat.computeVertexNormals();
  return [{ ...finalize({ position: flat.attributes.position.array, normal: flat.attributes.normal.array }), removed }];
}

// ---------- index geometry made on the UI thread (shapes, text) ----------
function prep({ item }) {
  const g = toGeometry(item);
  return [finalize(pack(g))];
}

// ---------- 3MF writer: objects are encoded in parallel, then packed ----------
const r4 = (v) => { const n = Math.round(v * 10000) / 10000; return n === 0 ? 0 : n; };
const esc = (s) => String(s).replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));

// local mesh + matrix -> world-space, non-indexed positions with correct winding
function worldPositions(o) {
  let g = toGeometry(o);
  if (g.index) g = g.toNonIndexed();
  if (o.matrix) {
    const M = new Matrix4().fromArray(o.matrix);
    g.applyMatrix4(M);
    if (M.determinant() < 0) {
      const a = g.attributes.position.array;
      for (let i = 0; i < a.length; i += 9) for (let k = 0; k < 3; k++) { const t = a[i + 3 + k]; a[i + 3 + k] = a[i + 6 + k]; a[i + 6 + k] = t; }
    }
  }
  return g.attributes.position.array;
}

// ----- colours and textures (3MF materials extension) -----
// Per-corner properties: a triangle says which colour / uv entry each corner uses, so welded
// vertices can keep different colours. Ids: 1 = basematerials, objects 2.., then
//   colorgroup / texture2dgroup of object oi: LOOK_BASE + oi * 4096 (+ 1 + material index), textures: TEX_BASE + n
const LOOK_BASE = 1000000, TEX_BASE = 500000;
const srgbOf = (c) => { c = Math.min(1, Math.max(0, c)); return c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055; };
const linearOf = (c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
const byte = (c) => Math.round(Math.min(1, Math.max(0, c)) * 255).toString(16).padStart(2, '0');
const hexRgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);

function objXmlLook({ o, oi, ox, oy }) {
  const look = o.appearance;
  const pos = worldPositions(o);
  const nTri = pos.length / 9;
  // worldPositions swaps corners 2 and 3 of mirrored objects; the per-corner data follows
  if (o.matrix && new Matrix4().fromArray(o.matrix).determinant() < 0) {
    for (const [arr, k] of [[look.uv, 2], [look.color, 3]]) {
      if (!arr) continue;
      for (let i = 0; i < arr.length; i += 3 * k) for (let j = 0; j < k; j++) { const t = arr[i + k + j]; arr[i + k + j] = arr[i + 2 * k + j]; arr[i + 2 * k + j] = t; }
    }
  }
  const triMat = new Int32Array(nTri);
  for (const gr of look.groups.length ? look.groups : [{ start: 0, count: nTri * 3, materialIndex: 0 }]) {
    for (let t = Math.floor(gr.start / 3); t < Math.min(nTri, Math.floor((gr.start + gr.count) / 3)); t++) triMat[t] = gr.materialIndex || 0;
  }
  const base = LOOK_BASE + oi * 4096;
  const colors = [], colorIdx = new Map();
  const colorOf = (rgb) => {
    const key = rgb.map((c) => byte(srgbOf(c))).join('');
    let id = colorIdx.get(key);
    if (id === undefined) { id = colors.length; colorIdx.set(key, id); colors.push(key); }
    return id;
  };
  const solids = [], solidIdx = new Map(); // plain-colour materials stay materials (basematerials)
  const solidOf = (hex) => { let id = solidIdx.get(hex); if (id === undefined) { id = solids.length; solidIdx.set(hex, id); solids.push(hex); } return id; };
  const texGroups = new Map(); // material index -> { coords: [], map }
  const coordOf = (mi, u, v) => {
    let g = texGroups.get(mi);
    if (!g) texGroups.set(mi, (g = { coords: [], map: new Map() }));
    const key = u.toFixed(6) + '_' + v.toFixed(6);
    let id = g.map.get(key);
    if (id === undefined) { id = g.coords.length; g.map.set(key, id); g.coords.push([u, v]); }
    return id;
  };

  const map = new Map(), verts = [], ids = new Uint32Array(pos.length / 3);
  for (let i = 0, v = 0; i < pos.length; i += 3, v++) {
    const x = r4(pos[i] + ox), y = r4(pos[i + 1] + oy), z = r4(pos[i + 2]);
    const key = x + '_' + y + '_' + z;
    let id = map.get(key);
    if (id === undefined) { id = verts.length / 3; map.set(key, id); verts.push(x, y, z); }
    ids[v] = id;
  }
  const chunk = [`<object id="${oi + 2}" name="${esc(o.name)}" type="model" pid="1" pindex="${oi}">\n<mesh>\n<vertices>\n`];
  for (let i = 0; i < verts.length; i += 3) chunk.push(`<vertex x="${verts[i]}" y="${verts[i + 1]}" z="${verts[i + 2]}"/>\n`);
  chunk.push('</vertices>\n<triangles>\n');
  for (let t = 0; t < nTri; t++) {
    const a = ids[t * 3], b = ids[t * 3 + 1], c = ids[t * 3 + 2];
    if (a === b || b === c || a === c) continue;
    const mi = triMat[t], mat = look.materials[mi] || look.materials[0];
    let pid, p;
    if (mat.texture !== null && mat.texture !== undefined && look.uv) {
      pid = base + 1 + mi;
      p = [0, 1, 2].map((k) => {
        const u = look.uv[(t * 3 + k) * 2], v = look.uv[(t * 3 + k) * 2 + 1];
        return coordOf(mi, Number.isFinite(u) ? u : 0, Number.isFinite(v) ? (mat.flipV ? 1 - v : v) : 0);
      });
    } else if (mat.vertexColors && look.color) {
      pid = base;
      const m = hexRgb(mat.color).map(linearOf);
      p = [0, 1, 2].map((k) => colorOf([0, 1, 2].map((j) => look.color[(t * 3 + k) * 3 + j] * m[j])));
    } else {
      pid = base + 4095;
      p = [solidOf(mat.color)];
    }
    chunk.push(p.length === 1 ? `<triangle v1="${a}" v2="${b}" v3="${c}" pid="${pid}" p1="${p[0]}"/>\n`
      : `<triangle v1="${a}" v2="${b}" v3="${c}" pid="${pid}" p1="${p[0]}" p2="${p[1]}" p3="${p[2]}"/>\n`);
  }
  chunk.push('</triangles>\n</mesh>\n</object>\n');
  const res = [];
  if (solids.length) res.push(`<basematerials id="${base + 4095}">\n${solids.map((h, n) => `<base name="Material ${n + 1}" displaycolor="${h.toUpperCase()}FF"/>\n`).join('')}</basematerials>\n`);
  if (colors.length) res.push(`<m:colorgroup id="${base}">\n${colors.map((h) => `<m:color color="#${h}FF"/>\n`).join('')}</m:colorgroup>\n`);
  for (const [mi, g] of texGroups) {
    res.push(`<m:texture2dgroup id="${base + 1 + mi}" texid="${TEX_BASE + look.materials[mi].texture}">\n${g.coords.map(([u, v]) => `<m:tex2coord u="${+u.toFixed(6)}" v="${+v.toFixed(6)}"/>\n`).join('')}</m:texture2dgroup>\n`);
  }
  progress(0.95);
  return { bytes: strToU8(chunk.join('')), res: strToU8(res.join('')) };
}

function objXml({ o, oi, ox, oy }) {
  if (o.appearance) return objXmlLook({ o, oi, ox, oy });
  const pos = worldPositions(o);
  const map = new Map();
  const verts = [];
  const tris = new Uint32Array(pos.length / 3);
  const step = Math.max(1, Math.floor(pos.length / 30));
  for (let i = 0, v = 0; i < pos.length; i += 3, v++) {
    if (i % step < 3) progress(0.8 * i / pos.length);
    const x = r4(pos[i] + ox), y = r4(pos[i + 1] + oy), z = r4(pos[i + 2]);
    const key = x + '_' + y + '_' + z;
    let id = map.get(key);
    if (id === undefined) { id = verts.length / 3; map.set(key, id); verts.push(x, y, z); }
    tris[v] = id;
  }
  const chunk = [];
  chunk.push(`<object id="${oi + 2}" name="${esc(o.name)}" type="model" pid="1" pindex="${oi}">\n<mesh>\n<vertices>\n`);
  for (let i = 0; i < verts.length; i += 3) chunk.push(`<vertex x="${verts[i]}" y="${verts[i + 1]}" z="${verts[i + 2]}"/>\n`);
  chunk.push('</vertices>\n<triangles>\n');
  for (let i = 0; i < tris.length; i += 3) {
    const a = tris[i], b = tris[i + 1], c = tris[i + 2];
    if (a === b || b === c || a === c) continue;
    chunk.push(`<triangle v1="${a}" v2="${b}" v3="${c}"/>\n`);
  }
  chunk.push('</triangles>\n</mesh>\n</object>\n');
  progress(0.95);
  return { bytes: strToU8(chunk.join('')) };
}

function pack3mf({ meta, chunks, thumbnail, ox, oy, assemblies = [], items = null, resChunks = [], textures = [], project = null, plates = null, singles = [] }) {
  progress(0.1);
  const head = ['<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:m="http://schemas.microsoft.com/3dmanufacturing/material/2015/02">\n',
    // with plates it is written as a Bambu project (the only kind whose plates Bambu Studio keeps)
    project ? '<metadata name="Application">BambuStudio-02.00.00.00</metadata>\n<metadata name="BambuStudio:3mfVersion">1</metadata>\n' : '<metadata name="Application">Meshwerk</metadata>\n',
    `<metadata name="Meshwerk:PlateOffset">${ox} ${oy}</metadata>\n`,
    '<resources>\n<basematerials id="1">\n'];
  for (const m of meta) head.push(`<base name="${esc(m.name)}" displaycolor="${m.color.toUpperCase()}FF"/>\n`);
  head.push('</basematerials>\n');
  // textures, then the colour / uv groups of every object (they must come before what refers to them)
  const texName = textures.map((t, n) => `3D/Textures/tex_${n}.${t.mime === 'image/png' ? 'png' : 'jpg'}`);
  textures.forEach((t, n) => head.push(`<m:texture2d id="${TEX_BASE + n}" path="/${texName[n]}" contenttype="${t.mime}" tilestyleu="wrap" tilestylev="wrap" filter="auto"/>\n`));
  // multi-part objects (body + bottom inlays): a components object per assembly
  const asm = assemblies.map((a) => `<object id="${a.id}" name="${esc(a.name)}" type="model">\n<components>\n${a.parts.map((p) => `<component objectid="${p.id}"/>\n`).join('')}</components>\n</object>\n`);
  const buildIds = items || meta.map((_m, oi) => oi + 2);
  const tail = [...asm, '</resources>\n<build>\n', ...buildIds.map((id) => `<item objectid="${id}"/>\n`), '</build>\n</model>\n'];
  const parts = [strToU8(head.join('')), ...resChunks, ...chunks, strToU8(tail.join(''))];
  const total = parts.reduce((a, p) => a + p.length, 0);
  const model = new Uint8Array(total);
  let off = 0; for (const p of parts) { model.set(p, off); off += p.length; }
  progress(0.4);
  const files = {
    '[Content_Types].xml': strToU8('<?xml version="1.0" encoding="UTF-8"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpg" ContentType="image/jpeg"/></Types>'),
    '_rels/.rels': strToU8('<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>'
      + (thumbnail ? '<Relationship Target="/Metadata/thumbnail.png" Id="rel1" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/thumbnail"/>' : '')
      + '</Relationships>'),
    // level 4: ~same size as 6 for XML, noticeably faster
    '3D/3dmodel.model': [model, { level: 4 }],
  };
  if (thumbnail) files['Metadata/thumbnail.png'] = [new Uint8Array(thumbnail), { level: 0 }];
  if (textures.length) {
    textures.forEach((t, n) => { files[texName[n]] = [t.bytes, { level: 0 }]; });
    files['3D/_rels/3dmodel.model.rels'] = strToU8('<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
      + texName.map((p, n) => `<Relationship Target="/${p}" Id="tex${n}" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dtexture"/>`).join('') + '</Relationships>');
  }
  // which filament each part prints with (Bambu Studio reads this), and what is on which plate
  if (assemblies.length || project) {
    const cfg = ['<?xml version="1.0" encoding="UTF-8"?>\n<config>\n'];
    if (project) for (const o of singles) cfg.push(`  <object id="${o.id}">\n    <metadata key="name" value="${esc(o.name)}"/>\n    <metadata key="extruder" value="${o.extruder || 1}"/>\n  </object>\n`);
    for (const a of assemblies) {
      cfg.push(`  <object id="${a.id}">\n    <metadata key="name" value="${esc(a.name)}"/>\n    <metadata key="extruder" value="${a.extruder || 1}"/>\n`);
      for (const p of a.parts) cfg.push(`    <part id="${p.id}" subtype="normal_part">\n      <metadata key="name" value="${esc(p.name)}"/>\n      <metadata key="extruder" value="${p.extruder || 1}"/>\n    </part>\n`);
      cfg.push('  </object>\n');
    }
    if (project) {
      let identify = 100;
      plates.forEach((list, i) => {
        cfg.push(`  <plate>\n    <metadata key="plater_id" value="${i + 1}"/>\n    <metadata key="plater_name" value=""/>\n    <metadata key="locked" value="false"/>\n`);
        for (const id of list) cfg.push(`    <model_instance>\n      <metadata key="object_id" value="${id}"/>\n      <metadata key="instance_id" value="0"/>\n      <metadata key="identify_id" value="${identify++}"/>\n    </model_instance>\n`);
        cfg.push('  </plate>\n');
      });
      files['Metadata/project_settings.config'] = strToU8(project);
    }
    cfg.push('</config>\n');
    files['Metadata/model_settings.config'] = strToU8(cfg.join(''));
  }
  return { bytes: zipSync(files) };
}

// ---------- STL / OBJ writers ----------
function exportStl({ objects }) {
  progress(0.2);
  for (const o of objects) o.position = worldPositions(o);
  const triCount = objects.reduce((s, o) => s + o.position.length / 9, 0);
  const buf = new ArrayBuffer(84 + triCount * 50);
  const dv = new DataView(buf);
  const header = 'Meshwerk binary STL';
  for (let i = 0; i < header.length; i++) dv.setUint8(i, header.charCodeAt(i));
  dv.setUint32(80, triCount, true);
  let off = 84;
  for (const o of objects) {
    const p = o.position;
    for (let i = 0; i < p.length; i += 9) {
      const ux = p[i + 3] - p[i], uy = p[i + 4] - p[i + 1], uz = p[i + 5] - p[i + 2];
      const vx = p[i + 6] - p[i], vy = p[i + 7] - p[i + 1], vz = p[i + 8] - p[i + 2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
      dv.setFloat32(off, nx, true); dv.setFloat32(off + 4, ny, true); dv.setFloat32(off + 8, nz, true);
      off += 12;
      for (let k = 0; k < 9; k++) { dv.setFloat32(off, p[i + k], true); off += 4; }
      dv.setUint16(off, 0, true); off += 2;
    }
  }
  return { bytes: new Uint8Array(buf) };
}

function exportObj({ objects }) {
  progress(0.2);
  for (const o of objects) o.position = worldPositions(o);
  const out = ['# Meshwerk OBJ export (Z up, mm)\n'];
  let base = 1;
  for (const o of objects) {
    out.push(`o ${o.name.replace(/\s+/g, '_')}\n`);
    const p = o.position;
    const chunk = [];
    for (let i = 0; i < p.length; i += 3) chunk.push(`v ${r4(p[i])} ${r4(p[i + 1])} ${r4(p[i + 2])}\n`);
    for (let i = 0; i < p.length / 3; i += 3) chunk.push(`f ${base + i} ${base + i + 1} ${base + i + 2}\n`);
    base += p.length / 3;
    out.push(chunk.join(''));
  }
  return { bytes: strToU8(out.join('')) };
}

// ---------- Parse STL / OBJ / PLY ----------
function clean(g) {
  for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal') g.deleteAttribute(k);
  if (g.index) g = g.toNonIndexed();
  if (!g.attributes.normal) g.computeVertexNormals();
  return g;
}

function parse({ ext, data, name }) {
  progress(0.1);
  let geos = [];
  const ab = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
  if (ext === 'stl') geos = [new STLLoader().parse(ab)];
  else if (ext === 'ply') geos = [new PLYLoader().parse(ab)];
  else if (ext === 'obj') {
    const text = new TextDecoder().decode(data);
    const zUp = text.startsWith('# Meshwerk') || text.startsWith('# Forge3D'); // files from the old name too
    const root = new OBJLoader().parse(text);
    root.updateMatrixWorld(true);
    root.traverse((o) => {
      if (o.isMesh) {
        const g = o.geometry.clone();
        g.applyMatrix4(o.matrixWorld);
        if (!zUp) g.rotateX(Math.PI / 2);
        geos.push(g);
      }
    });
  }
  progress(0.5);
  geos = geos.map(clean);
  if (!geos.length) throw new Error(`No mesh data found in ${name}`);
  const merged = geos.length === 1 ? geos[0] : mergeGeometries(geos, false);
  progress(0.7);
  return [finalize({ position: new Float32Array(merged.attributes.position.array), normal: new Float32Array(merged.attributes.normal.array) })];
}

// ---------- Bambu Studio projects (see bambu.js) ----------
function bambuRead({ data }) {
  progress(0.1);
  return { project: readBambu(data) }; // project is null for any other 3MF
}
function bambuWrite({ data, entries, plateCount }) {
  progress(0.2);
  return { bytes: writeBambu(data, entries, plateCount) };
}

const handlers = { csg, pieces, split, simplify, repair, prep, objXml, pack3mf, exportStl, exportObj, parse, bambuRead, bambuWrite };

// icon / image / SVG -> extruded 3D (src/trace.js)
handlers.trace = (p) => { progress(0.2); const g = traceGeometry(p); progress(0.8); return [finalize(pack(g))]; };

self.onmessage = async (e) => {
  const { id, type, payload } = e.data;
  currentId = id;
  try {
    const result = await handlers[type](payload);
    if (Array.isArray(result)) postMessage({ id, result }, transfer(result));
    else postMessage({ id, result }, Object.values(result).filter((v) => ArrayBuffer.isView(v)).map((v) => v.buffer));
  } catch (err) {
    postMessage({ id, error: String((err && err.message) || err) });
  }
};
