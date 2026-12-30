// Test for Lift / Add window / shape library / icon tracing: electron tools/smoke-add.js <outDir>
const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const outDir = process.argv[process.argv.length - 1];
fs.mkdirSync(outDir, { recursive: true });
app.setPath('userData', path.join(outDir, 'userdata'));
process.env.MESHWERK_TEST = '1'; // windows stay off-screen, no taskbar, no focus
require('../main.js');

const log = (s) => fs.appendFileSync(path.join(outDir, 'live.txt'), s + '\n');
let started = false;
app.on('browser-window-created', (_e, win) => {
  win.webContents.on('console-message', (e) => { if (e.level === 'error' || e.level === 'warning') log(`[${e.level}] ${e.message}`); });
  if (started) return; started = true;
  win.webContents.once('did-finish-load', async () => {
    const js = (c) => win.webContents.executeJavaScript(c);
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const shot = async (n) => fs.writeFileSync(path.join(outDir, n + '.png'), (await win.capturePage()).toPNG());
    try {
      await wait(800);
      // 1. lifting: object must stay up (the bug)
      log('lift: ' + await js(`(async () => {
        const F = window.__forge; F.insertShape('cube'); const m = F.state.objects.at(-1); F.setSelection([m]);
        F.liftBy(15); const z1 = new F.THREE.Box3().setFromObject(m).min.z;
        F.liftBy(-5); const z2 = new F.THREE.Box3().setFromObject(m).min.z;
        F.liftBy(-50); const z3 = new F.THREE.Box3().setFromObject(m).min.z;
        return [z1, z2, z3].map((z) => z.toFixed(2)).join(' / ') + ' (want 15.00 / 10.00 / 0.00)';
      })()`));
      // 2. shape library: insert every shape
      log('library: ' + await js(`(async () => {
        const F = window.__forge; const before = F.state.objects.length; const names = [];
        F.openLibrary();
        const ids = [...document.querySelectorAll('.lib[data-id]')].map((b) => b.dataset.id);
        for (const id of ids) { F.openLibrary(); document.querySelector('.lib[data-id="' + id + '"]').click(); const o = F.state.objects.at(-1); names.push(o.name + ':' + Math.round(o.geometry.index ? o.geometry.index.count / 3 : o.geometry.attributes.position.count / 3)); }
        return (F.state.objects.length - before) + ' added: ' + names.join(', ');
      })()`));
      await wait(300); await shot('a1-library');
      // 3. icon tracing: an SVG with a hole (ring) plus a stroke-only shape
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="#000" fill-rule="evenodd" d="M12 2a10 10 0 1 0 0 20a10 10 0 1 0 0-20zm0 5a5 5 0 1 1 0 10a5 5 0 1 1 0-10z"/><path d="M2 23h20" stroke="#000" stroke-width="1.5"/></svg>';
      log('trace: ' + await js(`(async () => {
        const F = window.__forge; const before = F.state.objects.length;
        const data = new TextEncoder().encode(${JSON.stringify(svg)});
        await F.openImageOptions({ name: 'ring.svg', data });
        document.querySelector('#ioGo').click();
        for (let i = 0; i < 100 && F.state.objects.length === before; i++) await new Promise((r) => setTimeout(r, 100));
        const o = F.state.objects.at(-1); const b = new F.THREE.Box3().setFromObject(o); const s = new F.THREE.Vector3(); b.getSize(s);
        return o.name + ' size ' + s.toArray().map((v) => v.toFixed(1)).join(' x ') + ' tris ' + (o.geometry.index ? o.geometry.index.count / 3 : o.geometry.attributes.position.count / 3);
      })()`));
      await wait(400); await shot('a2-trace');
      // 4. Add window renders
      await js(`window.__forge.openAdd()`); await wait(400); await shot('a3-addwindow');
    } catch (e) { log('ERROR ' + (e.stack || e)); }
    log('done');
    app.exit(0);
  });
});
