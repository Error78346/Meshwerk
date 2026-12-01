// Edit / Slice / Print modes, default temperatures, and the Print page with a fake printer status.
const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const outDir = process.argv[process.argv.length - 1];
fs.mkdirSync(outDir, { recursive: true });
process.env.MESHWERK_TEST = '1';
const ud = path.join(outDir, 'userdata');
process.env.MESHWERK_USERDATA = ud;
fs.mkdirSync(ud, { recursive: true });
// a printer that's "set up" but unreachable (TEST-NET address), so the page shows its status layout
fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({ printer: { ip: '192.0.2.10', serial: 'TESTSERIAL0001', name: 'Test P1S' } }));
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
    try {
      await wait(1200);
      log('modes: ' + await js(`(async () => {
        const vis = (s) => { const e = document.querySelector(s); return !!e && getComputedStyle(e).display !== 'none' && !e.classList.contains('hidden'); };
        const top = () => document.querySelector('#main').getBoundingClientRect().top;
        const r = {};
        r.edit = { subtabs: vis('#subtabs'), mainTop: top(), ribbon: document.querySelectorAll('#ribbon .rb').length };
        document.querySelector('[data-mode=slice]').click(); await new Promise((x) => setTimeout(x, 300));
        r.slice = { subtabs: vis('#subtabs'), panel: vis('#printpanel'), mainTop: top(), ribbon: [...document.querySelectorAll('#ribbon .rb span')].map((s) => s.textContent) };
        const nt = document.querySelector('.pp-slot .pp-nt'), bt = document.querySelector('.pp-slot .pp-bt');
        r.defaults = { nozzle: nt.value, nozzleIsDefault: nt.classList.contains('dflt'), bed: bt.value, plate: document.querySelector('[data-k=curr_bed_type]').value };
        const ft = document.querySelector('.pp-slot .pp-ft'); ft.value = 'PETG'; ft.dispatchEvent(new Event('change'));
        await new Promise((x) => setTimeout(x, 200));
        r.petg = { nozzle: document.querySelector('.pp-slot .pp-nt').value, bed: document.querySelector('.pp-slot .pp-bt').value };
        document.querySelector('[data-mode=print]').click(); await new Promise((x) => setTimeout(x, 300));
        r.print = { page: vis('#printerpage'), panelHidden: !vis('#printpanel'), ribbon: [...document.querySelectorAll('#ribbon .rb span')].map((s) => s.textContent) };
        document.querySelector('[data-mode=edit]').click(); await new Promise((x) => setTimeout(x, 200));
        r.backToEdit = { subtabs: vis('#subtabs'), pageHidden: !vis('#printerpage') };
        document.querySelector('#subtabs [data-tab=paint]').click();
        r.paintTab = [...document.querySelectorAll('#ribbon .swatch')].length;
        return JSON.stringify(r);
      })()`));
      // fake a printer mid-print and render the Print page
      await js(`document.querySelector('[data-mode=print]').click()`);
      await wait(300);
      win.webContents.send('printer:state', {
        connected: true, state: 'RUNNING', percent: 42, minutesLeft: 37, layer: 63, layers: 150, file: 'Headphone Hook',
        nozzle: 219.6, nozzleTarget: 220, bed: 64.8, bedTarget: 65, chamber: 31,
        fans: { part: 100, aux: 47, chamber: 33, hotend: 100 }, speed: 'Standard', light: 'on', errorCode: 0,
        ams: { humidity: 'Low', temp: 26 }, activeTray: 1,
        trays: [{ slot: 0, type: 'PLA', color: '#F2F2F2', remain: 80, nozzleMin: 190, nozzleMax: 230 }, { slot: 1, type: 'PLA', color: '#1A1A1A', remain: 35, nozzleMin: 190, nozzleMax: 230 },
          { slot: 2, type: 'PETG', color: '#D32F2F', remain: 100, nozzleMin: 220, nozzleMax: 260 }, { slot: 3, type: '', color: '', remain: null }],
      });
      await wait(400);
      log('print page: ' + await js(`JSON.stringify({ progress: document.querySelector('.pr-prog b')?.textContent, bar: document.querySelector('.pr-bar i')?.style.width, temps: [...document.querySelectorAll('.pr-temps b')].map((b) => b.textContent), fans: [...document.querySelectorAll('.pr-fan b')].map((b) => b.textContent), trays: [...document.querySelectorAll('.pr-tray span:not(.pr-swatch)')].map((s) => s.textContent), activeTray: document.querySelectorAll('.pr-tray.active').length, controlsDisabled: [...document.querySelectorAll('.pr-ctl .btn')].every((b) => b.disabled) })`));
      await shot('m1-print-page');
    } catch (e) { log('ERROR ' + (e.stack || e)); }
    log('done');
    app.exit(0);
  });
});
