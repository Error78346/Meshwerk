// Print tab: print settings, slicing (Bambu Studio CLI, hidden) and sending to the P1S over the LAN,
// all in the Meshwerk window. Plain scenes use Meshwerk's own settings; a Bambu project's settings are
// read and patched in place (only the keys you change) through bambu.js.
import { readProjectSettings, patchProjectSettings } from './bambu.js';

let ctx = null;
let info = null;          // from main: defaults, filament types, layer heights, printer config
let printerState = { connected: false, state: 'NOT SET UP', trays: [] };
let lastSlice = null;     // { version, seconds, grams, filaments, thumbUrl, outside }
let panel = null;

const PATTERNS = [['grid', 'Grid'], ['gyroid', 'Gyroid'], ['honeycomb', 'Honeycomb'], ['cubic', 'Cubic'], ['triangles', 'Triangles'], ['adaptivecubic', 'Adaptive cubic'], ['lightning', 'Lightning'], ['line', 'Line']];
const BRIMS = [['auto_brim', 'Auto'], ['no_brim', 'None'], ['outer_only', 'Outer only'], ['outer_and_inner', 'Outer and inner']];
const PLATES = ['Textured PEI Plate', 'Cool Plate', 'Engineering Plate', 'High Temp Plate'];
const BED_KEY = { 'Cool Plate': 'cool_plate_temp', 'Engineering Plate': 'eng_plate_temp', 'High Temp Plate': 'hot_plate_temp', 'Textured PEI Plate': 'textured_plate_temp' };
const SLOT_COLORS = ['#F2F2F2', '#1A1A1A', '#D32F2F', '#1565C0'];
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export async function initPrintPanel(context) {
  ctx = context;
  panel = document.createElement('div');
  panel.id = 'printpanel';
  panel.className = 'hidden';
  document.querySelector('#viewport').appendChild(panel);
  ctx.api.onPrinterState((s) => { printerState = s; renderStatus(); ctx.refreshRibbon(); });
  ctx.api.onUploadProgress((p) => ctx.setBusy(`Sending to the printer`, p));
  try { info = await ctx.api.printInfo(); } catch (e) { console.warn('print backend', e); }
  try { handoff = await ctx.api.handoffInfo(); } catch {}
}

// ---------------- settings model ----------------
const project = () => ctx.state.bambu;
function plainSettings() {
  const s = ctx.settingsCache.printSettings || {};
  return { ...(info ? info.defaults : {}), ...s };
}
function plainSlots() {
  const saved = ctx.settingsCache.filamentSlots || [];
  return [0, 1, 2, 3].map((i) => ({ type: 'PLA', color: SLOT_COLORS[i], nozzleTemp: '', bedTemp: '', ...(saved[i] || {}) }));
}
function savePlain(settingsPatch, slots) {
  if (settingsPatch) ctx.settingsCache.printSettings = { ...(ctx.settingsCache.printSettings || {}), ...settingsPatch };
  if (slots) ctx.settingsCache.filamentSlots = slots;
  ctx.api.setSettings({ printSettings: ctx.settingsCache.printSettings, filamentSlots: ctx.settingsCache.filamentSlots });
}
function projectSettings() {
  try { return readProjectSettings(project().bytes) || {}; } catch { return {}; }
}
// current values for the form, from the project or from Meshwerk's own settings
function currentValues() {
  if (!project()) return plainSettings();
  const p = projectSettings();
  const num = (k, d) => (p[k] !== undefined ? parseFloat(p[k]) : d);
  return {
    layer_height: num('layer_height', 0.2), initial_layer_print_height: num('initial_layer_print_height', 0.2),
    wall_loops: num('wall_loops', 2), top_shell_layers: num('top_shell_layers', 5), bottom_shell_layers: num('bottom_shell_layers', 3),
    sparse_infill_density: parseFloat(p.sparse_infill_density) || 15, sparse_infill_pattern: p.sparse_infill_pattern || 'grid',
    enable_support: p.enable_support === '1', support_type: p.support_type || 'tree(auto)', support_threshold_angle: num('support_threshold_angle', 30),
    support_on_build_plate_only: p.support_on_build_plate_only === '1', brim_type: p.brim_type || 'auto_brim', brim_width: num('brim_width', 5),
    curr_bed_type: p.curr_bed_type || 'Textured PEI Plate',
  };
}
function setValue(key, value) {
  if (!project()) { savePlain({ [key]: value }); invalidate(); return; }
  const v = key === 'sparse_infill_density' ? `${value}%` : typeof value === 'boolean' ? (value ? '1' : '0') : String(value);
  const next = patchProjectSettings(project().bytes, { [key]: v });
  if (next !== project().bytes) { project().bytes = next; ctx.markDirty(); }
  invalidate();
}
function projectSlots() {
  const p = projectSettings();
  const n = (project().filaments || []).length || 1;
  const bedKey = BED_KEY[p.curr_bed_type] || 'textured_plate_temp';
  return Array.from({ length: n }, (_, i) => ({
    type: (p.filament_type || [])[i] || '', color: (project().filaments || [])[i] || '#cccccc',
    nozzleTemp: (p.nozzle_temperature || [])[i] || '', bedTemp: (p[bedKey] || [])[i] || '', preset: (p.filament_settings_id || [])[i] || '',
  }));
}
function setProjectTemp(kind, i, value) {
  const p = projectSettings();
  const keys = kind === 'nozzle' ? ['nozzle_temperature', 'nozzle_temperature_initial_layer'] : [BED_KEY[p.curr_bed_type] || 'textured_plate_temp', (BED_KEY[p.curr_bed_type] || 'textured_plate_temp') + '_initial_layer'];
  const patch = {};
  for (const k of keys) { if (!Array.isArray(p[k])) continue; const arr = p[k].slice(); arr[i] = String(value); patch[k] = arr; }
  if (!Object.keys(patch).length) return;
  const next = patchProjectSettings(project().bytes, patch);
  if (next !== project().bytes) { project().bytes = next; ctx.markDirty(); }
  invalidate();
}
function invalidate() { if (lastSlice) { lastSlice.stale = true; renderResult(); ctx.refreshRibbon(); } }

// highest filament slot the scene uses (objects + bottom inlays)
function slotsUsed() {
  let n = 1;
  for (const m of ctx.state.objects) {
    if (!m.visible) continue;
    n = Math.max(n, m.userData.extruder || 1);
    for (const k of ctx.inlaysOf(m)) n = Math.max(n, k.userData.inlay.extruder || 1);
  }
  return Math.min(n, 16);
}

// ---------------- panel ----------------
export function showPrintPanel(on) {
  panel.classList.toggle('hidden', !on);
  document.body.classList.toggle('pp-open', on); // moves messages clear of the panel
  if (on) render();
}

function render() {
  const v = currentValues();
  const isProj = !!project();
  const slots = isProj ? projectSlots() : plainSlots();
  const layers = info ? info.layers : [0.08, 0.12, 0.16, 0.2, 0.24, 0.28];
  const sel = (key, opts, cur) => `<select data-k="${key}">${opts.map(([val, label]) => `<option value="${val}" ${String(cur) === String(val) ? 'selected' : ''}>${label}</option>`).join('')}</select>`;
  const num = (key, cur, step, min, max) => `<input type="number" data-k="${key}" value="${cur}" step="${step}" min="${min}" max="${max}">`;
  panel.innerHTML = `
    <div class="pp-sec" id="ppStatus"></div>
    ${info && !info.bambu ? '<div class="pp-warn">Bambu Studio was not found. It is needed for slicing (Meshwerk uses its slicer in the background).</div>' : ''}
    ${isProj ? '<div class="pp-note">Bambu project: changes go straight into its print settings; everything you don\'t touch stays exactly as Bambu Studio saved it.</div>' : ''}
    <details class="pp-sec" open><summary>Quality</summary>
      <label>Layer height ${sel('layer_height', layers.map((l) => [l, l.toFixed(2) + ' mm']), v.layer_height)}</label>
      <label>First layer (mm) ${num('initial_layer_print_height', v.initial_layer_print_height, 0.02, 0.08, 0.4)}</label>
      <label>Walls ${num('wall_loops', v.wall_loops, 1, 1, 12)}</label>
      <label>Top layers ${num('top_shell_layers', v.top_shell_layers, 1, 0, 30)}</label>
      <label>Bottom layers ${num('bottom_shell_layers', v.bottom_shell_layers, 1, 0, 30)}</label>
    </details>
    <details class="pp-sec" open><summary>Strength</summary>
      <label>Infill <b id="ppInf">${v.sparse_infill_density}%</b><input type="range" data-k="sparse_infill_density" min="0" max="100" step="5" value="${v.sparse_infill_density}"></label>
      <label>Pattern ${sel('sparse_infill_pattern', PATTERNS, v.sparse_infill_pattern)}</label>
    </details>
    <details class="pp-sec" open><summary>Supports &amp; adhesion</summary>
      <label class="chk"><input type="checkbox" data-k="enable_support" ${v.enable_support ? 'checked' : ''}> Supports</label>
      <label>Type ${sel('support_type', [['tree(auto)', 'Tree'], ['normal(auto)', 'Normal']], v.support_type)}</label>
      <label>Overhang angle ${num('support_threshold_angle', v.support_threshold_angle, 5, 0, 90)}</label>
      <label class="chk"><input type="checkbox" data-k="support_on_build_plate_only" ${v.support_on_build_plate_only ? 'checked' : ''}> Only from the plate</label>
      <label>Brim ${sel('brim_type', BRIMS, v.brim_type)}</label>
      <label>Brim width (mm) ${num('brim_width', v.brim_width, 1, 0, 30)}</label>
    </details>
    <details class="pp-sec" open><summary>Filament &amp; plate</summary>
      <label>Plate ${sel('curr_bed_type', PLATES.map((p) => [p, p]), v.curr_bed_type)}</label>
      <div class="pp-slots">${slots.map((s, i) => `
        <div class="pp-slot" data-i="${i}">
          <span class="pp-n">${i + 1}</span>
          ${isProj ? `<span class="pp-sw" style="background:${esc(s.color)}" title="${esc(s.preset)}"></span><span class="pp-type">${esc(s.type)}</span>`
            : `<input type="color" class="pp-col" value="${esc(s.color).slice(0, 7)}"><select class="pp-ft">${(info ? info.filamentTypes : ['PLA']).map((t) => `<option ${t === s.type ? 'selected' : ''}>${t}</option>`).join('')}</select>`}
          ${(() => {
            // show the filament's default temperatures; a value you type overrides it
            const d = (!isProj && info && info.filamentDefaults && info.filamentDefaults[s.type]) || null;
            const dn = d ? d.nozzle : null, db = d ? d.bed[v.curr_bed_type] : null;
            return `<input type="number" class="pp-nt ${!s.nozzleTemp && dn ? 'dflt' : ''}" data-def="${dn ?? ''}" placeholder="°C" title="Nozzle temperature${dn ? ` (default ${dn}°)` : ''}" value="${esc(s.nozzleTemp || dn || '')}">
              <input type="number" class="pp-bt ${!s.bedTemp && db != null ? 'dflt' : ''}" data-def="${db ?? ''}" placeholder="bed" title="Bed temperature${db != null ? ` (default ${db}° on ${v.curr_bed_type})` : ''}" value="${esc(s.bedTemp || (db ?? ''))}">`;
          })()}
          ${!isProj ? `<button class="pp-assign" title="Print the selected objects with this filament">◂ sel</button>` : ''}
        </div>`).join('')}</div>
      ${!isProj ? '<button class="btn pp-full" id="ppAms">Use the filaments loaded in the AMS</button>' : '<div class="pp-note">Change filament types and slots in Bambu Studio.</div>'}
    </details>
    <details class="pp-sec" open><summary>When printing</summary>
      <label>Send prints with <select id="ppVia">
        <option value="connect" ${printVia() === 'connect' ? 'selected' : ''}>Bambu Connect</option>
        <option value="studio" ${printVia() === 'studio' ? 'selected' : ''}>Bambu Studio</option>
        <option value="lan" ${printVia() === 'lan' ? 'selected' : ''}>Direct (Developer mode)</option>
      </select></label>
      <div class="pp-note" id="ppViaNote">${viaNote()}</div>
      <div id="ppLanOpts" class="${printVia() === 'lan' ? '' : 'hidden'}">
        <label class="chk"><input type="checkbox" id="ppLevel" ${ctx.settingsCache.printLevel !== false ? 'checked' : ''}> Bed leveling</label>
        <label class="chk"><input type="checkbox" id="ppTimelapse" ${ctx.settingsCache.printTimelapse ? 'checked' : ''}> Timelapse</label>
      </div>
    </details>
    <div class="pp-sec" id="ppResult"></div>`;

  // wire up
  panel.querySelectorAll('[data-k]').forEach((el) => {
    const key = el.dataset.k;
    const read = () => (el.type === 'checkbox' ? el.checked : el.tagName === 'SELECT' ? (isNaN(+el.value) || key.includes('type') || key.includes('pattern') ? el.value : +el.value) : +el.value);
    el.addEventListener(el.type === 'range' ? 'input' : 'change', () => {
      if (key === 'sparse_infill_density') panel.querySelector('#ppInf').textContent = el.value + '%';
      setValue(key, read());
      if (key === 'curr_bed_type') render(); // bed temperatures depend on the plate
    });
    el.addEventListener('keydown', (e) => e.stopPropagation());
  });
  panel.querySelectorAll('.pp-slot').forEach((row) => {
    const i = +row.dataset.i;
    const nt = row.querySelector('.pp-nt'), bt = row.querySelector('.pp-bt');
    [nt, bt].forEach((x) => x.addEventListener('keydown', (e) => e.stopPropagation()));
    if (isProj) {
      nt.onchange = () => { if (+nt.value > 0) setProjectTemp('nozzle', i, +nt.value); };
      bt.onchange = () => { if (+bt.value >= 0 && bt.value !== '') setProjectTemp('bed', i, +bt.value); };
      return;
    }
    const update = () => {
      const all = plainSlots();
      const typeChanged = all[i].type !== row.querySelector('.pp-ft').value;
      // a value equal to the default is not an override
      const own = (el) => (el.value && !typeChanged && +el.value !== +el.dataset.def ? +el.value : '');
      all[i] = { type: row.querySelector('.pp-ft').value, color: row.querySelector('.pp-col').value, nozzleTemp: own(nt), bedTemp: own(bt) };
      savePlain(null, all);
      recolorSlot(i + 1, all[i].color);
      invalidate();
      if (typeChanged) render(); // new filament: show its default temperatures
      else { nt.classList.toggle('dflt', !all[i].nozzleTemp); bt.classList.toggle('dflt', !all[i].bedTemp); }
    };
    row.querySelector('.pp-ft').onchange = update;
    row.querySelector('.pp-col').onchange = update;
    nt.onchange = update; bt.onchange = update;
    row.querySelector('.pp-assign').onclick = () => assignSlot(i + 1, row.querySelector('.pp-col').value);
  });
  const ams = panel.querySelector('#ppAms');
  if (ams) ams.onclick = useAms;
  panel.querySelector('#ppVia').onchange = (e) => {
    ctx.settingsCache.printVia = e.target.value; ctx.api.setSettings({ printVia: e.target.value });
    panel.querySelector('#ppViaNote').innerHTML = viaNote();
    panel.querySelector('#ppLanOpts').classList.toggle('hidden', e.target.value !== 'lan');
    ctx.refreshRibbon();
  };
  panel.querySelector('#ppLevel').onchange = (e) => { ctx.settingsCache.printLevel = e.target.checked; ctx.api.setSettings({ printLevel: e.target.checked }); };
  panel.querySelector('#ppTimelapse').onchange = (e) => { ctx.settingsCache.printTimelapse = e.target.checked; ctx.api.setSettings({ printTimelapse: e.target.checked }); };
  renderStatus();
  renderResult();
}

function recolorSlot(slot, color) {
  for (const m of ctx.state.objects) if ((m.userData.extruder || 1) === slot) ctx.setColor(m, color);
  ctx.refreshAll();
}
function assignSlot(slot, color) {
  if (!ctx.state.selection.length) { ctx.toast('Select the objects to print with this filament', true); return; }
  ctx.pushUndo();
  for (const m of ctx.state.selection) { m.userData.extruder = slot; ctx.setColor(m, color); }
  ctx.refreshAll(); invalidate();
  ctx.toast(`Selection prints with filament ${slot}`);
}
function useAms() {
  const trays = (printerState.trays || []).filter((t) => t.type);
  if (!trays.length) { ctx.toast(printerState.connected ? 'No filament reported in the AMS' : 'Connect the printer first (Print › Printer)', true); return; }
  const all = plainSlots();
  for (const t of trays) {
    const type = (info.filamentTypes.find((x) => x.toUpperCase() === t.type.toUpperCase()) || info.filamentTypes.find((x) => t.type.toUpperCase().startsWith(x.toUpperCase())) || 'PLA');
    all[t.slot] = { ...all[t.slot], type, color: t.color || all[t.slot].color };
    recolorSlot(t.slot + 1, all[t.slot].color);
  }
  savePlain(null, all);
  render(); invalidate();
  ctx.toast('Filament slots set from the AMS');
}

// ---------------- status + result ----------------
function fmtTime(sec) { const h = Math.floor(sec / 3600), m = Math.round((sec % 3600) / 60); return h ? `${h} h ${m} min` : `${m} min`; }
const STATE_LABEL = { IDLE: 'Ready', RUNNING: 'Printing', PAUSE: 'Paused', FINISH: 'Finished', FAILED: 'Failed', PREPARE: 'Preparing', OFFLINE: 'Offline', 'NOT SET UP': 'Not set up' };

function renderStatus() {
  const el = panel && panel.querySelector('#ppStatus');
  if (!el) return;
  const s = printerState;
  const name = (info && info.printer && info.printer.name) || 'P1S';
  const label = s.error ? s.error : STATE_LABEL[s.state] || s.state;
  const prog = s.state === 'RUNNING' || s.state === 'PAUSE' ? ` · ${s.percent ?? 0}% · ${s.minutesLeft ?? '?'} min left` : '';
  el.innerHTML = `<div class="pp-printer"><span class="pp-dot ${s.connected ? 'on' : ''}"></span><b>${esc(name)}</b><span class="pp-state">${esc(label)}${esc(prog)}</span></div>
    ${s.connected ? `<div class="pp-temps">Nozzle ${s.nozzle ?? '–'}° · Bed ${s.bed ?? '–'}°${s.file ? ` · ${esc(s.file)}` : ''}</div>
    <div class="pp-ams">${(s.trays || []).map((t) => `<span class="pp-tray" title="AMS slot ${t.slot + 1}: ${esc(t.type || 'empty')}" style="background:${t.color || 'transparent'}">${t.type ? '' : '–'}</span>`).join('')}</div>` : ''}`;
}

function renderResult() {
  const el = panel && panel.querySelector('#ppResult');
  if (!el) return;
  if (!lastSlice) { el.innerHTML = '<div class="pp-note">Press <b>Slice</b> to see print time and filament use.</div>'; return; }
  const r = lastSlice;
  el.innerHTML = `${r.thumbUrl ? `<img class="pp-thumb" src="${r.thumbUrl}" alt="">` : ''}
    <div class="pp-time">${fmtTime(r.seconds)} · ${r.grams.toFixed(1)} g</div>
    <div class="pp-fil">${r.filaments.map((f) => `<span><i style="background:${esc(f.color)}"></i>${f.id}: ${esc(f.type)} ${f.grams.toFixed(1)} g</span>`).join('')}</div>
    ${r.outside ? '<div class="pp-warn">Something is outside the plate.</div>' : ''}
    ${r.stale ? '<div class="pp-warn">The scene or settings changed since slicing; Print will slice again first.</div>' : ''}`;
}

// ---------------- actions (ribbon) ----------------
export async function slice() {
  if (!ctx.state.objects.length) { ctx.toast('Add something to the scene first', true); return null; }
  return await ctx.busy('Slicing', async () => {
    try {
      const isProj = !!project();
      const bytes = isProj ? await ctx.buildBambu() : await ctx.build3mf(false, { only: ctx.state.activePlate });
      ctx.setBusy('Slicing with Bambu Studio', null);
      const used = isProj ? null : slotsUsed();
      const job = isProj ? { bytes, project: true, name: ctx.state.docName }
        : { bytes, project: false, settings: plainSettings(), filaments: plainSlots().slice(0, used).map((s) => ({ type: s.type, color: s.color, nozzleTemp: s.nozzleTemp || null, bedTemp: s.bedTemp || null })), name: ctx.state.docName };
      const r = await ctx.api.slice(job);
      if (lastSlice && lastSlice.thumbUrl) URL.revokeObjectURL(lastSlice.thumbUrl);
      lastSlice = { ...r, version: ctx.state.version, thumbUrl: r.thumbnail ? URL.createObjectURL(new Blob([r.thumbnail], { type: 'image/png' })) : null, stale: false };
      renderResult(); ctx.refreshRibbon();
      ctx.toast(`Sliced: ${fmtTime(r.seconds)}, ${r.grams.toFixed(1)} g`);
      return lastSlice;
    } catch (e) { ctx.toast(String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), true); return null; }
  });
}

// how prints leave Meshwerk: Bambu Connect / Bambu Studio (no Developer mode needed) or direct LAN
let handoff = { connect: false, studio: true };
export const printVia = () => ctx.settingsCache.printVia || (handoff.connect ? 'connect' : 'studio');
function viaNote() {
  const v = printVia();
  if (v === 'connect') return handoff.connect
    ? 'Bambu\'s official sender: confirm the printer and AMS slots in its window, then it prints. Works without Developer mode.'
    : 'Bambu Connect isn\'t installed. It\'s free from Bambu Lab: <a href="#" id="ppGetConnect">get Bambu Connect</a>. Until then, choose Bambu Studio.';
  if (v === 'studio') return 'Opens the sliced file in Bambu Studio, ready to print: check the preview and click Print there.';
  return 'Sends straight to the printer over your network. Needs LAN Only + Developer mode on the printer (Print › Set up printer).';
}
document.addEventListener('click', (e) => { if (e.target && e.target.id === 'ppGetConnect') { e.preventDefault(); ctx.api.openBambuConnectPage(); } });

export async function printNow() {
  try { handoff = await ctx.api.handoffInfo(); } catch {}
  const via = printVia();
  if (via !== 'lan') {
    if (!lastSlice || lastSlice.stale || lastSlice.version !== ctx.state.version) { if (!(await slice())) return; }
    const r = await ctx.api.handoff(via).catch((e) => ({ ok: false, error: String(e.message || e) }));
    if (r.ok) ctx.toast(via === 'connect' ? 'Sent to Bambu Connect: confirm the printer there' : 'Opened in Bambu Studio: click Print there');
    else if (r.missing === 'connect') {
      const a = await ctx.ask('Bambu Connect isn\'t installed', 'Bambu Connect is Bambu Lab\'s free app for sending prints from other programs (no Developer mode needed).\n\nGet it from Bambu Lab, or send this print through Bambu Studio instead.', ['Use Bambu Studio', 'Get Bambu Connect', 'Cancel']);
      if (a === 0) { ctx.settingsCache.printVia = 'studio'; ctx.api.setSettings({ printVia: 'studio' }); if (panel && !panel.classList.contains('hidden')) render(); return printNow(); }
      if (a === 1) ctx.api.openBambuConnectPage();
    } else ctx.toast(r.missing === 'studio' ? 'Bambu Studio was not found' : (r.error || 'Could not hand the print over'), true);
    return;
  }
  if (!printerState.connected) { openPrinterSetup(); return; }
  if (!lastSlice || lastSlice.stale || lastSlice.version !== ctx.state.version) { if (!(await slice())) return; }
  const r = lastSlice;
  const trays = printerState.trays || [];
  const ok = await ctx.ask('Start printing?', `${(info.printer && info.printer.name) || 'P1S'}: ${fmtTime(r.seconds)}, ${r.grams.toFixed(1)} g.\n\n${r.filaments.map((f) => `Filament ${f.id} (${f.type}) → AMS slot ${f.id}${trays[f.id - 1] && trays[f.id - 1].type ? ` (${trays[f.id - 1].type} loaded)` : ''}`).join('\n')}\n\nMake sure the plate is clean and in place.`, ['Print', 'Cancel']);
  if (ok !== 0) return;
  await ctx.busy('Sending to the printer', async () => {
    try {
      const mapping = r.filaments.map((f) => f.id - 1);
      const name = await ctx.api.sendPrint({ useAms: trays.some((t) => t.type), amsMapping: mapping, bedLeveling: ctx.settingsCache.printLevel !== false, timelapse: !!ctx.settingsCache.printTimelapse });
      ctx.toast(`Printing ${name}`);
    } catch (e) { ctx.toast(String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), true); }
  });
}

export async function saveSliced() {
  if (!lastSlice) { if (!(await slice())) return; }
  const p = await ctx.api.saveGcode();
  if (p) ctx.toast(`Saved ${p.split(/[\\/]/).pop()}`);
}

export async function control(cmd) {
  if (cmd === 'stop' && (await ctx.ask('Stop the print?', 'The current print will be cancelled. This cannot be undone.', ['Stop print', 'Keep printing'])) !== 0) return;
  try { await ctx.api.printControl(cmd); } catch (e) { ctx.toast(String(e.message || e), true); }
}

export const printerStatus = () => printerState;
export const printerInfo = () => info && info.printer;
export const hasSlice = () => !!lastSlice && !lastSlice.stale && lastSlice.version === ctx.state.version;

// ---------------- printer setup ----------------
export async function openPrinterSetup() {
  const c = (info && info.printer) || {};
  const sheet = document.querySelector('#sheet');
  const card = sheet.querySelector('.sheet-card');
  card.innerHTML = `
    <div class="sheet-head"><h2>Printer</h2><button class="sheet-x" title="Close (Esc)">×</button></div>
    <div class="pp-setup">
      <p class="pp-note">The Print page watches your P1S over your home network: progress, temperatures, fans, camera and AMS. It needs the printer's IP address, serial number and access code (printer screen: <b>Settings › WLAN</b> for the IP and access code, <b>Settings › Device</b> for the serial). The code is stored encrypted on this PC. Printing itself goes through Bambu Connect and doesn't need this; Developer mode is only needed to pause, stop or start prints directly from Meshwerk.</p>
      <div class="row" style="justify-content:flex-start;margin-top:0"><button class="btn primary" id="psImport">Import from Bambu Studio</button><button class="btn" id="psFind">Find printers on my network</button></div>
      <div id="psFound" class="pp-note"></div>
      <label>Name<input id="psName" value="${esc(c.name || 'P1S')}"></label>
      <label>IP address<input id="psIp" placeholder="192.168.1.50" value="${esc(c.ip)}"></label>
      <label>Serial number<input id="psSerial" placeholder="01P00A…" value="${esc(c.serial)}"></label>
      <label>Access code<input id="psCode" type="password" autocomplete="off" placeholder="${c.hasCode ? '•••••••• (saved; type to change)' : '8 characters, from the printer screen'}"></label>
      <div class="row"><button class="btn" id="psCancel">Cancel</button><button class="btn primary" id="psSave">Save and connect</button></div>
    </div>`;
  sheet.classList.remove('hidden');
  const $ = (s) => card.querySelector(s);
  card.querySelectorAll('input').forEach((el) => el.addEventListener('keydown', (e) => e.stopPropagation()));
  const close = () => { sheet.classList.add('hidden'); card.innerHTML = ''; };
  $('.sheet-x').onclick = close; $('#psCancel').onclick = close;
  $('#psImport').onclick = async () => {
    $('#psFound').textContent = 'Reading Bambu Studio\'s printer and looking for it on your network…';
    const r = await ctx.api.importPrinterFromStudio().catch((e) => ({ ok: false, reason: String(e.message || e) }));
    if (!r.ok) { $('#psFound').textContent = r.reason; return; }
    $('#psSerial').value = r.serial; $('#psIp').value = r.ip || ''; if (r.name) $('#psName').value = r.name;
    $('#psCode').value = ''; $('#psCode').placeholder = '•••••••• (imported from Bambu Studio)';
    c.hasCode = true;
    info = await ctx.api.printInfo();
    $('#psFound').textContent = r.foundIp
      ? `Imported ${r.name || 'the printer'} (${r.ip}) from Bambu Studio and connecting.${r.printers > 1 ? ' Bambu Studio knows several printers; this is the one it used last.' : ''}`
      : 'Imported the serial number and access code. The printer didn\'t answer on the network, so type its IP address (printer screen: Settings › WLAN) and press Save.';
    renderStatus();
    if (r.foundIp) setTimeout(close, 1800);
  };
  $('#psFind').onclick = async () => {
    $('#psFound').textContent = 'Looking…';
    const list = await ctx.api.discoverPrinters().catch(() => []);
    if (!list.length) { $('#psFound').textContent = 'None found. Type the IP and serial from the printer screen (Settings › Device).'; return; }
    const p = list[0];
    $('#psIp').value = p.ip; $('#psSerial').value = p.serial; if (p.name) $('#psName').value = p.name;
    $('#psFound').textContent = `Found ${list.map((x) => `${x.name} (${x.ip})`).join(', ')}`;
  };
  $('#psSave').onclick = async () => {
    const cfg = { name: $('#psName').value.trim(), ip: $('#psIp').value.trim(), serial: $('#psSerial').value.trim(), accessCode: $('#psCode').value.trim() };
    if (!cfg.ip || !cfg.serial || (!cfg.accessCode && !c.hasCode)) { ctx.toast('Fill in the IP, serial number and access code', true); return; }
    await ctx.api.savePrinter(cfg);
    info = await ctx.api.printInfo();
    close();
    ctx.toast('Connecting to the printer…');
    renderStatus();
  };
}
