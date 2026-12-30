# Meshwerk

A fast 3D builder for Windows with integration with Bambu Studio.

![icon](build/icon.png)

## Download

Grab `Meshwerk-Setup-x.y.z.exe` from the [latest release](https://github.com/Error78346/Meshwerk/releases/latest) and run it. Meshwerk checks for new releases on startup (and from **Help › Check for updates**) and can install them for you.

### macOS and Linux

macOS (`Meshwerk-x.y.z-mac-arm64.dmg` for Apple Silicon, `Meshwerk-x.y.z-mac-x64.dmg` for Intel) and Linux (`.AppImage`, `.deb`, `.tar.gz`) builds are on the same release page. They are built automatically with **GitHub Actions** on GitHub's macOS and Linux runners, not on my own machines.

> [!WARNING]
> - **The macOS app is not signed or notarized by Apple.** I don't have access to a Mac to do the signing, so macOS will warn that the app is from an unidentified developer (or say it's "damaged"). To open it anyway: right-click Meshwerk in Applications → **Open** → **Open**. If macOS still refuses, run this in Terminal:
>   `xattr -dr com.apple.quarantine /Applications/Meshwerk.app`
> - **The macOS and Linux builds haven't been tested on real hardware.** If something is broken, please [open an issue](https://github.com/Error78346/Meshwerk/issues).
> - **Only the Windows version updates itself.** On macOS and Linux, Meshwerk tells you when a new version is out and downloads it, but you install it yourself.
> - **Linux AppImage:** make it executable before running it: `chmod +x Meshwerk-*.AppImage`

## Features

- Shapes: cube, cylinder, sphere, cone, torus, pyramid, tube, wedge, star, 3D text
- Open / add STL, OBJ, PLY and 3MF; save as 3MF; export STL, OBJ, 3MF
- Move, rotate, scale with gizmo or exact sizes in mm; drag objects on the plate
- Merge, subtract, intersect, split, simplify, repair, mirror, lay on face, arrange
- Per-object colors (saved into the 3MF)
- **Sculpt** tab: pull, push, grab, smooth, inflate, flatten and pinch, with mirroring
- Materials (steel, wood, glass, rubber and more) that change how objects look, weigh and behave
- Group / Ungroup (Ctrl+G, Ctrl+Shift+G)
- **Physics** tab: walk around your design, push, mine, place, pick up and throw things (E inventory, F5 view). Grouped or merged objects stay together. If the official Minecraft Launcher or Prism Launcher is installed, your character wears your skin: only the skin picture is read, on your PC, and nothing is sent anywhere. Not affiliated with Mojang or Microsoft
- Without Bambu Studio installed, the top button is a Save button
- **Open in Bambu Studio** (Ctrl+P): writes `<name>_bambu.3mf` next to your file and opens it in Bambu Studio
- As many windows as you like (Ctrl+Shift+N, or just launch it again) - they share one process, so new windows open instantly
- Infinite build floor with your printer's bed outlined; middle-drag orbits at any time, right-drag pans
- Saves to `C:\Users\<you>\3D Objects` by default
- Start screen with your recent projects; projects have names, saved inside the .msh
- Recovery copy of unsaved work: if Meshwerk is force-closed or crashes, it offers to load it next time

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
