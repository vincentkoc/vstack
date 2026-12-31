#!/usr/bin/env python3
"""Check a live site's launch basics: crawl files, language pages and share cards.

    python3 -I -B check_site.py https://example.com --locales en,zh-CN,zh-TW,ja,ko,es,fr,de,ru
    python3 -I -B check_site.py https://example.com --locales en,de --www --lowercase

English (the first locale) lives at /, every other locale at /<locale>/.
Exits non-zero when any check fails. Standard library only.
"""
import argparse
import hashlib
import json
import re
import struct
import sys
import urllib.error
import urllib.request
import uuid
from html.parser import HTMLParser
from urllib.parse import urljoin, urlsplit

UA = "Mozilla/5.0 (compatible; site-launch-check/1.0)"
failures = []


def ok(cond, what):
    print(("PASS " if cond else "FAIL ") + what)
    if not cond:
        failures.append(what)
    return cond


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def fetch(url, follow=True):
    opener = urllib.request.build_opener() if follow else urllib.request.build_opener(NoRedirect)
    request = urllib.request.Request(url, headers={"User-Agent": UA})
    try:
        with opener.open(request, timeout=30) as reply:
            return reply.status, {k.lower(): v for k, v in reply.headers.items()}, reply.read()
    except urllib.error.HTTPError as error:
        return error.code, {k.lower(): v for k, v in error.headers.items()}, error.read()


class Head(HTMLParser):
    def __init__(self):
        super().__init__()
        self.meta, self.links, self.lang, self.ld = {}, [], None, []
        self._ld = False

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag == "html":
            self.lang = a.get("lang")
        elif tag == "meta" and (a.get("property") or a.get("name")):
            key = a.get("property") or a.get("name")
            self.meta.setdefault(key, []).append(a.get("content", ""))
        elif tag == "link":
            self.links.append(a)
        elif tag == "script" and a.get("type") == "application/ld+json":
            self._ld = True
            self.ld.append("")

    def handle_endtag(self, tag):
        if tag == "script":
            self._ld = False

    def handle_data(self, data):
        if self._ld:
            self.ld[-1] += data


def png_size(data):
    if data[:8] != b"\x89PNG\r\n\x1a\n":
        return None
    return struct.unpack(">II", data[16:24])


def check_page(origin, locale, locales, page_url):
    status, headers, body = fetch(page_url(locale))
    if not ok(status == 200, f"{locale}: {page_url(locale)} returns 200 (got {status})"):
        return {}
    head = Head()
    head.feed(body.decode("utf-8", "replace"))
    m = lambda key: (head.meta.get(key) or [None])[0]
    ok(head.lang == locale, f"{locale}: <html lang> is {locale} (got {head.lang})")
    canon = [l.get("href") for l in head.links if l.get("rel") == "canonical"]
    ok(canon == [page_url(locale)], f"{locale}: canonical is its own URL (got {canon})")
    alts = {l.get("hreflang"): l.get("href") for l in head.links if l.get("rel") == "alternate" and l.get("hreflang")}
    want = {l: page_url(l) for l in locales} | {"x-default": page_url(locales[0])}
    ok(alts == want, f"{locale}: hreflang lists every language and x-default")
    ok(m("og:url") == page_url(locale), f"{locale}: og:url matches the canonical")
    ok(bool(m("og:locale")), f"{locale}: og:locale set ({m('og:locale')})")
    ok(len(head.meta.get("og:locale:alternate", [])) == len(locales) - 1, f"{locale}: og:locale:alternate lists the other {len(locales) - 1}")
    for key in ["og:title", "og:description", "og:image:alt", "twitter:title", "twitter:description"]:
        ok(bool(m(key)), f"{locale}: {key} present")
    ok(m("twitter:card") == "summary_large_image", f"{locale}: twitter:card is summary_large_image")
    ok(m("twitter:image") == m("og:image"), f"{locale}: twitter:image matches og:image")
    image = m("og:image") or ""
    status, headers, png = fetch(image) if image else (0, {}, b"")
    ok(status == 200 and headers.get("content-type", "").startswith("image/png"), f"{locale}: og:image {image} is a PNG")
    ok(png_size(png) == (1200, 630), f"{locale}: og:image is 1200x630 (got {png_size(png)})")
    digest = re.search(r"-([a-f0-9]{12})\.png$", image)
    if digest:
        ok(hashlib.sha256(png).hexdigest()[:12] == digest[1], f"{locale}: card name matches its bytes")
        ok("immutable" in headers.get("cache-control", ""), f"{locale}: hashed card is cached immutable")
    for block in head.ld:
        try:
            json.loads(block)
            ok(True, f"{locale}: JSON-LD parses")
        except ValueError:
            ok(False, f"{locale}: JSON-LD parses")
    return {"title": m("og:title"), "image": image}


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("origin", help="https://example.com")
    parser.add_argument("--locales", default="en", help="comma list, English first")
    parser.add_argument("--www", action="store_true", help="expect www to 301 to the apex")
    parser.add_argument("--lowercase", action="store_true", help="expect /zh-cn/ style aliases to 301")
    args = parser.parse_args()
    origin = args.origin.rstrip("/")
    locales = args.locales.split(",")
    page_url = lambda l: f"{origin}/" if l == locales[0] else f"{origin}/{l}/"

    status, _, robots = fetch(f"{origin}/robots.txt")
    ok(status == 200 and f"Sitemap: {origin}/sitemap.xml" in robots.decode(), "robots.txt names the sitemap")
    status, _, sitemap = fetch(f"{origin}/sitemap.xml")
    sitemap = sitemap.decode("utf-8", "replace")
    ok(status == 200, "sitemap.xml returns 200")
    for l in locales:
        ok(f"<loc>{page_url(l)}</loc>" in sitemap, f"sitemap lists {page_url(l)}")
    status, headers, _ = fetch(f"{origin}/llms.txt")
    ok(status == 200 and headers.get("content-type", "").startswith("text/plain"), "llms.txt is served as text")
    status, _, _ = fetch(f"{origin}/{uuid.uuid4().hex}")
    ok(status == 404, f"a missing path returns 404, not the home page (got {status})")

    seen = {l: check_page(origin, l, locales, page_url) for l in locales}
    base = seen.get(locales[0], {})
    for l in locales[1:]:
        ok(seen[l].get("title") != base.get("title"), f"{l}: og:title is translated")
        ok(seen[l].get("image") != base.get("image"), f"{l}: share card is its own")

    host = urlsplit(origin).hostname
    if args.www:
        status, headers, _ = fetch(f"https://www.{host}/x?y=1", follow=False)
        ok(status == 301 and headers.get("location") == f"{origin}/x?y=1", f"www redirects to the apex with path and query (got {status} {headers.get('Location')})")
    if args.lowercase:
        for l in locales[1:]:
            if l != l.lower():
                status, headers, _ = fetch(f"{origin}/{l.lower()}/", follow=False)
                where = urljoin(origin, headers.get("location", ""))
                ok(status in (301, 308) and where == page_url(l), f"/{l.lower()}/ redirects to /{l}/ (got {status} {where})")

    print(f"\n{len(failures)} failed")
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
