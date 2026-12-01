// screenshot of curved bottom text from below: electron tools/shot-inlay.js <outDir>
const { app } = require('electron'); const fs = require('fs'); const path = require('path');
const outDir = process.argv[process.argv.length - 1]; fs.mkdirSync(outDir, { recursive: true });
app.setPath('userData', path.join(outDir, 'userdata')); process.env.MESHWERK_TEST = '1'; // windows stay off-screen, no taskbar, no focus
require('../main.js');
let started = false;
app.on('browser-window-created', (_e, win) => {
  if (started) return; started = true;
  win.webContents.once('did-finish-load', async () => {
    const js = (c) => win.webContents.executeJavaScript(c); const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    await wait(800);
    await js(`(async () => { const F = window.__forge; F.insertShape('cylinder'); const m = F.state.objects[0];
      m.scale.set(3, 3, 0.5); m.updateMatrixWorld(true); F.setSelection([m]); F.openInlay();
      for (let i = 0; i < 50 && !document.querySelector('#inT'); i++) await new Promise((r) => setTimeout(r, 50));
      const t = document.querySelector('#inT'); t.value = 'MESHWERK'; t.dispatchEvent(new Event('input'));
      const b = document.querySelector('#inB'); b.value = '140'; b.dispatchEvent(new Event('input'));
      await new Promise((r) => setTimeout(r, 400)); for (let i = 0; i < 100 && !F.inlayPreviewReady(); i++) await new Promise((r) => setTimeout(r, 100));
      await new Promise((r) => setTimeout(r, 300)); document.querySelector('#inBelow').click(); })()`);
    await wait(900);
    fs.writeFileSync(path.join(outDir, 'curved-preview.png'), (await win.capturePage()).toPNG());
    app.exit(0);
  });
});
