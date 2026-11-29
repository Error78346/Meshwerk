// Renders src/icon.svg to build/icon.png + build/icon.ico (multi-size) using Electron itself.
// Run with: npx electron tools/make-icon.js
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const svg = fs.readFileSync(path.join(root, 'src', 'icon.svg'), 'utf8');
const sizes = [1024, 512, 256, 128, 64, 48, 32, 24, 16];

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, webPreferences: { offscreen: true } });
  await win.loadURL('data:text/html,<html><body></body></html>');
  const dataUrls = await win.webContents.executeJavaScript(`
    (async () => {
      const img = new Image();
      img.src = 'data:image/svg+xml;base64,' + ${JSON.stringify(Buffer.from(svg).toString('base64'))};
      await img.decode();
      return ${JSON.stringify(sizes)}.map((s) => {
        const c = document.createElement('canvas'); c.width = c.height = s;
        const ctx = c.getContext('2d'); ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, s, s);
        return c.toDataURL('image/png');
      });
    })()`);
  const pngs = dataUrls.map((u) => Buffer.from(u.split(',')[1], 'base64'));
  const out = path.join(root, 'build');
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'icon.png'), pngs[0]); // 1024px: used for the macOS .icns and Linux icons
  fs.writeFileSync(path.join(out, 'icon-256.png'), pngs[sizes.indexOf(256)]);

  // ICO container with PNG entries (Windows: 256px and below)
  const icoSizes = sizes.filter((s) => s <= 256);
  pngs.splice(0, sizes.length - icoSizes.length);
  sizes.splice(0, sizes.length - icoSizes.length);
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(pngs.length, 4);
  const dir = Buffer.alloc(16 * pngs.length);
  let offset = 6 + dir.length;
  pngs.forEach((p, i) => {
    const s = sizes[i];
    dir.writeUInt8(s >= 256 ? 0 : s, i * 16);
    dir.writeUInt8(s >= 256 ? 0 : s, i * 16 + 1);
    dir.writeUInt8(0, i * 16 + 2); dir.writeUInt8(0, i * 16 + 3);
    dir.writeUInt16LE(1, i * 16 + 4); dir.writeUInt16LE(32, i * 16 + 6);
    dir.writeUInt32LE(p.length, i * 16 + 8); dir.writeUInt32LE(offset, i * 16 + 12);
    offset += p.length;
  });
  fs.writeFileSync(path.join(out, 'icon.ico'), Buffer.concat([header, dir, ...pngs]));
  console.log('Icon written to build/icon.ico');
  app.quit();
});
