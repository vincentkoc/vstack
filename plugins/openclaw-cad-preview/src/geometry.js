import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { maxTriangles, maxVertices } from './input.js';
import { readGlb } from './glb.js';

function requireValid(value) {
  if (!value) throw new Error('Invalid or excessive geometry');
}

function readStl(bytes) {
  // Reject impossible binary counts before STLLoader allocates typed arrays.
  const count = new DataView(bytes.buffer, bytes.byteOffset, bytes.length).getUint32(80, true);
  if (84 + count * 50 === bytes.length) requireValid(count > 0 && count <= maxTriangles);
  else {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    requireValid(/^solid\s/i.test(text) && /endsolid[^\n]*\s*$/i.test(text) && !text.includes('\0'));
    // The upstream binary detector only accepts lower-case ASCII 'solid'.
    requireValid(text.startsWith('solid'));
  }
  const model = new STLLoader().parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
  return [{ positions: model.attributes.position.array }];
}

async function readStep(bytes) {
  const head = new TextDecoder().decode(bytes.subarray(0, 256));
  requireValid(/^\s*ISO-10303-21;/.test(head));
  const { default: init } = await import('occt-import-js');
  const { default: payload } = await import('embedded-occt-wasm');
  const packed = Uint8Array.from(atob(payload), c => c.charCodeAt(0));
  const stream = new Blob([packed]).stream().pipeThrough(new DecompressionStream('gzip'));
  const wasmBinary = new Uint8Array(await new Response(stream).arrayBuffer());
  const occt = await init({ wasmBinary, print() {}, printErr() {} });
  const data = occt.ReadStepFile(bytes, null);
  requireValid(data.success && data.meshes.length <= 2048);
  let triangles = 0, vertices = 0;
  return data.meshes.map(mesh => {
    const pos = mesh.attributes.position.array, idx = mesh.index.array;
    requireValid((triangles += idx.length / 3) <= maxTriangles && (vertices += pos.length / 3) <= maxVertices);
    return { positions: new Float32Array(pos), indices: new Uint32Array(idx) };
  });
}

export async function geometry(ext, bytes) {
  const meshes = ext === 'glb' ? readGlb(bytes) : ext === 'stl' ? readStl(bytes) : await readStep(bytes);
  let triangles = 0, vertices = 0;
  for (const { positions, indices } of meshes) {
    const n = positions.length / 3, faces = (indices?.length ?? n) / 3;
    requireValid(Number.isInteger(n) && Number.isInteger(faces) && faces > 0);
    requireValid((vertices += n) <= maxVertices && (triangles += faces) <= maxTriangles);
    requireValid(positions.every(v => Number.isFinite(v) && Math.abs(v) <= 1e12));
    requireValid(!indices || indices.every(index => index < n));
  }
  requireValid(triangles > 0);
  return { meshes, triangles };
}
