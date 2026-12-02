// UI screenshots (Edit, Slice, a tool panel, menu): electron tools/shot-ui.js <outDir>
const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const outDir = process.argv[process.argv.length - 1];
fs.mkdirSync(outDir, { recursive: true });
process.env.MESHWERK_TEST = '1';
process.env.MESHWERK_USERDATA = path.join(outDir, 'userdata');
require('../main.js');
let started = false;
app.on('browser-window-created', (_e, win) => {
  if (started) return; started = true;
  win.webContents.once('did-finish-load', async () => {
    const js = (c) => win.webContents.executeJavaScript(c);
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const shot = async (n) => fs.writeFileSync(path.join(outDir, n + '.png'), (await win.capturePage()).toPNG());
    const log = (s) => fs.appendFileSync(path.join(outDir, 'live.txt'), s + '\n');
    try {
      await wait(1200);
      log('ui font: ' + await js(`JSON.stringify({ family: getComputedStyle(document.body).fontFamily, adjust: getComputedStyle(document.body).fontSizeAdjust, agencyAvailable: document.fonts.check('700 13px "Agency FB"') })`));
      log('default font name: ' + await js(`window.forge.defaultFontName()`));
      await js(`(async () => { const F = window.__forge; F.insertShape('cube'); F.setSelection([F.state.objects[0]]); F.openInlay(); })()`);
      await wait(1500); await shot('u1-edit-inlay');
      await js(`document.querySelector('[data-mode=slice]').click()`); await wait(600); await shot('u2-slice');
      await js(`document.querySelector('[data-mode=edit]').click(); document.querySelector('#menuBtn').click()`); await wait(400); await shot('u3-menu');
    } catch (e) { log('ERROR ' + (e.stack || e)); }
    app.exit(0);
  });
});
