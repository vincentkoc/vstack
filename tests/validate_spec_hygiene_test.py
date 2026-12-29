from __future__ import annotations

import importlib.util
from pathlib import Path
import tempfile
import unittest


SCRIPT = Path(__file__).resolve().parents[1] / "scripts/validate_spec.py"
spec = importlib.util.spec_from_file_location("validate_spec_hygiene", SCRIPT)
assert spec is not None and spec.loader is not None
validator = importlib.util.module_from_spec(spec)
spec.loader.exec_module(validator)


class DisableModelInvocationTests(unittest.TestCase):
    def parse_and_check(self, frontmatter: str) -> list[str]:
        text = f"---\n{frontmatter}\n---\n\n# Skill\n"
        skill_file = Path("skills/example/SKILL.md")
        front, _body, parse_errors, _warnings = validator.parse_frontmatter(text, skill_file)
        self.assertEqual(parse_errors, [])
        errors: list[str] = []
        validator.validate_disable_model_invocation(skill_file, front, errors)
        return errors

    def test_accepts_explicit_booleans(self) -> None:
        self.assertEqual(self.parse_and_check("name: example\ndisable-model-invocation: true"), [])
        self.assertEqual(self.parse_and_check("name: example\ndisable-model-invocation: false"), [])

    def test_rejects_missing_and_non_booleans(self) -> None:
        for frontmatter in (
            "name: example",
            'name: example\ndisable-model-invocation: "true"',
            "name: example\ndisable-model-invocation: 'false'",
            "name: example\ndisable-model-invocation: yes",
            "name: example\ndisable-model-invocation: ",
        ):
            with self.subTest(frontmatter=frontmatter):
                self.assertTrue(self.parse_and_check(frontmatter))


class ReferenceValidationTests(unittest.TestCase):
    def test_dot_relative_and_nested_links_have_the_same_existence_check(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            skill = Path(tmp)
            body = (
                "[x](./references/missing.md#anchor) [y](references/missing.md) "
                "[z](./scripts/nested/demo.py) [site](https://example.org/references/web.md)"
            )
            errors, warnings = [], []
            validator.validate_refs(skill, skill / "SKILL.md", body, errors, warnings)
            self.assertEqual(errors, [])
            missing = [line for line in warnings if "does not exist" in line]
            self.assertEqual(len(missing), 2)
            self.assertIn("references/missing.md", missing[0])
            self.assertIn("scripts/nested/demo.py", missing[1])
            self.assertTrue(any("too deep" in w for w in warnings))


class HardcodedModelValidationTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.skill = Path(self.temporary.name) / "example"
        (self.skill / "agents").mkdir(parents=True)
        (self.skill / "references").mkdir(parents=True)

    def check(self, skill_md: str = "", agent_md: str | None = None, ref_md: str | None = None) -> list[str]:
        (self.skill / "SKILL.md").write_text(skill_md, encoding="utf-8")
        agent_path = self.skill / "agents" / "worker.md"
        if agent_md is not None:
            agent_path.write_text(agent_md, encoding="utf-8")
        else:
            agent_path.unlink(missing_ok=True)
        ref_path = self.skill / "references" / "guide.md"
        if ref_md is not None:
            ref_path.write_text(ref_md, encoding="utf-8")
        else:
            ref_path.unlink(missing_ok=True)
        errors: list[str] = []
        validator.validate_no_hardcoded_models(self.skill, errors)
        return errors

    def test_allows_semantic_tiers_placeholders_and_tool_names(self) -> None:
        errors = self.check(
            skill_md="---\nname: example\ndisable-model-invocation: true\n---\n\nUse --summary-model <summary-model> (`fast` tier).\n",
            agent_md="---\nname: worker\nmodel: light\n---\n\nEscalate to `deep` or `fast` tier.\n",
            ref_md="For Cursor and Claude-style glob rules or claude-cli and claude-code tools, pass { model: 'fast' }.\n",
        )
        self.assertEqual(errors, [])

    def test_flags_hardcoded_model_ids(self) -> None:
        for sample in ("gpt-5.4", "gpt-6.3-astra", "claude-sonnet-4-5", "claude-opus-4", "claude-3-5-haiku"):
            with self.subTest(sample=sample):
                errors = self.check(skill_md=f"---\nname: example\n---\n\nUse {sample}.\n")
                self.assertEqual(len(errors), 1)
                self.assertIn(sample, errors[0])

    def test_flags_bare_tier_names_in_frontmatter_and_model_fields(self) -> None:
        for tier in ("haiku", "sonnet", "opus", "fable"):
            with self.subTest(where="agent-frontmatter", tier=tier):
                errors = self.check(
                    skill_md="---\nname: example\n---\n",
                    agent_md=f"---\nname: worker\nmodel: {tier}\n---\n",
                )
                self.assertTrue(any(tier in e for e in errors), errors)
            with self.subTest(where="reference-model-field", tier=tier):
                errors = self.check(
                    skill_md="---\nname: example\n---\n",
                    ref_md=f"{{ label: 'run', model: '{tier}' }}\n",
                )
                self.assertTrue(any(tier in e for e in errors), errors)
        errors = self.check(
            skill_md="---\nname: example\n---\n\nUse `haiku` for lint.\n",
        )
        self.assertTrue(any("haiku" in e for e in errors), errors)


if __name__ == "__main__":
    unittest.main()
