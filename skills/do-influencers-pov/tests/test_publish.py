#!/usr/bin/env python3
"""Unit tests for skills/do-influencers-pov/scripts/publish.py."""

from __future__ import annotations

import hashlib
import json
import struct
import sys
import tempfile
import unittest
import zlib
from pathlib import Path
from xml.etree import ElementTree as ET

SKILL_DIR = Path(__file__).resolve().parent.parent
SCRIPTS_DIR = SKILL_DIR / "scripts"
SAMPLE_JSON = SKILL_DIR / "examples" / "sample-pov.json"

sys.path.insert(0, str(SCRIPTS_DIR))
import publish  # noqa: E402


class PublishTests(unittest.TestCase):
    @staticmethod
    def _png(width: int = 1200, height: int = 630) -> bytes:
        def chunk(kind: bytes, data: bytes) -> bytes:
            return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

        return (
            b"\x89PNG\r\n\x1a\n"
            + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(bytes((1 + 3 * width) * height)))
            + chunk(b"IEND", b"")
        )

    def test_social_image_is_opt_in_and_survives_rebuild(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            repo = root / "notes-pages"
            approved = root / "approved.png"
            png = self._png()
            approved.write_bytes(png)
            token = "11111111-2222-4333-8444-555555555555"
            config = dict(repo_dir=repo, base_url="https://notes.vincent.build",
                          redirect_root="https://vincent.build/", no_inline_avatars=True)
            for vis, slug, uuid in [("private", None, token), ("public", "public-demo", None)]:
                publish.stage_brief(**config, input_json=SAMPLE_JSON, html_input=None,
                                    visibility=vis, slug=slug, private_uuid=uuid, og_image=approved)
            publish.stage_brief(**config, input_json=SAMPLE_JSON, html_input=None,
                                visibility="public", slug="no-image", private_uuid=None)
            approved.unlink()
            for path in (repo / "site").rglob("og.png"):
                path.unlink()
            publish.republish_all(**config)

            digest = hashlib.sha256(png).hexdigest()[:16]
            for rel, data_key in [(f"p/{token}", f"p-{token}"), ("public-demo", "public-demo")]:
                out = repo / "site" / rel
                self.assertEqual((repo / "data" / f"{data_key}.og.png").read_bytes(), png)
                self.assertEqual((out / "og.png").read_bytes(), png)
                page = (out / "index.html").read_text(encoding="utf-8")
                url = f'https://notes.vincent.build/{rel}/og.png?v={digest}'
                self.assertIn(f'<meta property="og:image" content="{url}">', page)
                self.assertIn(f'<meta name="twitter:image" content="{url}">', page)
                self.assertIn('<meta name="twitter:card" content="summary_large_image">', page)
                self.assertEqual(page.count('name="twitter:card"'), 1)
                if rel.startswith("p/"):
                    self.assertIn('content="noindex, nofollow"', page)
                    self.assertNotIn('rel="canonical"', page)
                    self.assertNotIn("application/ld+json", page)
                else:
                    self.assertIn(f'"image":"{url}"', page)
            no_image = repo / "site" / "no-image"
            self.assertFalse((no_image / "og.png").exists())
            self.assertIn('name="twitter:card" content="summary"', (no_image / "index.html").read_text(encoding="utf-8"))
            for name in ("index.html", "sitemap.xml", "llms.txt"):
                self.assertNotIn(token, (repo / "site" / name).read_text(encoding="utf-8"))

    def test_bad_social_image_does_not_stage_output(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            src = root / "bad.png"
            repo = root / "notes-pages"
            for bad in (b"not PNG", self._png(width=100), self._png()[:-12], self._png() + bytes(5_000_000)):
                src.write_bytes(bad)
                with self.assertRaisesRegex(publish.PublishError, "1200×630 PNG"):
                    publish.stage_brief(repo_dir=repo, input_json=SAMPLE_JSON, html_input=None,
                                        visibility="public", slug="demo", private_uuid=None,
                                        base_url="https://notes.vincent.build", redirect_root="https://vincent.build/",
                                        no_inline_avatars=True, og_image=src)
                self.assertFalse((repo / "site").exists())

    def test_stage_private_only_keeps_root_redirect_and_excludes_from_seo(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp) / "notes-pages"
            repo.mkdir()
            fixed_uuid = "11111111-2222-4333-8444-555555555555"

            info = publish.stage_brief(
                repo_dir=repo,
                input_json=SAMPLE_JSON,
                html_input=None,
                visibility="private",
                slug=None,
                private_uuid=fixed_uuid,
                base_url="https://notes.vincent.build",
                redirect_root="https://vincent.build/",
                no_inline_avatars=True,
            )

            self.assertEqual(info["publish_url"], f"https://notes.vincent.build/p/{fixed_uuid}/")
            self.assertFalse((repo / "site" / "index.html").exists())
            self.assertEqual((repo / "site" / "_redirects").read_text(encoding="utf-8"), "/ https://vincent.build/ 302\n")

            headers = (repo / "site" / "_headers").read_text(encoding="utf-8")
            self.assertIn("X-Robots-Tag: noindex, nofollow, noarchive", headers)
            self.assertIn("Referrer-Policy: no-referrer", headers)
            self.assertIn("Cache-Control: private, no-store, max-age=0", headers)

            robots = (repo / "site" / "robots.txt").read_text(encoding="utf-8")
            self.assertIn("Disallow: /p/", robots)
            self.assertIn("Sitemap: https://notes.vincent.build/sitemap.xml", robots)

            sitemap_txt = (repo / "site" / "sitemap.xml").read_text(encoding="utf-8")
            ET.fromstring(sitemap_txt)
            self.assertNotIn(fixed_uuid, sitemap_txt)
            self.assertNotIn("/p/", sitemap_txt)

            llms_txt = (repo / "site" / "llms.txt").read_text(encoding="utf-8")
            self.assertNotIn(fixed_uuid, llms_txt)
            self.assertNotIn("/p/", llms_txt)

            out_html = (repo / "site" / "p" / fixed_uuid / "index.html").read_text(encoding="utf-8")
            self.assertIn('<meta name="robots" content="noindex, nofollow">', out_html)
            self.assertIn('<meta name="referrer" content="no-referrer">', out_html)
            self.assertNotIn("application/ld+json", out_html)
            self.assertTrue((repo / "site" / "p" / fixed_uuid / "brief.md").is_file())
            self.assertTrue((repo / "data" / f"p-{fixed_uuid}.json").is_file())

    def test_stage_mixed_public_and_private_builds_seo_index_without_leaking_private(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp) / "notes-pages"
            repo.mkdir()
            fixed_uuid = "22222222-3333-4444-8555-666666666666"

            publish.stage_brief(
                repo_dir=repo,
                input_json=SAMPLE_JSON,
                html_input=None,
                visibility="private",
                slug=None,
                private_uuid=fixed_uuid,
                base_url="https://notes.vincent.build",
                redirect_root="https://vincent.build/",
                no_inline_avatars=True,
            )
            pub_info = publish.stage_brief(
                repo_dir=repo,
                input_json=SAMPLE_JSON,
                html_input=None,
                visibility="public",
                slug="cli-config-notes",
                private_uuid=None,
                base_url="https://notes.vincent.build",
                redirect_root="https://vincent.build/",
                no_inline_avatars=True,
            )

            self.assertEqual(pub_info["publish_url"], "https://notes.vincent.build/cli-config-notes/")
            self.assertEqual(pub_info["public_count"], "1")
            # Root redirect removed once a public index is generated
            self.assertFalse((repo / "site" / "_redirects").exists())

            idx_html = (repo / "site" / "index.html").read_text(encoding="utf-8")
            self.assertIn(publish.INDEX_MARKER, idx_html)
            self.assertIn('<link rel="canonical" href="https://notes.vincent.build/">', idx_html)
            self.assertIn('"@type":"CollectionPage"', idx_html)
            self.assertIn('href="cli-config-notes/"', idx_html)
            self.assertNotIn(fixed_uuid, idx_html)
            self.assertNotIn("/p/", idx_html)

            sitemap_txt = (repo / "site" / "sitemap.xml").read_text(encoding="utf-8")
            root_xml = ET.fromstring(sitemap_txt)
            locs = [el.text for el in root_xml.iter("{http://www.sitemaps.org/schemas/sitemap/0.9}loc")]
            self.assertEqual(
                locs,
                ["https://notes.vincent.build/", "https://notes.vincent.build/cli-config-notes/"],
            )
            self.assertNotIn(fixed_uuid, sitemap_txt)

            llms_txt = (repo / "site" / "llms.txt").read_text(encoding="utf-8")
            self.assertIn("https://notes.vincent.build/cli-config-notes/", llms_txt)
            self.assertIn("https://notes.vincent.build/cli-config-notes/brief.md", llms_txt)
            self.assertNotIn(fixed_uuid, llms_txt)

            pub_html = (repo / "site" / "cli-config-notes" / "index.html").read_text(encoding="utf-8")
            self.assertIn('<link rel="canonical" href="https://notes.vincent.build/cli-config-notes/">', pub_html)
            self.assertIn("application/ld+json", pub_html)
            self.assertIn("<noscript><article", pub_html)

            # Republish-all re-renders both private and public notes cleanly
            rebuilt = publish.republish_all(
                repo_dir=repo,
                base_url="https://notes.vincent.build",
                redirect_root="https://vincent.build/",
                no_inline_avatars=True,
            )
            self.assertEqual(len(rebuilt), 2)
            self.assertEqual(
                {item["publish_url"] for item in rebuilt},
                {
                    "https://notes.vincent.build/cli-config-notes/",
                    f"https://notes.vincent.build/p/{fixed_uuid}/",
                },
            )

    def test_stage_private_from_prerendered_html_injects_meta_and_extracts_payloads(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            repo = root / "notes-pages"
            repo.mkdir()
            src_html = root / "demo.html"
            src_html.write_text(
                "<!doctype html><html><head><title>Demo</title></head><body>"
                '<script id="pov-data" type="application/json">{"topic":"Demo"}</script>'
                '<script id="pov-markdown" type="application/json">"# Demo\\n"</script>'
                "</body></html>",
                encoding="utf-8",
            )
            fixed_uuid = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"

            publish.stage_brief(
                repo_dir=repo,
                input_json=None,
                html_input=src_html,
                visibility="private",
                slug=None,
                private_uuid=fixed_uuid,
                base_url="https://notes.vincent.build",
                redirect_root="https://vincent.build/",
                no_inline_avatars=True,
            )

            out_html = (repo / "site" / "p" / fixed_uuid / "index.html").read_text(encoding="utf-8")
            self.assertIn('<meta name="robots" content="noindex, nofollow">', out_html)
            self.assertIn('<meta name="referrer" content="no-referrer">', out_html)
            self.assertEqual(
                json.loads((repo / "data" / f"p-{fixed_uuid}.json").read_text(encoding="utf-8")),
                {"topic": "Demo"},
            )
            self.assertEqual(
                (repo / "site" / "p" / fixed_uuid / "brief.md").read_text(encoding="utf-8"),
                "# Demo\n",
            )

    def test_rejects_unmanaged_index_and_bad_slug_or_uuid(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp) / "notes-pages"
            (repo / "site").mkdir(parents=True)
            (repo / "site" / "index.html").write_text("<h1>Manual Shadow</h1>", encoding="utf-8")

            with self.assertRaises(publish.PublishError):
                publish.stage_brief(
                    repo_dir=repo,
                    input_json=SAMPLE_JSON,
                    html_input=None,
                    visibility="public",
                    slug="demo-notes",
                    private_uuid=None,
                    base_url="https://notes.vincent.build",
                    redirect_root="https://vincent.build/",
                    no_inline_avatars=True,
                )

        for bad_slug in ("Bad_Slug!", "p", ""):
            with self.assertRaises(publish.PublishError):
                publish._resolve_target(
                    visibility="public",
                    slug=bad_slug,
                    private_uuid=None,
                    base_url="https://notes.vincent.build",
                )

        with self.assertRaises(publish.PublishError):
            publish._resolve_target(
                visibility="private",
                slug=None,
                private_uuid="not-a-uuid",
                base_url="https://notes.vincent.build",
            )


if __name__ == "__main__":
    unittest.main()
