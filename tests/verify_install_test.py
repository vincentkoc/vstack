import json
import subprocess
from pathlib import Path
import tempfile
import unittest
import zipfile
from unittest.mock import patch

from scripts import verify_install


class VerifyInstallTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        (self.root / "releases").mkdir()
        self.manifest = self.root / "releases/skills.json"
        self.manifest.write_text(json.dumps({"skills": [{"name": "public-one"}]}))
        self.skill = self.root / "skills/public-one/SKILL.md"
        self.skill.parent.mkdir(parents=True)
        self.skill.write_bytes(b"published")

    def test_reference_archive_reads_the_requested_commit_without_checkout(self):
        revision = subprocess.check_output(
            ["git", "rev-parse", "HEAD"], cwd=Path(__file__).resolve().parents[1], text=True
        ).strip()
        with verify_install.reference_archive(revision) as archive:
            names = verify_install.public_skills(zipfile.Path(archive))
            self.assertTrue(names)
            self.assertNotIn("example-skill", names)
            self.assertNotIn("scripts/verify_install.py", archive.namelist())
        with self.assertRaisesRegex(ValueError, "unknown tag or branch"):
            verify_install.reference_archive("main~1")

    def test_explicit_selection_checks_all_agent_roots(self):
        def installer(args, *, env, cwd, check):
            if "--list" in args:
                return
            self.assertTrue(check)
            self.assertEqual(args[args.index("--skill") + 1:args.index("--agent")], ["public-one"])
            self.assertNotIn("*", args)
            self.assertEqual(Path(env["OPENCLAW_HOME"]), cwd)
            for root in (".agents/skills", ".claude/skills", ".openclaw/skills"):
                skill = cwd / root / "public-one"
                skill.mkdir(parents=True)
                (skill / "SKILL.md").write_bytes(b"published")

        with patch.object(verify_install.subprocess, "run", side_effect=installer):
            verify_install.verify(self.root, "fixture")

    def test_rejects_extra_missing_and_wrong_installed_skills(self):
        expected = verify_install.public_skills(self.root)
        for directory in verify_install.ROOTS:
            skill = self.root / directory / "public-one"
            skill.mkdir(parents=True)
            (skill / "SKILL.md").write_bytes(b"published")
        verify_install.check_installed(self.root, expected)
        extra = self.root / ".agents/skills/example-skill"
        extra.mkdir()
        with self.assertRaisesRegex(ValueError, "example-skill"):
            verify_install.check_installed(self.root, expected)
        extra.rmdir()
        missing = self.root / ".openclaw/skills/public-one"
        missing.rename(missing.with_name("wrong"))
        with self.assertRaisesRegex(ValueError, "missing .*public-one"):
            verify_install.check_installed(self.root, expected)
        (self.root / ".claude/skills/public-one/SKILL.md").write_bytes(b"old")
        with self.assertRaisesRegex(ValueError, "differs"):
            verify_install.check_installed(self.root, expected)

    def test_bad_manifests_stop_before_invoking_the_installer(self):
        for names in ([], ["*"], ["public-one", "public-one"]):
            self.manifest.write_text(json.dumps({"skills": [{"name": n} for n in names]}))
            with self.subTest(names=names), patch.object(verify_install.subprocess, "run") as run:
                with self.assertRaises(ValueError):
                    verify_install.verify(self.root, "fixture")
                run.assert_not_called()
