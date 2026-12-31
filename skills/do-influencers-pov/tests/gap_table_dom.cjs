#!/usr/bin/env node
// jsdom runtime check for a rendered do-influencers-pov HTML file.
// Usage: JSDOM_PATH=/path/to/node_modules/jsdom node gap_table_dom.cjs RENDERED.html
// Drives the TL;DR + Current-vs-Gaps table (track tabs, status pills, sort, stage filter, reset, Esc)
// and prints a JSON report. Exits 1 on any failed expectation, 3 when jsdom cannot be loaded.
"use strict";

const fs = require("fs");

let jsdom;
try {
  jsdom = require(process.env.JSDOM_PATH || "jsdom");
} catch (err) {
  process.stderr.write(`jsdom unavailable: ${err.message}\n`);
  process.exit(3);
}

const { JSDOM, VirtualConsole } = jsdom;
const html = fs.readFileSync(process.argv[2], "utf8");
const errors = [];
const failures = [];
const vc = new VirtualConsole();
vc.on("jsdomError", (e) => errors.push(String((e && e.message) || e)));
vc.on("error", (e) => errors.push(String(e)));

const dom = new JSDOM(html, {
  runScripts: "dangerously",
  pretendToBeVisual: true,
  virtualConsole: vc,
  beforeParse(window) {
    window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    window.HTMLElement.prototype.scrollIntoView = function () {};
    window.HTMLElement.prototype.scrollTo = function () {};
  }
});

const win = dom.window;
const d = win.document;
const $ = (sel) => d.querySelector(sel);
const $$ = (sel) => Array.from(d.querySelectorAll(sel));
const check = (cond, msg) => { if (!cond) failures.push(msg); };
const data = JSON.parse($("#pov-data").textContent);
const gm = data.gap_map || null;

const visibleRows = () => $$("#gap-tbody tr.gap-row");
const visibleStages = () => visibleRows().map((tr) => tr.querySelector(".gap-stage-name").textContent);
const rowByStage = new Map(gm ? gm.rows.map((r) => [r.stage, r]) : []);
const countText = () => ($("#gap-count").classList.contains("hidden") ? "" : $("#gap-count").textContent.replace(/\s+/g, " ").trim());
const pill = (tone) => $(`#gap-status [data-tone="${tone}"]`);
const pillCount = (tone) => Number(pill(tone).querySelector(".seg-n").textContent);
const click = (node) => node.dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
const setSort = (value) => { const s = $("#gap-sort"); s.value = value; s.dispatchEvent(new win.Event("change", { bubbles: true })); };
const setQuery = (value) => { const s = $("#gap-search"); s.value = value; s.dispatchEvent(new win.Event("input", { bubbles: true })); };

const report = { errors, failures, tldr: {}, gap: null };

// ---- TL;DR: single-column list, mono index + bold headline + plain-English paragraph ----
const tldrItems = $$("#tldr-list .tldr-item");
report.tldr = {
  items: tldrItems.length,
  indices: tldrItems.map((li) => li.querySelector(".tldr-idx").textContent),
  withBody: tldrItems.filter((li) => li.querySelector(".tldr-lead") && li.querySelector(".tldr-body")).length
};
check(tldrItems.length === (data.tldr || []).length, "every tldr bullet renders as a .tldr-item");
check(report.tldr.indices.every((t, i) => t === String(i + 1).padStart(2, "0")), "tldr indices are 01, 02, 03…");

if (gm) {
  const total = gm.rows.length;
  const groups = [...new Set(gm.rows.map((r) => r.group).filter(Boolean))];
  const tones = new Set(gm.rows.map((r) => r.status_tone || "yellow"));
  const g = (report.gap = { total, groups, steps: {} });

  // ---- Structure: exactly 4 columns, benchmark folded under the stage name ----
  check($$("#gap-table colgroup col").length === 4, "table has exactly 4 <col>s");
  g.headers = $$("#gap-table thead th").map((th) => th.textContent);
  check(g.headers.length === 4, "table has exactly 4 header cells");
  check(g.headers[0] === "Stage & benchmark" && g.headers[3] === "Status & real gap", "first/last headers are Stage & benchmark / Status & real gap");
  check(visibleRows().length === total, "all rows visible initially");
  check(visibleRows().every((tr) => tr.children.length === 4), "every row has exactly 4 cells");
  check(!$$("#gap-tbody td.gap-bench").length, "no standalone benchmark column cells");
  const benchRows = gm.rows.filter((r) => r.benchmark).length;
  check($$("#gap-tbody td.gap-stage .gap-bench").length === benchRows, "benchmark sub-line sits inside the stage cell");
  check($$("#gap-tbody td.gap-real .st-pill").length === total, "every row has an inline status pill");
  check($$("#gap-tbody td.gap-bar-cell[data-label]").length === total * 2, "bar cells carry mobile data-labels");
  check($$("#gap-tbody tr.gap-group").length === groups.length, "one group divider per group in stage order");
  check(countText() === "", "count/reset line hidden when no filter is active");

  // ---- Status pills: All + one per present tone, in red/orange/yellow/green order ----
  const pillTones = $$("#gap-status .st-filter").map((b) => b.dataset.tone);
  g.pills = $$("#gap-status .st-filter").map((b) => b.textContent);
  check(pillTones[0] === "all" && pillTones.length === tones.size + 1, "status pills = All + present tones");
  check(pillTones.slice(1).join() === ["red", "orange", "yellow", "green"].filter((t) => tones.has(t)).join(), "status pills ordered red → green");
  check(pillCount("all") === total, "All pill counts every stage");

  // ---- Track tabs (only when 2+ groups) ----
  const tracksEl = $("#gap-tracks");
  if (groups.length >= 2) {
    check(!tracksEl.classList.contains("hidden"), "track tabs visible with 2+ groups");
    g.tracks = $$("#gap-tracks .gap-track").map((b) => b.textContent);
    const tab = $$("#gap-tracks .gap-track").find((b) => b.dataset.track === groups[0]);
    click(tab);
    const inGroup = gm.rows.filter((r) => r.group === groups[0]).length;
    g.steps.track = { visible: visibleRows().length, count: countText() };
    check(visibleRows().length === inGroup, "track tab filters to its group");
    check(visibleRows().every((tr) => tr.dataset.group === groups[0]), "track filter keeps only that group");
    check(countText() === `Showing ${inGroup} of ${total} stages · Reset`, "count line reads Showing X of N stages · Reset");
    check(pillCount("all") === inGroup, "status pill counts are faceted by track");
    click($('#gap-tracks [data-track="all"]'));
    check(visibleRows().length === total, "All tab restores every row");
  } else {
    check(tracksEl.classList.contains("hidden"), "track tabs hidden with < 2 groups");
  }

  // ---- Status filter ----
  const tone = pillTones[1];
  pill(tone).focus();
  click(pill(tone));
  const toneN = gm.rows.filter((r) => (r.status_tone || "yellow") === tone).length;
  g.steps.status = { tone, visible: visibleRows().length, count: countText() };
  check(visibleRows().length === toneN, `status pill ${tone} filters rows`);
  check(visibleRows().every((tr) => tr.dataset.tone === tone), `only ${tone} rows remain`);
  check(pill(tone).getAttribute("aria-pressed") === "true", "active status pill is aria-pressed");
  check(d.activeElement === pill(tone), "focus stays on the clicked pill after re-render");
  click(pill(tone));
  check(visibleRows().length === total, "clicking an active pill again clears it");

  // ---- Sort: metric sorts hide group dividers; stage order restores them ----
  const expectOrder = (fn) => gm.rows.map((r, i) => ({ r, i })).sort((a, b) => fn(a.r, b.r) || a.i - b.i).map((x) => x.r.stage).join("|");
  const sorts = {
    cliff: (a, b) => (b.primary_pct - b.secondary_pct) - (a.primary_pct - a.secondary_pct),
    open: (a, b) => a.secondary_pct - b.secondary_pct,
    closed: (a, b) => a.primary_pct - b.primary_pct
  };
  for (const [key, fn] of Object.entries(sorts)) {
    setSort(key);
    check(visibleStages().join("|") === expectOrder(fn), `sort ${key} orders rows correctly`);
    check($$("#gap-tbody tr.gap-group").length === 0, `sort ${key} hides group dividers`);
    check(countText() === `Showing ${total} of ${total} stages · Reset`, `sort ${key} shows the reset line`);
  }
  g.steps.cliffTop = (setSort("cliff"), visibleStages().slice(0, 3).map((st) => `${st} (${rowByStage.get(st).primary_pct}→${rowByStage.get(st).secondary_pct})`));
  check($("#gap-table").classList.contains("settled"), "bars stop re-animating after interaction");
  setSort("stage");
  check(visibleStages().join("|") === gm.rows.map((r) => r.stage).join("|"), "stage order restores source order");
  check($$("#gap-tbody tr.gap-group").length === groups.length, "stage order restores group dividers");

  // ---- Stage filter search ----
  const probe = gm.rows[0].stage.split(/\s+/)[0].toLowerCase();
  setQuery(probe.toUpperCase());
  const matchN = gm.rows.filter((r) => [r.num, r.group, r.stage, r.benchmark, r.status, r.gap].filter(Boolean).join(" ").toLowerCase().includes(probe)).length;
  g.steps.search = { probe, visible: visibleRows().length, count: countText() };
  check(visibleRows().length === matchN && matchN > 0, "stage filter matches case-insensitively");
  setQuery("zzzz-no-such-stage");
  check(visibleRows().length === 0 && $$("#gap-tbody tr.gap-empty").length === 1, "no-match shows a quiet empty row");

  // ---- Combined filters then Reset ----
  setQuery("");
  setSort("cliff");
  click(pill(tone));
  check(visibleRows().length === toneN && !$$("#gap-tbody tr.gap-group").length, "status + sort combine");
  click($("#gap-reset"));
  check(visibleRows().length === total, "Reset restores all rows");
  check($("#gap-sort").value === "stage" && $("#gap-search").value === "", "Reset restores sort + search");
  check(countText() === "", "Reset hides the count line");

  // ---- Print shows the full table (toolbar is hidden on paper), then restores the reader's filter ----
  click(pill(tone));
  win.dispatchEvent(new win.Event("beforeprint"));
  check(visibleRows().length === total, "beforeprint shows every stage");
  win.dispatchEvent(new win.Event("afterprint"));
  check(visibleRows().length === toneN, "afterprint restores the active filter");
  click($("#gap-reset"));

  // ---- Esc inside the stage filter clears it ----
  const search = $("#gap-search");
  search.focus();
  setQuery("zzzz");
  search.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  check(search.value === "" && visibleRows().length === total, "Esc clears the stage filter");

  // ---- Key takeaways heading above the 2x2 notes grid ----
  const notesWrap = $("#gap-notes-wrap");
  if ((gm.notes || []).length) {
    check(!notesWrap.classList.contains("hidden"), "notes wrapper visible when notes exist");
    check(notesWrap.querySelector(".gap-notes-label").textContent === "Key takeaways", "Key takeaways heading present");
    check($$("#gap-notes .struct-item").length === gm.notes.length, "every note renders");
  } else {
    check(notesWrap.classList.contains("hidden"), "notes wrapper hidden without notes");
  }
}

check(errors.length === 0, `no runtime errors (${errors.join("; ")})`);
process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
process.exit(failures.length ? 1 : 0);
