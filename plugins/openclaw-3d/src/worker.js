import { geometry } from './geometry.js';

self.onmessage = async ({ data: { ext, bytes } }) => {
  try {
    const result = await geometry(ext, bytes);
    const transfers = result.meshes.flatMap(({ positions, indices }) =>
      indices ? [positions.buffer, indices.buffer] : [positions.buffer]);
    self.postMessage(result, transfers);
  } catch {
    self.postMessage(null);
  }
};
