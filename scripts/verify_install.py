"""Exercise the public installer in a disposable home and check the installed skills."""

import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile


INSTALLER = "skills@1.13.0"
AGENTS = ("codex", "cursor", "claude-code", "openclaw", "github-copilot")
# Codex, Cursor and GitHub Copilot share the universal directory in this CLI.
ROOTS = (".agents/skills", ".claude/skills", ".openclaw/skills")


def public_skills(checkout: Path) -> dict[str, bytes]:
    manifest = json.loads((checkout / "releases/skills.json").read_text(encoding="utf-8"))
    result = {}
    for item in manifest["skills"]:
        name = item["name"]
        if not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", name) or name in result:
            raise ValueError(f"invalid or duplicate public skill name: {name!r}")
        result[name] = (checkout / "skills" / name / "SKILL.md").read_bytes()
    if not result:
        raise ValueError("empty public skill index")
    return result


def check_installed(home: Path, expected: dict[str, bytes]) -> None:
    for root in ROOTS:
        directory = home / root
        actual = {p.name for p in directory.iterdir()}
        if actual != expected.keys():
            missing = sorted(expected.keys() - actual)
            extra = sorted(actual - expected.keys())
            raise ValueError(f"{root}: missing {missing}, unexpected {extra}")
        for name, content in expected.items():
            if (directory / name / "SKILL.md").read_bytes() != content:
                raise ValueError(f"{root}/{name}/SKILL.md differs from the requested ref")
        print(f"Verified {len(expected)} public skills in {root}")


def verify(checkout: Path, source: str) -> None:
    expected = public_skills(checkout)
    with tempfile.TemporaryDirectory(prefix="verify-skills-") as temp:
        home = Path(temp).resolve()
        env = dict(
            os.environ,
            HOME=str(home),
            CODEX_HOME=str(home / ".codex"),
            CLAUDE_CONFIG_DIR=str(home / ".claude"),
            OPENCLAW_HOME=str(home),
            CURSOR_SKILLS_DIR=str(home / ".cursor/skills"),
            DISABLE_TELEMETRY="1",
        )
        env.pop("INSTALL_INTERNAL_SKILLS", None)
        add = ["npx", "-y", INSTALLER, "add", source]
        subprocess.run(
            [*add, "--skill", *expected, "--agent", *AGENTS, "--global", "--yes"],
            env=env, cwd=home, check=True,
        )
        check_installed(home, expected)
        subprocess.run([*add, "--list"], env=env, cwd=home, check=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("checkout", type=Path)
    parser.add_argument("source", help="Public repository URL at the same ref, or an absolute fixture path")
    args = parser.parse_args()
    verify(args.checkout, args.source)
