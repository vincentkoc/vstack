import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { gzipSync } from 'node:zlib';
import plugin from './index.js';

// OpenClaw serves flat JS/CSS assets. Compress the unchanged OCCT module into
// a lazy JS chunk, below the 4 MiB per-asset limit. No runtime URL resolution.
const occt = 'node_modules/occt-import-js/dist';
const ecad = 'node_modules/@formless63/viewer-ecad';
const wasm = gzipSync(await readFile(`${occt}/occt-import-js.wasm`), { level: 9 });
const { outputFiles } = await build({
  entryPoints: { index: 'src/control-ui.js', worker: 'src/worker.js' },
  outdir: 'dist', write: false, bundle: true, splitting: true,
  format: 'esm', platform: 'browser', target: 'es2022', minify: true,
  chunkNames: 'chunk-[hash]', legalComments: 'none',
  // Emscripten includes an inactive Node-only loader in the browser build.
  define: { process: 'undefined' },
  external: ['fs', 'path', 'crypto'],
  plugins: [{
    name: 'embedded-occt',
    setup(ctx) {
      ctx.onResolve({ filter: /^embedded-occt-wasm$/ }, () => ({ path: 'wasm', namespace: 'cad' }));
      ctx.onLoad({ filter: /.*/, namespace: 'cad' }, () => ({ contents: wasm, loader: 'base64' }));
    },
  }],
});
const assets = outputFiles.map(({ path, contents }) => ({ name: basename(path), contents }));
// The pinned viewer distribution omits upstream's remote stylesheet and
// provides a licensed Material Symbols subset. Load the font from bytes.
const { default: font } = await import(`./${ecad}/vendor/material-symbols.js`);
const viewer = await readFile(`${ecad}/vendor/kicanvas.js`, 'utf8');
const icons = `const icons = new FontFace('Material Symbols Outlined',Uint8Array.from(atob(${JSON.stringify(font.split(',')[1])}), c => c.charCodeAt(0)));document.fonts.add(icons);await icons.load();`;
assets.push({ name: 'kicanvas.js', contents: Buffer.from(`${viewer}\n${icons}\n`) });

// Same generation hash as OpenClaw's native plugin asset reader.
const hash = createHash('sha256');
let total = 0;
for (const { name, contents } of assets.sort((a, b) => a.name.localeCompare(b.name))) {
  if (contents.length > 4 * 1024 ** 2) throw new Error(`Oversized asset: ${name}`);
  total += contents.length;
  hash.update(`${name}\0${contents.length}\0`).update(contents);
}
if (assets.length > 128 || total > 8 * 1024 ** 2) throw new Error('Oversized browser build');
const output = `dist/control-ui/${hash.digest('hex')}`;
await rm('dist/control-ui', { recursive: true, force: true });
await mkdir(output, { recursive: true });
for (const { name, contents } of assets) await writeFile(`${output}/${name}`, contents);
await mkdir('dist/licenses', { recursive: true });
for (const [source, name] of [
  [`${occt}/license.occt-import-js.txt`, 'occt-import-js.txt'],
  [`${occt}/license.occt.txt`, 'occt.txt'],
  [`${ecad}/vendor/LICENSE.md`, 'kicanvas.md'],
  [`${ecad}/vendor/LICENSE-material-symbols.txt`, 'material-symbols.txt'],
  [`${ecad}/LICENSE`, 'viewer-ecad.txt'],
  ['node_modules/three/LICENSE', 'three.txt'],
]) await copyFile(source, `dist/licenses/${name}`);
const { id, name, description } = plugin;
const manifest = {
  id, name, description,
  activation: { onStartup: true },
  configSchema: { type: 'object', additionalProperties: false, properties: {} },
  uiCapabilities: ['page', 'navigation', 'inline'],
  controlUi: { entry: `${output}/index.js`, styles: [`${output}/index.css`] },
};
await writeFile('openclaw.plugin.json', JSON.stringify(manifest, null, 2) + '\n');
console.log(`${output}: ${assets.length} assets, ${total} bytes`);
