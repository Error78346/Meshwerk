// One-step release: bumps the version, builds the EXE + installer, commits, pushes and publishes on GitHub.
//   npm run release -- "What changed"            -> 1.0.1 -> 1.0.2
//   npm run release -- --minor "What changed"    -> 1.0.2 -> 1.1.0
//   npm run release -- --major "What changed"    -> 1.1.0 -> 2.0.0
const { execFileSync, execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const pkgPath = path.join(root, 'package.json');
const args = process.argv.slice(2);
const kind = args.includes('--major') ? 'major' : args.includes('--minor') ? 'minor' : 'patch';
const notesArg = args.filter((a) => !a.startsWith('--')).join(' ');

// 1. bump
const raw = fs.readFileSync(pkgPath, 'utf8');
const pkg = JSON.parse(raw);
const [ma, mi, pa] = pkg.version.split('.').map(Number);
const next = kind === 'major' ? `${ma + 1}.0.0` : kind === 'minor' ? `${ma}.${mi + 1}.0` : `${ma}.${mi}.${pa + 1}`;
fs.writeFileSync(pkgPath, raw.replace(`"version": "${pkg.version}"`, `"version": "${next}"`));
console.log(`Version ${pkg.version} -> ${next}`);
const notes = notesArg || `Meshwerk ${next}`;

const run = (cmd) => execSync(cmd, { cwd: root, stdio: 'inherit' });
try {
  // 2. build EXE + installer
  run('node build.js');
  run('node tools/package.js');
  run('node tools/installer.js');
} catch (e) {
  fs.writeFileSync(pkgPath, raw); // roll the bump back if the build failed
  console.error('Build failed, version restored.');
  process.exit(1);
}

// 3. commit + push
run('git add -A');
execFileSync('git', ['commit', '-q', '-m', `Release v${next}\n\n${notes}\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`], { cwd: root, stdio: 'inherit' });
run('git push -q');

// 4. GitHub release with the installer attached
const setup = path.join(root, 'release', `Meshwerk-Setup-${next}.exe`);
execFileSync('gh', ['release', 'create', `v${next}`, setup, '--repo', pkg.meshwerk.repo, '--title', `Meshwerk ${next}`, '--notes', notes], { cwd: root, stdio: 'inherit' });
console.log(`Released v${next}. Installed copies will offer the update on their next start.`);
