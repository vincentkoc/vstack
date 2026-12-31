#!/usr/bin/env python3
"""Fact-check X sources in a POV brief against the original posts.

For every source with channel "x", fetch the original post and check that:
  * the author handle matches the URL,
  * the post date (UTC) matches the source date,
  * every quoted fragment in the source snippet or a linked take quote appears in the post text.

Backends (stdlib only):
  xapi  X API v2 lookup. Reads a bearer token from the environment variable named by --token-env
        (default X_BEARER_TOKEN). Inject it with your own secret manager; this script never prints it.
  treg  Any X search CLI that accepts `"<query>" --limit N` and prints JSON items with id, text,
        createdUtc and authorUsername (for example treg-x-search). Set with --search-cmd.
  auto  xapi when the token variable is set, otherwise treg when the search command is on PATH.

Exit codes: 0 all verified, 1 at least one mismatch or missing post, 2 usage or backend error.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import shutil
import subprocess
import sys
import urllib.parse
import urllib.request
from typing import Any, Callable

STATUS_RE = re.compile(r"^https?://(?:www\.)?(?:x|twitter)\.com/([A-Za-z0-9_]{1,15})/status/(\d+)")
QUOTE_RE = re.compile(r"[“\"]([^”\"]{6,})[”\"]")
FOLD = str.maketrans({"’": "'", "‘": "'", "“": '"', "”": '"', "–": "-", " ": " "})
X_API = "https://api.x.com/2/tweets"


class BackendError(RuntimeError):
    pass


def normalize(text: str) -> str:
    return re.sub(r"\s+", " ", text.translate(FOLD)).strip().casefold()


def quote_fragments(text: str) -> list[str]:
    """Quoted passages, split on ellipses so elided quotes still verify piecewise."""
    out: list[str] = []
    for quote in QUOTE_RE.findall(text or ""):
        for piece in re.split(r"…|\.\.\.", quote):
            piece = piece.strip(" ,.;:")
            if len(piece) >= 8:
                out.append(piece)
    return out


def collect_targets(pov: dict[str, Any]) -> list[dict[str, Any]]:
    take_quotes: dict[str, list[str]] = {}
    for take in pov.get("takes", []):
        if take.get("quote"):
            take_quotes.setdefault(take.get("source_id", ""), []).append(str(take["quote"]))
    targets = []
    for src in pov.get("sources", []):
        if src.get("channel") != "x":
            continue
        match = STATUS_RE.match(str(src.get("url", "")))
        fragments = quote_fragments(src.get("snippet", ""))
        for quote in take_quotes.get(src.get("id", ""), []):
            fragments.extend(quote_fragments(f"“{quote}”"))
        targets.append({
            "source_id": src.get("id"), "url": src.get("url"), "date": src.get("date"), "snippet": src.get("snippet", ""),
            "handle": match.group(1) if match else None, "status_id": match.group(2) if match else None,
            "fragments": fragments,
        })
    return targets


def check_post(target: dict[str, Any], post: dict[str, Any] | None) -> list[str]:
    """Return human-readable issues for one source compared with its fetched post."""
    if not target["status_id"]:
        return ["URL is not an x.com/<handle>/status/<id> link"]
    if post is None:
        return ["original post not found"]
    issues = []
    if target["handle"] and post.get("username") and post["username"].casefold() != target["handle"].casefold():
        issues.append(f"author is @{post['username']}, URL says @{target['handle']}")
    if post.get("date") and target.get("date") and post["date"] != target["date"]:
        issues.append(f"posted {post['date']} UTC, brief says {target['date']}")
    body = normalize(post.get("text", ""))
    for fragment in target["fragments"]:
        if normalize(fragment) not in body:
            issues.append(f"quote not in post: {fragment[:80]!r}")
    return issues


def _iso(value: Any) -> str | None:
    if isinstance(value, (int, float)):
        return dt.datetime.fromtimestamp(value, dt.timezone.utc).date().isoformat()
    if isinstance(value, str) and value:
        return dt.datetime.fromisoformat(value.replace("Z", "+00:00")).astimezone(dt.timezone.utc).date().isoformat()
    return None


def parse_search_items(payload: Any) -> list[dict[str, Any]]:
    """Accept common X search CLI shapes and return normalized posts."""
    items = payload
    for key in ("output", "data", "items"):
        if isinstance(items, dict) and key in items:
            items = items[key]
    if isinstance(items, dict):
        items = items.get("items", [])
    posts = []
    for it in items if isinstance(items, list) else []:
        if not isinstance(it, dict):
            continue
        posts.append({
            "id": str(it.get("id", "")), "text": it.get("text") or "",
            "username": it.get("authorUsername") or it.get("username") or "",
            "bio": it.get("authorBio") or "", "name": it.get("authorName") or "",
            "date": _iso(it.get("createdUtc") or it.get("created_at")),
        })
    return posts


def fetch_via_search(targets: list[dict[str, Any]], command: list[str],
                     runner: Callable[[list[str]], str] | None = None) -> dict[str, dict[str, Any]]:
    run = runner or (lambda argv: subprocess.run(argv, capture_output=True, text=True, check=True, timeout=60).stdout)
    found: dict[str, dict[str, Any]] = {}
    for target in targets:
        if not target["status_id"] or target["status_id"] in found:
            continue
        handle = target["handle"]
        phrase = target["fragments"][0] if target["fragments"] else ""
        words = re.sub(r"[\"“”]", "", phrase).split()
        queries = [f'from:{handle} "{" ".join(words[i:i + n])}"' for i, n in ((0, 7), (1, 4), (len(words) // 2, 4))
                   if len(words[i:i + n]) >= 3]
        keywords = sorted({w.strip(".,;:()'’") for w in re.findall(r"[A-Za-z0-9.\-]{5,}", target.get("snippet", ""))},
                          key=len, reverse=True)[:4]
        if keywords:
            queries.append(f"from:{handle} {' '.join(keywords)}")
        if target.get("date"):
            day = dt.date.fromisoformat(target["date"])
            since, until = day - dt.timedelta(days=1), day + dt.timedelta(days=2)
            queries.append(f"from:{handle} since:{since} until:{until}")
            queries.append(f"from:{handle} filter:replies since:{since} until:{until}")
        queries.append(f"from:{handle}")
        for query in queries:
            try:
                posts = parse_search_items(json.loads(run([*command, query, "--limit", "20"])))
            except (subprocess.SubprocessError, json.JSONDecodeError, OSError) as exc:
                raise BackendError(f"search command failed: {exc}") from exc
            hit = next((p for p in posts if p["id"] == target["status_id"]), None)
            if hit:
                found[target["status_id"]] = hit
                break
    return found


def fetch_via_xapi(targets: list[dict[str, Any]], token: str,
                   opener: Callable[[urllib.request.Request], Any] | None = None) -> dict[str, dict[str, Any]]:
    ids = sorted({t["status_id"] for t in targets if t["status_id"]})
    open_ = opener or (lambda req: urllib.request.urlopen(req, timeout=30))
    found: dict[str, dict[str, Any]] = {}
    for start in range(0, len(ids), 100):
        query = urllib.parse.urlencode({
            "ids": ",".join(ids[start:start + 100]), "tweet.fields": "created_at,author_id,note_tweet",
            "expansions": "author_id", "user.fields": "username,name,description",
        })
        req = urllib.request.Request(f"{X_API}?{query}", headers={"Authorization": f"Bearer {token}"})
        try:
            with open_(req) as resp:
                payload = json.loads(resp.read().decode("utf-8"))
        except (OSError, ValueError) as exc:
            raise BackendError(f"X API request failed: {exc.__class__.__name__}") from exc
        users = {u["id"]: u for u in payload.get("includes", {}).get("users", [])}
        for tweet in payload.get("data", []):
            user = users.get(tweet.get("author_id"), {})
            found[tweet["id"]] = {
                "id": tweet["id"], "text": (tweet.get("note_tweet") or {}).get("text") or tweet.get("text", ""),
                "username": user.get("username", ""), "name": user.get("name", ""),
                "bio": user.get("description", ""), "date": _iso(tweet.get("created_at")),
            }
    return found


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("input_json")
    ap.add_argument("--backend", choices=("auto", "xapi", "treg"), default="auto")
    ap.add_argument("--search-cmd", default=os.environ.get("X_SEARCH_CMD", "treg-x-search"),
                    help="X search CLI used by the treg backend (default: $X_SEARCH_CMD or treg-x-search)")
    ap.add_argument("--token-env", default="X_BEARER_TOKEN", help="Environment variable holding an X API bearer token")
    ap.add_argument("--json", dest="json_out", help="Write the full report as JSON to this path")
    ap.add_argument("--bios", action="store_true", help="Print each author's profile bio for role checks")
    args = ap.parse_args(argv)

    try:
        with open(args.input_json, encoding="utf-8") as fh:
            pov = json.load(fh)
        targets = collect_targets(pov)
        token = os.environ.get(args.token_env, "").strip()
        backend = args.backend
        if backend == "auto":
            backend = "xapi" if token else ("treg" if shutil.which(args.search_cmd.split()[0]) else "")
        if backend == "xapi":
            if not token:
                raise BackendError(f"{args.token_env} is not set")
            posts = fetch_via_xapi(targets, token)
        elif backend == "treg":
            posts = fetch_via_search(targets, args.search_cmd.split())
        else:
            raise BackendError(f"no backend: set {args.token_env} or install an X search CLI (--search-cmd)")
    except (OSError, ValueError, BackendError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2

    report, failures = [], 0
    for target in targets:
        post = posts.get(target["status_id"] or "")
        issues = check_post(target, post)
        if post is None and backend == "treg" and target["status_id"]:
            issues = ["not returned by search; recheck by hand or with the xapi backend"]
        failures += bool(issues)
        report.append({**target, "ok": not issues, "issues": issues,
                       "author": post and {k: post.get(k) for k in ("username", "name", "bio")}})
        mark = "ok  " if not issues else "FAIL"
        print(f"{mark} {target['source_id']}: {target['url']}")
        for issue in issues:
            print(f"     - {issue}")
        if args.bios and post:
            print(f"     bio @{post.get('username')}: {post.get('bio') or '(none)'}")
    print(f"{len(targets) - failures}/{len(targets)} X sources verified via {backend}")
    if args.json_out:
        with open(args.json_out, "w", encoding="utf-8") as fh:
            json.dump(report, fh, ensure_ascii=False, indent=2)
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
