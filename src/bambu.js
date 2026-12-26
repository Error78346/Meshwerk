// Bambu Studio project 3MF: read the geometry, write edits back.
//
// Layout of a project saved by Bambu Studio:
//   3D/3dmodel.model              one <object> per plate object (a list of <component>s), <build> places them
//   3D/Objects/object_N.model     the meshes (some files inline them in 3dmodel.model instead)
//   Metadata/project_settings.config   every print / filament / printer setting (JSON)
//   Metadata/model_settings.config     per-object and per-part settings, plate contents
//   Metadata/*                         layer ranges, custom g-code, thumbnails, ...
//
// Saving never regenerates the package. It starts from the file that was opened and
// only touches the parts that describe geometry and placement. Entries nobody needs
// to change (project_settings.config above all) are copied through byte for byte.
//
// Matrices are 16-element column-major arrays (three.js order).
import { Matrix4, Vector3 } from 'three';
import { unzipSync, zipSync, strFromU8, strToU8 } from 'fflate';

const ROOT = '3D/3dmodel.model';
const ROOT_RELS = '3D/_rels/3dmodel.model.rels';
const PROJECT = 'Metadata/project_settings.config';
const MODEL_CFG = 'Metadata/model_settings.config';
const MODEL_REL_TYPE = 'http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel';

// ---------- tiny XML helpers (Bambu's XML is regular; editing the text keeps everything else intact) ----------
const unesc = (s) => s.replace(/&(lt|gt|quot|apos|amp);/g, (_m, e) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' }[e]));
const esc = (s) => String(s).replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function attr(tag, name) {
  const m = tag.match(new RegExp(`(?:^|\\s)${reEsc(name)}="([^"]*)"`));
  return m ? unesc(m[1]) : null;
}
function setAttr(tag, name, value) {
  const re = new RegExp(`(\\s${reEsc(name)}=")[^"]*(")`);
  if (re.test(tag)) return tag.replace(re, (_m, a, b) => a + esc(value) + b);
  return tag.replace(/\s*(\/?>)/, (_m, end) => ` ${name}="${esc(value)}"${end}`);
}
// <metadata key="k" value="v"/> as used by model_settings.config
const metaRe = (key) => new RegExp(`<metadata key="${reEsc(key)}" value="([^"]*)"\\s*/>`);
const getMeta = (xml, key) => { const m = xml.match(metaRe(key)); return m ? unesc(m[1]) : null; };
const hasMeta = (xml, key) => metaRe(key).test(xml);
const setMeta = (xml, key, value) => xml.replace(metaRe(key), () => `<metadata key="${key}" value="${esc(value)}"/>`);

// ---------- transforms ----------
function parseTransform(s) {
  const M = new Matrix4();
  if (!s) return M;
  const a = s.trim().split(/\s+/).map(Number);
  return M.set(a[0], a[3], a[6], a[9], a[1], a[4], a[7], a[10], a[2], a[5], a[8], a[11], 0, 0, 0, 1);
}
function formatTransform(M) {
  const e = M.elements;
  return [0, 1, 2, 4, 5, 6, 8, 9, 10, 12, 13, 14].map((i) => +e[i].toPrecision(9)).join(' ');
}
// float noise from going through the scene must not count as a move
const sameTransform = (A, B) => A.elements.every((v, i) => Math.abs(v - B.elements[i]) <= (i >= 12 && i < 15 ? 5e-4 : 1e-5));

// ---------- reading ----------
function parseObjects(xml) {
  const objects = new Map(); // id -> { id, start, end, xml, components, hasMesh }
  const re = /<object\b[^>]*?>[\s\S]*?<\/object>/g;
  let m;
  while ((m = re.exec(xml))) {
    const block = m[0];
    const open = block.slice(0, block.indexOf('>') + 1);
    const hasMesh = block.includes('<mesh');
    const components = hasMesh ? [] : [...block.matchAll(/<component\b[^>]*?\/>/g)].map((c) => ({
      tag: c[0],
      path: (attr(c[0], 'p:path') || '').replace(/^\//, ''),
      id: attr(c[0], 'objectid'),
      transform: parseTransform(attr(c[0], 'transform')),
    }));
    objects.set(attr(open, 'id'), { id: attr(open, 'id'), start: m.index, end: m.index + block.length, xml: block, open, components, hasMesh });
  }
  return objects;
}

function parseItems(root) {
  const build = root.match(/<build\b[^>]*?(?:\/>|>[\s\S]*?<\/build>)/);
  if (!build) return [];
  return [...build[0].matchAll(/<item\b[^>]*?\/>/g)].map((m, key) => ({
    key, tag: m[0], objectId: attr(m[0], 'objectid'), transform: parseTransform(attr(m[0], 'transform')),
  }));
}

function parseMesh(block) {
  const verts = [];
  for (const m of block.matchAll(/<vertex\b[^>]*?\/>/g)) verts.push(+attr(m[0], 'x'), +attr(m[0], 'y'), +attr(m[0], 'z'));
  const tris = [];
  for (const m of block.matchAll(/<triangle\b[^>]*?\/>/g)) tris.push(+attr(m[0], 'v1'), +attr(m[0], 'v2'), +attr(m[0], 'v3'));
  return { verts, tris };
}

function openPackage(bytes) {
  const files = unzipSync(bytes);
  if (!files[ROOT] || !files[PROJECT]) return null;
  const root = strFromU8(files[ROOT]);
  const models = new Map([[ROOT, parseObjects(root)]]);
  const objectsIn = (path) => {
    if (!models.has(path)) models.set(path, files[path] ? parseObjects(strFromU8(files[path])) : new Map());
    return models.get(path);
  };
  const cfg = files[MODEL_CFG] ? strFromU8(files[MODEL_CFG]) : null;
  const cfgObjects = new Map();
  if (cfg) for (const m of cfg.matchAll(/<object id="([^"]*)"[^>]*>[\s\S]*?<\/object>/g)) cfgObjects.set(m[1], m[0]);
  return { files, root, models, objectsIn, items: parseItems(root), cfg, cfgObjects };
}

const partsOf = (block) => (block ? [...block.matchAll(/<part\b[^>]*>[\s\S]*?<\/part>/g)].map((m) => ({
  xml: m[0], id: attr(m[0].slice(0, m[0].indexOf('>') + 1), 'id'), subtype: attr(m[0].slice(0, m[0].indexOf('>') + 1), 'subtype') || 'normal_part',
})) : []);

// negative parts, modifiers and support blockers/enforcers are settings, not printable geometry
function isNormalComponent(pkg, objectId, componentId) {
  const part = partsOf(pkg.cfgObjects.get(objectId)).find((p) => p.id === componentId);
  return !part || part.subtype === 'normal_part';
}

// visible geometry of one object, in the object's own frame, non-indexed
function objectPositions(pkg, objectId) {
  const out = [];
  const cache = new Map();
  const emit = (obj, M) => {
    let mesh = cache.get(obj);
    if (!mesh) cache.set(obj, (mesh = parseMesh(obj.xml)));
    const flip = M.determinant() < 0;
    const v = new Vector3();
    for (let i = 0; i < mesh.tris.length; i += 3) {
      const order = flip ? [i, i + 2, i + 1] : [i, i + 1, i + 2];
      for (const k of order) {
        const j = mesh.tris[k] * 3;
        v.set(mesh.verts[j], mesh.verts[j + 1], mesh.verts[j + 2]).applyMatrix4(M);
        out.push(v.x, v.y, v.z);
      }
    }
  };
  const walk = (path, id, M, depth) => {
    const obj = pkg.objectsIn(path).get(id);
    if (!obj || depth > 8) return;
    if (obj.hasMesh) return emit(obj, M);
    for (const c of obj.components) {
      if (depth === 0 && !isNormalComponent(pkg, objectId, c.id)) continue;
      walk(c.path || path, c.id, M.clone().multiply(c.transform), depth + 1);
    }
  };
  walk(ROOT, objectId, new Matrix4(), 0);
  return new Float32Array(out);
}

export function readBambu(bytes) {
  const pkg = openPackage(bytes);
  if (!pkg) return null;
  let project = {};
  try { project = JSON.parse(strFromU8(pkg.files[PROJECT])); } catch {}
  const area = (project.printable_area || []).map((p) => String(p).split('x').map(Number));
  const plate = area.length
    ? { w: Math.max(...area.map((p) => p[0])) - Math.min(...area.map((p) => p[0])), d: Math.max(...area.map((p) => p[1])) - Math.min(...area.map((p) => p[1])) }
    : null;
  const filaments = (project.filament_colour || []).map((c) => String(c).slice(0, 7).toLowerCase());

  const geometry = new Map();
  const items = [];
  for (const it of pkg.items) {
    if (!geometry.has(it.objectId)) geometry.set(it.objectId, objectPositions(pkg, it.objectId));
    const position = geometry.get(it.objectId);
    if (!position.length) continue;
    const block = pkg.cfgObjects.get(it.objectId) || '';
    const head = block.split('<part')[0];
    const obj = pkg.models.get(ROOT).get(it.objectId);
    items.push({
      key: it.key,
      name: getMeta(head, 'name') || attr(obj.open, 'name') || null,
      extruder: +getMeta(head, 'extruder') || 1,
      transform: it.transform.toArray(),
      position: position.slice(),
    });
  }
  const plates = (pkg.cfg ? pkg.cfg.match(/<plate>/g) : null)?.length || 1;
  return { plate, plates, filaments, items };
}

// ---------- writing ----------
let uuidSeq = 0;
function uuid(suffix) {
  const rnd = Math.floor(Math.random() * 0xffff).toString(16).padStart(4, '0');
  return `${(Date.now() % 0xffff).toString(16).padStart(4, '0')}${(++uuidSeq).toString(16).padStart(4, '0')}-${rnd}-${suffix}`;
}

// world-space triangles -> welded <mesh> in the object's frame
function meshXml(world, frame) {
  const inv = frame.clone().invert();
  const flip = frame.determinant() < 0;
  const v = new Vector3();
  const map = new Map();
  const verts = [];
  const tris = [];
  let faces = 0;
  for (let i = 0; i < world.length; i += 9) {
    const ids = [0, 3, 6].map((k) => {
      v.set(world[i + k], world[i + k + 1], world[i + k + 2]).applyMatrix4(inv);
      const x = +v.x.toFixed(6), y = +v.y.toFixed(6), z = +v.z.toFixed(6);
      const key = x + '_' + y + '_' + z;
      let id = map.get(key);
      if (id === undefined) { id = map.size; map.set(key, id); verts.push(`     <vertex x="${x}" y="${y}" z="${z}"/>\n`); }
      return id;
    });
    const [a, b, c] = flip ? [ids[0], ids[2], ids[1]] : ids;
    if (a === b || b === c || a === c) continue;
    tris.push(`     <triangle v1="${a}" v2="${b}" v3="${c}"/>\n`);
    faces++;
  }
  return { faces, xml: `   <mesh>\n    <vertices>\n${verts.join('')}    </vertices>\n    <triangles>\n${tris.join('')}    </triangles>\n   </mesh>\n` };
}

function subModel(id, uid, mesh) {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:BambuStudio="http://schemas.bambulab.com/package/2021" xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06" requiredextensions="p">\n <metadata name="BambuStudio:3mfVersion">1</metadata>\n <resources>\n  <object id="${id}" p:UUID="${uid}" type="model">\n${mesh}  </object>\n </resources>\n <build/>\n</model>\n`;
}

// per-object settings block: swap the printable parts for the single new mesh, keep everything else
function rebuildParts(block, meshId, faces, name) {
  const parts = partsOf(block);
  const normal = parts.filter((p) => p.subtype === 'normal_part');
  let template = normal.length ? normal[0].xml
    : `<part id="0" subtype="normal_part">\n      <metadata key="name" value="${esc(name)}"/>\n      <metadata key="matrix" value="1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1"/>\n    </part>`;
  template = template.replace(/<part\b[^>]*>/, (t) => setAttr(t, 'id', meshId));
  template = setMeta(template, 'matrix', '1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1');
  template = template.replace(/\s*<metadata key="source_[^"]*" value="[^"]*"\s*\/>/g, '').replace(/\s*<mesh_stat\b[^>]*\/>/, '');
  template = template.replace(/\s*<\/part>/, `\n      <mesh_stat face_count="${faces}" edges_fixed="0" degenerate_facets="0" facets_removed="0" facets_reversed="0" backwards_edges="0"/>\n    </part>`);
  const others = parts.filter((p) => p.subtype !== 'normal_part').map((p) => p.xml);
  const body = [template, ...others].map((x) => '    ' + x).join('\n');
  const stripped = block.replace(/\s*<part\b[^>]*>[\s\S]*?<\/part>/g, '').replace(/(<metadata face_count=")\d+(")/, `$1${faces}$2`);
  return stripped.replace(/\s*<\/object>$/, () => `\n${body}\n  </object>`);
}

function applyObjectSettings(block, { name, extruder }) {
  let head = block.split('<part')[0];
  let rest = block.slice(head.length);
  const add = (key, value) => { head = head.replace(/^(<object\b[^>]*>)/, (t) => `${t}\n    <metadata key="${key}" value="${esc(value)}"/>`); };
  if (name != null) { if (hasMeta(head, 'name')) head = setMeta(head, 'name', name); else add('name', name); }
  if (extruder != null) {
    if (hasMeta(head, 'extruder')) head = setMeta(head, 'extruder', extruder); else add('extruder', extruder);
    rest = rest.replace(/<metadata key="extruder" value="[^"]*"\s*\/>/g, `<metadata key="extruder" value="${extruder}"/>`);
  }
  return head + rest;
}

function addParts(block, { faces, parts }) {
  if (!parts.length) return block;
  const xml = parts.map((p, i) => `    <part id="${p.meshId}" subtype="normal_part">
      <metadata key="name" value="${esc(p.name || `Inlay ${i + 1}`)}"/>
      <metadata key="matrix" value="1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1"/>
      <metadata key="extruder" value="${p.extruder || 1}"/>
      <mesh_stat face_count="${p.faces}" edges_fixed="0" degenerate_facets="0" facets_removed="0" facets_reversed="0" backwards_edges="0"/>
    </part>\n`).join('');
  const total = parts.reduce((n, p) => n + p.faces, faces);
  return block.replace(/(<metadata face_count=")\d+(")/, `$1${total}$2`).replace(/[ \t]*<\/object>$/, () => `${xml}  </object>`);
}

// which plate (index) a point in file coordinates sits on, following Bambu's plate grid
function plateAt(x, y, count, size) {
  if (!size) return count === 1 ? 0 : -1;
  const cols = Math.ceil(Math.sqrt(count));
  for (let i = 0; i < count; i++) {
    const ox = (i % cols) * size.w * 1.2, oy = -Math.floor(i / cols) * size.d * 1.2;
    if (x >= ox && x <= ox + size.w && y >= oy && y <= oy + size.d) return i;
  }
  return -1;
}

// per-object files keyed by the object's 1-based position in the model
function remapIndexed(text, plan, kind) {
  if (kind === 'lines') {
    const header = [], byIndex = new Map();
    for (const line of text.split('\n')) {
      const m = line.match(/^object_id=(\d+)\|/);
      if (m) byIndex.set(+m[1], line); else if (line.trim()) header.push(line);
    }
    const out = plan.flatMap((p, i) => (byIndex.has(p.oldIndex) ? [byIndex.get(p.oldIndex).replace(/^object_id=\d+/, `object_id=${i + 1}`)] : []));
    return [...header, ...out].join('\n') + '\n';
  }
  const re = /[ \t]*<object id="(\d+)"[^>]*?(?:\/>|>[\s\S]*?<\/object>)\r?\n?/g;
  const byIndex = new Map();
  let first = -1, last = 0, m;
  while ((m = re.exec(text))) { if (first < 0) first = m.index; last = m.index + m[0].length; byIndex.set(+m[1], m[0]); }
  if (first < 0) return text;
  const out = plan.flatMap((p, i) => (byIndex.has(p.oldIndex) ? [byIndex.get(p.oldIndex).replace(/(<object id=")\d+/, `$1${i + 1}`)] : []));
  return text.slice(0, first) + out.join('') + text.slice(last);
}

/**
 * entries: one per object in the scene
 *   item      key of the build item it came from, or null for a brand new object
 *   frame     where that object's frame is now (file coordinates); ignored for new objects
 *   mesh      Float32Array of world-space triangles when the geometry changed or is new, else null
 *   name      new name, or null to leave it
 *   extruder  new filament number, or null to leave it
 *   center    [x, y] of the object in file coordinates (decides which plate it is on)
 *   parts     optional [{ mesh, extruder, name }]: further printable parts of the same object
 *             (inlays in another filament). Meshes like `mesh`, which is then required: it is the body.
 */
// adds empty plates, or drops the last ones (their contents are placed again by position)
function resizePlates(cfg, count) {
  const plates = [...cfg.matchAll(/[ \t]*<plate>[\s\S]*?<\/plate>\r?\n?/g)].map((m) => m[0]);
  if (!plates.length || !count || count === plates.length) return { cfg, changed: false };
  const instance = /[ \t]*<model_instance>[\s\S]*?<\/model_instance>\r?\n?/g;
  const next = plates.slice(0, count);
  const moved = plates.slice(count).flatMap((p) => p.match(instance) || []);
  if (moved.length) next[0] = next[0].replace(/([ \t]*<\/plate>)/, (m) => moved.join('') + m);
  for (let i = plates.length; i < count; i++) {
    const blank = plates[0].replace(instance, '').replace(/[ \t]*<metadata key="(gcode_file|thumbnail_file|thumbnail_no_light_file|top_file|pick_file|pattern_bbox_file)"[^>]*\/>\r?\n?/g, '');
    next.push(setMeta(setMeta(blank, 'plater_id', i + 1), 'plater_name', ''));
  }
  const start = cfg.indexOf(plates[0]), last = plates[plates.length - 1];
  return { cfg: cfg.slice(0, start) + next.join('') + cfg.slice(cfg.indexOf(last) + last.length), changed: true };
}

export function writeBambu(bytes, entries, plateCount) {
  const pkg = openPackage(bytes);
  if (!pkg) throw new Error('The original file is not a Bambu Studio project');
  const { files } = pkg;
  const rootObjects = pkg.models.get(ROOT);
  const itemByKey = new Map(pkg.items.map((it) => [it.key, it]));
  const production = /xmlns:p="/.test(pkg.root);
  const size = readPlateSize(files);

  // original object order (1-based), which the per-object side files refer to
  const oldOrder = [...new Set(pkg.items.map((it) => it.objectId))];

  // every id used anywhere, so new ones never collide
  let maxId = 0;
  for (const path of Object.keys(files)) if (path.endsWith('.model')) for (const id of pkg.objectsIn(path).keys()) maxId = Math.max(maxId, +id || 0);

  // items with nothing to show were never put in the scene: they stay exactly as they were
  const loadable = new Map();
  const isLoadable = (it) => {
    if (!loadable.has(it.objectId)) loadable.set(it.objectId, objectPositions(pkg, it.objectId).length > 0);
    return loadable.get(it.objectId);
  };

  const claimedItem = new Set();
  const claimedObject = new Map(); // objectId -> 'shared' (untouched instances) | 'own' (rebuilt)
  const planned = [];
  // untouched objects claim their original ids first, so copies are the ones that get new ids
  const sorted = [...entries].sort((a, b) => (a.mesh ? 1 : 0) - (b.mesh ? 1 : 0));
  for (const e of sorted) {
    const it = e.item == null ? null : itemByKey.get(e.item);
    const p = { e, it, srcId: it ? it.objectId : null, clone: false };
    if (it) {
      const use = claimedObject.get(it.objectId);
      const original = !claimedItem.has(it.key);
      const canShare = original && !e.mesh && use !== 'own';
      if (original && use === undefined) { p.id = it.objectId; claimedObject.set(it.objectId, e.mesh ? 'own' : 'shared'); }
      else if (canShare) p.id = it.objectId;
      else { p.id = String(++maxId); p.clone = true; }
      p.newItem = !original;
      claimedItem.add(it.key);
    } else {
      p.id = String(++maxId);
      p.newItem = true;
    }
    planned.push(p);
  }
  for (const it of pkg.items) if (!isLoadable(it)) planned.push({ e: null, it, srcId: it.objectId, id: it.objectId });
  // original items keep their order, additions go at the end
  const rank = (p) => (p.it && !p.newItem ? p.it.key : Infinity);
  planned.sort((a, b) => (rank(a) === rank(b) ? 0 : rank(a) - rank(b)));

  const newObjects = []; // xml appended to <resources>
  const replaced = new Map(); // objectId -> new <object> xml
  const newFiles = new Map(); // path -> bytes
  const rebuilt = new Map(); // new/changed id -> { meshId, faces }
  const items = [];
  let geometryChanged = false;
  let subN = 0;

  for (const p of planned) {
    const { e, it } = p;
    if (!e) { items.push(it.tag); continue; }
    let frame;
    if (it) frame = new Matrix4().fromArray(e.frame);
    else frame = new Matrix4().makeTranslation(...meshCenter(e.mesh));
    const src = p.srcId ? rootObjects.get(p.srcId) : null;

    if (e.parts?.length && !e.mesh) throw new Error('An object with extra parts needs its body mesh');
    if (e.mesh) {
      geometryChanged = true;
      // writes one mesh and returns the component that refers to it
      const addMesh = (world) => {
        const meshId = String(++maxId);
        const { faces, xml } = meshXml(world, frame);
        if (production) {
          let path;
          do { path = `3D/Objects/meshwerk_${++subN}.model`; } while (files[path]);
          newFiles.set(path, strToU8(subModel(meshId, uuid('81cb-4c03-9d28-80fed5dfa1dc'), xml)));
          return { meshId, faces, component: `<component p:path="/${path}" objectid="${meshId}" p:UUID="${uuid('b206-40ff-9872-83e8017abed1')}" transform="1 0 0 0 1 0 0 0 1 0 0 0"/>` };
        }
        newObjects.push(`  <object id="${meshId}" type="model">\n${xml}  </object>\n`);
        return { meshId, faces, component: `<component objectid="${meshId}" transform="1 0 0 0 1 0 0 0 1 0 0 0"/>` };
      };
      const body = addMesh(e.mesh);
      const parts = (e.parts || []).map((part) => ({ ...addMesh(part.mesh), extruder: part.extruder, name: part.name }));
      rebuilt.set(p.id, { meshId: body.meshId, faces: body.faces, parts });
      const component = [body, ...parts].map((x) => x.component).join('\n    ');
      // modifiers / negative parts / supports ride along unchanged
      const extra = src && !src.hasMesh ? src.components.filter((c) => !isNormalComponent(pkg, p.srcId, c.id)).map((c) => c.tag) : [];
      let open = src ? setAttr(src.open, 'id', p.id) : `<object id="${p.id}"${production ? ` p:UUID="${uuid('71cb-4c03-9d28-80fed5dfa1dc')}"` : ''} type="model">`;
      if (p.clone && attr(open, 'p:UUID')) open = setAttr(open, 'p:UUID', uuid('71cb-4c03-9d28-80fed5dfa1dc'));
      const xmlObj = `${open}\n   <components>\n    ${[component, ...extra].join('\n    ')}\n   </components>\n  </object>`;
      if (src && !p.clone) replaced.set(p.id, xmlObj); else newObjects.push('  ' + xmlObj + '\n');
    } else if (p.clone) {
      geometryChanged = true;
      let xmlObj = src.xml.replace(src.open, () => {
        let open = setAttr(src.open, 'id', p.id);
        if (attr(open, 'p:UUID')) open = setAttr(open, 'p:UUID', uuid('71cb-4c03-9d28-80fed5dfa1dc'));
        return open;
      });
      xmlObj = xmlObj.replace(/(<component\b[^>]*?p:UUID=")[^"]*(")/g, (_m, a, b) => a + uuid('b206-40ff-9872-83e8017abed1') + b);
      newObjects.push('  ' + xmlObj + '\n');
    }

    // placement
    let tag = it ? it.tag : `<item objectid="${p.id}"${production ? ` p:UUID="${uuid('b1ec-4553-aec9-835e5b724bb4')}"` : ''} printable="1"/>`;
    p.moved = p.newItem || !sameTransform(frame, it.transform);
    if (it) {
      tag = setAttr(tag, 'objectid', p.id);
      if (p.newItem && attr(tag, 'p:UUID')) tag = setAttr(tag, 'p:UUID', uuid('b1ec-4553-aec9-835e5b724bb4'));
    }
    if (p.moved) { tag = setAttr(tag, 'transform', formatTransform(frame)); geometryChanged = true; }
    items.push(tag);
  }

  const kept = new Set(planned.map((p) => p.id));
  const removed = oldOrder.filter((id) => !kept.has(id));
  if (removed.length) geometryChanged = true;

  // ----- 3dmodel.model -----
  // drop objects that nothing refers to any more (only ones that were in use before)
  const reach = (ids, lookup) => {
    const objs = new Set(), paths = new Set();
    const walk = (path, id) => {
      const key = path + '#' + id;
      if (objs.has(key)) return;
      objs.add(key);
      paths.add(path);
      const o = lookup(path, id);
      if (o) for (const c of o.components) walk(c.path || path, c.id);
    };
    for (const id of ids) walk(ROOT, id);
    return { objs, paths };
  };
  const original = (path, id) => pkg.objectsIn(path).get(id);
  const added = parseObjects([...newObjects, ...replaced.values()].join(''));
  const before = reach(oldOrder, original);
  const after = reach(kept, (path, id) => (path === ROOT && added.get(id)) || original(path, id));

  let root = pkg.root;
  const edits = [];
  for (const o of rootObjects.values()) {
    const key = ROOT + '#' + o.id;
    if (replaced.has(o.id)) edits.push({ start: o.start, end: o.end, text: replaced.get(o.id) });
    else if (before.objs.has(key) && !after.objs.has(key)) edits.push({ start: o.start, end: o.end, text: '' });
  }
  edits.sort((a, b) => b.start - a.start);
  for (const ed of edits) root = root.slice(0, ed.start) + ed.text + root.slice(ed.end);
  if (newObjects.length) root = root.replace(/([ \t]*<\/resources>)/, (m) => newObjects.join('') + m);
  const itemsChanged = items.length !== pkg.items.length || items.some((t, i) => t !== pkg.items[i].tag);
  if (itemsChanged) {
    root = root.replace(/(<build\b[^>]*?)(?:\/>|>[\s\S]*?<\/build>)/, (_m, open) => `${open}>\n${items.map((t) => '  ' + t + '\n').join('')} </build>`);
  }

  const out = new Map(Object.entries(files));
  if (root !== pkg.root) out.set(ROOT, strToU8(root));

  // ----- mesh files -----
  const gone = [...before.paths].filter((path) => path !== ROOT && !after.paths.has(path));
  for (const path of gone) out.delete(path);
  for (const [path, data] of newFiles) out.set(path, data);
  if (gone.length || newFiles.size) {
    let rels = files[ROOT_RELS] ? strFromU8(files[ROOT_RELS])
      : '<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">\n</Relationships>';
    for (const path of gone) rels = rels.replace(new RegExp(`[ \\t]*<Relationship\\b[^>]*Target="/${reEsc(path)}"[^>]*/>\\r?\\n?`), '');
    let n = 0;
    const lines = [...newFiles.keys()].map((path) => {
      let id;
      do { id = `rel-mw${++n}`; } while (rels.includes(`Id="${id}"`));
      return ` <Relationship Target="/${path}" Id="${id}" Type="${MODEL_REL_TYPE}"/>\n`;
    }).join('');
    rels = rels.replace('</Relationships>', lines + '</Relationships>');
    out.set(ROOT_RELS, strToU8(rels));
  }

  // ----- model_settings.config: per-object settings and plate contents -----
  if (pkg.cfg) {
    const sized = resizePlates(pkg.cfg, plateCount);
    const cfg = writeModelSettings({ ...pkg, cfg: sized.cfg }, planned, rebuilt, removed, size, sized.changed);
    if (cfg !== pkg.cfg) out.set(MODEL_CFG, strToU8(cfg));
  }

  // ----- side files that count objects by position -----
  const newOrder = [];
  for (const p of planned) {
    if (newOrder.some((q) => q.id === p.id)) continue;
    newOrder.push({ id: p.id, oldIndex: p.srcId ? oldOrder.indexOf(p.srcId) + 1 : 0 });
  }
  if (newOrder.length !== oldOrder.length || newOrder.some((p, i) => p.oldIndex !== i + 1 || p.id !== oldOrder[i])) {
    for (const [name, kind] of [['Metadata/cut_information.xml', 'xml'], ['Metadata/layer_config_ranges.xml', 'xml'], ['Metadata/layer_heights_profile.txt', 'lines'], ['Metadata/brim_ear_points.txt', 'lines']]) {
      if (!files[name]) continue;
      const text = strFromU8(files[name]);
      const next = remapIndexed(text, newOrder, kind);
      if (next !== text) out.set(name, strToU8(next));
    }
  }

  // sliced g-code no longer matches an edited plate
  if (geometryChanged) for (const path of [...out.keys()]) if (/^Metadata\/plate_\d+\.gcode(\.md5)?$/.test(path)) out.delete(path);

  const zip = {};
  for (const [path, data] of out) zip[path] = [data, { level: /\.(png|jpe?g|webp)$/i.test(path) ? 0 : 6 }];
  return zipSync(zip);
}

function readPlateSize(files) {
  try {
    const area = JSON.parse(strFromU8(files[PROJECT])).printable_area.map((p) => p.split('x').map(Number));
    return { w: Math.max(...area.map((p) => p[0])), d: Math.max(...area.map((p) => p[1])) };
  } catch { return null; }
}

function meshCenter(mesh) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < mesh.length; i++) { const k = i % 3; if (mesh[i] < min[k]) min[k] = mesh[i]; if (mesh[i] > max[k]) max[k] = mesh[i]; }
  return [0, 1, 2].map((k) => (min[k] + max[k]) / 2);
}

function writeModelSettings(pkg, planned, rebuilt, removed, size, replate = false) {
  let cfg = pkg.cfg;
  const done = new Set();
  const addedBlocks = [];
  for (const p of planned) {
    if (!p.e || done.has(p.id)) continue;
    done.add(p.id);
    const source = p.srcId ? pkg.cfgObjects.get(p.srcId) : null;
    const mesh = rebuilt.get(p.id);
    const settings = { name: p.e.name, extruder: p.e.extruder };
    let block;
    if (source) {
      block = p.clone ? source.replace(/^<object id="[^"]*"/, `<object id="${p.id}"`) : source;
      if (mesh) block = rebuildParts(block, mesh.meshId, mesh.faces, p.e.name || getMeta(source.split('<part')[0], 'name') || 'Object');
      block = applyObjectSettings(block, settings);
      if (mesh) block = addParts(block, mesh);
    } else {
      const name = p.e.name || 'Object';
      block = `<object id="${p.id}">\n    <metadata key="name" value="${esc(name)}"/>\n    <metadata key="extruder" value="${p.e.extruder || 1}"/>\n  </object>`;
      if (mesh) block = addParts(rebuildParts(block, mesh.meshId, mesh.faces, name), mesh);
    }
    if (source && !p.clone) { if (block !== source) cfg = cfg.replace(source, () => block); }
    else addedBlocks.push('  ' + block + '\n');
  }
  for (const id of removed) {
    const block = pkg.cfgObjects.get(id);
    if (block) cfg = cfg.replace(new RegExp(`[ \\t]*${reEsc(block)}\\r?\\n?`), '');
  }
  if (addedBlocks.length) {
    const text = addedBlocks.join('');
    if (/[ \t]*<plate>/.test(cfg)) cfg = cfg.replace(/[ \t]*<plate>/, (m) => text + m);
    else cfg = cfg.replace(/<\/config>/, (m) => text + m);
  }

  // ----- plates -----
  const plates = [...cfg.matchAll(/<plate>[\s\S]*?<\/plate>/g)].map((m) => m[0]);
  const instances = plates.map((pl) => [...pl.matchAll(/[ \t]*<model_instance>[\s\S]*?<\/model_instance>\r?\n?/g)].map((m) => m[0]));
  const ids = [...cfg.matchAll(/key="identify_id" value="(\d+)"/g)].map((m) => +m[1]);
  let identify = Math.max(0, ...ids);
  const next = instances.map((list) => list.slice());
  const find = (objectId, instance) => {
    for (let i = 0; i < next.length; i++) {
      const j = next[i].findIndex((x) => getMeta(x, 'object_id') === objectId && +getMeta(x, 'instance_id') === instance);
      if (j >= 0) return { plate: i, index: j, xml: next[i][j] };
    }
    return null;
  };

  // instance numbers count the build items that share an object, in order
  const oldInstance = new Map();
  const seen = {};
  for (const it of pkg.items) { oldInstance.set(it.key, (seen[it.objectId] = (seen[it.objectId] ?? -1) + 1)); }
  const count = {};
  const moves = [];
  for (const p of planned) {
    const instance = (count[p.id] = (count[p.id] ?? -1) + 1);
    const old = p.it && !p.newItem ? find(p.it.objectId, oldInstance.get(p.it.key)) : null;
    moves.push({ p, instance, old: old && old.xml });
  }
  const take = (xml) => { for (const list of next) { const j = list.indexOf(xml); if (j >= 0) { list.splice(j, 1); return; } } };
  for (const id of removed) for (const list of next) for (let j = list.length - 1; j >= 0; j--) if (getMeta(list[j], 'object_id') === id) list.splice(j, 1);
  // instances that were deleted while their object lives on
  const survivors = new Set(moves.map((m) => m.old).filter(Boolean));
  const keptIds = new Set(planned.map((p) => p.id));
  for (const list of next) for (let j = list.length - 1; j >= 0; j--) if (keptIds.has(getMeta(list[j], 'object_id')) && !survivors.has(list[j])) list.splice(j, 1);

  for (const { p, instance, old } of moves) {
    const home = old ? instances.findIndex((list) => list.includes(old)) : -1;
    const target = p.e && (p.moved || replate) ? plateAt(p.e.center[0], p.e.center[1], plates.length, size) : home;
    let xml = old;
    if (xml) {
      xml = setMeta(setMeta(xml, 'object_id', p.id), 'instance_id', instance);
      if (xml === old && target === home) continue;
      take(old);
    } else if (p.e && p.newItem && target >= 0) {
      xml = `    <model_instance>\n      <metadata key="object_id" value="${p.id}"/>\n      <metadata key="instance_id" value="${instance}"/>\n      <metadata key="identify_id" value="${++identify}"/>\n    </model_instance>\n`;
    }
    if (xml && target >= 0) next[target].push(xml);
  }
  plates.forEach((plate, i) => {
    if (next[i].length === instances[i].length && next[i].every((x, j) => x === instances[i][j])) return;
    const bare = plate.replace(/[ \t]*<model_instance>[\s\S]*?<\/model_instance>\r?\n?/g, '');
    cfg = cfg.replace(plate, () => bare.replace(/([ \t]*<\/plate>)$/, (m) => next[i].join('') + m));
  });

  // ----- assembly view -----
  for (const id of removed) cfg = cfg.replace(new RegExp(`[ \\t]*<assemble_item object_id="${reEsc(id)}"[^>]*/>\\r?\\n?`, 'g'), '');
  const copies = [];
  for (const p of planned) {
    if (!p.clone || !p.srcId) continue;
    const m = pkg.cfg.match(new RegExp(`[ \\t]*<assemble_item object_id="${reEsc(p.srcId)}" instance_id="0"[^>]*/>\\r?\\n?`));
    if (m) copies.push(m[0].replace(/object_id="[^"]*"/, `object_id="${p.id}"`));
  }
  if (copies.length) cfg = cfg.replace(/[ \t]*<\/assemble>/, (m) => copies.join('') + m);
  return cfg;
}

// ---------- changing print settings ----------
// Only ever called for settings the user changes on purpose. project_settings.config is
// edited as text: the values asked for are replaced and every other byte stays.

export function readProjectSettings(bytes) {
  const file = unzipSync(bytes, { filter: (f) => f.name === PROJECT })[PROJECT];
  return file ? JSON.parse(strFromU8(file)) : null;
}

// where each top-level value of a JSON object sits in the text
function jsonSpans(text) {
  const spans = new Map();
  const skip = (i) => { while (' \t\r\n,:'.includes(text[i])) i++; return i; };
  const stringEnd = (i) => { for (i++; text[i] !== '"'; i++) if (text[i] === '\\') i++; return i + 1; };
  const valueEnd = (i) => {
    if (text[i] === '"') return stringEnd(i);
    if (text[i] === '[' || text[i] === '{') {
      let depth = 0;
      for (; i < text.length; i++) {
        if (text[i] === '"') i = stringEnd(i) - 1;
        else if (text[i] === '[' || text[i] === '{') depth++;
        else if ((text[i] === ']' || text[i] === '}') && --depth === 0) return i + 1;
      }
      return i;
    }
    while (i < text.length && !',}\r\n'.includes(text[i])) i++;
    return i;
  };
  let i = skip(text.indexOf('{') + 1);
  while (i < text.length && text[i] === '"') {
    const k = stringEnd(i);
    const start = skip(k), end = valueEnd(start);
    spans.set(JSON.parse(text.slice(i, k)), { start, end });
    i = skip(end);
  }
  return spans;
}

function setJsonValues(text, patch) {
  const nl = text.includes('\r\n') ? '\r\n' : '\n';
  const indent = (text.match(/\n([ \t]+)"/) || [, '    '])[1];
  const format = (v) => (Array.isArray(v) && v.length
    ? `[${nl}${v.map((x) => indent + indent + JSON.stringify(x)).join(',' + nl)}${nl}${indent}]`
    : JSON.stringify(v));
  const current = JSON.parse(text);
  const spans = jsonSpans(text);
  const edits = [], missing = [];
  for (const [key, value] of Object.entries(patch)) {
    if (JSON.stringify(current[key]) === JSON.stringify(value)) continue;
    const span = spans.get(key);
    if (span) edits.push({ ...span, text: format(value) });
    else missing.push(`${indent}${JSON.stringify(key)}: ${format(value)}`);
  }
  edits.sort((a, b) => b.start - a.start);
  for (const e of edits) text = text.slice(0, e.start) + e.text + text.slice(e.end);
  if (missing.length) {
    const close = text.lastIndexOf('}');
    const head = text.slice(0, close).replace(/\s*$/, '');
    text = head + (head.endsWith('{') ? '' : ',') + nl + missing.join(',' + nl) + nl + text.slice(close);
  }
  return text;
}

// Bambu Studio lists, per preset, the keys that differ from the installed system preset
// ([process, filament 1..n, printer]); a change that is not listed there can be replaced by
// the preset's value when the project is opened.
const FILAMENT_KEY = /^(filament_|nozzle_temperature|.*_plate_temp)/;
function differences(current, patch) {
  const slots = Math.max(1, (patch.filament_colour || current.filament_colour || []).length);
  const old = current.different_settings_to_system || [];
  const lists = Array.from({ length: slots + 2 }, (_x, i) => new Set((old[i] || '').split(';').filter(Boolean)));
  // switching to another preset starts that preset's list afresh
  const switched = (key, i) => key in patch && JSON.stringify([].concat(patch[key])[i]) !== JSON.stringify([].concat(current[key] ?? [])[i]);
  if (switched('print_settings_id', 0)) lists[0].clear();
  const fresh = new Set();
  for (let i = 0; i < slots; i++) if (switched('filament_settings_id', i)) { lists[i + 1].clear(); fresh.add(i); }
  for (const [key, value] of Object.entries(patch)) {
    if (/_settings_id$|^different_settings_to_system$|^curr_bed_type$|^filament_colour$/.test(key)) continue;
    if (JSON.stringify(current[key]) === JSON.stringify(value)) continue;
    if (FILAMENT_KEY.test(key)) {
      for (let i = 0; i < slots; i++) {
        if (!fresh.has(i) && JSON.stringify([].concat(value)[i]) !== JSON.stringify([].concat(current[key] ?? [])[i])) lists[i + 1].add(key);
      }
    } else if (!switched('print_settings_id', 0)) lists[0].add(key);
  }
  const next = lists.map((set) => [...set].sort().join(';'));
  const unchanged = next.every((x, i) => x === (old[i] || '')) && (old.length === next.length || next.every((x) => !x));
  return unchanged ? null : next;
}

/**
 * patch: { key: value } with values as Bambu stores them (a string, or one string per filament).
 * Returns the project with those settings changed. different_settings_to_system is kept up to
 * date unless the patch sets it itself.
 */
export function patchProjectSettings(bytes, patch) {
  const files = unzipSync(bytes);
  if (!files[PROJECT]) throw new Error('This file has no Bambu print settings');
  const text = strFromU8(files[PROJECT]);
  const current = JSON.parse(text);
  const all = { ...patch };
  if (!('different_settings_to_system' in patch)) {
    const diff = differences(current, patch);
    if (diff) all.different_settings_to_system = diff;
  }
  const next = setJsonValues(text, all);
  if (next === text) return bytes;
  files[PROJECT] = strToU8(next);
  const zip = {};
  for (const [path, data] of Object.entries(files)) {
    if (/^Metadata\/plate_\d+\.gcode(\.md5)?$/.test(path)) continue; // sliced with the old settings
    zip[path] = [data, { level: /\.(png|jpe?g|webp)$/i.test(path) ? 0 : 6 }];
  }
  return zipSync(zip);
}
