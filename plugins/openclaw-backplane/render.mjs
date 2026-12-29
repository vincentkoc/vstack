import { solid } from "./render-solid.mjs";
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

// Backplane v0.17.3: native/gpui/src/viewers/ae_theme.rs and
// assets/kicad/colors/american-embedded-{dark,light}.json, in plot layer order.
// The final entry in each list is the fallback for an unknown layer.
const palettes = {
  dark: {
    background: "#1e1e1e",
    board: [
      "96a0aa",
      "8fbcbb",
      "8fbcbb",
      "8fbcbb",
      "7eb8da",
      "7eb8da",
      "b48cb4",
      "c88cc8",
      "8cc8c8",
      "a0c8c8",
      "d4a574",
      "8fbcbb",
      "e07a5f",
      "8fbcbb",
      "e07a5f",
      "dca08c",
      "dcdcdc",
      "c8c8c8",
      "dcb4aa",
      "c8c8c8",
      "d4a574",
      "e07a5f",
      "c9a57c",
      "c8c8c8",
      "1e1e1e",
      "c8c8c8",
    ],
    schematic: [
      "c9a57c",
      "3c4146",
      "323237",
      "8fbcbb",
      "d4a574",
      "d4a574",
      "e07a5f",
      "e07a5f",
      "c8c8c8",
      "e07a5f",
      "c8c8c8",
      "8fbcbb",
      "7eb8da",
      "7eb8da",
      "8fbcbb",
      "99e1ff",
      "8fbcbb",
      "c8c8c8",
      "7eb8da",
      "d4a574",
      "7eb8da",
      "d4a574",
      "d4a574",
      "dc090d",
      "c8c8c8",
    ],
  },
  light: {
    background: "#f5f5f5",
    board: [
      "505a64",
      "3d7a7a",
      "3d7a7a",
      "002868",
      "002868",
      "002868",
      "785078",
      "8c508c",
      "287878",
      "3c7878",
      "8b6914",
      "3d7a7a",
      "bf0a30",
      "3d7a7a",
      "bf0a30",
      "b45050",
      "282828",
      "3c3c3c",
      "a06464",
      "3c3c3c",
      "8b6914",
      "bf0a30",
      "8b6914",
      "3c3c3c",
      "f5f5f5",
      "3c3c3c",
    ],
    schematic: [
      "8b6914",
      "e1e4e8",
      "ebebe6",
      "3d7a7a",
      "8b6914",
      "8b6914",
      "bf0a30",
      "bf0a30",
      "282828",
      "bf0a30",
      "282828",
      "3d7a7a",
      "002868",
      "002868",
      "3d7a7a",
      "bf0a30",
      "3d7a7a",
      "282828",
      "002868",
      "8b6914",
      "002868",
      "8b6914",
      "8b6914",
      "dc090d",
      "282828",
    ],
  },
};
const boardAlpha = [
  0,
  0,
  0,
  0.851,
  0,
  0.749,
  0.702,
  0.702,
  0.702,
  0.702,
  0.702,
  0.702,
  0.749,
  0.75,
  0,
  0,
  0.902,
  0,
  0,
  150 / 255,
  160 / 255,
  180 / 255,
  1,
  1,
  1,
];

function plotColor({ l, m, w, c, a = 255 }, palette, selected) {
  // A nonzero width on a fill is a custom-tint flag, not a stroke.
  // Legacy unframed PCB plots carry their own RGB; they do not identify a native palette.
  if (palette.explicit || (m === 0 && w !== 0))
    return [(c & 0xffffff).toString(16).padStart(6, "0"), a / 255];
  const { colors, schematic, light } = palette;
  const ink = colors[l] ?? colors.at(-1);
  if (!schematic) {
    const alpha = boardAlpha[l] ?? 90 / 255;
    return [ink, alpha || (selected && !a ? 1 : a / 255)];
  }
  if (l === 1) return [ink, light ? 0.8 : 0.6];
  if (l === 23) return [ink, 0.851];
  return [ink, l >= 24 ? 200 / 255 : 1];
}

// GPUI uses nonzero fill on normalized rings. Reverse the whole outline,
// not its sub-loops: holes in KiCad's fractured polygons must stay open.
function normalizeWinding(xy) {
  let area = 0;
  for (let i = 2; i + 3 < xy.length; i += 2) {
    area += (xy[i] - xy[0]) * (xy[i + 3] - xy[1]) - (xy[i + 1] - xy[1]) * (xy[i + 2] - xy[0]);
  }
  if (area < 0) {
    for (let i = 0, j = xy.length - 2; i < j; i += 2, j -= 2) {
      [xy[i], xy[j]] = [xy[j], xy[i]];
      [xy[i + 1], xy[j + 1]] = [xy[j + 1], xy[i + 1]];
    }
  }
}

function drawing(frame, kind, layer, light) {
  if (!Array.isArray(frame.cs) || frame.cs.length > 16000)
    throw Error("Missing or oversized drawing");
  const theme = light ? palettes.light : palettes.dark;
  const schematic = kind === "schematic";
  const palette = {
    explicit: !schematic && !frame.key && !frame.box,
    light,
    schematic,
    colors: schematic ? theme.schematic : theme.board,
  };
  let left = Infinity,
    top = Infinity,
    right = -Infinity,
    bottom = -Infinity;
  let countPaths = 0;
  const groups = [];
  const layers = new Set();
  let points = 0;
  for (const chunk of frame.cs) {
    if (
      !chunk ||
      !Number.isInteger(chunk.l) ||
      ![0, 1, 2].includes(chunk.m) ||
      !Number.isInteger(chunk.c) ||
      (chunk.a != null && (!Number.isInteger(chunk.a) || chunk.a < 0 || chunk.a > 255)) ||
      !Number.isInteger(chunk.w) ||
      chunk.w < 0 ||
      chunk.w > 1e7
    )
      throw Error("Incomplete drawing; request a fresh frame");
    layers.add(chunk.l);
    if (layer != null && layer !== chunk.l) continue;
    // Adjacent hash buckets for the same ink are a single shape. In
    // particular a translucent copper pour must not double-paint a seam.
    const [ink, alpha] = plotColor(chunk, palette, layer != null);
    const fill = chunk.m === 0;
    const key = [chunk.l, ink, alpha, fill, chunk.w].join(":");
    if (groups.at(-1)?.key !== key)
      groups.push({ key, ink, alpha, fill, width: chunk.w, paths: [] });
    const r = reader(chunk.d);
    let x = 0,
      y = 0;
    while (r.more()) {
      r.next(); // information index
      const count = chunk.m === 2 ? 1 : r.next();
      points += count;
      if (!count || points > 800000 || ++countPaths > 100000)
        throw Error("Invalid or oversized drawing");
      const xy = [];
      for (let j = 0; j < count; j++) {
        x = (x + r.delta()) | 0;
        y = (y + r.delta()) | 0;
        left = Math.min(left, x);
        top = Math.min(top, y);
        right = Math.max(right, x);
        bottom = Math.max(bottom, y);
        xy.push(x, y);
      }
      if (fill) {
        if (count < 3) throw Error("Invalid drawing polygon");
        normalizeWinding(xy);
      }
      groups.at(-1).paths.push(xy);
    }
  }
  if (!countPaths) throw Error("Empty plot");
  // Fit the hub's full sheet, not the currently visible marks. Selecting a
  // layer must not reframe a board. Unboxed drawings use their point bounds.
  if (frame.box != null) {
    if (
      !Array.isArray(frame.box) ||
      frame.box.length !== 4 ||
      !frame.box.every(Number.isSafeInteger)
    )
      throw Error("Invalid plot box");
    [left, top, right, bottom] = frame.box;
    if (right < left || bottom < top) throw Error("Invalid plot box");
  }
  const canvas = createCanvas(1200, 800);
  const { width, height } = canvas;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = theme.background;
  ctx.fillRect(0, 0, width, height);
  const scale =
    0.94 * Math.min(width / Math.max(1, right - left), height / Math.max(1, bottom - top));
  const px = (x) => width / 2 + (x - (left + right) / 2) * scale;
  const py = (y) => height / 2 + (y - (top + bottom) / 2) * scale;
  ctx.lineJoin = ctx.lineCap = "round";
  for (const group of groups) {
    if (!group.alpha) continue;
    ctx.fillStyle = ctx.strokeStyle = `#${group.ink}`;
    ctx.globalAlpha = group.alpha;
    ctx.lineWidth = Math.max(1, group.width * scale);
    ctx.beginPath();
    const dots = [];
    for (const xy of group.paths) {
      if (xy.length === 2 || (xy.length === 4 && xy[0] === xy[2] && xy[1] === xy[3])) {
        dots.push(xy);
        continue;
      }
      ctx.moveTo(px(xy[0]), py(xy[1]));
      for (let i = 2; i < xy.length; i += 2) ctx.lineTo(px(xy[i]), py(xy[i + 1]));
      if (group.fill) ctx.closePath();
    }
    if (group.fill) ctx.fill("nonzero");
    else ctx.stroke();
    // Skia drops zero-length paths even with round caps. Plot dots (vias,
    // junctions and drill holes) need their explicit filled disc.
    if (dots.length) {
      const radius = ctx.lineWidth / 2;
      ctx.beginPath();
      for (const [x, y] of dots) {
        ctx.moveTo(px(x) + radius, py(y));
        ctx.arc(px(x), py(y), radius, 0, 2 * Math.PI);
      }
      ctx.fill();
    }
  }
  return {
    png: canvas.toBuffer("image/png"),
    layers: [...layers].sort((a, b) => a - b),
    label: `${kind} · ${countPaths} paths`,
  };
}

export function renderPlot(frame, { kind, layer, angle = 30, theme = "dark" }) {
  if (!frame || frame.none) throw Error("No plot available");
  return kind === "3d"
    ? solid(frame, angle, theme === "light", reader)
    : drawing(frame, kind, layer, theme === "light");
}

// Only chart an explicitly reported simulation, never infer samples from prose or a status dot.
export function simulation(entries, signalName, theme = "dark") {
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
  const canvas = createCanvas(1200, 800);
  const ctx = canvas.getContext("2d");
  const light = theme === "light";
  const ink = light ? "#1b1d21" : "#d9dde4";
  const accent = light ? "#166c49" : "#62d09b";
  ctx.fillStyle = light ? "#fafaf8" : "#0d0f12";
  ctx.fillRect(0, 0, 1200, 800);
  ctx.font = '20px "Backplane Sans"';
  const left = 120,
    right = 1128,
    top = 74,
    bottom = 723;
  const unit = ac
    ? "dB"
    : run.analysis?.toLowerCase?.() === "tran" && /^[VI]\(/i.test(name)
      ? name[0].toUpperCase() === "V"
        ? "V"
        : "A"
      : "y";
  const time = !ac && run.analysis?.toLowerCase?.() === "tran";
  const dbGrid = ac && dy >= 8;
  const step = dbGrid ? Math.ceil(dy / 40) * 5 : 1;
  const low = dbGrid ? Math.floor(lo / step) * step : dy ? lo : lo - 1,
    high = dbGrid ? Math.ceil(hi / step) * step : dy ? hi : hi + 1;
  const intervals = dbGrid ? Math.round((high - low) / step) : 8;
  if (
    !Number.isFinite(high - low) ||
    !Number.isFinite(intervals) ||
    intervals < 1 ||
    intervals > 20
  )
    throw Error("Invalid grid");
  const X = (v) => left + ((v - t[0]) / dx) * (right - left);
  const Y = (v) => top + ((high - v) / (high - low)) * (bottom - top);
  function line(x1, y1, x2, y2, color) {
    ctx.strokeStyle = color;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  }
  function format(v) {
    return String(Number(v.toPrecision(4)));
  }
  function hz(v) {
    return v >= 1e6
      ? `${format(v / 1e6)} MHz`
      : v >= 1e3
        ? `${format(v / 1e3)} kHz`
        : `${format(v)} Hz`;
  }
  const grid = light ? "#cdd2d0" : "#323b43";
  ctx.fillStyle = ink;
  ctx.textAlign = "right";
  for (let i = 0; i <= intervals; i++) {
    const y0 = top + ((bottom - top) * i) / intervals;
    line(left, y0, right, y0, grid);
    ctx.fillText(format(high - ((high - low) * i) / intervals), left - 16, y0 + 7, 100);
  }
  ctx.fillText(unit, left - 16, 43);
  ctx.textAlign = "center";
  if (ac && dx >= 1.8 && dx <= 9) {
    for (let k = Math.floor(t[0]); k <= Math.floor(t.at(-1)); k++)
      for (let i = 1; i < 10; i++) {
        const v = k + Math.log10(i);
        if (v < t[0] || v > t.at(-1)) continue;
        line(X(v), top, X(v), bottom, i === 1 ? grid : light ? "#e9e9e6" : "#1b222a");
        if (i === 1) ctx.fillText(hz(10 ** k), X(v), bottom + 40, 106);
      }
  } else
    for (let i = 0; i <= 6; i++) {
      const v = t[0] + (dx * i) / 6;
      line(X(v), top, X(v), bottom, grid);
      ctx.fillText(ac ? hz(10 ** v) : `${format(v)} ${time ? "s" : "x"}`, X(v), bottom + 40, 115);
    }
  ctx.lineWidth = 3;
  ctx.strokeStyle = accent;
  ctx.beginPath();
  t.forEach((v, i) => ctx.lineTo(X(v), Y(y[i])));
  ctx.stroke();
  ctx.fillStyle = accent;
  ctx.textAlign = "left";
  ctx.fillText(name.replace(/[\p{C}]/gu, ""), left, 43, 760);
  const fc = run.measures?.fc;
  if (ac && Number.isFinite(fc) && fc >= x[0] && fc <= x.at(-1)) {
    ctx.lineWidth = 1.5;
    ctx.setLineDash([7, 5]);
    line(X(Math.log10(fc)), top, X(Math.log10(fc)), bottom, ink);
    ctx.fillStyle = ink;
    ctx.textAlign = "right";
    ctx.fillText(`fc = ${hz(fc)}`, right, 43);
  }
  return {
    png: canvas.toBuffer("image/png"),
    label: `Derived from reported simulation · ${x.length} samples · not independently verified`,
    entryId: entry.id,
  };
}
