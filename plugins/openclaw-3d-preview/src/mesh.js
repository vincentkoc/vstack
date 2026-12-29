// Adapted from openclaw/openclaw #222983 and #223309 (LICENSE.openclaw).
// Only read geometry. No material resolvers, URLs, or general scene loaders.
import { maxTriangles, maxVertices } from './input.js';

function requireValid(value) {
  if (!value) throw new Error('Invalid or excessive mesh');
}

function decimal(token) {
  requireValid(token && token.length <= 48 && /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(token));
  const value = Number(token);
  requireValid(Number.isFinite(Math.fround(value)));
  return value;
}

export function readObj(bytes) {
  const positions = [], indices = [];
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  requireValid(!text.includes('\0'));
  for (const [line] of text.matchAll(/[^\n\r]+/g)) {
    const [kind, ...fields] = line.split('#', 1)[0].trim().split(/\s+/, 5);
    if (kind === 'v') {
      requireValid(fields.length === 3 && positions.length < maxVertices * 3);
      positions.push(...fields.map(decimal));
    } else if (kind === 'f') {
      requireValid(fields.length === 3 && indices.length < maxTriangles * 3);
      for (const field of fields) {
        // v, v/vt, v//vn or v/vt/vn. Only the position index is consumed.
        const match = /^([+-]?\d+)(?:\/[+-]?\d+|\/(?:[+-]?\d+)?\/[+-]?\d+)?$/.exec(field);
        requireValid(match);
        const raw = Number(match[1]);
        const n = positions.length / 3;
        requireValid(raw !== 0 && Math.abs(raw) <= n);
        indices.push(raw < 0 ? n + raw : raw - 1);
      }
    }
  }
  return { positions: new Float64Array(positions), indices: new Uint32Array(indices) };
}

export function readStl(bytes) {
  const file = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const count = bytes.length >= 84 ? file.getUint32(80, true) : 0;
  if (84 + count * 50 === bytes.length) {
    requireValid(count > 0 && count <= maxTriangles);
    const positions = new Float32Array(count * 9);
    for (let face = 0; face < count; face++) {
      for (let i = 0; i < 12; i++) {
        const value = file.getFloat32(84 + face * 50 + i * 4, true);
        requireValid(Number.isFinite(value));
        if (i >= 3) positions[face * 9 + i - 3] = value;
      }
    }
    return { positions };
  }
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes).trim();
  const first = text.search(/[\r\n]/), last = Math.max(text.lastIndexOf('\n'), text.lastIndexOf('\r'));
  requireValid(first > 0 && last > first && !/[^\t\n\r -~]/.test(text));
  requireValid(/^solid(?:\s|$)/i.test(text.slice(0, first)) && /^endsolid(?:\s|$)/i.test(text.slice(last + 1).trim()));
  const tokens = text.slice(first, last).matchAll(/\S+/g);
  const next = () => tokens.next().value?.[0].toLowerCase();
  const positions = [];
  for (let key = next(); key !== undefined; key = next()) {
    requireValid(key === 'facet' && next() === 'normal' && positions.length < maxTriangles * 9);
    for (let i = 0; i < 3; i++) decimal(next());
    requireValid(next() === 'outer' && next() === 'loop');
    for (let i = 0; i < 3; i++) {
      requireValid(next() === 'vertex');
      positions.push(decimal(next()), decimal(next()), decimal(next()));
    }
    requireValid(next() === 'endloop' && next() === 'endfacet');
  }
  return { positions: new Float64Array(positions) };
}
