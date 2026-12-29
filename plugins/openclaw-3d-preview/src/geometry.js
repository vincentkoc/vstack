import { readObj, readStl } from './mesh.js';
import { maxTriangles, maxVertices } from './input.js';
import { readGlb } from './glb.js';

function requireValid(value) {
  if (!value) throw new Error('Invalid or excessive geometry');
}

function stepMaterial(color) {
  if (!Array.isArray(color) || color.length < 3) return undefined;
  const rgb = color.slice(0, 3);
  if (!rgb.every(v => Number.isFinite(v) && v >= 0 && v <= 1)) return undefined;
  return {
    color: rgb,
    opacity: 1,
    colorSpace: 'srgb',
    metalness: 0.15,
    roughness: 0.58,
    alphaMode: 'OPAQUE',
    alphaCutoff: 0.5,
  };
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
  const out = [];
  for (const mesh of data.meshes) {
    const pos = mesh.attributes.position.array, idx = mesh.index.array;
    const triCount = idx.length / 3;
    requireValid(Number.isInteger(triCount) && (triangles += triCount) <= maxTriangles && (vertices += pos.length / 3) <= maxVertices);
    const normRaw = mesh.attributes.normal?.array;
    const normals = normRaw && normRaw.length === pos.length ? new Float32Array(normRaw) : undefined;
    const baseMaterial = stepMaterial(mesh.color);
    const faces = Array.isArray(mesh.brep_faces) ? mesh.brep_faces : [];
    const coloredFaces = faces.filter(f => stepMaterial(f?.color));
    if (coloredFaces.length > 0 && out.length + coloredFaces.length < 2048) {
      const groups = new Map();
      const faceOwner = new Int32Array(triCount).fill(-1);
      for (let fi = 0; fi < faces.length; fi++) {
        const f = faces[fi];
        if (!Number.isInteger(f?.first) || !Number.isInteger(f?.last)) continue;
        const lo = Math.max(0, f.first), hi = Math.min(triCount - 1, f.last);
        for (let t = lo; t <= hi; t++) faceOwner[t] = fi;
      }
      for (let t = 0; t < triCount; t++) {
        const fi = faceOwner[t];
        const mat = (fi >= 0 && stepMaterial(faces[fi]?.color)) || baseMaterial;
        const key = mat ? mat.color.map(v => Math.round(v * 1000)).join(',') : 'default';
        let bucket = groups.get(key);
        if (!bucket) {
          bucket = { mat, indices: [] };
          groups.set(key, bucket);
        }
        bucket.indices.push(idx[t * 3], idx[t * 3 + 1], idx[t * 3 + 2]);
      }
      if (groups.size > 1 && out.length + groups.size <= 2048) {
        for (const { mat, indices } of groups.values()) {
          out.push({
            positions: new Float32Array(pos),
            indices: new Uint32Array(indices),
            ...(normals ? { normals: new Float32Array(normals) } : {}),
            ...(mat ? { material: mat } : {}),
          });
        }
        continue;
      }
    }
    out.push({
      positions: new Float32Array(pos),
      indices: new Uint32Array(idx),
      ...(normals ? { normals } : {}),
      ...(baseMaterial ? { material: baseMaterial } : {}),
    });
  }
  requireValid(out.length <= 2048);
  return out;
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
  for (const { positions, indices, normals, colors } of meshes) {
    const n = positions.length / 3, faces = (indices?.length ?? n) / 3;
    requireValid(Number.isInteger(n) && Number.isInteger(faces) && faces > 0);
    requireValid((vertices += n) <= maxVertices && (triangles += faces) <= maxTriangles);
    requireValid(positions.every(v => Number.isFinite(v) && Math.abs(v) <= 1e12));
    if (normals) requireValid(normals.length === positions.length && normals.every(Number.isFinite));
    if (colors) requireValid(colors.length === positions.length && colors.every(v => Number.isFinite(v) && v >= 0 && v <= 1));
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
