# CAD preview for OpenClaw

View a board, schematic, or mechanical model in the browser. **CAD preview** in
Control UI navigation opens a local file picker. It does not upload the file,
open a gateway filesystem path, or require another service. The plugin registers
no tools, backend operations, or configuration settings.

On hosts with `host.ui.registerFilePreviewRenderer`, the same viewer also
registers as `cad` for `kicad_pcb`, `kicad_sch`, `step`, `stp`, `stl`, and `glb`.
The host supplies `mount(container, { name, bytes: Uint8Array, signal })` and gets
a synchronous disposer. Aborting the signal or disposing the view releases its
frame, worker, listeners, observers, and WebGL resources. Hosts without that
optional API get the standalone page only (`/plugin?plugin=cad-preview&id=open`
under the Control UI base URL).

## Build and package

Use Node.js 22+ and npm from this directory:

```sh
npm ci --ignore-scripts
npm run build
npm test
npm run test:browser
npm pack
```

The browser test needs a Playwright Chromium binary (`npx playwright install
chromium`, or set `CAD_CHROMIUM` to an existing compatible executable). It
intercepts requests in an isolated browser context, serves only built assets,
checks pixels and interaction for all extensions, and saves screenshots in
`.scratch/screenshots/`. The STEP cube is from the pinned OCCT package's tests.

`npm pack` runs the build, generates `openclaw.plugin.json`, and includes the
prebuilt, content-addressed `dist/control-ui/` assets. Use the resulting `.tgz`
with the normal OpenClaw plugin installation and trust review process; the
unbuilt checkout is not an installable plugin. Use a trusted HTTPS or loopback
Control UI with native custom plugin UI enabled. There is no CDN or external
renderer at runtime. The gateway serves the plugin's JS/CSS, including lazy
chunks and a same-origin module worker. The STEP importer is compressed inside
a JS chunk to fit the host's 4 MiB asset / 8 MiB build limits.

## What the preview shows

- **KiCad**: modern UTF-8 S-expression `.kicad_pcb` and `.kicad_sch` documents,
  one file at a time. Pan, zoom, and inspect layers or objects with KiCanvas.
  No legacy `.brd`/`.sch`, project lookup, sibling sheets, linked models, or
  external libraries. Use embedded schematic symbols. Limit: 8 MiB, nesting 96,
  350,000 lists. Input goes to a text node, not HTML or a source URL.
- **STEP / STP**: ISO-10303-21 files tessellated by Open Cascade in a worker.
  Requires WebAssembly in the worker and browser `DecompressionStream('gzip')`.
  No feature history, assembly tree, or external reference resolution.
- **STL**: binary or conventional lower-case `solid` ASCII triangle meshes.
  Unitless. No material or color import.
- **GLB**: GLB 2.0 with one embedded BIN chunk, scene nodes with static transforms,
  float32 positions and optional unsigned triangle indices. No external URIs,
  compressed geometry, sparse accessors, or required extensions. Only the active
  scene's base geometry is shown; textures, materials, animation, skinning and
  morph targets are not rendered. JSON chunk limit: 2 MiB; up to 4,096 nodes
  and 64 levels.
- **3D controls**: drag to orbit, right-drag to pan, scroll to zoom, or use Fit
  and Wireframe. Requires WebGL 2. Up to 24 MiB input, 2,048 meshes, 500,000
  triangles and 1.5 million positions. The geometry worker is terminated after
  30 seconds. It receives a copy of the selected bytes.

These are visual previews, not engineering validation. Embedded complexity can
exceed browser memory before a post-parse limit is reached. KiCanvas uses a
separate same-origin document for each drawing, with resource restrictions and
no URL sources. It still runs on the UI thread. Its 20-second load watchdog is
not a CPU limit. Like all native UI plugins, this is trusted browser code, not a
security sandbox for adversarial documents.

## Renderers and redistribution

Runtime libraries are build-time dependencies pinned by `package-lock.json`:

- [Three.js](https://github.com/mrdoob/three.js) (MIT), including `STLLoader`
  and `OrbitControls`. GLB geometry is read directly without resource loaders.
- [KiCanvas](https://github.com/theacodes/kicanvas) (MIT, upstream `b031159`),
  distributed by [viewer-ecad](https://www.npmjs.com/package/@formless63/viewer-ecad)
  with remote font injection removed and a local Material Symbols subset
  (Apache-2.0). Only its vendored viewer and font are bundled, not the React UI.
- [occt-import-js](https://github.com/kovacsv/occt-import-js) and
  [Open CASCADE Technology](https://dev.opencascade.org/) (LGPL-2.1; OCCT
  exception where applicable). The Wasm binary is embedded unchanged. To use a
  rebuilt library, replace the JS/Wasm pair in `node_modules/occt-import-js/dist`
  and rebuild. Preserve the licenses and corresponding source obligations when
  redistributing the package.

The plugin code is MIT. Bundled notices are included under `dist/licenses/`.
