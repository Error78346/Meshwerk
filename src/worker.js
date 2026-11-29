// Forge3D compute worker: heavy mesh work runs here so the UI never freezes.
import { BufferGeometry, BufferAttribute, Matrix4, BoxGeometry, Box3, Vector3 } from 'three';
import { Brush, Evaluator, ADDITION, SUBTRACTION, INTERSECTION } from 'three-bvh-csg';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { MeshoptSimplifier } from 'three/addons/libs/meshopt_simplifier.module.js';
import { zipSync, strToU8 } from 'fflate';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { PLYLoader } from 'three/addons/loaders/PLYLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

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
  if (item.matrix) {
    new Matrix4().fromArray(item.matrix).decompose(b.position, b.quaternion, b.scale);
  }
  b.updateMatrixWorld(true);
  b.prepareGeometry();
  return b;
}

function pack(geometry) {
  let g = geometry.index ? geometry.toNonIndexed() : geometry;
  if (!g.attributes.normal) g.computeVertexNormals();
  const position = new Float32Array(g.attributes.position.array);
  const normal = new Float32Array(g.attributes.normal.array);
  return { position, normal };
}

function transfer(results) {
  const t = [];
  for (const r of results) { t.push(r.position.buffer); if (r.normal) t.push(r.normal.buffer); }
  return t;
}

// ---------- CSG ----------
function csg({ op, items }) {
  const OPS = { union: ADDITION, subtract: SUBTRACTION, intersect: INTERSECTION };
  const verb = { union: 'Merging', subtract: 'Subtracting', intersect: 'Intersecting' }[op];
  const n = items.length;
  progress(0.02, `${verb}: preparing ${n} objects`);
  let acc = brushFrom(items[0]);
  for (let i = 1; i < n; i++) {
    progress((i - 0.5) / (n - 1), `${verb} ${i} of ${n - 1}`);
    const b = brushFrom(items[i]);
    const r = evaluator.evaluate(acc, b, OPS[op]);
    r.updateMatrixWorld(true);
    acc = r;
    progress(i / (n - 1), `${verb} ${i} of ${n - 1}`);
  }
  const out = pack(acc.geometry);
  if (!out.position.length) throw new Error('The result is empty (the objects might not overlap).');
  return [out];
}

// ---------- Split by a horizontal plane ----------
function split({ item, z, keep }) {
  progress(0.05, 'Splitting: building cutter');
  const src = brushFrom(item);
  const box = new Box3().setFromBufferAttribute(src.geometry.attributes.position).applyMatrix4(src.matrixWorld);
  const size = new Vector3(); box.getSize(size);
  const big = Math.max(size.x, size.y, size.z) * 4 + 100;
  const center = new Vector3(); box.getCenter(center);
  const cutterGeo = new BoxGeometry(big, big, big);
  cutterGeo.deleteAttribute('uv');
  const cutter = new Brush(cutterGeo);
  cutter.position.set(center.x, center.y, z + big / 2);
  cutter.updateMatrixWorld(true);
  cutter.prepareGeometry();

  const out = [];
  if (keep === 'both' || keep === 'top') {
    progress(0.35, 'Splitting: top part');
    const top = evaluator.evaluate(src, cutter, INTERSECTION);
    const p = pack(top.geometry); if (p.position.length) out.push({ ...p, part: 'top' });
  }
  if (keep === 'both' || keep === 'bottom') {
    progress(0.7, 'Splitting: bottom part');
    const bottom = evaluator.evaluate(src, cutter, SUBTRACTION);
    const p = pack(bottom.geometry); if (p.position.length) out.push({ ...p, part: 'bottom' });
  }
  if (!out.length) throw new Error('The cut plane does not pass through the object.');
  return out;
}

// ---------- Simplify (meshoptimizer, WASM) ----------
async function simplify({ item, ratio }) {
  progress(0.05, 'Simplifying: welding vertices');
  await MeshoptSimplifier.ready;
  let g = toGeometry(item);
  g.deleteAttribute('normal');
  g = mergeVertices(g, 1e-5);
  const pos = g.attributes.position.array;
  const idx = new Uint32Array(g.index.array);
  const target = Math.max(3, Math.floor((idx.length / 3) * ratio) * 3);
  progress(0.4, `Simplifying ${(idx.length / 3).toLocaleString()} triangles`);
  const [newIdx] = MeshoptSimplifier.simplify(idx, pos, 3, target, 0.05, ['LockBorder']);
  progress(0.85, 'Simplifying: rebuilding normals');
  const ng = new BufferGeometry();
  ng.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  ng.setIndex(new BufferAttribute(newIdx, 1));
  const flat = ng.toNonIndexed();
  flat.computeVertexNormals();
  return [{ position: flat.attributes.position.array, normal: flat.attributes.normal.array, triangles: newIdx.length / 3 }];
}

// ---------- Repair: weld, drop degenerate triangles, fix normals ----------
function repair({ item }) {
  progress(0.1, 'Repairing: welding vertices');
  let g = toGeometry(item);
  g.deleteAttribute('normal');
  g = mergeVertices(g, 1e-4);
  const pos = g.attributes.position.array;
  const idx = g.index.array;
  const keep = [];
  let removed = 0;
  progress(0.5, 'Repairing: removing bad triangles');
  const seen = new Set();
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i], b = idx[i + 1], c = idx[i + 2];
    if (a === b || b === c || a === c) { removed++; continue; }
    // zero-area check
    const ax = pos[a * 3], ay = pos[a * 3 + 1], az = pos[a * 3 + 2];
    const ux = pos[b * 3] - ax, uy = pos[b * 3 + 1] - ay, uz = pos[b * 3 + 2] - az;
    const vx = pos[c * 3] - ax, vy = pos[c * 3 + 1] - ay, vz = pos[c * 3 + 2] - az;
    const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
    if (cx * cx + cy * cy + cz * cz < 1e-14) { removed++; continue; }
    // duplicate faces
    const s = [a, b, c].sort((x, y) => x - y).join(',');
    if (seen.has(s)) { removed++; continue; }
    seen.add(s);
    keep.push(a, b, c);
  }
  const ng = new BufferGeometry();
  ng.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  ng.setIndex(keep);
  const flat = ng.toNonIndexed();
  flat.computeVertexNormals();
  return [{ position: flat.attributes.position.array, normal: flat.attributes.normal.array, removed }];
}

// ---------- 3MF writer ----------
const r4 = (v) => { const n = Math.round(v * 10000) / 10000; return n === 0 ? 0 : n; };

function export3mf({ objects, thumbnail, plateOffset }) {
  const ox = plateOffset ? plateOffset[0] : 0, oy = plateOffset ? plateOffset[1] : 0;
  const parts = [];
  parts.push('<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">\n');
  parts.push('<metadata name="Application">Forge3D</metadata>\n');
  parts.push(`<metadata name="Forge3D:PlateOffset">${ox} ${oy}</metadata>\n`);
  parts.push('<resources>\n<basematerials id="1">\n');
  for (const o of objects) parts.push(`<base name="${esc(o.name)}" displaycolor="${o.color.toUpperCase()}FF"/>\n`);
  parts.push('</basematerials>\n');

  const total = objects.reduce((s, o) => s + o.position.length, 0) || 1;
  let done = 0;
  objects.forEach((o, oi) => {
    progress(0.05 + 0.8 * (done / total), `Saving: writing ${o.name}`);
    const pos = o.position; // world-space, non-indexed
    const map = new Map();
    const verts = [];
    const tris = new Uint32Array(pos.length / 3);
    for (let i = 0, v = 0; i < pos.length; i += 3, v++) {
      const x = r4(pos[i] + ox), y = r4(pos[i + 1] + oy), z = r4(pos[i + 2]);
      const key = x + '_' + y + '_' + z;
      let id = map.get(key);
      if (id === undefined) { id = verts.length / 3; map.set(key, id); verts.push(x, y, z); }
      tris[v] = id;
    }
    done += pos.length;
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
    parts.push(chunk.join(''));
  });
  parts.push('</resources>\n<build>\n');
  objects.forEach((_o, oi) => parts.push(`<item objectid="${oi + 2}"/>\n`));
  parts.push('</build>\n</model>\n');

  progress(0.9, 'Saving: compressing');
  const files = {
    '[Content_Types].xml': strToU8('<?xml version="1.0" encoding="UTF-8"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/><Default Extension="png" ContentType="image/png"/></Types>'),
    '_rels/.rels': strToU8('<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>'
      + (thumbnail ? '<Relationship Target="/Metadata/thumbnail.png" Id="rel1" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/thumbnail"/>' : '')
      + '</Relationships>'),
    '3D/3dmodel.model': strToU8(parts.join('')),
  };
  if (thumbnail) files['Metadata/thumbnail.png'] = [new Uint8Array(thumbnail), { level: 0 }];
  const zipped = zipSync(files, { level: 6 });
  return { bytes: zipped };
}

function esc(s) {
  return String(s).replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
}

// ---------- STL / OBJ writers ----------
function exportStl({ objects }) {
  progress(0.2, 'Exporting STL');
  const triCount = objects.reduce((s, o) => s + o.position.length / 9, 0);
  const buf = new ArrayBuffer(84 + triCount * 50);
  const dv = new DataView(buf);
  const header = 'Forge3D binary STL';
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
  progress(0.2, 'Exporting OBJ');
  const out = ['# Forge3D OBJ export (Z up, mm)\n'];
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

// ---------- Parse STL / OBJ / PLY off the main thread ----------
function clean(g) {
  for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal') g.deleteAttribute(k);
  if (g.index) g = g.toNonIndexed();
  if (!g.attributes.normal) g.computeVertexNormals();
  return g;
}

function parse({ ext, data, name }) {
  progress(0.1, `Reading ${name}`);
  let geos = [];
  if (ext === 'stl') {
    geos = [new STLLoader().parse(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength))];
  } else if (ext === 'ply') {
    geos = [new PLYLoader().parse(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength))];
  } else if (ext === 'obj') {
    const text = new TextDecoder().decode(data);
    const zUp = text.startsWith('# Forge3D');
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
  progress(0.6, `Preparing ${name}`);
  geos = geos.map(clean);
  if (!geos.length) throw new Error(`No mesh data found in ${name}`);
  const merged = geos.length === 1 ? geos[0] : mergeGeometries(geos, false);
  return [{ position: new Float32Array(merged.attributes.position.array), normal: new Float32Array(merged.attributes.normal.array) }];
}

const handlers = { csg, split, simplify, repair, export3mf, exportStl, exportObj, parse };

self.onmessage = async (e) => {
  const { id, type, payload } = e.data;
  currentId = id;
  try {
    const result = await handlers[type](payload);
    if (Array.isArray(result)) postMessage({ id, result }, transfer(result));
    else postMessage({ id, result }, [result.bytes.buffer]);
  } catch (err) {
    postMessage({ id, error: String((err && err.message) || err) });
  }
};
