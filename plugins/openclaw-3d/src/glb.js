import { Matrix4, Quaternion, Vector3 } from 'three';
import { maxTriangles, maxVertices } from './input.js';

// Read only local triangle data. Never pass a glTF document to a resource
// resolver: even extensions and image URIs are inert here.
export function readGlb(bytes) {
  const file = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const word = offset => file.getUint32(offset, true);
  const check = valid => { if (!valid) throw new Error('Unsupported GLB geometry'); };
  const int = n => Number.isSafeInteger(n) && n >= 0;
  const item = (list, n) => {
    check(Array.isArray(list) && int(n) && n < list.length);
    return list[n];
  };
  check(word(0) === 0x46546c67 && word(4) === 2 && word(8) === bytes.length);
  const length = word(12);
  check(length <= 2 ** 21 && length % 4 === 0 && word(16) === 0x4e4f534a);
  const gltf = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(20, 20 + length)));
  const bin = 28 + length;
  check(gltf.asset.version === '2.0' && word(bin - 4) === 0x004e4942 && word(bin - 8) + bin === bytes.length);
  check(gltf.buffers.length === 1 && !gltf.extensionsRequired?.length);
  const buffer = item(gltf.buffers, 0);
  check(!('uri' in buffer) && int(buffer.byteLength) && buffer.byteLength <= bytes.length - bin);
  check(!gltf.images || (Array.isArray(gltf.images) && gltf.images.every(image => !('uri' in image))));

  let vertices = 0, triangles = 0;
  function accessor(index, positions) {
    const a = item(gltf.accessors, index);
    const view = item(gltf.bufferViews, a.bufferView);
    check(view.buffer === 0 && !view.extensions && !a.sparse && !a.normalized && int(a.count) && a.count > 0);
    const width = positions ? 3 : 1;
    if (positions) {
      check(a.type === 'VEC3' && a.componentType === 5126 && (vertices += a.count) <= maxVertices);
    } else {
      check(a.type === 'SCALAR' && [5121, 5123, 5125].includes(a.componentType) && a.count <= 3 * maxTriangles);
    }
    const size = a.componentType === 5121 ? 1 : a.componentType === 5123 ? 2 : 4;
    const start = view.byteOffset ?? 0, offset = a.byteOffset ?? 0, stride = view.byteStride ?? width * size;
    check(int(start) && int(view.byteLength) && start + view.byteLength <= buffer.byteLength);
    check(int(offset) && int(stride) && stride >= size * width && stride <= 252);
    check(offset + (a.count - 1) * stride + size * width <= view.byteLength);
    const result = positions ? new Float32Array(a.count * width) : new Uint32Array(a.count);
    for (let i = 0; i < a.count; i++) {
      const p = bin + start + offset + stride * i;
      if (positions) {
        for (let j = 0; j < 3; j++) result[3 * i + j] = file.getFloat32(p + 4 * j, true);
      } else {
        result[i] = size === 1 ? file.getUint8(p) : size === 2 ? file.getUint16(p, true) : word(p);
      }
    }
    return result;
  }

  function vector(value, fallback) {
    if (value === undefined) return fallback;
    check(Array.isArray(value) && value.length === fallback.length && value.every(Number.isFinite));
    return value;
  }
  const meshes = [], seen = new Set();
  function visit(id, parent, depth) {
    check(depth < 64 && seen.size < 4096 && !seen.has(id));
    seen.add(id);
    const node = item(gltf.nodes, id);
    const matrix = new Matrix4();
    if (node.matrix !== undefined) matrix.fromArray(vector(node.matrix, matrix.elements));
    else matrix.compose(
      new Vector3().fromArray(vector(node.translation, [0, 0, 0])),
      new Quaternion().fromArray(vector(node.rotation, [0, 0, 0, 1])),
      new Vector3().fromArray(vector(node.scale, [1, 1, 1])),
    );
    matrix.premultiply(parent);
    if (node.mesh !== undefined) {
      for (const part of item(gltf.meshes, node.mesh).primitives) {
        check(meshes.length < 2048 && (part.mode ?? 4) === 4 && !part.extensions);
        const positions = accessor(part.attributes.POSITION, true);
        const indices = part.indices === undefined ? undefined : accessor(part.indices, false);
        const count = indices ? indices.length : positions.length / 3;
        check(count % 3 === 0 && (triangles += count / 3) <= maxTriangles);
        const point = new Vector3();
        for (let i = 0; i < positions.length; i += 3) point.fromArray(positions, i).applyMatrix4(matrix).toArray(positions, i);
        meshes.push({ positions, indices });
      }
    }
    for (const child of node.children ?? []) visit(child, matrix, depth + 1);
  }
  const scene = item(gltf.scenes, gltf.scene ?? 0);
  for (const id of scene.nodes) visit(id, new Matrix4(), 0);
  return meshes;
}
