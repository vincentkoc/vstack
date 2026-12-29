from __future__ import annotations

import importlib.util
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest import mock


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

    def test_duplicate_mapping_keys_never_establish_ambient_parity(self) -> None:
        path = self.root / "skills/manual-skill/agents/openai.yaml"
        for content in (
            "policy:\n  allow_implicit_invocation: true\n  allow_implicit_invocation: false\n",
            "policy:\n  allow_implicit_invocation: false\n  allow_implicit_invocation: false\n",
            "policy:\n  allow_implicit_invocation: true\npolicy:\n  allow_implicit_invocation: false\n",
            'policy:\n  allow_implicit_invocation: false\n  "allow_implicit_invocation": true\n',
        ):
            with self.subTest(content=content):
                path.write_text(content)
                self.assertTrue(any("duplicate" in msg for msg in self.check()))
        path.write_text("interface:\n  name: manual\npolicy:\n  name: local\n  allow_implicit_invocation: false\n")
        self.assertEqual(self.check(), [])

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


class SkillsRefCompatibilityTests(unittest.TestCase):
    def setUp(self) -> None:
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.bin_dir = self.root / "bin"
        self.bin_dir.mkdir()
        self.fake_bin = self.bin_dir / "skills-ref"
        self.fake_bin.write_text(
            r"""#!/usr/bin/env python3
from pathlib import Path
import sys

skill_dir = Path(sys.argv[2])
text = (skill_dir / "SKILL.md").read_text(encoding="utf-8")
lines = text.splitlines()
end = lines.index("---", 1)
keys = []
for line in lines[1:end]:
    if line and not line[0].isspace() and ":" in line:
        keys.append(line.split(":", 1)[0].strip())
allowed = {"name", "description", "license", "allowed-tools", "metadata", "compatibility"}
extra = sorted(k for k in keys if k not in allowed)
if extra:
    sys.stderr.write(f"Validation failed for {skill_dir}:\n  - Unexpected fields in frontmatter: {', '.join(extra)}\n")
    sys.exit(1)
name = next((l.split(":", 1)[1].strip() for l in lines[1:end] if l.startswith("name:")), "")
if name != skill_dir.name:
    sys.stderr.write(f"Validation failed for {skill_dir}:\n  - Directory name '{skill_dir.name}' must match '{name}'\n")
    sys.exit(1)
""",
            encoding="utf-8",
        )
        self.fake_bin.chmod(0o755)

    def run_with_fake_skills_ref(self, skill_dir: Path) -> tuple[list[str], list[str]]:
        env_path = f"{self.bin_dir}{os.pathsep}{os.environ.get('PATH', '')}"
        with mock.patch.dict(os.environ, {"PATH": env_path}):
            return validator.run_skills_ref_validator([skill_dir])

    def validate_paths(self, *paths: Path) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            [SCRIPT.parents[1] / "bin/agent-skills", "validate", *paths],
            cwd=self.root,
            env={**os.environ, "PATH": f"{self.bin_dir}{os.pathsep}{os.environ['PATH']}"},
            capture_output=True, text=True, check=False,
        )

    def test_validates_one_installed_snapshot_once_without_editing_it(self) -> None:
        source = self.root / "snapshot" / "demo"
        source.mkdir(parents=True)
        entry = source / "SKILL.md"
        original = (
            "---\nname: demo\ndescription: Demo\ndisable-model-invocation: true\n---\nBody\n"
        )
        entry.write_text(original, encoding="utf-8")
        link = self.root / "local skills" / "demo"
        link.parent.mkdir()
        link.symlink_to(source, target_is_directory=True)
        result = self.validate_paths(link.relative_to(self.root), entry)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("Checked 1 local skill", result.stdout)
        self.assertEqual(entry.read_text(encoding="utf-8"), original)
        self.assertTrue(link.is_symlink())

    def test_duplicate_keys_fail_before_extension_fields_are_stripped(self) -> None:
        source = self.root / "demo"
        source.mkdir()
        entry = source / "SKILL.md"
        for fields in (
            "disable-model-invocation: false\ndisable-model-invocation: true",
            "disable-model-invocation: true\ndisable-model-invocation: false",
            "disable-model-invocation: true\ndisable-model-invocation: true",
            "disable-model-invocation: true\nmetadata:\n  internal: true\n  internal: false",
        ):
            with self.subTest(fields=fields):
                text = f"---\nname: demo\ndescription: Demo\n{fields}\n---\nBody\n"
                entry.write_text(text)
                result = self.validate_paths(entry)
                self.assertEqual(result.returncode, 1)
                self.assertIn("duplicate", result.stdout)
                self.assertEqual(entry.read_text(), text)

    def test_invalid_utf8_has_a_path_and_no_traceback(self) -> None:
        source = self.root / "demo"
        source.mkdir()
        entry = source / "SKILL.md"
        entry.write_bytes(b"\xff")
        result = self.validate_paths(entry)
        self.assertEqual(result.returncode, 1)
        self.assertIn("SKILL.md", result.stdout)
        self.assertIn("UTF-8", result.stdout)
        self.assertNotIn("Traceback", result.stderr)

    def test_requested_paths_fail_on_missing_or_invalid_skills(self) -> None:
        skill = self.root / "demo"
        skill.mkdir()
        entry = skill / "SKILL.md"
        entry.write_text(
            '---\nname: demo\ndescription: Demo\ndisable-model-invocation: "true"\n---\nBody\n',
            encoding="utf-8",
        )
        missing = self.validate_paths(skill, Path("missing"))
        self.assertNotEqual(missing.returncode, 0)
        self.assertIn("missing", missing.stderr)
        other = self.root / "other" / "demo"
        other.mkdir(parents=True)
        (other / "SKILL.md").write_text(
            entry.read_text(encoding="utf-8").replace('"true"', "true"), encoding="utf-8"
        )
        invalid = self.validate_paths(other, entry)
        self.assertEqual(invalid.returncode, 1)
        self.assertIn("unquoted boolean", invalid.stdout)
        self.assertIn("skills-ref validate failed", invalid.stdout)
        self.assertIn("across 2 skill(s)", invalid.stdout)

    def test_symlinks_keep_repository_policy_in_both_directions(self) -> None:
        public = self.root / "catalog"
        public.mkdir()
        external = self.root / "external"
        external.mkdir()
        for source, install in ((public, external), (external, public)):
            skill = source / source.name
            skill.mkdir()
            (skill / "SKILL.md").touch()
            link = install / skill.name
            link.symlink_to(skill, target_is_directory=True)
            with mock.patch.object(validator, "LOCAL_SKILL_ROOTS", [public.resolve()]):
                self.assertEqual(validator.skill_directory(str(link)).parent, public.resolve())

    def test_strips_valid_disable_model_invocation_only_in_frontmatter(self) -> None:
        skill = self.root / "skills" / "demo-skill"
        skill.mkdir(parents=True)
        (skill / "SKILL.md").write_text(
            "---\nname: demo-skill\ndescription: Demo\ndisable-model-invocation: true\n---\n\n"
            "Keep disable-model-invocation: true in body.\n",
            encoding="utf-8",
        )
        errors, warnings = self.run_with_fake_skills_ref(skill)
        self.assertEqual(errors, [])
        self.assertEqual(warnings, [])
        staged = validator._strip_skills_ref_extension_frontmatter(
            (skill / "SKILL.md").read_text(encoding="utf-8")
        )
        self.assertIn("Keep disable-model-invocation: true in body.", staged)

    def test_preserves_unknown_frontmatter_and_remaps_error_path(self) -> None:
        skill = self.root / "skills" / "bad-skill"
        skill.mkdir(parents=True)
        (skill / "SKILL.md").write_text(
            "---\nname: bad-skill\ndescription: Bad\ndisable-model-invocation: false\nbogus-key: 1\n---\n",
            encoding="utf-8",
        )
        errors, _warnings = self.run_with_fake_skills_ref(skill)
        self.assertEqual(len(errors), 1)
        self.assertIn("bogus-key", errors[0])
        self.assertIn(str(skill), errors[0])
        self.assertNotIn("skills-ref-stage-", errors[0])

    def test_preserves_invalid_disable_model_invocation_and_name_mismatch(self) -> None:
        bad_bool = self.root / "skills" / "quoted-bool"
        bad_bool.mkdir(parents=True)
        (bad_bool / "SKILL.md").write_text(
            '---\nname: quoted-bool\ndescription: Bad\ndisable-model-invocation: "true"\n---\n',
            encoding="utf-8",
        )
        errors, _warnings = self.run_with_fake_skills_ref(bad_bool)
        self.assertEqual(len(errors), 1)
        self.assertIn("disable-model-invocation", errors[0])

        mismatch = self.root / "skills" / "dir-name"
        mismatch.mkdir(parents=True)
        (mismatch / "SKILL.md").write_text(
            "---\nname: other-name\ndescription: Bad\ndisable-model-invocation: true\n---\n",
            encoding="utf-8",
        )
        errors, _warnings = self.run_with_fake_skills_ref(mismatch)
        self.assertEqual(len(errors), 1)
        self.assertIn("dir-name", errors[0])


if __name__ == "__main__":
    unittest.main()
