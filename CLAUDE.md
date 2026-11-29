# Meshwerk – notes for Claude

The user has Claude do all the coding on this project, **and Claude publishes every change to GitHub itself**.

## After any change to the app (code, UI, assets)
1. `npm run build` and run the smoke test: `node_modules\electron\dist\electron.exe tools/smoke.js <scratch dir>` (with a timeout); check `live.txt` and the screenshots.
   Apps launched from Claude's sandboxed shell are invisible to the user - never leave one running (it holds the single-instance lock and makes the user's launches open in an invisible process).
2. `npm run release -- "<short user-facing notes>"` – does everything: bumps the patch version automatically
   (`--minor` for features, `--major` for big changes), builds the EXE + Inno installer, commits, pushes and
   publishes the GitHub release with `gh`. Don't bump `package.json` by hand.
   Installed copies pick the update up on their next start. Publishing the release triggers
   .github/workflows/build-mac-linux.yml, which builds the macOS .dmg (arm64 + x64) and Linux AppImage/.deb/.tar.gz
   on GitHub runners and attaches them; check it with `gh run list -R Error78346/Meshwerk`.
   The README is the user's own text - don't rewrite it unless asked.
5. Changes that don't touch the app (README, this file, tools only): commit and push, no release.

## Layout
- `main.js` Electron main (file dialogs, Bambu Studio launch), `preload.js` bridge, `updater.js` GitHub release checker
- `src/app.js` renderer (three.js scene, tools, UI), `src/worker.js` heavy jobs (CSG, split, simplify, repair, parsing, 3MF/STL/OBJ writing)
- `build.js` esbuild bundle -> `dist/`; `tools/package.js` -> `out/Meshwerk-win32-x64/Meshwerk.exe`; `installer/Meshwerk.iss` + `tools/installer.js` -> `release/Meshwerk-Setup-<version>.exe`
- Inno Setup 7 lives in `%LOCALAPPDATA%\Programs\Inno Setup 7`
- Scene is Z-up, millimetres, plate centred on the origin; 3MF export offsets by half the plate size (Bambu plates start at the corner).
