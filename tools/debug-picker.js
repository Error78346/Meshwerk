// debug: font picker state after opening Bottom inlay
const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const outDir = process.argv[process.argv.length - 1];
fs.mkdirSync(outDir, { recursive: true });
process.env.MESHWERK_TEST = '1';
process.env.MESHWERK_USERDATA = path.join(outDir, 'userdata');
require('../main.js');
let started = false;
const log = (s) => fs.appendFileSync(path.join(outDir, 'live.txt'), s + '\n');
app.on('browser-window-created', (_e, win) => {
  win.webContents.on('console-message', (e) => log(`[${e.level}] ${e.message}`));
  if (started) return; started = true;
  win.webContents.once('did-finish-load', async () => {
    const js = (c) => win.webContents.executeJavaScript(c);
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    await wait(1000);
    log('defaultFontName: ' + await js(`window.forge.defaultFontName().then(String, (e) => 'ERR ' + e.message)`));
    log('loadFont default bytes: ' + await js(`window.forge.loadFont(null).then((b) => b ? b.length : 'null', (e) => 'ERR ' + e.message)`));
    await js(`(async () => { const F = window.__forge; F.insertShape('cube'); F.setSelection([F.state.objects[0]]); F.openInlay(); })()`);
    for (const t of [1000, 3000]) {
      await wait(t === 1000 ? 1000 : 2000);
      log(`after ${t} ms: ` + await js(`(() => { const c = document.querySelector('.fp-prev'); if (!c) return 'no canvas'; const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let ink = 0; for (let i = 3; i < d.length; i += 4) if (d[i]) ink++; const l = document.querySelector('.fp-list'); return JSON.stringify({ ink, firstOption: l && l.options[0] && l.options[0].text, selected: l && l.value, options: l && l.options.length }); })()`));
    }
    app.exit(0);
  });
});
