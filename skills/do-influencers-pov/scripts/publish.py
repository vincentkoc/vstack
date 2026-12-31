#!/usr/bin/env python3
"""Publish an Overprint brief to a private Git repo + Cloudflare Pages Direct Upload.

No GitHub Actions required. Expects:
- A private Git checkout (--repo-dir or NOTES_PAGES_REPO env var)
- CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID in environment when deploying
  (pass via your credential broker; never commit tokens or account IDs).
"""

from __future__ import annotations

import argparse
import hashlib
import html
import json
import os
import re
import shlex
import shutil
import struct
import subprocess
import sys
import uuid
from pathlib import Path
from typing import Any
from urllib.parse import urlparse
from xml.sax.saxutils import escape as xml_escape

SCRIPT_DIR = Path(__file__).resolve().parent
RENDER_PY = SCRIPT_DIR / "render.py"

SLUG_RE = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
UUID_V4_RE = re.compile(
    r"^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$"
)
POV_DATA_RE = re.compile(
    r'<script[^>]*\bid=["\']pov-data["\'][^>]*>(.*?)</script>',
    re.DOTALL | re.IGNORECASE,
)
POV_MD_RE = re.compile(
    r'<script[^>]*\bid=["\']pov-markdown["\'][^>]*>(.*?)</script>',
    re.DOTALL | re.IGNORECASE,
)
HEAD_CLOSE_RE = re.compile(r"</head>", re.IGNORECASE)
ROBOTS_META_RE = re.compile(r'<meta[^>]*\bname=["\']robots["\'][^>]*>', re.IGNORECASE)
REFERRER_META_RE = re.compile(r'<meta[^>]*\bname=["\']referrer["\'][^>]*>', re.IGNORECASE)

DEFAULT_BASE_URL = "https://notes.vincent.build"
DEFAULT_PROJECT = "notes-vincent-build"
DEFAULT_REDIRECT_ROOT = "https://vincent.build/"
INDEX_MARKER = "<!-- generated-by: do-influencers-pov/publish.py -->"


class PublishError(ValueError):
    """Raised when publishing inputs, privacy checks, or external commands fail."""


def _require_http_url(value: str, label: str) -> str:
    parsed = urlparse(value.strip())
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        raise PublishError(f"{label} must be an http(s) URL (got {value!r})")
    return value.strip()


def _resolve_target(
    *,
    visibility: str,
    slug: str | None,
    private_uuid: str | None,
    base_url: str,
) -> tuple[str, Path, str, str]:
    """Return (visibility, site_rel_dir, data_key, publish_url)."""
    clean_base = _require_http_url(base_url, "base-url").rstrip("/")
    if visibility == "public":
        if not slug or not SLUG_RE.match(slug) or slug == "p":
            raise PublishError(
                "--slug must be lowercase kebab-case (e.g. ai-eda-notes, not 'p') for public publishes"
            )
        return "public", Path(slug), slug, f"{clean_base}/{slug}/"
    if visibility == "private":
        token = (private_uuid or str(uuid.uuid4())).strip().lower()
        try:
            parsed = uuid.UUID(token, version=4)
        except ValueError as exc:
            raise PublishError(f"--uuid must be a valid UUID-v4 (got {token!r})") from exc
        if str(parsed) != token:
            raise PublishError(f"--uuid must be canonical lowercase UUID-v4 (got {token!r})")
        return "private", Path("p") / token, f"p-{token}", f"{clean_base}/p/{token}/"
    raise PublishError(f"Unsupported visibility: {visibility!r}")


def _safe_json_for_script(value: Any) -> str:
    encoded = json.dumps(value, ensure_ascii=True, separators=(",", ":"))
    return (
        encoded.replace("&", "\\u0026")
        .replace("<", "\\u003c")
        .replace(">", "\\u003e")
        .replace("\u2028", "\\u2028")
        .replace("\u2029", "\\u2029")
    )


def _collect_public_entries(repo_dir: Path, clean_base: str) -> list[dict[str, Any]]:
    """Collect metadata ONLY for published public notes (strictly excludes /p/*)."""
    data_dir = repo_dir / "data"
    site_dir = repo_dir / "site"
    if not data_dir.is_dir():
        return []

    entries: list[dict[str, Any]] = []
    for data_file in sorted(data_dir.glob("*.json")):
        stem = data_file.stem
        if stem.startswith("p-") or not SLUG_RE.match(stem) or stem == "p":
            continue
        if not (site_dir / stem / "index.html").is_file():
            continue
        try:
            raw = json.loads(data_file.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            continue
        if not isinstance(raw, dict):
            continue
        topic = str(raw.get("topic") or stem).strip()
        subtitle = str(raw.get("subtitle") or "").strip()
        if not subtitle and isinstance(raw.get("tldr"), list) and raw["tldr"]:
            first = str(raw["tldr"][0]).strip()
            subtitle = first.split(":", 1)[0].strip() if ":" in first else first
        date_str = str(raw.get("generated_at") or "").strip()
        utc_str = str(raw.get("generated_at_utc") or date_str).strip()
        takes = raw.get("takes") if isinstance(raw.get("takes"), list) else []
        people = raw.get("people") if isinstance(raw.get("people"), list) else []
        entries.append(
            {
                "slug": stem,
                "url": f"{clean_base}/{stem}/",
                "md_url": f"{clean_base}/{stem}/brief.md",
                "has_md": (site_dir / stem / "brief.md").is_file(),
                "topic": topic,
                "subtitle": subtitle,
                "date": date_str,
                "utc": utc_str,
                "takes_count": len(takes),
                "people_count": len(people),
            }
        )

    entries.sort(key=lambda e: (e["utc"] or e["date"], e["slug"]), reverse=True)
    return entries


def _render_public_index_html(entries: list[dict[str, Any]], clean_base: str) -> str:
    """Render a clean Overprint public index page for SEO + discovery (public notes ONLY)."""
    root_url = f"{clean_base}/"
    ld_json = {
        "@context": "https://schema.org",
        "@type": "CollectionPage",
        "name": "Notes by Vincent Koc",
        "description": "Public research briefs, industry maps, and curated perspectives compiled by Vincent Koc.",
        "url": root_url,
        "inLanguage": "en",
        "author": {
            "@type": "Person",
            "name": "Vincent Koc",
            "url": "https://vincent.build/",
            "sameAs": ["https://x.com/vincent_koc", "https://github.com/vincentkoc"],
        },
        "mainEntity": {
            "@type": "ItemList",
            "itemListElement": [
                {
                    "@type": "ListItem",
                    "position": idx,
                    "url": e["url"],
                    "name": e["topic"],
                }
                for idx, e in enumerate(entries, 1)
            ],
        },
    }

    rows: list[str] = []
    for e in entries:
        stats_bits = []
        if e["takes_count"]:
            stats_bits.append(f"{e['takes_count']} takes")
        if e["people_count"]:
            stats_bits.append(f"{e['people_count']} voices")
        if e["date"]:
            stats_bits.append(e["date"])
        stats_html = " · ".join(stats_bits)
        md_link = (
            f' <a class="md-link" href="{html.escape(e["slug"], quote=True)}/brief.md">Markdown</a>'
            if e["has_md"]
            else ""
        )
        sub_html = f'<p class="item-sub">{html.escape(e["subtitle"])}</p>' if e["subtitle"] else ""
        rows.append(
            f'<li class="item">'
            f'<div class="item-head"><a class="item-title" href="{html.escape(e["slug"], quote=True)}/">'
            f'{html.escape(e["topic"])}</a>'
            f'<span class="item-meta">{html.escape(stats_html)}{md_link}</span></div>'
            f"{sub_html}</li>"
        )

    items_html = "\n        ".join(rows)
    return (
        f"<!doctype html>\n{INDEX_MARKER}\n"
        '<html lang="en">\n<head>\n<meta charset="utf-8">\n'
        '<meta name="viewport" content="width=device-width, initial-scale=1">\n'
        '<meta name="description" content="Public research notes, industry maps, and curated perspectives compiled by Vincent Koc.">\n'
        f'<link rel="canonical" href="{html.escape(root_url, quote=True)}">\n'
        '<meta name="robots" content="index, follow, max-snippet:-1, max-image-preview:large">\n'
        '<meta property="og:type" content="website">\n'
        '<meta property="og:site_name" content="Vincent Koc · Notes">\n'
        '<meta property="og:title" content="Notes by Vincent Koc">\n'
        '<meta property="og:description" content="Public research notes, industry maps, and curated perspectives compiled by Vincent Koc.">\n'
        f'<meta property="og:url" content="{html.escape(root_url, quote=True)}">\n'
        '<meta name="twitter:card" content="summary">\n'
        '<meta name="twitter:creator" content="@vincent_koc">\n'
        f'<script type="application/ld+json">{_safe_json_for_script(ld_json)}</script>\n'
        "<title>Notes · Vincent Koc</title>\n"
        "<style>\n"
        ':root{color-scheme:dark;--paper:#100d16;--ink:#f4f0f5;--muted:#b9b1c2;--rule:#3c3446;--action:#d3a4ff;'
        '--sans:"Geist","Inter",ui-sans-serif,system-ui,-apple-system,sans-serif;'
        '--mono:"Geist Mono",ui-monospace,SFMono-Regular,Menlo,monospace}\n'
        "@media(prefers-color-scheme:light){:root{color-scheme:light;--paper:#fafafa;--ink:#1f1f1f;--muted:#5d5d60;--rule:#d9d9da;--action:#204ad6}}\n"
        "*{box-sizing:border-box}html,body{margin:0;padding:0;min-height:100%;background:var(--paper);color:var(--ink);"
        "font:400 15px/1.6 var(--sans);-webkit-font-smoothing:antialiased}\n"
        "a{color:var(--action);text-underline-offset:3px}\n"
        ".top{border-bottom:1px solid color-mix(in srgb,var(--rule) 55%,transparent)}\n"
        ".top-in,.wrap{max-width:860px;margin:0 auto;padding:12px 22px}\n"
        ".top-in{display:flex;align-items:center;justify-content:space-between;gap:12px;font:500 12.5px/1.4 var(--mono);color:var(--muted)}\n"
        ".byline{display:inline-flex;align-items:center;gap:6px;color:var(--muted);text-decoration:none}\n"
        ".byline b{color:var(--ink);font-weight:650}.byline svg{width:13px;height:13px;color:var(--ink)}\n"
        ".wrap{padding:36px 22px 64px;display:grid;gap:24px}\n"
        "h1{margin:0;font-size:clamp(28px,4vw,38px);font-weight:700;letter-spacing:-0.03em;line-height:1.08}\n"
        ".deck{margin:6px 0 0;color:var(--muted);font-size:15px}\n"
        ".list{list-style:none;margin:0;padding:0;border-top:1px solid color-mix(in srgb,var(--rule) 65%,transparent)}\n"
        ".item{padding:18px 0;border-bottom:1px solid color-mix(in srgb,var(--rule) 45%,transparent);display:grid;gap:6px}\n"
        ".item-head{display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;gap:8px 16px}\n"
        ".item-title{font-size:18px;font-weight:680;color:var(--ink);text-decoration:none}\n"
        ".item-title:hover{color:var(--action);text-decoration:underline}\n"
        ".item-meta{font:500 12px/1.4 var(--mono);color:var(--muted);white-space:nowrap}\n"
        ".md-link{margin-left:8px;color:var(--muted);text-decoration:underline}\n"
        ".item-sub{margin:0;font-size:14.5px;color:color-mix(in srgb,var(--ink) 86%,var(--muted))}\n"
        "footer{padding-top:12px;font:400 12px/1.5 var(--mono);color:var(--muted)}\n"
        "</style>\n</head>\n<body>\n"
        '<header class="top"><div class="top-in">'
        '<a class="byline" href="https://x.com/vincent_koc" rel="noopener noreferrer"><span>compiled by</span>'
        '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg>'
        "<b>vincentkoc</b></a>"
        '<a href="https://vincent.build/">vincent.build</a>'
        "</div></header>\n"
        '<main class="wrap">\n'
        '  <section><h1>Notes</h1><p class="deck">Public research briefs and curated engineering perspectives.</p></section>\n'
        f'  <ul class="list">\n        {items_html}\n  </ul>\n'
        '  <footer><a href="sitemap.xml">sitemap.xml</a> · <a href="llms.txt">llms.txt</a></footer>\n'
        "</main>\n</body>\n</html>\n"
    )


def sync_site_config_and_seo(repo_dir: Path, base_url: str, redirect_root: str) -> list[dict[str, Any]]:
    """Maintain Cloudflare _headers, robots.txt, sitemap.xml, llms.txt, and root index/redirect.

    Strictly excludes /p/* from all public indexes, sitemaps, and llms.txt.
    """
    clean_base = _require_http_url(base_url, "base-url").rstrip("/")
    root_url = _require_http_url(redirect_root, "redirect-root")
    site_dir = repo_dir / "site"
    site_dir.mkdir(parents=True, exist_ok=True)

    # Always write hardened headers: public cache for SEO pages, strict privacy override for /p/*
    (site_dir / "_headers").write_text(
        "/*\n"
        "  X-Content-Type-Options: nosniff\n"
        "  X-Frame-Options: DENY\n"
        "  Referrer-Policy: strict-origin-when-cross-origin\n"
        "  Cache-Control: public, max-age=300, stale-while-revalidate=86400\n"
        "\n"
        "/p/*\n"
        "  X-Robots-Tag: noindex, nofollow, noarchive\n"
        "  Referrer-Policy: no-referrer\n"
        "  Cache-Control: private, no-store, max-age=0\n",
        encoding="utf-8",
    )

    # Always advertise sitemap.xml while disallowing /p/
    (site_dir / "robots.txt").write_text(
        "User-agent: *\n"
        "Allow: /\n"
        "Disallow: /p/\n"
        "\n"
        f"Sitemap: {clean_base}/sitemap.xml\n",
        encoding="utf-8",
    )

    public_entries = _collect_public_entries(repo_dir, clean_base)

    # Sitemap (strictly public URLs only; valid empty urlset when 0 public notes exist)
    xml_lines = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ]
    if public_entries:
        latest_date = next((e["date"] for e in public_entries if e["date"]), "")
        xml_lines.append("  <url>")
        xml_lines.append(f"    <loc>{xml_escape(clean_base + '/')}</loc>")
        if latest_date:
            xml_lines.append(f"    <lastmod>{xml_escape(latest_date)}</lastmod>")
        xml_lines.append("  </url>")
    for e in public_entries:
        xml_lines.append("  <url>")
        xml_lines.append(f"    <loc>{xml_escape(e['url'])}</loc>")
        if e["date"]:
            xml_lines.append(f"    <lastmod>{xml_escape(e['date'])}</lastmod>")
        xml_lines.append("  </url>")
    xml_lines.append("</urlset>")
    (site_dir / "sitemap.xml").write_text("\n".join(xml_lines) + "\n", encoding="utf-8")

    # llms.txt for AI search engines (strictly public URLs only)
    llms_lines = [
        "# Vincent Koc · Notes",
        "",
        f"Public research notes and structured briefs published at {clean_base}/.",
        "Author: Vincent Koc (https://vincent.build/, https://x.com/vincent_koc)",
        "",
    ]
    if public_entries:
        llms_lines.append("## Public Notes")
        llms_lines.append("")
        for e in public_entries:
            desc = f": {e['subtitle']}" if e["subtitle"] else ""
            md_part = f" (Markdown: {e['md_url']})" if e["has_md"] else ""
            llms_lines.append(f"- [{e['topic']}]({e['url']}){desc}{md_part}")
    else:
        llms_lines.append("No public notes published yet. See https://vincent.build/.")
    (site_dir / "llms.txt").write_text("\n".join(llms_lines) + "\n", encoding="utf-8")

    # Smart root handling: public Overprint index when >=1 public note exists; 302 redirect when 0 public notes
    index_path = site_dir / "index.html"
    redirects_path = site_dir / "_redirects"
    existing_redirects = (
        redirects_path.read_text(encoding="utf-8").splitlines()
        if redirects_path.exists()
        else []
    )
    non_root_redirects = [
        ln for ln in existing_redirects
        if ln.strip() and not re.match(r"^/\s+\S+", ln.strip())
    ]

    if public_entries:
        if index_path.exists():
            cur = index_path.read_text(encoding="utf-8")
            if INDEX_MARKER not in cur:
                raise PublishError(
                    "site/index.html exists without generator marker; refusing to overwrite manual root index"
                )
        index_path.write_text(_render_public_index_html(public_entries, clean_base), encoding="utf-8")
        if non_root_redirects:
            redirects_path.write_text("\n".join(non_root_redirects) + "\n", encoding="utf-8")
        elif redirects_path.exists():
            redirects_path.unlink()
    else:
        if index_path.exists():
            cur = index_path.read_text(encoding="utf-8")
            if INDEX_MARKER not in cur:
                raise PublishError(
                    "site/index.html exists and would shadow the root redirect in site/_redirects; remove it first"
                )
            index_path.unlink()
        redir_lines = [f"/ {root_url} 302"] + non_root_redirects
        redirects_path.write_text("\n".join(redir_lines) + "\n", encoding="utf-8")

    return public_entries


def ensure_private_meta_tags(html_text: str) -> str:
    """Ensure private HTML pages carry noindex,nofollow and no-referrer meta tags."""
    additions: list[str] = []
    if not ROBOTS_META_RE.search(html_text):
        additions.append('<meta name="robots" content="noindex, nofollow">')
    if not REFERRER_META_RE.search(html_text):
        additions.append('<meta name="referrer" content="no-referrer">')
    if not additions:
        return html_text
    match = HEAD_CLOSE_RE.search(html_text)
    if not match:
        raise PublishError("Pre-rendered HTML is missing </head>; cannot inject privacy meta tags")
    block = "\n".join(additions) + "\n"
    return html_text[: match.start()] + block + html_text[match.start() :]


def extract_embedded_payloads(html_text: str) -> tuple[dict[str, Any] | None, str | None]:
    """Extract optional pov-data JSON and pov-markdown strings from rendered HTML."""
    data_obj: dict[str, Any] | None = None
    md_text: str | None = None

    m_data = POV_DATA_RE.search(html_text)
    if m_data:
        try:
            parsed = json.loads(m_data.group(1))
            if isinstance(parsed, dict):
                data_obj = parsed
        except json.JSONDecodeError:
            pass

    m_md = POV_MD_RE.search(html_text)
    if m_md:
        try:
            parsed_md = json.loads(m_md.group(1))
            if isinstance(parsed_md, str):
                md_text = parsed_md
        except json.JSONDecodeError:
            pass

    return data_obj, md_text


def _run(
    cmd: list[str],
    *,
    cwd: Path | None = None,
    env: dict[str, str] | None = None,
    capture: bool = True,
) -> subprocess.CompletedProcess[str]:
    result = subprocess.run(
        cmd,
        cwd=str(cwd) if cwd else None,
        env=env,
        text=True,
        capture_output=capture,
        check=False,
    )
    if result.returncode != 0:
        detail = (result.stderr or result.stdout or "").strip()
        raise PublishError(f"Command failed ({result.returncode}): {' '.join(cmd[:3])}: {detail}")
    return result


def verify_github_repo_private(repo_dir: Path) -> str:
    """Fail closed if the backing GitHub repository is not private."""
    origin = _run(["git", "-C", str(repo_dir), "remote", "get-url", "origin"]).stdout.strip()
    m = re.search(r"github\.com[:/]([^/\s]+/[^/\s]+?)(?:\.git)?$", origin)
    if not m:
        raise PublishError(f"Could not parse GitHub owner/repo from origin remote: {origin!r}")
    slug = m.group(1)
    gh_bin = shutil.which("ghx") or shutil.which("gh")
    if not gh_bin:
        raise PublishError("Neither ghx nor gh found; cannot verify backing repository is private")
    raw = _run([gh_bin, "api", f"repos/{slug}", "--jq", ".private"]).stdout.strip().lower()
    if raw != "true":
        raise PublishError(f"Refusing to publish: GitHub repo {slug} is NOT private (got {raw!r})")
    return slug


def stage_brief(
    *,
    repo_dir: Path,
    input_json: Path | None,
    html_input: Path | None,
    visibility: str,
    slug: str | None,
    private_uuid: str | None,
    base_url: str,
    redirect_root: str,
    no_inline_avatars: bool,
    og_image: Path | None = None,
    allow_em_dash: bool = False,
) -> dict[str, str]:
    """Render or copy HTML/Markdown/JSON into repo_dir and refresh site SEO/privacy config."""
    if bool(input_json) == bool(html_input):
        raise PublishError("Provide exactly one of input_json or --html-input")

    vis, rel_dir, data_key, publish_url = _resolve_target(
        visibility=visibility,
        slug=slug,
        private_uuid=private_uuid,
        base_url=base_url,
    )

    site_dir = repo_dir / "site"
    data_dir = repo_dir / "data"
    saved_image = data_dir / f"{data_key}.og.png"
    image_source = og_image if og_image is not None else (saved_image if saved_image.exists() else None)
    image_bytes = None
    if image_source is not None:
        if input_json is None:
            raise PublishError("Social image publishing requires structured JSON, not --html-input")
        with image_source.open("rb") as image_file:
            image_bytes = image_file.read(5_000_001)
        # Check PNG magic + IHDR dimensions without transcoding the approved card.
        if (
            len(image_bytes) > 5_000_000
            or not image_bytes.startswith(b"\x89PNG\r\n\x1a\n" + struct.pack(">I4sII", 13, b"IHDR", 1200, 630))
            or not image_bytes.endswith(b"\x00\x00\x00\x00IEND\xaeB`\x82")
        ):
            raise PublishError("Social image must be a 1200×630 PNG no larger than 5 MB")
    site_dir.mkdir(parents=True, exist_ok=True)
    data_dir.mkdir(parents=True, exist_ok=True)

    out_dir = site_dir / rel_dir
    out_dir.mkdir(parents=True, exist_ok=True)
    out_html = out_dir / "index.html"
    out_md = out_dir / "brief.md"
    out_data = data_dir / f"{data_key}.json"

    if input_json is not None:
        if not input_json.is_file():
            raise PublishError(f"Input JSON not found: {input_json}")
        cmd = [
            sys.executable,
            "-I",
            "-B",
            str(RENDER_PY),
            str(input_json),
            "--markdown",
            str(out_md),
            "--html",
            str(out_html),
            "--visibility",
            vis,
            "--base-url",
            base_url.rstrip("/"),
        ]
        if vis == "public":
            cmd.extend(["--slug", rel_dir.name])
        else:
            cmd.extend(["--uuid", rel_dir.name])
        if no_inline_avatars:
            cmd.append("--no-inline-avatars")
        if allow_em_dash:
            cmd.append("--allow-em-dash")
        if image_bytes is not None:
            cmd.extend(["--og-image-version", hashlib.sha256(image_bytes).hexdigest()[:16]])
        _run(cmd)
        if input_json.resolve() != out_data.resolve():
            shutil.copyfile(input_json, out_data)
        if image_bytes is not None:
            if image_source != saved_image:
                saved_image.write_bytes(image_bytes)
            (out_dir / "og.png").write_bytes(image_bytes)
    else:
        assert html_input is not None
        if not html_input.is_file():
            raise PublishError(f"Pre-rendered HTML not found: {html_input}")
        html_text = html_input.read_text(encoding="utf-8")
        if vis == "private":
            html_text = ensure_private_meta_tags(html_text)
        out_html.write_text(html_text, encoding="utf-8")
        data_obj, md_text = extract_embedded_payloads(html_text)
        if data_obj is not None:
            out_data.write_text(json.dumps(data_obj, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        if md_text is not None:
            out_md.write_text(md_text, encoding="utf-8")

    public_entries = sync_site_config_and_seo(repo_dir, base_url, redirect_root)

    return {
        "visibility": vis,
        "rel_dir": rel_dir.as_posix(),
        "data_key": data_key,
        "publish_url": publish_url,
        "out_html": str(out_html),
        "public_count": str(len(public_entries)),
    }


def republish_all(
    *,
    repo_dir: Path,
    base_url: str,
    redirect_root: str,
    no_inline_avatars: bool,
) -> list[dict[str, str]]:
    """Re-render every JSON record under data/ with the current template and refresh SEO files."""
    data_dir = repo_dir / "data"
    if not data_dir.is_dir():
        raise PublishError(f"No data/ directory found in {repo_dir}")

    results: list[dict[str, str]] = []
    for data_file in sorted(data_dir.glob("*.json")):
        stem = data_file.stem
        if stem.startswith("p-"):
            token = stem[2:]
            if not UUID_V4_RE.match(token):
                raise PublishError(f"Unexpected private data filename (expected p-<uuid-v4>.json): {data_file.name}")
            info = stage_brief(
                repo_dir=repo_dir,
                input_json=data_file,
                html_input=None,
                visibility="private",
                slug=None,
                private_uuid=token,
                base_url=base_url,
                redirect_root=redirect_root,
                no_inline_avatars=no_inline_avatars,
                allow_em_dash=True,
            )
        else:
            if not SLUG_RE.match(stem) or stem == "p":
                raise PublishError(f"Unexpected public data filename (expected kebab-case .json): {data_file.name}")
            info = stage_brief(
                repo_dir=repo_dir,
                input_json=data_file,
                html_input=None,
                visibility="public",
                slug=stem,
                private_uuid=None,
                base_url=base_url,
                redirect_root=redirect_root,
                no_inline_avatars=no_inline_avatars,
                allow_em_dash=True,
            )
        results.append(info)

    sync_site_config_and_seo(repo_dir, base_url, redirect_root)
    return results


def git_commit_and_push(repo_dir: Path, message: str) -> str:
    """Stage data/ and site/, commit if changed, push origin HEAD, and return HEAD SHA."""
    _run(["git", "-C", str(repo_dir), "add", "-A", "data", "site"])
    status = _run(["git", "-C", str(repo_dir), "status", "--porcelain"]).stdout.strip()
    if status:
        _run(["git", "-C", str(repo_dir), "commit", "-m", message])
    _run(["git", "-C", str(repo_dir), "push", "-u", "origin", "HEAD"])
    return _run(["git", "-C", str(repo_dir), "rev-parse", "HEAD"]).stdout.strip()


def deploy_cloudflare_pages(repo_dir: Path, project: str, branch: str = "main",
                            wrapper: list[str] | None = None) -> str:
    """Deploy site/ directly to Cloudflare Pages via wrangler.

    Credentials come from CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID, either already in the
    environment or injected by `wrapper`, a command prefix for your own secret manager (for example
    `op run --env-file=cloudflare.env --` or `doppler run --`). Nothing about the wrapper is stored.
    """
    if not wrapper:
        for name in ("CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID"):
            if not os.environ.get(name, "").strip():
                raise PublishError(f"{name} is required for Cloudflare Pages deploy (or set --deploy-wrapper)")

    wrangler = shutil.which("wrangler")
    cmd = list(wrapper or []) + ([wrangler] if wrangler else ["npx", "--yes", "wrangler@latest"])
    cmd.extend(
        [
            "pages",
            "deploy",
            str(repo_dir / "site"),
            "--project-name",
            project,
            "--branch",
            branch,
            "--commit-dirty=true",
        ]
    )
    res = _run(cmd, cwd=repo_dir, capture=True)
    return (res.stdout + "\n" + res.stderr).strip()


def is_internal_note(path: Path) -> bool:
    """Gist notes are internal unless they set \"internal\": false; POV briefs are public-safe unless marked."""
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return False
    if not isinstance(data, dict):
        return False
    return bool(data.get("internal", data.get("kind") == "gist"))


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    default_repo_env = os.environ.get("NOTES_PAGES_REPO") or os.environ.get("POV_PAGES_REPO")
    parser = argparse.ArgumentParser(
        description="Stage, commit to private notes-pages repo, and direct-deploy to Cloudflare Pages."
    )
    parser.add_argument("input_json", nargs="?", type=Path, help="Structured brief JSON to render and publish")
    parser.add_argument("--html-input", type=Path, help="Already-rendered self-contained HTML file to publish")
    parser.add_argument("--og-image", type=Path, help="Approved 1200×630 PNG social card for a structured JSON note")
    parser.add_argument(
        "--republish-all",
        action="store_true",
        help="Re-render every JSON file in data/ with the current skill template and rebuild public SEO files",
    )
    parser.add_argument(
        "--repo-dir",
        type=Path,
        default=Path(default_repo_env) if default_repo_env else None,
        help="Path to local clone of private notes-pages repo (or set NOTES_PAGES_REPO)",
    )
    vis_group = parser.add_mutually_exclusive_group()
    vis_group.add_argument("--private", action="store_true", help="Publish as unlisted /p/<uuid-v4>/ (default)")
    vis_group.add_argument("--public", metavar="SLUG", help="Publish publicly at /<SLUG>/ with full SEO")
    parser.add_argument("--uuid", dest="private_uuid", help="Explicit UUID-v4 to update an existing private link")
    parser.add_argument("--project", default=DEFAULT_PROJECT, help=f"Cloudflare Pages project (default: {DEFAULT_PROJECT})")
    parser.add_argument("--base-url", default=DEFAULT_BASE_URL, help=f"Base URL (default: {DEFAULT_BASE_URL})")
    parser.add_argument(
        "--redirect-root",
        default=DEFAULT_REDIRECT_ROOT,
        help=f"Root redirect target when 0 public notes exist (default: {DEFAULT_REDIRECT_ROOT})",
    )
    parser.add_argument("--no-inline-avatars", action="store_true", help="Pass --no-inline-avatars to render.py")
    parser.add_argument(
        "--deploy-wrapper",
        default=os.environ.get("NOTES_DEPLOY_WRAPPER", ""),
        help="Command prefix that injects Cloudflare credentials, e.g. 'op run --env-file=cf.env --' "
        "(default: $NOTES_DEPLOY_WRAPPER)",
    )
    parser.add_argument("--verify-live", action="store_true",
                        help="After deploying, compare live bytes and privacy headers with the staged files")
    parser.add_argument("--allow-internal", action="store_true",
                        help="Publish a note marked internal (gist notes default to internal); unlisted is not authenticated")
    parser.add_argument("--no-push", action="store_true", help="Skip git commit/push")
    parser.add_argument("--no-deploy", action="store_true", help="Skip Cloudflare Pages upload")
    parser.add_argument("--dry-run", action="store_true", help="Stage and validate only; skip git push and deploy")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    try:
        if args.repo_dir is None:
            raise PublishError("Pass --repo-dir PATH or set NOTES_PAGES_REPO to the private notes-pages checkout")
        if not (args.repo_dir / ".git").exists():
            raise PublishError(f"Not a Git repository: {args.repo_dir}")

        no_push = args.no_push or args.dry_run
        no_deploy = args.no_deploy or args.dry_run

        if not no_push:
            verify_github_repo_private(args.repo_dir)

        if args.republish_all:
            if args.input_json or args.html_input or args.og_image:
                raise PublishError("Cannot combine --republish-all with input_json, --html-input, or --og-image")
            items = republish_all(
                repo_dir=args.repo_dir,
                base_url=args.base_url,
                redirect_root=args.redirect_root,
                no_inline_avatars=args.no_inline_avatars,
            )
            commit_msg = f"publish(republish-all): refreshed {len(items)} note(s)"
        else:
            if args.input_json and not args.allow_internal and is_internal_note(args.input_json):
                raise PublishError("This note is internal (kind: gist defaults to internal). Keep it local, or pass "
                                   "--allow-internal for a deliberately shared copy behind your own access control.")
            if args.public:
                visibility = "public"
                slug = args.public
            else:
                visibility = "private"
                slug = None
            info = stage_brief(
                repo_dir=args.repo_dir,
                input_json=args.input_json,
                html_input=args.html_input,
                visibility=visibility,
                slug=slug,
                private_uuid=args.private_uuid,
                base_url=args.base_url,
                redirect_root=args.redirect_root,
                no_inline_avatars=args.no_inline_avatars,
                og_image=args.og_image,
            )
            items = [info]
            commit_msg = f"publish({info['visibility']}): {info['rel_dir']}"

        if not no_push:
            sha = git_commit_and_push(args.repo_dir, commit_msg)
            print(f"git_commit={sha}")

        if not no_deploy:
            output = deploy_cloudflare_pages(args.repo_dir, args.project,
                                             wrapper=shlex.split(args.deploy_wrapper) if args.deploy_wrapper else None)
            for line in output.splitlines():
                if "pages.dev" in line or "Success" in line or "Uploading" in line:
                    print(line)

        for info in items:
            print(f"visibility={info['visibility']}")
            print(f"publish_url={info['publish_url']}")
            print(f"staged_html={info['out_html']}")
        if args.verify_live and not no_deploy:
            sys.path.insert(0, str(SCRIPT_DIR))
            import verify_live  # noqa: PLC0415

            failed = [info["publish_url"] for info in items
                      if verify_live.main(["--repo-dir", str(args.repo_dir), "--url", info["publish_url"]]) != 0]
            if failed:
                raise PublishError(f"live verification failed for {', '.join(failed)}")
        return 0
    except (OSError, PublishError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
