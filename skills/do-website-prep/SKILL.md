---
name: do-website-prep
description: Prepare a static project website for launch with domain and redirects, crawl files, social cards, structured data, cache rules, one static page per language with its own canonical and share card, and live verification.
disable-model-invocation: true
license: MIT
metadata:
  source: "https://github.com/vincentkoc/vstack"
---

# Website Prep

## Purpose

Take a project site from "it renders" to launch-ready. Search engines, link unfurlers and agents should each see the right page in the right language, and every claim should be checked on the live domain, not just in the repository.

## When to use

- The user is about to launch or announce a site, or asks for "the SEO stuff", "share cards", "robots/sitemap/llms.txt" or "make it like the other site".
- A multilingual site translates in the browser only, shares one URL for every language, or unfurls in English everywhere.
- A domain was just bought or moved, and redirects, caching and deploys need wiring.

Not for content strategy, paid SEO tools, analytics setup or posting the launch. Those need a separate request.

## Flow

```mermaid
stateDiagram-v2
    [*] --> Survey
    Survey --> Plan: site, host, languages and current head known
    Plan --> Blocked: domain or deploy credentials missing
    Blocked --> [*]: report the exact missing access
    Plan --> Build: gaps listed
    Build --> Check: generator and tests pass locally
    Check --> Build: a check fails
    Check --> Land: PR checks green
    Land --> Deploy
    Deploy --> VerifyLive
    VerifyLive --> Build: live check fails
    VerifyLive --> [*]: check_site.py passes on the domain
```

## Workflow

### 1. Survey before building

Read the site source, its generator or build, its tests and how it deploys (Cloudflare Workers static assets, Pages direct upload, GitHub Pages, and so on). Fetch the live head of every page. Write down what exists and what is missing. Reuse the repository's own patterns, such as `--check` generators and `_headers`, rather than adding a framework.

### 2. Domain, hosting and errors

- Serve on the apex and send `www` to it with a 301 that keeps the path and query.
- A missing path must return a real 404 page, not the home page with a 200. Turn off any SPA fallback.
- Mark preview and `*.pages.dev`-style hosts `X-Robots-Tag: noindex`.
- If the CDN injects scripts (for example the Cloudflare analytics beacon), add `no-transform` or turn the feature off, so the served bytes match the repository.

### 3. One static page per language

Use the set and detection rules in [references/languages.md](references/languages.md): en at `/`, then zh-CN, zh-TW, ja, ko, es, fr, de and ru at `/<tag>/`.

- Generate each page from the English source plus a locale file with one script that has a `--check` mode, and run that mode in CI. Never hand-edit generated pages.
- Prerender translated body text into the HTML. Pages must read correctly without JavaScript, and crawlers and unfurlers do not run it.
- Each page carries:
  - `<html lang>`
  - a self canonical
  - `hreflang` for every language plus `x-default`
  - `og:url`, `og:locale` and an `og:locale:alternate` for each other language
  - translated `<title>`, description, `og:`/`twitter:` title and description, and image alt text
  - its own share card
  - JSON-LD with that page's `url`, `inLanguage` and translated description
- The language picker navigates between pages and remembers the choice. Only `/` auto-redirects.
- Add lowercase aliases (`/zh-cn/` → `/zh-CN/`) and test them on a preview first.
- Native-quality copy beats coverage. Write zh-TW with Taiwan terms rather than converting characters, and keep the site's existing formality.

### 4. Share cards

- Make one 1200 × 630 PNG per language from a committed generator (template plus copy), or from the page itself with card-only CSS. Include the headline and tagline, translated.
- Name each card `<site>[-<tag>]-<first 12 hex of SHA-256>.png` and cache `/social/*` as immutable. Nothing else gets `immutable`.
- Pin downloaded fonts by URL and SHA-256. Use Noto CJK for zh-CN, zh-TW, ja and ko, and a Cyrillic-capable face for ru.
- Set explicit line breaks for CJK titles so a word never splits across lines. Look at every card before shipping it.
- `og:image`, `twitter:image` and JSON-LD `image` all point at the same card. Use `twitter:card` `summary_large_image`.

### 5. Crawl and agent files

- `robots.txt` names the sitemap.
- Generate `sitemap.xml` with every language URL and its `xhtml:link` alternates.
- `llms.txt` is a short Markdown index that links to the real docs (raw README, safety or usage docs) and is served as `text/plain`.
- Add `<meta name="robots" content="index, follow, max-image-preview:large">`, JSON-LD (`SoftwareSourceCode` or `SoftwareApplication` plus `WebSite`) and a `rel="alternate" type="text/plain"` link to `llms.txt`.

### 6. Cache rules

- HTML is `max-age=0, must-revalidate`.
- Unversioned JS, locale data and crawl files are `no-cache`.
- Fonts and icons get a bounded lifetime.
- Hashed files are immutable.
- On Cloudflare, set Browser Cache TTL to *Respect existing headers* so `_headers` wins.

### 7. Tests, land and deploy

- Add tests that tie the metadata to the files: the card exists, is 1200 × 630, and its name matches its bytes; every page has its canonical and alternates; the generator `--check` passes; and the home-page redirect list matches the picker.
- Follow the repository's own gates and PR flow. Deploy with its existing route: CI on push, or a direct upload pinned to the merged commit. Use the owner's credential helper, and never print tokens.

### 8. Verify live

```sh
python3 -I -B scripts/check_site.py https://example.com \
  --locales en,zh-CN,zh-TW,ja,ko,es,fr,de,ru --www --lowercase
```

It checks the robots, sitemap, `llms.txt` and 404 behaviour, and for every language page: canonical, hreflang, `og:url`, locale alternates, translated title, its own card (PNG, 1200 × 630, name matches bytes, immutable), the X tags and JSON-LD. It also checks the www and lowercase redirects. Then open several language pages in a full Chromium and look for console errors, loaded fonts and the redirect and picker behaviour. Report what was verified live separately from what was only checked locally.

## Inputs

- Site repository and its deploy route; the production domain.
- Languages, defaulting to the set in `references/languages.md`.
- Card copy (headline and tagline) and any brand fonts.
- Access to the DNS or hosting account through the owner's credential helper, when domain or cache settings change.

## Outputs

- Merged PR(s) with the generator, locale files, cards, crawl files, cache rules and tests.
- A live deployment that passes `check_site.py`, plus browser screenshots of representative language pages.
- A short report: what changed, live proof, and anything left (for example, languages without native review).
