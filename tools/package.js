// Packages Meshwerk into out/Meshwerk-win32-x64/Meshwerk.exe
// The renderer is already bundled by esbuild, so the app needs no node_modules at runtime.
const { packager } = require('@electron/packager');
const path = require('path');
const pkg = require('../package.json');
const author = (pkg.author && pkg.author.name) || pkg.author;

const root = path.join(__dirname, '..');
const keep = [/^\/main\.js$/, /^\/preload\.js$/, /^\/updater\.js$/, /^\/package\.json$/, /^\/LICENSE$/, /^\/NOTICE$/, /^\/dist(\/|$)/, /^\/build(\/|$)/];

packager({
  dir: root,
  out: path.join(root, 'out'),
  name: 'Meshwerk',
  executableName: 'Meshwerk',
  platform: 'win32',
  arch: 'x64',
  overwrite: true,
  asar: false, // plain folder (resources/app): no archive layer on every file read
  prune: false,
  icon: path.join(root, 'build', 'icon.ico'),
  appVersion: pkg.version,
  buildVersion: pkg.version,
  appCopyright: `© ${new Date().getFullYear()} ${author}`,
  win32metadata: {
    CompanyName: author,
    FileDescription: 'Meshwerk',
    ProductName: 'Meshwerk',
    InternalName: 'Meshwerk',
    OriginalFilename: 'Meshwerk.exe',
  },
  // never pack sync "conflict" copies (dist/app (conflict from …).js and the like)
  ignore: (p) => p !== '' && (/\(conflict from /i.test(p) || !keep.some((re) => re.test(p.replace(/\\/g, '/')))),
}).then((dirs) => {
  console.log('Packaged:', dirs.join(', '));
  // sign the app with the local Meshwerk certificate (skipped where it isn't installed)
  require('./sign.js').signFile(path.join(dirs[0], 'Meshwerk.exe'));
}).catch((e) => { console.error(e); process.exit(1); });
