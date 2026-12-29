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

test('GLB preserves inline PBR materials, normals and COLOR_0 vertex colors without external fetches', async () => {
  const colored = glb(data => {
    data.materials = [{
      pbrMetallicRoughness: {
        baseColorFactor: [0.7, 0.61, 0, 0.85],
        metallicFactor: 1,
        roughnessFactor: 0.4,
      },
      alphaMode: 'BLEND',
    }];
    data.meshes[0].primitives[0].material = 0;
  });
  const { meshes } = await geometry('glb', colored);
  assert.deepEqual(meshes[0].material.color, [0.7, 0.61, 0]);
  assert.equal(meshes[0].material.opacity, 0.85);
  assert.equal(meshes[0].material.metalness, 1);
  assert.equal(meshes[0].material.roughness, 0.4);
  assert.equal(meshes[0].material.alphaMode, 'BLEND');
  assert.equal(meshes[0].material.colorSpace, 'linear');

  // Omitted metallicFactor/roughnessFactor use non-metallic CAD defaults.
  const omitted = glb(data => {
    data.materials = [{ pbrMetallicRoughness: { baseColorFactor: [0.1, 0.4, 0.2, 1] } }];
    data.meshes[0].primitives[0].material = 0;
  });
  const m2 = (await geometry('glb', omitted)).meshes[0].material;
  assert.equal(m2.metalness, 0.15);
  assert.equal(m2.roughness, 0.62);

  // Build a GLB with NORMAL (transformed by 90° Z rotation) and normalized u8 COLOR_0.
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const normals = new Float32Array([1, 0, 0, 1, 0, 0, 1, 0, 0]);
  const colors = new Uint8Array([255, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0]); // padded to 12 bytes
  const bin = Buffer.concat([Buffer.from(positions.buffer), Buffer.from(normals.buffer), Buffer.from(colors.buffer)]);
  const doc = {
    asset: { version: '2.0' },
    buffers: [{ byteLength: bin.length }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 36 },
      { buffer: 0, byteOffset: 36, byteLength: 36 },
      { buffer: 0, byteOffset: 72, byteLength: 12 },
    ],
    accessors: [
      { bufferView: 0, count: 3, componentType: 5126, type: 'VEC3' },
      { bufferView: 1, count: 3, componentType: 5126, type: 'VEC3' },
      { bufferView: 2, count: 3, componentType: 5121, type: 'VEC3', normalized: true },
    ],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, COLOR_0: 2 } }] }],
    nodes: [{ mesh: 0, rotation: [0, 0, Math.SQRT1_2, Math.SQRT1_2] }],
    scenes: [{ nodes: [0] }],
  };
  const json = Buffer.from(JSON.stringify(doc));
  const padded = (json.length + 3) & ~3;
  const buf = Buffer.alloc(28 + padded + bin.length, 32);
  [0x46546c67, 2, buf.length, padded, 0x4e4f534a].forEach((v, i) => buf.writeUInt32LE(v, 4 * i));
  json.copy(buf, 20);
  buf.writeUInt32LE(bin.length, 20 + padded);
  buf.writeUInt32LE(0x004e4942, 24 + padded);
  bin.copy(buf, 28 + padded);
  const res = await geometry('glb', buf);
  assert.ok(Math.abs(res.meshes[0].normals[0]) < 1e-5 && Math.abs(res.meshes[0].normals[1] - 1) < 1e-5);
  assert.deepEqual(Array.from(res.meshes[0].colors), [1, 0, 0, 0, 1, 0, 0, 0, 1]);

  // Reject invalid material index and invalid alphaMode.
  await assert.rejects(geometry('glb', glb(d => { d.meshes[0].primitives[0].material = 9; })));
  await assert.rejects(geometry('glb', glb(d => { d.materials = [{ alphaMode: 'BAD' }]; d.meshes[0].primitives[0].material = 0; })));
});
