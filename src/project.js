// .msh: Meshwerk's own project file. A zip holding scene.json plus the raw mesh data, so everything
// needed to keep editing comes back: shape settings, box / lid links, drilled holes, inlays, colours,
// textures, filaments, hidden objects, the view and (for Bambu projects) the original project file.
import * as THREE from 'three';
import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate';
import { boreRecord, setBoreRecord } from './bore.js';

const TYPES = { Float32Array, Uint32Array, Uint16Array, Uint8Array, Int32Array, Int16Array, Int8Array };

// a texture picture as PNG (lossless, keeps see-through parts)
async function png(texture) {
  const img = texture && texture.image;
  if (!img || !img.width) return null;
  const c = new OffscreenCanvas(img.width, img.height);
  c.getContext('2d').drawImage(img, 0, 0);
  return new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer());
}

export async function writeMsh({ name, objects, plates = 1, inlaysOf, camera, target, bambu }) {
  const files = {};
  let blobs = 0;
  const blob = (bytes, level = 1) => { const name = `bin/${blobs++}`; files[name] = [bytes, { level }]; return name; };
  const array = (a) => ({ type: a.constructor.name, file: blob(new Uint8Array(a.buffer, a.byteOffset, a.byteLength).slice()) });

  const geometries = [];
  const seen = new Map();
  const geometry = (g) => {
    if (seen.has(g)) return seen.get(g);
    const id = geometries.length;
    seen.set(g, id);
    const out = { attributes: {}, groups: g.groups };
    geometries.push(out);
    for (const [name, at] of Object.entries(g.attributes)) {
      // copy through the getters only when the data is interleaved
      const data = at.isInterleavedBufferAttribute ? new Float32Array(Array.from({ length: at.count * at.itemSize }, (_, i) => at.getComponent(Math.floor(i / at.itemSize), i % at.itemSize))) : at.array;
      out.attributes[name] = { ...array(data), size: at.itemSize, normalized: !at.isInterleavedBufferAttribute && at.normalized };
    }
    if (g.index) out.index = array(g.index.array);
    const u = g.userData || {};
    if (u.params) out.params = u.params;
    if (u.sculpt) out.sculpt = true;
    if (u.bbl) out.bbl = { item: u.bbl.item, changed: u.bbl.changed, A: u.bbl.A.toArray() };
    const bore = boreRecord(g);
    if (bore) out.bore = { base: geometry(bore.base), pending: !!bore.pending, holes: bore.holes.map((h) => ({ ...h, p: h.p.toArray(), n: h.n.toArray() })) };
    return id;
  };

  const textures = [];
  const textureIds = new Map();
  const texture = async (t) => {
    if (!t) return null;
    if (textureIds.has(t)) return textureIds.get(t);
    const bytes = await png(t);
    const id = bytes ? textures.length : null;
    if (bytes) textures.push({ file: blob(bytes, 0), flipY: t.flipY, wrapS: t.wrapS, wrapT: t.wrapT, repeat: t.repeat.toArray(), offset: t.offset.toArray(), rotation: t.rotation, center: t.center.toArray() });
    textureIds.set(t, id);
    return id;
  };

  const placed = (m) => ({ name: m.name, position: m.position.toArray(), quaternion: m.quaternion.toArray(), scale: m.scale.toArray(), geometry: geometry(m.geometry) });
  const out = [];
  for (const m of objects) {
    m.updateMatrix();
    const o = { ...placed(m), visible: m.visible, color: m.userData.color, extruder: m.userData.extruder, matter: m.userData.matter, scorch: m.userData.scorch, group: m.userData.group };
    if (m.userData.appearance) {
      o.appearance = [];
      for (const a of m.userData.appearance.materials) o.appearance.push({ color: a.color, vertexColors: !!a.vertexColors, texture: await texture(a.texture) });
      o.materials = [].concat(m.material).map((mt) => ({
        unlit: !!mt.isMeshBasicMaterial, color: '#' + mt.color.getHexString(), vertexColors: !!mt.vertexColors, opacity: mt.opacity, transparent: mt.transparent,
        alphaTest: mt.alphaTest, roughness: mt.roughness, metalness: mt.metalness,
      }));
      for (let i = 0; i < o.materials.length; i++) o.materials[i].texture = await texture([].concat(m.material)[i].map);
    }
    o.inlays = inlaysOf(m).map((p) => ({ ...placed(p), inlay: p.userData.inlay }));
    out.push(o);
  }

  const scene = { format: 'meshwerk', version: 1, name: name || undefined, plates, objects: out, geometries, textures, camera, target };
  if (bambu) scene.bambu = { bytes: blob(bambu.bytes, 0), plate: bambu.plate, filaments: bambu.filaments, ox: bambu.ox, oy: bambu.oy, items: [...bambu.items] };
  files['scene.json'] = strToU8(JSON.stringify(scene));
  return zipSync(files);
}

// make = { object(geometry, material | null, color), material(color) }
export async function readMsh(data, { makeMaterial, nextId }) {
  let files;
  try { files = unzipSync(data); } catch { throw new Error('This is not a Meshwerk .msh file.'); }
  const scene = files['scene.json'] ? JSON.parse(strFromU8(files['scene.json'])) : null;
  if (!scene || scene.format !== 'meshwerk') throw new Error('This is not a Meshwerk .msh file.');
  if (scene.version > 1) throw new Error('This file was made by a newer Meshwerk. Update Meshwerk to open it.');
  const array = (a) => new TYPES[a.type](files[a.file].slice().buffer);

  const built = [];
  const geometry = (id) => {
    if (built[id]) return built[id];
    const s = scene.geometries[id];
    const g = new THREE.BufferGeometry();
    built[id] = g;
    for (const [name, at] of Object.entries(s.attributes)) g.setAttribute(name, new THREE.BufferAttribute(array(at), at.size, at.normalized));
    if (s.index) g.setIndex(new THREE.BufferAttribute(array(s.index), 1));
    for (const gr of s.groups) g.addGroup(gr.start, gr.count, gr.materialIndex);
    g.computeBoundingBox(); g.computeBoundingSphere(); g.computeBoundsTree();
    if (s.params) g.userData.params = s.params;
    if (s.sculpt) g.userData.sculpt = true;
    if (s.bbl) g.userData.bbl = { item: s.bbl.item, changed: s.bbl.changed, A: new THREE.Matrix4().fromArray(s.bbl.A) };
    if (s.bore) {
      setBoreRecord(g, {
        base: geometry(s.bore.base), pending: s.bore.pending,
        holes: s.bore.holes.map((h) => ({ ...h, p: new THREE.Vector3().fromArray(h.p), n: new THREE.Vector3().fromArray(h.n) })),
      });
    }
    return g;
  };

  const textures = await Promise.all(scene.textures.map(async (t) => {
    const img = new Image();
    img.src = URL.createObjectURL(new Blob([files[t.file]], { type: 'image/png' }));
    await img.decode();
    const tex = new THREE.Texture(img);
    tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
    tex.flipY = t.flipY; tex.wrapS = t.wrapS; tex.wrapT = t.wrapT;
    tex.repeat.fromArray(t.repeat); tex.offset.fromArray(t.offset); tex.rotation = t.rotation; tex.center.fromArray(t.center);
    tex.needsUpdate = true;
    return tex;
  }));
  const tex = (i) => (i === null || i === undefined ? null : textures[i]);
  const shown = (s) => {
    const base = { color: s.color, vertexColors: s.vertexColors, map: tex(s.texture), opacity: s.opacity, transparent: s.transparent, alphaTest: s.alphaTest, side: THREE.FrontSide };
    return s.unlit ? new THREE.MeshBasicMaterial(base) : new THREE.MeshStandardMaterial({ ...base, roughness: s.roughness, metalness: s.metalness });
  };

  const place = (mesh, s) => {
    mesh.name = s.name;
    mesh.position.fromArray(s.position); mesh.quaternion.fromArray(s.quaternion); mesh.scale.fromArray(s.scale);
    mesh.updateMatrixWorld(true);
    return mesh;
  };
  const meshes = scene.objects.map((o) => {
    const m = place(new THREE.Mesh(geometry(o.geometry), o.materials ? o.materials.map(shown) : makeMaterial(o.color)), o);
    m.userData.id = nextId();
    m.userData.color = o.color;
    m.userData.extruder = o.extruder;
    if (o.matter) m.userData.matter = o.matter;
    if (o.scorch) m.userData.scorch = o.scorch;
    if (o.group) m.userData.group = o.group;
    if (o.appearance) m.userData.appearance = { materials: o.appearance.map((a) => ({ color: a.color, vertexColors: a.vertexColors, texture: tex(a.texture) })) };
    m.visible = o.visible;
    for (const p of o.inlays) {
      const part = place(new THREE.Mesh(geometry(p.geometry), makeMaterial(p.inlay.color)), p);
      part.userData.inlay = p.inlay;
      m.add(part);
    }
    m.updateMatrixWorld(true);
    return m;
  });
  const b = scene.bambu;
  const bambu = b ? { bytes: files[b.bytes].slice(), plate: b.plate, userPlate: b.plate, filaments: b.filaments, ox: b.ox, oy: b.oy, items: new Map(b.items), path: null, stamp: null } : null;
  return { meshes, bambu, name: scene.name || null, plates: scene.plates || 1, camera: scene.camera, target: scene.target };
}
