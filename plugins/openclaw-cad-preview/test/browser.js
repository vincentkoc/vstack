import assert from 'node:assert/strict';
import { mkdir, readFile, readdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import { board, schematic, glb, step, stl } from './fixtures.js';

const manifest = JSON.parse(await readFile('openclaw.plugin.json', 'utf8'));
const folder = dirname(manifest.controlUi.entry);
const files = new Map();
for (const file of await readdir(folder)) files.set(`/assets/${file}`, await readFile(`${folder}/${file}`));
const errors = [], unexpected = [];
const origin = 'http://127.0.0.1:18789';
const output = '.scratch/screenshots';
await mkdir(output, { recursive: true });
const browser = await chromium.launch({
  executablePath: process.env.CAD_CHROMIUM,
  args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--disable-background-networking'],
});
try {
  const context = await browser.newContext({ viewport: { width: 1000, height: 780 }, serviceWorkers: 'block' });
  // No server or host credentials. Respond only to exact local build assets.
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.href === `${origin}/`) return route.fulfill({
      contentType: 'text/html',
      headers: { 'Content-Security-Policy': "default-src 'self'; base-uri 'none'; object-src 'none'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'none'" },
      body: `<!doctype html><link rel="stylesheet" href="/assets/index.css"><style>body{font:16px sans-serif;background:#17202b;color:white}</style><main></main>`,
    });
    if (url.origin !== origin || !files.has(url.pathname) || url.search) {
      unexpected.push(url.href);
      return route.abort();
    }
    return route.fulfill({ contentType: url.pathname.endsWith('.css') ? 'text/css' : 'text/javascript', body: files.get(url.pathname) });
  });
  const page = await context.newPage();
  page.setDefaultTimeout(12_000);
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', msg => { if (msg.type() === 'error') console.error(msg.text().slice(0, 240)); });
  await page.goto(`${origin}/`);
  await page.evaluate(async () => {
    const plugin = (await import('/assets/index.js')).default;
    const life = new AbortController();
    const ui = {
      registerPage(def) { window.cadPage = def; return () => delete window.cadPage; },
      registerNavigation(def) { window.nav = def; return () => delete window.nav; },
    };
    window.deactivate = plugin.activate({ signal: life.signal, ui });
    window.plugin = plugin;
    window.ui = ui;
    window.pageHandle = cadPage.mount(document.querySelector('main'), { signal: life.signal });
  });
  const stage = page.locator('.cad-stage');
  async function choose(name, bytes) {
    await page.locator('input').setInputFiles({ name, mimeType: 'application/octet-stream', buffer: Buffer.from(bytes) });
    await page.waitForFunction(() => document.querySelector('[role=alert]') || document.querySelector('[role=status]')?.textContent.includes('Scroll'), null, { timeout: 33_000 });
    const alert = page.locator('[role=alert]');
    if (await alert.count()) throw new Error(`${name}: ${await alert.innerText()}`);
  }
  for (const [name, bytes] of [['part.stl', stl], ['part.glb', glb()], ['cube.step', step], ['cube.stp', step], ['layout.kicad_pcb', board], ['sheet.kicad_sch', schematic]]) {
    await choose(name, bytes);
    const kicad = name.includes('kicad');
    if (kicad) await page.frameLocator('iframe').locator('canvas').first().waitFor({ state: 'visible' });
    else await page.locator('canvas').waitFor({ state: 'visible' });
    // Wait for a visible foreground, not just a mounted canvas.
    let first, pixels = 0;
    for (let attempt = 0; attempt < 8; attempt++) {
      first = PNG.sync.read(await stage.screenshot({ path: `${output}/${name}.png` }));
      pixels = 0;
      for (let y = 50; y < first.height - 50; y++) for (let x = 120; x < first.width - 120; x++) {
        const offset = 4 * (x + first.width * y);
        const [r, g, b] = first.data.subarray(offset, offset + 3);
        if (Math.max(r, g, b) - Math.min(r, g, b) > 40) pixels++;
      }
      if (pixels > 200) break;
    }
    assert.ok(pixels > 200, `${name} missing geometry (${pixels} colored pixels)`);
    const box = await stage.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    if (kicad) await page.mouse.wheel(0, -200);
    else {
      await page.mouse.down();
      await page.mouse.move(box.x + box.width * 0.65, box.y + box.height * 0.6, { steps: 5 });
      await page.mouse.up();
    }
    let changed = 0;
    for (let attempt = 0; attempt < 8 && changed < 150; attempt++) {
      const after = PNG.sync.read(await stage.screenshot());
      changed = 0;
      for (let j = 0; j < first.data.length; j += 4) if (Math.abs(after.data[j] - first.data[j]) > 15) changed++;
    }
    assert.ok(changed >= 150, `${name} did not respond to interaction`);
    if (!kicad) {
      await page.getByText('Wireframe').click();
      assert.equal(await page.getByText('Wireframe').getAttribute('aria-pressed'), 'true');
      await page.getByText('Fit').click();
    }
    await page.screenshot({ path: `${output}/${name}-ui.png` });
    console.log(name, pixels, 'colored pixels;', changed, 'changed');
  }
  const unsafe = glb(data => data.images = [{ uri: 'https://invalid.example/image.png' }]);
  await assert.rejects(choose('remote.glb', unsafe), /Invalid, unsupported/);
  await assert.rejects(choose('truncated.kicad_pcb', board.slice(0, -1)), /Invalid, truncated/);
  assert.ok(await page.evaluate(() => {
    pageHandle.dispose();
    deactivate();
    if (window.cadPage || window.nav) return false;
    const life = new AbortController(), file = new AbortController();
    const off = plugin.activate({ signal: life.signal, ui: { ...ui, registerFilePreviewRenderer(def) {
      window.renderer = def;
      return () => delete window.renderer;
    } } });
    if (renderer.id !== 'cad' || renderer.extensions.length !== 6) return false;
    const main = document.querySelector('main');
    const bytes = new Uint8Array(100);
    const dispose = renderer.mount(main, { name: '<img src=x>.stl', bytes, signal: file.signal });
    if (typeof dispose !== 'function' || main.querySelector('img') || !main.querySelector('strong')) return false;
    file.abort();
    dispose();
    life.abort();
    off();
    return bytes.length === 100 && !main.childNodes.length && !window.renderer && !window.nav && !window.cadPage;
  }));
  assert.deepEqual(errors, []);
  assert.deepEqual(unexpected, []);
  console.log('No unexpected requests or page errors; optional renderer, abort and disposal passed.');
} finally {
  await browser.close();
}
