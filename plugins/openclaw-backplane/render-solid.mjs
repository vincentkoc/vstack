// Camera, material model and palettes adapted from Backplane v0.17.3,
// native/gpui/src/viewers/{solid,raster,ae_theme}.rs. MIT License,
// Copyright (c) 2026 i2cjak. See LICENSE for permission and warranty terms.
import { createCanvas } from "@napi-rs/canvas";

const WIDTH = 1200,
  HEIGHT = 800;
// Backplane renders a settled 0.52–3 megapixel viewport at 2×2 samples.
const W = WIDTH * 2,
  H = HEIGHT * 2;
const HALF_FOV = (35 * Math.PI) / 360;
const FOCAL = H / 2 / Math.tan(HALF_FOV);
const MAX_TRIANGLES = 180000;

function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
function unit(x, y, z) {
  const r = Math.sqrt(x * x + y * y + z * z);
  return r > 1e-20 ? [x / r, y / r, z / r] : [0, 0, 1];
}
function difference(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function decode({ n, mesh, faces }, reader) {
  if (!Number.isInteger(n) || n < 1 || n > MAX_TRIANGLES || mesh?.length < 10 * n)
    throw Error("Missing or oversized mesh");
  const r = reader(mesh);
  const points = new Int32Array(9 * n);
  const colors = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    colors[i] = colors[i - 1] ^ r.next();
    for (let j = 9 * i; j < 9 * i + 9; j++) points[j] = (j < 3 ? 0 : points[j - 3]) + r.delta();
  }
  if (r.more()) throw Error("Unexpected trailing mesh data");
  // B-rep face boundaries override the crease angle on suitable models.
  let groups;
  if (faces?.length) {
    const runs = reader(faces);
    groups = new Uint32Array(n);
    let end = 0;
    while (runs.more()) {
      const count = runs.next();
      if (!count || count > n - end) throw Error("Invalid mesh face run");
      groups.fill(end, end, end + count);
      end += count;
    }
    if (end !== n) throw Error("Incomplete mesh face runs");
  }
  return { n, points, colors, groups };
}

// One incident list per welded position; each corner votes with its own
// interior angle. GPUI leaves very high-valence (>64) vertices faceted.
function smoothNormals(positions, groups) {
  const n = positions.length / 3;
  const normals = new Float32Array(positions.length);
  const weights = new Float32Array(n);
  const faces = new Float32Array(n);
  const corners = new Map();
  for (let i = 0; i < n; i += 3) {
    const p = [0, 1, 2].map((k) => positions.subarray(3 * (i + k), 3 * (i + k + 1)));
    const a = difference(p[1], p[0]),
      b = difference(p[2], p[0]);
    const x = a[1] * b[2] - a[2] * b[1];
    const y = a[2] * b[0] - a[0] * b[2];
    const z = a[0] * b[1] - a[1] * b[0];
    const area = Math.hypot(x, y, z);
    if (!area) continue;
    faces.set([x / area, y / area, z / area], i);
    for (let k = 0; k < 3; k++) {
      const u = difference(p[(k + 1) % 3], p[k]);
      const v = difference(p[(k + 2) % 3], p[k]);
      weights[i + k] = Math.atan2(area, dot(u, v));
      const key = `${Math.round(p[k][0])},${Math.round(p[k][1])},${Math.round(p[k][2])}`;
      const list = corners.get(key);
      if (list) list.push(i + k);
      else corners.set(key, [i + k]);
    }
  }
  for (const list of corners.values()) {
    for (const i of list) {
      const a = i - (i % 3);
      let x = 0,
        y = 0,
        z = 0;
      if (list.length <= 64) {
        for (const j of list) {
          const b = j - (j % 3);
          const cos =
            faces[a] * faces[b] + faces[a + 1] * faces[b + 1] + faces[a + 2] * faces[b + 2];
          if (groups ? groups[a / 3] !== groups[b / 3] : cos < 0.574) continue;
          x += weights[j] * faces[b];
          y += weights[j] * faces[b + 1];
          z += weights[j] * faces[b + 2];
        }
      }
      normals.set(x * x + y * y + z * z > 1e-20 ? unit(x, y, z) : faces.subarray(a, a + 3), i * 3);
    }
  }
  return normals;
}

// The mesh is in 10 μm ticks. Retain those units throughout (the projection
// is scale invariant) and turn +Y down into +Y up before orbiting.
function place(points, transform) {
  const p = new Float64Array(points.length);
  for (let i = 0; i < p.length; i += 3) {
    for (let a = 0; a < 3; a++) {
      const j = 4 * a;
      const v = transform
        ? transform[j] * points[i] +
          transform[j + 1] * points[i + 1] +
          transform[j + 2] * points[i + 2] +
          transform[j + 3]
        : points[i + a];
      if (!Number.isFinite(v) || Math.abs(v) > 2 ** 31) throw Error("Invalid part placement");
      p[i + a] = a === 1 ? -v : v;
    }
  }
  return p;
}

function bounds(p) {
  const lo = [Infinity, Infinity, Infinity],
    hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i++) {
    const k = i % 3;
    lo[k] = Math.min(lo[k], p[i]);
    hi[k] = Math.max(hi[k], p[i]);
  }
  return { center: lo.map((v, i) => (v + hi[i]) / 2), size: difference(hi, lo) };
}

function camera(board, angle) {
  const { center, size } = bounds(board);
  const radius = Math.max(0.1, Math.hypot(...size) / 2);
  const distance = (radius * 1.05) / Math.sin(HALF_FOV);
  // Preserve the panel's 30° initial position as the native fit pose.
  const yaw = 0.6 + ((angle - 30) * Math.PI) / 180;
  const c = Math.cos(yaw),
    s = Math.sin(yaw),
    cp = Math.cos(0.7),
    sp = Math.sin(0.7);
  return {
    center,
    distance,
    near: Math.max(0.1, distance * 0.02),
    right: [c, s, 0],
    up: [-sp * s, sp * c, cp],
    forward: [-cp * s, cp * c, -sp],
  };
}

// The old standalone API also accepts bare {n, mesh} diagnostics (no plot
// envelope, hence no native viewer). Keep its orthographic RGB/depth contract.
function orthographic(board, angle) {
  const a = (angle * Math.PI) / 180;
  const c = Math.cos(a),
    s = Math.sin(a);
  for (let i = 0; i < board.length; i += 3) {
    const x = board[i],
      y = -board[i + 1],
      z = board[i + 2];
    const v = x * s + y * c;
    board[i] = x * c - y * s;
    board[i + 1] = v * 0.6 - z * 0.8;
    board[i + 2] = v * 0.8 + z * 0.6;
  }
  const { center, size } = bounds(board);
  const scale = 0.94 * Math.min(W / size[0], H / size[1]);
  if (!Number.isFinite(scale)) throw Error("Empty plot");
  for (let i = 0; i < board.length; i += 3) {
    board[i] = W / 2 + (board[i] - center[0]) * scale;
    board[i + 1] = H / 2 + (board[i + 1] - center[1]) * scale;
    board[i + 2] += 1 - center[2] + size[2];
  }
}

function project(p, normals, cam) {
  for (let j = 0; j < p.length; j += 3) {
    const d = difference(p.subarray(j, j + 3), cam.center);
    const z = cam.distance + dot(d, cam.forward);
    // A fitted board always lies well beyond the near plane. Do not project
    // an invalid or camera-crossing component through the eye.
    if (z < cam.near) throw Error("Component outside fitted mesh view");
    const x = W / 2 + (dot(d, cam.right) * FOCAL) / z;
    const y = H / 2 - (dot(d, cam.up) * FOCAL) / z;
    p[j] = Math.round(x * 16) / 16;
    p[j + 1] = Math.round(y * 16) / 16;
    p[j + 2] = 1 / z;
    const n = normals.subarray(j, j + 3);
    normals.set([dot(n, cam.right), dot(n, cam.up), dot(n, cam.forward)], j);
  }
}

// Linear-light material model from the native software renderer, including
// its GGX highlights, studio reflection and soldermask clear coat.
const lights = [
  [unit(-0.55, 0.75, -0.65), 1.55],
  [unit(0.85, 0.25, -0.35), 0.85],
  [unit(-0.35, -0.45, 0.82), 0.38],
];
const skyKey = unit(-0.42, 0.68, 0.6),
  skyFill = unit(0.82, 0.28, 0.5),
  skyLower = unit(0, -0.78, 0.62);
function estimate(r, g, b) {
  const hi = Math.max(r, g, b),
    lo = Math.min(r, g, b);
  if (hi < 0.12 && hi - lo < Math.max(0.015, hi * 0.45)) return [0.52, 0, 0.18];
  if (lo > 0.85) return [0.72, 0, 0.06];
  if (r > 0.18 && g > r * 0.5 && g < r * 1.02 && b < g * 0.5) return [0.16, 0.96, 0];
  if (r > 0.22 && g > r * 0.22 && g <= r * 0.5 && b < g * 0.5) return [0.2, 0.94, 0];
  if (hi - lo < hi * 0.16 && lo > 0.18 && hi < 0.9) return [0.22, 0.9, 0];
  if (r > b * 1.25 && g > b * 1.12 && r > 0.06) return [0.76, 0, 0];
  if (hi - lo > Math.max(0.015, hi * 0.28)) return [0.32, 0, 0.45];
  return [0.55, 0, 0];
}
function material(color) {
  const base = [((color >>> 16) & 255) / 255, ((color >>> 8) & 255) / 255, (color & 255) / 255];
  const alpha = 1 - (color >>> 24) / 255;
  const m = estimate(...base);
  const [rough, metal, coat] = alpha < 1 && m[0] < 0.74 ? [0.26, 0, 1] : m;
  return { base, rough, metal, coat, alpha, f0: base.map((v) => 0.04 + (v - 0.04) * metal) };
}
function smooth(a, b, x) {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
function studio(q, rough, metal) {
  const power = 180 - 176 * rough * rough;
  const strip =
    smooth(0.08, 0.36 + rough * 0.25, q[1]) *
    smooth(0.92, 0.58 - rough * 0.18, q[1]) *
    smooth(-0.75, -0.15, q[0]) *
    smooth(0.85, 0.25, q[0]);
  const key = Math.max(dot(q, skyKey), 0) ** power;
  const fill = Math.max(dot(q, skyFill), 0) ** (power * 0.55);
  const lower = Math.max(dot(q, skyLower), 0) ** (18 - 15.5 * rough) * 0.42;
  const face = Math.max(q[2], 0) ** (12 - 10 * rough) * 0.52 * (0.16 + 0.84 * metal);
  const b =
    (0.08 + 0.14 * smooth(-0.55, 0.1, q[1]) + 0.52 * strip + 0.45 * smooth(0.65, 0.92, q[1])) *
    (0.22 + 0.78 * metal);
  return [
    b + 1.75 * key + 0.72 * fill + 0.55 * lower + 0.86 * face,
    b + 1.68 * key + 0.82 * fill + 0.58 * lower + 0.83 * face,
    b + 1.56 * key + 0.96 * fill + 0.62 * lower + 0.78 * face,
  ];
}
function shade(n, v, { base, rough, metal, coat, f0 }) {
  if (dot(n, v) < 0) n = [-n[0], -n[1], -n[2]];
  const nv = Math.max(dot(n, v), 0);
  const ambient =
    (1 - metal) *
    ((rough >= 0.7 ? 0.72 : 0.3) + 0.12 * Math.max(n[1], 0) + 0.06 * Math.max(-n[1], 0));
  const rgb = [base[0] * ambient, base[1] * ambient, base[2] * ambient];
  const k = (rough + 1) ** 2 / 8,
    a2 = rough ** 4,
    view = Math.max(nv, 0.001);
  for (const [l, intensity] of lights) {
    const nl = dot(n, l);
    if (nl <= 0) continue;
    const h = unit(v[0] + l[0], v[1] + l[1], v[2] + l[2]);
    const d = Math.max(dot(n, h), 0) ** 2 * (a2 - 1) + 1;
    const distribution = a2 / Math.max(Math.PI * d * d, 0.0001);
    const geometry = (nl / (nl * (1 - k) + k)) * (view / (view * (1 - k) + k));
    const spec = (distribution * geometry) / Math.max(4 * nl * view, 0.001);
    const fresnel = (1 - Math.max(dot(v, h), 0)) ** 5;
    for (let i = 0; i < 3; i++) {
      const f = f0[i] + (1 - f0[i]) * fresnel;
      rgb[i] += intensity * nl * ((base[i] * (1 - metal) * (1 - f)) / Math.PI + f * spec);
    }
  }
  const q = [2 * nv * n[0] - v[0], 2 * nv * n[1] - v[1], v[2] - 2 * nv * n[2]];
  const env = studio(q, rough, metal);
  const gloss = coat ? studio(q, 0.12, 0) : null;
  const fresnel = (1 - nv) ** 5;
  for (let i = 0; i < 3; i++) {
    rgb[i] += env[i] * (f0[i] + (1 - f0[i]) * fresnel) * (1 - rough * 0.35);
    if (gloss) rgb[i] += gloss[i] * (0.048 + 0.952 * fresnel) * coat * 0.95;
    rgb[i] /= 1 + Math.max(0, rgb[i] - 0.8) * 0.28;
  }
  return rgb;
}

function toLinear(byte) {
  const x = byte / 255;
  return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
}
const srgb = Uint8Array.from({ length: 4096 }, (_, i) => {
  const x = i / 4095;
  return Math.round(255 * (x <= 0.0031308 ? x * 12.92 : 1.055 * x ** (1 / 2.4) - 0.055));
});
function backdrop(light) {
  const top = (light ? [245, 246, 248] : [77, 83, 94]).map(toLinear);
  const bottom = (light ? [225, 228, 233] : [53, 58, 67]).map(toLinear);
  return Array.from({ length: H }, (_, y) =>
    top.map((v, k) => v + (bottom[k] - v) * ((y + 0.5) / H)),
  );
}

function visibility() {
  return { depth: new Float32Array(W * H), id: new Uint32Array(W * H) };
}
function intersect(p, a, b, y) {
  return p[a] + (p[b] - p[a]) * ((y - p[a + 1]) / (p[b + 1] - p[a + 1]));
}

// Scan the covered spans, not the whole bounding box of every thin diagonal
// trace. The shared right edge is included and the left excluded. Reciprocal
// distance is affine in screen space even for two intersecting triangles.
function rasterize(p, colors) {
  const opaque = visibility();
  let translucent;
  let remaining = 64_000_000;
  for (let t = 0; t < colors.length; t++) {
    const i = 9 * t;
    const ax = p[i],
      ay = p[i + 1],
      az = p[i + 2];
    const bx = p[i + 3] - ax,
      by = p[i + 4] - ay,
      bz = p[i + 5] - az;
    const cx = p[i + 6] - ax,
      cy = p[i + 7] - ay,
      cz = p[i + 8] - az;
    const area = bx * cy - by * cx;
    if (!area) continue;
    const gx = (bz * cy - cz * by) / area,
      gy = (cz * bx - bz * cx) / area;
    const [lo, mid, hi] = [i, i + 3, i + 6].sort((a, b) => p[a + 1] - p[b + 1]);
    const top = Math.max(0, Math.ceil(p[lo + 1] - 0.5));
    const bottom = Math.min(H, Math.ceil(p[hi + 1] - 0.5));
    const target = colors[t] >>> 24 ? (translucent ??= visibility()) : opaque;
    for (let y = top; y < bottom; y++) {
      const sy = y + 0.5;
      const start = intersect(p, lo, hi, sy);
      const end = sy < p[mid + 1] ? intersect(p, lo, mid, sy) : intersect(p, mid, hi, sy);
      const left = Math.max(0, Math.floor(Math.min(start, end) - 0.5) + 1);
      const right = Math.min(W - 1, Math.floor(Math.max(start, end) - 0.5));
      remaining -= 1 + Math.max(0, right - left + 1);
      if (remaining < 0) throw Error("Mesh exceeds preview work limit");
      const row = az + gy * (sy - ay);
      for (let x = left; x <= right; x++) {
        const j = y * W + x;
        const depth = Math.fround(row + gx * (x + 0.5 - ax));
        if (depth <= target.depth[j]) continue;
        target.id[j] = t + 1;
        target.depth[j] = depth;
      }
    }
  }
  return { opaque, translucent };
}

function normalAt(i, x, y, p, n) {
  // Perspective-correct corner weights. Divide by the sum implicitly when
  // normalizing (the signed winding is immaterial for two-sided lighting).
  const ax = p[i] - x,
    ay = p[i + 1] - y;
  const bx = p[i + 3] - x,
    by = p[i + 4] - y;
  const cx = p[i + 6] - x,
    cy = p[i + 7] - y;
  const a = (bx * cy - by * cx) * p[i + 2];
  const b = (cx * ay - cy * ax) * p[i + 5];
  const c = (ax * by - ay * bx) * p[i + 8];
  return unit(
    n[i] * a + n[i + 3] * b + n[i + 6] * c,
    n[i + 1] * a + n[i + 4] * b + n[i + 7] * c,
    n[i + 2] * a + n[i + 5] * b + n[i + 8] * c,
  );
}
function render(p, n, colors, light) {
  const { opaque, translucent } = rasterize(p, colors);
  const bg = backdrop(light);
  const canvas = createCanvas(WIDTH, HEIGHT);
  const ctx = canvas.getContext("2d");
  const image = ctx.createImageData(WIDTH, HEIGHT);
  const cache = new Map();
  function surface(t, x, y, under) {
    const color = colors[t];
    let m = cache.get(color);
    if (!m) {
      m = material(color);
      if (!n) m.base = m.base.map((v) => toLinear(v * 255));
      cache.set(color, m);
    }
    if (!n) return m.base;
    const rgb = shade(normalAt(t * 9, x, y, p, n), unit(W / 2 - x, y - H / 2, -FOCAL), m);
    if (under) for (let k = 0; k < 3; k++) rgb[k] = under[k] + (rgb[k] - under[k]) * m.alpha;
    return rgb;
  }
  const sum = [0, 0, 0];
  for (let y = 0, out = 0; y < H; y += 2) {
    for (let x = 0; x < W; x += 2) {
      sum.fill(0);
      for (let sample = 0; sample < 4; sample++) {
        const sx = x + (sample & 1),
          sy = y + (sample >> 1),
          j = sy * W + sx;
        let c = opaque.id[j] ? surface(opaque.id[j] - 1, sx + 0.5, sy + 0.5) : bg[sy];
        if (translucent && translucent.depth[j] > opaque.depth[j])
          c = surface(translucent.id[j] - 1, sx + 0.5, sy + 0.5, c);
        for (let k = 0; k < 3; k++) sum[k] += c[k];
      }
      for (let k = 0; k < 3; k++)
        image.data[out++] = srgb[Math.min(4095, Math.round(sum[k] * (4095 / 4)))];
      image.data[out++] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);
  return canvas.toBuffer("image/png");
}

export function solid(frame, angle, light, reader) {
  const parts = frame.partFrames ?? [];
  if (!Array.isArray(parts) || parts.length > MAX_TRIANGLES || !Number.isFinite(angle))
    throw Error("Invalid mesh preview");
  const board = decode(frame, reader);
  let total = board.n;
  for (const part of parts) {
    if (!(part?.at instanceof Uint8Array) || !part.at.length || part.at.length % 48)
      throw Error("Invalid part placement");
    if (
      !Number.isInteger(part.n) ||
      part.n < 1 ||
      (total += part.n * (part.at.length / 48)) > MAX_TRIANGLES
    )
      throw Error("Missing or oversized mesh");
  }
  const boardPoints = place(board.points);
  const bare = frame.key == null && frame.t == null && !parts.length && !frame.faces;
  const cam = bare ? null : camera(boardPoints, angle);
  const p = new Float64Array(total * 9);
  const normals = cam ? new Float32Array(total * 9) : null;
  const colors = new Uint32Array(total);
  let offset = 0;
  function add(model, positions) {
    p.set(positions, offset * 9);
    colors.set(model.colors, offset);
    if (cam) normals.set(smoothNormals(positions, model.groups), offset * 9);
    offset += model.n;
  }
  add(board, boardPoints);
  for (const part of parts) {
    const model = decode(part, reader);
    const at = new DataView(part.at.buffer, part.at.byteOffset, part.at.byteLength);
    for (let i = 0; i < at.byteLength; i += 48) {
      const transform = Array.from({ length: 12 }, (_, j) => at.getFloat32(i + j * 4, true));
      add(model, place(model.points, transform));
    }
  }
  if (cam) project(p, normals, cam);
  else orthographic(p, angle);
  const detail = parts.length ? `${parts.length} part frames` : "board only";
  return {
    png: render(p, normals, colors, light),
    label: `3D · ${total} triangles · ${detail}, not a fit check`,
  };
}
