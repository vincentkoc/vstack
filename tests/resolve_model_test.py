"""Unit tests for scripts/resolve_model.py."""

from __future__ import annotations

import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT_DIR = Path(__file__).resolve().parents[1]
SCRIPT_PATH = ROOT_DIR / "scripts" / "resolve_model.py"
CONFIG_PATH = ROOT_DIR / "models.toml"

spec = importlib.util.spec_from_file_location("resolve_model", SCRIPT_PATH)
assert spec is not None and spec.loader is not None
resolve_model = importlib.util.module_from_spec(spec)
spec.loader.exec_module(resolve_model)


class ResolveModelTests(unittest.TestCase):
    def run_cli(self, *args: str) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            [sys.executable, str(SCRIPT_PATH), *args],
            capture_output=True,
            text=True,
            check=False,
        )

    def write_temp_toml(self, content: str) -> Path:
        handle = tempfile.NamedTemporaryFile(
            mode="w", suffix=".toml", encoding="utf-8", delete=False
        )
        self.addCleanup(lambda p=Path(handle.name): p.unlink(missing_ok=True))
        with handle:
            handle.write(content)
        return Path(handle.name)

    def test_all_four_tiers_json(self) -> None:
        deep = self.run_cli("--tier", "deep", "--json")
        self.assertEqual(deep.returncode, 0, deep.stderr)
        self.assertEqual(
            json.loads(deep.stdout),
            {
                "tier": "deep",
                "openai": "openai/gpt-6.3-astra",
                "anthropic": "anthropic/claude-opus-5-5",
                "anthropic_alt": "anthropic/claude-fable-5-2",
                "google": "google/gemini-4-neon",
            },
        )

        fast = self.run_cli("--tier", "fast", "--json")
        self.assertEqual(fast.returncode, 0, fast.stderr)
        self.assertEqual(
            json.loads(fast.stdout),
            {
                "tier": "fast",
                "openai": "openai/gpt-6.2-sol",
                "openai_service_tier": "ultrafast",
                "anthropic": "anthropic/claude-sonnet-5-5",
                "google": "google/gemini-helium",
            },
        )

        light = self.run_cli("--tier", "light", "--json")
        self.assertEqual(light.returncode, 0, light.stderr)
        self.assertEqual(
            json.loads(light.stdout),
            {
                "tier": "light",
                "openai": "openai/gpt-6.1-terra",
                "anthropic": "anthropic/claude-haiku-5-5",
                "google": "google/gemini-helium",
            },
        )

        panel = self.run_cli("--tier", "panel", "--json")
        self.assertEqual(panel.returncode, 0, panel.stderr)
        self.assertEqual(
            json.loads(panel.stdout),
            {
                "tier": "panel",
                "members": [
                    "openai/gpt-6.3-astra",
                    "anthropic/claude-opus-5-5",
                    "google/gemini-4-neon",
                ],
            },
        )

    def test_provider_lookups_plain_and_json(self) -> None:
        cases = [
            ("deep", "openai", "openai/gpt-6.3-astra"),
            ("deep", "anthropic", "anthropic/claude-opus-5-5"),
            ("deep", "google", "google/gemini-4-neon"),
            ("fast", "openai", "openai/gpt-6.2-sol"),
            ("fast", "anthropic", "anthropic/claude-sonnet-5-5"),
            ("fast", "google", "google/gemini-helium"),
            ("light", "openai", "openai/gpt-6.1-terra"),
            ("light", "anthropic", "anthropic/claude-haiku-5-5"),
            ("light", "google", "google/gemini-helium"),
        ]
        for tier, provider, expected in cases:
            with self.subTest(tier=tier, provider=provider):
                plain = self.run_cli("--tier", tier, "--provider", provider)
                self.assertEqual(plain.returncode, 0, plain.stderr)
                self.assertEqual(plain.stdout.strip(), expected)

                as_json = self.run_cli("--tier", tier, "--provider", provider, "--json")
                self.assertEqual(as_json.returncode, 0, as_json.stderr)
                payload = json.loads(as_json.stdout)
                self.assertEqual(payload["model"], expected)

        fast_openai = json.loads(
            self.run_cli("--tier", "fast", "--provider", "openai", "--json").stdout
        )
        self.assertEqual(fast_openai["service_tier"], "ultrafast")

        deep_anthropic = json.loads(
            self.run_cli("--tier", "deep", "--provider", "anthropic", "--json").stdout
        )
        self.assertEqual(deep_anthropic["alt"], "anthropic/claude-fable-5-2")

    def test_panel_plain_output(self) -> None:
        result = self.run_cli("--tier", "panel")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(
            result.stdout.strip().splitlines(),
            [
                "openai/gpt-6.3-astra",
                "anthropic/claude-opus-5-5",
                "google/gemini-4-neon",
            ],
        )

    def test_override_merging(self) -> None:
        override = self.write_temp_toml(
            """
[tiers.deep]
openai = "openai/custom-deep"

[tiers.panel]
members = ["openai/custom-deep", "google/gemini-4-neon"]

[ambient]
allowed_skills = ["tune-ci"]
"""
        )
        deep = self.run_cli(
            "--tier",
            "deep",
            "--config",
            str(CONFIG_PATH),
            "--override",
            str(override),
            "--json",
        )
        self.assertEqual(deep.returncode, 0, deep.stderr)
        deep_payload = json.loads(deep.stdout)
        self.assertEqual(deep_payload["openai"], "openai/custom-deep")
        self.assertEqual(deep_payload["anthropic"], "anthropic/claude-opus-5-5")
        self.assertEqual(deep_payload["google"], "google/gemini-4-neon")

        panel = self.run_cli(
            "--tier",
            "panel",
            "--config",
            str(CONFIG_PATH),
            "--override",
            str(override),
            "--json",
        )
        self.assertEqual(panel.returncode, 0, panel.stderr)
        self.assertEqual(
            json.loads(panel.stdout)["members"],
            ["openai/custom-deep", "google/gemini-4-neon"],
        )

        merged = resolve_model.load_config(CONFIG_PATH, override)
        self.assertEqual(merged["ambient"]["allowed_skills"], ["tune-ci"])
        self.assertEqual(
            merged["tiers"]["light"]["openai"], "openai/gpt-6.1-terra"
        )

    def test_invalid_tier_and_provider_refused(self) -> None:
        bad_tier = self.run_cli("--tier", "ultra")
        self.assertNotEqual(bad_tier.returncode, 0)

        bad_provider = self.run_cli("--tier", "deep", "--provider", "mistral")
        self.assertNotEqual(bad_provider.returncode, 0)

        panel_provider = self.run_cli("--tier", "panel", "--provider", "openai")
        self.assertNotEqual(panel_provider.returncode, 0)
        self.assertIn("panel", panel_provider.stderr)

        partial_config = self.write_temp_toml(
            """
[tiers.light]
openai = "openai/only-one"
"""
        )
        missing_tier = self.run_cli(
            "--tier", "deep", "--config", str(partial_config)
        )
        self.assertNotEqual(missing_tier.returncode, 0)

        missing_provider = self.run_cli(
            "--tier",
            "light",
            "--provider",
            "google",
            "--config",
            str(partial_config),
        )
        self.assertNotEqual(missing_provider.returncode, 0)

        missing_file = self.run_cli(
            "--tier", "light", "--override", str(partial_config) + ".missing"
        )
        self.assertNotEqual(missing_file.returncode, 0)


if __name__ == "__main__":
    unittest.main()
