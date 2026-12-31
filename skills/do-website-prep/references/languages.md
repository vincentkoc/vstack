# Languages

The default set for a launch site. English is the source and lives at `/`. Every other language gets its own static page at `/<tag>/` using the BCP 47 tag exactly as written below, and `x-default` points at `/`.

| Tag | URL | Picker label | Badge | `og:locale` | Notes |
| --- | --- | --- | --- | --- | --- |
| `en` | `/` | English | EN | `en_US` | Source of truth; `x-default` |
| `zh-CN` | `/zh-CN/` | 简体中文 | 简 | `zh_CN` | Simplified Chinese. Mainland terms: 智能体, 缓存, 磁盘 |
| `zh-TW` | `/zh-TW/` | 繁體中文 | 繁 | `zh_TW` | Traditional Chinese, Taiwan usage: 快取, 磁碟, 程式, 計畫. Write it, don't just convert characters from zh-CN |
| `ja` | `/ja/` | 日本語 | JA | `ja_JP` | |
| `ko` | `/ko/` | 한국어 | KO | `ko_KR` | Use `word-break: keep-all` for headings |
| `es` | `/es/` | Español | ES | `es_ES` | Informal *tú* unless the brand says otherwise |
| `fr` | `/fr/` | Français | FR | `fr_FR` | *vous*; typographic apostrophe ’ |
| `de` | `/de/` | Deutsch | DE | `de_DE` | Match the site's existing *du*/*Sie* |
| `ru` | `/ru/` | Русский | RU | `ru_RU` | Needs a Cyrillic-capable font; many display serifs lack it |

Keep the picker in this order. Only add or drop a language when the user asks.

## Browser detection

Only the home page redirects, and only when there is no saved choice that says otherwise. Language pages never redirect.

| Browser tag | Goes to |
| --- | --- |
| `zh-TW`, `zh-HK`, `zh-MO`, `zh-Hant*` | `/zh-TW/` |
| any other `zh*` | `/zh-CN/` |
| `en*` or an unsupported language | stays on `/` |
| first supported base tag (`ja`, `ko`, `es`, `fr`, `de`, `ru`) | `/<tag>/` |

The picker saves the choice (for example `localStorage["<site>.language"]`) and navigates. Choosing English saves `en`, so the home page stops redirecting that reader.

## Lowercase aliases

People type `/zh-cn/`. Redirect the lowercase spelling with a 301 to the canonical casing, for example in Cloudflare `_redirects`:

```text
/zh-cn /zh-CN/ 301
/zh-cn/* /zh-CN/:splat 301
/zh-tw /zh-TW/ 301
/zh-tw/* /zh-TW/:splat 301
```

Check it on a preview deployment before production: a case-insensitive matcher would loop.

## Fonts

- Latin display faces often cover accents but not Cyrillic or CJK. Name a fallback for each script in the page CSS, and for cards bundle Noto Serif or Sans SC, TC, JP or KR, plus Noto Serif or Sans for Cyrillic.
- Pixel and bitmap fonts need glyphs for every character on screen. Build per-language subsets from the strings actually used.
- Headless Chromium shells on servers often have no system fonts and can fail to load web fonts. Text then renders blank. Render and judge pages with a full Chromium build before blaming the site.
