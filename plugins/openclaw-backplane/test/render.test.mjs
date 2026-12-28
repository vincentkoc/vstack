import test from "node:test";
import assert from "node:assert/strict";
import { loadImage } from "@napi-rs/canvas";
import { renderPlot, simulation } from "../render.mjs";

const chunk = {
  l: 12,
  m: 1,
  w: 2,
  c: 0x79ead0,
  a: 255,
  d: Uint8Array.of(1, 3, 0, 0, 100, 100, 100, 99),
};
const assistant = (run) => ({
  kind: "assistant",
  id: "sample",
  text: JSON.stringify({ results: [{ run }] }),
});

for (const kind of ["board", "schematic"])
  test(`render ${kind} and select real layer IDs`, async () => {
    const plot = renderPlot(
      { cs: [chunk, { ...chunk, l: 3, m: 2, d: Uint8Array.of(0, 32, 60) }] },
      { kind, layer: 12 },
    );
    assert.deepEqual(plot.layers, [3, 12]);
    const img = await loadImage(plot.png);
    assert.equal(img.width, 1200);
    assert.equal(img.height, 800);
    for (const d of [
      [0, 1, 128],
      [1, 0],
      [1, 255, 255, 255, 255, 16],
    ])
      assert.throws(() => renderPlot({ cs: [{ ...chunk, d: Uint8Array.from(d) }] }, { kind }));
    assert.throws(() => renderPlot({ cs: [0] }, { kind }), /Incomplete/);
  });

test("rotate one triangle; never accept a partial or oversized mesh", () => {
  const mesh = Uint8Array.of(64, 0, 0, 0, 100, 0, 0, 99, 100, 50);
  const plot = (n, angle) => renderPlot({ n, mesh }, { kind: "3d", angle }).png;
  assert.notDeepEqual(plot(1, 0), plot(1, 45));
  assert.throws(() => plot(2, 0));
  assert.throws(() => plot(2000000, 45));
});

test("plot transient and AC columns but never reuse an older result", () => {
  for (const wave of [
    { x: [0, 1, 2], y: [1, 0, 1] },
    { f: [1, 10, 100], db: [0, -3, -10] },
  ]) {
    const entry = assistant({ waves: { "V(out)": wave } });
    assert.equal(simulation([entry]).entryId, "sample");
    assert.throws(() => simulation([entry, { kind: "assistant", text: "Still working" }]));
    assert.throws(() => simulation([entry], "missing"));
  }
  for (const wave of [
    { x: [2, 1], y: [1, 2] },
    { f: [0, 1], db: [1, 2] },
    { x: [1, 2], y: [3] },
  ])
    assert.throws(() => simulation([assistant({ waves: { v: wave } })]));
});
