import assert from 'node:assert/strict';
import { mkdir, readFile, readdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import { gear, glb, obj, step, stl } from './fixtures.js';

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
  assert.deepEqual(registration.unexpectedRegs, [], '3D viewer must not register a sidebar page or navigation item');
  assert.equal(registration.id, 'model');
  assert.equal(registration.extensions.join(','), 'obj,step,stp,stl,glb');

  const stage = page.locator('.oc-model-stage');
  async function choose(name, bytes) {
    const encoded = Buffer.from(bytes).toString('base64');
    await page.evaluate(({ name, encoded }) => {
      window.closeCurrent?.();
      const main = document.querySelector('main');
      const raw = atob(encoded);
      const arr = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
      const file = new AbortController();
      const dispose = window.renderer.mount(main, { name, bytes: arr, signal: file.signal });
      window.closeCurrent = () => {
        window.closeCurrent = null;
        file.abort();
        dispose();
      };
    }, { name, encoded });
    await page.waitForFunction(() => document.querySelector('[role=alert]') || document.querySelector('[role=status]')?.querySelector('strong'), null, { timeout: 33_000 });
    const alert = page.locator('[role=alert]');
    if (await alert.count()) throw new Error(`${name}: ${await alert.innerText()}`);
  }
  // Verify multi-material GLB preserves distinct PBR colors (not monochrome blue).
  const multiColorGlb = glb(data => {
    data.materials = [
      { pbrMetallicRoughness: { baseColorFactor: [0.85, 0.05, 0.05, 1], metallicFactor: 0, roughnessFactor: 0.5 } },
      { pbrMetallicRoughness: { baseColorFactor: [0.05, 0.75, 0.1, 1], metallicFactor: 0, roughnessFactor: 0.5 } },
    ];
    data.meshes[0].primitives[0].material = 0;
    data.meshes.push({ primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 1 }] });
    data.nodes.push({ mesh: 1, translation: [-2, 0, 0] });
    data.scenes[0].nodes = [0, 1];
  });
  await choose('multicolor.glb', multiColorGlb);
  await page.locator('canvas').waitFor({ state: 'visible' });
  let redPx = 0, greenPx = 0;
  for (let attempt = 0; attempt < 8; attempt++) {
    const shot = PNG.sync.read(await stage.screenshot({ path: `${output}/multicolor.glb.png` }));
    redPx = 0; greenPx = 0;
    for (let y = 50; y < shot.height - 50; y++) for (let x = 80; x < shot.width - 80; x++) {
      const o = 4 * (x + shot.width * y);
      const [r, g, b] = shot.data.subarray(o, o + 3);
      if (r - Math.max(g, b) > 35) redPx++;
      if (g - Math.max(r, b) > 35) greenPx++;
    }
    if (redPx > 100 && greenPx > 100) break;
  }
  assert.ok(redPx > 100 && greenPx > 100, `multicolor.glb must preserve distinct PBR colors (red=${redPx}, green=${greenPx})`);
  await page.getByText('Wireframe').click();
  assert.equal(await page.getByText('Wireframe').getAttribute('aria-pressed'), 'true');
  await page.getByText('Wireframe').click();

  for (const [name, bytes] of [['part.stl', stl], ['part.obj', `mtllib https://invalid.example/material.mtl\n${obj}`], ['part.glb', glb()], ['cube.step', step], ['cube.stp', step], ['gear.stl', gear()]]) {
    await choose(name, bytes);
    await page.locator('canvas').waitFor({ state: 'visible' });
    const size = await page.locator('[role=status] strong').innerText();
    if (name.endsWith('.glb')) assert.equal(size, 'X 2 × Y 1.5 × Z 2 m');
    else if (name.startsWith('cube')) assert.match(size, / mm$/);
    else {
      assert.equal(size, name === 'gear.stl' ? 'X 75.634 × Y 75.634 × Z 18' : 'X 2 × Y 1.5 × Z 2');
      assert.match(await page.locator('[role=status]').innerText(), /Model units · Scale unspecified/);
    }
    // Wait for a visible foreground, not just a mounted canvas. Compare against
    // the stage background so neutral-colored STEP/GLB materials count too.
    let first, pixels = 0;
    for (let attempt = 0; attempt < 8; attempt++) {
      first = PNG.sync.read(await stage.screenshot({ path: `${output}/${name}.png` }));
      const bg = first.data.subarray(4 * (8 + first.width * 8), 4 * (8 + first.width * 8) + 3);
      pixels = 0;
      for (let y = 50; y < first.height - 50; y++) for (let x = 120; x < first.width - 120; x++) {
        const offset = 4 * (x + first.width * y);
        const [r, g, b] = first.data.subarray(offset, offset + 3);
        if (Math.abs(r - bg[0]) + Math.abs(g - bg[1]) + Math.abs(b - bg[2]) > 45) pixels++;
      }
      if (pixels > 200) break;
    }
    assert.ok(pixels > 200, `${name} missing geometry (${pixels} colored pixels)`);
    const box = await stage.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.65, box.y + box.height * 0.6, { steps: 5 });
    await page.mouse.up();
    let changed = 0;
    for (let attempt = 0; attempt < 8 && changed < 150; attempt++) {
      const after = PNG.sync.read(await stage.screenshot());
      changed = 0;
      for (let j = 0; j < first.data.length; j += 4) if (Math.abs(after.data[j] - first.data[j]) > 15) changed++;
    }
    assert.ok(changed >= 150, `${name} did not respond to interaction`);
    await page.getByText('Wireframe').click();
    assert.equal(await page.getByText('Wireframe').getAttribute('aria-pressed'), 'true');
    await page.getByText('Fit').click();
    await page.screenshot({ path: `${output}/${name}-ui.png` });
    console.log(name, pixels, 'colored pixels;', changed, 'changed');
  }
  await page.getByText('Wireframe').click();
  await page.getByRole('button', { name: '3D' }).click();
  await page.mouse.move(2, 2);
  await page.screenshot({ path: `${output}/gear-desktop-light.png` });
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  await page.screenshot({ path: `${output}/gear-desktop-dark.png` });
  await page.setViewportSize({ width: 375, height: 700 });
  await page.getByRole('button', { name: 'Top' }).click();
  await page.mouse.move(2, 2);
  await page.screenshot({ path: `${output}/gear-narrow-dark.png` });
  await page.evaluate(() => document.documentElement.classList.remove('dark'));
  await page.screenshot({ path: `${output}/gear-narrow-light.png` });
  const canvas = page.locator('canvas');
  async function changes(action, label) {
    const before = PNG.sync.read(await canvas.screenshot());
    await action();
    const after = PNG.sync.read(await canvas.screenshot());
    let changed = 0;
    for (let i = 0; i < before.data.length; i += 4) {
      if (Math.abs(after.data[i] - before.data[i]) > 15) changed++;
    }
    assert.ok(changed > 150, `${label}: ${changed} changed pixels`);
  }
  // Front and Side are identical on this symmetric gear. Compare each with Top.
  for (const name of ['Front', 'Top', 'Side', '3D', 'Zoom in', 'Zoom out', 'Wireframe']) {
    const control = page.getByRole('button', { name, exact: true });
    await changes(() => control.click(), name);
    if (!name.startsWith('Zoom')) assert.equal(await control.getAttribute('aria-pressed'), 'true');
  }
  await canvas.focus();
  for (const key of ['w', 'ArrowRight', 'ArrowUp', '+', 'Home', '-']) {
    await changes(() => page.keyboard.press(key), key);
  }
  const session = await context.newCDPSession(page);
  const box = await canvas.boundingBox();
  assert.ok(box.width >= 300 && box.height > 350, 'narrow 3D canvas must fill the remaining height');
  const touch = (type, ...offsets) => session.send('Input.dispatchTouchEvent', { type,
    touchPoints: offsets.map((offset, id) => ({ x: box.x + box.width / 2 + offset, y: box.y + box.height / 2, id })),
  });
  await changes(async () => {
    await touch('touchStart', -30);
    await touch('touchMove', 10);
    await touch('touchMove', 55);
    await touch('touchEnd');
  }, 'one-finger orbit');
  await changes(async () => {
    await touch('touchStart', -40, 40);
    await touch('touchMove', -50, 50);
    await touch('touchMove', -70, 70);
    await touch('touchEnd');
  }, 'pinch to zoom');
  await session.detach();
  await changes(() => page.getByRole('button', { name: 'Fit' }).click(), 'fit after pinch');
  await assert.rejects(choose('quad.obj', `${obj}\nf 1 2 3 4`), /Invalid, unsupported/);
  const unsafe = glb(data => data.images = [{ uri: 'https://invalid.example/image.png' }]);
  await assert.rejects(choose('remote.glb', unsafe), /Invalid, unsupported/);
  await page.evaluate(() => {
    window.closeCurrent();
    const main = document.querySelector('main');
    window.previewReports = [];
    const mountBroken = (label) => {
      const file = new AbortController();
      const bytes = new TextEncoder().encode('not GLB');
      const dispose = window.renderer.mount(main, {
        name: 'broken.glb', bytes, signal: file.signal,
        reportError(error) {
          window.previewReports.push([label, error instanceof Error, error.message, file.signal.aborted]);
          file.abort();
        },
      });
      return () => { file.abort(); dispose(); };
    };
    mountBroken('aborted')();
    window.closeCurrent = mountBroken('active');
  });
  await page.waitForFunction(() => window.previewReports.some(([label]) => label === 'active'));
  assert.deepEqual(await page.evaluate(() => window.previewReports), [
    ['active', true, 'Invalid, unsupported or too complex model.', false],
  ]);
  assert.equal(await page.locator('main > *').count(), 0, 'host abort removes the failed preview');
  assert.ok(await page.evaluate(() => {
    window.closeCurrent?.();
    const main = document.querySelector('main');
    if (main.childNodes.length) return false;
    const file = new AbortController();
    const bytes = new Uint8Array(100);
    const dispose = window.renderer.mount(main, { name: '<img src=x>.stl', bytes, signal: file.signal });
    if (typeof dispose !== 'function' || main.querySelector('img') || main.querySelector('header') || !main.querySelector('.oc-model-preview')) return false;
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
  }, { name: 'gear.stl', encoded: Buffer.from(gear()).toString('base64') });
  await page.locator('[role=status] strong').waitFor({ state: 'visible' });
  assert.equal(await page.locator('main input, main header').count(), 0);
  assert.equal(await page.getByText('gear.stl').count(), 0);
  await page.screenshot({ path: `${output}/gear-files-narrow.png` });
  assert.ok(await page.evaluate(() => window.closeFile()));
  assert.deepEqual(errors, []);
  assert.deepEqual(unexpected, []);
  console.log('No unexpected requests or page errors; inline-only renderer, abort and disposal passed.');
} finally {
  await browser.close();
}
