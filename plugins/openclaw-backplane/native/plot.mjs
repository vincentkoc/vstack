// Backplane v0.17.3, bp-kicad-core/src/plot.rs. Even in enc=json mode
// plot frames use definite CBOR. Leave the native geometry byte strings intact.
const utf8 = new TextDecoder('utf-8', { fatal: true });

export function decodePlot(buffer) {
  const data = new DataView(buffer);
  let pos = 0;
  let remaining = 2_000_000;
  function take(size) {
    if (pos + size > data.byteLength) throw new Error('Truncated plot');
    pos += size;
    return pos - size;
  }
  function item(depth) {
    if (depth > 8 || --remaining < 0) throw new Error('Plot exceeds limits');
    const head = data.getUint8(take(1));
    const major = head >> 5;
    let n = head & 31;
    if (n === 24) n = data.getUint8(take(1));
    else if (n === 25) n = data.getUint16(take(2));
    else if (n === 26) n = data.getUint32(take(4));
    else if (n > 26) throw new Error('Unsupported plot length');
    switch (major) {
      case 0: return n;
      case 1: return -1 - n;
      case 2: return new Uint8Array(buffer, take(n), n);
      case 3: return utf8.decode(new Uint8Array(buffer, take(n), n));
      case 4: {
        const array = [];
        for (let i = 0; i < n; i++) array.push(item(depth + 1));
        return array;
      }
      case 5: {
        const map = Object.create(null);
        for (let i = 0; i < n; i++) {
          let key = item(depth + 1);
          // Only the raw plot encoder uses dictionary keys. The hub's
          // no-plot notification uses cbor_plain (literal t and key).
          if (depth === 0 && key === 1) key = 't';
          if (depth === 0 && key === 31) key = 'key';
          if (typeof key !== 'string' || Object.hasOwn(map, key)) throw new Error('Invalid plot key');
          map[key] = item(depth + 1);
        }
        return map;
      }
      default: throw new Error('Unsupported plot value');
    }
  }
  const plot = item(0);
  if (pos !== buffer.byteLength || plot.t !== 'plot' || typeof plot.key !== 'string') {
    throw new Error('Invalid plot');
  }
  return plot;
}
