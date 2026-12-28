import assert from 'node:assert/strict';
import test from 'node:test';
import { checkFile, kicadText } from '../src/input.js';
import { board, schematic } from './fixtures.js';

test('extension, size and KiCad structure checks', () => {
  assert.equal(checkFile('design.KiCad_pcb', 200), 'kicad_pcb');
  for (const args of [['a.kicad_sch', 0], ['a.stl', 100], ['a.kicad_pcb', 9 * 2 ** 20], ['x.glb.js', 4], ['glb', 1]]) {
    assert.throws(() => checkFile(...args));
  }
  assert.equal(kicadText(Buffer.from(board), 'kicad_pcb'), board);
  assert.equal(kicadText(Buffer.from(schematic), 'kicad_sch'), schematic);
  for (const bad of [board.slice(0, -1), board + board, schematic, `(kicad_pcb ${'('.repeat(100)}${')'.repeat(100)})`, '<img>', '(kicad_pcb (text "oops))']) {
    assert.throws(() => kicadText(Buffer.from(bad), 'kicad_pcb'));
  }
});

test('KiCad upgrade relinquishes every mechanical extension', async () => {
  const { extensions } = await import('../src/input.js');
  assert.deepEqual(extensions, ['kicad_pcb', 'kicad_sch']);
  for (const ext of ['stl', 'obj', 'step', 'stp', 'glb']) assert.throws(() => checkFile(`part.${ext}`, 100));
});
