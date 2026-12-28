import { readFileSync } from 'node:fs';

export const board = `(kicad_pcb (version 20221018) (generator pcbnew)
  (general (thickness 1.6)) (paper "A4")
  (layers (0 "F.Cu" signal) (31 "B.Cu" signal) (37 "F.SilkS" user "F.Silkscreen") (44 "Edge.Cuts" user))
  (setup (pad_to_mask_clearance 0))
  (net 0 "") (net 1 "VCC") (net 2 "GND")
  (gr_rect (start 80 80) (end 128 109) (layer "Edge.Cuts") (width 0.25) (fill none))
  (gr_text "LOCAL   /   01" (at 104 85) (layer "F.SilkS") (effects (font (size 2 2) (thickness 0.4))))
  (segment (start 86 90) (end 100 90) (width 1.4) (layer "F.Cu") (net 1))
  (segment (start 100 90) (end 111 101) (width 1.4) (layer "F.Cu") (net 1))
  (segment (start 111 101) (end 122 101) (width 1.4) (layer "F.Cu") (net 1))
  (segment (start 86 101) (end 122 90) (width 1.4) (layer "B.Cu") (net 2))
  (via (at 86 90) (size 3.5) (drill 1.5) (layers "F.Cu" "B.Cu") (net 1))
  (via (at 122 101) (size 3.5) (drill 1.5) (layers "F.Cu" "B.Cu") (net 1))
  (via (at 86 101) (size 3.5) (drill 1.5) (layers "F.Cu" "B.Cu") (net 2))
  (via (at 122 90) (size 3.5) (drill 1.5) (layers "F.Cu" "B.Cu") (net 2)))`;

export const schematic = `(kicad_sch (version 20230121) (generator eeschema)
  (uuid 2ce8ae83-7a90-420a-9131-abefd5c144a8) (paper "A4") (lib_symbols)
  (wire (pts (xy 85 85) (xy 140 85)) (stroke (width 0.5) (type default)))
  (wire (pts (xy 140 85) (xy 140 120)) (stroke (width 0.5) (type default)))
  (wire (pts (xy 140 120) (xy 205 120)) (stroke (width 0.5) (type default)))
  (label "VCC" (at 85 85 0) (effects (font (size 3 3)) (justify left bottom)))
  (label "OUT" (at 205 120 0) (effects (font (size 3 3)) (justify left bottom)))
  (text "Schematic   /   01" (at 105 65 0) (effects (font (size 4 4)) (justify left bottom)))
  (sheet_instances (path "/" (page "1"))))`;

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
