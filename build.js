// Bundles the renderer and worker into dist/ (one minified file each = fast startup).
const esbuild = require('esbuild');
const fs = require('fs');
const path = require('path');

const dist = path.join(__dirname, 'dist');
fs.mkdirSync(dist, { recursive: true });

const common = {
  bundle: true,
  minify: true,
  sourcemap: false,
  format: 'iife',
  target: 'chrome130',
  legalComments: 'none',
  logLevel: 'warning',
};

Promise.all([
  esbuild.build({ ...common, entryPoints: ['src/app.js'], outfile: 'dist/app.js' }),
  esbuild.build({ ...common, format: 'iife', entryPoints: ['src/worker.js'], outfile: 'dist/worker.js' }),
]).then(() => {
  for (const f of ['index.html', 'styles.css', 'icon.svg']) {
    fs.copyFileSync(path.join(__dirname, 'src', f), path.join(dist, f));
  }
  console.log('Meshwerk built.');
}).catch((e) => { console.error(e); process.exit(1); });
