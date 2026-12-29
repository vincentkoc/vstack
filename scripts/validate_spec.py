#!/usr/bin/env python3
"""Validate local skills against core AgentSkills specification rules.

Checks are based on:
- https://agentskills.io/specification
- https://agentskills.io/what-are-skills
"""

from __future__ import annotations

import argparse
import re
import shutil
import subprocess
import sys
import tempfile
import tomllib
from pathlib import Path
from typing import Dict, List, Sequence, Tuple

ROOT_DIR = Path(__file__).resolve().parents[1]
LOCAL_SKILL_ROOTS = [ROOT_DIR / "skills", ROOT_DIR / "private-skills"]
SECTION_ROOTS = ("references", "scripts", "assets")
PUBLIC_SKILLS_ROOT = ROOT_DIR / "skills"
PUBLIC_SKILL_LICENSE = "MIT"
PUBLIC_SKILL_SOURCE = "https://github.com/vincentkoc/vstack"
REPO_LICENSE_FILE = ROOT_DIR / "LICENSE"
AGENTS_DOC_FILE = ROOT_DIR / "AGENTS.md"
PUBLIC_OPENAI_YAML_FILE = Path("agents/openai.yaml")
PUBLIC_OPENAI_REQUIRED_INTERFACE_FIELDS = (
    "display_name",
    "short_description",
    "default_prompt",
    "icon_small",
    "icon_large",
)

NAME_RE = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
TOP_KEY_RE = re.compile(r"^([A-Za-z0-9_-]+):\s*(.*)$")
METADATA_KEY_RE = re.compile(r"^\s{2,}([A-Za-z0-9_.-]+):\s*(.*)$")
MD_LINK_RE = re.compile(r"\[[^\]]+\]\(([^)\s]+)\)")
PATH_RE = re.compile(r"(?<![\w./-])(?:\./)*((?:references|scripts|assets)/[A-Za-z0-9._/-]+)")
HARDCODED_MODEL_ID_RE = re.compile(
    r"\b(?:gpt-[56]\.[0-9A-Za-z._-]*|"
    r"claude-(?!style\b|cli\b|code\b|plugin\b|desktop\b|md\b|workflows?\b)"
    r"[a-z0-9][a-z0-9._-]*)\b",
    re.IGNORECASE,
)
BARE_MODEL_TIER_RE = re.compile(r"\b(?:haiku|sonnet|opus|fable)\b", re.IGNORECASE)
MODEL_FIELD_BARE_TIER_RE = re.compile(
    r"\bmodel\s*[:=]\s*['\"]?(?:haiku|sonnet|opus|fable)\b",
    re.IGNORECASE,
)
BACKTICK_BARE_TIER_RE = re.compile(r"`(?:haiku|sonnet|opus|fable)`", re.IGNORECASE)


def strip_quotes(value: str) -> str:
    value = value.strip()
    if len(value) >= 2 and value[0] == value[-1] and value[0] in {"'", '"'}:
        return value[1:-1]
    return value


def find_local_skill_dirs() -> List[Path]:
    skill_dirs: List[Path] = []
    for root in LOCAL_SKILL_ROOTS:
        if not root.is_dir():
            continue
        for child in sorted(root.iterdir()):
            if child.is_dir() and (child / "SKILL.md").is_file():
                skill_dirs.append(child)
    return skill_dirs


def validate_private_tracking(errors: List[str]) -> None:
    result = subprocess.run(
        ["git", "ls-files", "private-skills"],
        cwd=ROOT_DIR,
        capture_output=True,
        text=True,
        check=False,
    )
    if result.returncode != 0:
        errors.append("cannot inspect tracked private-skills files")
        return
    tracked = [path for path in result.stdout.splitlines() if path != "private-skills/.gitkeep"]
    if tracked:
        errors.append(
            "private-skills is local-only in this public repo; tracked files: "
            + ", ".join(tracked)
        )


def read_utf8(path: Path, errors: List[str]) -> str | None:
    try:
        return path.read_text(encoding="utf-8")
    except UnicodeDecodeError as exc:
        errors.append(f"{path}: invalid UTF-8 at byte {exc.start}")
    except OSError as exc:
        errors.append(f"{path}: cannot read file: {exc.strerror}")
    return None


def parse_frontmatter(
    text: str, skill_file: Path
) -> Tuple[Dict[str, object], str, List[str], List[str]]:
    errors: List[str] = []
    warnings: List[str] = []
    lines = text.splitlines()

    if not lines or lines[0].strip() != "---":
        return {}, "", [f"{skill_file}:1 missing YAML frontmatter start ('---')"], warnings

    front_end = None
    for idx, line in enumerate(lines[1:], start=2):
        if line.strip() == "---":
            front_end = idx
            break
    if front_end is None:
        return {}, "", [f"{skill_file}: missing YAML frontmatter end ('---')"], warnings

    front_lines = lines[1 : front_end - 1]
    body = "\n".join(lines[front_end:])
    data: Dict[str, object] = {}
    current_block = ""

    for line_no, raw_line in enumerate(front_lines, start=2):
        line = raw_line.rstrip("\n")
        if not line.strip() or line.lstrip().startswith("#"):
            continue

        top_match = TOP_KEY_RE.match(line)
        if top_match:
            key = top_match.group(1)
            raw_value = top_match.group(2)
            if key in data:
                errors.append(f"{skill_file}:{line_no} duplicate frontmatter key '{key}'")
                current_block = ""
                continue
            if key == "metadata":
                current_block = "metadata"
                if raw_value.strip() == "":
                    data["metadata"] = {}
                else:
                    errors.append(
                        f"{skill_file}:{line_no} metadata must be a key-value map (indented entries)"
                    )
                    data["metadata"] = {}
                continue

            current_block = ""
            if key == "disable-model-invocation":
                stripped = raw_value.strip()
                if stripped == "true":
                    data[key] = True
                elif stripped == "false":
                    data[key] = False
                else:
                    data[key] = stripped
            else:
                data[key] = strip_quotes(raw_value)
            continue

        if current_block == "metadata":
            meta_match = METADATA_KEY_RE.match(line)
            if not meta_match:
                errors.append(
                    f"{skill_file}:{line_no} invalid metadata entry; expected '  key: value'"
                )
                continue
            meta = data.setdefault("metadata", {})
            if not isinstance(meta, dict):
                errors.append(f"{skill_file}:{line_no} metadata must be a map")
                continue
            meta_key = meta_match.group(1)
            if meta_key in meta:
                errors.append(f"{skill_file}:{line_no} duplicate metadata key '{meta_key}'")
                continue
            meta_val = strip_quotes(meta_match.group(2))
            meta[meta_key] = meta_val
            continue

        errors.append(f"{skill_file}:{line_no} invalid frontmatter line: {line}")

    return data, body, errors, warnings


def validate_name(
    skill_dir: Path, skill_file: Path, front: Dict[str, object], errors: List[str]
) -> None:
    name = str(front.get("name", "")).strip()
    if not name:
        errors.append(f"{skill_file}: missing required frontmatter field 'name'")
        return
    if len(name) > 64:
        errors.append(f"{skill_file}: name must be <= 64 characters")
    if not NAME_RE.fullmatch(name):
        errors.append(
            f"{skill_file}: name must use lowercase letters, numbers, and single hyphens only"
        )
    if name != skill_dir.name:
        errors.append(
            f"{skill_file}: name '{name}' must match parent directory '{skill_dir.name}'"
        )


def validate_description(skill_file: Path, front: Dict[str, object], errors: List[str]) -> None:
    description = str(front.get("description", "")).strip()
    if not description:
        errors.append(f"{skill_file}: missing required frontmatter field 'description'")
        return
    if len(description) > 1024:
        errors.append(f"{skill_file}: description must be <= 1024 characters")


def validate_disable_model_invocation(
    skill_file: Path, front: Dict[str, object], errors: List[str]
) -> None:
    if "disable-model-invocation" not in front:
        errors.append(
            f"{skill_file}: missing required frontmatter field 'disable-model-invocation' "
            "(expected unquoted boolean true or false)"
        )
        return
    value = front.get("disable-model-invocation")
    if not isinstance(value, bool):
        errors.append(
            f"{skill_file}: 'disable-model-invocation' must be an unquoted boolean "
            f"(true or false), got {value!r}"
        )


def _frontmatter_end_index(lines: Sequence[str]) -> int:
    if not lines or lines[0].strip() != "---":
        return 0
    for idx, line in enumerate(lines[1:], start=1):
        if line.strip() == "---":
            return idx
    return 0


def validate_no_hardcoded_models(skill_dir: Path, errors: List[str]) -> None:
    candidates: List[Tuple[Path, bool]] = [(skill_dir / "SKILL.md", True)]
    agents_dir = skill_dir / "agents"
    if agents_dir.is_dir():
        candidates.extend((path, True) for path in sorted(agents_dir.glob("*.md")))
    refs_dir = skill_dir / "references"
    if refs_dir.is_dir():
        candidates.extend((path, False) for path in sorted(refs_dir.glob("*.md")))

    for md_path, check_frontmatter_tiers in candidates:
        if not md_path.is_file():
            continue
        lines = md_path.read_text(encoding="utf-8", errors="replace").splitlines()
        fm_end = _frontmatter_end_index(lines) if check_frontmatter_tiers else 0
        for line_no, line in enumerate(lines, start=1):
            seen: set[str] = set()
            for match in HARDCODED_MODEL_ID_RE.finditer(line):
                token = match.group(0)
                if token.lower() not in seen:
                    seen.add(token.lower())
                    errors.append(
                        f"{md_path}:{line_no} hardcoded model ID '{token}' is disallowed; "
                        "use semantic tiers (light/fast/deep) or a placeholder"
                    )
            in_frontmatter = check_frontmatter_tiers and 1 < line_no <= fm_end
            tier_matches: List[str] = []
            if in_frontmatter:
                tier_matches.extend(m.group(0) for m in BARE_MODEL_TIER_RE.finditer(line))
            else:
                tier_matches.extend(m.group(0) for m in MODEL_FIELD_BARE_TIER_RE.finditer(line))
                tier_matches.extend(
                    m.group(0).strip("`") for m in BACKTICK_BARE_TIER_RE.finditer(line)
                )
            for token in tier_matches:
                if token.lower() not in seen:
                    seen.add(token.lower())
                    errors.append(
                        f"{md_path}:{line_no} bare model name '{token}' is disallowed; "
                        "use semantic tiers (light/fast/deep) instead"
                    )


def validate_optional_frontmatter(
    skill_file: Path, front: Dict[str, object], errors: List[str], warnings: List[str]
) -> None:
    compatibility = str(front.get("compatibility", "")).strip()
    if "compatibility" in front:
        if not compatibility:
            errors.append(f"{skill_file}: compatibility must be non-empty when provided")
        elif len(compatibility) > 500:
            errors.append(f"{skill_file}: compatibility must be <= 500 characters")

    if "metadata" in front:
        metadata = front["metadata"]
        if not isinstance(metadata, dict):
            errors.append(f"{skill_file}: metadata must be a key-value map")
        else:
            for key, value in metadata.items():
                key_s = str(key).strip()
                val_s = str(value).strip()
                if not key_s:
                    errors.append(f"{skill_file}: metadata keys must be non-empty strings")
                if val_s == "":
                    errors.append(f"{skill_file}: metadata['{key_s}'] must be non-empty")

    if "allowed-tools" in front:
        allowed_tools = str(front.get("allowed-tools", "")).strip()
        if not allowed_tools:
            errors.append(f"{skill_file}: allowed-tools must be non-empty when provided")
        if "," in allowed_tools:
            warnings.append(
                f"{skill_file}: allowed-tools should be space-delimited (commas are discouraged)"
            )


def is_internal_skill(front: Dict[str, object]) -> bool:
    metadata = front.get("metadata")
    if not isinstance(metadata, dict):
        return False
    internal = str(metadata.get("internal", "")).strip().lower()
    return internal in {"1", "true", "yes", "y", "on"}


def is_public_skill(skill_dir: Path, front: Dict[str, object]) -> bool:
    return skill_dir.parent == PUBLIC_SKILLS_ROOT and not is_internal_skill(front)


def validate_repo_license(errors: List[str]) -> None:
    if not REPO_LICENSE_FILE.is_file():
        errors.append(
            f"{REPO_LICENSE_FILE}: missing repository license file (expected MIT text)"
        )
        return

    text = REPO_LICENSE_FILE.read_text(encoding="utf-8", errors="replace")
    if "MIT License" not in text:
        errors.append(f"{REPO_LICENSE_FILE}: does not look like MIT license text")
    if "Permission is hereby granted, free of charge" not in text:
        errors.append(f"{REPO_LICENSE_FILE}: expected MIT permission grant is missing")


def validate_public_skill_policy(
    skill_dir: Path, skill_file: Path, front: Dict[str, object], errors: List[str]
) -> None:
    if not is_public_skill(skill_dir, front):
        return

    license_value = str(front.get("license", "")).strip()
    if license_value != PUBLIC_SKILL_LICENSE:
        errors.append(
            f"{skill_file}: public skill must set license: {PUBLIC_SKILL_LICENSE}"
        )

    metadata = front.get("metadata")
    if not isinstance(metadata, dict):
        errors.append(
            f"{skill_file}: public skill must define metadata.source: {PUBLIC_SKILL_SOURCE}"
        )
        return

    source_value = str(metadata.get("source", "")).strip()
    if source_value != PUBLIC_SKILL_SOURCE:
        errors.append(
            f"{skill_file}: public skill metadata.source must be {PUBLIC_SKILL_SOURCE}"
        )


def parse_scalar(value: str) -> object:
    value = value.strip()
    if len(value) >= 2 and value[0] == value[-1] and value[0] in {"\"", "'"}:
        return strip_quotes(value)
    if value.lower() == "true":
        return True
    if value.lower() == "false":
        return False
    return value


def parse_simple_yaml_mapping(payload: str, context: str, errors: List[str]) -> Dict[str, object]:
    data: Dict[str, object] = {}
    stack: list[tuple[int, Dict[str, object]]] = [(0, data)]

    for line_no, raw_line in enumerate(payload.splitlines(), start=1):
        line = raw_line.rstrip()
        if not line.strip() or line.lstrip().startswith("#"):
            continue

        indent = len(line) - len(line.lstrip(" "))
        if indent % 2 != 0:
            errors.append(f"{context}: unsupported indentation level: {line}")
            continue

        while indent < stack[-1][0]:
            stack.pop()

        if indent != stack[-1][0]:
            errors.append(f"{context}: unsupported indentation level: {line}")
            continue

        target = stack[-1][1]
        if ":" not in line:
            errors.append(f"{context}: invalid line (expected key: value): {line}")
            continue

        key, value = line.strip().split(":", 1)
        key = strip_quotes(key)
        value = value.strip()
        if not key:
            errors.append(f"{context}: empty key in line: {line}")
            continue

        if key in target:
            errors.append(f"{context}:{line_no} duplicate mapping key '{key}'")
            continue
        if value == "":
            new_map: Dict[str, object] = {}
            target[key] = new_map
            stack.append((indent + 2, new_map))
        else:
            target[key] = parse_scalar(value)

    return data


def parse_openai_defaults_from_agents(errors: List[str]) -> Dict[str, str]:
    if not AGENTS_DOC_FILE.is_file():
        errors.append(f"{AGENTS_DOC_FILE}: missing AGENTS.md for openai defaults")
        return {}

    text = AGENTS_DOC_FILE.read_text(encoding="utf-8", errors="replace")
    section_match = re.search(
        r"^## OpenAI Metadata Defaults\s*$([\s\S]*?)(?=^##\s+|\Z)",
        text,
        flags=re.MULTILINE,
    )
    if not section_match:
        errors.append(
            f"{AGENTS_DOC_FILE}: missing '## OpenAI Metadata Defaults' section"
        )
        return {}

    section_text = section_match.group(1)
    block_match = re.search(r"```yaml\s*([\s\S]*?)\s*```", section_text)
    if not block_match:
        errors.append(
            f"{AGENTS_DOC_FILE}: OpenAI defaults section must include a ```yaml fenced block"
        )
        return {}

    defaults_payload = parse_simple_yaml_mapping(
        block_match.group(1), f"{AGENTS_DOC_FILE} openai defaults", errors
    )
    openai_defaults = defaults_payload.get("openai_yaml_defaults")
    if not isinstance(openai_defaults, dict):
        errors.append(
            f"{AGENTS_DOC_FILE}: defaults block must define openai_yaml_defaults mapping"
        )
        return {}

    interface_defaults = openai_defaults.get("interface")
    if not isinstance(interface_defaults, dict):
        errors.append(
            f"{AGENTS_DOC_FILE}: openai_yaml_defaults must include interface mapping"
        )
        return {}

    parsed_defaults: Dict[str, str] = {}
    for key, value in interface_defaults.items():
        key_s = str(key).strip()
        value_s = str(value).strip()
        if not key_s:
            errors.append(f"{AGENTS_DOC_FILE}: empty interface default key")
            continue
        if not value_s:
            errors.append(
                f"{AGENTS_DOC_FILE}: openai interface default '{key_s}' must be non-empty"
            )
            continue
        parsed_defaults[key_s] = value_s

    for required_key in ("icon_small", "icon_large"):
        if required_key not in parsed_defaults:
            errors.append(
                f"{AGENTS_DOC_FILE}: openai interface default '{required_key}' is required"
            )

    return parsed_defaults


def validate_openai_icon_path(
    skill_dir: Path, openai_path: Path, field_name: str, value: str, errors: List[str]
) -> None:
    if value.startswith(("http://", "https://", "data:")):
        return

    target = (skill_dir / value).resolve()
    if not target.exists():
        errors.append(
            f"{openai_path}: interface.{field_name} path not found from skill root: '{value}'"
        )


def validate_public_skill_openai_metadata(
    skill_dir: Path,
    skill_file: Path,
    front: Dict[str, object],
    openai_defaults: Dict[str, str],
    errors: List[str],
    warnings: List[str],
) -> None:
    if not is_public_skill(skill_dir, front):
        return

    openai_path = skill_dir / PUBLIC_OPENAI_YAML_FILE
    if not openai_path.is_file():
        errors.append(
            f"{skill_file}: public skill must include {PUBLIC_OPENAI_YAML_FILE.as_posix()}"
        )
        return

    payload = read_utf8(openai_path, errors)
    if payload is None:
        return
    openai_data = parse_simple_yaml_mapping(payload, str(openai_path), errors)
    if not openai_data:
        return

    interface = openai_data.get("interface")
    if not isinstance(interface, dict):
        # Backward compatibility for legacy top-level fields.
        legacy_fields = {
            key: openai_data.get(key)
            for key in PUBLIC_OPENAI_REQUIRED_INTERFACE_FIELDS
            if key in openai_data
        }
        if legacy_fields:
            warnings.append(
                f"{openai_path}: legacy top-level interface fields detected; nest them under 'interface'"
            )
            interface = legacy_fields
        else:
            errors.append(f"{openai_path}: missing required top-level mapping 'interface'")
            return

    for field in PUBLIC_OPENAI_REQUIRED_INTERFACE_FIELDS:
        value = str(interface.get(field, "")).strip()
        if not value:
            errors.append(f"{openai_path}: interface.{field} is required for public skills")

    for key, expected_value in openai_defaults.items():
        actual_value = str(interface.get(key, "")).strip()
        if actual_value != expected_value:
            errors.append(
                f"{openai_path}: interface.{key} must match AGENTS.md default '{expected_value}'"
            )

    for icon_field in ("icon_small", "icon_large"):
        value = str(interface.get(icon_field, "")).strip()
        if value:
            validate_openai_icon_path(skill_dir, openai_path, icon_field, value, errors)

    policy = openai_data.get("policy")
    if policy is not None:
        if not isinstance(policy, dict):
            errors.append(f"{openai_path}: policy must be a mapping when provided")
        elif "allow_implicit_invocation" in policy and not isinstance(
            policy.get("allow_implicit_invocation"), bool
        ):
            errors.append(f"{openai_path}: policy.allow_implicit_invocation must be boolean")


def normalize_ref(raw_ref: str) -> str:
    ref = raw_ref.strip().strip("`'\"")
    while ref.startswith("./"):
        ref = ref[2:]
    ref = ref.split("#", 1)[0]
    ref = ref.split("?", 1)[0]
    ref = re.sub(r"[),.;:]+$", "", ref)
    return ref


def extract_relative_refs(body: str) -> List[str]:
    refs: set[str] = set()
    for match in MD_LINK_RE.finditer(body):
        target = normalize_ref(match.group(1))
        if target.startswith(("http://", "https://", "mailto:", "/")):
            continue
        if target.startswith(SECTION_ROOTS):
            refs.add(target)

    for match in PATH_RE.finditer(body):
        refs.add(normalize_ref(match.group(1)))

    return sorted(refs)


def validate_refs(
    skill_dir: Path, skill_file: Path, body: str, errors: List[str], warnings: List[str]
) -> None:
    for ref in extract_relative_refs(body):
        if ".." in Path(ref).parts:
            errors.append(f"{skill_file}: disallowed upward path in reference '{ref}'")
            continue

        parts = Path(ref).parts
        if len(parts) > 2:
            warnings.append(
                f"{skill_file}: '{ref}' is too deep; keep references one level from SKILL.md"
            )

        target = skill_dir / ref
        if not target.exists():
            warnings.append(f"{skill_file}: referenced path does not exist: '{ref}'")


def validate_body(skill_file: Path, body: str, errors: List[str], warnings: List[str]) -> None:
    if not body.strip():
        errors.append(f"{skill_file}: markdown body is empty")
        return

    lines = body.splitlines()
    if len(lines) > 500:
        warnings.append(f"{skill_file}: SKILL.md body has {len(lines)} lines (recommended < 500)")


def has_state_chart(text: str) -> bool:
    blocks = re.findall(r"^```mermaid[^\n]*\n(.*?)^```[ \t]*$", text, re.MULTILINE | re.DOTALL)
    return any(re.match(r"\s*stateDiagram-v2\b", block) and "-->" in block for block in blocks)


def validate_workflow(
    skill_dir: Path, skill_file: Path, front: Dict[str, object], body: str, errors: List[str]
) -> None:
    if not is_public_skill(skill_dir, front):
        return
    metadata = front.get("metadata", {})
    exemption = str(metadata.get("workflow-exemption", "")).strip() if isinstance(metadata, dict) else ""
    flow = re.search(r"^## Flow\s*$([\s\S]*?)(?=^##\s+|\Z)", body, re.MULTILINE)
    if exemption:
        if flow:
            errors.append(f"{skill_file}: choose a Flow chart or workflow-exemption, not both")
        return
    if flow:
        section = flow.group(1)
        if has_state_chart(section):
            return
        for match in MD_LINK_RE.finditer(section):
            ref = normalize_ref(match.group(1))
            if not ref.startswith("references/") or Path(ref).suffix != ".md":
                continue
            target = (skill_dir / ref).resolve()
            if ".." in Path(ref).parts or not target.is_relative_to(skill_dir.resolve()):
                errors.append(f"{skill_file}: workflow reference leaves skill directory: '{ref}'")
                continue
            if target.is_file():
                chart = read_utf8(target, errors)
                if chart is not None and has_state_chart(chart):
                    return
    errors.append(
        f"{skill_file}: public skill needs a ## Flow stateDiagram-v2 chart, a direct link "
        "to one under references/, or metadata.workflow-exemption explaining why a chart adds no value"
    )


def _strip_skills_ref_extension_frontmatter(text: str) -> str:
    lines = text.splitlines(keepends=True)
    if not lines or lines[0].strip() != "---":
        return text
    front_end = None
    for idx, line in enumerate(lines[1:], start=1):
        if line.strip() == "---":
            front_end = idx
            break
    if front_end is None:
        return text
    kept = [lines[0]]
    for line in lines[1:front_end]:
        match = TOP_KEY_RE.match(line.rstrip("\r\n"))
        if (
            match
            and match.group(1) == "disable-model-invocation"
            and match.group(2).strip() in {"true", "false"}
        ):
            continue
        kept.append(line)
    kept.extend(lines[front_end:])
    return "".join(kept)


def run_skills_ref_validator(skill_dirs: Sequence[Path]) -> Tuple[List[str], List[str]]:
    errors: List[str] = []
    warnings: List[str] = []

    if shutil.which("skills-ref") is None:
        warnings.append("skills-ref not found in PATH; skipping external validator")
        return errors, warnings

    with tempfile.TemporaryDirectory(prefix="skills-ref-stage-") as stage_root:
        stage_base = Path(stage_root)
        for index, skill_dir in enumerate(skill_dirs):
            skill_file = skill_dir / "SKILL.md"
            staged_dir = stage_base / str(index) / skill_dir.name
            staged_dir.mkdir(parents=True, exist_ok=True)
            if skill_file.is_file():
                text = read_utf8(skill_file, errors)
                if text is None:
                    continue
                staged_text = _strip_skills_ref_extension_frontmatter(text)
                (staged_dir / "SKILL.md").write_text(staged_text, encoding="utf-8")
            proc = subprocess.run(
                ["skills-ref", "validate", str(staged_dir)],
                capture_output=True,
                text=True,
                check=False,
            )
            if proc.returncode != 0:
                err = proc.stderr.strip() or proc.stdout.strip() or "unknown error"
                err = err.replace(str(staged_dir), str(skill_dir))
                errors.append(f"{skill_dir}: skills-ref validate failed: {err}")
    return errors, warnings


def validate_ambient_parity(root: Path, errors: List[str]) -> None:
    config_path = root / "models.toml"
    try:
        with config_path.open("rb") as handle:
            config = tomllib.load(handle)
    except (OSError, UnicodeDecodeError, tomllib.TOMLDecodeError) as exc:
        errors.append(f"{config_path}: cannot read ambient allowlist: {exc}")
        return

    ambient = config.get("ambient")
    allowed = ambient.get("allowed_skills") if isinstance(ambient, dict) else None
    if not isinstance(allowed, list) or any(
        not isinstance(name, str) or not NAME_RE.fullmatch(name) for name in allowed
    ):
        errors.append(f"{config_path}: ambient.allowed_skills must be a list of skill names")
        return
    if len(allowed) != len(set(allowed)):
        errors.append(f"{config_path}: ambient.allowed_skills contains duplicate names")

    skills_root = root / "skills"
    skill_dirs = sorted(
        path for path in skills_root.iterdir()
        if path.is_dir() and (path / "SKILL.md").is_file()
    ) if skills_root.is_dir() else []
    known = {path.name for path in skill_dirs}
    unknown = set(allowed) - known
    if unknown:
        errors.append(f"{config_path}: unknown ambient skills: {', '.join(sorted(unknown))}")

    for skill_dir in skill_dirs:
        expected = skill_dir.name in allowed
        skill_file = skill_dir / "SKILL.md"
        text = read_utf8(skill_file, errors)
        if text is None:
            continue
        front, _body, parse_errors, _warnings = parse_frontmatter(text, skill_file)
        errors.extend(parse_errors)
        disabled = front.get("disable-model-invocation")
        if not isinstance(disabled, bool) or disabled != (not expected):
            errors.append(
                f"{skill_file}: disable-model-invocation must be {str(not expected).lower()} "
                "to match models.toml ambient.allowed_skills"
            )

        openai_path = skill_dir / PUBLIC_OPENAI_YAML_FILE
        if not openai_path.is_file():
            errors.append(f"{openai_path}: missing ambient invocation policy")
            continue
        payload = read_utf8(openai_path, errors)
        if payload is None:
            continue
        data = parse_simple_yaml_mapping(payload, str(openai_path), errors)
        policy = data.get("policy")
        implicit = policy.get("allow_implicit_invocation") if isinstance(policy, dict) else None
        if not isinstance(implicit, bool) or implicit != expected:
            errors.append(
                f"{openai_path}: policy.allow_implicit_invocation must be "
                f"{str(expected).lower()} to match models.toml ambient.allowed_skills"
            )


def skill_directory(value: str) -> Path:
    path = Path(value)
    directory = path.parent if path.name == "SKILL.md" else path
    if not value or not (directory / "SKILL.md").is_file():
        raise argparse.ArgumentTypeError(f"{value!r}: expected a skill directory or SKILL.md")
    # Keep repository policy on a local entry even if it links outside the catalog.
    if directory.is_symlink():
        parent = directory.parent.resolve()
        if parent in LOCAL_SKILL_ROOTS:
            return parent / directory.name
    return directory.resolve()


def main() -> int:
    parser = argparse.ArgumentParser(description="Validate skill specifications.")
    parser.add_argument(
        "paths", nargs="*", type=skill_directory, metavar="PATH",
        help="Skill directories or SKILL.md files (default: all local skills)",
    )
    paths = parser.parse_args().paths
    # Multiple installations can point at the same immutable snapshot.
    skill_dirs = list(dict.fromkeys(paths)) if paths else find_local_skill_dirs()
    check_repo = not paths or any(path.parent in LOCAL_SKILL_ROOTS for path in skill_dirs)
    errors: List[str] = []
    if check_repo:
        validate_ambient_parity(ROOT_DIR, errors)
    if not skill_dirs:
        for error in errors:
            print(f"[FAIL] {error}")
        print("[WARN] No local SKILL.md entries found under skills/ or private-skills/")
        return 1 if errors else 0

    warnings: List[str] = []
    validated = 0
    openai_defaults: Dict[str, str] = {}
    if check_repo:
        validate_private_tracking(errors)
        validate_repo_license(errors)
        openai_defaults = parse_openai_defaults_from_agents(errors)

    for skill_dir in skill_dirs:
        skill_file = skill_dir / "SKILL.md"
        text = read_utf8(skill_file, errors)
        if text is None:
            continue
        front, body, parse_errors, parse_warnings = parse_frontmatter(text, skill_file)
        errors.extend(parse_errors)
        warnings.extend(parse_warnings)
        if parse_errors:
            continue

        validate_name(skill_dir, skill_file, front, errors)
        validate_description(skill_file, front, errors)
        validate_disable_model_invocation(skill_file, front, errors)
        validate_no_hardcoded_models(skill_dir, errors)
        validate_optional_frontmatter(skill_file, front, errors, warnings)
        validate_public_skill_policy(skill_dir, skill_file, front, errors)
        validate_public_skill_openai_metadata(
            skill_dir, skill_file, front, openai_defaults, errors, warnings
        )
        validate_body(skill_file, body, errors, warnings)
        validate_refs(skill_dir, skill_file, body, errors, warnings)
        validate_workflow(skill_dir, skill_file, front, body, errors)
        validated += 1

    skills_ref_errors, skills_ref_warnings = run_skills_ref_validator(skill_dirs)
    errors.extend(skills_ref_errors)
    errors = list(dict.fromkeys(errors))
    warnings.extend(skills_ref_warnings)

    for warning in warnings:
        print(f"[WARN] {warning}")
    for error in errors:
        print(f"[FAIL] {error}")

    if errors:
        print(
            f"AgentSkills spec validation failed with {len(errors)} issue(s) "
            f"across {len(skill_dirs)} skill(s)."
        )
        return 1

    print(
        f"AgentSkills spec validation passed. Checked {validated} local skill(s); "
        f"{len(warnings)} warning(s)."
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
