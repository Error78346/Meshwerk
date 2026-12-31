# Meshwerk

![icon](build/icon.png)

A fast 3D builder for making and fixing things to print, with Bambu Studio built into the workflow. If you miss Microsoft 3D Builder, this is for you.

- [Download](#download)
- [What it does](#what-it-does)
- [Shortcuts](#shortcuts)
- [Building from source](#building-from-source)
- [License and credit](#license-and-credit)

## Download

Get `Meshwerk-Setup-x.y.z.exe` from the [latest release](https://github.com/Error78346/Meshwerk/releases/latest) and run it. Everything Meshwerk needs is inside the installer. It checks for new releases when it starts (and from **Help › Check for updates**) and can install them for you.

[Bambu Studio](https://bambulab.com/en/download/studio) is optional. It is needed for **Open in Bambu Studio**, slicing and printing. Without it, the button at the top is a Save button.

### macOS and Linux

macOS (`-mac-arm64.dmg` for Apple Silicon, `-mac-x64.dmg` for Intel) and Linux (`.AppImage`, `.deb`, `.tar.gz`) builds are added to the same release by GitHub Actions, usually a little after the Windows installer.

> [!WARNING]
> - **The macOS app is not signed or notarized by Apple**, so macOS will say it is from an unidentified developer (or "damaged"). Right-click Meshwerk in Applications › **Open** › **Open**. If it still refuses, run `xattr -dr com.apple.quarantine /Applications/Meshwerk.app` in Terminal.
> - **The macOS and Linux builds haven't been tested on real hardware.** If something is broken, please [open an issue](https://github.com/Error78346/Meshwerk/issues).
> - **Only the Windows version updates itself.** The others tell you about a new version and download it, and you install it.
> - **Linux AppImage:** make it executable first: `chmod +x Meshwerk-*.AppImage`

## What it does

### Projects and files
- Start screen with **New project**, **Open** and your recent projects
- Projects have names; save as `.msh`, which keeps everything editable: shape settings, drilled holes, inlays, materials, plates and the view
- A recovery copy of unsaved work: after a force-close or crash, Meshwerk offers to load it
- Open or add STL, OBJ, PLY, 3MF, GLB and glTF, including textures and colours; export STL, OBJ and 3MF
- Turn icons, images and SVGs into 3D
- As many windows as you like
- Projects save to `3D Objects/Meshwerk` by default
- **Import 3MF** on the start screen turns a 3MF into a new project there

### Making things
- Cube, cylinder, sphere, cone, torus, pyramid, tube, wedge, star and 3D text
- Editable boxes, with linked lids if you want them, and a library of hooks, loops, brackets, gears and more
- Exact sizes in mm, move / rotate / scale handles, snapping between objects
- Holes that keep their diameter when you resize the object
- Bottom inlays: flush text or shapes in a second colour
- Merge, subtract, intersect, split (at any angle), simplify, repair, mirror, lay on face, extrude down, arrange
- Group and ungroup
- Several build plates

### Sculpt, paint and measure
- **Sculpt:** pull, push, grab, smooth, inflate, flatten and pinch, with mirroring
- **Paint:** any colour per object, and materials (plastic, steel, iron, aluminium, copper, gold, wood, glass, rubber, stone, ice, foam) that change how it looks, weighs and behaves
- **Measure:** distance, the live gap between two objects, size, angle between faces, diameter, wall thickness, and volume with weight

### Physics
Walk around your design at your own size. Push things, mine them, place them again, and pick them up and throw them in the overhead view. Grouped or merged objects stay together; separate ones don't. **E** opens the inventory and **F5** changes the view. Leaving puts your design back unless you choose to keep the changes.

If the official Minecraft Launcher or Prism Launcher is installed, your character wears your skin. Only the skin picture is used; it is read on your computer and nothing is sent anywhere. Meshwerk is not affiliated with Mojang or Microsoft.

### Printing with Bambu
- **Open in Bambu Studio** writes `<name>_bambu.3mf` into `3D Objects/Meshwerk/bambu`, plates included, and opens it
- Opening a Bambu Studio project keeps its print settings
- **Slice** and **Print** tabs: slice with Bambu Studio's engine, then send to a printer on your network or hand off to Bambu Connect, and follow temperatures and progress

### Fast on big models
Renders only when something changes, uses every CPU core for booleans, repair, loading and saving, and uses the dedicated GPU.

## Shortcuts

| Keys | Action |
|---|---|
| Ctrl+N / Ctrl+Shift+N | New project / new window |
| Ctrl+O, Ctrl+I | Open, add a model to the scene |
| Ctrl+S / Ctrl+Shift+S | Save / save as |
| Ctrl+P | Open in Bambu Studio |
| Ctrl+Z / Ctrl+Y | Undo / redo |
| Ctrl+D, Ctrl+A, Delete | Duplicate, select all, delete |
| Ctrl+M | Merge |
| Ctrl+G / Ctrl+Shift+G | Group / ungroup |
| W, E, R | Move, rotate, scale |
| F, Home, End | Zoom to selection, home view, drop to plate |
| PgUp / PgDn | Lift up / down (Shift for 10 mm) |
| Middle-drag / right-drag | Orbit / pan |

**In Physics:** WASD to walk, Shift to run, Space to jump, click to push, hold to mine (first and third person) or to pick up and throw (overhead), right-click to place, R to reset, Esc to leave.

## Building from source

Needs Node.js, and [Inno Setup](https://jrsoftware.org/isinfo.php) 6 or 7 for the Windows installer.

```powershell
npm install
npm start            # run from source
npm run installer    # out/Meshwerk-win32-x64 + release/Meshwerk-Setup-<version>.exe
```

## License and credit

Meshwerk is licensed under the [Apache License 2.0](LICENSE). You're welcome to use it, change it and build on it, including commercially. If you share it or something made from its code, keep the license and the [NOTICE](NOTICE) file that credits the original author, and say what you changed.

The code was written with help from Claude, Anthropic's AI.

Meshwerk is built on [Electron](https://www.electronjs.org/), [three.js](https://threejs.org/), [three-mesh-bvh](https://github.com/gkjohnson/three-mesh-bvh), [three-bvh-csg](https://github.com/gkjohnson/three-bvh-csg), [Rapier](https://rapier.rs/), [fflate](https://github.com/101arrowz/fflate), [opentype.js](https://opentype.js.org/), [MQTT.js](https://github.com/mqttjs/MQTT.js) and [basic-ftp](https://github.com/patrickjuchli/basic-ftp), each under its own license.

Bambu Studio and Bambu Connect are Bambu Lab's. Meshwerk is not affiliated with Bambu Lab.
