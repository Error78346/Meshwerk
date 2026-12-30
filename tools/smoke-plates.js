// Several plates: move / arrange / save / export. Off-screen; Bambu Studio is only run as a hidden
// command-line slicer on the exported file.   electron tools/smoke-plates.js <outDir>
const { app, ipcMain, dialog } = require('electron'); const fs = require('fs'); const path = require('path');
const { spawnSync } = require('child_process');
const outDir = path.resolve(process.argv[process.argv.length - 1]);
process.env.MESHWERK_TEST = '1'; process.env.MESHWERK_USERDATA = path.join(outDir, 'userdata');
const msh = path.join(outDir, 'plates.msh'); const copy = path.join(outDir, 'plates_bambu.3mf');
dialog.showSaveDialog = async () => ({ filePath: msh });
require('../main.js');
ipcMain.removeHandler('bambu:open'); ipcMain.handle('bambu:open', () => ({ ok: true }));
const { unzipSync, strFromU8 } = require('fflate');
const log = (s) => fs.appendFileSync(path.join(outDir, 'live.txt'), s + '\n');
const plateList = (file) => { const c = strFromU8(unzipSync(fs.readFileSync(file))['Metadata/model_settings.config']); return (c.match(/<plate>[\s\S]*?<\/plate>/g) || []).map((p) => (p.match(/<model_instance>/g) || []).length).join('/'); };
function slice(file, dir) {
  fs.mkdirSync(dir, { recursive: true });
  const out = path.join(dir, 's.gcode.3mf');
  spawnSync('C:\\Program Files\\Bambu Studio\\bambu-studio.exe', ['--slice', '0', '--export-3mf', out, file], { cwd: dir, windowsHide: true, timeout: 200000 });
  let err = ''; try { err = JSON.parse(fs.readFileSync(path.join(dir, 'result.json'))).error_string; } catch {}
  return err + ' gcode plates: ' + (fs.existsSync(out) ? Object.keys(unzipSync(fs.readFileSync(out))).filter((k) => /plate_\d+\.gcode$/.test(k)).length : 0);
}
let started = false;
app.on('browser-window-created', (_e, win) => {
  win.webContents.on('console-message', (e) => { if (e.level === 'error') log('[error] ' + e.message); });
  if (started) return; started = true;
  win.webContents.once('did-finish-load', async () => {
    const js = (c) => win.webContents.executeJavaScript(c); const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const state = () => js(`(() => { const F = window.__forge; return 'plates ' + F.state.plates + ': ' + F.state.objects.map((m) => m.name + ' on ' + (F.plateOf(m) + 1) + ' (' + m.position.x.toFixed(0) + ',' + m.position.y.toFixed(0) + ')').join(' | '); })()`);
    const open = (p) => js(`(async () => { const F = window.__forge; await F.openLoaded(await F.api.readFile(${JSON.stringify(p)})); return 0; })()`);
    try {
      await wait(1000);
      await js(`(() => { const F = window.__forge; F.insertShape('cube'); F.insertShape('cylinder'); F.insertShape('sphere'); return 0; })()`);
      log('start: ' + await state());
      await js(`(() => { const F = window.__forge; F.addPlate(); F.addPlate(); F.setSelection([F.state.objects[1]]); F.moveToPlate(1); F.setSelection([F.state.objects[2]]); F.moveToPlate(2); F.setSelection([F.state.objects[2]]); F.state.objects[2].userData.extruder = 2; return 0; })()`);
      log('moved: ' + await state() + '   (want 1, 2, 3)');
      await js(`window.__forge.goToPlate(1); 0`); await js(`window.__forge.insertShape('cube'); 0`);
      log('insert on plate 2: ' + await state());
      await js(`(() => { const F = window.__forge; F.setSelection([]); F.removePlate(); return 0; })()`);
      log('remove non-empty refused: ' + await js('window.__forge.state.plates') + ' (want 3)');
      await js(`window.__forge.undo(); 0`); await js(`window.__forge.setSelection([]); 0`); await wait(500);
      await js(`(() => { const F = window.__forge; document.querySelector('#viewctl [data-view=home]').click(); F.setSelection([F.state.objects[0]]); return 0; })()`); await wait(900);
      log('list: ' + await js(`[...document.querySelectorAll('#objlist li')].map((l) => l.classList.contains('plate-head') ? '[' + l.textContent + ']' : l.querySelector('.nm').textContent).join(' ')`) + ' | bar inside list panel: ' + await js(`!!document.querySelector('#side > #platebar .go')`));
      fs.writeFileSync(path.join(outDir, 'plates.png'), (await win.webContents.capturePage()).toPNG());
      // empty plate in the middle is left out of the export
      await js(`window.__forge.addPlate(); 0`);
      log('4th (empty) plate: ' + await state());
      await js("window.__forge.state.projectName = 'Untitled'; 0");
      log('save: ' + await js(`window.__forge.save()`));
      await js(`document.querySelector('#bambuBtn').click(); 0`); await wait(4000);
      log('exported plates (objects each): ' + plateList(copy) + '   (want 1/1/1)');
      log('bambu slicer: ' + slice(copy, path.join(outDir, 'slice1')));
      await open(msh); await wait(800); log('reopened msh: ' + await state());
      await open(copy); await wait(1500); log('reopened _bambu.3mf: ' + await state() + ' bambu project ' + await js('!!window.__forge.state.bambu'));
      // that file is now a Bambu project: add a plate, move something to it, save
      await js(`(() => { const F = window.__forge; F.addPlate(); F.addPlate(); F.setSelection([F.state.objects[0]]); F.moveToPlate(4); return 0; })()`);
      log('project edited: ' + await state());
      log('project save: ' + await js(`window.__forge.save()`));
      log('project plates: ' + plateList(copy) + '   (want 0/1/1/0/1)');
      await open(copy); await wait(1500); log('project reopened: ' + await state());
      await js(`(() => { const F = window.__forge; F.setSelection([]); F.goToPlate(3); F.removePlate(); F.goToPlate(0); F.removePlate(); return 0; })()`);
      log('empties removed: ' + await state());
      log('project save 2: ' + await js(`window.__forge.save()`) + ' plates ' + plateList(copy) + '   (want 1/1/1)');
      log('bambu slicer: ' + slice(copy, path.join(outDir, 'slice2')));
      // arrange spreads big things over plates
      await js(`(async () => { const F = window.__forge; F.state.dirty = false; return 0; })()`);
      await js(`(() => { const F = window.__forge; F.setSelection([]); for (const m of F.state.objects) m.scale.set(8, 8, 1); for (const m of F.state.objects) m.updateMatrixWorld(true); F.state.bambu = null; return 0; })()`);
      await js(`document.querySelector('#bambuBtn') && 0`);
      log('before arrange: ' + await state());
      await js('window.__forge.arrange()'); log('after arrange: ' + await state() + '   (205 mm wide each: one per plate)');
      await js('window.__forge.goToPlate(1)');
      log('print tab slices this plate only: ' + await js(`(async () => { const F = window.__forge; const b = await F.build3mf(false, { only: 1 }); await F.api.writeFile(${JSON.stringify(path.join(outDir, 'one.3mf'))}, b); return b.length; })()`) + ' bytes; ' + slice(path.join(outDir, 'one.3mf'), path.join(outDir, 'slice3')));
    } catch (e) { log('ERROR ' + (e.stack || e)); }
    log('done'); app.exit(0);
  });
});
