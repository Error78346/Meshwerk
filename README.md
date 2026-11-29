# Forge3D

A fast 3D builder for Windows with a one-click **Open in Bambu Lab** button.

![icon](build/icon.png)

## Download

Grab `Forge3D-Setup-x.y.z.exe` from the [latest release](https://github.com/Error78346/Forge3D/releases/latest) and run it. Forge3D checks for new releases on startup (and from **Help › Check for updates**) and can install them for you.

## Features

- Shapes: cube, cylinder, sphere, cone, torus, pyramid, tube, wedge, star, 3D text
- Open / add STL, OBJ, PLY and 3MF; save as 3MF; export STL, OBJ, 3MF
- Move, rotate, scale with gizmo or exact sizes in mm; drag objects on the plate
- Merge, subtract, intersect, split, simplify, repair, mirror, lay on face, arrange
- Per-object colors (saved into the 3MF)
- **Open in Bambu Lab** (Ctrl+P): writes `<name>_bambu.3mf` next to your file and opens it in Bambu Studio

### Why it's fast

- Renders only when something changes: no GPU use while idle
- BVH-accelerated picking and booleans; cached bounding boxes, so big meshes drag smoothly
- Booleans, split, simplify (meshoptimizer/WASM), repair, file parsing and saving run in a background worker, so the UI never freezes

## Building

Requires Node.js and [Inno Setup](https://jrsoftware.org/isinfo.php) (6 or 7).

```powershell
npm install
npm start            # run from source
npm run installer    # out/Forge3D-win32-x64/Forge3D.exe + release/Forge3D-Setup-<version>.exe
```

### Publishing an update

1. Bump `version` in `package.json`
2. `npm run release -- "What changed"` (needs the `gh` CLI)

Installed copies will offer the update the next time they start.
