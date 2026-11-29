# Forge3D – notes for Claude

The user has Claude do all the coding on this project, **and Claude publishes every change to GitHub itself**.

## After any change to the app (code, UI, assets)
1. `npm run build` and run the smoke test: `npx electron tools/smoke.js <scratch dir>`; check `log.txt` and the screenshots.
2. Bump `version` in `package.json` (patch for fixes, minor for features).
3. Commit (with the Co-Authored-By line) and `git push`.
4. `npm run release -- "<short user-facing notes>"` – builds the EXE + Inno installer and publishes the GitHub release with `gh`.
   Installed copies pick the update up on their next start.
5. Changes that don't touch the app (README, this file, tools only): commit and push, no release.

## Layout
- `main.js` Electron main (file dialogs, Bambu Studio launch), `preload.js` bridge, `updater.js` GitHub release checker
- `src/app.js` renderer (three.js scene, tools, UI), `src/worker.js` heavy jobs (CSG, split, simplify, repair, parsing, 3MF/STL/OBJ writing)
- `build.js` esbuild bundle -> `dist/`; `tools/package.js` -> `out/Forge3D-win32-x64/Forge3D.exe`; `installer/Forge3D.iss` + `tools/installer.js` -> `release/Forge3D-Setup-<version>.exe`
- Inno Setup 7 lives in `%LOCALAPPDATA%\Programs\Inno Setup 7`
- Scene is Z-up, millimetres, plate centred on the origin; 3MF export offsets by half the plate size (Bambu plates start at the corner).
