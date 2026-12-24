// Modify › Bore hole with real mouse input, off-screen.   electron tools/smoke-bore.js <outDir>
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
    const info = () => js(`(() => { const F = window.__forge, T = F.THREE, m = F.state.objects[0]; const g = m.geometry, pos = g.attributes.position, idx = g.index; const n = idx ? idx.count : pos.count; let vol = 0; const v = [new T.Vector3(), new T.Vector3(), new T.Vector3()];
      for (let i = 0; i < n; i += 3) { for (let j = 0; j < 3; j++) v[j].fromBufferAttribute(pos, idx ? idx.getX(i + j) : i + j).applyMatrix4(m.matrixWorld); vol += v[0].dot(v[1].clone().cross(v[2])) / 6; }
      const s = new T.Box3().setFromObject(m).getSize(new T.Vector3()); return { vol: Math.round(vol), size: s.toArray().map((x) => +x.toFixed(2)).join('x'), name: m.name, n: F.state.objects.length, tool: F.state.tool }; })()`);
    const screen = (x, y, z) => js(`(() => { const F = window.__forge, T = F.THREE; const p = new T.Vector3(${x}, ${y}, ${z}).project(F.cam()); const r = document.querySelector('#viewport > canvas').getBoundingClientRect(); return [Math.round(r.left + (p.x + 1) / 2 * r.width), Math.round(r.top + (1 - p.y) / 2 * r.height)]; })()`);
    const hover = async ([x, y]) => { send({ type: 'mouseMove', x: x - 3, y }); await wait(40); send({ type: 'mouseMove', x, y }); await wait(200); };
    const click = async ([x, y]) => { await hover([x, y]); send({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 }); send({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 }); await wait(1200); };
    const fresh = async (kind) => {
      await js(`(() => { const F = window.__forge; F.setSelection(F.state.objects.slice()); document.querySelector('#delBtn').click(); F.insertShape('${kind}'); const m = F.state.objects[0]; m.position.x = 0; m.position.y = 0; m.updateMatrixWorld(true); F.setSelection([]); return 0; })()`);
      await wait(200);
    };
    const bore = async (o) => {
      await js(`(() => { const F = window.__forge; if (F.state.tool !== 'bore') F.openBore(); const set = (s, v) => { const el = document.querySelector(s); el.value = v; el.dispatchEvent(new Event('change')); };
        set('#brD', ${o.d ?? 6}); set('#brDepth', '${o.depth || 'wall'}'); set('#brC', ${o.c ?? 5}); set('#brH', '${o.h ?? ''}'); return 0; })()`);
      await wait(150);
    };
    const hole = (len, d = 6) => Math.round(Math.PI * d * d / 4 * len);
    try {
      await wait(1000);
      await fresh('cube'); await bore({});
      let at = await screen(0.7, -10, 10.5);   // near the middle of the front face
      await hover(at);
      log('preview: ' + await js(`document.querySelector('#brAt').textContent`) + '   (want height 10.0, centred, 20.0 deep)');
      for (let k = 0; k < 3; k++) await js(`document.querySelector('#viewctl [data-view=in]').click(); 0`); await wait(400);
      at = await screen(0.5, -10, 10.3); await hover(at); fs.writeFileSync(path.join(outDir, 'preview.png'), (await win.capturePage()).toPNG());
      await click(at); let i = await info();
      log(`solid cube, one wall:  removed ${8000 - i.vol} (want about ${hole(20)}), size ${i.size}, objects ${i.n}, tool still ${i.tool}`);
      fs.writeFileSync(path.join(outDir, 'drilled.png'), (await win.capturePage()).toPNG());
      await js(`window.__forge.undo(); 0`); await wait(300); log('after undo:            vol ' + (await info()).vol + ' (want 8000)');
      await fresh('cube'); await bore({ depth: 'custom', c: 5, d: 8 }); await click(await screen(0, -10, 10));
      log(`cube, 8 mm, 5 deep:    removed ${8000 - (await info()).vol} (want about ${hole(5, 8)})`);
      await fresh('cube'); await bore({ h: 5 }); await click(await screen(0, -10, 14));
      log('height 5 typed:        preview ' + await js(`document.querySelector('#brAt').textContent`) + ', removed ' + (8000 - (await info()).vol));
      await fresh('box'); await bore({}); let v0 = (await info()).vol; await click(await screen(0, -15, 10));
      i = await info(); log(`box, one wall:         removed ${v0 - i.vol} (want about ${hole(2)}: just the near wall)`);
      await fresh('box'); await bore({ depth: 'all' }); v0 = (await info()).vol; await click(await screen(0, -15, 10));
      i = await info(); log(`box, all the way:      removed ${v0 - i.vol} (want about ${hole(4)}: both walls)`);
      await fresh('roundbox'); await bore({}); v0 = (await info()).vol; await click(await screen(0, -20, 12.5));
      i = await info(); log(`round box, one wall:   removed ${v0 - i.vol} (want about ${hole(2)})`);
      // dragging orbits, it must not drill
      await fresh('cube'); await bore({}); v0 = (await info()).vol; const [x, y] = await screen(0, -10, 10);
      send({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 }); for (let k = 1; k <= 8; k++) { await wait(16); send({ type: 'mouseMove', x: x + k * 10, y, button: 'left', modifiers: ['leftButtonDown'] }); } send({ type: 'mouseUp', x: x + 80, y, button: 'left', clickCount: 1 }); await wait(800);
      log('drag on a face:        removed ' + (v0 - (await info()).vol) + ' (want 0)');
      await js(`document.querySelector('#brDone').click(); 0`); log('after Done:            tool ' + (await info()).tool);
    } catch (e) { log('ERROR ' + (e.stack || e)); }
    log('done'); app.exit(0);
  });
});
