import assert from 'node:assert/strict';
import test from 'node:test';
import { checkFile } from '../src/input.js';
import { geometry } from '../src/geometry.js';
import { glb, stl } from './fixtures.js';

test('extension, size and model type checks', () => {
  assert.equal(checkFile('design.StP', 200), 'stp');
  for (const args of [['a.step', 0], ['a.stl', 25 * 2 ** 20], ['a.kicad_pcb', 9 * 2 ** 20], ['x.glb.js', 4], ['glb', 1]]) {
    assert.throws(() => checkFile(...args));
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

test('only the new model plugin owns the five mesh and solid extensions', async () => {
  const { extensions } = await import('../src/input.js');
  assert.deepEqual([...extensions].sort(), ['glb', 'obj', 'step', 'stl', 'stp']);
  for (const ext of ['kicad_pcb', 'kicad_sch']) assert.throws(() => checkFile(`drawing.${ext}`, 100));
});

test('triangulated OBJ uses referenced bounds, accepts relative and slash indices without fetching materials', async () => {
  const { obj } = await import('./fixtures.js');
  const edited = obj.replace('f 1 2 4', 'f 1/1/1 2//1 4/2 # ignored normals and UVs');
  const { dimensions, triangles } = await geometry('obj', Buffer.from(`mtllib https://invalid.example/material.mtl\n${edited}`));
  assert.deepEqual(dimensions, [2, 1.5, 2]);
  assert.equal(triangles, 4);
  const vertices = 'v 0 0 0\nv 2 0 0\nv 0 1 1\n';
  for (const bad of ['f 0 1 2', 'f 1 2 4', 'f -4 1 2', 'f 1 1 1', 'f 1 2 3 4', 'f 1 2', 'f 1 2 3/',
    'f 1 2 3e0', 'v NaN 1 2\nf 1 2 3', 'v 1e99 2 3\nf 1 2 3', 'l 1 2']) {
    await assert.rejects(geometry('obj', Buffer.from(vertices + bad)));
  }
});

test('malformed STL facets cannot be accepted as a partial mesh', async () => {
  const { gear } = await import('./fixtures.js');
  const binary = gear();
  binary.writeFloatLE(Infinity, 84);
  for (const bad of [binary, binary.slice(0, -1), stl.replace('endloop', ''), stl.replace('endfacet', ''),
    stl.replace('vertex', 'vertex 0 0 0\nvertex'), stl.replace('normal 0', 'normal NaN'),
    stl.replace('vertex 0', 'vertex 0x3'), stl.replaceAll(/vertex .*/g, 'vertex 0 0 0'),
    stl.replaceAll(/vertex (\S+) (\S+) (\S+)/g, 'vertex $1 $1 $1'), stl + '\nfacet', 'solid\nendsolid']) {
    await assert.rejects(geometry('stl', Buffer.from(bad)));
  }
  const { dimensions, triangles } = await geometry('stl', gear());
  assert.equal(triangles, 4608);
  assert.deepEqual(dimensions.map(v => Number(v.toPrecision(6))), [75.634, 75.634, 18]);
});
