import { readObj, readStl } from './mesh.js';
import { maxTriangles, maxVertices } from './input.js';
import { readGlb } from './glb.js';

function requireValid(value) {
  if (!value) throw new Error('Invalid or excessive geometry');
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
  const data = occt.ReadStepFile(bytes, { linearUnit: 'millimeter' });
  requireValid(data.success && data.meshes.length <= 2048);
  let triangles = 0, vertices = 0;
  return data.meshes.map(mesh => {
    const pos = mesh.attributes.position.array, idx = mesh.index.array;
    requireValid((triangles += idx.length / 3) <= maxTriangles && (vertices += pos.length / 3) <= maxVertices);
    return { positions: new Float32Array(pos), indices: new Uint32Array(idx) };
  });
}

// Projected-area check adapted from openclaw/openclaw #223309 (LICENSE.openclaw).
function hasProjectedArea(x, y, ax, ay, bx, by) {
  const left = ax * by;
  const right = ay * bx;
  // Allow for decimal conversion, edge subtraction and the two rounded products.
  // Subtracting a shared origin can amplify input error. Weight each origin by the
  // opposite edge components so the bound scales like area, not an absolute cutoff.
  const scale =
    Math.abs(left) +
    Math.abs(right) +
    Math.abs(x) * (Math.abs(ay) + Math.abs(by)) +
    Math.abs(y) * (Math.abs(ax) + Math.abs(bx));
  return Math.abs(left - right) > 4 * Number.EPSILON * scale;
}

function hasAreaFrom(vertices, origin, a, b) {
  const x = vertices[origin];
  const y = vertices[origin + 1];
  const z = vertices[origin + 2];
  const ax = vertices[a] - x;
  const ay = vertices[a + 1] - y;
  const az = vertices[a + 2] - z;
  const bx = vertices[b] - x;
  const by = vertices[b + 1] - y;
  const bz = vertices[b + 2] - z;
  return (
    hasProjectedArea(x, y, ax, ay, bx, by) ||
    hasProjectedArea(y, z, ay, az, by, bz) ||
    hasProjectedArea(z, x, az, ax, bz, bx)
  );
}

export async function geometry(ext, bytes) {
  let meshes;
  switch (ext) {
    case 'glb': meshes = readGlb(bytes); break;
    case 'stl': meshes = [readStl(bytes)]; break;
    case 'obj': meshes = [readObj(bytes)]; break;
    case 'step': case 'stp': meshes = await readStep(bytes); break;
    default: throw new Error('Unsupported model');
  }
  // Exclude unused positions from the dimensions and camera fit. Validate
  // before rounding ASCII coordinates to GPU precision.
  const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
  let hasArea = false;
  let triangles = 0, vertices = 0;
  for (const { positions, indices } of meshes) {
    const n = positions.length / 3, faces = (indices?.length ?? n) / 3;
    requireValid(Number.isInteger(n) && Number.isInteger(faces) && faces > 0);
    requireValid((vertices += n) <= maxVertices && (triangles += faces) <= maxTriangles);
    requireValid(positions.every(v => Number.isFinite(v) && Math.abs(v) <= 1e12));
    for (let i = 0; i < faces * 3; i++) {
      const index = indices ? indices[i] : i;
      requireValid(index < n);
      if (!hasArea && i % 3 === 0) {
        const a = index * 3, b = (indices ? indices[i + 1] : i + 1) * 3, c = (indices ? indices[i + 2] : i + 2) * 3;
        hasArea = hasAreaFrom(positions, a, b, c) || hasAreaFrom(positions, b, c, a) || hasAreaFrom(positions, c, a, b);
      }
      for (let axis = 0; axis < 3; axis++) {
        const value = positions[index * 3 + axis];
        low[axis] = Math.min(low[axis], value);
        high[axis] = Math.max(high[axis], value);
      }
    }
  }
  requireValid(hasArea);
  return { meshes, triangles, low, dimensions: high.map((value, i) => value - low[i]) };
}
