// Lock-ratio test (size boxes + simulated scale-handle drag): electron tools/smoke-lock.js <outDir>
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
    await new Promise((r) => setTimeout(r, 1000));
    try {
      log(await js(`(async () => {
        const F = window.__forge; const T = F.THREE;
        const size = (m) => { const b = new T.Box3().setFromObject(m, true); const s = new T.Vector3(); b.getSize(s); return s.toArray().map((v) => +v.toFixed(2)).join(' x '); };
        const lock = (on) => { if (F.state.lockRatio !== on) document.querySelector('#lockBtn').click(); };
        const box = (i, v) => { const el = document.querySelector(['#sizeX', '#sizeY', '#sizeZ'][i]); el.value = v; el.dispatchEvent(new Event('change')); };
        // simulate dragging the X scale handle to 2x
        const dragX = (m) => { F.setSelection([m]); F.setMode('scale'); F.transform.dispatchEvent({ type: 'mouseDown' }); F.pivot.scale.set(2, 1, 1); F.pivot.updateMatrixWorld(true); F.transform.dispatchEvent({ type: 'objectChange' }); F.transform.dispatchEvent({ type: 'mouseUp' }); };
        const r = {};
        F.insertShape('cube'); let m = F.state.objects.at(-1); F.setSelection([m]);
        F.setMode('scale'); // the boxes show size only in Scale (Move = position, Rotate = angles)
        lock(true); box(0, 40); r.boxLocked = size(m) + '  (want 40 x 40 x 40)';
        lock(false); box(1, 10); r.boxUnlocked = size(m) + '  (want 40 x 10 x 40)';
        F.insertShape('cube'); m = F.state.objects.at(-1);
        lock(true); dragX(m); r.handleLocked = size(m) + '  (want 40 x 40 x 40)';
        F.insertShape('cube'); m = F.state.objects.at(-1);
        lock(false); dragX(m); r.handleUnlocked = size(m) + '  (want 40 x 20 x 20)';
        r.lockButtonShowsState = document.querySelector('#lockBtn').classList.contains('active') === F.state.lockRatio;
        return JSON.stringify(r, null, 1);
      })()`));
    } catch (e) { log('ERROR ' + (e.stack || e)); }
    app.exit(0);
  });
});
