// Box shape (with / without lid) and config panels closing on deselect. Off-screen.
//   electron tools/smoke-box.js <outDir>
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
    // closed = every edge is used once in each direction; volume and box in world mm
    const info = () => js(`(() => { const F = window.__forge, T = F.THREE, m = F.state.objects.at(-1); const g = m.geometry, pos = g.attributes.position, idx = g.index;
      const n = idx ? idx.count : pos.count; const edges = new Map(); let vol = 0; const v = [new T.Vector3(), new T.Vector3(), new T.Vector3()];
      for (let i = 0; i < n; i += 3) { const k = []; for (let j = 0; j < 3; j++) { const a = idx ? idx.getX(i + j) : i + j; v[j].fromBufferAttribute(pos, a).applyMatrix4(m.matrixWorld); k.push(v[j].toArray().map((x) => x.toFixed(3)).join()); }
        vol += v[0].dot(v[1].clone().cross(v[2])) / 6; for (let j = 0; j < 3; j++) { const e = k[j] + '|' + k[(j + 1) % 3]; edges.set(e, (edges.get(e) || 0) + 1); } }
      let open = 0; for (const [e, c] of edges) { const [a, b] = e.split('|'); if (c !== 1 || edges.get(b + '|' + a) !== 1) open++; }
      const bx = new T.Box3().setFromObject(m); return { open, vol: Math.round(vol), x: [+bx.min.x.toFixed(2), +bx.max.x.toFixed(2)], y: +(bx.max.y - bx.min.y).toFixed(2), z: [+bx.min.z.toFixed(2), +bx.max.z.toFixed(2)] }; })()`);
    const set = async (k, v) => { await js(`(() => { const el = document.querySelector('#toolpanel [data-k="${k}"]'); if (el.type === 'checkbox') el.checked = ${v}; else el.value = ${v}; el.dispatchEvent(new Event('change')); return 0; })()`); await wait(150); };
    const val = (k) => js(`document.querySelector('#toolpanel [data-k="${k}"]').value`);
    const open = () => js(`!document.querySelector('#toolpanel').classList.contains('hidden')`);
    const click = async ([x, y]) => { send({ type: 'mouseMove', x, y }); send({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 }); send({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 }); await wait(300); };
    const emptySpot = () => js(`(() => { const r = document.querySelector('#viewport > canvas').getBoundingClientRect(); return [Math.round(r.left + r.width * 0.45), Math.round(r.top + 40)]; })()`);
    const settings = () => js(`(() => { const F = window.__forge; F.setSelection([F.state.objects.at(-1)]); F.openShapeSettings(); return 0; })()`);
    const shot = async (name) => fs.writeFileSync(path.join(outDir, name), (await win.capturePage()).toPNG());
    try {
      await wait(1000);
      await js(`window.__forge.insertShape('box'); 0`); await wait(200); await settings(); await wait(200);
      log('box + lid:        ' + JSON.stringify(await info()) + '   (want open 0, x width 85, z 0..20)');
      for (let k = 0; k < 4; k++) await js(`document.querySelector('#viewctl [data-view=in]').click(); 0`); await wait(400); await shot('box-lid.png');
      const x0 = (await info()).x[0];
      await set('lid', false);
      let i = await info(); log('lid off:          ' + JSON.stringify(i) + `   (want 40 x 30, left face still ${x0})`);
      await set('radius', 0); i = await info(); log('square corners:   ' + JSON.stringify(i) + '   (want open 0, vol 7152 = 40x30x20 - 36x26x18)');
      await set('wall', 3); log(`wall 3:           inner ${await val('innerWidth')} x ${await val('innerDepth')}   (want 34 x 24)`);
      await set('innerWidth', 36); log(`inner width 36:   wall ${await val('wall')}, inner depth ${await val('innerDepth')}   (want 2, 26)`);
      await set('lid', true); i = await info(); log('lid back on:      ' + JSON.stringify(i) + `   (want open 0, left face ${x0})`);
      await set('radius', 8); await set('width', 70); i = await info(); log('radius 8, w 70:   ' + JSON.stringify(i) + `   (want open 0, width 145)`);
      await set('radius', 1); i = await info(); log('radius < wall:    ' + JSON.stringify(i) + '   (want open 0)');
      await set('radius', 50); i = await info(); log('radius too big:   ' + JSON.stringify(i) + '   (want open 0)');

      log('panel open before click away: ' + await open());
      await click(await emptySpot());
      log('after clicking empty space:   panel ' + await open() + ', selected ' + await js(`window.__forge.state.selection.length`) + '   (want false, 0)');
      await js(`window.__forge.insertShape('cube'); 0`); await settings(); await wait(200);
      await js(`(() => { const F = window.__forge; F.setSelection([F.state.objects[0]]); return 0; })()`);
      log('after selecting another:      panel ' + await open() + '   (want false)');
      await settings(); await wait(100);
      await js(`(() => { const F = window.__forge; F.setSelection(F.state.objects.slice()); return 0; })()`);
      log('after adding to selection:    panel ' + await open() + '   (want true: still selected)');
      // typing, then clicking away: the value is kept and the keyboard works again
      await js(`window.__forge.setSelection([]); 0`); await settings(); await wait(200);
      await js(`(() => { const el = document.querySelector('#toolpanel [data-k="width"]'); el.focus(); el.value = 33; el.dispatchEvent(new Event('input')); return 0; })()`);
      await js(`window.__forge.setSelection([]); 0`); await wait(300);
      const i2 = await info(); log('typed then deselected:        width ' + (i2.x[1] - i2.x[0]).toFixed(2) + ', focus on ' + await js(`document.activeElement.tagName`) + '   (want 33, BODY)');
      for (const [name, label] of [['split', 'Split'], ['simplify', 'Simplify']]) {
        await js(`(() => { const F = window.__forge; F.setSelection([F.state.objects.at(-1)]); for (const t of document.querySelectorAll('#subtabs button')) { t.click(); const b = [...document.querySelectorAll('#ribbon button')].find((x) => x.textContent.trim() === '${label}'); if (b) { b.click(); break; } } return 0; })()`); await wait(200);
        const was = await open(); await click(await emptySpot());
        log(`${name} panel: open ${was} -> after click away ${await open()}   (want true -> false)`);
      }
    } catch (e) { log('ERROR ' + (e.stack || e)); }
    log('done'); app.exit(0);
  });
});
