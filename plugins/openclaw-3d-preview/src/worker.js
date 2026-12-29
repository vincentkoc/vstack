import { geometry } from './geometry.js';

self.onmessage = async ({ data: { ext, bytes } }) => {
  try {
    const result = await geometry(ext, bytes);
    const buffers = new Set();
    for (const { positions, indices, normals, colors } of result.meshes) {
      buffers.add(positions.buffer);
      if (indices) buffers.add(indices.buffer);
      if (normals) buffers.add(normals.buffer);
      if (colors) buffers.add(colors.buffer);
    }
    self.postMessage(result, [...buffers]);
  } catch {
    self.postMessage(null);
  }
};
