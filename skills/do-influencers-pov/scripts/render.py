#!/usr/bin/env python3
"""Validate POV JSON, inline profile avatars as base64 data URIs, and render Markdown + Overprint HTML."""

from __future__ import annotations

import argparse
import base64
import copy
import datetime as dt
import html
import json
import re
import sys
import urllib.error
import urllib.request
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any, Callable
from urllib.parse import urlparse

ALLOWED_COLOR_ROLES = frozenset({"blue", "violet", "orange", "good", "danger", "cyan"})
ALLOWED_THEME_ICONS = frozenset({"cpu", "loop", "shield", "bolt", "lock", "trend", "layers", "spark"})
ALLOWED_CHANNELS = frozenset({"x", "web", "paper", "repo", "code", "blog"})
ALLOWED_GAP_TONES = frozenset({"green", "yellow", "orange", "red"})
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
UTC_TS_RE = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|\+00:00)$")
GAP_NUM_RE = re.compile(r"^[A-Za-z0-9.-]{1,6}$")
SLUG_RE = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
GITHUB_LOGIN_RE = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$")
MENTION_RE = re.compile(r"\[\[([a-zA-Z0-9._-]+)\]\]")
RASTER_DATA_URI_RE = re.compile(r"^data:image/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$")
X_NORMAL_RE = re.compile(r"_normal(\.[A-Za-z0-9]+)(?=$|\?)")

MAX_AVATAR_BYTES = 512 * 1024
AVATAR_TIMEOUT_S = 8.0
AVATAR_USER_AGENT = "Mozilla/5.0 (compatible; do-influencers-pov/5.0)"

META_SLOT = "__OP_META_TAGS__"
TITLE_SLOT = "__OP_TITLE__"
DATA_SLOT = "__OP_DATA_JSON__"
HERO_TITLE_SLOT = "__OP_HERO_TITLE__"
STATS_SLOT = "__OP_STATS__"
SEO_STATIC_SLOT = "__OP_SEO_STATIC__"
PULLED_ISO_SLOT = "__OP_PULLED_ISO__"
PULLED_TEXT_SLOT = "__OP_PULLED_TEXT__"
MONTHS = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")
MARKDOWN_SLOT = "__OP_MARKDOWN_JSON__"
DEFAULT_BASE_URL = "https://notes.vincent.build"


class ValidationError(ValueError):
    """Raised when POV input JSON violates required structure or provenance rules."""


EM_DASH = "\u2014"


def _find_em_dash(value: Any, path: str = "root") -> str | None:
    """Return the JSON path of the first string containing an em dash, if any."""
    if isinstance(value, str):
        return path if EM_DASH in value else None
    if isinstance(value, dict):
        for key, item in value.items():
            found = _find_em_dash(item, f"{path}.{key}")
            if found:
                return found
    if isinstance(value, list):
        for idx, item in enumerate(value):
            found = _find_em_dash(item, f"{path}[{idx}]")
            if found:
                return found
    return None


def _flat(text: str) -> str:
    return re.sub(r"\s+", " ", text.strip())


def _require_str(obj: dict[str, Any], key: str, ctx: str) -> str:
    value = obj.get(key)
    if not isinstance(value, str) or not value.strip():
        raise ValidationError(f"{ctx}.{key} must be a non-empty string")
    return value.strip()


def _optional_str(obj: dict[str, Any], key: str, ctx: str) -> str:
    value = obj.get(key, "")
    if value is None:
        return ""
    if not isinstance(value, str):
        raise ValidationError(f"{ctx}.{key} must be a string when provided")
    return value.strip()


def _require_iso_date(value: str, ctx: str) -> str:
    if not DATE_RE.match(value):
        raise ValidationError(f"{ctx} must be ISO YYYY-MM-DD (got {value!r})")
    try:
        dt.date.fromisoformat(value)
    except ValueError as exc:
        raise ValidationError(f"{ctx} is not a valid calendar date: {value!r}") from exc
    return value


def _require_utc_timestamp(value: str, ctx: str) -> str:
    if not UTC_TS_RE.match(value):
        raise ValidationError(f"{ctx} must be ISO-8601 UTC like 2026-12-30T06:20:00Z (got {value!r})")
    try:
        dt.datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError as exc:
        raise ValidationError(f"{ctx} is not a valid UTC timestamp: {value!r}") from exc
    return value


def format_pulled_at(pov: dict[str, Any]) -> tuple[str, str]:
    """Return (machine ISO value, human label) for the footer timestamp, e.g. '30 Dec 2026, 06:20 UTC'."""
    stamp = pov.get("generated_at_utc") or ""
    if stamp:
        parsed = dt.datetime.fromisoformat(stamp.replace("Z", "+00:00")).astimezone(dt.timezone.utc)
        label = f"{parsed.day} {MONTHS[parsed.month - 1]} {parsed.year}, {parsed:%H:%M} UTC"
        return parsed.strftime("%Y-%m-%dT%H:%M:%SZ"), label
    day = dt.date.fromisoformat(pov["generated_at"])
    return day.isoformat(), f"{day.day} {MONTHS[day.month - 1]} {day.year} UTC"


def _plural(count: int, one: str, many: str) -> str:
    return f"{count} {one if count == 1 else many}"


def stats_parts(pov: dict[str, Any]) -> list[str]:
    """Compact hero stats strip parts auto-derived from counts, e.g. ['57 takes', '46 voices', ...]."""
    if pov.get("kind") == "gist":
        gist = pov["gist"]
        parts = [_plural(len(gist["checks"]), "check", "checks")]
        if gist["bars"]:
            parts.append(_plural(len(gist["bars"]["rows"]), "benchmark", "benchmarks"))
        parts.append(_plural(len(gist["files"]), "file", "files"))
        return parts
    parts = [
        _plural(len(pov["takes"]), "take", "takes"),
        _plural(len(pov["people"]), "voice", "voices"),
        _plural(len(pov["themes"]), "theme", "themes"),
    ]
    gap_map = pov.get("gap_map")
    if gap_map:
        parts.append(f"{len(gap_map['rows'])}-stage map")
    return parts


def _require_http_url(value: str, ctx: str) -> str:
    parsed = urlparse(value)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        raise ValidationError(f"{ctx} must be an http(s) URL with host (got {value!r})")
    return value


def _validate_avatar_url(value: str, ctx: str) -> str:
    if RASTER_DATA_URI_RE.match(value):
        return value
    return _require_http_url(value, ctx)


def _require_pct(obj: dict[str, Any], key: str, ctx: str) -> int:
    value = obj.get(key)
    if isinstance(value, bool) or not isinstance(value, int) or not 0 <= value <= 100:
        raise ValidationError(f"{ctx}.{key} must be an integer 0..100")
    return value


def _require_id_list(
    obj: dict[str, Any],
    key: str,
    valid_ids: set[str],
    ctx: str,
    *,
    min_items: int = 0,
) -> list[str]:
    raw = obj.get(key)
    if not isinstance(raw, list):
        raise ValidationError(f"{ctx}.{key} must be a list of IDs")
    if len(raw) < min_items:
        raise ValidationError(f"{ctx}.{key} must contain at least {min_items} item(s)")
    out: list[str] = []
    for idx, item in enumerate(raw):
        if not isinstance(item, str) or not item.strip():
            raise ValidationError(f"{ctx}.{key}[{idx}] must be a non-empty string")
        sid = item.strip()
        if sid not in valid_ids:
            raise ValidationError(f"{ctx}.{key}[{idx}] references unknown ID {sid!r}")
        out.append(sid)
    return out


def _derive_monogram(name: str) -> str:
    parts = [p for p in re.split(r"\s+", name.strip()) if p]
    if len(parts) >= 2:
        return (parts[0][0] + parts[-1][0]).upper()
    return parts[0][:2].upper() if parts else "?"


def _validate_inline_mentions(body: str, person_ids: set[str], ctx: str) -> None:
    for match in MENTION_RE.finditer(body):
        pid = match.group(1)
        if pid not in person_ids:
            raise ValidationError(f"{ctx} references unknown inline person token [[{pid}]]")


POSITION_LABELS = {"skeptical": "Disagree", "unclear": "Unclear", "supportive": "Agree"}


def _section_rows(raw: Any, ctx: str) -> list[dict[str, Any]]:
    if not isinstance(raw, list) or not raw or any(not isinstance(row, dict) for row in raw):
        raise ValidationError(f"{ctx} must be a non-empty list of objects")
    return raw


def _known_ids(row: dict[str, Any], key: str, allowed: set[str], ctx: str) -> list[str]:
    ids = row.get(key)
    if not isinstance(ids, list) or not ids or any(not isinstance(i, str) or i not in allowed for i in ids):
        raise ValidationError(f"{ctx}.{key} must contain known IDs")
    if len(ids) != len(set(ids)):
        raise ValidationError(f"{ctx}.{key} contains duplicate IDs")
    return ids


def _validate_positions(raw: Any, people: set[str], sources: set[str]) -> dict[str, Any] | None:
    if raw is None:
        return None
    ctx = "position_map"
    if not isinstance(raw, dict):
        raise ValidationError(f"{ctx} must be an object")
    positions = {}
    for row in _section_rows(raw.get("people"), f"{ctx}.people"):
        pid = _require_str(row, "person_id", ctx)
        if pid not in people or pid in positions:
            raise ValidationError(f"{ctx} needs unique known people (got {pid!r})")
        item = {key: _require_str(row, key, ctx) for key in ("x", "y", "note")}
        if item["x"] not in POSITION_LABELS or item["y"] not in POSITION_LABELS:
            raise ValidationError(f"{ctx} has an invalid position for {pid!r}")
        positions[pid] = {"person_id": pid, **item, "source_ids": _known_ids(row, "source_ids", sources, ctx)}
    groups = []
    names = set()
    assigned: set[str] = set()
    raw_groups = raw.get("organizations", [])
    if raw_groups != []:
        for row in _section_rows(raw_groups, f"{ctx}.organizations"):
            name = _require_str(row, "name", ctx)
            ids = _known_ids(row, "person_ids", set(positions), ctx)
            if name.casefold() in names or assigned.intersection(ids):
                raise ValidationError(f"{ctx} organization names and members must not repeat")
            names.add(name.casefold())
            assigned.update(ids)
            logo = _optional_str(row, "logo_url", ctx)
            if logo:
                _validate_avatar_url(logo, f"{ctx}.organizations.logo_url")
            axes = {axis: {positions[i][axis] for i in ids} for axis in ("x", "y")}
            groups.append({"name": name, "person_ids": ids, "logo_url": logo,
                           **{axis: next(iter(values)) if len(values) == 1 else "unclear"
                              for axis, values in axes.items()}})
    return {**{k: _require_str(raw, k, ctx) for k in ("x_label", "y_label", "method")},
            "people": list(positions.values()), "organizations": groups}


def _validate_watch(raw: Any, sources: set[str]) -> dict[str, Any] | None:
    if raw is None:
        return None
    ctx = "watch_table"
    if not isinstance(raw, dict):
        raise ValidationError(f"{ctx} must be an object")
    return {"title": _require_str(raw, "title", ctx), "subtitle": _optional_str(raw, "subtitle", ctx),
            "rows": [{**{k: _require_str(row, k, ctx) for k in ("signal", "current", "test")},
                      "source_ids": _known_ids(row, "source_ids", sources, ctx)}
                     for row in _section_rows(raw.get("rows"), f"{ctx}.rows")]}


STANCE_KINDS = frozenset({"stated", "inferred"})
STANCE_TONES = frozenset({"good", "action", "danger", "muted"})


def _require_number(obj: dict[str, Any], key: str, ctx: str, lo: float, hi: float) -> float:
    value = obj.get(key)
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not lo <= value <= hi:
        raise ValidationError(f"{ctx}.{key} must be a number from {lo:g} to {hi:g}")
    return float(value)


def _stance_point(row: dict[str, Any], people: set[str], sources: set[str], ctx: str, seen: set[str]) -> dict[str, Any]:
    pid = _require_str(row, "person_id", ctx)
    if pid not in people or pid in seen:
        raise ValidationError(f"{ctx} needs unique known people (got {pid!r})")
    seen.add(pid)
    kind = _require_str(row, "kind", ctx)
    if kind not in STANCE_KINDS:
        raise ValidationError(f"{ctx}.kind must be one of {sorted(STANCE_KINDS)} (got {kind!r})")
    return {"person_id": pid, "kind": kind, "note": _require_str(row, "note", ctx),
            "source_ids": _known_ids(row, "source_ids", sources, ctx)}


def _validate_stance_views(raw: Any, people: set[str], sources: set[str]) -> dict[str, Any] | None:
    """Validate optional spectrum (one line per group), lanes and gap-ruler views."""
    if raw is None:
        return None
    if not isinstance(raw, dict) or not raw:
        raise ValidationError("stance_views must be a non-empty object")
    unknown = set(raw) - {"spectrum", "lanes", "gap_ruler"}
    if unknown:
        raise ValidationError(f"stance_views has unknown views: {sorted(unknown)}")
    out: dict[str, Any] = {}
    if "spectrum" in raw:
        ctx = "stance_views.spectrum"
        spec = raw["spectrum"]
        if not isinstance(spec, dict):
            raise ValidationError(f"{ctx} must be an object")
        groups = spec.get("groups")
        if not isinstance(groups, list) or not groups or not all(isinstance(g, str) and g.strip() for g in groups):
            raise ValidationError(f"{ctx}.groups must be a non-empty list of names")
        groups = [g.strip() for g in groups]
        if len(set(groups)) != len(groups):
            raise ValidationError(f"{ctx}.groups must not repeat")
        seen: set[str] = set()
        points = []
        for row in _section_rows(spec.get("points"), f"{ctx}.points"):
            point = _stance_point(row, people, sources, ctx, seen)
            group = _require_str(row, "group", ctx)
            if group not in groups:
                raise ValidationError(f"{ctx} point {point['person_id']!r} has unknown group {group!r}")
            points.append({**point, "group": group, "score": _require_number(row, "score", ctx, 0, 100)})
        out["spectrum"] = {**{k: _require_str(spec, k, ctx) for k in ("title", "intro", "left_label", "right_label")},
                           "middle_label": _optional_str(spec, "middle_label", ctx), "groups": groups, "points": points}
    if "lanes" in raw:
        ctx = "stance_views.lanes"
        spec = raw["lanes"]
        if not isinstance(spec, dict):
            raise ValidationError(f"{ctx} must be an object")
        lanes = [{"label": _require_str(lane, "label", ctx), "detail": _optional_str(lane, "detail", ctx),
                  "tone": _optional_str(lane, "tone", ctx) or "muted"}
                 for lane in _section_rows(spec.get("lanes"), f"{ctx}.lanes")]
        if any(lane["tone"] not in STANCE_TONES for lane in lanes):
            raise ValidationError(f"{ctx}.lanes tone must be one of {sorted(STANCE_TONES)}")
        seen = set()
        points = []
        for row in _section_rows(spec.get("points"), f"{ctx}.points"):
            point = _stance_point(row, people, sources, ctx, seen)
            lane = row.get("lane")
            if isinstance(lane, bool) or not isinstance(lane, int) or not 0 <= lane < len(lanes):
                raise ValidationError(f"{ctx} point {point['person_id']!r} needs a lane index below {len(lanes)}")
            points.append({**point, "lane": lane, "label": _require_str(row, "label", ctx)})
        out["lanes"] = {"title": _require_str(spec, "title", ctx), "intro": _require_str(spec, "intro", ctx),
                        "lanes": lanes, "points": points}
    if "gap_ruler" in raw:
        ctx = "stance_views.gap_ruler"
        spec = raw["gap_ruler"]
        if not isinstance(spec, dict):
            raise ValidationError(f"{ctx} must be an object")
        top = _require_number(spec, "max", ctx, 1, 1000)

        def span(row: dict[str, Any], c: str) -> dict[str, float]:
            lo = _require_number(row, "from", c, 0, top)
            hi = _require_number(row, "to", c, 0, top)
            if hi < lo:
                raise ValidationError(f"{c} needs from <= to")
            return {"from": lo, "to": hi}

        zones = []
        for row in _section_rows(spec.get("zones"), f"{ctx}.zones"):
            tone = _require_str(row, "tone", ctx)
            if tone not in STANCE_TONES:
                raise ValidationError(f"{ctx}.zones tone must be one of {sorted(STANCE_TONES)}")
            zones.append({"label": _require_str(row, "label", ctx), "tone": tone, **span(row, f"{ctx}.zones")})
        measured = [{"label": _require_str(row, "label", ctx), "note": _require_str(row, "note", ctx),
                     "source_ids": _known_ids(row, "source_ids", sources, ctx), **span(row, f"{ctx}.measured")}
                    for row in (_section_rows(spec["measured"], f"{ctx}.measured") if spec.get("measured") else [])]
        seen = set()
        camps = []
        for camp in _section_rows(spec.get("camps"), f"{ctx}.camps"):
            tone = _require_str(camp, "tone", ctx)
            if tone not in STANCE_TONES:
                raise ValidationError(f"{ctx}.camps tone must be one of {sorted(STANCE_TONES)}")
            points = []
            for row in _section_rows(camp.get("points"), f"{ctx}.camps.points"):
                trend = _optional_str(row, "trend", ctx)
                if trend not in {"", "widening"}:
                    raise ValidationError(f"{ctx}.trend must be 'widening' when provided")
                points.append({**_stance_point(row, people, sources, ctx, seen), **span(row, f"{ctx}.camps"),
                               "label": _require_str(row, "label", ctx), "trend": trend})
            camps.append({"label": _require_str(camp, "label", ctx), "tone": tone, "points": points})
        out["gap_ruler"] = {"title": _require_str(spec, "title", ctx), "intro": _require_str(spec, "intro", ctx),
                            "unit": _require_str(spec, "unit", ctx), "max": top, "zones": zones,
                            "measured": measured, "camps": camps}
    return out


GIST_STATUSES = frozenset({"pass", "warn", "fail", "info"})
GIST_TONES = frozenset({"green", "violet", "orange", "blue", "cyan", "yellow", "danger"})
GIST_LANGS = frozenset({"c", "cpp", "rust", "python", "js", "ts", "go", "sh", "asm", "json", "yaml", "diff", "markdown", "text"})


def _validate_gist(raw: Any) -> dict[str, Any]:
    """Validate the gist note body: checks, simple bars, code files with compare/preview, commands, caveats."""
    ctx = "gist"
    if not isinstance(raw, dict):
        raise ValidationError("kind: gist requires a gist object")

    def rows(key: str) -> list[dict[str, Any]]:
        value = raw.get(key, [])
        if not isinstance(value, list) or not all(isinstance(r, dict) for r in value):
            raise ValidationError(f"{ctx}.{key} must be a list of objects")
        return value

    meta = [{"label": _require_str(r, "label", ctx), "value": _require_str(r, "value", ctx)} for r in rows("meta")]
    checks = []
    for r in rows("checks"):
        status = _optional_str(r, "status", ctx) or "info"
        if status not in GIST_STATUSES:
            raise ValidationError(f"{ctx}.checks status must be one of {sorted(GIST_STATUSES)}")
        checks.append({"label": _require_str(r, "label", ctx), "value": _require_str(r, "value", ctx),
                       "status": status, "detail": _optional_str(r, "detail", ctx)})
    bars = None
    if raw.get("bars") is not None:
        b = raw["bars"]
        if not isinstance(b, dict):
            raise ValidationError(f"{ctx}.bars must be an object")
        series = []
        for s in _section_rows(b.get("series"), f"{ctx}.bars.series"):
            tone = _optional_str(s, "tone", ctx) or "blue"
            if tone not in GIST_TONES:
                raise ValidationError(f"{ctx}.bars tone must be one of {sorted(GIST_TONES)}")
            series.append({"key": _require_str(s, "key", ctx), "label": _require_str(s, "label", ctx), "tone": tone})
        keys = {s["key"] for s in series}
        log = bool(b.get("log", False))
        bar_rows = []
        for r in _section_rows(b.get("rows"), f"{ctx}.bars.rows"):
            values = r.get("values")
            if not isinstance(values, dict) or set(values) != keys:
                raise ValidationError(f"{ctx}.bars row {r.get('label')!r} needs one value per series")
            for v in values.values():
                if isinstance(v, bool) or not isinstance(v, (int, float)) or v < 0 or (log and v <= 0):
                    raise ValidationError(f"{ctx}.bars values must be non-negative numbers (positive on a log scale)")
            pills = r.get("pills", [])
            if not isinstance(pills, list) or not all(isinstance(x, str) for x in pills):
                raise ValidationError(f"{ctx}.bars pills must be strings")
            bar_rows.append({"label": _require_str(r, "label", ctx), "values": {k: float(v) for k, v in values.items()},
                             "pills": [x.strip() for x in pills if x.strip()], "note": _optional_str(r, "note", ctx)})
        bars = {"title": _require_str(b, "title", ctx), "unit": _optional_str(b, "unit", ctx), "log": log,
                "caption": _optional_str(b, "caption", ctx), "series": series, "rows": bar_rows}
    files, names = [], set()
    for r in rows("files"):
        name = _require_str(r, "name", ctx)
        if name in names:
            raise ValidationError(f"{ctx}.files names must be unique ({name!r})")
        names.add(name)
        lang = _optional_str(r, "lang", ctx) or "text"
        if lang not in GIST_LANGS:
            raise ValidationError(f"{ctx}.files lang must be one of {sorted(GIST_LANGS)}")
        content = r.get("content")
        if not isinstance(content, str) or not content.strip():
            raise ValidationError(f"{ctx}.files {name!r} needs content")
        files.append({"name": name, "label": _optional_str(r, "label", ctx) or name, "lang": lang,
                      "status": _optional_str(r, "status", ctx), "content": content.rstrip("\n"),
                      "preview": bool(r.get("preview", False)) and lang == "markdown"})
    compare = raw.get("compare", [])
    if compare and (not isinstance(compare, list) or len(compare) != 2 or not set(compare) <= names):
        raise ValidationError(f"{ctx}.compare must name two files")
    commands = [{"label": _require_str(r, "label", ctx), "cmd": _require_str(r, "cmd", ctx)} for r in rows("commands")]
    caveats = raw.get("caveats", [])
    if not isinstance(caveats, list) or not all(isinstance(c, str) and c.strip() for c in caveats):
        raise ValidationError(f"{ctx}.caveats must be a list of strings")
    refs = [{"label": _require_str(r, "label", ctx), "ref": _require_str(r, "ref", ctx)} for r in rows("refs")]
    if not (checks or bars or files):
        raise ValidationError("gist needs at least one of checks, bars or files")
    return {"meta": meta, "checks": checks, "bars": bars, "files_title": _optional_str(raw, "files_title", ctx) or "Files",
            "files": files, "compare": compare or [],
            "commands": commands, "caveats": [c.strip() for c in caveats], "refs": refs}


def _gist_markdown(gist: dict[str, Any]) -> list[str]:
    out: list[str] = []
    if gist["meta"]:
        out.extend(["", " · ".join(f"**{_md_cell(m['label'])}:** {_md_cell(m['value'])}" for m in gist["meta"])])
    if gist["checks"]:
        out.extend(["", "## Checks", "", "| Check | Result | Status | Detail |", "| --- | --- | --- | --- |"])
        out.extend(f"| {_md_cell(c['label'])} | {_md_cell(c['value'])} | {c['status']} | {_md_cell(c['detail'])} |" for c in gist["checks"])
    bars = gist["bars"]
    if bars:
        unit = f" ({bars['unit']})" if bars["unit"] else ""
        out.extend(["", f"## {_flat(bars['title'])}{unit}", ""])
        if bars["caption"]:
            out.extend([_flat(bars["caption"]), ""])
        head = " | ".join(_md_cell(s["label"]) for s in bars["series"])
        out.extend([f"| Row | {head} | Notes |", "| --- | " + "---: | " * len(bars["series"]) + "--- |"])
        for r in bars["rows"]:
            vals = " | ".join(f"{r['values'][s['key']]:g}" for s in bars["series"])
            notes = "; ".join(r["pills"] + ([r["note"]] if r["note"] else []))
            out.append(f"| {_md_cell(r['label'])} | {vals} | {_md_cell(notes)} |")
    for f in gist["files"]:
        fence = "````" if "```" in f["content"] else "```"
        status = f" ({_flat(f['status'])})" if f["status"] else ""
        out.extend(["", f"### {f['name']}{status}", "", f"{fence}{f['lang']}", f["content"], fence])
    if gist["commands"]:
        out.extend(["", "## Reproduce", ""])
        out.extend(f"- {_flat(c['label'])}: `{c['cmd']}`" for c in gist["commands"])
    if gist["caveats"]:
        out.extend(["", "## Caveats", ""])
        out.extend(f"- {_flat(c)}" for c in gist["caveats"])
    if gist["refs"]:
        out.extend(["", "## References", ""])
        out.extend(f"- {_flat(r['label'])}: {r['ref']}" for r in gist["refs"])
    return out


def _validate_gap_map(raw: Any) -> dict[str, Any] | None:
    if raw is None:
        return None
    if not isinstance(raw, dict):
        raise ValidationError("root.gap_map must be an object when provided")
    title = _require_str(raw, "title", "gap_map")
    subtitle = _optional_str(raw, "subtitle", "gap_map")
    primary_label = _optional_str(raw, "primary_label", "gap_map") or "Current"
    secondary_label = _optional_str(raw, "secondary_label", "gap_map") or "Open"

    raw_rows = raw.get("rows")
    if not isinstance(raw_rows, list) or not raw_rows:
        raise ValidationError("gap_map.rows must be a non-empty list")
    rows: list[dict[str, Any]] = []
    for idx, row in enumerate(raw_rows):
        ctx = f"gap_map.rows[{idx}]"
        if not isinstance(row, dict):
            raise ValidationError(f"{ctx} must be an object")
        stage = _require_str(row, "stage", ctx)
        p_pct = _require_pct(row, "primary_pct", ctx)
        s_pct = _require_pct(row, "secondary_pct", ctx)
        p_text = _optional_str(row, "primary_text", ctx) or f"{p_pct}%"
        s_text = _optional_str(row, "secondary_text", ctx) or f"{s_pct}%"
        benchmark = _optional_str(row, "benchmark", ctx)
        status = _optional_str(row, "status", ctx)
        status_tone = _optional_str(row, "status_tone", ctx) or "yellow"
        if status_tone not in ALLOWED_GAP_TONES:
            raise ValidationError(f"{ctx}.status_tone must be one of {sorted(ALLOWED_GAP_TONES)}")
        gap = _require_str(row, "gap", ctx)
        num = _optional_str(row, "num", ctx)
        if num and not GAP_NUM_RE.match(num):
            raise ValidationError(f"{ctx}.num must be a short label like '01' or 'A1' (got {num!r})")
        group = _optional_str(row, "group", ctx)
        rows.append(
            {
                "num": num,
                "group": group,
                "stage": stage,
                "primary_pct": p_pct,
                "secondary_pct": s_pct,
                "primary_text": p_text,
                "secondary_text": s_text,
                "benchmark": benchmark,
                "status": status,
                "status_tone": status_tone,
                "gap": gap,
            }
        )

    raw_notes = raw.get("notes", [])
    if not isinstance(raw_notes, list):
        raise ValidationError("gap_map.notes must be a list when provided")
    notes: list[dict[str, str]] = []
    for idx, note in enumerate(raw_notes):
        ctx = f"gap_map.notes[{idx}]"
        if not isinstance(note, dict):
            raise ValidationError(f"{ctx} must be an object")
        notes.append({"title": _require_str(note, "title", ctx), "body": _require_str(note, "body", ctx)})

    return {
        "title": title,
        "subtitle": subtitle,
        "primary_label": primary_label,
        "secondary_label": secondary_label,
        "rows": rows,
        "notes": notes,
    }


def validate_pov(data: Any, *, allow_em_dash: bool = False) -> dict[str, Any]:
    if not isinstance(data, dict):
        raise ValidationError("Root JSON value must be an object")
    if not allow_em_dash:
        found = _find_em_dash(data)
        if found:
            raise ValidationError(f"{found} contains an em dash; rewrite with a colon, comma, period or parentheses")

    topic = _require_str(data, "topic", "root")
    kind = _optional_str(data, "kind", "root") or "pov"
    if kind not in ("pov", "gist"):
        raise ValidationError(f"root.kind must be 'pov' or 'gist' (got {kind!r})")
    short_title = _optional_str(data, "short_title", "root") or topic
    subtitle = _optional_str(data, "subtitle", "root")
    generated_at = _require_iso_date(_require_str(data, "generated_at", "root"), "root.generated_at")
    generated_at_utc = _optional_str(data, "generated_at_utc", "root")
    if generated_at_utc:
        _require_utc_timestamp(generated_at_utc, "root.generated_at_utc")
    timeframe = _require_str(data, "timeframe", "root")

    raw_channels = data.get("channels", [])
    if not isinstance(raw_channels, list):
        raise ValidationError("root.channels must be a list")
    channels: list[dict[str, Any]] = []
    for idx, ch in enumerate(raw_channels):
        ctx = f"channels[{idx}]"
        if not isinstance(ch, dict):
            raise ValidationError(f"{ctx} must be an object")
        name = _require_str(ch, "name", ctx)
        kind = _optional_str(ch, "kind", ctx) or "web"
        status = _optional_str(ch, "status", ctx) or "ok"
        queries = ch.get("queries")
        if queries is not None and (isinstance(queries, bool) or not isinstance(queries, int) or queries < 0):
            raise ValidationError(f"{ctx}.queries must be a non-negative integer")
        entry: dict[str, Any] = {"name": name, "kind": kind, "status": status}
        if queries is not None:
            entry["queries"] = queries
        channels.append(entry)

    raw_sources = data.get("sources", [] if kind == "gist" else None)
    if not isinstance(raw_sources, list) or (not raw_sources and kind != "gist"):
        raise ValidationError("root.sources must be a non-empty list")
    source_ids: set[str] = set()
    sources: list[dict[str, str]] = []
    for idx, src in enumerate(raw_sources):
        ctx = f"sources[{idx}]"
        if not isinstance(src, dict):
            raise ValidationError(f"{ctx} must be an object")
        sid = _require_str(src, "id", ctx)
        if sid in source_ids:
            raise ValidationError(f"Duplicate source id {sid!r}")
        source_ids.add(sid)
        title = _require_str(src, "title", ctx)
        url = _require_http_url(_require_str(src, "url", ctx), f"{ctx}.url")
        channel = _require_str(src, "channel", ctx)
        if channel not in ALLOWED_CHANNELS:
            raise ValidationError(f"{ctx}.channel must be one of {sorted(ALLOWED_CHANNELS)} (got {channel!r})")
        author = _optional_str(src, "author", ctx)
        date = _require_iso_date(_require_str(src, "date", ctx), f"{ctx}.date")
        snippet = _optional_str(src, "snippet", ctx)
        sources.append(
            {
                "id": sid,
                "title": title,
                "url": url,
                "channel": channel,
                "author": author,
                "date": date,
                "snippet": snippet,
            }
        )

    raw_themes = data.get("themes", [] if kind == "gist" else None)
    if not isinstance(raw_themes, list) or (not raw_themes and kind != "gist"):
        raise ValidationError("root.themes must be a non-empty list")
    theme_ids: set[str] = set()
    themes: list[dict[str, str]] = []
    for idx, tr in enumerate(raw_themes):
        ctx = f"themes[{idx}]"
        if not isinstance(tr, dict):
            raise ValidationError(f"{ctx} must be an object")
        tid = _require_str(tr, "id", ctx)
        if tid in theme_ids:
            raise ValidationError(f"Duplicate theme id {tid!r}")
        theme_ids.add(tid)
        name = _require_str(tr, "name", ctx)
        description = _require_str(tr, "description", ctx)
        color_role = _optional_str(tr, "color_role", ctx) or "blue"
        if color_role not in ALLOWED_COLOR_ROLES:
            raise ValidationError(
                f"{ctx}.color_role must be one of {sorted(ALLOWED_COLOR_ROLES)} (got {color_role!r})"
            )
        icon = _optional_str(tr, "icon", ctx) or "layers"
        if icon not in ALLOWED_THEME_ICONS:
            raise ValidationError(f"{ctx}.icon must be one of {sorted(ALLOWED_THEME_ICONS)} (got {icon!r})")
        themes.append({"id": tid, "name": name, "description": description, "color_role": color_role, "icon": icon})

    raw_people = data.get("people", [] if kind == "gist" else None)
    if not isinstance(raw_people, list) or (not raw_people and kind != "gist"):
        raise ValidationError("root.people must be a non-empty list")
    person_ids: set[str] = set()
    people: list[dict[str, Any]] = []
    for idx, p in enumerate(raw_people):
        ctx = f"people[{idx}]"
        if not isinstance(p, dict):
            raise ValidationError(f"{ctx} must be an object")
        pid = _require_str(p, "id", ctx)
        if pid in person_ids:
            raise ValidationError(f"Duplicate person id {pid!r}")
        person_ids.add(pid)
        name = _require_str(p, "name", ctx)
        handle = _optional_str(p, "handle", ctx)
        github = _optional_str(p, "github", ctx) or _optional_str(p, "github_handle", ctx)
        if github and not GITHUB_LOGIN_RE.match(github):
            raise ValidationError(f"{ctx}.github must be a valid GitHub login (got {github!r})")
        org = _optional_str(p, "org", ctx)
        role = _require_str(p, "role", ctx)
        tribe = _optional_str(p, "tribe", ctx)
        stance = _require_str(p, "stance", ctx)
        monogram = _optional_str(p, "monogram", ctx) or _derive_monogram(name)
        avatar_url = _optional_str(p, "avatar_url", ctx)
        if avatar_url:
            _validate_avatar_url(avatar_url, f"{ctx}.avatar_url")
        org_logo_url = _optional_str(p, "org_logo_url", ctx)
        if org_logo_url:
            _validate_avatar_url(org_logo_url, f"{ctx}.org_logo_url")
        is_owner = p.get("is_owner", False)
        if not isinstance(is_owner, bool):
            raise ValidationError(f"{ctx}.is_owner must be a boolean when provided")
        people.append(
            {
                "id": pid,
                "name": name,
                "handle": handle,
                "github": github,
                "org": org,
                "role": role,
                "tribe": tribe,
                "stance": stance,
                "monogram": monogram[:3].upper(),
                "avatar_url": avatar_url,
                "org_logo_url": org_logo_url,
                "is_owner": is_owner,
            }
        )

    raw_tldr = data.get("tldr", [])
    if not isinstance(raw_tldr, list):
        raise ValidationError("root.tldr must be a list when provided")
    tldr: list[str] = []
    for idx, bullet in enumerate(raw_tldr):
        if not isinstance(bullet, str) or not bullet.strip():
            raise ValidationError(f"tldr[{idx}] must be a non-empty string")
        clean_bullet = bullet.strip()
        _validate_inline_mentions(clean_bullet, person_ids, f"tldr[{idx}]")
        tldr.append(clean_bullet)

    raw_takes = data.get("takes", [] if kind == "gist" else None)
    if not isinstance(raw_takes, list) or (not raw_takes and kind != "gist"):
        raise ValidationError("root.takes must be a non-empty list")
    take_ids: set[str] = set()
    takes: list[dict[str, str]] = []
    for idx, tk in enumerate(raw_takes):
        ctx = f"takes[{idx}]"
        if not isinstance(tk, dict):
            raise ValidationError(f"{ctx} must be an object")
        tk_id = _require_str(tk, "id", ctx)
        if tk_id in take_ids:
            raise ValidationError(f"Duplicate take id {tk_id!r}")
        take_ids.add(tk_id)
        person_id = _require_str(tk, "person_id", ctx)
        if person_id not in person_ids:
            raise ValidationError(f"{ctx}.person_id references unknown person {person_id!r}")
        theme_id = _require_str(tk, "theme_id", ctx)
        if theme_id not in theme_ids:
            raise ValidationError(f"{ctx}.theme_id references unknown theme {theme_id!r}")
        source_id = _require_str(tk, "source_id", ctx)
        if source_id not in source_ids:
            raise ValidationError(f"{ctx}.source_id references unknown source {source_id!r}")
        stance = _require_str(tk, "stance", ctx)
        summary = _require_str(tk, "summary", ctx)
        quote = _optional_str(tk, "quote", ctx)
        date = _require_iso_date(_require_str(tk, "date", ctx), f"{ctx}.date")
        takes.append(
            {
                "id": tk_id,
                "person_id": person_id,
                "theme_id": theme_id,
                "stance": stance,
                "summary": summary,
                "quote": quote,
                "date": date,
                "source_id": source_id,
            }
        )

    def _validate_blocks(key: str) -> list[dict[str, Any]]:
        raw = data.get(key, [] if kind == "gist" else None)
        if not isinstance(raw, list):
            raise ValidationError(f"root.{key} must be a list")
        ids: set[str] = set()
        out: list[dict[str, Any]] = []
        for idx, blk in enumerate(raw):
            ctx = f"{key}[{idx}]"
            if not isinstance(blk, dict):
                raise ValidationError(f"{ctx} must be an object")
            bid = _require_str(blk, "id", ctx)
            if bid in ids:
                raise ValidationError(f"Duplicate {key} id {bid!r}")
            ids.add(bid)
            heading = _require_str(blk, "heading", ctx)
            body = _require_str(blk, "body", ctx)
            _validate_inline_mentions(body, person_ids, f"{ctx}.body")
            example = _optional_str(blk, "example", ctx)
            _validate_inline_mentions(example, person_ids, f"{ctx}.example")
            crux = _optional_str(blk, "crux", ctx)
            _validate_inline_mentions(crux, person_ids, f"{ctx}.crux")
            p_ids = _require_id_list(blk, "person_ids", person_ids, ctx, min_items=1)
            t_ids = _require_id_list(blk, "theme_ids", theme_ids, ctx, min_items=0)
            s_ids = _require_id_list(blk, "source_ids", source_ids, ctx, min_items=1)
            out.append(
                {
                    "id": bid,
                    "heading": heading,
                    "body": body,
                    "example": example,
                    "crux": crux,
                    "person_ids": p_ids,
                    "theme_ids": t_ids,
                    "source_ids": s_ids,
                }
            )
        return out

    agreements = _validate_blocks("agreements")
    disagreements = _validate_blocks("disagreements")
    gap_map = _validate_gap_map(data.get("gap_map"))

    raw_gaps = data.get("evidence_gaps")
    if not isinstance(raw_gaps, list):
        raise ValidationError("root.evidence_gaps must be a list")
    evidence_gaps: list[str] = []
    for idx, gap in enumerate(raw_gaps):
        if not isinstance(gap, str) or not gap.strip():
            raise ValidationError(f"evidence_gaps[{idx}] must be a non-empty string")
        evidence_gaps.append(gap.strip())

    out: dict[str, Any] = {
        "topic": topic,
        "kind": kind,
        "short_title": short_title,
        "subtitle": subtitle,
        "tldr": tldr,
        "generated_at": generated_at,
        "generated_at_utc": generated_at_utc,
        "timeframe": timeframe,
        "channels": channels,
        "themes": themes,
        "people": people,
        "takes": takes,
        "agreements": agreements,
        "disagreements": disagreements,
        "sources": sources,
        "evidence_gaps": evidence_gaps,
    }
    if gap_map is not None:
        out["gap_map"] = gap_map
    if kind == "gist":
        out["gist"] = _validate_gist(data.get("gist"))
    elif data.get("gist") is not None:
        raise ValidationError("root.gist requires kind: gist")
    for key, section in (("position_map", _validate_positions(data.get("position_map"), person_ids, source_ids)),
                         ("stance_views", _validate_stance_views(data.get("stance_views"), person_ids, source_ids)),
                         ("watch_table", _validate_watch(data.get("watch_table"), source_ids))):
        if section is not None:
            out[key] = section
    return out


def sniff_image_mime(payload: bytes) -> str | None:
    """Identify safe raster image MIME types strictly from magic bytes."""
    if len(payload) < 12 or len(payload) > MAX_AVATAR_BYTES:
        return None
    if payload.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if payload.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if payload[:4] == b"RIFF" and payload[8:12] == b"WEBP":
        return "image/webp"
    if payload.startswith((b"GIF87a", b"GIF89a")):
        return "image/gif"
    return None


def avatar_candidates(person: dict[str, Any]) -> list[str]:
    """Build ordered candidate photo URLs (upgrading X _normal. and adding GitHub fallback)."""
    urls: list[str] = []
    raw = str(person.get("avatar_url") or "").strip()
    if raw:
        if X_NORMAL_RE.search(raw):
            for size in ("_200x200", "_bigger", "_normal"):
                candidate = X_NORMAL_RE.sub(rf"{size}\1", raw, count=1)
                if candidate not in urls:
                    urls.append(candidate)
        else:
            urls.append(raw)
    gh = str(person.get("github") or "").strip()
    if gh:
        gh_url = f"https://github.com/{gh}.png?size=96"
        if gh_url not in urls:
            urls.append(gh_url)
    return urls


def _default_fetch_bytes(url: str, timeout: float = AVATAR_TIMEOUT_S) -> bytes | None:
    parsed = urlparse(url)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        return None
    req = urllib.request.Request(url, headers={"User-Agent": AVATAR_USER_AGENT})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            final_scheme = urlparse(resp.geturl()).scheme
            if final_scheme not in {"http", "https"}:
                return None
            raw = resp.read(MAX_AVATAR_BYTES + 1)
            if len(raw) > MAX_AVATAR_BYTES:
                return None
            return raw
    except (urllib.error.URLError, OSError, ValueError):
        return None


def fetch_avatar_data_uri(
    person: dict[str, Any],
    *,
    fetcher: Callable[[str], bytes | None] = _default_fetch_bytes,
) -> str:
    """Resolve a person's avatar into a base64 raster data URI, or '' on failure."""
    existing = str(person.get("avatar_url") or "").strip()
    if existing and RASTER_DATA_URI_RE.match(existing):
        return existing
    for url in avatar_candidates(person):
        raw = fetcher(url)
        if not raw:
            continue
        mime = sniff_image_mime(raw)
        if mime:
            encoded = base64.b64encode(raw).decode("ascii")
            return f"data:{mime};base64,{encoded}"
    return ""


def inline_avatars(
    pov: dict[str, Any],
    *,
    fetcher: Callable[[str], bytes | None] = _default_fetch_bytes,
    max_workers: int = 8,
) -> dict[str, Any]:
    """Return a copy with profile photos and organization logos inlined."""
    cloned = copy.deepcopy(pov)
    targets = [(p, "avatar_url") for p in cloned["people"] if p.get("avatar_url") or p.get("github")]
    targets.extend((p, "org_logo_url") for p in cloned["people"] if p.get("org_logo_url"))
    targets.extend((org, "logo_url") for org in cloned.get("position_map", {}).get("organizations", [])
                   if org.get("logo_url"))
    if not targets:
        return cloned

    def _resolve(target: tuple[dict[str, Any], str]) -> str:
        item, key = target
        github = item.get("github") if key == "avatar_url" else None
        return fetch_avatar_data_uri({"avatar_url": item.get(key), "github": github}, fetcher=fetcher)

    worker_count = max(1, min(max_workers, len(targets)))
    with ThreadPoolExecutor(max_workers=worker_count) as pool:
        for (item, key), uri in zip(targets, pool.map(_resolve, targets)):
            item[key] = uri
    return cloned


def resolve_publish_meta(
    *,
    visibility: str,
    slug: str | None,
    private_uuid: str | None,
    base_url: str,
) -> dict[str, str]:
    clean_base = base_url.rstrip("/")
    if visibility == "local":
        return {"visibility": "local", "url": ""}
    _require_http_url(clean_base, "publish.base_url")
    if visibility == "public":
        if not slug or not SLUG_RE.match(slug):
            raise ValidationError("--slug must be lowercase kebab-case (e.g. ai-eda-notes) for --visibility public")
        return {"visibility": "public", "url": f"{clean_base}/{slug}/"}
    if visibility == "private":
        token = private_uuid or str(uuid.uuid4())
        try:
            parsed = uuid.UUID(token, version=4)
        except ValueError as exc:
            raise ValidationError(f"--uuid must be a valid UUID-v4 (got {token!r})") from exc
        if str(parsed) != token.lower():
            raise ValidationError(f"--uuid must be canonical lowercase UUID-v4 (got {token!r})")
        return {"visibility": "private", "url": f"{clean_base}/p/{token.lower()}/"}
    raise ValidationError(f"Unsupported visibility {visibility!r}")


def _md_cell(text: str) -> str:
    return _flat(text).replace("|", r"\|")


def _yaml_scalar(text: str) -> str:
    clean = _flat(text).replace("\\", "\\\\").replace('"', '\\"')
    return f'"{clean}"'


def _expand_mentions_md(text: str, people_by_id: dict[str, dict[str, Any]]) -> str:
    def _sub(match: re.Match[str]) -> str:
        person = people_by_id[match.group(1)]
        return f"**{person['name']}**"

    return MENTION_RE.sub(_sub, text)


def _cite_links(source_ids: list[str], sources_by_id: dict[str, dict[str, str]]) -> str:
    return ", ".join(f"[{sid}]({sources_by_id[sid]['url']})" for sid in source_ids)


def _fmt_num(value: float) -> str:
    return f"{value:g}"


def _stance_views_markdown(views: dict[str, Any] | None, people_by_id: dict[str, dict[str, Any]],
                           sources_by_id: dict[str, dict[str, str]]) -> list[str]:
    if not views:
        return []
    kind_label = {"stated": "Their own call", "inferred": "Editorial read"}
    out: list[str] = []
    spec = views.get("spectrum")
    if spec:
        out.extend(["", f"## {_flat(spec['title'])}", "", _flat(spec["intro"]), "",
                    f"Scale: 0 = {_flat(spec['left_label'])}, 100 = {_flat(spec['right_label'])}.", "",
                    "| Group | Person | Score | Basis | Rationale | Sources |", "| --- | --- | ---: | --- | --- | --- |"])
        for group in spec["groups"]:
            for row in sorted((p for p in spec["points"] if p["group"] == group), key=lambda p: p["score"]):
                out.append(f"| {_md_cell(group)} | {_md_cell(people_by_id[row['person_id']]['name'])} | "
                           f"{_fmt_num(row['score'])} | {kind_label[row['kind']]} | {_md_cell(row['note'])} | "
                           f"{_cite_links(row['source_ids'], sources_by_id)} |")
    lanes = views.get("lanes")
    if lanes:
        out.extend(["", f"## {_flat(lanes['title'])}", "", _flat(lanes["intro"]), "",
                    "| Where it runs | Person | Organization | Basis | Rationale | Sources |",
                    "| --- | --- | --- | --- | --- | --- |"])
        for idx, lane in enumerate(lanes["lanes"]):
            for row in (p for p in lanes["points"] if p["lane"] == idx):
                person = people_by_id[row["person_id"]]
                out.append(f"| {_md_cell(lane['label'])} | {_md_cell(person['name'])} | {_md_cell(person['org'] or 'Independent')} | "
                           f"{kind_label[row['kind']]} | {_md_cell(row['label'])}. {_md_cell(row['note'])} | "
                           f"{_cite_links(row['source_ids'], sources_by_id)} |")
    gap = views.get("gap_ruler")
    if gap:
        out.extend(["", f"## {_flat(gap['title'])}", "", _flat(gap["intro"]), ""])
        if gap["measured"]:
            out.extend(["| Tracker | Range | Note | Sources |", "| --- | --- | --- | --- |"])
            for row in gap["measured"]:
                rng = _fmt_num(row["from"]) if row["from"] == row["to"] else f"{_fmt_num(row['from'])} to {_fmt_num(row['to'])}"
                out.append(f"| {_md_cell(row['label'])} | {rng} {_md_cell(gap['unit'])} | {_md_cell(row['note'])} | "
                           f"{_cite_links(row['source_ids'], sources_by_id)} |")
            out.append("")
        out.extend(["| Camp | Person | Placement | Basis | Rationale | Sources |", "| --- | --- | --- | --- | --- | --- |"])
        for camp in gap["camps"]:
            for row in camp["points"]:
                rng = _fmt_num(row["from"]) if row["from"] == row["to"] else f"{_fmt_num(row['from'])} to {_fmt_num(row['to'])}"
                trend = ", widening" if row["trend"] else ""
                out.append(f"| {_md_cell(camp['label'])} | {_md_cell(people_by_id[row['person_id']]['name'])} | "
                           f"{_md_cell(row['label'])} ({rng} {_md_cell(gap['unit'])}{trend}) | {kind_label[row['kind']]} | "
                           f"{_md_cell(row['note'])} | {_cite_links(row['source_ids'], sources_by_id)} |")
    return out


def render_markdown(pov: dict[str, Any], publish: dict[str, str] | None = None) -> str:
    pub = publish or {"visibility": "local", "url": ""}
    people_by_id = {p["id"]: p for p in pov["people"]}
    themes_by_id = {t["id"]: t for t in pov["themes"]}
    sources_by_id = {s["id"]: s for s in pov["sources"]}

    title_line = _flat(pov["topic"])
    subtitle_line = _flat(pov["subtitle"]) if pov["subtitle"] else ""

    lines = [
        "---",
        f"title: {_yaml_scalar(title_line)}",
        f"generated_at: {pov['generated_at']}",
        *([f"generated_at_utc: {pov['generated_at_utc']}"] if pov.get("generated_at_utc") else []),
        f"timeframe: {_yaml_scalar(pov['timeframe'])}",
        *([f"kind: gist", f"checks: {len(pov['gist']['checks'])}", f"files: {len(pov['gist']['files'])}"]
          if pov.get("kind") == "gist" else
          [f"takes: {len(pov['takes'])}", f"people: {len(pov['people'])}", f"themes: {len(pov['themes'])}"]),
        f"sources: {len(pov['sources'])}",
        'curator: "@vincent_koc"',
        f"visibility: {pub['visibility']}",
    ]
    if pub.get("url"):
        lines.append(f"url: {_yaml_scalar(pub['url'])}")
    lines.extend(["---", "", f"# {title_line}", ""])
    if subtitle_line:
        lines.extend([subtitle_line, ""])

    channel_bits = [
        f"{ch['name']} ({ch['queries']}q, {ch['status']})" if "queries" in ch else f"{ch['name']} ({ch['status']})"
        for ch in pov["channels"]
    ]
    meta = (
        f"**At a glance:** {' · '.join(stats_parts(pov))}. "
        f"**Executive summary:** {len(pov['takes'])} takes from {len(pov['people'])} people across "
        f"{len(pov['themes'])} themes ({len(pov['agreements'])} agreements, "
        f"{len(pov['disagreements'])} fault lines, {len(pov['sources'])} verified sources; window: {pov['timeframe']})."
    )
    if channel_bits:
        meta += f" **Channels:** {'; '.join(channel_bits)}."
    if pov.get("kind") == "gist":
        meta = f"**At a glance:** {' · '.join(stats_parts(pov))}. **Window:** {pov['timeframe']}"
    lines.append(meta)

    if pov.get("tldr"):
        lines.extend(["", "## TL;DR", ""])
        for bullet in pov["tldr"]:
            lines.append(f"- {_expand_mentions_md(_flat(bullet), people_by_id)}")

    if pov.get("kind") == "gist":
        lines.extend(_gist_markdown(pov["gist"]))
        if pov["sources"]:
            lines.extend(["", "## Sources", ""])
            lines.extend(f"- [{s['title']}]({s['url']}) ({s['date']})" for s in pov["sources"])
        if pov["evidence_gaps"]:
            lines.extend(["", "## Evidence Gaps", ""])
            lines.extend(f"- {gap}" for gap in pov["evidence_gaps"])
        return "\n".join(lines) + "\n"

    lines.extend(_stance_views_markdown(pov.get("stance_views"), people_by_id, sources_by_id))

    position_map = pov.get("position_map")
    if position_map:
        lines.extend(["", "## Positions: People and Organizations", "",
                      f"- **Horizontal:** {_flat(position_map['x_label'])}",
                      f"- **Vertical:** {_flat(position_map['y_label'])}",
                      f"- {_flat(position_map['method'])}", "",
                      "| Person | Horizontal | Vertical | Rationale | Sources |",
                      "| --- | --- | --- | --- | --- |"])
        for row in position_map["people"]:
            citations = _cite_links(row["source_ids"], sources_by_id)
            name = _md_cell(people_by_id[row["person_id"]]["name"])
            lines.append(f"| {name} | {POSITION_LABELS[row['x']]} | {POSITION_LABELS[row['y']]} | "
                         f"{_md_cell(row['note'])} | {citations} |")
        if position_map["organizations"]:
            lines.extend(["", "| Organization | Horizontal | Vertical | Mapped speakers (not company positions) |",
                          "| --- | --- | --- | --- |"])
            for row in position_map["organizations"]:
                members = ", ".join(_md_cell(people_by_id[pid]["name"]) for pid in row["person_ids"])
                lines.append(f"| {_md_cell(row['name'])} | {POSITION_LABELS[row['x']]} | "
                             f"{POSITION_LABELS[row['y']]} | {members} |")

    lines.extend(["", "## Themes & Key Voices", ""])
    lines.append("| Theme | Core Perspective | Representative Voices | Takes |")
    lines.append("| --- | --- | --- | ---: |")

    theme_rows = []
    for theme in pov["themes"]:
        t_takes = [tk for tk in pov["takes"] if tk["theme_id"] == theme["id"]]
        seen_people: list[str] = []
        for tk in t_takes:
            if tk["person_id"] not in seen_people:
                seen_people.append(tk["person_id"])
        theme_rows.append((len(t_takes), len(seen_people), theme, seen_people))
    theme_rows.sort(key=lambda r: (-r[0], -r[1], r[2]["name"]))

    for take_count, people_count, theme, pids in theme_rows:
        voice_bits = []
        for pid in pids[:6]:
            p = people_by_id[pid]
            tag = f", {_md_cell(p['handle'])}" if p["handle"] else ""
            voice_bits.append(f"**{_md_cell(p['name'])}** ({_md_cell(p['role'])}{tag})")
        if len(pids) > 6:
            voice_bits.append(f"+{len(pids) - 6} more")
        voices_str = "; ".join(voice_bits) or "None"
        lines.append(
            f"| **{_md_cell(theme['name'])}** | {_md_cell(theme['description'])} | "
            f"{voices_str} | {take_count} ({people_count}p) |"
        )

    lines.extend(["", "## Where They Agree (Consensus)", ""])
    if not pov["agreements"]:
        lines.append("_No recurring consensus blocks recorded in this snapshot._")
    else:
        lines.append("| Topic | Synthesis | Example | Sources |")
        lines.append("| --- | --- | --- | --- |")
        for a in pov["agreements"]:
            body = _expand_mentions_md(a["body"], people_by_id)
            example = _expand_mentions_md(a["example"], people_by_id) if a["example"] else "None"
            lines.append(
                f"| **{_md_cell(a['heading'])}** | {_md_cell(body)} | {_md_cell(example)} | "
                f"{_cite_links(a['source_ids'], sources_by_id)} |"
            )

    lines.extend(["", "## Where They Disagree (Fault Lines)", ""])
    if not pov["disagreements"]:
        lines.append("_No unresolved fault lines recorded in this snapshot._")
    else:
        lines.append("| Fault Line | Divergent Takes | Example | Crux & Sources |")
        lines.append("| --- | --- | --- | --- |")
        for d in pov["disagreements"]:
            body = _expand_mentions_md(d["body"], people_by_id)
            example = _expand_mentions_md(d["example"], people_by_id) if d["example"] else "None"
            cites = _cite_links(d["source_ids"], sources_by_id)
            crux = f"{_md_cell(_expand_mentions_md(d['crux'], people_by_id))} Sources: {cites}" if d["crux"] else cites
            lines.append(f"| **{_md_cell(d['heading'])}** | {_md_cell(body)} | {_md_cell(example)} | {crux} |")

    gap_map = pov.get("gap_map")
    if gap_map:
        lines.extend(["", f"## {_flat(gap_map['title'])}", ""])
        if gap_map["subtitle"]:
            lines.extend([f"_{_flat(gap_map['subtitle'])}_", ""])
        has_groups = any(row["group"] for row in gap_map["rows"])
        group_col = "Group | " if has_groups else ""
        group_rule = "--- | " if has_groups else ""
        lines.append(
            f"| {group_col}Stage | {_md_cell(gap_map['primary_label'])} | {_md_cell(gap_map['secondary_label'])} "
            "| Benchmark | Status & Real Gap |"
        )
        lines.append(f"| {group_rule}--- | ---: | ---: | --- | --- |")
        for row in gap_map["rows"]:
            status_prefix = f"**{_md_cell(row['status'])}:** " if row["status"] else ""
            group_cell = f"{_md_cell(row['group'] or 'None')} | " if has_groups else ""
            stage_label = f"{row['num']} {row['stage']}" if row["num"] else row["stage"]
            lines.append(
                f"| {group_cell}**{_md_cell(stage_label)}** | {_md_cell(row['primary_text'])} | "
                f"{_md_cell(row['secondary_text'])} | {_md_cell(row['benchmark'] or 'None')} | "
                f"{status_prefix}{_md_cell(row['gap'])} |"
            )
        if gap_map["notes"]:
            lines.append("")
            for note in gap_map["notes"]:
                lines.append(f"- **{_flat(note['title'])}:** {_flat(note['body'])}")

    watch = pov.get("watch_table")
    if watch:
        lines.extend(["", f"## {_flat(watch['title'])}", ""])
        if watch["subtitle"]:
            lines.extend([_flat(watch["subtitle"]), ""])
        lines.extend(["| Signal | What we know | What to check | Sources |", "| --- | --- | --- | --- |"])
        for row in watch["rows"]:
            citations = _cite_links(row["source_ids"], sources_by_id)
            lines.append(f"| {_md_cell(row['signal'])} | {_md_cell(row['current'])} | {_md_cell(row['test'])} | {citations} |")

    lines.extend(["", "## All Sourced Takes", ""])
    for tk in pov["takes"]:
        p = people_by_id[tk["person_id"]]
        t = themes_by_id[tk["theme_id"]]
        s = sources_by_id[tk["source_id"]]
        handle = f" (`{p['handle']}`)" if p["handle"] else ""
        quote_bit = f': _"{_flat(tk["quote"])}"_' if tk["quote"] else ""
        lines.append(
            f"- **{p['name']}**{handle} · {tk['date']} · _{t['name']}_ · `{tk['stance']}`: "
            f"{_flat(tk['summary'])}{quote_bit} ([{s['channel']}]({s['url']}))"
        )

    lines.extend(["", "## Sources", ""])
    for src in pov["sources"]:
        author = f" ({src['author']})" if src["author"] else ""
        snippet = f": {src['snippet']}" if src["snippet"] else ""
        lines.append(
            f"- **{src['id']}** `[{src['channel']}]` {src['date']}{author}: [{src['title']}]({src['url']}){snippet}"
        )

    lines.extend(["", "## Evidence Gaps", ""])
    if not pov["evidence_gaps"]:
        lines.append("- None recorded in this snapshot.")
    else:
        for gap in pov["evidence_gaps"]:
            lines.append(f"- {gap}")

    return "\n".join(lines) + "\n"


def _seo_description(pov: dict[str, Any]) -> str:
    summary = _flat(pov["subtitle"]) if pov.get("subtitle") else ""
    if not summary and pov.get("tldr"):
        first = _flat(pov["tldr"][0])
        summary = first.split(":", 1)[0].strip() if ":" in first else first
    counts = f"{len(pov['takes'])} takes from {len(pov['people'])} people across {len(pov['themes'])} themes."
    combined = f"{summary} {counts}".strip() if summary else counts
    if len(combined) <= 160:
        return combined
    if summary and len(summary) <= 160:
        return summary
    return combined[:157].rstrip(" ,;:-") + "..."


def _build_meta_tags(pov: dict[str, Any], publish: dict[str, str]) -> str:
    title_raw = _flat(pov["topic"])
    title = html.escape(title_raw, quote=True)
    desc_raw = _seo_description(pov)
    desc = html.escape(desc_raw, quote=True)

    tags = [f'<meta name="description" content="{desc}">']
    url_raw = publish.get("url", "")
    url_esc = html.escape(url_raw, quote=True)
    is_public = publish["visibility"] == "public" and bool(url_raw)
    version = publish.get("og_image_version")
    image_raw = f"{url_raw}og.png?v={version}" if url_raw and version else ""
    if is_public or image_raw:
        tags.extend(
            [
                '<meta property="og:type" content="article">',
                '<meta property="og:site_name" content="Vincent Koc · Notes">',
                f'<meta property="og:title" content="{title}">',
                f'<meta property="og:description" content="{desc}">',
                f'<meta property="og:url" content="{url_esc}">',
                f'<meta name="twitter:card" content="{"summary_large_image" if image_raw else "summary"}">',
                '<meta name="twitter:site" content="@vincent_koc">',
                '<meta name="twitter:creator" content="@vincent_koc">',
                f'<meta name="twitter:title" content="{title}">',
                f'<meta name="twitter:description" content="{desc}">',
            ]
        )
    if image_raw:
        image = html.escape(image_raw, quote=True)
        alt = f"Preview of {title}"
        tags.extend(
            [
                f'<meta property="og:image" content="{image}">',
                '<meta property="og:image:type" content="image/png">',
                '<meta property="og:image:width" content="1200">',
                '<meta property="og:image:height" content="630">',
                f'<meta property="og:image:alt" content="{alt}">',
                f'<meta name="twitter:image" content="{image}">',
                f'<meta name="twitter:image:alt" content="{alt}">',
            ]
        )
    if is_public:
        published_iso = pov.get("generated_at_utc") or pov["generated_at"]
        published_esc = html.escape(published_iso, quote=True)
        tags.extend(
            [
                f'<link rel="canonical" href="{url_esc}">',
                '<meta name="robots" content="index, follow, max-snippet:-1, max-image-preview:large">',
                '<meta name="author" content="Vincent Koc">',
                f'<meta property="article:published_time" content="{published_esc}">',
                f'<meta property="article:modified_time" content="{published_esc}">',
                '<meta property="article:author" content="https://vincent.build/">',
            ]
        )
        for theme in pov.get("themes", []):
            tags.append(f'<meta property="article:tag" content="{html.escape(_flat(theme["name"]), quote=True)}">')
        ld_json = {
            "@context": "https://schema.org",
            "@type": "Article",
            "headline": title_raw,
            "description": desc_raw,
            "url": url_raw,
            "inLanguage": "en",
            "datePublished": published_iso,
            "dateModified": published_iso,
            "author": {
                "@type": "Person",
                "name": "Vincent Koc",
                "url": "https://vincent.build/",
                "sameAs": [
                    "https://x.com/vincent_koc",
                    "https://github.com/vincentkoc",
                ],
            },
            "publisher": {
                "@type": "Person",
                "name": "Vincent Koc",
                "url": "https://vincent.build/",
            },
            "mainEntityOfPage": {
                "@type": "WebPage",
                "@id": url_raw,
            },
            "keywords": [_flat(t["name"]) for t in pov.get("themes", [])],
        }
        if image_raw:
            ld_json["image"] = image_raw
        tags.append(f'<script type="application/ld+json">{_safe_json_for_script(ld_json)}</script>')
    else:
        tags.append('<meta name="robots" content="noindex, nofollow">')
        tags.append('<meta name="referrer" content="no-referrer">')
    return "\n".join(tags)


def _expand_mentions_plain(text: str, people_by_id: dict[str, dict[str, Any]]) -> str:
    def _sub(match: re.Match[str]) -> str:
        person = people_by_id.get(match.group(1))
        return person["name"] if person else match.group(0)

    return MENTION_RE.sub(_sub, text)


def _build_seo_static_html(pov: dict[str, Any], publish: dict[str, str]) -> str:
    """Emit semantic <noscript> content for non-JS search and AI crawlers on public pages only."""
    if publish.get("visibility") != "public":
        return ""
    people_by_id = {p["id"]: p for p in pov["people"]}
    parts: list[str] = ['\n    <noscript><article aria-label="Static crawlable summary">']
    if pov.get("subtitle"):
        parts.append(f"<p>{html.escape(_flat(pov['subtitle']))}</p>")
    if pov.get("tldr"):
        parts.append("<h2>TL;DR</h2><ol>")
        for item in pov["tldr"]:
            parts.append(f"<li>{html.escape(_expand_mentions_plain(_flat(item), people_by_id))}</li>")
        parts.append("</ol>")
    if pov.get("agreements"):
        parts.append("<h2>Where they agree</h2><ul>")
        for a in pov["agreements"]:
            body = _expand_mentions_plain(_flat(a["body"]), people_by_id)
            parts.append(f"<li><h3>{html.escape(_flat(a['heading']))}</h3><p>{html.escape(body)}</p></li>")
        parts.append("</ul>")
    if pov.get("disagreements"):
        parts.append("<h2>Where they disagree</h2><ul>")
        for d_item in pov["disagreements"]:
            body = _expand_mentions_plain(_flat(d_item["body"]), people_by_id)
            parts.append(f"<li><h3>{html.escape(_flat(d_item['heading']))}</h3><p>{html.escape(body)}</p></li>")
        parts.append("</ul>")
    gap_map = pov.get("gap_map")
    if gap_map:
        parts.append(f"<h2>{html.escape(_flat(gap_map['title']))}</h2><table><thead><tr>")
        parts.append(
            f"<th>Stage</th><th>{html.escape(_flat(gap_map['primary_label']))}</th>"
            f"<th>{html.escape(_flat(gap_map['secondary_label']))}</th><th>Gap</th></tr></thead><tbody>"
        )
        for row in gap_map["rows"]:
            st_lbl = f"{row['num']} {row['stage']}" if row.get("num") else row["stage"]
            parts.append(
                f"<tr><td>{html.escape(_flat(st_lbl))}</td><td>{html.escape(row['primary_text'])}</td>"
                f"<td>{html.escape(row['secondary_text'])}</td><td>{html.escape(_flat(row['gap']))}</td></tr>"
            )
        parts.append("</tbody></table>")
    parts.append('<p><a href="brief.md">Read the full Markdown brief</a></p></article></noscript>\n')
    return "".join(parts)


def _safe_json_for_script(value: Any) -> str:
    encoded = json.dumps(value, ensure_ascii=True, separators=(",", ":"))
    return (
        encoded.replace("&", "\\u0026")
        .replace("<", "\\u003c")
        .replace(">", "\\u003e")
        .replace("\u2028", "\\u2028")
        .replace("\u2029", "\\u2029")
    )


def render_html(
    pov: dict[str, Any],
    markdown_text: str,
    template_path: Path,
    publish: dict[str, str] | None = None,
) -> str:
    pub = publish or {"visibility": "local", "url": ""}
    template = template_path.read_text(encoding="utf-8")
    slots = (
        META_SLOT,
        TITLE_SLOT,
        HERO_TITLE_SLOT,
        STATS_SLOT,
        SEO_STATIC_SLOT,
        PULLED_ISO_SLOT,
        PULLED_TEXT_SLOT,
        DATA_SLOT,
        MARKDOWN_SLOT,
    )
    for slot in slots:
        if template.count(slot) != 1:
            raise ValidationError(f"Template {template_path} must contain placeholder {slot} exactly once")
    title_text = html.escape(_flat(pov.get("short_title") or pov["topic"]), quote=True)
    stats_html = '<span class="stats-sep" aria-hidden="true"> · </span>'.join(
        f"<span>{html.escape(part)}</span>" for part in stats_parts(pov)
    )
    pulled_iso, pulled_text = format_pulled_at(pov)
    # Server-render the static editorial shell (h1, stats strip, optional public <noscript> SEO summary, one-line footer).
    # Single-pass substitution so slot-like text inside user content is never re-expanded.
    values = {
        META_SLOT: _build_meta_tags(pov, pub),
        TITLE_SLOT: title_text,
        HERO_TITLE_SLOT: html.escape(_flat(pov["topic"])),
        STATS_SLOT: stats_html,
        SEO_STATIC_SLOT: _build_seo_static_html(pov, pub),
        PULLED_ISO_SLOT: html.escape(pulled_iso, quote=True),
        PULLED_TEXT_SLOT: html.escape(pulled_text),
        DATA_SLOT: _safe_json_for_script(pov),
        MARKDOWN_SLOT: _safe_json_for_script(markdown_text),
    }
    pattern = re.compile("|".join(re.escape(slot) for slot in slots))
    return pattern.sub(lambda m: values[m.group(0)], template)


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    default_template = Path(__file__).resolve().parent.parent / "assets" / "template.html"
    parser = argparse.ArgumentParser(
        description="Validate POV JSON, inline profile avatars, and emit Markdown + Overprint HTML."
    )
    parser.add_argument("input_json", type=Path, help="Path to structured POV JSON file")
    parser.add_argument("--markdown", type=Path, help="Write agent-ready Markdown summary to this path")
    parser.add_argument("--stdout-md", action="store_true", help="Print Markdown summary to stdout")
    parser.add_argument("--html", type=Path, help="Write self-contained Overprint HTML to this path")
    parser.add_argument(
        "--template",
        type=Path,
        default=default_template,
        help="Path to Overprint HTML template (default: assets/template.html)",
    )
    parser.add_argument(
        "--no-inline-avatars",
        action="store_true",
        help="Skip fetching/inlining external avatar_url photos as base64 data URIs",
    )
    parser.add_argument(
        "--visibility",
        choices=("local", "public", "private"),
        default="local",
        help="Publishing metadata mode: local (default noindex), public (SEO slug + OG), private (UUID-v4 + noindex)",
    )
    parser.add_argument("--slug", help="SEO-friendly kebab-case slug for --visibility public")
    parser.add_argument("--uuid", dest="private_uuid", help="Explicit UUID-v4 token for --visibility private")
    parser.add_argument("--og-image-version", help="Content version of the companion og.png staged by publish.py")
    parser.add_argument(
        "--base-url",
        default=DEFAULT_BASE_URL,
        help=f"Publishing base URL for --visibility public/private (default: {DEFAULT_BASE_URL})",
    )
    parser.add_argument("--check", action="store_true", help="Validate input JSON only")
    parser.add_argument("--allow-em-dash", action="store_true",
                        help="Accept em dashes in stored legacy notes (used only by publish.py --republish-all)")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    try:
        raw = json.loads(args.input_json.read_text(encoding="utf-8"))
        pov = validate_pov(raw, allow_em_dash=args.allow_em_dash)
        publish = resolve_publish_meta(
            visibility=args.visibility,
            slug=args.slug,
            private_uuid=args.private_uuid,
            base_url=args.base_url,
        )
        if args.og_image_version is not None:
            if not publish.get("url") or not re.fullmatch(r"[0-9a-f]{16}", args.og_image_version):
                raise ValidationError("--og-image-version requires publishing metadata and a 16-digit hex digest")
            publish["og_image_version"] = args.og_image_version
        if args.check and pov.get("kind") == "gist":
            print(f"OK: gist note with {', '.join(stats_parts(pov))}")
            return 0
        if args.check:
            print(
                f"OK: {len(pov['takes'])} takes from {len(pov['people'])} people across "
                f"{len(pov['themes'])} themes ({len(pov['agreements'])} agreements, "
                f"{len(pov['disagreements'])} fault lines, {len(pov['sources'])} sources)"
            )
            return 0
        md = render_markdown(pov, publish=publish)
        if args.markdown:
            args.markdown.parent.mkdir(parents=True, exist_ok=True)
            args.markdown.write_text(md, encoding="utf-8")
        if args.stdout_md or (not args.markdown and not args.html):
            sys.stdout.write(md)
        if args.html:
            html_pov = pov if args.no_inline_avatars else inline_avatars(pov)
            out_html = render_html(html_pov, md, args.template, publish=publish)
            args.html.parent.mkdir(parents=True, exist_ok=True)
            args.html.write_text(out_html, encoding="utf-8")
            if publish.get("url"):
                print(f"publish_url={publish['url']}", file=sys.stderr)
        return 0
    except (OSError, json.JSONDecodeError, ValidationError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
