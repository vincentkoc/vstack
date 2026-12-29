import assert from "node:assert/strict";
import test from "node:test";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { renderPlot } from "../render.mjs";

async function image(frame, options) {
  const { png } = renderPlot(frame, options);
  const ctx = createCanvas(1200, 800).getContext("2d");
  ctx.drawImage(await loadImage(png), 0, 0);
  const pixels = ctx.getImageData(0, 0, 1200, 800).data;
  return (x, y) => Array.from(pixels.slice(4 * (1200 * y + x), 4 * (1200 * y + x) + 3));
}

// Single dot at (25, 50) in a 100 × 100 sheet. View::fit puts it 188 px
// to the left of centre in this viewport, even when it is the only mark.
const dot = { l: 22, c: 0x123456, a: 20, m: 2, w: 12, d: Uint8Array.of(0, 50, 100) };
const box = [0, 0, 100, 100];
test("full plot box, American Embedded colors and discs, no title or footer", async () => {
  const frame = { box, cs: [dot, { ...dot, l: 12, d: Uint8Array.of(0, 100, 100) }] };
  const board = await image(frame, { kind: "board", theme: "light", layer: 22 });
  assert.deepEqual(board(412, 444), [139, 105, 20]);
  assert.deepEqual(board(412, 446), [245, 245, 245]);
  assert.deepEqual(board(600, 400), [245, 245, 245]);
  for (const y of [35, 770]) {
    for (let x = 0; x < 1200; x++) assert.deepEqual(board(x, y), [245, 245, 245]);
  }
  const schematic = await image({ box, cs: [{ ...dot, l: 14 }] }, { kind: "schematic" });
  assert.deepEqual(schematic(412, 400), [143, 188, 187]);
  assert.deepEqual(schematic(600, 400), [30, 30, 30]);
  assert.throws(() => renderPlot({ ...frame, box: [1, 0, -1, 2] }, { kind: "board" }), /plot box/);
});

test("opposite winding copper buckets union once; custom tint fills retain their RGB", async () => {
  const fill = { ...dot, l: 12, m: 0, w: 0, d: Uint8Array.of(0, 4, 50, 50, 100, 0, 0, 100, 99, 0) };
  const reversed = { ...fill, d: Uint8Array.of(0, 4, 50, 50, 0, 100, 100, 0, 0, 99) };
  const board = await image({ box, cs: [fill, reversed] }, { kind: "board" });
  // #e07a5f, 0.749 opacity over #1e1e1e (allow Skia's byte rounding).
  for (const [i, channel] of board(600, 400).entries())
    assert.ok(Math.abs(channel - [175, 99, 79][i]) <= 1);
  const own = await image({ box, cs: [{ ...fill, w: 1, a: 255 }] }, { kind: "board" });
  assert.deepEqual(own(600, 400), [18, 52, 86]);
});

// Two triangles per plane in the actual XOR/zigzag-delta wire format.
function planes(...layers) {
  const data = [];
  const last = [0, 0, 0];
  let color = 0;
  function encode(value) {
    value >>>= 0;
    while (value >= 128) {
      data.push((value & 127) | 128);
      value >>>= 7;
    }
    data.push(value);
  }
  for (const [rgb, z] of layers) {
    for (const face of [
      [
        [0, 0],
        [100, 0],
        [100, 100],
      ],
      [
        [0, 0],
        [100, 100],
        [0, 100],
      ],
    ]) {
      encode(color ^ rgb);
      color = rgb;
      for (const [x, y] of face) {
        [x, y, z].forEach((v, i) => {
          const d = v - last[i];
          encode((d << 1) ^ (d >> 31));
          last[i] = v;
        });
      }
    }
  }
  return { t: "plot", key: "3|fixture", n: layers.length * 2, mesh: Uint8Array.from(data) };
}

test("native fitted perspective, studio light and linear backdrop, even across the shared edge", async () => {
  const pixel = await image(planes([0xff0000, 0]), { kind: "3d" });
  assert.deepEqual(pixel(0, 0), [77, 83, 94]);
  assert.deepEqual(pixel(1199, 799), [53, 58, 67]);
  // GPUI's fitted 35° camera, yaw 0.6 and pitch 0.7: the far side is
  // foreshortened. The near and far vertices are not a mirror pair.
  assert.deepEqual(pixel(567, 200), pixel(0, 200));
  assert.notDeepEqual(pixel(500, 580), pixel(0, 580));
  assert.deepEqual(pixel(500, 610), pixel(0, 610));
  const [r, g, b] = pixel(600, 400);
  assert.ok(r > 235 && r < 250 && g > 20 && g < 32 && g === b);
});

test("nearest translucent coat blends in linear light and a placed component occludes it", async () => {
  const frame = planes([0x7f00ff00, 1], [0xff0000, 0], [0x7f0000ff, -1]);
  const pixel = await image(frame, { kind: "3d", theme: "light" });
  assert.deepEqual(pixel(0, 0), [245, 246, 248]);
  const [r, g, b] = pixel(600, 400);
  assert.ok(r > 170 && r < 190 && Math.abs(g - r) <= 3 && b < 35);
  const at = new Uint8Array(48);
  const matrix = [0.4, 0, 0, 30, 0, 0.4, 0, 30, 0, 0, 1, 5];
  matrix.forEach((v, i) => new DataView(at.buffer).setFloat32(4 * i, v, true));
  const part = { ...planes([0x0000ff, 0]), part: "A", at };
  const withPart = await image({ ...frame, partFrames: [part] }, { kind: "3d", theme: "light" });
  assert.ok(withPart(600, 400)[2] > 230);
  assert.deepEqual(withPart(500, 580), pixel(500, 580));
  for (const invalid of [
    new Uint8Array(47),
    new Uint8Array(48).fill(255),
    new Uint8Array(48 * 90000),
  ]) {
    assert.throws(
      () => renderPlot({ ...frame, partFrames: [{ ...part, at: invalid }] }, { kind: "3d" }),
      /placement|oversized/,
    );
  }
});
