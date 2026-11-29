// Publishes a GitHub release with the installer attached (needs the gh CLI).
// Bump "version" in package.json first, then: npm run release -- "What changed"
const { execFileSync } = require('child_process');
const path = require('path');
const pkg = require('../package.json');

const tag = 'v' + pkg.version;
const setup = path.join(__dirname, '..', 'release', `Forge3D-Setup-${pkg.version}.exe`);
const notes = process.argv.slice(2).join(' ') || `Forge3D ${pkg.version}`;
execFileSync('gh', ['release', 'create', tag, setup, '--repo', pkg.forge3d.repo, '--title', `Forge3D ${pkg.version}`, '--notes', notes], { stdio: 'inherit' });
console.log(`Released ${tag}. Installed copies will offer the update on their next start.`);
