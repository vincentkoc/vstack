import { Matrix3, Matrix4, Quaternion, Vector3 } from 'three';
import { maxTriangles, maxVertices } from './input.js';

const clamp01 = v => Math.min(1, Math.max(0, v));

// Read only local triangle and inline PBR material data. Never pass a glTF
// document to a resource resolver: even extensions and image URIs are inert here.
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
  function accessor(index, kind) {
    const a = item(gltf.accessors, index);
    const view = item(gltf.bufferViews, a.bufferView);
    check(view.buffer === 0 && !view.extensions && !a.sparse && int(a.count) && a.count > 0);
    let width;
    if (kind === 'position' || kind === 'normal') {
      width = 3;
      check(!a.normalized && a.type === 'VEC3' && a.componentType === 5126);
      if (kind === 'position') check((vertices += a.count) <= maxVertices);
    } else if (kind === 'index') {
      width = 1;
      check(!a.normalized && a.type === 'SCALAR' && [5121, 5123, 5125].includes(a.componentType) && a.count <= 3 * maxTriangles);
    } else {
      check((a.type === 'VEC3' || a.type === 'VEC4') && [5126, 5121, 5123].includes(a.componentType));
      check(a.componentType === 5126 ? !a.normalized : Boolean(a.normalized));
      width = a.type === 'VEC4' ? 4 : 3;
    }
    const size = a.componentType === 5121 ? 1 : a.componentType === 5123 ? 2 : 4;
    const start = view.byteOffset ?? 0, offset = a.byteOffset ?? 0, stride = view.byteStride ?? width * size;
    check(int(start) && int(view.byteLength) && start + view.byteLength <= buffer.byteLength);
    check(int(offset) && int(stride) && stride >= size * width && stride <= 252);
    check(offset + (a.count - 1) * stride + size * width <= view.byteLength);
    if (kind === 'index') {
      const result = new Uint32Array(a.count);
      for (let i = 0; i < a.count; i++) {
        const p = bin + start + offset + stride * i;
        result[i] = size === 1 ? file.getUint8(p) : size === 2 ? file.getUint16(p, true) : word(p);
      }
      return result;
    }
    const result = new Float32Array(a.count * 3);
    for (let i = 0; i < a.count; i++) {
      const p = bin + start + offset + stride * i;
      for (let j = 0; j < 3; j++) {
        if (a.componentType === 5126) {
          const val = file.getFloat32(p + 4 * j, true);
          result[3 * i + j] = kind === 'color' ? clamp01(val) : val;
        } else if (a.componentType === 5121) {
          result[3 * i + j] = file.getUint8(p + j) / 255;
        } else {
          result[3 * i + j] = file.getUint16(p + 2 * j, true) / 65535;
        }
      }
    }
    return result;
  }

  function vector(value, fallback) {
    if (value === undefined) return fallback;
    check(Array.isArray(value) && value.length === fallback.length && value.every(Number.isFinite));
    return value;
  }

  function readMaterial(index) {
    if (index === undefined) return undefined;
    const mat = item(gltf.materials, index);
    check(mat && typeof mat === 'object');
    const pbr = mat.pbrMetallicRoughness;
    check(pbr === undefined || (pbr && typeof pbr === 'object'));
    const base = vector(pbr?.baseColorFactor, [1, 1, 1, 1]).map(clamp01);
    let metalness = 0.15;
    if (pbr?.metallicFactor !== undefined) {
      check(Number.isFinite(pbr.metallicFactor));
      metalness = clamp01(pbr.metallicFactor);
    }
    let roughness = 0.62;
    if (pbr?.roughnessFactor !== undefined) {
      check(Number.isFinite(pbr.roughnessFactor));
      roughness = Math.max(0.08, clamp01(pbr.roughnessFactor));
    }
    const emissive = mat.emissiveFactor === undefined ? undefined : vector(mat.emissiveFactor, [0, 0, 0]).map(clamp01);
    const alphaMode = mat.alphaMode ?? 'OPAQUE';
    check(['OPAQUE', 'MASK', 'BLEND'].includes(alphaMode));
    let alphaCutoff = 0.5;
    if (mat.alphaCutoff !== undefined) {
      check(Number.isFinite(mat.alphaCutoff));
      alphaCutoff = clamp01(mat.alphaCutoff);
    }
    return {
      color: [base[0], base[1], base[2]],
      opacity: base[3],
      colorSpace: 'linear',
      metalness,
      roughness,
      ...(emissive ? { emissive } : {}),
      alphaMode,
      alphaCutoff,
    };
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
    const hasNormalMatrix = Math.abs(matrix.determinant()) > 1e-18;
    const normalMatrix = hasNormalMatrix ? new Matrix3().getNormalMatrix(matrix) : null;
    if (node.mesh !== undefined) {
      for (const part of item(gltf.meshes, node.mesh).primitives) {
        check(meshes.length < 2048 && (part.mode ?? 4) === 4 && !part.extensions);
        const positions = accessor(part.attributes.POSITION, 'position');
        const indices = part.indices === undefined ? undefined : accessor(part.indices, 'index');
        const count = indices ? indices.length : positions.length / 3;
        check(count % 3 === 0 && (triangles += count / 3) <= maxTriangles);
        const point = new Vector3();
        for (let i = 0; i < positions.length; i += 3) point.fromArray(positions, i).applyMatrix4(matrix).toArray(positions, i);
        let normals;
        if (part.attributes.NORMAL !== undefined && normalMatrix) {
          normals = accessor(part.attributes.NORMAL, 'normal');
          check(normals.length === positions.length);
          const n = new Vector3();
          for (let i = 0; i < normals.length; i += 3) {
            n.fromArray(normals, i).applyMatrix3(normalMatrix);
            if (n.lengthSq() > 1e-12) n.normalize();
            n.toArray(normals, i);
          }
        }
        let colors;
        if (part.attributes.COLOR_0 !== undefined) {
          colors = accessor(part.attributes.COLOR_0, 'color');
          check(colors.length === positions.length);
        }
        const material = readMaterial(part.material);
        meshes.push({
          positions,
          indices,
          ...(normals ? { normals } : {}),
          ...(colors ? { colors } : {}),
          ...(material ? { material } : {}),
        });
      }
    }
    for (const child of node.children ?? []) visit(child, matrix, depth + 1);
  }
  const scene = item(gltf.scenes, gltf.scene ?? 0);
  for (const id of scene.nodes) visit(id, new Matrix4(), 0);
  return meshes;
}
