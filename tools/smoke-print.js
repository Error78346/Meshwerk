// Print tab test: electron tools/smoke-print.js <outDir>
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
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    try {
      await wait(1200);
      log('panel: ' + await js(`(async () => {
        document.querySelector('[data-mode=slice]').click();
        await new Promise((r) => setTimeout(r, 300));
        const p = document.querySelector('#printpanel');
        return JSON.stringify({ visible: !p.classList.contains('hidden'), sections: p.querySelectorAll('details').length, ribbon: [...document.querySelectorAll('#ribbon .rb span')].map((s) => s.textContent) });
      })()`));
      log('slice cube: ' + await js(`(async () => {
        const F = window.__forge; F.insertShape('cube');
        const r = await F.slicePrint();
        return r ? JSON.stringify({ min: Math.round(r.seconds / 60), grams: +r.grams.toFixed(2), filaments: r.filaments.map((f) => f.id + ':' + f.type + ':' + f.grams), thumb: !!r.thumbUrl }) : 'FAILED';
      })()`));
      log('settings change marks slice stale: ' + await js(`(async () => {
        const sel = document.querySelector('#printpanel [data-k=layer_height]'); sel.value = '0.12'; sel.dispatchEvent(new Event('change'));
        const inf = document.querySelector('#printpanel [data-k=sparse_infill_density]'); inf.value = '40'; inf.dispatchEvent(new Event('input'));
        const warn = document.querySelector('#ppResult').textContent.includes('changed since slicing');
        const r = await window.__forge.slicePrint();
        return JSON.stringify({ staleWarning: warn, minAt012_40pct: Math.round(r.seconds / 60), grams: +r.grams.toFixed(2) });
      })()`));
      log('two filaments (inlay): ' + await js(`(async () => {
        const F = window.__forge; const m = F.state.objects[0]; F.setSelection([m]); F.openInlay();
        for (let i = 0; i < 50 && !document.querySelector('#inT'); i++) await new Promise((r) => setTimeout(r, 50));
        const t = document.querySelector('#inT'); t.value = 'HI'; t.dispatchEvent(new Event('input'));
        for (let i = 0; i < 100 && !F.inlayPreviewReady(); i++) await new Promise((r) => setTimeout(r, 100));
        await new Promise((r) => setTimeout(r, 300));
        const before = F.state.objects[0]; document.querySelector('#inGo').click();
        for (let i = 0; i < 100 && F.state.objects[0] === before; i++) await new Promise((r) => setTimeout(r, 100));
        document.querySelector('[data-mode=slice]').click(); await new Promise((r) => setTimeout(r, 200));
        const r = await F.slicePrint();
        return r ? JSON.stringify({ filaments: r.filaments.map((f) => f.id + ':' + f.type + ':' + f.color + ':' + f.grams + 'g') }) : 'FAILED';
      })()`));
      log('handoff: ' + await js(`(async () => {
        const F = window.__forge;
        const info = await F.api.handoffInfo();
        // NEVER hand a test file to Bambu Connect / Bambu Studio: that opens a window on the user's
        // screen (and could lead to a print). Only check the "not installed" answer when it isn't installed.
        const r = info.connect ? 'skipped (Bambu Connect installed)' : await F.api.handoff('connect');
        document.querySelector('[data-mode=slice]').click(); await new Promise((res) => setTimeout(res, 200));
        return JSON.stringify({ info, connectResult: r, ribbon: [...document.querySelectorAll('#ribbon .rb span')].map((s) => s.textContent), via: document.querySelector('#ppVia').value });
      })()`));
      const prepared = path.join(require('os').tmpdir(), 'Meshwerk prints');
      log('prepared files: ' + (fs.existsSync(prepared) ? fs.readdirSync(prepared).join(', ') : 'none'));
      await wait(300);
      fs.writeFileSync(path.join(outDir, 'p1-print-tab.png'), (await win.capturePage()).toPNG());
      // listen for printers announcing themselves on the LAN (receive only)
      const lib = require('../dist/print.js');
      const found = await lib.discover(6000);
      log('printers on LAN: ' + JSON.stringify(found.map((p) => ({ name: p.name, model: p.model, ip: p.ip, serialEnd: String(p.serial).slice(-4) }))));
    } catch (e) { log('ERROR ' + (e.stack || e)); }
    log('done');
    app.exit(0);
  });
});
