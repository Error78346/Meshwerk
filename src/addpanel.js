// Insert › Add window (like 3D Builder's Add): models, icons/images/SVGs, recents, and the shape library.
import { SHAPES } from './shapes.js';
import { ICONS } from './icons.js';
import { LIBRARY, makeLibraryShape } from './library.js';

const MODEL_EXT = ['msh', '3mf', 'stl', 'obj', 'ply', 'glb', 'gltf'];
const IMAGE_EXT = ['svg', 'png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif', 'ico'];
const MAX_RECENT = 16;
const ext = (n) => n.split('.').pop().toLowerCase();
const stem = (n) => n.replace(/\.[^.]+$/, '');
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

let ctx = null;
let sheet = null;

export function initAddPanel(context) {
  ctx = context;
  sheet = document.createElement('div');
  sheet.id = 'sheet';
  sheet.className = 'hidden';
  sheet.innerHTML = '<div class="sheet-card"></div>';
  sheet.addEventListener('mousedown', (e) => { if (e.target === sheet) close(); });
  document.body.appendChild(sheet);
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !sheet.classList.contains('hidden')) { e.stopPropagation(); close(); } }, true);
}

const card = () => sheet.querySelector('.sheet-card');
function open(html) { card().innerHTML = html; sheet.classList.remove('hidden'); }
function close() { sheet.classList.add('hidden'); card().innerHTML = ''; }

// ---------------- recents ----------------
async function getRecents() { const s = await ctx.api.getSettings(); return Array.isArray(s.recentAdds) ? s.recentAdds : []; }
async function remember(entry) {
  const list = (await getRecents()).filter((r) => r.path !== entry.path);
  list.unshift({ ...entry, used: Date.now() });
  await ctx.api.setSettings({ recentAdds: list.slice(0, MAX_RECENT) });
}
async function forget(path) { await ctx.api.setSettings({ recentAdds: (await getRecents()).filter((r) => r.path !== path) }); }

const MODEL_THUMB = '<svg viewBox="0 0 24 24"><path d="M12 2l9 5v10l-9 5-9-5V7z"/><path d="M3 7l9 5 9-5M12 12v10"/></svg>';

// ---------------- the Add window ----------------
export async function openAdd() {
  const recents = await getRecents();
  open(`
    <div class="sheet-head"><h2>Add</h2><button class="sheet-x" title="Close (Esc)">×</button></div>
    <div class="add-actions">
      <button class="add-big" data-a="model">${MODEL_THUMB}<b>3D model</b><span>3MF, GLB, OBJ, STL, PLY</span></button>
      <button class="add-big" data-a="image"><svg viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="M21 15l-5-5L5 21"/></svg><b>Icon or image</b><span>SVG, PNG, JPG… turned into 3D</span></button>
      <button class="add-big" data-a="library"><svg viewBox="0 0 24 24"><path d="M9 2v12a5 5 0 0 0 10 0v-2"/><circle cx="5" cy="19" r="3"/></svg><b>Shape library</b><span>Hooks, loops, brackets…</span></button>
    </div>
    <div class="sheet-sub">Recent</div>
    <div class="recent-grid">${recents.length ? recents.map((r, i) => `
      <div class="tile" data-i="${i}" title="${esc(r.path)}">
        <div class="tile-img">${r.thumb ? `<img src="${r.thumb}" alt="">` : MODEL_THUMB}</div>
        <div class="tile-name">${esc(r.name)}</div>
        <button class="tile-x" title="Remove from recent">×</button>
      </div>`).join('') : '<div class="empty">Things you add show up here so you can find them again.</div>'}
    </div>`);
  card().querySelector('.sheet-x').onclick = close;
  card().querySelector('[data-a=model]').onclick = async () => {
    const files = await ctx.api.openDialog({ title: 'Add 3D model', multi: true, kind: 'model' });
    if (!files.length) return;
    close();
    for (const f of files) remember({ path: f.path, name: stem(f.name), kind: 'model' });
    await ctx.importFiles(files);
  };
  card().querySelector('[data-a=image]').onclick = async () => {
    const files = await ctx.api.openDialog({ title: 'Add icon or image', kind: 'image' });
    if (files.length) openImageOptions(files[0]);
  };
  card().querySelector('[data-a=library]').onclick = () => openLibrary();
  card().querySelectorAll('.tile').forEach((el) => {
    const r = recents[+el.dataset.i];
    el.querySelector('.tile-x').onclick = async (e) => { e.stopPropagation(); await forget(r.path); openAdd(); };
    el.onclick = async () => {
      let f;
      try { f = await ctx.api.readFile(r.path); } catch { ctx.toast(`${r.name}: the file is gone`, true); await forget(r.path); openAdd(); return; }
      close();
      remember(r);
      if (r.kind === 'image') await addImage(f, r.opts || {});
      else await ctx.importFiles([f]);
    };
  });
}

// ---------------- shape library ----------------
// the boxes are Insert shapes (editable, lids linked); they are listed here too
const BOXES = ['box', 'boxlid', 'roundbox', 'roundlid'];
export function openLibrary() {
  open(`
    <div class="sheet-head"><h2>Shape library</h2><button class="sheet-x" title="Close (Esc)">×</button></div>
    <div class="lib-grid">${BOXES.map((k) => `<button class="tile lib" data-box="${k}"><div class="tile-img">${ICONS[k]}</div><div class="tile-name">${esc(SHAPES[k].label)}</div></button>`).join('')}${LIBRARY.map((s) => `<button class="tile lib" data-id="${s.id}"><div class="tile-img">${s.icon}</div><div class="tile-name">${esc(s.label)}</div></button>`).join('')}</div>`);
  card().querySelector('.sheet-x').onclick = close;
  card().querySelectorAll('.lib').forEach((b) => b.onclick = () => {
    if (b.dataset.box) { close(); ctx.insertShape(b.dataset.box); return; }
    const item = LIBRARY.find((s) => s.id === b.dataset.id);
    close();
    ctx.addGeometry(makeLibraryShape(item.id), item.label);
  });
}

// ---------------- icons / images / SVG -> 3D ----------------
export async function rasterize(file, maxSide) {
  const bytes = file.data instanceof Uint8Array ? file.data : new Uint8Array(file.data);
  const isSvg = ext(file.name) === 'svg';
  let img, w, h;
  if (isSvg) {
    const text = new TextDecoder().decode(bytes);
    const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
    const el = doc.documentElement;
    const vb = (el.getAttribute('viewBox') || '').split(/[\s,]+/).map(Number);
    let aw = parseFloat(el.getAttribute('width')), ah = parseFloat(el.getAttribute('height'));
    if (vb.length === 4 && vb[2] > 0 && vb[3] > 0) { aw = vb[2]; ah = vb[3]; }
    if (!(aw > 0 && ah > 0)) { aw = ah = 100; }
    const k = maxSide / Math.max(aw, ah);
    w = Math.max(1, Math.round(aw * k)); h = Math.max(1, Math.round(ah * k));
    el.setAttribute('width', w); el.setAttribute('height', h);
    const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(el)], { type: 'image/svg+xml' }));
    img = new Image(); img.src = url;
    try { await img.decode(); } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
  } else {
    img = await createImageBitmap(new Blob([bytes]));
    const k = Math.min(1, maxSide / Math.max(img.width, img.height)) || 1;
    // upscale small icons so the outline comes out smooth
    const up = Math.max(k, Math.min(4, 512 / Math.max(img.width, img.height)));
    w = Math.max(1, Math.round(img.width * up)); h = Math.max(1, Math.round(img.height * up));
  }
  const c = new OffscreenCanvas(w, h);
  const g = c.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingQuality = 'high';
  g.drawImage(img, 0, 0, w, h);
  const data = g.getImageData(0, 0, w, h).data;
  let transparent = false;
  for (let i = 3; i < data.length; i += 4 * 7) if (data[i] < 250) { transparent = true; break; }
  return { data, w, h, transparent, isSvg };
}

export function coverage(r, invert) {
  const v = new Uint8Array(r.w * r.h);
  for (let i = 0, j = 0; j < v.length; i += 4, j++) {
    const a = r.data[i + 3];
    let x;
    if (r.transparent) x = a; // shape = the opaque parts
    else x = 255 - Math.round(0.299 * r.data[i] + 0.587 * r.data[i + 1] + 0.114 * r.data[i + 2]); // dark = solid
    v[j] = invert ? 255 - x : x;
  }
  return v;
}

async function thumbOf(r) {
  const c = new OffscreenCanvas(72, 72);
  const g = c.getContext('2d');
  const k = 64 / Math.max(r.w, r.h);
  const img = new ImageData(new Uint8ClampedArray(r.data), r.w, r.h);
  const tmp = new OffscreenCanvas(r.w, r.h); tmp.getContext('2d').putImageData(img, 0, 0);
  g.drawImage(tmp, (72 - r.w * k) / 2, (72 - r.h * k) / 2, r.w * k, r.h * k);
  const blob = await c.convertToBlob({ type: 'image/png' });
  return await new Promise((res) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.readAsDataURL(blob); });
}

export async function openImageOptions(file) {
  let r;
  try { r = await rasterize(file, 768); } catch (e) { ctx.toast(`Could not read ${file.name}`, true); return; }
  const opts = { size: 50, depth: 3, threshold: 0.5, invert: false };
  open(`
    <div class="sheet-head"><h2>Add “${esc(stem(file.name))}”</h2><button class="sheet-x" title="Close (Esc)">×</button></div>
    <div class="img-opts">
      <canvas class="img-prev" width="260" height="260"></canvas>
      <div class="img-fields">
        <label>Size (longest side, mm)<input id="ioSize" type="number" min="1" step="1" value="${opts.size}"></label>
        <label>Thickness (mm)<input id="ioDepth" type="number" min="0.2" step="0.2" value="${opts.depth}"></label>
        <label>Threshold <b id="ioTv">50%</b><input id="ioThr" type="range" min="2" max="98" value="50"></label>
        <label class="chk"><input id="ioInv" type="checkbox"> Invert (use the light parts)</label>
        <div class="note">${r.transparent ? 'Using the opaque parts of the image.' : 'Using the dark parts of the image.'} The green preview is what becomes solid.</div>
        <div class="row"><button class="btn" id="ioCancel">Cancel</button><button class="btn primary" id="ioGo">Add to scene</button></div>
      </div>
    </div>`);
  const cv = card().querySelector('.img-prev');
  const draw = () => {
    const g = cv.getContext('2d');
    const v = coverage(r, opts.invert);
    const k = Math.min(cv.width / r.w, cv.height / r.h);
    const img = new ImageData(r.w, r.h);
    const t = opts.threshold * 255;
    for (let j = 0; j < v.length; j++) {
      const on = v[j] >= t, o = j * 4;
      img.data[o] = on ? 34 : 30; img.data[o + 1] = on ? 197 : 30; img.data[o + 2] = on ? 94 : 30; img.data[o + 3] = 255;
    }
    const tmp = new OffscreenCanvas(r.w, r.h); tmp.getContext('2d').putImageData(img, 0, 0);
    g.fillStyle = '#1e1e1e'; g.fillRect(0, 0, cv.width, cv.height);
    g.imageSmoothingEnabled = false;
    g.drawImage(tmp, (cv.width - r.w * k) / 2, (cv.height - r.h * k) / 2, r.w * k, r.h * k);
  };
  draw();
  const $ = (s) => card().querySelector(s);
  $('#ioThr').oninput = (e) => { opts.threshold = e.target.value / 100; $('#ioTv').textContent = e.target.value + '%'; draw(); };
  $('#ioInv').onchange = (e) => { opts.invert = e.target.checked; draw(); };
  $('#ioSize').onchange = (e) => { opts.size = Math.max(1, +e.target.value || 50); };
  $('#ioDepth').onchange = (e) => { opts.depth = Math.max(0.2, +e.target.value || 3); };
  $('.sheet-x').onclick = close; $('#ioCancel').onclick = close;
  $('#ioGo').onclick = async () => {
    opts.size = Math.max(1, +$('#ioSize').value || 50); opts.depth = Math.max(0.2, +$('#ioDepth').value || 3);
    close();
    const ok = await addImage(file, opts, r);
    if (ok && file.path) remember({ path: file.path, name: stem(file.name), kind: 'image', thumb: await thumbOf(r), opts });
  };
}

async function addImage(file, opts, raster) {
  const o = { size: 50, depth: 3, threshold: 0.5, invert: false, ...opts };
  return await ctx.busy(`Tracing ${file.name}`, async () => {
    const r = raster || await rasterize(file, 768);
    const values = coverage(r, o.invert);
    try {
      const [res] = await ctx.job('trace', { values, w: r.w, h: r.h, threshold: o.threshold, size: o.size, depth: o.depth }, [values.buffer],
        (p) => ctx.setBusy(`Tracing ${file.name}`, p));
      ctx.addResult(res, stem(file.name));
      return true;
    } catch (e) { ctx.toast(e.message, true); return false; }
  });
}

export const isImageFile = (name) => IMAGE_EXT.includes(ext(name));
export const isModelFile = (name) => MODEL_EXT.includes(ext(name));
