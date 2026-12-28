export const extensions = ['kicad_pcb', 'kicad_sch', 'step', 'stp', 'stl', 'glb'];
export const maxTriangles = 500_000;
export const maxVertices = 1_500_000;

export function checkFile(name, size) {
  const ext = /\.([a-z_]+)$/i.exec(name)?.[1].toLowerCase();
  if (!extensions.includes(ext)) throw new Error('Choose a KiCad board, schematic, STEP, STL or GLB.');
  const limit = ext.startsWith('kicad_') ? 8 : 24;
  if (!Number.isSafeInteger(size) || size < 1 || size > limit * 1024 ** 2) {
    throw new Error(`Choose a non-empty file up to ${limit} MiB.`);
  }
  return ext;
}

export function kicadText(bytes, ext) {
  const invalid = () => { throw new Error('Invalid, truncated or too complex KiCad document.'); };
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes).trim();
  if (!text.startsWith(`(${ext}`) || !/\s/.test(text[ext.length + 1])) invalid();
  let quoted = false, depth = 0, nodes = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted && ch === '\\') i++;
    else if (ch === '"') quoted = !quoted;
    else if (!quoted && ch === '(' && (++depth > 96 || ++nodes > 350_000)) invalid();
    else if (!quoted && ch === ')' && --depth <= 0 && i !== text.length - 1) invalid();
    else if (ch === '\0') invalid();
  }
  if (quoted || depth || nodes < 2) invalid();
  return text;
}
