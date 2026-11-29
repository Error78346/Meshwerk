# Meshwerk

A fast 3D builder for Windows with a one-click **Open in Bambu Lab** button.

![icon](build/icon.png)

## Download

Grab `Meshwerk-Setup-x.y.z.exe` from the [latest release](https://github.com/Error78346/Meshwerk/releases/latest) and run it. Meshwerk checks for new releases on startup (and from **Help › Check for updates**) and can install them for you.

## Features

- Shapes: cube, cylinder, sphere, cone, torus, pyramid, tube, wedge, star, 3D text
- Open / add STL, OBJ, PLY and 3MF; save as 3MF; export STL, OBJ, 3MF
- Move, rotate, scale with gizmo or exact sizes in mm; drag objects on the plate
- Merge, subtract, intersect, split, simplify, repair, mirror, lay on face, arrange
- Per-object colors (saved into the 3MF)
- **Open in Bambu Lab** (Ctrl+P): writes `<name>_bambu.3mf` next to your file and opens it in Bambu Studio
- As many windows as you like (Ctrl+Shift+N, or just launch it again) - they share one process, so new windows open instantly
- Infinite build floor with your printer's bed outlined; middle-drag orbits at any time, right-drag pans
- Saves to `C:\Users\<you>\3D Objects` by default

### Why it's fast

- Renders only when something changes: no GPU use while idle
- BVH-accelerated picking and booleans; cached bounding boxes, so big meshes drag smoothly
- Uses every CPU core: a worker pool (one per core) runs booleans as a parallel tree (8 objects = 3 rounds), splits top and bottom at once, and simplifies, repairs, loads and saves one object per core
- BVHs are built on the workers too, so the UI thread never touches big meshes; the dedicated GPU is forced on for rendering

## Building

Requires Node.js and [Inno Setup](https://jrsoftware.org/isinfo.php) (6 or 7).

```powershell
npm install
npm start            # run from source
npm run installer    # out/Meshwerk-win32-x64/Meshwerk.exe + release/Meshwerk-Setup-<version>.exe
```

### Publishing an update

`npm run release -- "What changed"` (needs the `gh` CLI) bumps the version (patch by default, `--minor` / `--major` for bigger steps), builds the installer, commits, pushes and publishes the release.

Installed copies will offer the update the next time they start.
