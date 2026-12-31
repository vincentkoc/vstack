#!/usr/bin/env python3
"""Tests for the deploy wrapper, the X source fact-checker and the live-deploy verifier."""

from __future__ import annotations

import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

SCRIPTS_DIR = Path(__file__).resolve().parent.parent / "scripts"
sys.path.insert(0, str(SCRIPTS_DIR))
import publish  # noqa: E402
import verify_live  # noqa: E402
import verify_x_sources as vx  # noqa: E402

POV = {
    "sources": [
        {"id": "a", "channel": "x", "url": "https://x.com/alice/status/111", "date": "2026-12-04",
         "snippet": "“Opus 5.5 running locally on 12GB by March 2027” and “spend only 4–5% … That gap won't last.”"},
        {"id": "b", "channel": "x", "url": "https://x.com/bob/status/222", "date": "2026-12-05", "snippet": "Paraphrase only."},
        {"id": "c", "channel": "web", "url": "https://example.com", "date": "2026-12-05", "snippet": "“ignored”"},
    ],
    "takes": [{"source_id": "b", "quote": "the exact words"}],
}


class VerifyXSourcesTests(unittest.TestCase):
    def test_collects_x_targets_and_ellipsis_fragments(self) -> None:
        targets = vx.collect_targets(POV)
        self.assertEqual([t["source_id"] for t in targets], ["a", "b"])
        self.assertEqual(targets[0]["handle"], "alice")
        self.assertIn("spend only 4–5%", targets[0]["fragments"])
        self.assertIn("That gap won't last", targets[0]["fragments"])
        self.assertEqual(targets[1]["fragments"], ["the exact words"])

    def test_check_post_flags_misquotes_dates_and_authors(self) -> None:
        target = vx.collect_targets(POV)[0]
        good = {"username": "Alice", "date": "2026-12-04",
                "text": "Prediction\nOpus 5.5 running locally on 12GB by March 2027. We spend only 4–5% here. That gap won’t last."}
        self.assertEqual(vx.check_post(target, good), [])
        bad = {**good, "username": "mallory", "date": "2026-12-06", "text": "Opus 5.5 by summer"}
        issues = vx.check_post(target, bad)
        self.assertTrue(any("author" in i for i in issues))
        self.assertTrue(any("posted 2026-12-06" in i for i in issues))
        self.assertTrue(any("quote not in post" in i for i in issues))
        self.assertEqual(vx.check_post(target, None), ["original post not found"])

    def test_search_backend_parses_cli_json_and_matches_ids(self) -> None:
        calls = []

        def runner(argv: list[str]) -> str:
            calls.append(argv)
            return json.dumps({"output": {"data": {"items": [
                {"id": "111", "text": "Opus 5.5 running locally on 12GB by March 2027", "authorUsername": "alice",
                 "createdUtc": 1796342400}]}}})

        found = vx.fetch_via_search(vx.collect_targets(POV)[:1], ["x-search"], runner=runner)
        self.assertEqual(found["111"]["username"], "alice")
        self.assertTrue(calls[0][1].startswith('from:alice "'))

    def test_xapi_backend_uses_bearer_header_and_note_tweets(self) -> None:
        seen = {}

        class Resp:
            def __enter__(self):
                return self

            def __exit__(self, *exc):
                return False

            def read(self) -> bytes:
                return json.dumps({"data": [{"id": "111", "author_id": "9", "text": "short",
                                             "note_tweet": {"text": "long text"}, "created_at": "2026-12-04T10:00:00.000Z"}],
                                   "includes": {"users": [{"id": "9", "username": "alice", "description": "CEO"}]}}).encode()

        def opener(req):
            seen["auth"] = req.get_header("Authorization")
            seen["url"] = req.full_url
            return Resp()

        found = vx.fetch_via_xapi(vx.collect_targets(POV), "tok", opener=opener)
        self.assertEqual(seen["auth"], "Bearer tok")
        self.assertIn("ids=111%2C222", seen["url"])
        self.assertEqual((found["111"]["text"], found["111"]["date"], found["111"]["bio"]), ("long text", "2026-12-04", "CEO"))

    def test_cli_reports_backend_errors_without_token(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "pov.json"
            path.write_text(json.dumps(POV))
            with mock.patch.dict(os.environ, {}, clear=True):
                self.assertEqual(vx.main([str(path), "--backend", "xapi"]), 2)


class VerifyLiveTests(unittest.TestCase):
    def test_header_and_discovery_rules(self) -> None:
        good = {"x-robots-tag": "noindex, nofollow, noarchive", "referrer-policy": "strict-origin, no-referrer",
                "cache-control": "public, private, no-store"}
        self.assertEqual(verify_live.header_issues(good, private=True), [])
        self.assertEqual(len(verify_live.header_issues({}, private=True)), 5)
        self.assertEqual(verify_live.header_issues({"x-robots-tag": "noindex"}, private=False), ["public note is marked noindex"])
        self.assertEqual(verify_live.discovery_issues("abc", "", "", "Disallow: /p/"), [])
        self.assertEqual(len(verify_live.discovery_issues("abc", "abc", "abc", "")), 3)

    def test_verify_compares_bytes_and_strips_injected_beacon(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)
            note = repo / "site" / "p" / "abc"
            note.mkdir(parents=True)
            (note / "index.html").write_bytes(b"<html><body>x</body></html>\n")
            (note / "brief.md").write_bytes(b"# x\n")
            headers = {"x-robots-tag": "noindex, nofollow, noarchive", "referrer-policy": "no-referrer", "cache-control": "no-store"}
            beacon = b'<script type="module" src="https://static.cloudflareinsights.com/beacon.min.js/v1" data-cf-beacon=\'{"t":1}\'></script>\n'

            def fetch(url: str):
                if "/p/abc/brief.md" in url:
                    return 200, headers, b"# x\n"
                if "/p/abc/" in url:
                    return 200, headers, b"<html><body>x" + beacon + b"</body></html>\n"
                if url.endswith("robots.txt"):
                    return 200, {}, b"Disallow: /p/"
                return 200, {}, b""

            self.assertEqual(verify_live.verify(repo, "https://notes.example.com/p/abc/", fetch=fetch, retries=1), [])
            stale = lambda url: (200, headers, b"old") if "/p/abc" in url else fetch(url)  # noqa: E731
            issues = verify_live.verify(repo, "https://notes.example.com/p/abc/", fetch=stale, retries=1, delay=0)
            self.assertIn("index.html: live bytes differ from staged file", issues)


class DeployWrapperTests(unittest.TestCase):
    def test_wrapper_prefixes_wrangler_and_skips_env_requirement(self) -> None:
        captured = {}

        def fake_run(cmd, cwd=None, capture=False):
            captured["cmd"] = cmd
            return mock.Mock(stdout="Success", stderr="")

        with mock.patch.object(publish, "_run", fake_run), mock.patch.dict(os.environ, {}, clear=True), \
                mock.patch.object(publish.shutil, "which", return_value="/usr/bin/wrangler"):
            publish.deploy_cloudflare_pages(Path("/repo"), "proj", wrapper=["secret-run", "--"])
            self.assertEqual(captured["cmd"][:3], ["secret-run", "--", "/usr/bin/wrangler"])
            self.assertIn("--project-name", captured["cmd"])
            with self.assertRaisesRegex(publish.PublishError, "CLOUDFLARE_API_TOKEN"):
                publish.deploy_cloudflare_pages(Path("/repo"), "proj")


if __name__ == "__main__":
    unittest.main()
