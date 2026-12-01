// Bambu Studio system profiles -> complete, flat JSON files the command-line slicer can use.
// Bambu's profiles only store differences: each names a parent ("inherits") and printer profiles pull
// in their g-code templates ("include"). The CLI does not follow that chain (it silently falls back to
// generic defaults: 200 mm bed, no P1S start g-code), so we merge it ourselves. Node / main process only.
const fs = require('fs');
const path = require('path');

function profileRoots(bambuExe) {
  const roots = [];
  if (bambuExe && !bambuExe.startsWith('flatpak:')) {
    const dir = bambuExe.endsWith('.app') ? path.join(bambuExe, 'Contents', 'Resources') : path.join(path.dirname(bambuExe), 'resources');
    roots.push(path.join(dir, 'profiles', 'BBL'));
  }
  const appdata = process.env.APPDATA || path.join(require('os').homedir(), process.platform === 'darwin' ? 'Library/Application Support' : '.config');
  roots.push(path.join(appdata, 'BambuStudio', 'system', 'BBL'));
  return roots.filter((r) => fs.existsSync(r));
}

// name -> file path index for one category (machine / process / filament), recursive
const indexCache = new Map();
function indexFor(root, kind) {
  const key = root + '|' + kind;
  if (indexCache.has(key)) return indexCache.get(key);
  const idx = new Map();
  const walk = (dir) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.json')) idx.set(e.name.slice(0, -5), p);
    }
  };
  walk(path.join(root, kind));
  indexCache.set(key, idx);
  return idx;
}

function readJson(p) { return JSON.parse(fs.readFileSync(p, 'utf8')); }

function findProfile(roots, kind, name) {
  for (const r of roots) {
    const p = indexFor(r, kind).get(name);
    if (p) return p;
  }
  return null;
}

// fully merged profile: ancestors first, then the profile itself, then its includes
function resolve(roots, kind, name, depth = 0) {
  if (depth > 20) throw new Error(`Profile chain too deep at ${name}`);
  const file = findProfile(roots, kind, name);
  if (!file) throw new Error(`Bambu Studio profile not found: ${kind}/${name}`);
  const own = readJson(file);
  const base = own.inherits ? resolve(roots, kind, own.inherits, depth + 1) : {};
  const out = { ...base, ...own };
  for (const inc of [].concat(own.include || [])) {
    const incFile = findProfile(roots, kind, inc);
    if (incFile) Object.assign(out, readJson(incFile));
  }
  return out;
}

// a flat profile the CLI can load on its own
function flatten(roots, kind, name, rename) {
  const p = resolve(roots, kind, name);
  delete p.inherits; delete p.include; delete p.base_id;
  // printer and process keep their real names (the CLI checks them against each other);
  // filaments get one name per AMS slot so two slots of the same filament stay separate
  p.name = kind === 'filament' ? (rename || name) : name;
  // printer/process stay "system" presets (the CLI rejects a stand-alone "User" one, exit -17)
  p.from = kind === 'filament' ? 'User' : 'system';
  p.instantiation = 'true';
  if (kind === 'filament') { p.compatible_printers = []; p.compatible_printers_condition = ''; p.compatible_prints = []; p.compatible_prints_condition = ''; }
  if (kind === 'filament') p.filament_settings_id = [p.name];
  if (kind === 'process') p.print_settings_id = p.name;
  if (kind === 'machine') p.printer_settings_id = p.name;
  return p;
}

module.exports = { profileRoots, resolve, flatten, findProfile };
