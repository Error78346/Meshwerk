// Snapping while resizing, Alt = off while held, and the magnet button (real mouse / key input, off-screen).
//   electron tools/smoke-snap.js <outDir>
const { app } = require('electron'); const fs = require('fs'); const path = require('path');
const outDir = path.resolve(process.argv[process.argv.length - 1]);
process.env.MESHWERK_TEST = '1'; process.env.MESHWERK_USERDATA = path.join(outDir, 'userdata');
require('../main.js');
const log = (s) => fs.appendFileSync(path.join(outDir, 'live.txt'), s + '\n');
let started = false;
app.on('browser-window-created', (_e, win) => {
  win.webContents.on('console-message', (e) => { if (e.level === 'error') log('[error] ' + e.message); });
  if (started) return; started = true;
  win.webContents.once('did-finish-load', async () => {
    const js = (c) => win.webContents.executeJavaScript(c); const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const send = (e) => win.webContents.sendInputEvent(e);
    const handleX = () => js(`(() => { const F = window.__forge, T = F.THREE, g = F.transform._gizmo, cam = F.cam(); g.updateMatrixWorld(true); let best = null;
      g.picker.scale.traverse((o) => { if (o.name !== 'X' || !o.geometry) return; o.geometry.computeBoundingBox(); const c = o.geometry.boundingBox.getCenter(new T.Vector3()).applyMatrix4(o.matrixWorld); const s = c.x - F.pivot.position.x; if (s > 0 && (!best || s > best.s)) best = { c, s }; });
      const p = best.c.clone().project(cam); const r = document.querySelector('#viewport > canvas').getBoundingClientRect(); return [Math.round(r.left + (p.x + 1) / 2 * r.width), Math.round(r.top + (1 - p.y) / 2 * r.height)]; })()`);
    const at = (sel) => js(`(() => { const r = document.querySelector('${sel}').getBoundingClientRect(); return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)]; })()`);
    const size = () => js(`(() => { const F = window.__forge, T = F.THREE; const b = new T.Box3().setFromObject(F.state.objects[0]); return { min: b.min.x.toFixed(2), max: b.max.x.toFixed(2), y: (b.max.y - b.min.y).toFixed(2), z: (b.max.z - b.min.z).toFixed(2) }; })()`);
    const show = (b) => `x ${b.min}..${b.max}, y ${b.y}, z ${b.z}`;
    // two cubes: the one we resize at the middle, a neighbour with its near face at x = nearFace
    const fresh = async (nearFace, locked) => {
      await js(`(() => { const F = window.__forge; F.setSelection(F.state.objects.slice()); document.querySelector('#delBtn').click(); F.insertShape('cube'); F.insertShape('cube');
        const [a, b] = F.state.objects; a.position.set(0, 0, 10); b.position.set(${nearFace} + 10, 0, 10); a.updateMatrixWorld(true); b.updateMatrixWorld(true);
        F.setSelection([a]); F.setMode('scale'); if (F.state.lockRatio !== ${locked}) document.querySelector('#lockBtn').click(); return 0; })()`);
      await wait(250);
    };
    const drag = async ([x, y], dx, mods = []) => {
      send({ type: 'mouseMove', x, y, modifiers: mods }); await wait(60);
      send({ type: 'mouseDown', x, y, button: 'left', clickCount: 1, modifiers: mods });
      for (let k = 1; k <= 15; k++) { await wait(16); send({ type: 'mouseMove', x: x + Math.round(dx * k / 15), y, button: 'left', modifiers: [...mods, 'leftButtonDown'] }); }
      await wait(60);
      send({ type: 'mouseUp', x: x + dx, y, button: 'left', clickCount: 1, modifiers: mods }); await wait(200);
    };
    const click = async ([x, y]) => { send({ type: 'mouseMove', x, y }); send({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 }); send({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 }); await wait(250); };
    const menuOpen = () => js(`!document.querySelector('#menu').classList.contains('hidden')`);
    const magnet = () => js(`[window.__forge.state.snapObjects, document.querySelector('#snapBtn').classList.contains('active')].join('/')`);
    try {
      await wait(1000);
      if ((await magnet()) !== 'true/true') await click(await at('#snapBtn'));
      log('magnet at start (snapping/lit): ' + await magnet());

      await fresh(45, false); await drag(await handleX(), 60);
      log('handle drag:            ' + show(await size()) + '   (want x -10..45: snapped to the neighbour)');
      await fresh(45, false); await drag(await handleX(), 60, ['alt']);
      log('handle drag with Alt:   ' + show(await size()) + '   (want x -10..about 44: no snap)');
      await fresh(45, true); await drag(await handleX(), 60);
      log('handle drag, locked:    ' + show(await size()) + '   (want x -10..45, y 55, z 55)');
      await fresh(45, false); await drag(await handleX(), 60, ['control']);
      log('handle drag with Ctrl:  ' + show(await size()) + '   (want both sides grow, right face 45)');

      await fresh(20, false); await drag(await at('#sizeX'), 225);
      log('X box drag:             ' + show(await size()) + '   (want x -20..20: snapped to the neighbour)');
      await fresh(20, false); await drag(await at('#sizeX'), 225, ['alt']);
      log('X box drag with Alt:    ' + show(await size()) + '   (want about -19..19)');

      send({ type: 'keyDown', keyCode: 'Alt', modifiers: ['alt'] }); await wait(80);
      log('while Alt is held:      magnet ' + await magnet() + '   (want true/false)');
      await wait(600); send({ type: 'keyUp', keyCode: 'Alt' }); await wait(150);
      log('after a long hold:      magnet ' + await magnet() + ', menu open ' + await menuOpen() + '   (want true/true, false)');
      send({ type: 'keyDown', keyCode: 'Alt', modifiers: ['alt'] }); await wait(60); send({ type: 'keyUp', keyCode: 'Alt' }); await wait(150);
      log('after a quick tap:      menu open ' + await menuOpen() + '   (want true)');
      await js(`document.querySelector('#menu').classList.add('hidden'); 0`);

      await click(await at('#snapBtn'));
      log('magnet clicked:         ' + await magnet() + '   (want false/false)');
      await fresh(45, false); await drag(await handleX(), 60);
      log('handle drag, snap off:  ' + show(await size()) + '   (want x -10..about 44)');
      await wait(300);
      const saved = fs.readdirSync(process.env.MESHWERK_USERDATA).filter((f) => f.endsWith('.json')).map((f) => fs.readFileSync(path.join(process.env.MESHWERK_USERDATA, f), 'utf8')).find((t) => t.includes('snapObjects'));
      log('saved setting:          ' + (saved && /"snapObjects":\s*false/.test(saved) ? 'snapObjects false' : 'NOT SAVED'));
      await click(await at('#snapBtn'));
      log('magnet clicked again:   ' + await magnet() + '   (want true/true)');
      fs.writeFileSync(path.join(outDir, 'snap.png'), (await win.capturePage()).toPNG());
    } catch (e) { log('ERROR ' + (e.stack || e)); }
    log('done'); app.exit(0);
  });
});
