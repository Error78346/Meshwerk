// A computer without Bambu Studio: the top button saves instead, and the app still works. Off-screen.
const { app, dialog } = require('electron'); const fs = require('fs'); const path = require('path');
const outDir = path.resolve(process.argv[process.argv.length - 1]);
process.env.MESHWERK_TEST = '1'; process.env.MESHWERK_NO_BAMBU = '1'; process.env.MESHWERK_USERDATA = path.join(outDir, 'userdata');
dialog.showSaveDialog = async () => ({ filePath: path.join(outDir, 'nobambu.msh') });
require('../main.js');
const log = (s) => fs.appendFileSync(path.join(outDir, 'live.txt'), s + '\n');
let started = false;
app.on('browser-window-created', (_e, win) => {
  win.webContents.on('console-message', (e) => { if (e.level === 'error') log('[error] ' + e.message); });
  if (started) return; started = true;
  win.webContents.once('did-finish-load', async () => {
    const js = (c) => win.webContents.executeJavaScript(c); const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    try {
      await wait(3000);
      log('button: ' + await js(`document.querySelector('#bambuBtn').textContent.trim()`) + ' | menu entry hidden: ' + await js(`getComputedStyle(document.querySelector('#menu [data-cmd=bambu]')).display === 'none'`));
      await js(`window.__forge.insertShape('cube'); document.querySelector('#bambuBtn').click(); 0`); await wait(1500);
      log('click saved: ' + fs.existsSync(path.join(outDir, 'nobambu.msh')));
      await js(`document.querySelector('#tabs [data-mode=print]').click(); 0`); await wait(800);
      await js(`document.querySelector('#tabs [data-mode=slice]').click(); 0`); await wait(800);
      fs.writeFileSync(path.join(outDir, 'nobambu.png'), (await win.webContents.capturePage()).toPNG());
    } catch (e) { log('ERROR ' + (e.stack || e)); }
    log('done'); app.exit(0);
  });
});
