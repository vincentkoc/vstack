#!/usr/bin/env python3
"""Verify a deployed note against the staged files in the backing repo.

Checks, with retries for CDN propagation:
  * live index.html, brief.md and og.png (when staged) are byte-identical to site/<path>/,
  * private notes (/p/<uuid>/) send X-Robots-Tag noindex/nofollow/noarchive, a no-referrer
    Referrer-Policy and Cache-Control no-store on HTML and Markdown,
  * private notes are absent from sitemap.xml and llms.txt and robots.txt disallows /p/,
  * public notes are not marked noindex.

Stdlib only; honours the usual HTTP(S)_PROXY variables. Exit 0 when every check passes, 1 otherwise.
"""

from __future__ import annotations

import argparse
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Callable

Fetch = Callable[[str], "tuple[int, dict[str, str], bytes]"]
# Cloudflare Web Analytics can inject this beacon into HTML responses after upload.
BEACON_RE = re.compile(rb'<script[^>]+src="https://static\.cloudflareinsights\.com/beacon\.min\.js[^"]*"[^>]*></script>\n?')


def strip_injected(body: bytes) -> tuple[bytes, bool]:
    cleaned, count = BEACON_RE.subn(b"", body)
    return cleaned, bool(count)


def default_fetch(url: str) -> tuple[int, dict[str, str], bytes]:
    req = urllib.request.Request(url, headers={"User-Agent": "do-influencers-pov-verify/1.0", "Cache-Control": "no-cache"})
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            return resp.status, {k.lower(): v for k, v in resp.headers.items()}, resp.read()
    except urllib.error.HTTPError as exc:
        return exc.code, {k.lower(): v for k, v in exc.headers.items()}, b""


def header_issues(headers: dict[str, str], private: bool) -> list[str]:
    robots = headers.get("x-robots-tag", "").lower()
    issues = []
    if private:
        for token in ("noindex", "nofollow", "noarchive"):
            if token not in robots:
                issues.append(f"X-Robots-Tag missing {token}")
        if "no-referrer" not in headers.get("referrer-policy", "").lower():
            issues.append("Referrer-Policy missing no-referrer")
        if "no-store" not in headers.get("cache-control", "").lower():
            issues.append("Cache-Control missing no-store")
    elif "noindex" in robots:
        issues.append("public note is marked noindex")
    return issues


def discovery_issues(token: str, sitemap: str, llms: str, robots: str) -> list[str]:
    issues = [f"{name} mentions the private note" for name, body in (("sitemap.xml", sitemap), ("llms.txt", llms)) if token in body]
    if "disallow: /p/" not in robots.lower():
        issues.append("robots.txt does not disallow /p/")
    return issues


def verify(repo_dir: Path, url: str, fetch: Fetch = default_fetch, retries: int = 6, delay: float = 5.0) -> list[str]:
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme != "https" or not parsed.netloc:
        return ["URL must be an absolute https URL"]
    rel = parsed.path.strip("/")
    base = f"{parsed.scheme}://{parsed.netloc}"
    local = repo_dir / "site" / rel
    if not (local / "index.html").is_file():
        return [f"nothing staged at site/{rel}/index.html"]
    private = rel.startswith("p/")
    files = ["index.html", "brief.md"] + (["og.png"] if (local / "og.png").is_file() else [])
    issues: list[str] = []
    for attempt in range(retries):
        issues = []
        for name in files:
            live = f"{base}/{rel}/{'' if name == 'index.html' else name}"
            status, headers, body = fetch(f"{live}?verify={int(time.time())}-{attempt}")
            if status != 200:
                issues.append(f"{name}: HTTP {status}")
                continue
            if name == "index.html":
                body, injected = strip_injected(body)
                if injected and attempt == 0:
                    print("note: the host injects a Cloudflare Web Analytics beacon into this page")
            if body != (local / name).read_bytes():
                issues.append(f"{name}: live bytes differ from staged file")
            if name != "og.png":
                issues.extend(f"{name}: {issue}" for issue in header_issues(headers, private))
        if not any("differ" in i or "HTTP" in i for i in issues) or attempt == retries - 1:
            break
        time.sleep(delay)
    if private:
        token = rel.split("/", 1)[1] if "/" in rel else rel
        texts = [fetch(f"{base}/{name}")[2].decode("utf-8", "replace") for name in ("sitemap.xml", "llms.txt", "robots.txt")]
        issues.extend(discovery_issues(token, *texts))
    return issues


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--repo-dir", type=Path, required=True, help="Backing repo with the staged site/ directory")
    ap.add_argument("--url", required=True, help="Live note URL, for example https://notes.example.com/p/<uuid>/")
    ap.add_argument("--retries", type=int, default=6)
    ap.add_argument("--delay", type=float, default=5.0)
    args = ap.parse_args(argv)
    issues = verify(args.repo_dir, args.url, retries=max(1, args.retries), delay=args.delay)
    for issue in issues:
        print(f"FAIL {issue}")
    print("live note verified" if not issues else f"{len(issues)} live check(s) failed")
    return 1 if issues else 0


if __name__ == "__main__":
    sys.exit(main())
