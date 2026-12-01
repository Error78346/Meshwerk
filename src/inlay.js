// Bottom inlay: text or a logo cut into the bottom face of an object and printed in another filament.
// The host gets the shape subtracted (CSG on a worker); the inlay stays as a child mesh of the host
// (mesh.userData.inlay = { extruder, color }) so it moves with it and exports as a separate part.
import * as THREE from 'three';
import { getFont, makeCurvedText, DETAIL_SHAPES, makeDetail } from './shapes.js';
import { fontPicker, lastFont } from './fontpicker.js';
import { rasterize, coverage } from './addpanel.js';
import { unzipSync } from 'fflate';

let ctx = null;
const DEFAULT_SLOTS = ['#f2f2f2', '#1a1a1a', '#d32f2f', '#1565c0', '#2e7d32', '#f9a825', '#6a1b9a', '#ff6f00'];

export function initInlay(context) { ctx = context; }
let previewReady = false; // true once the panel's preview shape has been built
export const inlayPreviewReady = () => previewReady;

export const inlaysOf = (host) => host.children.filter((c) => c.userData && c.userData.inlay);

function filamentSlots() {
  const s = ctx.state;
  if (s.bambu && s.bambu.filaments && s.bambu.filaments.length) return s.bambu.filaments.slice();
  return DEFAULT_SLOTS;
}

// ---------- first-layer height (one layer of text = one filament swap) ----------
const layerCache = new WeakMap();
function firstLayerHeight() {
  const doc = ctx.state.bambu;
  if (!doc || !doc.bytes) return 0.2;
  if (layerCache.has(doc)) return layerCache.get(doc);
  let h = 0.2;
  try {
    const z = unzipSync(doc.bytes, { filter: (f) => f.name === 'Metadata/project_settings.config' });
    const cfg = JSON.parse(new TextDecoder().decode(z['Metadata/project_settings.config']));
    const v = parseFloat(cfg.initial_layer_print_height ?? cfg.layer_height);
    if (v > 0.03 && v < 1) h = v;
  } catch {}
  layerCache.set(doc, h);
  return h;
}

// ---------- geometry for the inlay shape (flat, z from 0 to depth, centred on XY) ----------
async function textGeometry(text, height, depth, bend, fontFile = '') {
  const font = await getFont(ctx.api, fontFile);
  const g = makeCurvedText(font, text, height * 1.35, depth, bend);
  if (!g) throw new Error('Nothing to add');
  return g;
}
async function imageGeometry(raster, opts, size, depth) {
  const values = coverage(raster, opts.invert);
  const [r] = await ctx.job('trace', { values, w: raster.w, h: raster.h, threshold: opts.threshold, size, depth }, [values.buffer]);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(r.position, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(r.normal, 3));
  return g;
}
function normalise(g) {
  g.computeBoundingBox();
  const b = g.boundingBox; const c = new THREE.Vector3(); b.getCenter(c);
  g.translate(-c.x, -c.y, -b.min.z);
  g.computeBoundingBox(); g.computeBoundingSphere();
  return g;
}

// where the inlay sits: on the host's bottom face, readable from below unless mirror is off
function placement(host, o, s = 1) {
  const b = ctx.worldBox([host]); const c = new THREE.Vector3(); b.getCenter(c);
  const M = new THREE.Matrix4().makeTranslation(c.x + o.x, c.y + o.y, b.min.z)
    .multiply(new THREE.Matrix4().makeRotationZ(THREE.MathUtils.degToRad(o.rot)));
  if (o.mirror) M.multiply(new THREE.Matrix4().makeScale(-1, 1, 1));
  if (s !== 1) M.multiply(new THREE.Matrix4().makeScale(s, s, 1));
  return M;
}

// ---------- auto-shrink: largest scale (<= 1) at which the outline sits on the flat bottom ----------
function outlinePoints(g) {
  const p = g.attributes.position, seen = new Set(), out = [];
  for (let i = 0; i < p.count; i++) {
    if (p.getZ(i) > 1e-4) continue;
    const k = Math.round(p.getX(i) * 100) + ',' + Math.round(p.getY(i) * 100);
    if (seen.has(k)) continue; seen.add(k); out.push(new THREE.Vector2(p.getX(i), p.getY(i)));
  }
  const step = Math.max(1, Math.floor(out.length / 500));
  return out.filter((_, i) => i % step === 0);
}
const ray = new THREE.Raycaster(); ray.firstHitOnly = true;
const UP = new THREE.Vector3(0, 0, 1);
function fitScale(host, pts, o) {
  const minZ = ctx.worldBox([host]).min.z;
  host.updateMatrixWorld(true);
  const v = new THREE.Vector3();
  const fits = (s) => {
    const M = placement(host, o, s * 1.1); // keep a 10 % margin from the edge
    for (const p of pts) {
      v.set(p.x, p.y, 0).applyMatrix4(M);
      ray.set(new THREE.Vector3(v.x, v.y, minZ - 1), UP);
      const hit = ray.intersectObject(host, false)[0];
      if (!hit || hit.point.z > minZ + 0.05) return false;
    }
    return true;
  };
  if (fits(1)) return 1;
  let lo = 0, hi = 1;
  for (let i = 0; i < 12; i++) { const mid = (lo + hi) / 2; if (fits(mid)) lo = mid; else hi = mid; }
  return Math.max(lo, 0.02);
}

// ---------- the panel ----------
export function openInlay() {
  const host = ctx.state.selection[0];
  if (!host || ctx.state.selection.length !== 1) { ctx.toast('Select one object to put an inlay on', true); return; }
  const slots = filamentSlots();
  if (ctx.state.bambu && slots.length < 2) ctx.toast('This Bambu project has only one filament. Add a second one in Bambu Studio to print the inlay in another color.', true);
  ctx.setTool('inlay');
  const panel = ctx.panel;
  const layer = firstLayerHeight();
  const o = { mode: 'text', text: 'MESHWERK', height: 8, bend: 0, size: 30, shape: 'circle', depth: layer, rot: 0, x: 0, y: 0, mirror: true,
    fit: true, slot: Math.min(2, slots.length) - 1, threshold: 0.5, invert: false };
  let raster = null, rasterName = '';
  let base = null, pts = null, scale = 1;   // normalised inlay geometry, its outline, auto-shrink factor
  previewReady = false;
  let token = 0;
  const preview = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ color: slots[o.slot], transparent: true, opacity: 0.9, depthTest: false, side: THREE.DoubleSide }));
  preview.renderOrder = 20; preview.matrixAutoUpdate = false;
  ctx.scene.add(preview);
  const existing = inlaysOf(host);
  const mm = (v) => (Math.round(v * 100) / 100).toString();

  panel.innerHTML = `<h3>Bottom inlay</h3>
    <div class="seg" id="inMode"><button data-m="text" class="on">Text</button><button data-m="shape">Shape</button><button data-m="image">Logo</button></div>
    <div id="inText"><label>Text</label><input id="inT" type="text" value="${o.text}" spellcheck="false">
      <div id="inFont"></div>
      <label>Letter height (mm)</label><input id="inH" type="number" min="1" step="0.5" value="${o.height}">
      <label>Curve <b id="inBv">straight</b></label><input id="inB" type="range" min="-300" max="300" step="5" value="0"></div>
    <div id="inShape" class="hidden"><div class="shape-grid">${Object.entries(DETAIL_SHAPES).map(([k, s]) => `<button class="shape-btn${k === o.shape ? ' on' : ''}" data-s="${k}" title="${s.label}">${SHAPE_ICONS[k] || s.label}</button>`).join('')}</div>
      <label>Size (mm)</label><input id="inSS" type="number" min="1" step="1" value="${o.size}"></div>
    <div id="inImg" class="hidden"><label>Image</label><button class="btn" id="inPick" style="width:100%">Choose SVG / PNG…</button>
      <label>Size, longest side (mm)</label><input id="inS" type="number" min="1" step="1" value="${o.size}">
      <label>Threshold</label><input id="inThr" type="range" min="2" max="98" value="50">
      <label class="rb-check" style="margin-top:6px"><input id="inInv" type="checkbox"> Invert</label></div>
    <label>Depth</label><div class="seg" id="inLayers"><button data-l="1" class="on">1 layer</button><button data-l="2">2</button><button data-l="3">3</button></div>
    <div class="note" id="inDepthNote">${mm(layer)} mm: one layer, so only one filament swap</div>
    <label>Rotate <b id="inRv">0°</b></label><input id="inR" type="range" min="-180" max="180" step="5" value="0">
    <label>Move X / Y (mm)</label><div class="row" style="margin-top:0"><input id="inX" type="number" step="1" value="0"><input id="inY" type="number" step="1" value="0"></div>
    <label class="rb-check" style="margin-top:10px"><input id="inFit" type="checkbox" checked> Shrink to fit the bottom</label>
    <div class="note" id="inFitNote"></div>
    <label class="rb-check" style="margin-top:6px"><input id="inMir" type="checkbox" checked> Readable from underneath</label>
    <label>Filament</label><div class="swatches" id="inSlots" style="grid-template-columns:repeat(8,26px);padding:0">${slots.map((c, i) => `<button class="swatch${i === o.slot ? ' on' : ''}" data-i="${i}" title="Filament ${i + 1}" style="background:${c}"></button>`).join('')}</div>
    ${existing.length ? `<label>Inlays on this object</label>${existing.map((m, i) => `<div class="inlay-row"><span class="dot" style="background:${m.userData.inlay.color}"></span><span>${m.name}</span><span class="muted">F${m.userData.inlay.extruder}</span><button class="btn" data-rm="${i}">Remove</button></div>`).join('')}` : ''}
    <div class="row"><button class="btn" id="inBelow" title="Look at the bottom">View bottom</button><button class="btn" id="inC">Cancel</button><button class="btn primary" id="inGo">Apply</button></div>
    <div class="note">The shape is cut into the bottom and kept as its own part, so Bambu Studio prints it in the chosen filament. Apply again to add more details.</div>
    ${host.geometry.userData && host.geometry.userData.bbl ? '<div class="note" style="color:#f5c26b">This object comes from a Bambu project: cutting the inlay turns it into one body part, and any painting done on it in Bambu Studio is cleared.</div>' : ''}`;

  const $ = (s) => panel.querySelector(s);
  const close = () => {
    ctx.scene.remove(preview); preview.geometry.dispose();
    obs.disconnect();
    if (ctx.state.tool === 'inlay') ctx.setTool(null);
    ctx.requestRender();
  };
  // Esc / switching tools hides the panel: clean up then too
  const obs = new MutationObserver(() => { if (panel.classList.contains('hidden') || ctx.state.tool !== 'inlay') { ctx.scene.remove(preview); obs.disconnect(); ctx.requestRender(); } });
  obs.observe(panel, { attributes: true, attributeFilter: ['class'] });

  const place = () => {
    if (!base) { preview.visible = false; $('#inFitNote').textContent = ''; ctx.requestRender(); return; }
    scale = o.fit ? fitScale(host, pts, o) : 1;
    const fitNote = $('#inFitNote');
    if (!o.fit) fitNote.textContent = '';
    else if (scale >= 0.999) fitNote.textContent = 'Fits as is.';
    else if (scale <= 0.021) fitNote.textContent = 'The bottom has no flat area big enough here. Try moving it, or turn this off.';
    else fitNote.textContent = `Shrunk to ${Math.round(scale * 100)}% to fit` + (o.mode === 'text' ? ` (letters ${mm(o.height * scale)} mm)` : '') + '.'
      + (o.mode === 'text' && o.height * scale < 3 ? ' Letters under about 3 mm may not print clearly: shorten the text, curve it, or turn this off.' : '');
    preview.geometry = base;
    preview.matrix.copy(placement(host, o, scale)); preview.matrixWorldNeedsUpdate = true;
    preview.material.color.set(slots[o.slot]);
    preview.visible = true;
    ctx.requestRender();
  };
  const rebuild = async () => {
    const my = ++token;
    try {
      let g;
      if (o.mode === 'text') { if (!o.text.trim()) { base = null; place(); return; } g = await textGeometry(o.text, o.height, o.depth, o.bend, o.font); }
      else if (o.mode === 'shape') g = makeDetail(o.shape, o.size, o.depth);
      else { if (!raster) { base = null; place(); return; } g = await imageGeometry(raster, o, o.size, o.depth); }
      if (my !== token) return;
      base = normalise(g);
      pts = outlinePoints(base);
      previewReady = true;
      place();
    } catch (e) { if (my === token) ctx.toast(e.message, true); }
  };
  let timer = 0;
  const later = () => { clearTimeout(timer); timer = setTimeout(rebuild, 150); };

  panel.querySelectorAll('#inMode button').forEach((b) => b.onclick = () => {
    o.mode = b.dataset.m;
    panel.querySelectorAll('#inMode button').forEach((x) => x.classList.toggle('on', x === b));
    $('#inText').classList.toggle('hidden', o.mode !== 'text');
    $('#inShape').classList.toggle('hidden', o.mode !== 'shape');
    $('#inImg').classList.toggle('hidden', o.mode !== 'image');
    rebuild();
  });
  panel.querySelectorAll('.shape-btn').forEach((b) => b.onclick = () => {
    o.shape = b.dataset.s; panel.querySelectorAll('.shape-btn').forEach((x) => x.classList.toggle('on', x === b)); rebuild();
  });
  panel.querySelectorAll('#inLayers button').forEach((b) => b.onclick = () => {
    const n = +b.dataset.l; o.depth = layer * n;
    panel.querySelectorAll('#inLayers button').forEach((x) => x.classList.toggle('on', x === b));
    $('#inDepthNote').textContent = n === 1 ? `${mm(layer)} mm: one layer, so only one filament swap` : `${mm(o.depth)} mm: ${n} layers, so ${n} filament swaps`;
    rebuild();
  });
  $('#inT').oninput = (e) => { o.text = e.target.value; if (picker) picker.setText(o.text); later(); };
  // font: remembered from last time
  let picker = null;
  o.font = '';
  lastFont(ctx.api).then((f) => {
    o.font = f;
    picker = fontPicker($('#inFont'), ctx.api, { initial: f, text: o.text, onChange: (file) => { o.font = file; rebuild(); } });
    if (f) rebuild();
  });
  $('#inB').oninput = (e) => { o.bend = +e.target.value; $('#inBv').textContent = o.bend === 0 ? 'straight' : o.bend > 0 ? `arch ${o.bend}°` : `smile ${-o.bend}°`; later(); };
  for (const [id, key] of [['#inH', 'height'], ['#inS', 'size'], ['#inSS', 'size']]) {
    $(id).onchange = (e) => { const v = parseFloat(e.target.value); if (v > 0) { o[key] = v; rebuild(); } };
  }
  $('#inThr').oninput = (e) => { o.threshold = e.target.value / 100; later(); };
  $('#inInv').onchange = (e) => { o.invert = e.target.checked; rebuild(); };
  $('#inR').oninput = (e) => { o.rot = +e.target.value; $('#inRv').textContent = o.rot + '°'; place(); };
  $('#inX').oninput = (e) => { o.x = parseFloat(e.target.value) || 0; place(); };
  $('#inY').oninput = (e) => { o.y = parseFloat(e.target.value) || 0; place(); };
  panel.querySelectorAll('input[type=text], input[type=number]').forEach((el) => el.addEventListener('keydown', (e) => e.stopPropagation()));
  $('#inFit').onchange = (e) => { o.fit = e.target.checked; place(); };
  $('#inMir').onchange = (e) => { o.mirror = e.target.checked; place(); };
  panel.querySelectorAll('#inSlots .swatch').forEach((b) => b.onclick = () => {
    o.slot = +b.dataset.i; panel.querySelectorAll('#inSlots .swatch').forEach((x) => x.classList.toggle('on', x === b)); place();
  });
  $('#inPick').onclick = async () => {
    const files = await ctx.api.openDialog({ title: 'Choose a logo', kind: 'image' });
    if (!files.length) return;
    try { raster = await rasterize(files[0], 768); rasterName = files[0].name.replace(/\.[^.]+$/, ''); $('#inPick').textContent = files[0].name; rebuild(); }
    catch { ctx.toast(`Could not read ${files[0].name}`, true); }
  };
  $('#inBelow').onclick = () => ctx.viewBottom(host);
  $('#inC').onclick = close;
  panel.querySelectorAll('[data-rm]').forEach((b) => b.onclick = async () => { close(); await removeInlay(host, existing[+b.dataset.rm]); });
  $('#inGo').onclick = async () => {
    if (!base) { ctx.toast(o.mode === 'image' ? 'Choose an image first' : 'Type some text first', true); return; }
    const g = base, M = placement(host, o, scale);
    const label = o.mode === 'text' ? `Text “${o.text.trim()}”` : o.mode === 'shape' ? DETAIL_SHAPES[o.shape].label : (rasterName || 'Logo');
    close();
    await applyInlay(host, g, M, { extruder: o.slot + 1, color: slots[o.slot], name: label });
  };
  rebuild();
}

const ic = (d) => `<svg viewBox="0 0 24 24">${d}</svg>`;
const SHAPE_ICONS = {
  circle: ic('<circle cx="12" cy="12" r="8" fill="currentColor"/>'),
  ring: ic('<circle cx="12" cy="12" r="6.5" stroke-width="3.5"/>'),
  square: ic('<rect x="5" y="5" width="14" height="14" fill="currentColor"/>'),
  rounded: ic('<rect x="5" y="5" width="14" height="14" rx="3.5" fill="currentColor"/>'),
  triangle: ic('<path d="M12 4l8 14H4z" fill="currentColor"/>'),
  star: ic('<path d="M12 3l2.7 5.8 6.3.7-4.7 4.3 1.3 6.2L12 16.9 6.4 20l1.3-6.2L3 9.5l6.3-.7z" fill="currentColor"/>'),
  heart: ic('<path d="M12 20s-7-4.6-7-9.6A4 4 0 0 1 12 8a4 4 0 0 1 7 2.4c0 5-7 9.6-7 9.6z" fill="currentColor"/>'),
  hexagon: ic('<path d="M7.5 4.2h9L21 12l-4.5 7.8h-9L3 12z" fill="currentColor"/>'),
  diamond: ic('<path d="M12 3l6 9-6 9-6-9z" fill="currentColor"/>'),
};

// ---------- cut it in ----------
async function applyInlay(host, base, M, info) {
  await ctx.busy('Cutting inlay into the bottom', async () => {
    const inlay = base.clone().applyMatrix4(M);
    if (M.determinant() < 0) ctx.flipWinding(inlay);
    if (inlay.index) { const ni = inlay.toNonIndexed(); inlay.dispose(); inlay.copy(ni); }
    // the cutter pokes 0.5 mm below the bottom so the cut is clean (no coplanar faces)
    const minZ = ctx.worldBox([host]).min.z;
    const cutPos = new Float32Array(inlay.attributes.position.array);
    for (let i = 2; i < cutPos.length; i += 3) if (cutPos[i] < minZ + 1e-4) cutPos[i] -= 0.5;
    const hostItem = ctx.localItem(host);
    const cutter = { position: cutPos, normal: null, index: null };
    try {
      const [r] = await ctx.job('csg', { op: 'subtract', items: [hostItem, cutter], final: true }, ctx.itemTransfers([hostItem, cutter]));
      ctx.pushUndo();
      const next = ctx.createObject(ctx.geometryFromArrays(r), { name: host.name, color: host.userData.color, keepWorld: true });
      if (ctx.inherit) ctx.inherit(next, host);
      next.userData.extruder = host.userData.extruder;
      next.updateMatrixWorld(true);
      for (const old of inlaysOf(host)) next.attach(old.clone());
      next.attach(makeInlayMesh(inlay, info));
      ctx.removeObjects([host]);
      ctx.addObjects([next], { place: false });
      ctx.setSelection([next]);
      ctx.toast(`${info.name} cut into the bottom · filament ${info.extruder}`);
    } catch (e) { ctx.toast(e.message, true); }
  });
}

function makeInlayMesh(worldGeo, info) {
  worldGeo.computeBoundingBox();
  const c = new THREE.Vector3(); worldGeo.boundingBox.getCenter(c);
  worldGeo.translate(-c.x, -c.y, -c.z);
  worldGeo.computeBoundingBox(); worldGeo.computeBoundingSphere();
  const m = new THREE.Mesh(worldGeo, ctx.makeMaterial(info.color));
  m.position.copy(c);
  m.name = info.name;
  m.userData.inlay = { extruder: info.extruder, color: info.color };
  m.updateMatrixWorld(true);
  return m;
}

// put the material back where the inlay was
async function removeInlay(host, inlay) {
  await ctx.busy('Removing inlay', async () => {
    host.updateMatrixWorld(true); inlay.updateMatrixWorld(true);
    const a = ctx.localItem(host);
    const b = { ...ctx.localItem(inlay), matrix: inlay.matrixWorld.toArray() };
    try {
      const [r] = await ctx.job('csg', { op: 'union', items: [a, b], final: true }, ctx.itemTransfers([a, b]));
      ctx.pushUndo();
      const next = ctx.createObject(ctx.geometryFromArrays(r), { name: host.name, color: host.userData.color, keepWorld: true });
      if (ctx.inherit) ctx.inherit(next, host);
      next.userData.extruder = host.userData.extruder;
      next.updateMatrixWorld(true);
      for (const old of inlaysOf(host)) if (old !== inlay) next.attach(old.clone());
      ctx.removeObjects([host]);
      ctx.addObjects([next], { place: false });
      ctx.setSelection([next]);
      ctx.toast('Inlay removed');
    } catch (e) { ctx.toast(e.message, true); }
  });
}

// reopening a saved file: put a world-space part back on its host as an inlay
export function attachInlayWorld(host, worldGeo, info) {
  host.updateMatrixWorld(true);
  host.attach(makeInlayMesh(worldGeo, info));
}

// parts list written next to our 3MFs: object name -> [{ name, extruder }] (body first)
export function readPartsConfig(text) {
  const map = new Map();
  for (const m of text.matchAll(/<object id="[^"]*">([\s\S]*?)<\/object>/g)) {
    const head = m[1].split('<part')[0];
    const name = (head.match(/key="name" value="([^"]*)"/) || [])[1];
    const parts = [...m[1].matchAll(/<part\b[^>]*>([\s\S]*?)<\/part>/g)].map((p) => ({
      name: ((p[1].match(/key="name" value="([^"]*)"/) || [])[1] || '').replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'),
      extruder: +((p[1].match(/key="extruder" value="([^"]*)"/) || [])[1]) || 1,
    }));
    if (name && parts.length > 1) map.set(name.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'), parts);
  }
  return map;
}

// what export code needs: every inlay of an object, in world space
export function inlayParts(host) {
  host.updateMatrixWorld(true);
  return inlaysOf(host).map((m) => ({ mesh: m, name: m.name, extruder: m.userData.inlay.extruder, color: m.userData.inlay.color }));
}
