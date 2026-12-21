# G-code engraving simulator

A browser simulator for engraving G-code on flat stock. It reads a program, plays the
toolpath in a 3D view and carves the material as the tool moves.

No build step and no dependencies: plain HTML, CSS and JavaScript with WebGL 2.

## Run it

The page fetches the sample file, so serve the folder rather than opening `index.html` directly:

```sh
cd g-code-simulator
python3 -m http.server 8137
# then open http://localhost:8137
```

Opened straight from disk it still works, but the sample will not load; use **Open G-code…**
or drop a file on the page.

## What it does

- Material removal on a flat plate whose top is at Z0 (changeable under Setup → Surface Z).
- V-bit, flat end mill and ball nose tools. Fusion-style header comments such as
  `(T9 D=2. CR=0. TAPER=30deg ...)` set the tool automatically.
- Program check: rapids below the surface, lowest sideways rapid, deepest cut, cutting with
  the spindle stopped, travel and run time.
- Run, pause, step by move, scrub, jump to an operation or click any line in the listing.
- Display options: material, toolpath lines, see-through tool, colour by depth.

Keys: Space run/pause · ←/→ step · Home/End · `[` `]` speed · 1 2 3 0 views.

## Supported G-code

G0, G1, G2/G3 (XY plane, IJ or R), G4, G20/G21, G90/G91, M3/M4/M5, M2/M30, F, S, T.
G53 moves and G28/G30 are drawn as a retract to the highest Z in the program, because machine
offsets are not known. Work offsets (G54 to G59) and tool length offsets (G43) are taken as
already set. Canned cycles and cutter compensation are not simulated; the Program check lists
anything that was skipped.

## Files

| File | Purpose |
| --- | --- |
| `index.html`, `style.css` | Page and styling |
| `src/parser.js` | G-code text → list of straight moves, timing and checks (also runs in Node) |
| `src/sim.js` | Height-map material removal with checkpoints for scrubbing (also runs in Node) |
| `src/view.js` | WebGL 2 drawing: stock, toolpath lines, tool |
| `src/app.js` | Controls, clock, readouts, G-code listing |
| `sample-g-code-lettering.txt` | Sample loaded at start: the lettering "G-Code", V-carved |
| `sample-gcode.txt` | Second sample, `pbfinal_rapids_0p6mm.nc`: mirrored lettering, cut with the same tool, feeds and depth |
| `test/smoke.js` | `node test/smoke.js` parses and cuts `sample-gcode.txt`, checks the lettering sample and prints the key figures |

## Limits

- One tool shape for the whole program.
- The stock is a height map, so undercuts cannot be shown, and features narrower than one
  cell (about 0.025 mm on the sample at Standard detail) are not resolved.
- Run time uses programmed feeds and an assumed rapid rate, with no acceleration.

## License

Apache License 2.0. See [LICENSE](LICENSE).
