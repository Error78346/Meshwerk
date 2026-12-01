// Automated smoke test: npx electron tools/smoke.js <outDir>
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');
const outDir = process.argv[process.argv.length - 1];
fs.mkdirSync(outDir, { recursive: true });
// own profile, so it never collides with a Meshwerk the user has open
app.setPath('userData', path.join(outDir, 'userdata'));
process.env.MESHWERK_TEST = '1'; // windows stay off-screen, no taskbar, no focus
require('../main.js');
let started = false;

const log = [];
const _push = log.push.bind(log);
log.push = (...a) => { _push(...a); try { fs.appendFileSync(path.join(outDir, 'live.txt'), a.join(' ') + '\n'); } catch {} return log.length; };
app.on('browser-window-created', (_e, win) => {
  win.webContents.on('console-message', (e) => log.push(`[${e.level}] ${e.message}`));
  if (started) return; // only drive the first window
  started = true;
  win.webContents.once('did-finish-load', async () => {
    const shot = async (name) => fs.writeFileSync(path.join(outDir, name + '.png'), (await win.capturePage()).toPNG());
    const js = (code) => win.webContents.executeJavaScript(code);
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    try {
      await wait(800);
      await shot('01-empty');
      const r1 = await js(`(async () => {
        const F = window.__forge; const T = F.THREE;
        F.insertShape('cube'); F.insertShape('cylinder'); F.insertShape('sphere');
        const [a, b, c] = F.state.objects;
        b.position.copy(a.position).add(new T.Vector3(8, 8, 0)); b.updateMatrixWorld(true);
        c.position.copy(a.position).add(new T.Vector3(0, 0, 10)); c.updateMatrixWorld(true);
        F.setSelection([a, b, c]);
        return F.state.objects.length;
      })()`);
      log.push('objects after insert: ' + r1);
      await wait(300);
      await shot('02-shapes');
      // merge (screenshot mid-job to catch the hammer)
      const p = js(`window.__forge.boolean('union').then(() => window.__forge.state.objects.map(o => o.name + ':' + o.geometry.attributes.position.count/3))`);
      await wait(150); await shot('03-busy');
      log.push('after merge: ' + JSON.stringify(await p));
      // force the busy card on to grab a clean frame of the animation
      await js(`document.querySelector('#busy').classList.remove('hidden'); window.__forge.setBusy('Merging 2 of 3', 0.6)`);
      await wait(380); await shot('04-hammer');
      await js(`document.querySelector('#busy').classList.add('hidden')`);
      // benchmark: merge 8 overlapping hi-res spheres (parallel tree reduction)
      log.push('merge8: ' + JSON.stringify(await js(`(async () => {
        const F = window.__forge; const T = F.THREE; const made = [];
        for (let i = 0; i < 8; i++) { F.insertShape('sphere'); const s = F.state.objects.at(-1); s.position.set(i * 8, 0, 10); s.updateMatrixWorld(true); made.push(s); }
        F.setSelection(made); const t = performance.now(); await F.boolean('union');
        return { ms: Math.round(performance.now() - t), objects: F.state.objects.length, cores: navigator.hardwareConcurrency };
      })()`)));
      // split
      log.push('split: ' + JSON.stringify(await js(`(async () => { const F = window.__forge; F.setSelection([F.state.objects[0]]); await F.doSplit(10, 'both'); return F.state.objects.map(o => o.name); })()`)));
      // simplify
      log.push('simplify: ' + JSON.stringify(await js(`(async () => { const F = window.__forge; F.insertShape('sphere'); const s = F.state.objects.at(-1); const before = s.geometry.attributes.position.count/3; F.setSelection([s]); await F.doSimplify(0.25); return [before, s.geometry.attributes.position.count/3]; })()`)));
      // text
      log.push('text: ' + JSON.stringify(await js(`(async () => { const F = window.__forge; const bytes = await F.api.loadFont(); const font = await F.loadFont(bytes); const g = F.makeText(font, 'Forge 3D', 16, 4); return g ? g.attributes.position.count/3 : 0; })()`)));
      // mirror + duplicate
      log.push('mirror/dup: ' + JSON.stringify(await js(`(async () => { const F = window.__forge; F.setSelection([F.state.objects[0]]); F.mirror('x'); F.duplicate(); return F.state.objects.length; })()`)));
      // 3mf round trip
      const out3mf = path.join(outDir, 'roundtrip.3mf').replace(/\\/g, '\\\\');
      log.push('3mf: ' + JSON.stringify(await js(`(async () => { const F = window.__forge; const bytes = await F.build3mf(); await F.api.writeFile('${out3mf}', bytes); return bytes.length; })()`)));
      await js(`window.__forge.arrange()`);
      await wait(300);
      await shot('05-final');
      await js(`document.querySelector('[data-tab=object]').click()`); await wait(150); await shot('06-object-tab');
      await js(`document.querySelector('#menuBtn').click()`); await wait(250); await shot('07-menu');
      // multi-window: open a second window, check it is independent
      log.push('newWindow call: ' + await js(`window.forge.newWindow().then(() => 'ok', (e) => 'ERR ' + e.message)`));
      await wait(2500);
      const wins = BrowserWindow.getAllWindows();
      const counts = await Promise.all(wins.map((w) => w.webContents.executeJavaScript('window.__forge ? window.__forge.state.objects.length : -1')));
      log.push(`windows: ${wins.length} visible: ${wins.map((w) => w.isVisible()).join(',')} objects per window: ${counts.join(',')}`);
    } catch (e) { log.push('SMOKE ERROR: ' + (e.stack || e)); }
    fs.writeFileSync(path.join(outDir, 'log.txt'), log.join('\n'));
    app.exit(0);
  });
});
