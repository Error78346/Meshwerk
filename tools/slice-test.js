// node tools/slice-test.js <in.3mf> <outDir>: flatten P1S profiles and slice with the Bambu CLI (hidden)
const { flatten, profileRoots } = require('../src/print/profiles.js');
const fs = require('fs'); const path = require('path'); const { spawnSync } = require('child_process');
const [input, outDir] = process.argv.slice(2);
const exe = 'C:\\Program Files\\Bambu Studio\\bambu-studio.exe';
fs.mkdirSync(outDir, { recursive: true });
const roots = profileRoots(exe);
const write = (n, o) => { const p = path.join(outDir, n); fs.writeFileSync(p, JSON.stringify(o, null, 2)); return p; };
const m = write('machine.json', flatten(roots, 'machine', 'Bambu Lab P1S 0.4 nozzle', 'Meshwerk P1S 0.4'));
const pr = write('process.json', flatten(roots, 'process', '0.20mm Standard @BBL X1C', 'Meshwerk 0.20mm'));
const f1 = flatten(roots, 'filament', 'Bambu PLA Basic @BBL X1C', 'Meshwerk slot 1'); f1.filament_colour = ['#F2F2F2'];
const f2 = flatten(roots, 'filament', 'Bambu PLA Basic @BBL X1C', 'Meshwerk slot 2'); f2.filament_colour = ['#1A1A1A'];
const a = write('f1.json', f1), b = write('f2.json', f2);
const out = path.join(outDir, 'sliced.gcode.3mf');
const t = Date.now();
const r = spawnSync(exe, ['--slice', '0', '--load-settings', `${m};${pr}`, '--load-filaments', `${a};${b}`, '--export-3mf', out, input], { cwd: outDir, windowsHide: true, timeout: 240000 });
console.log('exit', r.status, 'in', ((Date.now() - t) / 1000).toFixed(1) + 's', 'output', fs.existsSync(out));
