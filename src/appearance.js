// Appearance: keep a loaded model's real look (textures, vertex colors, a material per part)
// instead of reducing it to one color. Used for 3MF / GLB / glTF / OBJ+MTL / PLY imports.
//
// Data contract (also used by the 3MF writer):
//   geometry: non-indexed position + normal, optional 'uv' (2 floats), optional 'color' (3 floats, linear 0..1),
//             geometry.groups = [{ start, count, materialIndex }] in vertex units
//   mesh.material: array of THREE materials (one per materialIndex)
//   mesh.userData.appearance = { materials: [{ color: '#rrggbb', texture: THREE.Texture|null, vertexColors: bool }] }
import * as THREE from 'three';

export const hasAppearance = (m) => !!(m && m.userData && m.userData.appearance);
export const materialsOf = (m) => [].concat(m.material || []);

// Flatten one loaded object tree into a single geometry with groups + a material list.
// toScene: Matrix4 applied after each mesh's world matrix (unit scale, Y-up → Z-up, …)
export function flattenAppearance(root, toScene = new THREE.Matrix4()) {
  root.updateMatrixWorld(true);
  const parts = [];
  root.traverse((o) => {
    if (!o.isMesh || !o.geometry || !o.geometry.attributes.position) return;
    let g = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone();
    const M = toScene.clone().multiply(o.matrixWorld);
    g.applyMatrix4(M);
    if (M.determinant() < 0) flipNonIndexed(g);
    if (!g.attributes.normal) g.computeVertexNormals();
    const mats = [].concat(o.material || new THREE.MeshStandardMaterial());
    const groups = g.groups.length ? g.groups : [{ start: 0, count: g.attributes.position.count, materialIndex: 0 }];
    parts.push({ g, mats, groups });
  });
  if (!parts.length) return null;

  const anyUv = parts.some((p) => p.g.attributes.uv);
  const anyColor = parts.some((p) => p.g.attributes.color);
  let total = 0;
  for (const p of parts) for (const gr of p.groups) total += Math.min(gr.count, p.g.attributes.position.count - gr.start);

  const pos = new Float32Array(total * 3), nor = new Float32Array(total * 3);
  const uv = anyUv ? new Float32Array(total * 2) : null;
  const col = anyColor ? new Float32Array(total * 3) : null;
  const materials = []; const matIndex = new Map();
  const groups = [];
  let v = 0;
  for (const p of parts) {
    const P = p.g.attributes.position, N = p.g.attributes.normal, U = p.g.attributes.uv, C = p.g.attributes.color;
    for (const gr of p.groups) {
      const mat = p.mats[gr.materialIndex ?? 0] || p.mats[0];
      if (!matIndex.has(mat)) { matIndex.set(mat, materials.length); materials.push(mat); }
      const mi = matIndex.get(mat);
      const start = v, end = Math.min(gr.start + gr.count, P.count);
      for (let i = gr.start; i < end; i++, v++) {
        pos[v * 3] = P.getX(i); pos[v * 3 + 1] = P.getY(i); pos[v * 3 + 2] = P.getZ(i);
        nor[v * 3] = N.getX(i); nor[v * 3 + 1] = N.getY(i); nor[v * 3 + 2] = N.getZ(i);
        if (uv) { uv[v * 2] = U ? U.getX(i) : 0; uv[v * 2 + 1] = U ? U.getY(i) : 0; }
        if (col) {
          if (C) { col[v * 3] = C.getX(i); col[v * 3 + 1] = C.getY(i); col[v * 3 + 2] = C.getZ(i); }
          else { col[v * 3] = 1; col[v * 3 + 1] = 1; col[v * 3 + 2] = 1; } // material color shows through
        }
      }
      // merge with the previous group if it uses the same material
      const last = groups[groups.length - 1];
      if (last && last.materialIndex === mi && last.start + last.count === start) last.count += v - start;
      else groups.push({ start, count: v - start, materialIndex: mi });
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  if (uv) g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  if (col) g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  for (const gr of groups) g.addGroup(gr.start, gr.count, gr.materialIndex);

  // display materials: keep textures/colors; vertex colors on wherever the mesh has them
  const shown = materials.map((m) => prepareMaterial(m, !!col));
  const appearance = { materials: shown.map((m) => ({ color: '#' + (m.color ? m.color.getHexString() : 'ffffff'), texture: m.map || null, vertexColors: !!col })) };
  // single plain color and nothing else: not worth an appearance (keeps the old, simpler path)
  const plain = !uv && !col && shown.length === 1 && !shown[0].map;
  return { geometry: g, materials: shown, appearance: plain ? null : appearance, color: appearance.materials[0].color };
}

function prepareMaterial(src, vertexColors) {
  const m = src.clone();
  m.vertexColors = vertexColors;
  m.side = THREE.FrontSide;
  m.transparent = !!src.transparent && src.opacity < 1;
  if (m.map) { m.map.colorSpace = THREE.SRGBColorSpace; m.map.anisotropy = 4; m.map.needsUpdate = true; }
  // lit materials get Meshwerk's look; unlit (photo-textured) ones stay unlit
  if (m.isMeshPhongMaterial || m.isMeshLambertMaterial) {
    const s = new THREE.MeshStandardMaterial({ color: m.color, map: m.map, vertexColors, roughness: 0.6, metalness: 0.02, transparent: m.transparent, opacity: m.opacity });
    s.name = m.name;
    return s;
  }
  return m;
}

function flipNonIndexed(g) {
  for (const name of ['position', 'normal', 'uv', 'color']) {
    const at = g.attributes[name]; if (!at) continue;
    const a = at.array, k = at.itemSize, tri = k * 3;
    for (let i = 0; i < a.length; i += tri) for (let j = 0; j < k; j++) { const t = a[i + k + j]; a[i + k + j] = a[i + 2 * k + j]; a[i + 2 * k + j] = t; }
    at.needsUpdate = true;
  }
}

// Meshwerk-side helpers for objects that may have several materials
export function setEmissive(m, hex) { for (const mt of materialsOf(m)) if (mt.emissive) mt.emissive.setHex(hex); }
export function setWireframe(m, on) { for (const mt of materialsOf(m)) mt.wireframe = on; }

// For the 3MF writer: everything needed to save the look, in the object's own (local) space.
// Returns null for plain single-color objects.
export function appearanceOf(mesh) {
  if (!hasAppearance(mesh)) return null;
  const g = mesh.geometry;
  return {
    groups: g.groups.map((gr) => ({ start: gr.start, count: gr.count, materialIndex: gr.materialIndex })),
    uv: g.attributes.uv ? g.attributes.uv.array : null,
    color: g.attributes.color ? g.attributes.color.array : null,
    materials: mesh.userData.appearance.materials,
    indexed: !!g.index, // BVH adds an index (identity order per group); de-index with geometry.toNonIndexed()
  };
}

// texture → image bytes (JPEG) for saving
export async function textureBytes(tex, quality = 0.9) {
  const img = tex && tex.image;
  if (!img || !img.width) return null;
  const c = new OffscreenCanvas(img.width, img.height);
  c.getContext('2d').drawImage(img, 0, 0);
  const blob = await c.convertToBlob({ type: 'image/jpeg', quality });
  return { bytes: new Uint8Array(await blob.arrayBuffer()), mime: 'image/jpeg' };
}
