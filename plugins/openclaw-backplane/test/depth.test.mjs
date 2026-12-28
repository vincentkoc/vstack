import assert from "node:assert/strict";
import test from "node:test";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { renderPlot } from "../render.mjs";

// At angle 0, (x, 3h+4d, -4h+3d) projects to (x, 5h) with depth 5d.
// These two faces overlap completely in the image but intersect in space.
function crossing(reverse) {
  const bytes = [];
  function encode(value) {
    while (value >= 128) {
      bytes.push((value & 127) | 128);
      value >>>= 7;
    }
    bytes.push(value);
  }
  const last = [0, 0, 0];
  let color = 0;
  const faces = [[0xff0000, 10], [0x0000ff, 0]];
  for (const [rgb, slope] of reverse ? faces.reverse() : faces) {
    encode(rgb ^ color);
    color = rgb;
    for (const [x, h, d] of [[0, 0, slope], [500, 0, -slope], [0, 100, slope]]) {
      [x, 3 * h + 4 * d, -4 * h + 3 * d].forEach((v, i) => {
        const delta = v - last[i];
        encode((delta << 1) ^ (delta >> 31));
        last[i] = v;
      });
    }
  }
  return { n: 2, mesh: Uint8Array.from(bytes) };
}

test("nearer surface wins on each side of an intersection, in either submission order", async () => {
  for (const reverse of [false, true]) {
    const { png } = renderPlot(crossing(reverse), { kind: "3d", angle: 0 });
    const ctx = createCanvas(1200, 800).getContext("2d");
    ctx.drawImage(await loadImage(png), 0, 0);
    const pixel = (x) => Array.from(ctx.getImageData(x, 150, 1, 1).data);
    assert.deepEqual(pixel(390), [255, 0, 0, 255]);
    assert.deepEqual(pixel(790), [0, 0, 255, 255]);
  }
});
