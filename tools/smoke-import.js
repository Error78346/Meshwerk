// "Import from Bambu Studio" test with a FAKE Bambu Studio config (never the real one).
const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const outDir = process.argv[process.argv.length - 1];
fs.mkdirSync(outDir, { recursive: true });
const FAKE_CODE = 'TEST1234';
const fakeConf = path.join(outDir, 'FakeBambuStudio.conf');
// like the real file: pretty-printed JSON followed by Bambu Studio's checksum line
fs.writeFileSync(fakeConf, JSON.stringify({ app: { version: 'x' }, user_access_code: { '01P00ATESTSERIAL': FAKE_CODE, '01S00AOTHER': 'OTHER999' }, user_last_selected_machine: '01P00ATESTSERIAL' }, null, 4) + '\n# MD5 checksum 0123456789ABCDEF0123456789ABCDEF\n');
process.env.MESHWERK_TEST = '1';
process.env.MESHWERK_USERDATA = path.join(outDir, 'userdata');
process.env.MESHWERK_STUDIO_CONF = fakeConf;
require('../main.js');

const log = (s) => fs.appendFileSync(path.join(outDir, 'live.txt'), s + '\n');
let started = false;
app.on('browser-window-created', (_e, win) => {
  win.webContents.on('console-message', (e) => { if (e.level === 'error') log(`[error] ${e.message}`); });
  if (started) return; started = true;
  win.webContents.once('did-finish-load', async () => {
    const js = (c) => win.webContents.executeJavaScript(c);
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    try {
      await wait(1200);
      log('import: ' + await js(`(async () => {
        await window.__forge.openPrinterSetup();
        document.querySelector('#psImport').click();
        for (let i = 0; i < 120 && /Reading/.test(document.querySelector('#psFound').textContent); i++) await new Promise((r) => setTimeout(r, 100));
        return JSON.stringify({ serial: document.querySelector('#psSerial')?.value, ip: document.querySelector('#psIp')?.value, codeField: document.querySelector('#psCode')?.value, placeholder: document.querySelector('#psCode')?.placeholder, note: document.querySelector('#psFound')?.textContent, codeInPage: document.documentElement.outerHTML.includes('${FAKE_CODE}') });
      })()`));
      const saved = JSON.parse(fs.readFileSync(path.join(outDir, 'userdata', 'settings.json'), 'utf8')).printer || {};
      log('saved: ' + JSON.stringify({ serial: saved.serial, ip: saved.ip, hasCode: !!saved.code, codeStoredPlain: String(saved.code || '').includes(FAKE_CODE) || Buffer.from(saved.code || '', 'base64').toString() === FAKE_CODE }));
      // missing Bambu Studio config is handled
      process.env.MESHWERK_STUDIO_CONF = path.join(outDir, 'does-not-exist.conf');
      log('missing: ' + await js(`window.forge.importPrinterFromStudio().then((r) => JSON.stringify(r))`));
    } catch (e) { log('ERROR ' + (e.stack || e)); }
    log('done');
    app.exit(0);
  });
});
