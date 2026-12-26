// Slicing with Bambu Studio's command-line slicer, run hidden. Main process only.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { unzipSync, strFromU8 } = require('fflate');
const { profileRoots, flatten, findProfile } = require('./profiles.js');

const PRINTER = 'Bambu Lab P1S 0.4 nozzle';

// layer height -> Bambu's process profile for the X1C/P1S family
const PROCESS_BY_LAYER = [
  [0.08, '0.08mm Extra Fine @BBL X1C'], [0.12, '0.12mm Fine @BBL X1C'], [0.16, '0.16mm Optimal @BBL X1C'],
  [0.20, '0.20mm Standard @BBL X1C'], [0.24, '0.24mm Draft @BBL X1C'], [0.28, '0.28mm Extra Draft @BBL X1C'],
];

// filament type -> Bambu profile base name
const FILAMENTS = {
  'PLA': 'Bambu PLA Basic', 'PLA Matte': 'Bambu PLA Matte', 'PLA Silk': 'Bambu PLA Silk', 'PLA-CF': 'Bambu PLA-CF',
  'PETG': 'Bambu PETG Basic', 'PETG-CF': 'Bambu PETG-CF', 'ABS': 'Bambu ABS', 'ASA': 'Bambu ASA',
  'TPU': 'Bambu TPU 95A', 'PC': 'Bambu PC', 'Support (PLA)': 'Bambu Support For PLA',
};
const FILAMENT_TYPES = Object.keys(FILAMENTS);

// the options the Print panel offers, with Bambu's defaults for a P1S
const DEFAULTS = {
  layer_height: 0.2, initial_layer_print_height: 0.2, wall_loops: 2, top_shell_layers: 5, bottom_shell_layers: 3,
  sparse_infill_density: 15, sparse_infill_pattern: 'grid',
  enable_support: false, support_type: 'tree(auto)', support_threshold_angle: 30, support_on_build_plate_only: false,
  brim_type: 'auto_brim', brim_width: 5,
  curr_bed_type: 'Textured PEI Plate',
};
const BED_TEMP_KEY = { 'Cool Plate': 'cool_plate_temp', 'Engineering Plate': 'eng_plate_temp', 'High Temp Plate': 'hot_plate_temp', 'Textured PEI Plate': 'textured_plate_temp' };

function processFor(layer) {
  let best = PROCESS_BY_LAYER[3];
  for (const p of PROCESS_BY_LAYER) if (Math.abs(p[0] - layer) < Math.abs(best[0] - layer)) best = p;
  return best[1];
}
function filamentProfile(roots, type) {
  const base = FILAMENTS[type] || FILAMENTS.PLA;
  for (const n of [`${base} @BBL P1S 0.4 nozzle`, `${base} @BBL X1C`, `${base} @BBL X1`]) if (findProfile(roots, 'filament', n)) return n;
  return `${FILAMENTS.PLA} @BBL X1C`;
}
const str = (v) => (typeof v === 'boolean' ? (v ? '1' : '0') : String(v));

function writeJson(dir, name, obj) { const p = path.join(dir, name); fs.writeFileSync(p, JSON.stringify(obj, null, 2)); return p; }

// settings: Print-panel values (see DEFAULTS); filaments: [{ type, color, nozzleTemp?, bedTemp? }]
function buildProfiles(dir, bambuExe, settings, filaments) {
  const roots = profileRoots(bambuExe);
  if (!roots.length) throw new Error('Bambu Studio profiles were not found. Is Bambu Studio installed?');
  const s = { ...DEFAULTS, ...settings };
  const machine = flatten(roots, 'machine', PRINTER);
  const proc = flatten(roots, 'process', processFor(s.layer_height));
  applySettings(proc, s);
  proc.curr_bed_type = s.curr_bed_type; machine.curr_bed_type = s.curr_bed_type;
  const slots = (filaments && filaments.length ? filaments : [{ type: 'PLA', color: '#F2F2F2' }]);
  const files = slots.map((f, i) => {
    const fp = flatten(roots, 'filament', filamentProfile(roots, f.type), `Meshwerk slot ${i + 1}`);
    fp.filament_colour = [f.color || '#F2F2F2'];
    if (f.nozzleTemp) { fp.nozzle_temperature = [str(f.nozzleTemp)]; fp.nozzle_temperature_initial_layer = [str(f.nozzleTemp)]; }
    const bedKey = BED_TEMP_KEY[s.curr_bed_type];
    if (f.bedTemp && bedKey) { fp[bedKey] = [str(f.bedTemp)]; fp[bedKey + '_initial_layer'] = [str(f.bedTemp)]; }
    return writeJson(dir, `filament${i + 1}.json`, fp);
  });
  return { machine: writeJson(dir, 'machine.json', machine), process: writeJson(dir, 'process.json', proc), filaments: files };
}

// Metadata/project_settings.config for a 3MF with several plates. Bambu Studio only keeps plates for its
// own project files, and those carry the printer, process and filament settings.
// plate: { w, d }; filaments: one { type, color } per slot
function projectConfig({ bambuExe, plate = { w: 256, d: 256 }, settings = {}, filaments = [] }) {
  const roots = profileRoots(bambuExe);
  if (!roots.length) throw new Error('Bambu Studio profiles were not found.');
  const s = { ...DEFAULTS, ...settings };
  const mini = plate.w === 180 && plate.d === 180;
  const machine = flatten(roots, 'machine', mini ? 'Bambu Lab A1 mini 0.4 nozzle' : PRINTER);
  let procName = processFor(s.layer_height);
  if (mini) { const n = procName.replace(/@BBL .*$/, '@BBL A1M'); procName = findProfile(roots, 'process', n) ? n : '0.20mm Standard @BBL A1M'; }
  const proc = flatten(roots, 'process', procName);
  applySettings(proc, s);
  const slots = filaments.length ? filaments : [{ type: 'PLA', color: '#F2F2F2' }];
  const names = slots.map((f) => {
    const base = FILAMENTS[f.type] || FILAMENTS.PLA;
    return mini && findProfile(roots, 'filament', `${base} @BBL A1M`) ? `${base} @BBL A1M` : filamentProfile(roots, f.type);
  });
  const profiles = names.map((n) => flatten(roots, 'filament', n));
  const out = { ...machine, ...proc };
  const skip = /^(name|from|type|instantiation|setting_id|compatible_|inherits|include)/;
  for (const key of new Set(profiles.flatMap((p) => Object.keys(p)))) {
    if (skip.test(key) || !profiles.some((p) => Array.isArray(p[key]))) continue;
    out[key] = profiles.flatMap((p) => [].concat(p[key] ?? ''));
  }
  delete out.instantiation; delete out.setting_id; delete out.type;
  // some filament values come once per extruder variant: this says which filament each entry belongs to
  out.filament_self_index = profiles.flatMap((p, i) => [].concat(p.filament_extruder_variant || '').map(() => String(i + 1)));
  if (!mini && (plate.w !== 256 || plate.d !== 256)) out.printable_area = ['0x0', `${plate.w}x0`, `${plate.w}x${plate.d}`, `0x${plate.d}`];
  Object.assign(out, {
    name: 'project_settings', from: 'project', version: '02.00.00.00', curr_bed_type: s.curr_bed_type,
    printer_settings_id: machine.name, print_settings_id: proc.name,
    filament_settings_id: names, filament_ids: profiles.map((p) => p.filament_id || ''),
    filament_colour: slots.map((f) => (f.color || '#F2F2F2').toUpperCase()),
  });
  return JSON.stringify(out, null, 2);
}

// the Print-panel values written onto a process profile
function applySettings(proc, s) {
  for (const k of ['layer_height', 'initial_layer_print_height', 'wall_loops', 'top_shell_layers', 'bottom_shell_layers',
    'sparse_infill_pattern', 'enable_support', 'support_type', 'support_threshold_angle', 'support_on_build_plate_only', 'brim_type', 'brim_width']) {
    proc[k] = str(s[k]);
  }
  proc.sparse_infill_density = `${s.sparse_infill_density}%`;
}

// read what the slicer reported: time, filament use, plate preview
function readResult(bytes) {
  const files = unzipSync(bytes, { filter: (f) => /^Metadata\/(slice_info\.config|plate_1\.png)$/.test(f.name) || f.name === 'Metadata/plate_1.gcode' });
  const info = files['Metadata/slice_info.config'] ? strFromU8(files['Metadata/slice_info.config']) : '';
  const meta = (k) => (info.match(new RegExp(`key="${k}" value="([^"]*)"`)) || [])[1];
  const filaments = [...info.matchAll(/<filament ([^>]*)\/>/g)].map((m) => {
    const a = (k) => (m[1].match(new RegExp(`${k}="([^"]*)"`)) || [])[1];
    return { id: +a('id'), type: a('type'), color: a('color'), grams: +a('used_g') || 0, meters: +a('used_m') || 0 };
  });
  const gcode = files['Metadata/plate_1.gcode'] ? strFromU8(files['Metadata/plate_1.gcode'].subarray(0, 4000)) : '';
  const p1sStart = gcode.length > 0 && files['Metadata/plate_1.gcode'] && strFromU8(files['Metadata/plate_1.gcode']).includes('M1002 gcode_claim_action');
  return {
    seconds: +meta('prediction') || 0,
    grams: +meta('weight') || filaments.reduce((a, f) => a + f.grams, 0),
    filaments,
    supportUsed: meta('support_used') === 'true',
    outside: meta('outside') === 'true',
    thumbnail: files['Metadata/plate_1.png'] || null,
    hasPrinterStartGcode: !!p1sStart,
  };
}

// slice a 3MF. project: the file is a Bambu project whose own settings should be used.
function slice({ bambuExe, input, project = false, settings = {}, filaments = [], onLog }) {
  return new Promise((resolve, reject) => {
    if (!bambuExe || bambuExe.startsWith('flatpak:')) return reject(new Error('Slicing needs Bambu Studio installed on this computer.'));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meshwerk-slice-'));
    const inFile = path.join(dir, 'scene.3mf');
    const outFile = path.join(dir, 'scene.gcode.3mf');
    fs.writeFileSync(inFile, Buffer.from(input));
    const args = ['--slice', '0'];
    if (!project) {
      let prof;
      try { prof = buildProfiles(dir, bambuExe, settings, filaments); } catch (e) { return reject(e); }
      args.push('--load-settings', `${prof.machine};${prof.process}`, '--load-filaments', prof.filaments.join(';'));
    }
    args.push('--export-3mf', outFile, inFile);
    const exe = bambuExe.endsWith('.app') ? path.join(bambuExe, 'Contents', 'MacOS', 'BambuStudio') : bambuExe;
    const child = spawn(exe, args, { cwd: dir, windowsHide: true, stdio: 'ignore' });
    const timer = setTimeout(() => { child.kill(); reject(new Error('Slicing took too long and was stopped.')); }, 10 * 60 * 1000);
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('exit', (code) => {
      clearTimeout(timer);
      if (code !== 0 || !fs.existsSync(outFile)) return reject(new Error(`Bambu Studio could not slice this (code ${code | 0}).`));
      const bytes = fs.readFileSync(outFile);
      const result = readResult(bytes);
      if (!result.hasPrinterStartGcode) return reject(new Error('The sliced file is missing the P1S start code, so it was not used. Please report this.'));
      resolve({ ...result, path: outFile, dir, bytes });
    });
  });
}

// default temperatures per filament type, from Bambu's own profiles (cached)
let defaultsCache = null;
function filamentDefaults(bambuExe) {
  if (defaultsCache) return defaultsCache;
  const roots = profileRoots(bambuExe);
  const out = {};
  for (const type of FILAMENT_TYPES) {
    try {
      const f = flatten(roots, 'filament', filamentProfile(roots, type));
      const first = (k) => { const v = f[k]; const n = parseFloat(Array.isArray(v) ? v[0] : v); return Number.isFinite(n) ? n : null; };
      out[type] = {
        nozzle: first('nozzle_temperature'),
        bed: { 'Cool Plate': first('cool_plate_temp'), 'Engineering Plate': first('eng_plate_temp'), 'High Temp Plate': first('hot_plate_temp'), 'Textured PEI Plate': first('textured_plate_temp') },
      };
    } catch {}
  }
  if (Object.keys(out).length) defaultsCache = out;
  return out;
}

module.exports = { slice, projectConfig, DEFAULTS, FILAMENT_TYPES, PROCESS_BY_LAYER, filamentDefaults };
