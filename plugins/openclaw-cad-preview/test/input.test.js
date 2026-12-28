import assert from 'node:assert/strict';
import test from 'node:test';
import { checkFile, kicadText } from '../src/input.js';
import { geometry } from '../src/geometry.js';
import { board, schematic, glb, stl } from './fixtures.js';

test('extension, size and KiCad structure checks', () => {
  assert.equal(checkFile('design.StP', 200), 'stp');
  for (const args of [['a.step', 0], ['a.stl', 25 * 2 ** 20], ['a.kicad_pcb', 9 * 2 ** 20], ['x.glb.js', 4], ['glb', 1]]) {
    assert.throws(() => checkFile(...args));
  }
  assert.equal(kicadText(Buffer.from(board), 'kicad_pcb'), board);
  assert.equal(kicadText(Buffer.from(schematic), 'kicad_sch'), schematic);
  for (const bad of [board.slice(0, -1), board + board, schematic, `(kicad_pcb ${'('.repeat(100)}${')'.repeat(100)})`, '<img>', '(kicad_pcb (text "oops))']) {
    assert.throws(() => kicadText(Buffer.from(bad), 'kicad_pcb'));
  }
});

test('ASCII and binary STL, invalid allocation counts and non-finite coordinates', async () => {
  assert.equal((await geometry('stl', Buffer.from(stl))).triangles, 4);
  const binary = Buffer.alloc(134);
  binary.writeUInt32LE(1, 80);
  binary.writeFloatLE(1, 108);
  binary.writeFloatLE(1, 124);
  assert.equal((await geometry('stl', binary)).triangles, 1);
  binary.writeFloatLE(NaN, 108);
  await assert.rejects(geometry('stl', binary));
  binary.writeUInt32LE(0xffffffff, 80);
  await assert.rejects(geometry('stl', binary));
});

test('GLB extracts local transformed triangles, never dereferences URIs', async () => {
  const { meshes, triangles } = await geometry('glb', glb());
  assert.equal(triangles, 4);
  assert.equal(meshes[0].positions[0], 2);
  for (const edit of [
    data => data.buffers[0].uri = 'https://invalid.example/external.bin',
    data => data.images = [{ uri: '/private' }],
    data => data.nodes[0].children = [0],
    data => data.accessors[0].count = 1e10,
    data => data.bufferViews[0].byteLength = 32,
    data => data.accessors[0].sparse = {},
    (_, binary) => binary[50] = 99,
    (_, binary) => binary.writeFloatLE(Infinity, 0),
  ]) await assert.rejects(geometry('glb', glb(edit)));
  await assert.rejects(geometry('glb', glb().subarray(0, 20)));
});
