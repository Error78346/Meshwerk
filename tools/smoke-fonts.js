// Font picker test: electron tools/smoke-fonts.js <outDir>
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
      await wait(1000);
      log('fonts: ' + await js(`window.forge.listFonts().then((l) => JSON.stringify({ count: l.length, sample: l.slice(0, 5).map((f) => f.name), hasImpact: l.some((f) => /impact/i.test(f.name)) }))`));
      log('inlay with font: ' + await js(`(async () => {
        const F = window.__forge; const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const fonts = await F.api.listFonts();
        const pick = fonts.find((f) => /^impact$/i.test(f.name)) || fonts.find((f) => /comic sans/i.test(f.name)) || fonts[0];
        const triCount = (g) => (g.index ? g.index.count : g.attributes.position.count) / 3;
        const cut = async (fontFile) => {
          F.insertShape('cube'); const m = F.state.objects.at(-1); m.scale.set(3, 3, 1); m.updateMatrixWorld(true); F.setSelection([m]);
          F.openInlay();
          for (let i = 0; i < 50 && !document.querySelector('#inT'); i++) await sleep(50);
          const t = document.querySelector('#inT'); t.value = 'Hello'; t.dispatchEvent(new Event('input'));
          for (let i = 0; i < 50 && !document.querySelector('.fp-list'); i++) await sleep(50);
          await sleep(400);
          const list = document.querySelector('.fp-list');
          if (fontFile !== null) { list.value = fontFile; list.dispatchEvent(new Event('change')); }
          await sleep(500);
          for (let i = 0; i < 100 && !F.inlayPreviewReady(); i++) await sleep(100);
          await sleep(400);
          const c = document.querySelector('.fp-prev'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
          let ink = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 0) ink++;
          const before = F.state.objects.at(-1); document.querySelector('#inGo').click();
          for (let i = 0; i < 100 && F.state.objects.at(-1) === before; i++) await sleep(100);
          const inl = F.inlaysOf(F.state.objects.at(-1))[0];
          return { previewInk: ink, inlayTris: inl ? triCount(inl.geometry) : 0, chosen: list.options[list.selectedIndex] && list.options[list.selectedIndex].text };
        };
        const a = await cut(pick.file);
        await F.api.setSettings({ textFont: '' });
        const b = await cut('');
        return JSON.stringify({ picked: pick.name, withFont: a, withDefault: b, different: a.inlayTris !== b.inlayTris });
      })()`));
      log('3D text with font: ' + await js(`(async () => {
        const F = window.__forge; const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const fonts = await F.api.listFonts(); const pick = fonts.find((f) => /^impact$/i.test(f.name)) || fonts[0];
        await F.api.setSettings({ textFont: pick.file });
        const n = F.state.objects.length;
        await F.openText(); await sleep(600);
        document.querySelector('#txGo').click();
        for (let i = 0; i < 100 && F.state.objects.length === n; i++) await sleep(100);
        return JSON.stringify({ added: F.state.objects.length - n, name: F.state.objects.at(-1).name, font: pick.name });
      })()`));
      await js(`(async () => { const F = window.__forge; F.setSelection([F.state.objects[0]]); F.openInlay(); })()`);
      await wait(1500);
      fs.writeFileSync(path.join(outDir, 'f1-picker.png'), (await win.capturePage()).toPNG());
    } catch (e) { log('ERROR ' + (e.stack || e)); }
    log('done');
    app.exit(0);
  });
});
