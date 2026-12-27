from __future__ import annotations

import importlib.util
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest


SCRIPT = Path(__file__).resolve().parents[1] / "scripts/validate_spec.py"
spec = importlib.util.spec_from_file_location("ambient_parity_validator", SCRIPT)
assert spec is not None and spec.loader is not None
validator = importlib.util.module_from_spec(spec)
spec.loader.exec_module(validator)


class AmbientParityTests(unittest.TestCase):
    def setUp(self) -> None:
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.config = self.root / "models.toml"
        self.config.write_text('[ambient]\nallowed_skills = ["ambient-skill"]\n')
        self.make_skill("ambient-skill", "false", "true")
        self.make_skill("manual-skill", "true", "false")
        self.make_skill("example-skill", "true", "false", internal=True)

    def make_skill(self, name: str, disabled: str, implicit: str, internal: bool = False) -> None:
        skill = self.root / "skills" / name
        (skill / "agents").mkdir(parents=True, exist_ok=True)
        metadata = "metadata:\n  internal: true\n" if internal else ""
        (skill / "SKILL.md").write_text(
            f"---\nname: {name}\ndisable-model-invocation: {disabled}\n{metadata}---\n"
        )
        (skill / "agents/openai.yaml").write_text(
            f"policy:\n  allow_implicit_invocation: {implicit}\n"
        )

    def check(self) -> list[str]:
        errors: list[str] = []
        validator.validate_ambient_parity(self.root, errors)
        return errors

    def test_accepts_matching_ambient_manual_and_internal_skills(self) -> None:
        self.assertEqual(self.check(), [])

    def test_detects_both_directions_of_each_policy_mismatch(self) -> None:
        for name, disabled, implicit, field in (
            ("ambient-skill", "true", "true", "disable-model-invocation"),
            ("ambient-skill", "false", "false", "allow_implicit_invocation"),
            ("manual-skill", "false", "false", "disable-model-invocation"),
            ("manual-skill", "true", "true", "allow_implicit_invocation"),
            ("example-skill", "true", "true", "allow_implicit_invocation"),
        ):
            with self.subTest(name=name, field=field):
                self.make_skill(name, disabled, implicit, name == "example-skill")
                self.assertTrue(any(field in error for error in self.check()))
                self.make_skill(name, "false" if name == "ambient-skill" else "true",
                                "true" if name == "ambient-skill" else "false",
                                name == "example-skill")

    def test_rejects_missing_policy_and_nonboolean_values(self) -> None:
        path = self.root / "skills/ambient-skill/agents/openai.yaml"
        for payload in (
            "", "policy: true\n", "policy:\n  other: true\n",
            'policy:\n  allow_implicit_invocation: "true"\n',
            "policy:\n  allow_implicit_invocation: 'true'\n",
            "policy:\n  allow_implicit_invocation: yes\n",
            "policy:\n  allow_implicit_invocation: 1\n",
        ):
            with self.subTest(payload=payload):
                path.write_text(payload)
                self.assertTrue(self.check())
        path.unlink()
        self.assertTrue(any("missing ambient invocation policy" in error for error in self.check()))

    def test_rejects_missing_and_quoted_frontmatter_boolean(self) -> None:
        path = self.root / "skills/ambient-skill/SKILL.md"
        for value in ('"false"', "'false'", "no", "0", ""):
            with self.subTest(value=value):
                self.make_skill("ambient-skill", value, "true")
                self.assertTrue(any("disable-model-invocation" in error for error in self.check()))
        path.write_text("---\nname: ambient-skill\n---\n")
        self.assertTrue(any("disable-model-invocation" in error for error in self.check()))

    def test_rejects_invalid_unknown_and_duplicate_allowlists(self) -> None:
        for payload in (
            "", "ambient = true\n", "[ambient]\n",
            '[ambient]\nallowed_skills = "ambient-skill"\n',
            '[ambient]\nallowed_skills = [true]\n',
            '[ambient]\nallowed_skills = ["../private"]\n',
            '[ambient]\nallowed_skills = ["ambient-skill", "missing"]\n',
            '[ambient]\nallowed_skills = ["ambient-skill", "ambient-skill"]\n',
            "[ambient",
        ):
            with self.subTest(payload=payload):
                self.config.write_text(payload)
                self.assertTrue(self.check())
        self.config.unlink()
        self.assertTrue(self.check())

    def test_allowlist_membership_changes_require_both_files(self) -> None:
        self.config.write_text('[ambient]\nallowed_skills = ["manual-skill"]\n')
        self.assertEqual(len(self.check()), 4)
        self.make_skill("ambient-skill", "true", "false")
        self.make_skill("manual-skill", "false", "true")
        self.assertEqual(self.check(), [])

    def test_ignores_private_and_vendored_skills(self) -> None:
        for directory in ("private-skills", "vendor/upstream"):
            path = self.root / directory / "out-of-scope"
            path.mkdir(parents=True)
            (path / "SKILL.md").write_text("not a managed skill")
        self.assertEqual(self.check(), [])

    def test_empty_allowlist_accepts_manual_only_catalog(self) -> None:
        self.config.write_text("[ambient]\nallowed_skills = []\n")
        self.make_skill("ambient-skill", "true", "false")
        self.assertEqual(self.check(), [])

    def test_cli_checks_allowlist_when_local_inventory_is_empty(self) -> None:
        shutil.rmtree(self.root / "skills")
        script = self.root / "scripts/validate_spec.py"
        script.parent.mkdir()
        shutil.copyfile(SCRIPT, script)
        for config, expected_code in (
            ('[ambient]\nallowed_skills = ["removed-skill"]\n', 1),
            ('[ambient]\nallowed_skills = []\n', 0),
            ('[ambient', 1),
            (None, 1),
        ):
            with self.subTest(config=config):
                if config is None:
                    self.config.unlink()
                else:
                    self.config.write_text(config)
                result = subprocess.run(
                    [sys.executable, str(script)], cwd=self.root,
                    capture_output=True, text=True, check=False,
                )
                self.assertEqual(result.returncode, expected_code, result.stdout + result.stderr)
                if expected_code:
                    self.assertIn("[FAIL]", result.stdout)

    def test_catalog_removal_is_reported_as_unknown(self) -> None:
        (self.root / "skills/ambient-skill/SKILL.md").unlink()
        self.assertTrue(any("unknown ambient skills: ambient-skill" in error for error in self.check()))


if __name__ == "__main__":
    unittest.main()
