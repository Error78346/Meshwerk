// .msh project files: everything comes back, and Open in Bambu writes <name>_bambu.3mf. Off-screen;
// Bambu Studio is never started (the launch call is replaced).   electron tools/smoke-msh.js <outDir>
const { app, ipcMain, dialog } = require('electron'); const fs = require('fs'); const path = require('path');
const outDir = path.resolve(process.argv[process.argv.length - 1]);
process.env.MESHWERK_TEST = '1'; process.env.MESHWERK_USERDATA = path.join(outDir, 'userdata');
const asked = []; const opened = [];
const msh = path.join(outDir, 'project.msh');
dialog.showSaveDialog = async (_w, o) => { asked.push({ defaultPath: o.defaultPath, filters: o.filters.map((f) => f.extensions[0]).join() }); return { filePath: msh }; };
process.env.MESHWERK_OBJECTS_DIR = path.join(path.resolve(process.argv[process.argv.length - 1]), '3D Objects'); // never the real one
require('../main.js');
ipcMain.removeHandler('bambu:open'); ipcMain.handle('bambu:open', (_e, p) => { opened.push(p); return { ok: true }; });
const log = (s) => fs.appendFileSync(path.join(outDir, 'live.txt'), s + '\n');
let started = false;
app.on('browser-window-created', (_e, win) => {
  win.webContents.on('console-message', (e) => { if (e.level === 'error') log('[error] ' + e.message); });
  if (started) return; started = true;
  win.webContents.once('did-finish-load', async () => {
    const js = (c) => win.webContents.executeJavaScript(c); const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const state = () => js(`(() => { const F = window.__forge, T = F.THREE; return F.state.objects.map((m) => { const g = m.geometry, p = g.attributes.position, idx = g.index; let vol = 0; const v = [new T.Vector3(), new T.Vector3(), new T.Vector3()]; const n = idx ? idx.count : p.count;
      for (let i = 0; i < n; i += 3) { for (let j = 0; j < 3; j++) v[j].fromBufferAttribute(p, idx ? idx.getX(i + j) : i + j).applyMatrix4(m.matrixWorld); vol += v[0].dot(v[1].clone().cross(v[2])) / 6; }
      const par = g.userData.params || {}; return [m.name, Math.round(vol), m.position.toArray().map((x) => x.toFixed(1)).join(','), m.visible, m.userData.color, m.userData.extruder || 1, par.kind || '-', par.width || '-', par.link ? 'linked' : '-', m.children.length].join(' '); }).join(' | '); })()`);
    const panelSet = async (name, k, v) => { await js(`(() => { const F = window.__forge; F.setSelection([F.state.objects.find((o) => o.name === '${name}')]); F.openShapeSettings(); const el = document.querySelector('#toolpanel [data-k=${k}]'); el.value = '${v}'; el.dispatchEvent(new Event('change')); F.setSelection([]); return 0; })()`); await wait(900); };
    try {
      await wait(1000);
      // a drilled box + lid, a hidden sphere lifted under the plate
      await js(`(() => { const F = window.__forge; F.insertShape('boxlid'); F.insertShape('sphere'); const s = F.state.objects[2]; s.position.z = -4; s.visible = false; s.userData.extruder = 2; s.updateMatrixWorld(true); F.setSelection([]); F.openBore(); return 0; })()`);
      await wait(400);
      const [x, y] = await js(`(() => { const F = window.__forge, T = F.THREE; const m = F.state.objects[0]; const p = new T.Vector3(m.position.x, m.position.y - 15, 10).project(F.cam()); const r = document.querySelector('#viewport > canvas').getBoundingClientRect(); return [Math.round(r.left + (p.x + 1) / 2 * r.width), Math.round(r.top + (1 - p.y) / 2 * r.height)]; })()`);
      for (const t of ['mouseMove', 'mouseDown', 'mouseUp']) { win.webContents.sendInputEvent({ type: t, x, y, button: 'left', clickCount: 1 }); await wait(100); }
      await wait(1200);
      await js(`document.querySelector('#brDone') && document.querySelector('#brDone').click(); 0`);
      const before = await state(); log('before save: ' + before);
      await js("window.__forge.state.projectName = 'Untitled'; 0");
      log('save: ' + await js(`window.__forge.save()`));
      log('save dialog: ' + JSON.stringify(asked[0]) + '   (want ...3D Objects\\\\Untitled.msh, msh,3mf)');
      log('file bytes: ' + fs.statSync(msh).size);
      // Open in Bambu from a .msh project
      await js(`document.querySelector('#bambuBtn').click(); 0`); await wait(2500);
      const copy = path.join(process.env.MESHWERK_OBJECTS_DIR, 'Meshwerk', 'bambu', 'project_bambu.3mf');
      log('bambu copy: ' + (fs.existsSync(copy) ? path.basename(copy) + ' ' + fs.statSync(copy).size + ' bytes' : 'MISSING') + ', opened ' + opened.map((p) => path.basename(p)).join());
      await js(`(async () => { const F = window.__forge; F.setSelection(F.state.objects.slice()); document.querySelector('#delBtn').click(); return 0; })()`);
      await js(`(async () => { const F = window.__forge; await F.openLoaded(await F.api.readFile(${JSON.stringify(msh)})); return 0; })()`); await wait(1500);
      const after = await state(); log('reopened:    ' + after);
      log('identical: ' + (before === after));
      // the reopened box still remembers its hole, its settings and its lid
      await panelSet('Box', 'width', 70);
      log('resize after reopen: ' + await state() + '   (want width 70 on both; box volume up, hole still there)');
      const holes = await js(`(() => { const F = window.__forge; const g = F.state.objects[0].geometry; return g.index.count / 3; })()`);
      log('box triangles after resize: ' + holes + '   (a plain box has 28; drilled has many more)');
      // adding the project into a scene: separate links
      await js(`(async () => { const F = window.__forge; const d = document.querySelector('#toolpanel'); await F.openLoaded(await F.api.readFile(${JSON.stringify(msh)})); return 0; })()`); await wait(1200);
      log('textured model round trip: ' + await js(`(async () => { const F = window.__forge, T = F.THREE; const c = document.createElement('canvas'); c.width = c.height = 8; const x = c.getContext('2d'); x.fillStyle = '#ff0000'; x.fillRect(0, 0, 4, 8); x.fillStyle = '#0000ff'; x.fillRect(4, 0, 4, 8);
        const m = F.state.objects[2]; const g = m.geometry.clone(); g.userData = {}; const uv = new Float32Array(g.attributes.position.count * 2).fill(0.25); g.setAttribute('uv', new T.BufferAttribute(uv, 2)); g.computeBoundsTree(); m.geometry = g;
        const tex = new T.CanvasTexture(c); tex.colorSpace = T.SRGBColorSpace; const mat = new T.MeshStandardMaterial({ map: tex }); m.material = [mat]; g.clearGroups(); g.addGroup(0, g.index.count, 0); m.userData.appearance = { materials: [{ color: '#ffffff', texture: tex, vertexColors: false }] };
        await F.save(); await F.openLoaded(await F.api.readFile(${JSON.stringify(msh)})); const n = F.state.objects[2]; const t = n.userData.appearance && n.userData.appearance.materials[0].texture; return n.material.length + ' material, texture ' + (t && t.image.width) + 'x' + (t && t.image.height) + ', uv ' + !!n.geometry.attributes.uv; })()`));
      log('inlay round trip: ' + await js(`(async () => { const F = window.__forge, T = F.THREE; const host = F.state.objects[0]; const part = new T.Mesh(new T.BoxGeometry(5, 5, 0.2), host.material); part.name = 'Mark'; part.userData.inlay = { extruder: 3, color: '#112233' }; part.position.set(1, 2, -9.9); host.add(part); host.updateMatrixWorld(true);
        await F.save(); await F.openLoaded(await F.api.readFile(${JSON.stringify(msh)})); const p = F.state.objects[0].children[0]; return p ? p.name + ' ' + p.userData.inlay.extruder + ' ' + p.userData.inlay.color + ' at ' + p.position.toArray().join() : 'MISSING'; })()`) + '   (want Mark 3 #112233 at 1,2,-9.9)');
    } catch (e) { log('ERROR ' + (e.stack || e)); }
    log('done'); app.exit(0);
  });
});
