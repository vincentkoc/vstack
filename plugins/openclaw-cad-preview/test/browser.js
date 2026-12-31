import assert from 'node:assert/strict';
import { mkdir, readFile, readdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import { board, schematic } from './fixtures.js';

const manifest = JSON.parse(await readFile('openclaw.plugin.json', 'utf8'));
assert.deepEqual(manifest.uiCapabilities, ['inline']);
const folder = dirname(manifest.controlUi.entry);
const files = new Map();
for (const file of await readdir(folder)) files.set(`/assets/${file}`, await readFile(`${folder}/${file}`));
const errors = [], unexpected = [];
const origin = 'http://127.0.0.1:18789';
const output = process.env.PREVIEW_SHOTS || '.scratch/screenshots';
await mkdir(output, { recursive: true });
const browser = await chromium.launch({
  executablePath: process.env.CAD_CHROMIUM,
  args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--disable-background-networking'],
});
try {
  const context = await browser.newContext({ viewport: { width: 1000, height: 780 }, hasTouch: true, serviceWorkers: 'block' });
  let blockIframeKicanvas = false;
  // No server or host credentials. Respond only to exact local build assets.
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.href === `${origin}/`) return route.fulfill({
      contentType: 'text/html',
      headers: { 'Content-Security-Policy': "default-src 'self'; base-uri 'none'; object-src 'none'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'none'" },
      body: `<!doctype html><link rel="stylesheet" href="/assets/index.css"><style>body{margin:0;font:16px sans-serif;background:var(--bg);color:var(--text)}main{height:100dvh}
      :root{--bg:#f6f8fc;--panel:#fff;--text:#142b45;--muted:#48647f;--border:#d5deea}
      :root.dark{color-scheme:dark;--bg:#11151a;--panel:#1c222b;--text:#e0edfa;--muted:#aabece;--border:#384454}</style><main></main>`,
    });
    if (url.origin !== origin || !files.has(url.pathname) || url.search) {
      unexpected.push(url.href);
      return route.abort();
    }
    if (blockIframeKicanvas && url.pathname === '/assets/kicanvas.js' && route.request().frame() !== page.mainFrame()) {
      return route.fulfill({ status: 401, contentType: 'text/plain', body: 'Unauthorized' });
    }
    return route.fulfill({ contentType: url.pathname.endsWith('.css') ? 'text/css' : 'text/javascript', body: files.get(url.pathname) });
  });
  const page = await context.newPage();
  page.setDefaultTimeout(12_000);
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', msg => { if (msg.type() === 'error') console.error(msg.text().slice(0, 240)); });
  await page.goto(`${origin}/`);
  const registration = await page.evaluate(async () => {
    const plugin = (await import('/assets/index.js')).default;
    const life = new AbortController();
    const unexpectedRegs = [];
    const ui = {
      registerPage(def) { unexpectedRegs.push({ kind: 'page', id: def?.id }); return () => {}; },
      registerNavigation(def) { unexpectedRegs.push({ kind: 'navigation', id: def?.id }); return () => {}; },
      registerFilePreviewRenderer(def) { window.renderer = def; return () => delete window.renderer; },
    };
    window.deactivate = () => { life.abort(); off(); };
    const off = plugin.activate({ signal: life.signal, ui });
    window.plugin = plugin;
    return {
      unexpectedRegs,
      id: window.renderer?.id,
      extensions: window.renderer?.extensions,
    };
  });
  assert.deepEqual(registration.unexpectedRegs, [], 'KiCad viewer must not register a sidebar page or navigation item');
  assert.equal(registration.id, 'cad');
  assert.equal(registration.extensions.join(','), 'kicad_pcb,kicad_sch');

  const stage = page.locator('.oc-cad-stage');
  async function choose(name, bytes, hosted = false) {
    const encoded = Buffer.from(bytes).toString('base64');
    await page.evaluate(({ name, encoded, hosted }) => {
      window.closeCurrent?.();
      const main = document.querySelector('main');
      const raw = atob(encoded);
      const arr = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
      const file = new AbortController();
      window.previewReports = [];
      const dispose = window.renderer.mount(main, {
        name, bytes: arr, signal: file.signal,
        reportError: hosted ? (error) => {
          window.previewReports.push([error instanceof Error, error.message, file.signal.aborted]);
          file.abort();
        } : undefined,
      });
      window.closeCurrent = () => {
        window.closeCurrent = null;
        file.abort();
        dispose();
      };
    }, { name, encoded, hosted });
    if (hosted) return;
    await page.waitForFunction(() => document.querySelector('[role=alert]') || document.querySelector('[role=status]')?.textContent.includes('Scroll'), null, { timeout: 33_000 });
    const alert = page.locator('[role=alert]');
    if (await alert.count()) throw new Error(`${name}: ${await alert.innerText()}`);
  }
  for (const [name, bytes] of [['layout.kicad_pcb', board], ['sheet.kicad_sch', schematic]]) {
    await choose(name, bytes);
    await page.frameLocator('iframe').locator('canvas').first().waitFor({ state: 'visible' });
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
    await page.mouse.wheel(0, -200);
    let changed = 0;
    for (let attempt = 0; attempt < 8 && changed < 150; attempt++) {
      const after = PNG.sync.read(await stage.screenshot());
      changed = 0;
      for (let j = 0; j < first.data.length; j += 4) if (Math.abs(after.data[j] - first.data[j]) > 15) changed++;
    }
    assert.ok(changed >= 150, `${name} did not respond to interaction`);
    if (name.endsWith('pcb')) {
      await page.getByRole('button', { name: 'Fit board' }).click();
      await page.mouse.move(2, 2);
    }
    await page.screenshot({ path: `${output}/${name}-ui.png` });
    console.log(name, pixels, 'colored pixels;', changed, 'changed');
  }
  await page.setViewportSize({ width: 375, height: 700 });
  await choose('layout.kicad_pcb', board);
  await page.frameLocator('iframe').locator('canvas').first().waitFor({ state: 'visible' });
  const frame = await page.locator('iframe').boundingBox();
  assert.ok(frame.width >= 340 && frame.height > 550, 'narrow KiCad frame must fill the remaining height');
  await page.screenshot({ path: `${output}/board-narrow-light.png` });
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  await page.screenshot({ path: `${output}/board-narrow-dark.png` });
  // Verify automatic same-document fallback when a browser blocks srcdoc subresource cookies.
  blockIframeKicanvas = true;
  await choose('fallback.kicad_pcb', board, true);
  await page.locator('kicanvas-embed').waitFor({ state: 'visible' });
  await page.getByRole('button', { name: 'Fit board' }).waitFor({ state: 'visible' });
  assert.deepEqual(await page.evaluate(() => window.previewReports), [], 'recovered iframe load is not fatal');
  blockIframeKicanvas = false;
  await assert.rejects(choose('truncated.kicad_pcb', board.slice(0, -1)), /Invalid, truncated/);
  await choose('truncated.kicad_pcb', board.slice(0, -1), true);
  const reports = await page.evaluate(() => window.previewReports);
  assert.equal(reports.length, 1);
  assert.equal(reports[0][0], true);
  assert.match(reports[0][1], /Invalid, truncated/);
  assert.equal(reports[0][2], false);
  assert.equal(await page.locator('main > *').count(), 0, 'host abort removes the failed preview');
  assert.ok(await page.evaluate(() => {
    window.closeCurrent?.();
    const main = document.querySelector('main');
    if (main.childNodes.length) return false;
    const file = new AbortController();
    const bytes = new Uint8Array(100);
    const dispose = window.renderer.mount(main, { name: '<img src=x>.kicad_pcb', bytes, signal: file.signal });
    if (typeof dispose !== 'function' || main.querySelector('img') || main.querySelector('header') || !main.querySelector('.oc-cad-preview')) return false;
    file.abort();
    dispose();
    return bytes.length === 100 && main.childNodes.length === 0;
  }));
  await page.evaluate(({ name, encoded }) => {
    const main = document.querySelector('main');
    const raw = atob(encoded);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    const file = new AbortController();
    const dispose = window.renderer.mount(main, { name, bytes, signal: file.signal });
    window.closeFile = () => {
      file.abort();
      dispose();
      window.deactivate();
      let roundtrip = '';
      for (let i = 0; i < bytes.length; i++) roundtrip += String.fromCharCode(bytes[i]);
      return !main.childNodes.length && !window.renderer && btoa(roundtrip) === encoded;
    };
  }, { name: 'layout.kicad_pcb', encoded: Buffer.from(board).toString('base64') });
  await page.locator('[role=status] button').waitFor({ state: 'visible' });
  assert.equal(await page.locator('main input, main header').count(), 0);
  assert.equal(await page.getByText('layout.kicad_pcb').count(), 0);
  await page.screenshot({ path: `${output}/board-files-narrow.png` });
  assert.ok(await page.evaluate(() => window.closeFile()));
  assert.deepEqual(errors, []);
  assert.deepEqual(unexpected, []);
  console.log('No unexpected requests or page errors; inline-only renderer, abort and disposal passed.');
} finally {
  await browser.close();
}
