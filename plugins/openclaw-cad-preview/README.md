# KiCad viewer for OpenClaw

Inline **Files** preview renderer for local KiCad boards (`.kicad_pcb`) and
schematics (`.kicad_sch`) in OpenClaw Control UI
(`host.ui.registerFilePreviewRenderer`). Pan, zoom, and inspect layers or
objects with KiCanvas. A board with a usable `Edge.Cuts` outline opens fitted
to that outline; **Fit board** restores it after panning or zooming. KiCanvas's
page control fits the sheet.

The file stays in the browser. No sidebar entry, project, paired device, other
plugin or remote service is required. The plugin registers no tools, backend
operations or configuration settings.

The `cad` renderer receives `mount(container, { name, bytes: Uint8Array, signal })`
and returns a synchronous disposer. Closing the view or aborting the signal
releases the frame and listeners. (Since 0.3.0, this plugin is inline-only and
does not add a standalone sidebar page.)

**Upgrading from 0.1.0:** the package, plugin ID `cad-preview`, renderer ID
`cad` and page URL are unchanged. Version 0.2.0 handles only KiCad. Update this
package before enabling the optional [3D viewer](../openclaw-3d-preview/) for STL,
triangulated OBJ, STEP/STP and GLB, so no extension is claimed twice.

## Supported files

Modern UTF-8 S-expression `.kicad_pcb` and `.kicad_sch` documents, one file
at a time. No legacy `.brd`/`.sch`, project lookup, sibling sheets, linked
models or external libraries. Use embedded schematic symbols. Limit: 8 MiB,
nesting 96, 350,000 lists. Input goes to a text node, not HTML or a source URL.

This is a visual preview, not engineering validation. KiCanvas uses a separate
same-origin document with resource restrictions and no URL sources. It runs
on the UI thread; its 20-second load watchdog is not a CPU limit. Like all
native UI plugins, it is trusted browser code, not a security sandbox for
adversarial documents.

## Install

```sh
openclaw plugins install clawhub:@vincentkoc/openclaw-cad-preview
# or from npm:
openclaw plugins install npm:@vincentkoc/openclaw-cad-preview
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
an isolated context, serves only built assets, checks pixels and interaction,
and saves screenshots to `.scratch/screenshots/` or `PREVIEW_SHOTS`.

`npm pack` rebuilds the manifest and content-addressed `dist/control-ui/`
assets. Install the `.tgz` via OpenClaw's normal plugin trust review, not
the unbuilt checkout. Use a trusted HTTPS or loopback Control UI with native
custom plugin UI enabled. There is no runtime CDN or external renderer.

## Credits and redistribution

The plugin is MIT. [KiCanvas](https://github.com/theacodes/kicanvas) (MIT,
upstream `b031159`) is distributed by
[viewer-ecad](https://www.npmjs.com/package/@formless63/viewer-ecad) with
remote font injection removed and a local Material Symbols subset (Apache-2.0).
Only its vendored viewer and font are bundled, not the React UI. Bundled
notices are included under `dist/licenses/`.
