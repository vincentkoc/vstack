# 3D viewer for OpenClaw

Inline **Files** preview renderer for local 3D models in OpenClaw Control UI
(`host.ui.registerFilePreviewRenderer`). Open any `.stl`, `.obj`, `.step`,
`.stp` or `.glb` file in **Files** to inspect it directly in the browser — no
sidebar entry, project, paired device, server-side renderer, other plugin or
remote service is required. No tools or configuration settings are registered.

The `model` renderer receives `mount(container, { name, bytes: Uint8Array, signal })`
and returns a synchronous disposer. The host owns the filename and file bytes.
Closing the view or aborting its signal releases the worker, WebGL resources
and listeners. (Since 0.3.0, this plugin is inline-only and does not add a
standalone sidebar page.)

Upgrading from the combined CAD preview? Update `@vincentkoc/openclaw-cad-preview`
to 0.2.0 or later **before** enabling this plugin, or disable the old combined
plugin. The separate [KiCad viewer](../openclaw-cad-preview/) is optional.

## Inspect a part

- Select **3D**, **Front**, **Side** or **Top** for an orthographic view.
  CAD formats use Z-up; GLB uses Y-up. **Fit** centers the current view.
- Drag or swipe to orbit. Right-drag or move two fingers to pan. Scroll,
  pinch or use **−** and **+** to zoom. **Wireframe** shows triangle edges.
- With the canvas focused, use the arrow keys to orbit, `+` and `-` to zoom,
  `Home` to fit and `w` for wireframe.
- The footer shows the axis-aligned extents of the referenced geometry in
  model coordinates, not a measurement between selected points. Dimensions
  use six significant digits. STL and OBJ do not specify a physical scale.

## Supported files

- **STL**: binary or conventional ASCII triangle facets. No colors or textures.
- **OBJ**: triangulated faces with absolute or relative position indices.
  UVs, normals and material references are ignored. Triangulate quads or
  polygons before opening. No material or texture files are fetched.
- **STEP / STP**: ISO-10303-21 tessellated by OCCT in millimeters, preserving
  mesh/face colors and smooth normals when present. Requires WebAssembly in a
  module worker and `DecompressionStream('gzip')`. No feature history, assembly
  tree or external reference resolution.
- **GLB**: glTF 2.0 geometry in meters with one embedded BIN chunk, float32
  positions, optional unsigned triangle indices, vertex `NORMAL`s, `COLOR_0`
  vertex colors, and inline PBR material factors (`baseColorFactor`,
  `metallicFactor`, `roughnessFactor`, `emissiveFactor`, `alphaMode`). The
  active scene's static transforms are applied. No external URI sources,
  textures, compressed geometry, sparse accessors, required extensions,
  animation, skinning or morph targets. Limit: 2 MiB JSON, 4,096 nodes, 64
  levels.

This is a preview, not engineering validation. Requires WebGL 2. Limits: 24 MiB
input, 2,048 meshes, 500,000 triangles and 1.5 million positions. The geometry
worker receives a copy and is terminated after 30 seconds. Embedded complexity
can exceed browser memory before post-parse limits are reached.

## Install

```sh
openclaw plugins install clawhub:@vincentkoc/openclaw-3d-preview
# or from npm:
openclaw plugins install npm:@vincentkoc/openclaw-3d-preview
```

You can also install a release `.tgz` from [vstack releases](https://github.com/vincentkoc/vstack/releases).

## Build and package

Use Node.js 22+ and npm from this directory:

```sh
npm ci --ignore-scripts
npm run build
npm test
npm run test:browser
npm pack
```

Use a Playwright Chromium binary (`npx playwright install chromium`, or set
`CAD_CHROMIUM` to a compatible executable). The test intercepts requests in
an isolated context, serves only built assets, checks geometry and interaction,
and saves screenshots to `.scratch/screenshots/` or `PREVIEW_SHOTS`. The STEP
cube is from OCCT's pinned test files; the gear is generated locally.

`npm pack` rebuilds the manifest and content-addressed `dist/control-ui/`
assets. Install the `.tgz` via OpenClaw's normal plugin trust review, not
the unbuilt checkout. Use a trusted HTTPS or loopback Control UI with native
custom plugin UI enabled. Lazy chunks and the module worker are same-origin;
there is no runtime CDN. The OCCT binary is compressed inside a JS chunk to
fit the host's 4 MiB asset / 8 MiB build limits.

## Credits and redistribution

The plugin is MIT. Geometry checks and interaction design draw on Vincent's
OpenClaw drafts [#222983](https://github.com/openclaw/openclaw/pull/222983),
[#223309](https://github.com/openclaw/openclaw/pull/223309) and
[#223331](https://github.com/openclaw/openclaw/pull/223331); see
[LICENSE.openclaw](LICENSE.openclaw). Bundled notices are in `dist/licenses/`.

- [Three.js](https://github.com/mrdoob/three.js) (MIT), including OrbitControls.
- [occt-import-js](https://github.com/kovacsv/occt-import-js) and
  [Open CASCADE Technology](https://dev.opencascade.org/) (LGPL-2.1; OCCT
  exception where applicable). The Wasm binary is embedded unchanged. To use a
  rebuilt library, replace the JS/Wasm pair in `node_modules/occt-import-js/dist`
  and rebuild. Preserve the licenses and corresponding source obligations when
  redistributing the package.
