#!/usr/bin/env python3
"""Tests for kind: gist notes (validation, Markdown, template hooks, publish guard)."""

from __future__ import annotations

import copy
import json
import sys
import tempfile
import unittest
from pathlib import Path

SKILL_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(SKILL_DIR / "scripts"))
import publish  # noqa: E402
import render  # noqa: E402

SAMPLE = json.loads((SKILL_DIR / "examples" / "sample-gist.json").read_text())
TEMPLATE = SKILL_DIR / "assets" / "template.html"


class GistTests(unittest.TestCase):
    def test_sample_validates_without_people_or_takes(self) -> None:
        pov = render.validate_pov(SAMPLE)
        self.assertEqual(pov["kind"], "gist")
        self.assertEqual((pov["people"], pov["takes"], pov["sources"]), ([], [], []))
        self.assertEqual(render.stats_parts(pov), ["3 checks", "3 benchmarks", "3 files"])
        self.assertTrue(pov["gist"]["files"][2]["preview"])
        self.assertEqual(pov["gist"]["files_title"], "The change")

    def test_markdown_carries_checks_bars_files_and_commands(self) -> None:
        md = render.render_markdown(render.validate_pov(SAMPLE))
        self.assertIn("kind: gist", md)
        self.assertNotIn("takes:", md)
        self.assertIn("| Conformance | 318 / 318 | pass | Both parsers |", md)
        self.assertIn("| large.json | 61 | 244 | 4.0× faster |", md)
        self.assertIn("```python\nCLASS = build_table()", md)
        self.assertIn("- Benchmarks: `python3 bench.py --fixtures fixtures/`", md)
        self.assertNotIn("## All Sourced Takes", md)

    def test_html_wires_gist_sections_into_the_notes_template(self) -> None:
        pov = render.validate_pov(SAMPLE)
        html_text = render.render_html(pov, render.render_markdown(pov), TEMPLATE)
        for hook in ('id="gist-checks"', 'id="gist-bars"', 'id="gist-files"', 'id="gist-commands"', "renderGist();",
                     "kind-gist", "Built from run artifacts", "btn-theme"):
            self.assertIn(hook, html_text)
        self.assertLess(html_text.index('id="tldr-section"'), html_text.index('id="gist-checks"'))

    def test_invalid_gists_are_rejected(self) -> None:
        cases = [
            (lambda g: g["gist"]["checks"][0].update(status="green"), "status must be one of"),
            (lambda g: g["gist"]["bars"]["rows"][0]["values"].pop("base"), "one value per series"),
            (lambda g: g["gist"]["files"][0].update(lang="cobol"), "lang must be one of"),
            (lambda g: g["gist"].update(compare=["tokenize_v2.py", "missing.py"]), "compare must name two files"),
            (lambda g: g["gist"].update(checks=[], bars=None, files=[], compare=[]), "at least one of"),
            (lambda g: g.update(kind="slides"), "root.kind"),
            (lambda g: g.pop("gist"), "requires a gist object"),
        ]
        for mutate, message in cases:
            data = copy.deepcopy(SAMPLE)
            mutate(data)
            with self.subTest(message=message), self.assertRaisesRegex(render.ValidationError, message):
                render.validate_pov(data)
        pov_with_gist = json.loads((SKILL_DIR / "examples" / "sample-pov.json").read_text())
        pov_with_gist["gist"] = SAMPLE["gist"]
        with self.assertRaisesRegex(render.ValidationError, "requires kind: gist"):
            render.validate_pov(pov_with_gist)

    def test_publish_refuses_internal_notes_without_opt_in(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            note = Path(tmp) / "note.json"
            note.write_text(json.dumps(SAMPLE))
            self.assertTrue(publish.is_internal_note(note))
            shared = dict(SAMPLE, internal=False)
            note.write_text(json.dumps(shared))
            self.assertFalse(publish.is_internal_note(note))
            note.write_text(json.dumps(SAMPLE))
            repo = Path(tmp) / "repo"
            (repo / ".git").mkdir(parents=True)
            self.assertEqual(publish.main([str(note), "--repo-dir", str(repo), "--private", "--dry-run"]), 2)


if __name__ == "__main__":
    unittest.main()
