// which flattened profile does the Bambu CLI reject? node tools/slice-bisect.js <in.3mf> <dir>
const { flatten, profileRoots } = require('../src/profiles.js');
const fs = require('fs'); const path = require('path'); const { spawnSync } = require('child_process');
const [input, dir] = process.argv.slice(2);
const exe = 'C:\\Program Files\\Bambu Studio\\bambu-studio.exe';
const P = 'C:\\Program Files\\Bambu Studio\\resources\\profiles\\BBL';
fs.mkdirSync(dir, { recursive: true });
const roots = profileRoots(exe);
const w = (n, o) => { const p = path.join(dir, n); fs.writeFileSync(p, JSON.stringify(o, null, 2)); return p; };
const flat = {
  m: w('m.json', flatten(roots, 'machine', 'Bambu Lab P1S 0.4 nozzle')),
  p: w('p.json', flatten(roots, 'process', '0.20mm Standard @BBL X1C', 'Meshwerk 0.20mm')),
  f: w('f.json', flatten(roots, 'filament', 'Bambu PLA Basic @BBL X1C', 'Meshwerk slot 1')),
};
const sys = {
  m: path.join(P, 'machine', 'Bambu Lab P1S 0.4 nozzle.json'),
  p: path.join(P, 'process', '0.20mm Standard @BBL X1C.json'),
  f: path.join(P, 'filament', 'Bambu PLA Basic @BBL X1C.json'),
};
for (const combo of ['sss', 'fss', 'sfs', 'ssf']) {
  const pick = (i, k) => (combo[i] === 'f' ? flat : sys)[k];
  const out = path.join(dir, combo + '.3mf');
  const r = spawnSync(exe, ['--slice', '0', '--load-settings', `${pick(0, 'm')};${pick(1, 'p')}`, '--load-filaments', pick(2, 'f'), '--export-3mf', out, input], { cwd: dir, windowsHide: true, timeout: 120000 });
  console.log(combo, '(machine/process/filament: s=system f=flattened) exit', r.status | 0, fs.existsSync(out) ? 'OK' : 'no output');
}
