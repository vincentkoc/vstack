export const extensions = ['obj', 'step', 'stp', 'stl', 'glb'];
export const maxTriangles = 500_000;
export const maxVertices = 1_500_000;

export function checkFile(name, size) {
  const ext = /\.([a-z_]+)$/i.exec(name)?.[1].toLowerCase();
  if (!extensions.includes(ext)) throw new Error('Choose an OBJ, STEP, STL or GLB model.');
  const limit = 24;
  if (!Number.isSafeInteger(size) || size < 1 || size > limit * 1024 ** 2) {
    throw new Error(`Choose a non-empty file up to ${limit} MiB.`);
  }
  return ext;
}
