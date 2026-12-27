#!/usr/bin/env python3
"""Resolve semantic model capability tiers from models.toml with optional overrides."""

from __future__ import annotations

import argparse
import copy
import json
from pathlib import Path
import sys
import tomllib
from typing import Any

TIERS = ("deep", "fast", "light", "panel")
PROVIDERS = ("openai", "anthropic", "google")
DEFAULT_CONFIG = Path(__file__).resolve().parents[1] / "models.toml"


def deep_merge(base: dict[str, Any], override: dict[str, Any]) -> dict[str, Any]:
    merged = copy.deepcopy(base)
    for key, value in override.items():
        if isinstance(value, dict) and isinstance(merged.get(key), dict):
            merged[key] = deep_merge(merged[key], value)
        else:
            merged[key] = copy.deepcopy(value)
    return merged


def load_toml(path: Path) -> dict[str, Any]:
    try:
        with path.open("rb") as handle:
            return tomllib.load(handle)
    except FileNotFoundError as exc:
        raise ValueError(f"config file not found: {path}") from exc
    except OSError as exc:
        raise ValueError(f"cannot read config file {path}: {exc}") from exc
    except tomllib.TOMLDecodeError as exc:
        raise ValueError(f"invalid TOML in {path}: {exc}") from exc


def load_config(config_path: Path, override_path: Path | None = None) -> dict[str, Any]:
    config = load_toml(config_path)
    if override_path is not None:
        config = deep_merge(config, load_toml(override_path))
    return config


def resolve_tier(
    config: dict[str, Any], tier: str, provider: str | None = None
) -> dict[str, Any]:
    if tier not in TIERS:
        raise ValueError(f"invalid tier: {tier!r}")
    if provider is not None and provider not in PROVIDERS:
        raise ValueError(f"invalid provider: {provider!r}")

    tiers = config.get("tiers")
    if not isinstance(tiers, dict) or not isinstance(tiers.get(tier), dict):
        raise ValueError(f"tier {tier!r} is missing from configuration")

    tier_data = tiers[tier]
    if tier == "panel":
        if provider is not None:
            raise ValueError("panel tier does not accept --provider")
        members = tier_data.get("members")
        if (
            not isinstance(members, list)
            or not members
            or not all(isinstance(item, str) and item.strip() for item in members)
        ):
            raise ValueError("panel tier must define a non-empty members list")
        return {"tier": tier, "members": list(members)}

    if provider is not None:
        model = tier_data.get(provider)
        if not isinstance(model, str) or not model.strip():
            raise ValueError(f"provider {provider!r} is missing from tier {tier!r}")
        result: dict[str, Any] = {"tier": tier, "provider": provider, "model": model}
        service_tier = tier_data.get(f"{provider}_service_tier")
        if isinstance(service_tier, str) and service_tier.strip():
            result["service_tier"] = service_tier
        alt = tier_data.get(f"{provider}_alt")
        if isinstance(alt, str) and alt.strip():
            result["alt"] = alt
        return result

    return {"tier": tier, **copy.deepcopy(tier_data)}


def format_text(payload: dict[str, Any]) -> str:
    if "model" in payload:
        return str(payload["model"])
    if "members" in payload:
        return "\n".join(str(item) for item in payload["members"])
    return "\n".join(
        f"{key}={value}" for key, value in payload.items() if key != "tier"
    )


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Resolve semantic capability tiers from models.toml."
    )
    parser.add_argument("--tier", required=True, choices=TIERS)
    parser.add_argument("--provider", choices=PROVIDERS)
    parser.add_argument("--config", type=Path, default=DEFAULT_CONFIG)
    parser.add_argument("--override", type=Path)
    parser.add_argument("--json", action="store_true")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    try:
        config = load_config(args.config, args.override)
        payload = resolve_tier(config, args.tier, args.provider)
    except ValueError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1

    if args.json:
        print(json.dumps(payload))
    else:
        print(format_text(payload))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
