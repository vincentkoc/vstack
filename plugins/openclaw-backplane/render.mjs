import { createRequire } from "node:module";
import { createCanvas, GlobalFonts } from "@napi-rs/canvas";
const resolve = createRequire(import.meta.url).resolve;
GlobalFonts.registerFromPath(resolve("dejavu-fonts-ttf/ttf/DejaVuSans.ttf"), "Backplane Sans");

// Backplane data/1: each fresh plot chunk has its own running coordinate pair.
function reader(bytes) {
  if (!(bytes instanceof Uint8Array)) throw Error("Missing binary plot data");
  let i = 0;
  function next() {
    let value = 0;
    for (let shift = 0; shift <= 28; shift += 7) {
      const b = bytes[i++];
      if (b === undefined || (shift === 28 && b > 15)) throw Error("Invalid plot integer");
      value += (b & 127) * 2 ** shift;
      if (b < 128) return value;
    }
  }
  function delta() {
    const u = next();
    return (u >>> 1) ^ -(u & 1);
  }
  return { next, delta, more: () => i < bytes.length };
}

function sheet(title) {
  const canvas = createCanvas(1200, 800);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#101921";
  ctx.fillRect(0, 0, 1200, 800);
  ctx.fillStyle = "#79ead0";
  ctx.font = 'bold 23px "Backplane Sans"';
  ctx.fillText(title, 36, 45, 1120);
  ctx.fillStyle = "#91a8b9";
  ctx.font = '18px "Backplane Sans"';
  ctx.fillText("BACKPLANE   /   PREVIEW ONLY", 36, 775);
  return { ctx, png: () => canvas.toBuffer("image/png") };
}

function viewport() {
  let left = Infinity,
    top = Infinity,
    right = -Infinity,
    bottom = -Infinity;
  return {
    include(x, y) {
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    },
    fit(ctx) {
      const scale = Math.min(1100 / (right - left), 630 / (bottom - top));
      if (!Number.isFinite(scale) || scale <= 0) throw Error("Empty plot");
      ctx.translate(600, 402);
      ctx.scale(scale, scale);
      ctx.translate(-(left + right) / 2, -(top + bottom) / 2);
      return scale;
    },
  };
}

function color(c) {
  return "#" + (c & 0xffffff).toString(16).padStart(6, "0");
}

function drawing(frame, kind, layer) {
  if (!Array.isArray(frame.cs) || frame.cs.length > 16000)
    throw Error("Missing or oversized drawing");
  const bounds = viewport();
  const paths = [];
  const layers = new Set();
  let points = 0;
  for (const chunk of frame.cs) {
    if (
      !chunk ||
      !Number.isInteger(chunk.l) ||
      ![0, 1, 2].includes(chunk.m) ||
      !Number.isInteger(chunk.c) ||
      !Number.isInteger(chunk.w) ||
      chunk.w < 0 ||
      chunk.w > 1e7
    )
      throw Error("Incomplete drawing; request a fresh frame");
    layers.add(chunk.l);
    if (layer != null && layer !== chunk.l) continue;
    const r = reader(chunk.d);
    let x = 0,
      y = 0;
    while (r.more()) {
      r.next(); // information index
      const count = chunk.m === 2 ? 1 : r.next();
      points += count;
      if (!count || points > 800000 || paths.length >= 100000)
        throw Error("Invalid or oversized drawing");
      const xy = [];
      for (let j = 0; j < count; j++) {
        x = (x + r.delta()) | 0;
        y = (y + r.delta()) | 0;
        bounds.include(x, y);
        xy.push(x, y);
      }
      paths.push({ chunk, xy });
    }
  }
  const { ctx, png } = sheet(
    `${kind === "board" ? "PCB" : "Schematic"}   /   ${layer == null ? "composite" : `layer ${layer}`}`,
  );
  const scale = bounds.fit(ctx);
  ctx.lineJoin = ctx.lineCap = "round";
  for (const { chunk, xy } of paths) {
    ctx.fillStyle = ctx.strokeStyle = color(chunk.c);
    ctx.globalAlpha = (chunk.a ?? 255) / 255;
    ctx.lineWidth = Math.max(1 / scale, chunk.w);
    ctx.beginPath();
    if (xy.length === 2) {
      ctx.arc(xy[0], xy[1], ctx.lineWidth / 2, 0, 2 * Math.PI);
      ctx.fill();
    } else {
      ctx.moveTo(xy[0], xy[1]);
      for (let i = 2; i < xy.length; i += 2) ctx.lineTo(xy[i], xy[i + 1]);
      if (chunk.m === 0) {
        ctx.closePath();
        ctx.fill();
      } else ctx.stroke();
    }
  }
  return {
    png: png(),
    layers: [...layers].sort((a, b) => a - b),
    label: `${kind} · ${paths.length} paths`,
  };
}

function solid({ n, mesh }, angle) {
  if (!Number.isInteger(n) || n < 1 || n > 180000 || mesh?.length < 10 * n)
    throw Error("Missing or oversized mesh");
  const r = reader(mesh);
  const bounds = viewport();
  const tris = [];
  const a = (angle * Math.PI) / 180,
    cos = Math.cos(a),
    sin = Math.sin(a);
  let rgb = 0,
    x = 0,
    y = 0,
    z = 0;
  for (let i = 0; i < n; i++) {
    rgb ^= r.next();
    const vertices = [];
    for (let j = 0; j < 3; j++) {
      x = (x + r.delta()) | 0;
      y = (y + r.delta()) | 0;
      z = (z + r.delta()) | 0;
      const u = x * cos - y * sin,
        v = x * sin + y * cos;
      const h = v * 0.6 - z * 0.8;
      const depth = v * 0.8 + z * 0.6;
      bounds.include(u, h);
      vertices.push(u, h, depth);
    }
    tris.push({ rgb, vertices });
  }
  if (r.more()) throw Error("Unexpected trailing mesh data");
  const { ctx, png } = sheet(`3D   /   projected mesh   /   ${angle}°`);
  bounds.fit(ctx);
  rasterize(ctx, tris);
  return { png: png(), label: `3D · ${n} triangles · board only, not a fit check` };
}

function intersect(p, q, y) {
  return p[0] + (q[0] - p[0]) * ((y - p[1]) / (q[1] - p[1]));
}

// Long, overlapping PCB faces can hide one another in different orders at
// opposite ends. Compare depth at the pixel center, not the face centroid.
function rasterize(ctx, tris) {
  const { width, height } = ctx.canvas;
  const { a, d, e, f } = ctx.getTransform();
  const image = ctx.getImageData(0, 0, width, height);
  const depths = new Float64Array(width * height).fill(-Infinity);
  // Bound the work even for an input made entirely of screen-sized faces.
  let remaining = 64_000_000;
  for (const { rgb, vertices } of tris) {
    const [x0, y0, z0, x1, y1, z1, x2, y2, z2] = vertices;
    const ax = a * x0 + e, ay = d * y0 + f;
    const bx = a * x1 + e, by = d * y1 + f;
    const cx = a * x2 + e, cy = d * y2 + f;
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (!area) continue;
    // A thin diagonal trace may span the entire canvas but cover few pixels.
    // Intersect the scanline with the long edge and one of the short edges.
    const [lo, mid, hi] = [[ax, ay], [bx, by], [cx, cy]].sort((p, q) => p[1] - q[1]);
    const top = Math.max(0, Math.ceil(lo[1] - 0.5));
    const bottom = Math.min(height, Math.ceil(hi[1] - 0.5));
    for (let y = top; y < bottom; y++) {
      const center = y + 0.5;
      const start = intersect(lo, hi, center);
      const end = center < mid[1] ? intersect(lo, mid, center) : intersect(mid, hi, center);
      const left = Math.max(0, Math.ceil(Math.min(start, end) - 0.5));
      const right = Math.min(width - 1, Math.floor(Math.max(start, end) - 0.5));
      remaining -= 1 + Math.max(0, right - left + 1);
      if (remaining < 0) throw Error("Mesh exceeds preview work limit");
      const dy = center - ay;
      for (let x = left; x <= right; x++) {
        const dx = x + 0.5 - ax;
        const u = (dx * (cy - ay) - dy * (cx - ax)) / area;
        const v = (dy * (bx - ax) - dx * (by - ay)) / area;
        const depth = z0 + u * (z1 - z0) + v * (z2 - z0);
        const i = y * width + x;
        if (depth <= depths[i]) continue;
        depths[i] = depth;
        image.data[4 * i] = (rgb >>> 16) & 255;
        image.data[4 * i + 1] = (rgb >>> 8) & 255;
        image.data[4 * i + 2] = rgb & 255;
      }
    }
  }
  ctx.putImageData(image, 0, 0);
}

export function renderPlot(frame, { kind, layer, angle = 30 }) {
  if (!frame || frame.none) throw Error("No plot available");
  return kind === "3d" ? solid(frame, angle) : drawing(frame, kind, layer);
}

// Only chart an explicitly reported simulation, never infer samples from prose or a status dot.
export function simulation(entries, signalName) {
  const entry = entries.findLast(
    (row) => row.kind === "assistant" && typeof row.text === "string" && row.text.trim(),
  );
  const text = entry?.text?.trim();
  if (!text || text.length > 512000) throw Error("No bounded simulation report");
  const json = text.match(/```json\s*([\s\S]*?)```/i)?.[1] ?? text;
  let result;
  try {
    result = JSON.parse(json);
  } catch {
    throw Error("Ask Backplane for the kicad_sim JSON result with waves");
  }
  const run = result?.results?.findLast?.((row) => row?.run)?.run ?? result?.run;
  const waves = run?.waves;
  const name = signalName ?? Object.keys(waves ?? {})[0];
  if (!name || name.length > 96 || !Object.hasOwn(waves ?? {}, name))
    throw Error("Missing signal in latest result");
  const wave = waves[name];
  const ac = Array.isArray(wave?.f);
  const x = ac ? wave.f : wave?.x,
    y = ac ? wave.db : wave?.y;
  if (
    !Array.isArray(x) ||
    !Array.isArray(y) ||
    x.length !== y.length ||
    x.length < 2 ||
    x.length > 400 ||
    !x.every((v, i) => Number.isFinite(v) && (!ac || v > 0) && (!i || v >= x[i - 1])) ||
    !y.every(Number.isFinite)
  )
    throw Error("Invalid waveform");
  const t = ac ? x.map(Math.log10) : x;
  const lo = Math.min(...y),
    hi = Math.max(...y);
  const dx = t.at(-1) - t[0],
    dy = hi - lo;
  if (!(dx > 0) || !Number.isFinite(dx + dy)) throw Error("Invalid waveform range");
  const { ctx, png } = sheet(
    `Reported simulation   /   ${name.replace(/[\p{C}]/gu, "")}   /   ${ac ? "dB vs Hz (log)" : "y vs x"}   /   ${x.length} samples`,
  );
  ctx.strokeStyle = "#364753";
  ctx.lineWidth = 1;
  for (let i = 0; i <= 4; i++) {
    const f = i / 4;
    ctx.beginPath();
    ctx.moveTo(150, 100 + f * 560);
    ctx.lineTo(1110, 100 + f * 560);
    ctx.stroke();
    const t0 = t[0] + f * dx;
    ctx.fillText((hi - f * dy).toPrecision(4), 24, 107 + f * 560, 115);
    ctx.fillText((ac ? 10 ** t0 : t0).toPrecision(4), 130 + f * 960, 704, 100);
  }
  ctx.strokeStyle = "#79ead0";
  ctx.lineWidth = 3;
  ctx.beginPath();
  t.forEach((v, i) =>
    ctx.lineTo(150 + 960 * ((v - t[0]) / dx), dy ? 100 + 560 * ((hi - y[i]) / dy) : 380),
  );
  ctx.stroke();
  return {
    png: png(),
    label: `Reported simulation · ${x.length} samples · not independently verified`,
    entryId: entry.id,
  };
}
