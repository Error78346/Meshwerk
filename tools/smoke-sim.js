// Materials, sculpting, grouping and the physics walk, with real input, off-screen.   electron tools/smoke-sim.js <outDir>
const { app } = require('electron'); const fs = require('fs'); const path = require('path');
const outDir = path.resolve(process.argv[process.argv.length - 1]);
process.env.MESHWERK_TEST = '1'; process.env.MESHWERK_USERDATA = path.join(outDir, 'userdata');
require('../main.js');
const log = (s) => fs.appendFileSync(path.join(outDir, 'live.txt'), s + '\n');
let started = false;
app.on('browser-window-created', (_e, win) => {
  win.webContents.on('console-message', (e) => { if (e.level === 'error' || e.level === 'warning') log(`[${e.level}] ` + e.message.slice(0, 300)); });
  if (started) return; started = true;
  win.webContents.once('did-finish-load', async () => {
    const js = (c) => win.webContents.executeJavaScript(c); const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const at = (x, y, z) => js(`(() => { const F = window.__forge; const p = new F.THREE.Vector3(${x}, ${y}, ${z}).project(F.cam()); const r = document.querySelector('#viewport > canvas').getBoundingClientRect(); return [Math.round(r.left + (p.x + 1) / 2 * r.width), Math.round(r.top + (1 - p.y) / 2 * r.height)]; })()`);
    const mouse = async (type, x, y) => { win.webContents.sendInputEvent({ type, x, y, button: 'left', clickCount: 1, modifiers: type === 'mouseMove' ? ['leftButtonDown'] : [] }); await wait(60); };
    const drag = async (from, to, n = 8) => { win.webContents.sendInputEvent({ type: 'mouseMove', x: from[0], y: from[1] }); await wait(60); await mouse('mouseDown', ...from); for (let i = 1; i <= n; i++) await mouse('mouseMove', Math.round(from[0] + (to[0] - from[0]) * i / n), Math.round(from[1] + (to[1] - from[1]) * i / n)); await mouse('mouseUp', ...to); await wait(300); };
    const info = () => js(`(() => { const F = window.__forge, T = F.THREE; return F.state.objects.map((m) => { const g = m.geometry, p = g.attributes.position, I = g.index; let vol = 0; const v = [new T.Vector3(), new T.Vector3(), new T.Vector3()], edges = new Map(); const n = I ? I.count : p.count;
      for (let i = 0; i < n; i += 3) { const ids = [0, 1, 2].map((j) => I ? I.getX(i + j) : i + j); ids.forEach((id, j) => v[j].fromBufferAttribute(p, id).applyMatrix4(m.matrixWorld)); vol += v[0].dot(v[1].clone().cross(v[2])) / 6;
        const key = v.map((q) => q.toArray().map((x) => x.toFixed(3)).join()); for (let j = 0; j < 3; j++) { const a = key[j], b = key[(j + 1) % 3]; const e = a < b ? a + '|' + b : b + '|' + a; edges.set(e, (edges.get(e) || 0) + (a < b ? 1 : -1)); } }
      const b = new T.Box3().setFromObject(m, true); let open = 0; for (const x of edges.values()) if (x) open++;
      return m.name + ': vol ' + vol.toFixed(0) + ', tris ' + n / 3 + ', top ' + b.max.z.toFixed(2) + ', open edges ' + open + (m.userData.matter ? ', ' + m.userData.matter : '') + (m.userData.group ? ', grouped' : ''); }).join(' | '); })()`);
    const shot = async (n) => { await wait(500); fs.writeFileSync(path.join(outDir, n + '.png'), (await win.webContents.capturePage()).toPNG()); };
    const clear = () => js(`(() => { const F = window.__forge; F.setTool(null); F.setSelection(F.state.objects.slice()); if (F.state.objects.length) document.querySelector('#delBtn').click(); return 0; })()`);
    const view = () => js(`(() => { const c = window.__forge.controls; c.object.position.set(0, -90, 90); c.target.set(0, 0, 10); c.update(); return 0; })()`);
    try {
      await wait(1000);
      // ---- materials ----
      await js(`(() => { const F = window.__forge; for (let i = 0; i < 5; i++) F.insertShape(i % 2 ? 'sphere' : 'cube'); const names = ['steel', 'wood', 'glass', 'gold', 'rubber']; F.state.objects.forEach((m, i) => { m.position.set(-60 + i * 30, 0, m.position.z); m.updateMatrixWorld(true); F.setSelection([m]); F.setMatter(names[i]); }); F.setSelection([]); return 0; })()`);
      log('materials: ' + await info());
      await js(`(() => { const c = window.__forge.controls; c.object.position.set(0, -120, 75); c.target.set(0, 0, 8); c.update(); return 0; })()`); await shot('materials');
      // ---- sculpt ----
      for (const kind of ['pull', 'push', 'inflate', 'flatten', 'pinch', 'smooth', 'grab']) {
        await clear(); await js(`window.__forge.insertShape('cube'); 0`); await view(); await wait(300);
        await js(`(() => { const F = window.__forge; F.setSelection([]); F.brush.kind = '${kind}'; F.brush.radius = 8; F.brush.strength = 1; F.setTool('sculpt'); return 0; })()`); await wait(200);
        const before = await info();
        const a = await at(-4, 0, 20), b = await at(6, 2, 20);
        const t = Date.now();
        await drag(a, kind === 'grab' ? await at(-4, 0, 34) : b);
        log(kind + ': ' + await info() + ' (' + (Date.now() - t) + ' ms)');
        if (kind === 'pull' || kind === 'grab') await shot('sculpt_' + kind);
        if (kind === 'grab') { await js(`window.__forge.undo(); 0`); await wait(300); log('undo sculpt: ' + await info() + '   (was ' + before + ')'); }
      }
      // ---- groups ----
      await clear();
      await js(`(() => { const F = window.__forge; F.insertShape('cube'); F.insertShape('cube'); const [a, b] = F.state.objects; a.position.set(-30, 0, 10); b.position.set(30, 0, 10); a.updateMatrixWorld(true); b.updateMatrixWorld(true); F.setSelection([a, b]); F.groupSel(); F.setSelection([a]); return 0; })()`);
      log('picking one of a group selects: ' + await js('window.__forge.state.selection.length') + ' (want 2)');
      await js(`(() => { window.__forge.duplicate(); return 0; })()`);
      log('duplicated group ids: ' + await js(`[...new Set(window.__forge.state.objects.map((m) => m.userData.group))].length`) + ' (want 2)');
      // ---- physics: a stack of two loose cubes, and a grouped pair side by side in the air ----
      await clear();
      await js(`(() => { const F = window.__forge; for (let i = 0; i < 4; i++) F.insertShape('cube'); const o = F.state.objects; const put = (m, x, y, z) => { m.position.set(x, y, z); m.updateMatrixWorld(true); }; put(o[0], -40, 40, 60); put(o[1], -20, 40, 60); put(o[2], 40, 40, 100); put(o[3], 61, 40, 60); F.setSelection([o[0], o[1]]); F.groupSel(); F.setSelection([]); o[0].name = 'G1'; o[1].name = 'G2'; o[2].name = 'Loose1'; o[3].name = 'Loose2'; return 0; })()`);
      const where = () => js(`window.__forge.state.objects.map((m) => m.name + ' ' + m.position.toArray().map((x) => x.toFixed(0)).join(',')).join(' | ')`);
      const designed = await where(); log('designed: ' + designed);
      await js(`document.querySelector('#tabs [data-mode=physics]').click(); 0`); await wait(3500);
      log('in sim: ' + await where()); log('sim: ' + await js('JSON.stringify(window.__forge.physicsState())'));
      await shot('physics');
      const key = async (code, ms) => { win.webContents.sendInputEvent({ type: 'keyDown', keyCode: code }); await wait(ms); win.webContents.sendInputEvent({ type: 'keyUp', keyCode: code }); await wait(100); };
      const y0 = await js('window.__forge.physicsState().me.y');
      await key('W', 1500);
      log('after 1.5 s: ' + await js('JSON.stringify(window.__forge.physicsState().me)') + ' ' + await where()); await shot('physics_push');
      await key('W', 2500);
      log('walked forward: ' + y0.toFixed(2) + ' -> ' + (await js('window.__forge.physicsState().me.y')).toFixed(2) + '; objects ' + await where());
      await shot('physics_walk');
      await key('Delete', 100); log('delete key ignored: ' + await js('window.__forge.state.objects.length') + ' (want 4)');
      await key('Escape', 100); await wait(500);
      log('left: ' + await js('JSON.stringify(window.__forge.physicsState() || null)') + ' positions restored ' + (await where() === designed));
      await js(`document.querySelector('#tabs [data-mode=physics]').click(); 0`); await wait(2500);
      await js(`document.querySelector('#phKeep').click(); 0`); await wait(500);
      log('keep positions: ' + await where());
      await js(`window.__forge.undo(); 0`); await wait(300); log('undo keep restores: ' + (await where() === designed));
      // ---- saved in .msh ----
      log('msh: ' + await js(`(async () => { const F = window.__forge; F.setSelection([F.state.objects[2]]); F.setMatter('wood'); F.state.docPath = ${JSON.stringify(path.join(outDir, 'sim.msh'))}; await F.save(); await F.openLoaded(await F.api.readFile(F.state.docPath)); return F.state.objects.map((m) => (m.userData.matter || '-') + '/' + (m.userData.group ? 'g' : '-')).join(' '); })()`) + '   (want -/g -/g wood/- -/-)');
    } catch (e) { log('ERROR ' + (e.stack || e)); }
    log('done'); app.exit(0);
  });
});
