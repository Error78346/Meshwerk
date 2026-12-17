// Bottom-bar boxes follow the tool (Move = position, Rotate = Roll/Pitch/Yaw, Scale = size),
// drag sideways on a box to change it, click to type. electron tools/smoke-boxes.js <outDir>
const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const outDir = process.argv[process.argv.length - 1];
fs.mkdirSync(outDir, { recursive: true });
process.env.MESHWERK_TEST = '1';
process.env.MESHWERK_USERDATA = path.join(outDir, 'userdata');
require('../main.js');
const log = (s) => fs.appendFileSync(path.join(outDir, 'live.txt'), s + '\n');
let started = false;
app.on('browser-window-created', (_e, win) => {
  win.webContents.on('console-message', (e) => { if (e.level === 'error') log(`[error] ${e.message}`); });
  if (started) return; started = true;
  win.webContents.once('did-finish-load', async () => {
    const js = (c) => win.webContents.executeJavaScript(c);
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const bar = () => js(`(() => { const t = (s) => document.querySelector(s).textContent; const v = (s) => document.querySelector(s).value; const shown = (s) => getComputedStyle(document.querySelector(s)).display !== 'none';
      return t('#lblX') + '=' + v('#sizeX') + ' ' + t('#lblY') + '=' + v('#sizeY') + ' ' + t('#lblZ') + '=' + v('#sizeZ') + ' ' + t('#dimUnit') + (shown('#liftWrap') ? ' | Lift=' + v('#liftZ') : '') + (shown('#lockBtn') ? ' | lock' : ''); })()`);
    const obj = () => js(`(() => { const F = window.__forge, T = F.THREE, m = F.state.selection[0]; const b = new T.Box3().setFromObject(m); const c = new T.Vector3(); b.getCenter(c); const s = new T.Vector3(); b.getSize(s); const e = new T.Euler().setFromRotationMatrix(new T.Matrix4().extractRotation(m.matrixWorld)); const d = (x) => +(x * 180 / Math.PI).toFixed(1);
      return 'centre ' + c.x.toFixed(2) + ',' + c.y.toFixed(2) + ' bottom ' + b.min.z.toFixed(2) + ' size ' + s.toArray().map((x) => x.toFixed(2)).join('x') + ' rot ' + [d(e.x), d(e.y), d(e.z)].join(','); })()`);
    const type = (id, v) => js(`(() => { const el = document.querySelector('#${id}'); el.value = ${JSON.stringify(String(v))}; el.dispatchEvent(new Event('change')); return 0; })()`);
    const rectOf = (id) => js(`(() => { const r = document.querySelector('#${id}').getBoundingClientRect(); return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)]; })()`);
    const dragBox = async (id, dx, shot) => {
      const [x, y] = await rectOf(id);
      win.webContents.sendInputEvent({ type: 'mouseMove', x, y });
      win.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
      for (let k = 1; k <= 10; k++) { await wait(16); win.webContents.sendInputEvent({ type: 'mouseMove', x: x + Math.round(dx * k / 10), y, button: 'left', modifiers: ['leftButtonDown'] }); }
      await wait(80);
      if (shot) fs.writeFileSync(path.join(outDir, shot), (await win.capturePage()).toPNG());
      win.webContents.sendInputEvent({ type: 'mouseUp', x: x + dx, y, button: 'left', clickCount: 1 });
      await wait(200);
    };
    const mode = async (m) => { await js(`document.querySelector('#objbar .mode[data-mode=${m}]').click(); 0`); await wait(150); };
    try {
      await wait(1000);
      await js(`(() => { const F = window.__forge; F.insertShape('cube'); F.setSelection([F.state.objects.at(-1)]); return 0; })()`); await wait(300);
      await mode('translate');
      log('move bar: ' + await bar() + '   (want X Y Z mm, no Lift, no lock)');
      fs.writeFileSync(path.join(outDir, 'bar-move.png'), (await win.capturePage()).toPNG());
      await type('sizeX', 25); await type('sizeY', -12.5); await type('sizeZ', 5);
      log('typed X 25, Y -12.5, Z 5: ' + await obj() + '   (want centre 25,-12.5 bottom 5 size 20x20x20)');
      await dragBox('sizeX', 50, 'scrub-move.png');
      log('dragged X box +50 px: ' + await obj() + '   (want centre about 35 = 25 + 50 px x 0.2 mm)');
      await js(`window.__forge.undo(); 0`); await wait(150);
      log('undo once: ' + await obj() + '   (want centre 25 again: the whole drag is one undo step)');
      await mode('rotate');
      log('rotate bar: ' + await bar() + '   (want Roll Pitch Yaw °, Lift shown)');
      await type('sizeZ', 45);
      log('typed Yaw 45: ' + await obj() + '   (want rot 0,0,45, size 28.28x28.28x20)');
      await dragBox('sizeZ', 40);
      log('dragged Yaw box +40 px: ' + await obj() + '   (want yaw 65 = 45 + 40 x 0.5)');
      await type('sizeX', 90);
      log('typed Roll 90: ' + await obj() + ' | bar ' + await bar() + '   (want roll 90, still on the plate bottom 5)');
      await mode('scale');
      await js(`(() => { const F = window.__forge; F.insertShape('cube'); F.setSelection([F.state.objects.at(-1)]); if (!F.state.lockRatio) document.querySelector('#lockBtn').click(); return 0; })()`); await wait(200);
      log('scale bar: ' + await bar() + '   (want X Y Z mm sizes, lock shown)');
      await type('sizeX', 40);
      log('typed size X 40 (locked): ' + await obj() + '   (want 40x40x40)');
      await dragBox('sizeZ', -50);
      log('dragged size Z -50 px (locked): ' + await obj() + '   (want about 32 each = 40 - 50 x 0.16)');
      // a plain click puts the cursor in the box instead of dragging
      const [cx, cy] = await rectOf('sizeY');
      win.webContents.sendInputEvent({ type: 'mouseDown', x: cx, y: cy, button: 'left', clickCount: 1 });
      win.webContents.sendInputEvent({ type: 'mouseUp', x: cx, y: cy, button: 'left', clickCount: 1 });
      await wait(150);
      log('plain click focuses the box: ' + await js(`document.activeElement && document.activeElement.id`) + '   (want sizeY)');
      fs.writeFileSync(path.join(outDir, 'bar-scale.png'), (await win.capturePage()).toPNG());
    } catch (e) { log('ERROR ' + (e.stack || e)); }
    log('done');
    app.exit(0);
  });
});
