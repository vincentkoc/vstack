#!/usr/bin/env python3
"""Unit and CLI regression tests for skills/do-influencers-pov/scripts/render.py (v5)."""

from __future__ import annotations

import base64
import copy
import glob
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SKILL_DIR = Path(__file__).resolve().parent.parent
SCRIPTS_DIR = SKILL_DIR / "scripts"
SAMPLE_JSON = SKILL_DIR / "examples" / "sample-pov.json"
TEMPLATE_HTML = SKILL_DIR / "assets" / "template.html"

sys.path.insert(0, str(SCRIPTS_DIR))
import render  # noqa: E402

GAP_DOM_SCRIPT = Path(__file__).resolve().parent / "gap_table_dom.cjs"


class SourcedViewTests(unittest.TestCase):
    def test_positions_and_watch_table_keep_sources_and_do_not_average(self) -> None:
        raw = json.loads(SAMPLE_JSON.read_text())
        first, second = [p["id"] for p in raw["people"][:2]]
        source = raw["sources"][0]
        raw["position_map"] = {
            "x_label": "First question?", "y_label": "Second question?", "method": "Selected statements.",
            "people": [dict(person_id=pid, x=x, y="skeptical", note=note, source_ids=[source["id"]])
                       for pid, x, note in [(first, "supportive", "Supports the claim."),
                                            (second, "skeptical", "Disagrees with the claim.")]],
            "organizations": [{"name": "Synthetic group", "person_ids": [first, second],
                               "logo_url": "https://example.com/logo.png"}],
        }
        raw["watch_table"] = {"title": "What to watch", "rows": [
            {"signal": "Test", "current": "10 GB", "test": "Measure elapsed time.", "source_ids": [source["id"]]},
        ]}
        checked = render.validate_pov(raw)
        org = checked["position_map"]["organizations"][0]
        self.assertEqual((org["x"], org["y"]), ("unclear", "skeptical"))
        exported = render.render_markdown(checked)
        self.assertIn("| Synthetic group | Unclear | Disagree |", exported)
        self.assertIn("| Test | 10 GB | Measure elapsed time. |", exported)
        self.assertIn(source["url"], exported)
        inlined = render.inline_avatars(checked, fetcher=lambda _: TINY_PNG)
        self.assertTrue(inlined["position_map"]["organizations"][0]["logo_url"].startswith("data:image/png;"))
        raw["watch_table"]["rows"][0]["source_ids"] = ["unknown"]
        with self.assertRaisesRegex(render.ValidationError, "known IDs"):
            render.validate_pov(raw)

    def _stance_raw(self) -> dict:
        raw = json.loads(SAMPLE_JSON.read_text())
        first, second = [p["id"] for p in raw["people"][:2]]
        sid = raw["sources"][0]["id"]
        raw["people"][0]["org_logo_url"] = "https://example.com/org.png"
        point = lambda pid, kind, **extra: dict(person_id=pid, kind=kind, note=f"Note for {pid}.", source_ids=[sid], **extra)
        raw["stance_views"] = {
            "spectrum": {"title": "Bullish or skeptical", "intro": "One line per group.", "left_label": "Skeptical",
                         "right_label": "Bullish", "groups": ["Investors", "Founders"],
                         "points": [point(first, "stated", group="Investors", score=90),
                                    point(second, "inferred", group="Founders", score=20)]},
            "lanes": {"title": "Where it runs", "intro": "By lane.",
                      "lanes": [{"label": "Device", "tone": "good"}, {"label": "Cloud", "tone": "danger"}],
                      "points": [point(first, "stated", lane=0, label="Local first"),
                                  point(second, "inferred", lane=1, label="Frontier API")]},
            "gap_ruler": {"title": "Gap", "intro": "Months behind.", "unit": "months", "max": 20,
                          "zones": [{"label": "close", "from": 0, "to": 4, "tone": "good"}],
                          "measured": [{"label": "Tracker", "from": 4, "to": 7, "note": "Measured.", "source_ids": [sid]}],
                          "camps": [{"label": "Close", "tone": "good", "points": [point(first, "stated", **{"from": 3, "to": 3, "label": "Three months"})]},
                                     {"label": "Behind", "tone": "danger", "points": [point(second, "stated", **{"from": 12, "to": 18, "label": "Widening", "trend": "widening"})]}]},
        }
        return raw

    def test_stance_views_validate_export_inline_and_render(self) -> None:
        raw = self._stance_raw()
        checked = render.validate_pov(raw)
        views = checked["stance_views"]
        self.assertEqual([p["score"] for p in views["spectrum"]["points"]], [90.0, 20.0])
        self.assertEqual(views["gap_ruler"]["camps"][1]["points"][0]["trend"], "widening")
        md = render.render_markdown(checked)
        self.assertIn("## Bullish or skeptical", md)
        self.assertIn("| Investors |", md)
        self.assertIn("| Device |", md)
        self.assertIn("Three months (3 months) | Their own call |", md)
        self.assertIn("Widening (12 to 18 months, widening)", md)
        self.assertIn("| Tracker | 4 to 7 months | Measured. |", md)
        self.assertNotIn("—", md)
        inlined = render.inline_avatars(checked, fetcher=lambda _: TINY_PNG)
        self.assertTrue(inlined["people"][0]["org_logo_url"].startswith("data:image/png;"))
        html_text = render.render_html(inlined, md, TEMPLATE_HTML)
        for hook in ('id="stance-spectrum"', 'id="stance-lanes"', 'id="stance-gap"', "renderSpectrum(views.spectrum)",
                     "lane-badge", "ruler-widening"):
            self.assertIn(hook, html_text)
        self.assertLess(html_text.index('id="tldr-section"'), html_text.index('id="stance-spectrum"'))
        self.assertLess(html_text.index('id="stance-spectrum"'), html_text.index('id="stance-gap"'))

    def test_stance_views_reject_bad_points(self) -> None:
        cases = [
            (lambda r: r["stance_views"]["spectrum"]["points"][0].update(group="Nobody"), "unknown group"),
            (lambda r: r["stance_views"]["spectrum"]["points"][0].update(score=140), "from 0 to 100"),
            (lambda r: r["stance_views"]["lanes"]["points"][0].update(lane=5), "lane index"),
            (lambda r: r["stance_views"]["lanes"]["points"][0].update(kind="guess"), "kind must be one of"),
            (lambda r: r["stance_views"]["gap_ruler"]["camps"][0]["points"][0].update(to=1), "from <= to"),
            (lambda r: r["stance_views"].update(radar={}), "unknown views"),
            (lambda r: r["stance_views"]["lanes"]["points"].append(dict(r["stance_views"]["lanes"]["points"][0])), "unique known people"),
        ]
        for mutate, message in cases:
            raw = self._stance_raw()
            mutate(raw)
            with self.subTest(message=message), self.assertRaisesRegex(render.ValidationError, message):
                render.validate_pov(raw)

    def test_em_dashes_rejected_unless_legacy_flag(self) -> None:
        raw = json.loads(SAMPLE_JSON.read_text())
        raw["tldr"] = ["Plain headline: This sentence has an em dash — inside it. Short."] + raw.get("tldr", [])[1:]
        with self.assertRaisesRegex(render.ValidationError, r"tldr\[0\] contains an em dash"):
            render.validate_pov(raw)
        render.validate_pov(raw, allow_em_dash=True)


def _find_node_and_jsdom() -> tuple[str | None, str | None]:
    """Locate node plus a jsdom package: $JSDOM_PATH, a global install, then an OpenClaw release checkout."""
    node = shutil.which("node")
    if not node:
        return None, None
    candidates = [os.environ.get("JSDOM_PATH", "")]
    probe = subprocess.run(
        [node, "-e", "process.stdout.write(require('path').dirname(require.resolve('jsdom/package.json')))"],
        capture_output=True,
        text=True,
        check=False,
    )
    if probe.returncode == 0:
        candidates.append(probe.stdout.strip())
    candidates.extend(sorted(glob.glob("/opt/openclaw/releases/*/node_modules/jsdom"), reverse=True))
    for cand in candidates:
        if cand and (Path(cand) / "package.json").is_file():
            return node, cand
    return node, None


TINY_PNG = (
    b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01"
    b"\x08\x06\x00\x00\x00\x1f\x15\xc4\x89\x00\x00\x00\nIDATx\x9cc\x00\x01"
    b"\x00\x00\x05\x00\x01\r\n-\xb4\x00\x00\x00\x00IEND\xaeB`\x82"
)
TINY_JPEG = b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00\xff\xd9"


class RenderUnitTests(unittest.TestCase):
    def setUp(self) -> None:
        self.sample = json.loads(SAMPLE_JSON.read_text(encoding="utf-8"))

    def _render_sample(self, payload: dict | None = None) -> tuple[dict, str, str]:
        pov = render.validate_pov(payload if payload is not None else self.sample)
        md = render.render_markdown(pov)
        return pov, md, render.render_html(pov, md, TEMPLATE_HTML)

    def test_markdown_keeps_examples_sources_and_grouped_gap_map(self) -> None:
        _, md, _ = self._render_sample()

        self.assertTrue(md.startswith("---\n"))
        self.assertIn('curator: "@vincent_koc"', md)
        self.assertIn("generated_at_utc: 2026-12-30T06:20:00Z", md)
        self.assertIn("**At a glance:** 20 takes · 19 voices · 4 themes · 4-stage map.", md)
        for heading in (
            "## TL;DR",
            "## Themes & Key Voices",
            "## Where They Agree (Consensus)",
            "## Where They Disagree (Fault Lines)",
            "## Current state vs. exact gaps (synthetic workflow)",
            "## All Sourced Takes",
            "## Sources",
            "## Evidence Gaps",
        ):
            self.assertIn(heading, md)
        self.assertIn("**Avery Lin**", md)
        self.assertNotIn("[[p-lin]]", md)

        # Collapsed-in-HTML examples are ALWAYS present in Copy Agent-Ready Markdown
        self.assertIn("| Topic | Synthesis | Example | Sources |", md)
        self.assertIn("| Fault Line | Divergent Takes | Example | Crux & Sources |", md)
        for blk in self.sample["agreements"] + self.sample["disagreements"]:
            if blk.get("example"):
                self.assertIn(blk["example"], md)
        # Full sources + evidence gaps live in Markdown (not in the visible HTML footer)
        for src in self.sample["sources"]:
            self.assertIn(src["url"], md)
        for gap in self.sample["evidence_gaps"]:
            self.assertIn(gap, md)

        # Grouped, numbered gap map rows + structural notes
        self.assertIn("| Group | Stage | Schema-first | Zero-config | Benchmark | Status & Real Gap |", md)
        self.assertIn("| Local workflow | **01 First-minute onboarding** | 48% | 92% |", md)
        self.assertIn("- **Hybrid convergence:** Infer once locally", md)

    def test_html_v5_header_hero_stats_and_flow_order(self) -> None:
        _, _, html_out = self._render_sample()

        # Topbar: "compiled by" + inline X mark + "vincentkoc" linking to x.com/vincent_koc; no page title in the bar
        byline = re.search(r'<a class="byline" href="https://x\.com/vincent_koc"[^>]*>(.*?)</a>', html_out, re.DOTALL)
        self.assertIsNotNone(byline)
        self.assertIn("<span>compiled by</span>", byline.group(1))
        self.assertIn("<svg", byline.group(1))
        self.assertIn("<b>vincentkoc</b>", byline.group(1))
        self.assertNotIn("brand-title", html_out)
        self.assertNotIn("topbar-title", html_out)

        # ONLY 3 borderless icon buttons: Print/PDF, Copy Markdown (check morph), animated Sun <-> Moon
        nav = re.search(r'<nav class="icon-actions"[^>]*>(.*?)</nav>', html_out, re.DOTALL)
        self.assertIsNotNone(nav)
        self.assertEqual(len(re.findall(r'<button\b[^>]*class="icon-btn"', nav.group(1))), 3)
        for marker in ('id="btn-pdf"', 'id="btn-copy-md"', "ic-check", 'id="btn-theme"', 'id="moon-mask"'):
            self.assertIn(marker, nav.group(1))
        self.assertIn('id="app" class="op overprint-night" data-theme="overprint-night"', html_out)
        self.assertIn('[data-theme="overprint-pop"]', html_out)

        # Friendly server-rendered h1 + compact stats strip (no bulky count sentence)
        self.assertIn('<h1 id="hero-title">What CLI Builders Really Think About Config Files (Synthetic)</h1>', html_out)
        self.assertIn("font-size: clamp(28px, 4vw, 42px);", html_out)
        stats = re.search(r'<p id="hero-stats" class="stats">(.*?)</p>', html_out, re.DOTALL)
        self.assertIsNotNone(stats)
        self.assertEqual(re.sub(r"<[^>]+>", "", stats.group(1)), "20 takes · 19 voices · 4 themes · 4-stage map")
        hero = re.search(r'<section class="hero"[^>]*>(.*?)</section>', html_out, re.DOTALL).group(1)
        self.assertNotIn("takes from", hero)
        self.assertNotIn("grouped by theme", html_out)

        # Flow: Topbar -> Hero + stats -> 1-line facepile -> TL;DR -> split views -> gap table -> themes -> Explore -> footer
        markers = [
            '<header class="topbar">',
            'id="hero-title"',
            'id="hero-stats"',
            'class="people-strip"',
            'id="tldr-section"',
            'class="nar-grid"',
            'id="gap-section"',
            'id="themes-heading"',
            'id="explore"',
            '<footer class="foot">',
        ]
        positions = [html_out.index(marker) for marker in markers]
        self.assertEqual(positions, sorted(positions))

        # Readability contract: 15px / 1.6 high-contrast var(--op-ink) prose
        self.assertIn("font: 400 15px/1.6 var(--op-sans);", html_out)
        for selector in (r"\.nar-item p", r"\.take-text"):
            self.assertRegex(
                html_out,
                selector + r"\s*\{[^}]*font-size:\s*15px;[^}]*line-height:\s*1\.6;[^}]*color:\s*var\(--op-ink\);",
            )

        # Self-contained offline guarantee
        self.assertIsNone(re.search(r"<script[^>]+src=", html_out, re.IGNORECASE))
        self.assertIsNone(re.search(r'<link[^>]+rel=["\']stylesheet["\'][^>]+href=["\']https?://', html_out, re.IGNORECASE))
        self.assertIsNone(re.search(r"@import\s+url\(", html_out, re.IGNORECASE))
        self.assertIn("prefers-reduced-motion: reduce", html_out)
        self.assertIn('event.key === "/"', html_out)
        self.assertIn('event.key === "Escape"', html_out)

    def test_html_v5_roomy_single_column_plain_english_tldr(self) -> None:
        _, _, html_out = self._render_sample()

        # One generous editorial column (no cramped 3-col grid), capped at a comfortable 820px measure
        self.assertRegex(
            html_out,
            r"\.tldr-list\s*\{[^}]*display:\s*grid;[^}]*grid-template-columns:\s*1fr;[^}]*max-width:\s*820px;",
        )
        self.assertNotRegex(html_out, r"\.tldr-list\s*\{[^}]*repeat\(3")
        # 32px mono index gutter, crisp bold headline, 15px / 1.65 ink paragraph, hairline between items only
        self.assertRegex(html_out, r"\.tldr-item\s*\{[^}]*grid-template-columns:\s*32px minmax\(0, 1fr\);")
        self.assertRegex(html_out, r"\.tldr-item \+ \.tldr-item\s*\{[^}]*border-top:\s*1px solid var\(--hair-soft\);")
        self.assertRegex(html_out, r"\.tldr-idx\s*\{[^}]*grid-row:\s*span 2;[^}]*font-family:\s*var\(--op-mono\);")
        lead = re.search(r"\.tldr-lead\s*\{([^}]*)\}", html_out).group(1)
        self.assertIn("font-weight: 700;", lead)
        self.assertIn("line-height: 1.32;", lead)
        self.assertIn("color: var(--op-ink);", lead)
        lead_px = float(re.search(r"font-size:\s*([\d.]+)px;", lead).group(1))
        self.assertTrue(16.5 <= lead_px <= 17.5, lead_px)
        self.assertRegex(
            html_out,
            r"\.tldr-body\s*\{[^}]*font-size:\s*15px;[^}]*line-height:\s*1\.65;[^}]*color:\s*var\(--op-ink\);",
        )
        self.assertNotRegex(html_out, r"\.tldr-item\s*\{[^}]*(background|box-shadow)")
        self.assertIn('padStart(2, "0")', html_out)
        # Headline split accepts longer plain-English leads; long lead-less bullets stay a calm paragraph
        self.assertIn("const TLDR_LEAD_MAX = 140;", html_out)
        self.assertIn('parts.body.length > TLDR_LEAD_MAX ? "tldr-body" : "tldr-lead"', html_out)

        # Sample models the guidance: "Headline: 2–3 plain-English sentences" with jargon explained
        self.assertEqual(len(self.sample["tldr"]), 3)
        for bullet in self.sample["tldr"]:
            lead_text, _, body = bullet.partition(":")
            self.assertTrue(0 < len(lead_text) <= 140, bullet)
            sentences = [x for x in re.split(r"(?<=[.!?])\s+", body.strip()) if x]
            self.assertTrue(2 <= len(sentences) <= 3, bullet)

    def test_html_v5_one_line_tight_spring_facepile_with_unclipped_tooltips(self) -> None:
        _, _, html_out = self._render_sample()

        def css_block(selector: str) -> str:
            match = re.search(r"(?m)^" + re.escape(selector) + r"\s*\{([^}]*)\}", html_out)
            self.assertIsNotNone(match, selector)
            return match.group(1)

        avatars = css_block(".avatars")
        self.assertIn("flex-wrap: nowrap;", avatars)
        self.assertIn("overflow-x: auto;", avatars)
        self.assertIn("scrollbar-width: none;", avatars)
        self.assertIn("mask-image:", avatars)
        self.assertNotIn("flex-wrap: wrap", css_block(".pile"))

        btn = css_block(".av-btn")
        self.assertIn("width: 40px;", btn)
        self.assertIn("margin-left: -8px;", btn)
        self.assertIn("var(--spring)", btn)
        self.assertIn("--spring: cubic-bezier(0.34, 1.56, 0.64, 1);", html_out)
        self.assertIn("transform: translateY(-6px) scale(1.22);", css_block(".av-btn:is(:hover, :focus-visible)"))
        self.assertIn(".av-btn:has(+ .av-btn:is(:hover, :focus-visible))", html_out)
        self.assertIn(".av-btn:is(:hover, :focus-visible) + .av-btn", html_out)
        self.assertIn("border: 2px solid var(--op-paper);", css_block(".av-face"))

        # Tooltip floats outside the overflow viewport (position: fixed sibling of <main>) so it never clips
        self.assertIn("position: fixed;", css_block(".face-tip"))
        tip_pos = html_out.index('<div id="face-tip" class="face-tip"')
        self.assertGreater(tip_pos, html_out.index("</main>"))
        self.assertIn('faceTip.appendChild(el("span", { class: "tip-org" }', html_out)

        # Same-line +N / chevron peek, click-to-filter, and clear chip; no wrap-into-rows "+N more" toggle
        pile = re.search(r'<div class="pile">(.*?)</div>\s*<div class="caption-row">', html_out, re.DOTALL)
        self.assertIsNotNone(pile)
        self.assertIn('id="people-avatars"', pile.group(1))
        self.assertIn('id="pile-more"', pile.group(1))
        self.assertIn('id="people-active" class="chip hidden"', html_out)
        self.assertNotIn("VISIBLE_AVATARS", html_out)
        self.assertNotIn("showAllPeople", html_out)

        # Uniform faces: zero owner ring/border styling
        for banned in ("is-owner", "av-tone-owner", "Green ring", "owner-ring"):
            self.assertNotIn(banned, html_out)

    def test_html_v5_split_views_inline_faces_and_collapsed_examples(self) -> None:
        _, _, html_out = self._render_sample()

        # Inline [[person]] mentions render a tiny 17px circular face (photo or monogram) beside the name
        self.assertRegex(html_out, r"\.mention-face\s*\{[^}]*width:\s*17px;[^}]*height:\s*17px;[^}]*border-radius:\s*999px;")
        self.assertIn('class: "mention",', html_out)
        self.assertIn("[buildMentionFace(person), person.name]", html_out)
        self.assertNotIn("border-bottom: 1px dotted var(--op-action)", html_out)

        # Green vs red split views lock paired rows across columns on desktop and stack cleanly on mobile
        self.assertIn('class="nar-col nar-col-agree"', html_out)
        self.assertIn('class="nar-col nar-col-disagree"', html_out)
        self.assertIn('article.style.setProperty("--nar-row", String(idx + 2));', html_out)
        self.assertIn("grid-row: var(--nar-row, auto);", html_out)

        # Example / crux / citations tucked into collapsed-by-default micro <details>
        self.assertIn('el("details", { class: "nar-ex-det" }', html_out)
        self.assertNotIn('class: "nar-ex-det", open', html_out)
        self.assertRegex(html_out, r"\.nar-ex-det > summary\s*\{[^}]*font-family:\s*var\(--op-mono\);[^}]*font-size:\s*11\.5px;")
        self.assertIn('item.example ? "Example"', html_out)
        # ...expanded for print/PDF
        self.assertIn('window.addEventListener("beforeprint"', html_out)
        self.assertIn('details.nar-ex-det:not([open])', html_out)
        self.assertIn(".nar-ex-det::details-content", html_out)

    def test_html_v5_four_column_gap_table_with_folded_benchmark(self) -> None:
        pov, _, html_out = self._render_sample()
        rows = pov["gap_map"]["rows"]
        self.assertEqual([r["num"] for r in rows], ["01", "02", "03", "04"])
        self.assertEqual([r["group"] for r in rows], ["Local workflow", "Local workflow", "Scale & audit", "Scale & audit"])

        table = re.search(r'<table id="gap-table" class="gap-table">(.*?)</table>', html_out, re.DOTALL)
        self.assertIsNotNone(table)
        self.assertEqual(len(re.findall(r"<col\b", table.group(1))), 4)
        headers = re.findall(r"<th scope=\"col\"[^>]*>(.*?)</th>", table.group(1))
        self.assertEqual(headers, ["Stage &amp; benchmark", "", "", "Status &amp; real gap"])
        self.assertNotIn('<th scope="col">Benchmark</th>', html_out)
        self.assertNotIn('<th scope="col">Real gap</th>', html_out)
        # 27 / 15 / 15 / 43 widths, fixed layout, no forced sideways scroll
        for col, pct in (("c-stage", 27), ("c-bar", 15), ("c-gap", 43)):
            self.assertIn(f".gap-table col.{col} {{ width: {pct}%; }}", html_out)
        self.assertNotIn("min-width: 780px", html_out)
        self.assertNotIn("gap-table-wrap", html_out)
        self.assertNotIn("c-bench", html_out)

        # Benchmark folds under the stage name as a readable 12.5px sub-line; stage & gap text at 15px
        self.assertIn('el("span", { class: "gap-stage-name" }, row.stage)', html_out)
        self.assertIn('row.benchmark ? el("span", { class: "gap-bench" }, row.benchmark) : null', html_out)
        self.assertRegex(
            html_out,
            r"\.gap-bench\s*\{[^}]*grid-column:\s*2;[^}]*font-family:\s*var\(--op-sans\);[^}]*font-size:\s*12\.5px;",
        )
        self.assertRegex(html_out, r"\.gap-stage-name\s*\{[^}]*font-size:\s*15px;")
        self.assertRegex(html_out, r"\.gap-real\s*\{[^}]*font-size:\s*15px;")
        self.assertIn('scope: "colgroup", colspan: "4"', html_out)

        # Crisp 8px rounded bars with 25/50/75% ticks; series-b flips to violet in light mode
        self.assertIn("--series-a: var(--op-blue);", html_out)
        self.assertIn("--series-b: var(--op-action);", html_out)
        self.assertIn("--series-b: var(--op-violet);", html_out)
        self.assertRegex(html_out, r"\.bar-track\s*\{[^}]*height:\s*8px;[^}]*border-radius:\s*999px;")
        self.assertIn("calc(25% - 0.5px)", html_out)
        self.assertIn("calc(75% - 0.5px)", html_out)
        self.assertRegex(html_out, r"\.bar-num\s*\{[^}]*font-weight:\s*700;[^}]*text-align:\s*right;[^}]*font-variant-numeric:\s*tabular-nums;")

        # Status & real gap: ~13% tinted semantic pill (no border) + wide gap prose
        pill = re.search(r"\.st-pill\s*\{([^}]*)\}", html_out).group(1)
        self.assertIn("background: color-mix(in srgb, var(--tone) 13%, transparent);", pill)
        self.assertIn("color: color-mix(in srgb, var(--tone) 72%, var(--op-ink));", pill)
        self.assertNotIn("border:", pill)
        for tone in ("green", "yellow", "orange", "red"):
            self.assertIn(f".st-pill-{tone} {{ --tone: var(--st-{tone}); }}", html_out)
            self.assertIn(f".st-{tone} {{ background: var(--st-{tone}); }}", html_out)

        # <= 740px: rows stack into airy labelled blocks instead of scrolling sideways
        mobile = re.search(r"@media \(max-width: 740px\) \{(.*?)\n\}\n", html_out, re.DOTALL)
        self.assertIsNotNone(mobile)
        for marker in (
            '"stage status"',
            '"a b"',
            '"gap gap"',
            ".gap-table td.gap-real { display: contents; }",
            "content: attr(data-label);",
        ):
            self.assertIn(marker, mobile.group(1))
        self.assertIn('"data-label": label', html_out)

        # Key takeaways: labelled + spaced away from the table end, then the 2x2 hairline grid
        self.assertIn(
            '<div id="gap-notes-wrap" class="gap-notes hidden">\n        <h3 class="gap-notes-label">Key takeaways</h3>',
            html_out,
        )
        self.assertRegex(html_out, r"\.gap-notes\s*\{[^}]*margin-top:\s*22px;")
        self.assertRegex(html_out, r"\.gap-notes-label\s*\{[^}]*font-family:\s*var\(--op-mono\);[^}]*text-transform:\s*uppercase;")
        self.assertRegex(html_out, r"\.struct-grid\s*\{[^}]*grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\);")

    def test_html_v5_gap_table_toolbar_filters_sort_and_search_dom(self) -> None:
        _, _, html_out = self._render_sample()
        bar = re.search(r'<div id="gap-bar" class="gap-bar">(.*?)\n      </div>\n      <table', html_out, re.DOTALL)
        self.assertIsNotNone(bar)
        bar_html = bar.group(1)
        # Toolbar sits directly above the table: track tabs, status pills, sort, stage filter, count/reset
        self.assertLess(html_out.index('id="gap-bar"'), html_out.index('id="gap-table"'))
        for marker in (
            'id="gap-tracks" class="seg-tabs hidden" role="group"',
            'id="gap-status" class="st-pills" role="group"',
            'id="gap-count" class="gap-count hidden" aria-live="polite"',
            'placeholder="Filter stages…"',
        ):
            self.assertIn(marker, bar_html)
        options = re.findall(r'<option value="([a-z]+)">(.*?)</option>', bar_html)
        self.assertEqual(
            options,
            [
                ("stage", "Stage order"),
                ("cliff", "Biggest closed–open cliff"),
                ("open", "Lowest open-weight"),
                ("closed", "Lowest closed"),
            ],
        )
        # Sort semantics, red→green pill order, track tabs only for 2+ groups, metric sorts drop dividers
        for snippet in (
            "cliff: (a, b) => (b.p - b.s) - (a.p - a.s) || a.idx - b.idx",
            "open: (a, b) => a.s - b.s || a.idx - b.idx",
            "closed: (a, b) => a.p - b.p || a.idx - b.idx",
            'const GAP_FILTER_TONES = ["red", "orange", "yellow", "green"];',
            "if (gapGroups.length >= 2) {",
            "if (byStage && entry.group && entry.group !== currentGroup) {",
            '` of ${plural(gapEntries.length, "stage", "stages")} · `',
            'id: "gap-reset"',
            "document.activeElement === gapSearch",
        ):
            self.assertIn(snippet, html_out)
        # Boxless controls: underline active state + hover wash, no borders around pills
        self.assertRegex(html_out, r'\.st-filter\[aria-pressed="true"\]\s*\{[^}]*border-bottom-color:\s*var\(--op-action\);')
        self.assertRegex(html_out, r"\.st-filter:hover\s*\{[^}]*background:\s*var\(--wash\);")
        self.assertRegex(html_out, r"\.st-filter\s*\{[^}]*border:\s*0;")
        # Print shows the full table even when filtered, since the toolbar is hidden on paper
        self.assertRegex(html_out, r"@media print \{[^@]*\.gap-bar \{\s*display: none !important;")
        self.assertIn("gapPrintState = Object.assign({}, gapState);", html_out)

    def test_html_v5_gap_table_runtime_behaviour_in_jsdom(self) -> None:
        node, jsdom_path = _find_node_and_jsdom()
        if not node or not jsdom_path:
            self.skipTest("node + jsdom unavailable (set JSDOM_PATH to a jsdom package directory)")
        payloads = {"sample": self.sample}
        # Single-group, notes-free variant: track tabs and Key takeaways must stay hidden
        flat = copy.deepcopy(self.sample)
        for row in flat["gap_map"]["rows"]:
            row.pop("group")
        flat["gap_map"].pop("notes")
        payloads["flat"] = flat
        with tempfile.TemporaryDirectory() as tmp:
            for label, payload in payloads.items():
                with self.subTest(payload=label):
                    _, _, html_out = self._render_sample(payload)
                    html_path = Path(tmp) / f"{label}.html"
                    html_path.write_text(html_out, encoding="utf-8")
                    proc = subprocess.run(
                        [node, str(GAP_DOM_SCRIPT), str(html_path)],
                        capture_output=True,
                        text=True,
                        check=False,
                        env={"JSDOM_PATH": jsdom_path, "PATH": os.environ.get("PATH", "")},
                        timeout=120,
                    )
                    self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
                    report = json.loads(proc.stdout)
                    self.assertEqual(report["failures"], [])
                    self.assertEqual(report["errors"], [])
                    self.assertEqual(report["tldr"]["withBody"], 3)
                    gap = report["gap"]
                    self.assertEqual(gap["headers"], ["Stage & benchmark", "Schema-first", "Zero-config", "Status & real gap"])
                    self.assertEqual(gap["pills"], ["All4", "Open gap1", "Fragile1", "Divergent1", "Clear lead1"])
                    if label == "sample":
                        self.assertEqual(gap["tracks"], ["All4", "Local workflow2", "Scale & audit2"])
                        self.assertEqual(gap["steps"]["track"]["count"], "Showing 2 of 4 stages · Reset")
                        self.assertEqual(gap["steps"]["cliffTop"][0], "Polyglot monorepos (78→31)")
                    else:
                        self.assertNotIn("tracks", gap)

    def test_html_v5_minimal_utc_footer_without_publish_target_or_sources(self) -> None:
        pub = render.resolve_publish_meta(
            visibility="public",
            slug="cli-config-notes",
            private_uuid=None,
            base_url="https://notes.vincent.build",
        )
        pov = render.validate_pov(self.sample)
        md = render.render_markdown(pov, publish=pub)
        html_out = render.render_html(pov, md, TEMPLATE_HTML, publish=pub)

        footer = re.search(r'<footer class="foot">(.*?)</footer>', html_out, re.DOTALL)
        self.assertIsNotNone(footer)
        footer_text = re.sub(r"\s+", " ", re.sub(r"<[^>]+>", "", footer.group(1))).strip()
        self.assertEqual(footer_text, "Pulled from public sources as of 30 Dec 2026, 06:20 UTC.")
        self.assertIn('<time datetime="2026-12-30T06:20:00Z">', footer.group(1))

        # Publish target lives only in <head> metadata; never in the visible body
        head, body = html_out.split("</head>", 1)
        self.assertIn('<link rel="canonical" href="https://notes.vincent.build/cli-config-notes/">', head)
        visible_body = body.split('<script id="pov-data"', 1)[0]
        for banned in ("vincent.build", "Publish target", "/p/&lt;uuid", "Curated with", "Styled with"):
            self.assertNotIn(banned, visible_body)
        # No visible sources dump / evidence-gaps appendix (they live in JSON + Markdown)
        for banned in ('id="sources-list"', 'id="gaps-list"', "src-list", "quiet-det", "Evidence gaps ("):
            self.assertNotIn(banned, html_out)
        self.assertIn(self.sample["evidence_gaps"][0], md)

    def test_generated_at_utc_formatting_and_fallback(self) -> None:
        pov = render.validate_pov(self.sample)
        self.assertEqual(render.format_pulled_at(pov), ("2026-12-30T06:20:00Z", "30 Dec 2026, 06:20 UTC"))

        offset = copy.deepcopy(self.sample)
        offset["generated_at_utc"] = "2026-01-05T23:07:41.5+00:00"
        self.assertEqual(render.format_pulled_at(render.validate_pov(offset))[1], "5 Jan 2026, 23:07 UTC")

        fallback = copy.deepcopy(self.sample)
        del fallback["generated_at_utc"]
        fb_pov = render.validate_pov(fallback)
        self.assertEqual(render.format_pulled_at(fb_pov), ("2026-12-30", "30 Dec 2026 UTC"))
        fb_md = render.render_markdown(fb_pov)
        self.assertNotIn("generated_at_utc", fb_md)
        self.assertIn("Pulled from public sources as of <time datetime=\"2026-12-30\">30 Dec 2026 UTC</time>.",
                      render.render_html(fb_pov, fb_md, TEMPLATE_HTML))

    def test_backwards_compatible_without_example_crux_num_or_group(self) -> None:
        legacy = copy.deepcopy(self.sample)
        for blk in legacy["agreements"] + legacy["disagreements"]:
            blk.pop("example", None)
        legacy["disagreements"][0].pop("crux")
        for row in legacy["gap_map"]["rows"]:
            row.pop("num")
            row.pop("group")
        pov, md, html_out = self._render_sample(legacy)
        self.assertEqual(pov["disagreements"][0]["crux"], "")
        self.assertEqual(pov["agreements"][0]["example"], "")
        self.assertIn("| Stage | Schema-first | Zero-config | Benchmark | Status & Real Gap |", md)
        self.assertIn("| **First-minute onboarding** | 48% | 92% |", md)
        fault_row = next(line for line in md.splitlines() if line.startswith("| **Auto-detect on first run"))
        self.assertIn(" | None | [s1](", fault_row)
        self.assertIn('id="gap-section"', html_out)

    def test_avatar_inlining_upgrades_x_normal_falls_back_to_github_and_rejects_svg(self) -> None:
        payload = copy.deepcopy(self.sample)
        payload["people"][0]["avatar_url"] = "https://pbs.twimg.com/profile_images/12345/face_normal.jpg"
        payload["people"][0]["github"] = "synthowner"
        payload["people"][1]["avatar_url"] = "https://pbs.twimg.com/profile_images/67890/dead_normal.jpg"
        payload["people"][1]["github"] = "synthavery"
        payload["people"][2]["avatar_url"] = "https://example.com/svg-attempt.png"
        payload["people"][3]["avatar_url"] = f"data:image/png;base64,{base64.b64encode(TINY_PNG).decode('ascii')}"

        pov = render.validate_pov(payload)
        self.assertEqual(
            render.avatar_candidates(pov["people"][0]),
            [
                "https://pbs.twimg.com/profile_images/12345/face_200x200.jpg",
                "https://pbs.twimg.com/profile_images/12345/face_bigger.jpg",
                "https://pbs.twimg.com/profile_images/12345/face_normal.jpg",
                "https://github.com/synthowner.png?size=96",
            ],
        )

        requested: list[str] = []

        def fake_fetch(url: str) -> bytes | None:
            requested.append(url)
            if url.endswith("face_bigger.jpg"):
                return TINY_JPEG
            if url == "https://github.com/synthavery.png?size=96":
                return TINY_PNG
            if url == "https://example.com/svg-attempt.png":
                return b'<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'
            return None

        inlined = render.inline_avatars(pov, fetcher=fake_fetch, max_workers=2)
        # Person 0 upgraded _normal -> _200x200 (miss) -> _bigger (hit JPEG)
        self.assertTrue(inlined["people"][0]["avatar_url"].startswith("data:image/jpeg;base64,"))
        self.assertIn("https://pbs.twimg.com/profile_images/12345/face_200x200.jpg", requested)
        self.assertIn("https://pbs.twimg.com/profile_images/12345/face_bigger.jpg", requested)
        # Person 1 missed all X sizes and fell back to GitHub PNG
        self.assertTrue(inlined["people"][1]["avatar_url"].startswith("data:image/png;base64,"))
        # Person 2 returned SVG payload -> rejected cleanly and cleared to "" (monogram fallback)
        self.assertEqual(inlined["people"][2]["avatar_url"], "")
        # Person 3 pre-inlined raster data URI preserved without network fetch
        self.assertTrue(inlined["people"][3]["avatar_url"].startswith("data:image/png;base64,"))
        # Original pov object was not mutated
        self.assertEqual(pov["people"][0]["avatar_url"], "https://pbs.twimg.com/profile_images/12345/face_normal.jpg")

    def test_public_and_private_publishing_metadata(self) -> None:
        pov = render.validate_pov(self.sample)

        pub = render.resolve_publish_meta(
            visibility="public",
            slug="cli-schemas-notes",
            private_uuid=None,
            base_url="https://notes.vincent.build",
        )
        self.assertEqual(pub["url"], "https://notes.vincent.build/cli-schemas-notes/")
        pub_md = render.render_markdown(pov, publish=pub)
        pub_html = render.render_html(pov, pub_md, TEMPLATE_HTML, publish=pub)
        self.assertIn('url: "https://notes.vincent.build/cli-schemas-notes/"', pub_md)
        self.assertIn('<link rel="canonical" href="https://notes.vincent.build/cli-schemas-notes/">', pub_html)
        self.assertIn('<meta name="robots" content="index, follow, max-snippet:-1, max-image-preview:large">', pub_html)
        self.assertIn('<meta property="og:url" content="https://notes.vincent.build/cli-schemas-notes/">', pub_html)
        self.assertIn('<meta property="og:site_name" content="Vincent Koc · Notes">', pub_html)
        self.assertNotIn('content="noindex, nofollow"', pub_html)
        # Valid JSON-LD Article linked to vincent.build + crawlable <noscript> static content
        ld_match = re.search(r'<script type="application/ld\+json">(.*?)</script>', pub_html, re.DOTALL)
        self.assertIsNotNone(ld_match)
        ld_data = json.loads(ld_match.group(1))
        self.assertEqual(ld_data["@type"], "Article")
        self.assertEqual(ld_data["url"], "https://notes.vincent.build/cli-schemas-notes/")
        self.assertEqual(ld_data["author"]["url"], "https://vincent.build/")
        self.assertIn('<noscript><article aria-label="Static crawlable summary">', pub_html)
        self.assertIn('<a href="brief.md">Read the full Markdown brief</a>', pub_html)

        priv = render.resolve_publish_meta(
            visibility="private",
            slug=None,
            private_uuid=None,
            base_url="https://notes.vincent.build",
        )
        self.assertRegex(
            priv["url"],
            r"^https://notes\.vincent\.build/p/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/$",
        )
        priv_md = render.render_markdown(pov, publish=priv)
        priv_html = render.render_html(pov, priv_md, TEMPLATE_HTML, publish=priv)
        self.assertIn('<meta name="robots" content="noindex, nofollow">', priv_html)
        self.assertIn('<meta name="referrer" content="no-referrer">', priv_html)
        self.assertNotIn('rel="canonical"', priv_html)
        self.assertNotIn("application/ld+json", priv_html)
        self.assertNotIn("<noscript><article", priv_html)

    def test_script_breakout_and_markdown_table_escaping(self) -> None:
        payload = copy.deepcopy(self.sample)
        evil = "</script><img src=x onerror=alert(1)> | pipe\nnewline"
        payload["topic"] = f"Topic {evil}"
        payload["agreements"][0]["body"] = f"[[p-lin]] notes {evil}"
        payload["takes"][0]["quote"] = evil
        payload["takes"][0]["summary"] = f"Summary {evil}"
        payload["agreements"][0]["example"] = f"Example {evil}"
        payload["subtitle"] = "Deck with __OP_DATA_JSON__ and __OP_STATS__ slot-like text"

        pov = render.validate_pov(payload)
        md = render.render_markdown(pov)
        html_out = render.render_html(pov, md, TEMPLATE_HTML)

        self.assertIn(r"\|", md)
        self.assertNotIn("Topic </script><img src=x onerror=alert(1)> | pipe\nnewline", md)
        data_match = re.search(
            r'<script id="pov-data" type="application/json">(.*?)</script>',
            html_out,
            re.DOTALL,
        )
        self.assertIsNotNone(data_match)
        raw_embedded = data_match.group(1)
        self.assertNotIn("</script>", raw_embedded.lower())
        self.assertNotIn("<img", raw_embedded.lower())
        parsed_back = json.loads(raw_embedded)
        self.assertEqual(parsed_back["takes"][0]["quote"], evil)
        self.assertEqual(parsed_back["agreements"][0]["example"], f"Example {evil}")
        self.assertIn("Deck with __OP_DATA_JSON__ and __OP_STATS__", parsed_back["subtitle"])
        # Server-rendered h1/title are HTML-escaped, and slot-like user text is never re-expanded
        h1 = re.search(r'<h1 id="hero-title">(.*?)</h1>', html_out, re.DOTALL).group(1)
        self.assertNotIn("<img", h1)
        self.assertIn("&lt;/script&gt;&lt;img src=x onerror=alert(1)&gt;", h1)
        self.assertEqual(html_out.count('<script id="pov-data"'), 1)
        self.assertIn("| Example", md)

    def test_validation_rejects_broken_references_and_unsafe_urls(self) -> None:
        cases = []

        missing_topic = copy.deepcopy(self.sample)
        missing_topic["topic"] = "   "
        cases.append(("empty topic", missing_topic))

        bad_date = copy.deepcopy(self.sample)
        bad_date["generated_at"] = "2026-02-30"
        cases.append(("invalid calendar date", bad_date))

        bad_url = copy.deepcopy(self.sample)
        bad_url["sources"][0]["url"] = "javascript:alert(1)"
        cases.append(("javascript url", bad_url))

        bad_avatar = copy.deepcopy(self.sample)
        bad_avatar["people"][0]["avatar_url"] = "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4="
        cases.append(("svg data uri avatar", bad_avatar))

        bad_github = copy.deepcopy(self.sample)
        bad_github["people"][0]["github"] = "../evil"
        cases.append(("invalid github login", bad_github))

        bad_tldr_mention = copy.deepcopy(self.sample)
        bad_tldr_mention["tldr"] = ["Check [[ghost]] take."]
        cases.append(("unknown tldr mention", bad_tldr_mention))

        bad_theme = copy.deepcopy(self.sample)
        bad_theme["takes"][0]["theme_id"] = "nonexistent"
        cases.append(("unknown theme_id", bad_theme))

        bad_person = copy.deepcopy(self.sample)
        bad_person["takes"][0]["person_id"] = "ghost"
        cases.append(("unknown person_id", bad_person))

        bad_source = copy.deepcopy(self.sample)
        bad_source["takes"][0]["source_id"] = "missing-src"
        cases.append(("unknown source_id", bad_source))

        bad_gap_pct = copy.deepcopy(self.sample)
        bad_gap_pct["gap_map"]["rows"][0]["primary_pct"] = 140
        cases.append(("out-of-range gap_map pct", bad_gap_pct))

        bad_utc = copy.deepcopy(self.sample)
        bad_utc["generated_at_utc"] = "2026-12-30T06:20:00+02:00"
        cases.append(("non-UTC generated_at_utc", bad_utc))

        bad_utc_date = copy.deepcopy(self.sample)
        bad_utc_date["generated_at_utc"] = "2026-02-30T06:20:00Z"
        cases.append(("invalid generated_at_utc date", bad_utc_date))

        bad_example_mention = copy.deepcopy(self.sample)
        bad_example_mention["agreements"][0]["example"] = "See [[ghost]] trace."
        cases.append(("unknown example mention", bad_example_mention))

        bad_gap_num = copy.deepcopy(self.sample)
        bad_gap_num["gap_map"]["rows"][0]["num"] = "<b>01</b>"
        cases.append(("unsafe gap_map num", bad_gap_num))

        bad_gap_group = copy.deepcopy(self.sample)
        bad_gap_group["gap_map"]["rows"][0]["group"] = 7
        cases.append(("non-string gap_map group", bad_gap_group))

        for label, bad_payload in cases:
            with self.subTest(label=label):
                with self.assertRaises(render.ValidationError):
                    render.validate_pov(bad_payload)

    def test_cli_check_and_no_inline_avatars_flag(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            md_path = tmp_path / "brief.md"
            html_path = tmp_path / "brief.html"

            check = subprocess.run(
                [sys.executable, "-I", "-B", str(SCRIPTS_DIR / "render.py"), str(SAMPLE_JSON), "--check"],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(check.returncode, 0, check.stderr)
            self.assertIn("OK:", check.stdout)

            build = subprocess.run(
                [
                    sys.executable,
                    "-I",
                    "-B",
                    str(SCRIPTS_DIR / "render.py"),
                    str(SAMPLE_JSON),
                    "--markdown",
                    str(md_path),
                    "--html",
                    str(html_path),
                    "--no-inline-avatars",
                    "--visibility",
                    "private",
                ],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(build.returncode, 0, build.stderr)
            self.assertIn("publish_url=https://notes.vincent.build/p/", build.stderr)
            self.assertTrue(md_path.is_file() and md_path.stat().st_size > 200)
            self.assertTrue(html_path.is_file() and html_path.stat().st_size > 5000)

            bad_json = tmp_path / "bad.json"
            bad_json.write_text('{"topic": ""}', encoding="utf-8")
            fail = subprocess.run(
                [sys.executable, "-I", "-B", str(SCRIPTS_DIR / "render.py"), str(bad_json), "--check"],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(fail.returncode, 2)
            self.assertIn("error:", fail.stderr)


if __name__ == "__main__":
    unittest.main()
