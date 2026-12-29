import { readFileSync } from 'node:fs';

const points = [0,0,0, 2,0,0, 1,1.5,0, 1,0.75,2];
const faces = [0,2,1, 0,1,3, 1,2,3, 2,0,3];
export const stl = `solid tetra\n${Array.from({ length: 4 }, (_, i) => {
  const vertices = faces.slice(i * 3, i * 3 + 3).map(k => `vertex ${points.slice(k * 3, k * 3 + 3).join(' ')}`);
  return `facet normal 0 0 1\nouter loop\n${vertices.join('\n')}\nendloop\nendfacet`;
}).join('\n')}\nendsolid tetra\n`;

export function glb(edit = () => {}) {
  const binary = Buffer.concat([Buffer.from(new Float32Array(points).buffer), Buffer.from(faces)]);
  const data = {
    asset: { version: '2.0' }, buffers: [{ byteLength: binary.length }],
    bufferViews: [{ buffer: 0, byteLength: 48 }, { buffer: 0, byteOffset: 48, byteLength: 12 }],
    accessors: [{ bufferView: 0, count: 4, componentType: 5126, type: 'VEC3' },
      { bufferView: 1, count: 12, componentType: 5121, type: 'SCALAR' }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    nodes: [{ mesh: 0, translation: [2, 0, 0] }], scenes: [{ nodes: [0] }],
  };
  edit(data, binary);
  const json = Buffer.from(JSON.stringify(data));
  const n = (json.length + 3) & ~3;
  const result = Buffer.alloc(28 + n + binary.length, 32);
  [0x46546c67, 2, result.length, n, 0x4e4f534a].forEach((v, i) => result.writeUInt32LE(v, 4 * i));
  json.copy(result, 20);
  result.writeUInt32LE(binary.length, 20 + n);
  result.writeUInt32LE(0x004e4942, 24 + n);
  binary.copy(result, 28 + n);
  return result;
}

export const step = readFileSync('node_modules/occt-import-js/test/testfiles/cube-units/cube-mm.step');

export const obj = `# positions with unused outlier
v 0 0 0
v 2 0 0
v 1 1.5 0
v 1 0.75 2
f -4 -2 -3
f 1 2 4
f 2 3 4
f 3 1 4
v 500 0 0`;

// A closed, stepped gear with 16 teeth, recessed faces and a through bore.
export function gear() {
  const faces = [];
  const count = 128;
  function profile(i) {
    const a = 2 * Math.PI * i / count;
    const r = [33, 33, 38, 38, 38, 33, 33, 33][i % 8];
    return [[7, 8], [8, 9], [14, 9], [15, 8], [15, 5], [25, 5], [25, 7], [26, 8], [r, 8],
      [r, -8], [26, -8], [25, -7], [25, -5], [15, -5], [15, -8], [14, -9], [8, -9], [7, -8]]
      .map(([radius, z]) => [radius * Math.cos(a), radius * Math.sin(a), z]);
  }
  for (let i = 0; i < count; i++) {
    const a = profile(i), b = profile((i + 1) % count);
    for (let j = 0; j < a.length; j++) {
      const k = (j + 1) % a.length;
      faces.push([...a[j], ...a[k], ...b[k]], [...a[j], ...b[k], ...b[j]]);
    }
  }
  const stl = Buffer.alloc(84 + faces.length * 50);
  stl.writeUInt32LE(faces.length, 80);
  faces.forEach((face, i) => face.forEach((value, j) => stl.writeFloatLE(value, 96 + i * 50 + j * 4)));
  return stl;
}
