# Schema, Avatar Inlining, Overprint Alignment, and Publishing

## 1. Input JSON schema (`scripts/render.py`)

Target **35–60+ verified people** and **50–90+ sourced takes** on substantive topics. Every person mentioned in narrative blocks, every take, every agreement, and every disagreement must resolve cleanly to defined IDs and verified `http(s)` sources.

```json
{
  "topic": "What Chip Builders Think About AI & EDA",
  "short_title": "Optional browser-tab title",
  "subtitle": "Optional one short line, e.g. where builders and skeptics agree and clash.",
  "tldr": [
    "Plain-English headline: Two or three everyday sentences that say what is true and why it matters, with one real number. Spell out any acronym on first use (e.g. RTL, the code that describes a chip's logic).",
    "Where they split: Name the exact trade-off in words a smart outsider follows. Say who sits on each side and what the disagreement costs in practice.",
    "What to watch: The deciding benchmark, release, or milestone. Explain in one line what result would settle it."
  ],
  "generated_at": "2026-12-30",
  "generated_at_utc": "2026-12-30T06:20:00Z",
  "timeframe": "Last 60 days (Nov–Dec 2026)",
  "channels": [
    {
      "name": "X via treg-x-search",
      "kind": "x",
      "queries": 8,
      "status": "ok"
    },
    {
      "name": "Primary web & papers",
      "kind": "web",
      "queries": 6,
      "status": "ok"
    }
  ],
  "themes": [
    {
      "id": "theme-slug",
      "name": "Theme or Tribe Name",
      "description": "One-sentence perspective summary for Markdown and Explore.",
      "color_role": "blue",
      "icon": "layers"
    }
  ],
  "people": [
    {
      "id": "vincent",
      "name": "Vincent Koc",
      "handle": "@vincent_koc",
      "github": "vincentkoc",
      "org": "OpenClaw",
      "role": "Builder",
      "tribe": "Operators",
      "stance": "Pragmatic",
      "monogram": "VK",
      "avatar_url": "https://avatars.githubusercontent.com/u/25068?v=4",
      "is_owner": true
    }
  ],
  "agreements": [
    {
      "id": "agree-1",
      "heading": "Bold subhead leading with concrete result",
      "body": "Airy 2–3 sentence synthesis with one anchoring number, attributing [[vincent]] and [[other-slug]] inline.",
      "example": "Optional concrete numbered example (benchmark score, gate/cycle count, latency, or dollar figure) shown behind a collapsed Example toggle.",
      "person_ids": ["vincent", "other-slug"],
      "theme_ids": ["theme-slug"],
      "source_ids": ["s1", "s2"]
    }
  ],
  "disagreements": [
    {
      "id": "fault-1",
      "heading": "Bold subhead naming the concrete split",
      "body": "Contrast exact competing numbers or failure cases between [[person-a]] and [[person-b]] inline.",
      "example": "Optional concrete numbered example backing the split.",
      "crux": "Optional concrete evidence or benchmark that would settle this disagreement.",
      "person_ids": ["person-a", "person-b"],
      "theme_ids": ["theme-slug"],
      "source_ids": ["s1", "s3"]
    }
  ],
  "gap_map": {
    "title": "Current state vs. exact gaps",
    "subtitle": "Optional caption under the section title",
    "primary_label": "Closed models",
    "secondary_label": "Open-weight",
    "rows": [
      {
        "num": "01",
        "group": "Digital · Spec to Silicon",
        "stage": "Stage or capability name",
        "primary_pct": 85,
        "secondary_pct": 55,
        "primary_text": "85%",
        "secondary_text": "55%",
        "benchmark": "Key benchmark or metric (shown as a muted sub-line under the stage)",
        "status": "Partial",
        "status_tone": "yellow",
        "gap": "Exact remaining gap or bottleneck, in one or two plain-English sentences."
      }
    ],
    "notes": [
      {
        "title": "Optional structural takeaway",
        "body": "Short crisp takeaway rendered under the Key takeaways heading below the table."
      }
    ]
  },
  "takes": [
    {
      "id": "t1",
      "person_id": "vincent",
      "theme_id": "theme-slug",
      "stance": "Pragmatic",
      "summary": "Concise single-take observation grounded in the linked source.",
      "quote": "Optional short verbatim excerpt.",
      "date": "2026-12-20",
      "source_id": "s1"
    }
  ],
  "sources": [
    {
      "id": "s1",
      "title": "Descriptive title or thread summary",
      "url": "https://example.com/x/handle/status/100001",
      "channel": "x",
      "author": "@handle",
      "date": "2026-12-20",
      "snippet": "Short factual note or verified excerpt."
    }
  ],
  "evidence_gaps": [
    "Explicit note of missing perspectives, paywalled posts, or unverified claims."
  ]
}
```

### Key fields & validation rules (`scripts/render.py`)

- `topic`: the friendly, conversational `<h1>` (e.g., `What Chip Builders Think About AI & EDA`). Avoid stiff jargon and colon soup; never restate counts (the stats strip derives them).
- `short_title` (optional): browser-tab `<title>`; defaults to `topic`. It is not shown in the topbar.
- `subtitle` (optional): one short line max under the stats strip.
- `tldr` (optional, strongly recommended): exactly 3 points rendered as a roomy single-column `01`/`02`/`03` list (mono index gutter, bold headline, full-width paragraph) before the split views and at the top of the Markdown brief. Write `"Short headline: 3–4 short, plain sentences."`; the text before the first `:` (aim for 4–9 words, hard split limit 140 chars, no `[[`) becomes the bold headline. Aim for genuine explanatory depth without word soup: 12–22 words per sentence (~45–65 words per body) covering what is true with numbers, *why* it happens or *where* it breaks, and what it means for builders. Ban parenthetical glosses, em dash chains, and 4+ item comma lists; leave benchmark/tool acronyms for the collapsed `Example` toggle or table. Supports `[[person_id]]` tokens in the body.
- `generated_at`, every `take.date`, and every `source.date` must match ISO `YYYY-MM-DD`.
- `generated_at_utc` (optional): ISO-8601 UTC timestamp (`2026-12-30T06:20:00Z` or `+00:00`, seconds optional). It renders the only visible footer line, `Pulled from public sources as of 30 Dec 2026, 06:20 UTC.`; without it the footer falls back to `30 Dec 2026 UTC` from `generated_at`. Non-UTC offsets are rejected.
- `agreements[].example` / `disagreements[].example` (optional): concrete numbered example tucked, with `crux` and citations, into a collapsed `<details class="nar-ex-det">` toggle (expanded for print, always included in Markdown). `disagreements[].crux` is optional (backwards compatible).
- `themes`, `people`, `takes`, and `sources` must be non-empty lists with unique non-empty `id` values.
- `theme.color_role`: `blue`, `violet`, `orange`, `good`, `danger`, `cyan`.
- `theme.icon` (optional): `cpu`, `loop`, `shield`, `bolt`, `lock`, `trend`, `layers`, `spark`.
- `person.avatar_url` (optional): `http://` or `https://` image URL, or pre-inlined raster `data:image/(png|jpeg|jpg|webp|gif);base64,...` URI (SVG data URIs are rejected).
- `person.github` (optional; `github_handle` also accepted): GitHub username used as a fallback avatar source (`https://github.com/<user>.png?size=96`).
- `person.is_owner` (optional boolean): orders the person first in the avatar strip and By-person view while keeping uniform circular styling (no colored border ring).
- `gap_map` (optional): when present, must contain non-empty `title` and non-empty `rows`, with integer `primary_pct` and `secondary_pct` in `0..100` and `status_tone` in `green`, `yellow`, `orange`, `red`. Optional per-row `num` (≤ 6 chars of `[A-Za-z0-9.-]`, e.g. `01`, `A1`) prefixes the stage, optional `benchmark` renders as a quiet muted sub-line under the stage name, and optional `group` inserts a hairline divider row whenever it changes (e.g. `Digital · Spec to Silicon` → `Analog`); 2+ distinct groups also add track tabs above the table. Status filter pills group rows by `status_tone` (red → orange → yellow → green) and are labelled with the first `status` seen for that tone (falling back to `Open gap` / `Brittle` / `Partial` / `Solved`). `primary_pct` / `secondary_pct` drive the `Biggest closed–open cliff`, `Lowest open-weight`, and `Lowest closed` sorts. `notes` render under a `Key takeaways` heading. `rows` length drives the `N-stage map` stat.
- `source.channel`: `x`, `web`, `paper`, `repo`, `code`, `blog`.
- Every `source.url` must parse as `http://` or `https://` with a non-empty host.
- Inline mentions `[[person_id]]` inside `tldr[]`, `agreements[].body|example|crux`, and `disagreements[].body|example|crux` are validated against `people` IDs and render as clickable tiny `18px` circular faces (photo or monogram) beside the name.

### Optional sourced views

- `position_map` requires `x_label`, `y_label`, `method`, and `people`. Each plotted person has `person_id`, `x`, `y`, `note`, and a non-empty `source_ids` array. Axis values are `skeptical`, `unclear`, or `supportive`. `organizations` optionally groups plotted people with `name`, `person_ids`, and `logo_url`. Each person can appear in at most one group. An organization shares an axis position only if all its plotted speakers share that placement; otherwise it is `unclear`. The plots follow the TL;DR and appear with their source evidence in Markdown.
- `kind` (optional): `pov` (default) or `gist`. With `gist`, `people`, `themes`, `takes`, `sources`, `agreements` and `disagreements` may be empty, the facepile, theme and Explore sections are hidden, and a `gist` object is required:
  - `meta`: `[{label, value}]` shown under the hero.
  - `checks`: `[{label, value, status, detail}]`; `status` is `pass`, `warn`, `fail` or `info`.
  - `bars`: `{title, unit, log, caption, series: [{key, label, tone}], rows: [{label, values: {key: number}, pills, note}]}`; tones are `green`, `violet`, `orange`, `blue`, `cyan`, `yellow`, `danger`. Every row needs one value per series; log scales need positive values.
  - `files_title` and `files`: `[{name, label, lang, status, content, preview}]`; `preview: true` renders Markdown with a Code toggle. Supported `lang`: c, cpp, rust, python, js, ts, go, sh, asm, json, yaml, diff, markdown, text.
  - `compare`: two file names shown side by side. `commands`: `[{label, cmd}]` with Copy buttons. `caveats`: strings. `refs`: `[{label, ref}]` (links when `ref` is http(s)).
  - `internal` (root, optional): defaults to `true` for gist notes; `publish.py` refuses internal notes without `--allow-internal`.
- `person.org_logo_url` (optional): same rules as `avatar_url`; inlined and shown as a small company mark beside the face in `stance_views.lanes`. Leave empty for independents.
- `stance_views` (optional object, rendered right after the TL;DR in this order) accepts any of:
  - `spectrum`: `title`, `intro`, `left_label`, `right_label`, optional `middle_label`, `groups` (ordered names) and `points`. Each point has `person_id`, `group`, `score` (0 = left, 100 = right), `kind`, `note`, `source_ids`. Faces overlap on one line per group; hover shows name and organization, click shows the note and sources.
  - `lanes`: `title`, `intro`, `lanes` (`label`, optional `detail`, optional `tone`), and `points` with `person_id`, `lane` (0-based index), `label` (short visible reason), `kind`, `note`, `source_ids`.
  - `gap_ruler`: `title`, `intro`, `unit`, `max`, `zones` (`label`, `from`, `to`, `tone`), optional `measured` trackers (`label`, `from`, `to`, `note`, `source_ids`), and `camps` (`label`, `tone`, `points`). Camp points have `person_id`, `from`, `to` (equal values draw a dot), `label`, optional `trend: "widening"`, `kind`, `note`, `source_ids`. Rows are one compact line each; the note and sources open below the ruler on click.
  - `kind` is `stated` (the person's own forward-looking words; solid ring) or `inferred` (editorial read from what they build, fund or measure; dashed ring). Tones are `good`, `action`, `danger` or `muted`. A person appears at most once per view.
- No string anywhere in the input may contain an em dash (U+2014); `render.py` rejects them unless `--allow-em-dash` is passed, which `publish.py --republish-all` uses only for stored legacy notes.
- `watch_table` requires `title` and `rows`, plus an optional `subtitle`. Each row contains `signal`, `current`, `test`, and `source_ids`. Use it when the evidence is in different units or comes from different study designs. On narrow screens, the signal, evidence and test stack without losing their labels or source links.

## 2. Base64 avatar inlining (`scripts/render.py`)

Sandboxed WebChat/CSP viewers block external `<img src="https://...">` loads and break offline files. By default when `--html` is requested, `scripts/render.py` fetches and inlines circular profile photos concurrently via Python stdlib `urllib.request`:

1. If `avatar_url` is already a validated raster `data:image/...;base64,...` URI, keep it as-is.
2. If `avatar_url` is an X URL containing `_normal.`, try `_200x200.` first, then `_bigger.`, then `_normal.`.
3. Otherwise try `avatar_url` directly.
4. If absent or failed and `github` is set, fall back to `https://github.com/<github>.png?size=96`.
5. Validate response magic bytes (`PNG`, `JPEG`, `WebP`, `GIF` only; reject HTML pages, SVGs, and payloads > 512 KiB) and embed as `data:<mime>;base64,...`.
6. If all candidates fail, clear `avatar_url` in the rendered HTML payload so the browser never issues blocked external image requests and displays a crisp circular monogram immediately (`40px` facepile, `18px` inline mention, `26px` Explore).

Pass `--no-inline-avatars` to disable network avatar fetching (e.g., in offline tests).

## 3. Overprint design-system alignment (v5 boxless dark-first)

The standalone HTML view in `assets/template.html` implements the boxless editorial format with [`vincentkoc/overprint`](https://github.com/vincentkoc/overprint):

- **`skills/overprint/SKILL.md`**, **`src/overprint.css`**, **`src/tokens.json`**, **`themes/web.js`**: `.op` wrapper, exact scale tokens, WCAG ≥ 4.5:1 text palettes for **`overprint-night`** (dark default) and **`overprint-pop`** (light toggle), tabular numbers, keyboard navigation (`/` search, `Esc` clear), and `prefers-reduced-motion`.
- **Server-rendered shell:** `render.py` fills `__OP_HERO_TITLE__`, `__OP_STATS__`, `__OP_PULLED_ISO__`, and `__OP_PULLED_TEXT__` (escaped, single-pass) so the h1, stats strip, and footer read without JS.
- **Readability contract:** split-view paragraphs and Explore prose render at **`15px / 1.6` in `var(--op-ink)`**; TL;DR paragraphs get a slightly airier **`15px / 1.65`** in a single 820px-max column. `var(--op-muted)` is reserved for timestamps, handles, org labels, captions, and the `Example` micro-toggle.
- **Zero boxes & uniform faces:** hairline dividers only; no cards, no colored owner ring. Monogram fallbacks keep tone in the wash and text in `var(--op-ink)`.
- **Series & status tokens:** `--series-a` (`--op-blue`), `--series-b` (`--op-action` in night, `--op-violet` in pop because pop's action blue matches `--op-blue`), and `--st-green|yellow|orange|red` (darker yellow/orange in pop so dots hold ≥ 3:1 on paper).
- **Visible footer:** one line (`Pulled from public sources as of …`). Publish URLs stay in `<head>`; sources and evidence gaps stay in the JSON payload and Copy Agent-Ready Markdown.

## 4. Opt-in `vincent.build` publishing contract

Never publish externally unless Vincent explicitly requests it.

| Mode | URL Pattern | Meta / Robots / SEO Artifacts | CLI Flags |
| --- | --- | --- | --- |
| **Local (default)** | Local file only | `<meta name="robots" content="noindex, nofollow">` + `<meta name="referrer" content="no-referrer">` | _(no publish flags)_ |
| **Public (opt-in)** | `https://notes.vincent.build/<seo-slug>/` | `<link rel="canonical">`, `index, follow`, `<meta name="description">`, OpenGraph `article`, Twitter `@vincent_koc`, `schema.org` `Article` + `Person` JSON-LD (`vincent.build`), crawlable `<noscript>` static HTML, plus auto-updated `sitemap.xml`, `llms.txt`, `robots.txt`, and Overprint `index.html` | `publish.py --public <seo-slug>` (or `render.py --visibility public --slug <seo-slug>`) |
| **Private (opt-in)** | `https://notes.vincent.build/p/<uuid-v4>/` | `<meta name="robots" content="noindex, nofollow">`, `<meta name="referrer" content="no-referrer">`, plus Cloudflare `_headers` (`X-Robots-Tag: noindex, nofollow, noarchive`, `Referrer-Policy: no-referrer`, `Cache-Control: private, no-store, max-age=0`) and `robots.txt` `Disallow: /p/`, strictly excluded from `sitemap.xml`, `index.html`, and `llms.txt` | `publish.py --private` (auto-generates UUID-v4 or accepts `--uuid`) |

Backing repo contract (any **private** Git repo passed as `--repo-dir` or `NOTES_PAGES_REPO`, ideally with an `AGENTS.md` pointing back to this skill): when 0 public notes exist, `/` redirects `302` via `site/_redirects` to `--redirect-root`; once at least one public note is published, `publish.py` generates a public Overprint directory at `site/index.html` (`CollectionPage` JSON-LD) plus `sitemap.xml` and `llms.txt` listing public notes only. Deploys run directly via Cloudflare Pages Direct Upload (`--project`) with `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` from the environment or a `--deploy-wrapper` command; no GitHub Actions required. See [cloudflare.md](cloudflare.md). Use `publish.py --republish-all` after template or SEO upgrades.

## 5. `treg-x-search` query craft for broad coverage (35–60+ voices)

Plan a focused multi-pass query batch before spending metered calls:

1. **Core discourse (2 queries):** `"<topic>" (architecture OR benchmark OR production) -is:retweet`
2. **Builders & releases (2 queries):** `"<topic>" (paper OR repo OR github OR release OR open-source)`
3. **Skeptics & pushback (2 queries):** `"<topic>" (overhyped OR broken OR latency OR cost OR skeptical OR trade-off)`
4. **Targeted domain sweeps (2–4 queries):** `from:<handle1> OR from:<handle2> OR from:<handle3> "<topic keyword>"`
5. **Quote/debate anchors (1–2 queries):** `"<key term>" ("disagree" OR "wrong" OR "actually" OR "counterpoint")`

Use `--limit 20` on discovery queries and stop once marginal queries stop adding distinct voices or new fault lines.
