"""Tests for bin/vstack-sync and portable harnesses/ templates."""

from __future__ import annotations

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

REPO_ROOT = Path(__file__).resolve().parents[1]
SYNC_BIN = REPO_ROOT / "bin/vstack-sync"
HARNESSES_DIR = REPO_ROOT / "harnesses"
DIAGNOSTIC_CAPTURE_RULE = (
    "- Before spawning one-off diagnostic captures, set exit cleanup. "
    "Enforce a finite deadline independent of the command and one retained byte cap across "
    "stdout, stderr, logs, redirects and rotations. On either limit, completion, failure or "
    "cancellation, stop and join only your capture children. Report capped capture as "
    "incomplete separately from command status. Preserve native logging, history and other sessions."
)


def run_sync(*args: str, env: dict[str, str] | None = None) -> subprocess.CompletedProcess[str]:
    merged_env = os.environ.copy()
    if env:
        merged_env.update(env)
    return subprocess.run(
        [sys.executable, str(SYNC_BIN), *args],
        capture_output=True,
        text=True,
        env=merged_env,
        check=False,
    )


class VstackSyncTests(unittest.TestCase):
    def assert_managed_worktree_guidance(self, instructions: str) -> None:
        for rule in (
            "from a canonical owner checkout",
            "For new personal tasks using qualified managed closeout",
            "gwt new <branch> <verified-start> --finish-managed",
            "verify the returned path, owners and `retirement_state` of `enrolled`",
            "Enrollment is creation-only. Never adopt an existing checkout.",
            "qualified donor reuse",
            "ordinary non-force `gwt rm`",
            "repository-native closeout routes",
            "Never run `agent-worktree-maintain` automatically",
            "explicit current-turn authorization naming host and scope",
        ):
            with self.subTest(rule=rule):
                self.assertTrue(rule in instructions, f"missing {rule}")
        self.assertFalse("via `gwt new <branch>`" in instructions, "bare creation guidance remains")

    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve()
        self.home = self.root / "home"
        self.home.mkdir()
        fake_bin = self.root / "bin"
        fake_bin.mkdir()
        cli = fake_bin / "openclaw"
        cli.write_text(
            f"#!{sys.executable}\n"
            "import json, os, sys\n"
            "from pathlib import Path\n"
            "if os.environ.get('VSTACK_TEST_OPENCLAW_LOG'):\n"
            "    Path(os.environ['VSTACK_TEST_OPENCLAW_LOG']).write_text(json.dumps(sys.argv[1:]))\n"
            "print(os.environ.get('VSTACK_TEST_OPENCLAW_JSON', json.dumps([{\n"
            "    'id': 'main', 'isDefault': True,\n"
            "    'workspace': str(Path(os.environ['HOME']) / '.openclaw/workspace')}])) )\n"
            "sys.exit(int(os.environ.get('VSTACK_TEST_OPENCLAW_EXIT', '0')))\n",
            encoding="utf-8",
        )
        cli.chmod(0o755)
        self.addCleanup(patch.stopall)
        patch.dict(os.environ, {"PATH": str(fake_bin) + os.pathsep + os.environ["PATH"]}).start()

    def test_sync_all_targets_and_idempotent_check(self) -> None:
        first = run_sync("--home", str(self.home))
        self.assertEqual(first.returncode, 0, first.stderr)
        self.assertEqual(first.stderr, "")

        self.assertTrue((self.home / ".codex/AGENTS.md").is_symlink())
        self.assertEqual(
            (self.home / ".codex/AGENTS.md").resolve(),
            (HARNESSES_DIR / "core/AGENTS.md").resolve(),
        )
        self.assertTrue((self.home / ".codex/hooks.json").is_symlink())
        self.assertTrue((self.home / ".codex/overlays/gpt-6.x.md").is_symlink())
        self.assertTrue((self.home / ".codex/overlays/claude.md").is_symlink())
        self.assertFalse((self.home / ".codex/overlays/kitsune.md").exists())
        self.assertFalse((self.home / ".codex/AGENTS.override.md").exists())

        self.assertTrue((self.home / ".claude/CLAUDE.md").is_symlink())
        for target in (".codex/AGENTS.md", ".claude/CLAUDE.md"):
            with self.subTest(target=target):
                instructions = (self.home / target).read_text(encoding="utf-8")
                self.assertEqual(instructions.splitlines().count(DIAGNOSTIC_CAPTURE_RULE), 1)
                self.assert_managed_worktree_guidance(instructions)
        self.assertEqual(
            (self.home / ".claude/rules/claude-overlay.md").resolve(),
            (HARNESSES_DIR / "overlays/claude.md").resolve(),
        )
        claude_settings = json.loads((self.home / ".claude/settings.json").read_text(encoding="utf-8"))
        self.assertNotIn("feedbackSurveyState", claude_settings)
        self.assertNotIn("{{tiers.", claude_settings["model"])
        self.assertNotIn("/", claude_settings["model"])

        self.assertTrue((self.home / ".cursor/AGENTS.md").is_symlink())
        self.assertTrue((self.home / ".openclaw/workspace/AGENTS.md").is_file())
        self.assertFalse((self.home / ".openclaw/workspace/AGENTS.md").is_symlink())
        self.assertFalse((self.home / ".openclaw/AGENTS.md").exists())

        omp_agents = (self.home / ".omp/agent/AGENTS.md").read_text(encoding="utf-8")
        self.assertIn("Global Engineering", omp_agents)
        self.assertIn("## Oh My Pi", omp_agents)
        omp_defaults = json.loads((self.home / ".omp/agent/defaults.json").read_text(encoding="utf-8"))
        self.assertNotIn("{{tiers.", omp_defaults["modelRoles"]["default"])
        self.assertIn("tune-flaky-tests", omp_defaults["skills"]["includeSkills"])
        self.assertEqual(omp_defaults["skills"]["manualSkills"], ["**"])
        self.assertTrue((self.home / ".omp/agent/keybindings.yml").is_symlink())
        self.assertFalse((self.home / ".omp/agent/tt.ts").exists())

        factory_settings = json.loads((self.home / ".factory/settings.json").read_text(encoding="utf-8"))
        self.assertNotIn("ideExtensionPromptedAt", factory_settings)
        self.assertNotIn("{{tiers.", factory_settings["model"])
        self.assertNotIn("/", factory_settings["model"])
        self.assertTrue((self.home / ".factory/mcp.json").is_symlink())

        opencode_cfg = json.loads(
            (self.home / ".config/opencode/opencode.jsonc").read_text(encoding="utf-8")
        )
        self.assertIn("/", opencode_cfg["plan_model"])
        self.assertNotIn("{{tiers.", opencode_cfg["plan_model"])
        self.assertEqual(opencode_cfg["plan_model"], opencode_cfg["build_model"])

        second = run_sync("--home", str(self.home))
        self.assertEqual(second.returncode, 0, second.stderr)
        lines = [line for line in second.stdout.splitlines() if line.strip()]
        self.assertTrue(lines)
        self.assertTrue(all(line.startswith("ok: ") for line in lines), second.stdout)

        check = run_sync("--home", str(self.home), "--check")
        self.assertEqual(check.returncode, 0, check.stderr)

    def test_dry_run_makes_no_changes(self) -> None:
        dry = run_sync("--home", str(self.home), "--dry-run")
        self.assertEqual(dry.returncode, 0, dry.stderr)
        self.assertIn("would-link:", dry.stdout)
        self.assertIn("would-write:", dry.stdout)
        self.assertEqual(list(self.home.iterdir()), [])

    def test_check_fails_when_missing_or_drifted(self) -> None:
        missing = run_sync("--home", str(self.home), "--check")
        self.assertEqual(missing.returncode, 1)
        self.assertIn("drift-link:", missing.stdout)
        self.assertIn("check failed:", missing.stderr)

        synced = run_sync("--home", str(self.home))
        self.assertEqual(synced.returncode, 0, synced.stderr)
        (self.home / ".codex/AGENTS.md").unlink()

        drifted = run_sync("--home", str(self.home), "--check")
        self.assertEqual(drifted.returncode, 1)
        self.assertIn(f"drift-link: {self.home / '.codex/AGENTS.md'}", drifted.stdout)

    def test_preserves_existing_user_overrides_and_modified_managed_files(self) -> None:
        custom_claude = self.home / ".claude/CLAUDE.md"
        custom_claude.parent.mkdir(parents=True)
        custom_claude.write_text("custom user claude rules\n", encoding="utf-8")

        custom_settings = self.home / ".claude/settings.json"
        custom_settings.write_text('{"custom": true}\n', encoding="utf-8")

        external_src = self.root / "external-hooks.json"
        external_src.write_text('{"hooks": {}}\n', encoding="utf-8")
        codex_hooks = self.home / ".codex/hooks.json"
        codex_hooks.parent.mkdir(parents=True)
        codex_hooks.symlink_to(external_src)

        result = run_sync("--home", str(self.home))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("warning: preserving existing override", result.stderr)
        self.assertIn("warning: preserving existing symlink", result.stderr)
        self.assertEqual(custom_claude.read_text(encoding="utf-8"), "custom user claude rules\n")
        self.assertEqual(custom_settings.read_text(encoding="utf-8"), '{"custom": true}\n')
        self.assertEqual(codex_hooks.resolve(), external_src.resolve())

        factory_settings = self.home / ".factory/settings.json"
        factory_settings.write_text('{"userEdited": true}\n', encoding="utf-8")

        again = run_sync("--home", str(self.home))
        self.assertEqual(again.returncode, 0, again.stderr)
        self.assertIn(str(factory_settings), again.stderr)
        self.assertEqual(factory_settings.read_text(encoding="utf-8"), '{"userEdited": true}\n')

        check = run_sync("--home", str(self.home), "--check")
        self.assertEqual(check.returncode, 0, check.stderr)
        self.assertIn("preserve:", check.stdout)

    def test_targets_and_codex_home_flags(self) -> None:
        custom_codex = self.root / "custom-codex"
        result = run_sync(
            "--home",
            str(self.home),
            "--codex-home",
            str(custom_codex),
            "--targets",
            "codex,claude",
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue((custom_codex / "AGENTS.md").is_symlink())
        self.assertTrue((self.home / ".claude/CLAUDE.md").is_symlink())
        self.assertFalse((self.home / ".codex").exists())
        self.assertFalse((self.home / ".factory").exists())
        self.assertFalse((self.home / ".omp").exists())

    def test_openclaw_default_uses_resolved_custom_workspace_only(self) -> None:
        default = self.root / "configured-workspace"
        other = self.root / "other-workspace"
        agents = [
            {"id": "other", "workspace": str(other)},
            {"id": "primary", "workspace": str(default), "isDefault": True},
        ]
        env = {"VSTACK_TEST_OPENCLAW_JSON": json.dumps(agents)}
        args = ("--home", str(self.home), "--targets", "openclaw")
        result = run_sync(*args, env=env)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((default / "AGENTS.md").read_bytes(), (HARNESSES_DIR / "core/AGENTS.md").read_bytes())
        self.assertFalse(other.exists())
        self.assertFalse((self.home / ".openclaw").exists())
        self.assertEqual(run_sync(*args, "--check", env=env).returncode, 0)

    def test_openclaw_selects_profile_and_multiple_agents_deduplicating_workspace(self) -> None:
        shared = self.root / "shared-workspace"
        other = self.root / "other-workspace"
        agents = [
            {"id": "main", "workspace": str(self.root / "unselected"), "isDefault": True},
            {"id": "writer", "workspace": str(shared)},
            {"id": "reviewer", "workspace": str(shared)},
            {"id": "researcher", "workspace": str(other)},
        ]
        log = self.root / "cli-args.json"
        result = run_sync(
            "--home", str(self.home), "--targets", "openclaw", "--openclaw-profile", "work",
            "--openclaw-agent", " WRITER ", "--openclaw-agent", "reviewer",
            "--openclaw-agent", "researcher",
            env={"VSTACK_TEST_OPENCLAW_JSON": json.dumps(agents), "VSTACK_TEST_OPENCLAW_LOG": str(log)},
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(log.read_text()), ["--profile", "work", "agents", "list", "--json"])
        self.assertEqual(result.stdout.count(str(shared / "AGENTS.md")), 1)
        self.assertTrue((other / "AGENTS.md").is_file())
        self.assertFalse((self.root / "unselected").exists())

    def test_openclaw_explicit_workspace_bypasses_cli_and_preserves_legacy_and_soul(self) -> None:
        workspace = self.root / "offline workspace"
        workspace.mkdir()
        soul = workspace / "SOUL.md"
        soul.write_bytes(b"local personality\n")
        legacy = self.home / ".openclaw/AGENTS.md"
        legacy.parent.mkdir()
        legacy.write_bytes(b"legacy instructions\n")
        args = ("--home", str(self.home), "--targets", "openclaw", "--openclaw-workspace", str(workspace))
        env = {"PATH": str(self.root / "missing-bin")}
        dry = run_sync(*args, "--dry-run", env=env)
        self.assertEqual(dry.returncode, 0, dry.stderr)
        self.assertFalse((workspace / "AGENTS.md").exists())
        applied = run_sync(*args, env=env)
        self.assertEqual(applied.returncode, 0, applied.stderr)
        self.assertTrue((workspace / "AGENTS.md").is_file())
        self.assertFalse((workspace / "AGENTS.md").is_symlink())
        self.assertEqual(soul.read_bytes(), b"local personality\n")
        self.assertEqual(legacy.read_bytes(), b"legacy instructions\n")
        self.assertEqual(run_sync(*args, "--check", env=env).returncode, 0)

    def test_openclaw_discovery_failures_never_apply_other_targets_or_fallback(self) -> None:
        bad_outputs = [
            "not json", "{}", "[]", '[{"id":"main"}]',
            '[{"id":"main","workspace":"relative"}]',
            json.dumps([{"id": "main", "workspace": str(self.root / "ambiguous")}]),
            json.dumps([{"id": "main", "workspace": str(self.root), "isDefault": True}] * 2),
        ]
        for output in bad_outputs:
            with self.subTest(output=output):
                result = run_sync("--home", str(self.home), env={"VSTACK_TEST_OPENCLAW_JSON": output})
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(list(self.home.iterdir()), [])
        for env in [{"VSTACK_TEST_OPENCLAW_EXIT": "1"}, {"PATH": str(self.root / "missing-bin")}]:
            with self.subTest(env=env):
                result = run_sync("--home", str(self.home), "--targets", "cursor,openclaw", env=env)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("--openclaw-workspace", result.stderr)
                self.assertEqual(list(self.home.iterdir()), [])

    def test_openclaw_rejects_unknown_or_conflicting_selection(self) -> None:
        for flags in [
            ["--openclaw-agent", "missing"],
            ["--openclaw-workspace", str(self.root), "--openclaw-agent", "main"],
            ["--openclaw-workspace", str(self.root), "--openclaw-profile", "work"],
        ]:
            with self.subTest(flags=flags):
                result = run_sync("--home", str(self.home), "--targets", "openclaw", *flags)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(list(self.home.iterdir()), [])

    def test_openclaw_preserves_unmanaged_and_edited_managed_instructions_as_drift(self) -> None:
        workspace = self.home / ".openclaw/workspace"
        workspace.mkdir(parents=True)
        dest = workspace / "AGENTS.md"
        original = b"local workspace instructions\n"
        dest.write_bytes(original)
        args = ("--home", str(self.home), "--targets", "openclaw")
        for flags in [("--dry-run",), (), ("--check",)]:
            with self.subTest(flags=flags):
                result = run_sync(*args, *flags)
                self.assertEqual(result.returncode, 1 if flags == ("--check",) else 0, result.stderr)
                self.assertIn("preserve:", result.stdout)
                self.assertEqual(dest.read_bytes(), original)
        self.assertNotIn(str(dest), json.loads((self.home / ".local/state/vstack-sync/manifest.json").read_text())["entries"])

        dest.unlink()
        overlay = self.root / "overlay"
        (overlay / "openclaw").mkdir(parents=True)
        extra = overlay / "openclaw/AGENTS.md"
        extra.write_bytes(original)
        self.assertEqual(run_sync(*args, "--overlay", str(overlay)).returncode, 0)
        self.assertTrue(dest.read_bytes().endswith(original))
        extra.write_bytes(b"updated overlay\n")
        self.assertEqual(run_sync(*args, "--overlay", str(overlay), "--check").returncode, 1)
        self.assertEqual(run_sync(*args, "--overlay", str(overlay)).returncode, 0)
        self.assertTrue(dest.read_bytes().endswith(b"updated overlay\n"))
        dest.write_bytes(original)
        check = run_sync(*args, "--overlay", str(overlay), "--check")
        self.assertEqual(check.returncode, 1, check.stderr)
        self.assertEqual(dest.read_bytes(), original)

    def test_other_targets_do_not_require_openclaw_cli(self) -> None:
        result = run_sync("--home", str(self.home), "--targets", "cursor", env={"PATH": "/nonexistent"})
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_implicit_installer_targets_skip_only_missing_openclaw_cli(self) -> None:
        env = {"PATH": str(self.root / "missing-bin")}
        args = ("--home", str(self.home))
        for selection in [
            ["--targets", "openclaw"], ["--openclaw-agent", "main"],
            ["--openclaw-profile", "work"],
        ]:
            with self.subTest(selection=selection):
                result = run_sync(*args, *selection, env=env)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(list(self.home.iterdir()), [])
        for flags in [("--dry-run",), (), ("--check",)]:
            with self.subTest(flags=flags):
                result = run_sync(*args, *flags, env=env)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertIn("warning: skipping OpenClaw", result.stderr)
                self.assertFalse((self.home / ".openclaw").exists())
        self.assertTrue((self.home / ".cursor/AGENTS.md").is_symlink())

    def test_openclaw_preserves_foreign_links_including_dangling_links(self) -> None:
        workspace = self.home / ".openclaw/workspace"
        workspace.mkdir(parents=True)
        external = self.root / "external-instructions.md"
        external.write_bytes(b"external instructions\n")
        dest = workspace / "AGENTS.md"
        dest.symlink_to(external)
        args = ("--home", str(self.home), "--targets", "openclaw")
        for dangling in [False, True]:
            if dangling:
                external.unlink()
            for flags in [(), ("--check",)]:
                with self.subTest(dangling=dangling, flags=flags):
                    result = run_sync(*args, *flags)
                    self.assertEqual(result.returncode, 1 if flags else 0, result.stderr)
                    self.assertIn("preserve:", result.stdout)
                    self.assertEqual(os.readlink(dest), str(external))

    def test_codex_reports_shadowed_rules_without_adopting_the_override(self) -> None:
        codex = self.root / "custom-codex"
        codex.mkdir()
        override = codex / "AGENTS.override.md"
        original = b"previous rules\nprivate sentinel\n"
        override.write_bytes(original)
        args = ("--home", str(self.home), "--codex-home", str(codex), "--targets", "codex")
        manifest = self.home / ".local/state/vstack-sync/manifest.json"
        for flags in [("--dry-run",), (), ("--check",)]:
            with self.subTest(flags=flags):
                result = run_sync(*args, *flags)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertIn("AGENTS.override.md takes precedence", result.stderr)
                self.assertNotIn("private sentinel", result.stdout + result.stderr)
                self.assertEqual(override.read_bytes(), original)
                if flags == ("--dry-run",):
                    self.assertFalse(manifest.exists())
                else:
                    self.assertNotIn(str(override), json.loads(manifest.read_bytes())["entries"])

        other = run_sync("--home", str(self.home), "--codex-home", str(codex), "--targets", "claude")
        self.assertEqual(other.returncode, 0, other.stderr)
        self.assertEqual(other.stderr, "")

    def test_codex_ignores_blank_and_current_overrides_and_leaves_links_alone(self) -> None:
        codex = self.home / ".codex"
        codex.mkdir()
        override = codex / "AGENTS.override.md"
        core = (HARNESSES_DIR / "core/AGENTS.md").read_bytes()
        args = ("--home", str(self.home), "--targets", "codex")
        for contents in [b"", b" \n\t", core + b"\ncustom rules\n"]:
            override.write_bytes(contents)
            result = run_sync(*args)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(result.stderr, "")
            self.assertEqual(override.read_bytes(), contents)

        override.write_bytes(b" " * 65536 + b"private sentinel")
        large = run_sync(*args, "--check")
        self.assertEqual(large.returncode, 0, large.stderr)
        self.assertIn("cannot verify AGENTS.override.md", large.stderr)
        self.assertNotIn("private sentinel", large.stdout + large.stderr)

        override.unlink()
        override.symlink_to(override)
        linked = run_sync(*args, "--check")
        self.assertEqual(linked.returncode, 0, linked.stderr)
        self.assertIn("cannot verify AGENTS.override.md", linked.stderr)
        self.assertTrue(override.is_symlink())

    def test_overlay_merges_markdown_models_json_and_reverts_cleanly(self) -> None:
        overlay = self.root / "private-overlay"
        (overlay / "overlays").mkdir(parents=True)
        (overlay / "claude").mkdir(parents=True)
        (overlay / "factory").mkdir(parents=True)
        (overlay / "opencode").mkdir(parents=True)
        (overlay / "openclaw").mkdir(parents=True)

        (overlay / "AGENTS.md").write_text(
            "## Private Overrides\n- Custom org policy.\n",
            encoding="utf-8",
        )
        (overlay / "models.toml").write_text(
            '[tiers.deep]\nopenai = "example/deep-openai"\nanthropic_alt = "example/deep-alt"\n'
            '[tiers.fast]\ngoogle = "example/fast-google"\n',
            encoding="utf-8",
        )
        (overlay / "overlays/gpt-6.x.md").write_text("- Extra private guardrail.\n", encoding="utf-8")
        (overlay / "overlays/team.md").write_text("Team overlay rules.\n", encoding="utf-8")
        (overlay / "claude/settings.json").write_text(
            '{"env": {"CUSTOM_FLAG": "1"}}\n',
            encoding="utf-8",
        )
        (overlay / "factory/mcp.json").write_text(
            '{"mcpServers": {"local": {"command": "echo"}}}\n',
            encoding="utf-8",
        )
        (overlay / "opencode/opencode.jsonc").write_text(
            '// local override\n{"share": "disabled"}\n',
            encoding="utf-8",
        )
        (overlay / "openclaw/SOUL.md").write_text("Private soul.\n", encoding="utf-8")

        applied = run_sync("--home", str(self.home), "--overlay", str(overlay))
        self.assertEqual(applied.returncode, 0, applied.stderr)

        override_md = (self.home / ".codex/AGENTS.override.md").read_text(encoding="utf-8")
        self.assertIn("Global Engineering", override_md)
        self.assertIn("GPT-6.x Execution Overlay", override_md)
        self.assertIn("Custom org policy.", override_md)

        merged_gpt = (self.home / ".codex/overlays/gpt-6.x.md").read_text(encoding="utf-8")
        self.assertIn("GPT-6.x Execution Overlay", merged_gpt)
        self.assertIn("Extra private guardrail.", merged_gpt)
        self.assertEqual(
            (self.home / ".codex/overlays/team.md").resolve(),
            (overlay / "overlays/team.md").resolve(),
        )

        claude_md = (self.home / ".claude/CLAUDE.md").read_text(encoding="utf-8")
        self.assertIn("Global Engineering", claude_md)
        self.assertIn("Custom org policy.", claude_md)
        for target, instructions in (("codex", override_md), ("claude", claude_md)):
            with self.subTest(target=target):
                self.assertEqual(instructions.splitlines().count(DIAGNOSTIC_CAPTURE_RULE), 1)
                self.assert_managed_worktree_guidance(instructions)
            for rule in ("task-runtime admit", "dependency copies", ".artifacts", "gwt root",
                         "--inventory-json", "48 hours", "gwtPathCoverage", "unreportedGwtLocks"):
                with self.subTest(rule=rule):
                    self.assertIn(rule, instructions, f"missing {rule}")
        claude_settings = json.loads((self.home / ".claude/settings.json").read_text(encoding="utf-8"))
        self.assertEqual(claude_settings["model"], "deep-alt")
        self.assertEqual(claude_settings["env"]["TOKENJUICE_STATS"], "off")
        self.assertEqual(claude_settings["env"]["CUSTOM_FLAG"], "1")

        factory_settings = json.loads((self.home / ".factory/settings.json").read_text(encoding="utf-8"))
        self.assertEqual(factory_settings["model"], "deep-openai")
        factory_mcp = json.loads((self.home / ".factory/mcp.json").read_text(encoding="utf-8"))
        self.assertIn("local", factory_mcp["mcpServers"])

        opencode_cfg = json.loads(
            (self.home / ".config/opencode/opencode.jsonc").read_text(encoding="utf-8")
        )
        self.assertEqual(opencode_cfg["plan_model"], "example/deep-openai")
        self.assertEqual(opencode_cfg["share"], "disabled")
        self.assertEqual(opencode_cfg["$schema"], "https://opencode.ai/config.json")

        omp_defaults = json.loads((self.home / ".omp/agent/defaults.json").read_text(encoding="utf-8"))
        self.assertEqual(omp_defaults["modelRoles"]["default"], "google-ai-ultra/fast-google")

        self.assertEqual(
            (self.home / ".openclaw/workspace/SOUL.md").read_bytes(),
            (overlay / "openclaw/SOUL.md").read_bytes(),
        )
        self.assertFalse((self.home / ".openclaw/workspace/SOUL.md").is_symlink())

        check_overlay = run_sync("--home", str(self.home), "--overlay", str(overlay), "--check")
        self.assertEqual(check_overlay.returncode, 0, check_overlay.stderr)

        reverted = run_sync("--home", str(self.home))
        self.assertEqual(reverted.returncode, 0, reverted.stderr)
        self.assertIn("AGENTS.override.md takes precedence", reverted.stderr)
        self.assertEqual((self.home / ".codex/AGENTS.override.md").read_text(encoding="utf-8"), override_md)
        self.assertTrue((self.home / ".claude/CLAUDE.md").is_symlink())
        self.assertTrue((self.home / ".factory/mcp.json").is_symlink())
        self.assertTrue((self.home / ".codex/overlays/gpt-6.x.md").is_symlink())

    def test_portable_harnesses_exclude_personal_overrides(self) -> None:
        forbidden = (
            "vincentkoc",
            "1Password",
            "codex-daybreak",
            "kitsune",
            "morluto/rea",
            "openclaw/openclaw",
            "feedbackSurveyState",
            "ideExtensionPromptedAt",
            "ideActivationNudgedForVersion",
        )
        for path in sorted(HARNESSES_DIR.rglob("*")):
            if not path.is_file():
                continue
            text = path.read_text(encoding="utf-8")
            for needle in forbidden:
                with self.subTest(file=str(path.relative_to(REPO_ROOT)), needle=needle):
                    self.assertNotIn(needle, text)
        self.assertFalse((HARNESSES_DIR / "overlays/kitsune.md").exists())
        self.assertFalse((HARNESSES_DIR / "omp/tt.ts").exists())

    def test_zero_inline_comments_in_new_scripts(self) -> None:
        for rel in ("bin/vstack-sync", "tests/vstack_sync_test.py"):
            path = REPO_ROOT / rel
            for idx, line in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1):
                stripped = line.lstrip()
                if idx == 1 and stripped.startswith("#!/"):
                    continue
                self.assertFalse(
                    stripped.startswith("#"),
                    f"unexpected comment line in {rel}:{idx}: {line}",
                )


if __name__ == "__main__":
    unittest.main()
