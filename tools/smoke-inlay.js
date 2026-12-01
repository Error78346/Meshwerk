// Bottom inlay test: electron tools/smoke-inlay.js <outDir> [--project=<bambuProject.3mf>]
// Cuts text into a cube, saves a plain 3MF, reopens it; with a Bambu project also saves through buildBambu.
// (The project is passed as --project=… so main.js doesn't open it as a startup file.)
const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const args = process.argv.slice(2);
const projArg = args.find((a) => a.startsWith('--project='));
const project = projArg ? projArg.slice('--project='.length) : null;
const outDir = args.filter((a) => !a.startsWith('--') && a !== '.').at(-1);
fs.mkdirSync(outDir, { recursive: true });
app.setPath('userData', path.join(outDir, 'userdata'));
process.env.MESHWERK_TEST = '1'; // windows stay off-screen, no taskbar, no focus
require('../main.js');

const log = (s) => fs.appendFileSync(path.join(outDir, 'live.txt'), s + '\n');
let started = false;
app.on('browser-window-created', (_e, win) => {
  win.webContents.on('console-message', (e) => { if (e.level === 'error') log(`[error] ${e.message}`); });
  if (started) return; started = true;
  win.webContents.once('did-finish-load', async () => {
    const js = (c) => win.webContents.executeJavaScript(c);
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const shot = async (n) => fs.writeFileSync(path.join(outDir, n + '.png'), (await win.capturePage()).toPNG());
    const plain = path.join(outDir, 'inlay-plain.3mf').replace(/\\/g, '\\\\');
    const inlayStep = `
      F.openInlay();
      for (let i = 0; i < 50 && !document.querySelector('#inT'); i++) await new Promise((r) => setTimeout(r, 50));
      const t = document.querySelector('#inT'); t.value = 'HI'; t.dispatchEvent(new Event('input'));
      document.querySelector('#inH').value = '8'; document.querySelector('#inH').dispatchEvent(new Event('change'));
      // wait until the preview shape is built (font load / trace on first use)
      for (let i = 0; i < 100 && !F.inlayPreviewReady(); i++) await new Promise((r) => setTimeout(r, 100));
      await new Promise((r) => setTimeout(r, 300));
      const before = F.state.objects[0];
      document.querySelector('#inGo').click();
      for (let i = 0; i < 100 && F.state.objects[0] === before; i++) await new Promise((r) => setTimeout(r, 100));
      const h = F.state.objects[0]; const inl = F.inlaysOf(h);
      const hb = new F.THREE.Box3().setFromObject(h, true);
      const ib = inl[0] ? new F.THREE.Box3().setFromObject(inl[0], true) : null;`;
    try {
      await wait(800);
      log('plain: ' + await js(`(async () => {
        const F = window.__forge; F.insertShape('cube'); const m = F.state.objects[0]; F.setSelection([m]);
        ${inlayStep}
        const res = { inlays: inl.length, extruder: inl[0] && inl[0].userData.inlay.extruder, hostMinZ: hb.min.z.toFixed(2), inlayZ: ib && [ib.min.z.toFixed(2), ib.max.z.toFixed(2)], hostTris: h.geometry.index ? h.geometry.index.count / 3 : h.geometry.attributes.position.count / 3 };
        const bytes = await F.build3mf(); await F.api.writeFile('${plain}', bytes);
        res.saved = bytes.length;
        // reopen and check the inlay comes back as its own part
        await F.openLoaded({ path: '${plain}', name: 'inlay-plain.3mf', data: bytes });
        const r = F.state.objects[0]; res.reopened = { objects: F.state.objects.length, inlays: F.inlaysOf(r).length, extruder: F.inlaysOf(r)[0] && F.inlaysOf(r)[0].userData.inlay.extruder };
        F.setSelection([r]);
        return JSON.stringify(res);
      })()`));
      // curved text + auto-shrink on a small round part, then a star detail
      log('curve+fit: ' + await js(`(async () => {
        const F = window.__forge; F.insertShape('cylinder'); const m = F.state.objects.at(-1); F.setSelection([m]);
        F.openInlay();
        for (let i = 0; i < 50 && !document.querySelector('#inT'); i++) await new Promise((r) => setTimeout(r, 50));
        const t = document.querySelector('#inT'); t.value = 'MESHWERK ROCKS'; t.dispatchEvent(new Event('input'));
        const b = document.querySelector('#inB'); b.value = '120'; b.dispatchEvent(new Event('input'));
        await new Promise((r) => setTimeout(r, 400));
        for (let i = 0; i < 100 && !F.inlayPreviewReady(); i++) await new Promise((r) => setTimeout(r, 100));
        await new Promise((r) => setTimeout(r, 400));
        const note = document.querySelector('#inFitNote').textContent;
        const before = F.state.objects.at(-1); document.querySelector('#inGo').click();
        for (let i = 0; i < 100 && F.state.objects.at(-1) === before; i++) await new Promise((r) => setTimeout(r, 100));
        const h = F.state.objects.at(-1); const inl = F.inlaysOf(h)[0];
        const hb = new F.THREE.Box3().setFromObject(h); const ib = new F.THREE.Box3().setFromObject(inl);
        const inside = ib.min.x >= hb.min.x && ib.max.x <= hb.max.x && ib.min.y >= hb.min.y && ib.max.y <= hb.max.y;
        // add a star next to it
        F.setSelection([h]); F.openInlay();
        for (let i = 0; i < 50 && !document.querySelector('[data-m=shape]'); i++) await new Promise((r) => setTimeout(r, 50));
        document.querySelector('[data-m=shape]').click(); document.querySelector('[data-s=star]').click();
        for (let i = 0; i < 100 && !F.inlayPreviewReady(); i++) await new Promise((r) => setTimeout(r, 100));
        await new Promise((r) => setTimeout(r, 300));
        const before2 = F.state.objects.at(-1); document.querySelector('#inGo').click();
        for (let i = 0; i < 100 && F.state.objects.at(-1) === before2; i++) await new Promise((r) => setTimeout(r, 100));
        const h2 = F.state.objects.at(-1);
        return JSON.stringify({ note, inside, depth: (ib.max.z - ib.min.z).toFixed(2), inlays: F.inlaysOf(h2).map((x) => x.name) });
      })()`));
      await js(`(() => { const F = window.__forge; const h = F.state.objects.at(-1); F.setSelection([]); })()`);
      await js(`(() => { const F = window.__forge; const h = F.state.objects.at(-1); document.querySelector('#viewctl [data-view=fit]'); })()`);
      // merge must keep the result where the objects were (CSG frame bug)
      log('merge position: ' + await js(`(async () => {
        const F = window.__forge; F.insertShape('cube'); F.insertShape('cube');
        const [a, b] = F.state.objects.slice(-2);
        a.position.set(60, 40, 10); b.position.set(70, 40, 15); a.updateMatrixWorld(true); b.updateMatrixWorld(true);
        F.setSelection([a, b]); await F.boolean('union');
        const m = F.state.objects.at(-1); const bb = new F.THREE.Box3().setFromObject(m, true);
        return 'min ' + bb.min.toArray().map((v) => v.toFixed(1)).join(',') + '  max ' + bb.max.toArray().map((v) => v.toFixed(1)).join(',') + '  (want min 50,30,0 max 80,50,25)';
      })()`));
      await js(`window.__forge.setSelection([])`);
      await wait(300); await shot('i1-top');
      await js(`(() => { const F = window.__forge; document.querySelector('#viewctl [data-view=home]'); })()`);
      if (project) {
        const p = project.replace(/\\/g, '\\\\');
        const outP = path.join(outDir, 'inlay-project.3mf').replace(/\\/g, '\\\\');
        log('project: ' + await js(`(async () => {
          const F = window.__forge; const f = await F.api.readFile('${p}'); await F.openLoaded(f);
          const m = F.state.objects[0]; F.setSelection([m]);
          const filaments = F.state.bambu ? F.state.bambu.filaments.length : 0;
          ${inlayStep}
          const bytes = await F.buildBambu(); await F.api.writeFile('${outP}', bytes);
          return JSON.stringify({ isProject: !!F.state.bambu, filaments, inlays: inl.length, extruder: inl[0] && inl[0].userData.inlay.extruder, saved: bytes.length });
        })()`));
      }
    } catch (e) { log('ERROR ' + (e.stack || e)); }
    log('done');
    app.exit(0);
  });
});
