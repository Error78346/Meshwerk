// Measuring tools, driven with real mouse input, off-screen.   electron tools/smoke-measure.js <outDir>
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
    const at = (x, y, z) => js(`(() => { const F = window.__forge; const p = new F.THREE.Vector3(${x}, ${y}, ${z}).project(F.cam()); const r = document.querySelector('#viewport > canvas').getBoundingClientRect(); return [Math.round(r.left + (p.x + 1) / 2 * r.width), Math.round(r.top + (1 - p.y) / 2 * r.height)]; })()`);
    const move = async (x, y, z) => { const [sx, sy] = await at(x, y, z); win.webContents.sendInputEvent({ type: 'mouseMove', x: sx, y: sy }); await wait(350); };
    const click = async (x, y, z) => { const [sx, sy] = await at(x, y, z); for (const t of ['mouseMove', 'mouseDown', 'mouseUp']) { win.webContents.sendInputEvent({ type: t, x: sx, y: sy, button: 'left', clickCount: 1 }); await wait(120); } await wait(250); };
    const read = () => js(`[...document.querySelectorAll('#toolpanel .m-card')].map((c) => [...c.children].map((r) => r.textContent).join('; ')).join(' || ') + '   labels: ' + [...document.querySelectorAll('.mlabel')].map((l) => l.textContent).join(', ')`);
    const tool = (k) => js(`window.__forge.openMeasure('${k}'); 0`);
    const shot = async (n) => { await wait(400); fs.writeFileSync(path.join(outDir, n + '.png'), (await win.webContents.capturePage()).toPNG()); };
    try {
      await wait(1000);
      await js(`(() => { const F = window.__forge; F.insertShape('cube'); F.insertShape('cube'); const [a, b] = F.state.objects; a.position.set(0, 0, 10); b.position.set(50, 0, 10); a.updateMatrixWorld(true); b.updateMatrixWorld(true); F.setSelection([]); return 0; })()`);
      const size = await js(`(() => { const s = window.__forge.THREE; const F = window.__forge; const g = F.state.objects[0].geometry; g.computeBoundingBox(); return g.boundingBox.max.x * 2; })()`);
      log('cube size ' + size);
      await js(`(() => { const c = window.__forge.controls; c.object.position.set(25, -130, 110); c.target.set(25, 0, 5); c.update(); return 0; })()`); await wait(500);
      await tool('gap'); await move(25, 0, 10);
      log('gap, straight: ' + await read() + `   (want ${50 - size})`);
      await shot('gap');
      await js(`(() => { const F = window.__forge; const b = F.state.objects[1]; b.rotation.z = Math.PI / 4; b.updateMatrixWorld(true); F.state.version++; return 0; })()`); await wait(200);
      await move(24, 0, 10); await move(25, 0, 10);
      log('gap, turned 45: ' + await read() + `   (want ${(50 - size / 2 - size / 2 * Math.SQRT2).toFixed(2)})`);
      await click(25, 0, 10); log('kept: ' + await read());
      await js(`(() => { const F = window.__forge; const b = F.state.objects[1]; b.rotation.z = 0; b.position.x = ${size} - 2; b.updateMatrixWorld(true); F.state.version++; return 0; })()`); await wait(200);
      await move(9, 0, 10); await move(10, 0, 10); log('gap, overlapping: ' + await read());
      await js(`(() => { const F = window.__forge; const b = F.state.objects[1]; b.position.x = 50; b.updateMatrixWorld(true); F.state.version++; return 0; })()`); await wait(200);
      const h = size / 2;
      await tool('distance'); await click(-h, -h, size); await move(h - 0.5, h - 0.5, size); log('distance live: ' + await read());
      await click(h - 0.3, h - 0.3, size); log('distance corner to corner: ' + await read() + `   (want ${(size * Math.SQRT2).toFixed(2)})`);
      await tool('size'); await move(50, 0, size); log('size: ' + await read()); await shot('size');
      await tool('angle'); await click(3, 2, size); await click(2, -h, size / 2); log('angle top / front: ' + await read() + '   (want 90)');
      await tool('angle'); await click(3, 2, size); await click(50, 2, size); log('two tops: ' + await read() + '   (want parallel, 0)');
      await tool('info'); await click(0, 0, size); log('volume: ' + await read() + `   (want ${(size ** 3 / 1000).toFixed(2)} cm3)`);
      await tool('thickness'); await click(3, 2, size); log('thickness: ' + await read() + `   (want ${size})`);
      await js(`(() => { const F = window.__forge; F.setSelection(F.state.objects.slice()); document.querySelector('#delBtn').click(); F.insertShape('cylinder'); const c = F.state.objects[0]; c.position.set(0, 0, c.position.z); c.updateMatrixWorld(true); F.setSelection([]); return 0; })()`);
      const [r, top] = await js(`(() => { const F = window.__forge; const b = new F.THREE.Box3().setFromObject(F.state.objects[0]); return [b.max.x, b.max.z]; })()`);
      await js(`(() => { const c = window.__forge.controls; c.object.position.set(0, -60, 120); c.target.set(0, 0, 5); c.update(); return 0; })()`); await wait(500);
      await tool('diameter');
      for (const a of [0.1, 2.2, 4.4]) await click(Math.cos(a) * r * 0.99, Math.sin(a) * r * 0.99, top);
      log('diameter: ' + await read() + `   (want ${(2 * r).toFixed(2)})`); await shot('diameter');
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }); await wait(300);
      log('escape closes: ' + await js(`window.__forge.state.tool + ' labels ' + document.querySelectorAll('.mlabel').length`) + '   (want null labels 0)');
      await js(`document.querySelector('#subtabs [data-tab=measure]').click(); 0`); await shot('ribbon');
    } catch (e) { log('ERROR ' + (e.stack || e)); }
    log('done'); app.exit(0);
  });
});
