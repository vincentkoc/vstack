<div align="center">

  ![vstack banner](.assets/banner.jpg)

# vstack

[![CI](https://img.shields.io/github/actions/workflow/status/vincentkoc/vstack/validate.yml?event=pull_request&label=CI)](https://github.com/vincentkoc/vstack/actions/workflows/validate.yml)
[![Release](https://img.shields.io/github/actions/workflow/status/vincentkoc/vstack/release.yml?label=Release)](https://github.com/vincentkoc/vstack/actions/workflows/release.yml)
[![Verify installs](https://img.shields.io/github/actions/workflow/status/vincentkoc/vstack/verify-install.yml?label=Install%20verify)](https://github.com/vincentkoc/vstack/actions/workflows/verify-install.yml)
[![CodeQL](https://img.shields.io/github/actions/workflow/status/vincentkoc/vstack/codeql.yml?branch=main&label=CodeQL)](https://github.com/vincentkoc/vstack/actions/workflows/codeql.yml)
[![License](https://img.shields.io/github/license/vincentkoc/vstack?label=License)](LICENSE)
[![Latest tag](https://img.shields.io/github/v/tag/vincentkoc/vstack?label=Release)](https://github.com/vincentkoc/vstack/tags)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md)

</div>

We are moving from "prompt as text" to **skill as runtime module**. Each skill acts like a lightweight, containerized application for AI work: a stable interface, opinionated workflow, and bundled resources that can be installed, versioned, tested, and reused across projects.

## How this repo works

Portable AI engineering stack for Codex, Claude Code, Cursor, OpenClaw, and OMP: semantic model tiers (`models.toml`), ambient/foreground/background skill families (`tune-*`, `garden-*`, `drain-*`, `do-*`), direct commands (`/vbench`, `/vreview`, `/vno-comments`, `/vunslop`, `/vship`), SQLite `/vgoal` queue (`bin/vgoal`), and multi-harness sync (`bin/vstack-sync`). `vstack` is the dotfiles mindset applied to AI execution: instead of one-off prompts, this repo stores reusable skill units that bundle:

- prompt logic (`SKILL.md` / `AGENT.md` / `AGENTS.md`)
- references and knowledge assets
- scripts for deterministic execution
- repeatable validation + publishing workflows
- support external skills through submodules
- git managed personal registry and github action hooks

## Configuration ownership

Keep each configuration with the component that installs and validates it:

| Configuration | Owner |
|---|---|
| Reusable skills, references, and bundled helpers | This repository |
| Personal global agent instructions | [dotfiles `.codex/AGENTS.md`](https://github.com/vincentkoc/dotfiles/blob/master/.codex/AGENTS.md) |
| Repository-specific `AGENTS.md` instructions | The repository they govern |
| MCP registrations, machine-local settings, and credential injection | The platform's dotfiles/bootstrap installer |

`make sync` selects agent targets such as `codex` and `cursor`. It installs
skills and the supported slash-command prompts; it does not render repository
instructions or MCP configuration. Use the platform installer to reconcile a
machine's MCP setup, and keep credentials out of skill packages. This avoids a
second configuration generator competing with those owners.

## Public skills

All 37 public local skills (excluding internal `example-skill`), grouped by family. Skills marked *(ambient)* are in the `[ambient].allowed_skills` allowlist in `models.toml`.

### Core `/v*` commands (7)

| Skill | What it does | Install |
|---|---|---|
| `vstack` | Route each task to one execution mode, skill family or utility command, and worker contract. | `npx skills add vincentkoc/vstack --skill vstack -y` |
| `vbench` | Build a frozen real-workload benchmark harness and vet performance claims against seven failure checks. | `npx skills add vincentkoc/vstack --skill vbench -y` |
| `vdone` | Close out a work session cleanly alongside `/vbench`, `/vreview`, `/vno-comments`, `/vunslop`, and `/vship`. | `npx skills add vincentkoc/vstack --skill vdone -y` |
| `vno-comments` | Strip unnecessary comments from code and replace warning narration with structural enforcement. | `npx skills add vincentkoc/vstack --skill vno-comments -y` |
| `vreview` | Perform a read-only adversarial review of a diff or design to expose broken invariants and weak fixes. | `npx skills add vincentkoc/vstack --skill vreview -y` |
| `vship` | Ship small, focused PRs with exact-HEAD proof, clean `ghx` publishing, squash merge, and branch cleanup. | `npx skills add vincentkoc/vstack --skill vship -y` |
| `vunslop` | Edit prose so it reads like direct technical writing from an engineer who built and verified the work. | `npx skills add vincentkoc/vstack --skill vunslop -y` |

### `tune-*` ambient optimization (6)

| Skill | What it does | Install |
|---|---|---|
| `tune-branch-cleanup` *(ambient)* | Audit and safely prune stale merged branches across a GitHub organization. | `npx skills add vincentkoc/vstack --skill tune-branch-cleanup -y` |
| `tune-ci` *(ambient)* | Measure CI cost and feedback time, then cut avoidable work while keeping required checks. | `npx skills add vincentkoc/vstack --skill tune-ci -y` |
| `tune-git-space` *(ambient)* | Reduce Git object storage and worktree footprint while measuring time to useful agent feedback. | `npx skills add vincentkoc/vstack --skill tune-git-space -y` |
| `tune-hillclimb` *(ambient)* | Run bounded, reproducible metric-driven optimization campaigns on `autoresearch-swarm`. | `npx skills add vincentkoc/vstack --skill tune-hillclimb -y` |
| `tune-perf` *(ambient)* | Profile one verified bottleneck before editing, vet results with `/vbench`, and keep only proven wins. | `npx skills add vincentkoc/vstack --skill tune-perf -y` |
| `tune-skills` *(ambient)* | Mine recurring agent friction, check-clean-trim skills, and run calibrated hillclimbs on `autoresearch-swarm`. | `npx skills add vincentkoc/vstack --skill tune-skills -y` |

### `garden-*` hygiene (5)

| Skill | What it does | Install |
|---|---|---|
| `garden-ci` | Diagnose and repair real CI failures on `main` and release workflows at their owning layer. | `npx skills add vincentkoc/vstack --skill garden-ci -y` |
| `garden-cleanup` | Remove dead code, duplicate paths, and leftover shims in bounded tranches without changing behavior. | `npx skills add vincentkoc/vstack --skill garden-cleanup -y` |
| `garden-compat` | Verify compatibility across OS, architecture, and runtime cells and propose fixes before editing. | `npx skills add vincentkoc/vstack --skill garden-compat -y` |
| `garden-security` | Remediate real security, CodeQL, auth, isolation, and credential defects with verifiable proof. | `npx skills add vincentkoc/vstack --skill garden-security -y` |
| `garden-tests` | Trim dead, duplicate, or low-signal tests one subsystem at a time while preserving coverage floors. | `npx skills add vincentkoc/vstack --skill garden-tests -y` |

### `drain-*` backlog queues (3)

| Skill | What it does | Install |
|---|---|---|
| `drain-issues` | Reproduce open bug reports, close verified duplicates or non-reproducing issues, and queue small fixes in `bin/vgoal`. | `npx skills add vincentkoc/vstack --skill drain-issues -y` |
| `drain-prs` | Screen, verify, and land bounded batches of low-risk contributor bugfix PRs tracked in `bin/vgoal`. | `npx skills add vincentkoc/vstack --skill drain-prs -y` |
| `drain-triage` | Turn raw GitHub backlogs into a clean, deduplicated, ranked queue of small admissible bugfixes in `bin/vgoal`. | `npx skills add vincentkoc/vstack --skill drain-triage -y` |

### `do-*` targeted execution (14)

| Skill | What it does | Install |
|---|---|---|
| `do-airplane-mode` | Run offline and metered-network workflows across macOS, Linux, and Windows/WSL using an optional `low-data` guard, plain Git local-cache commands, and loopback local-model endpoints. | `npx skills add vincentkoc/vstack --skill do-airplane-mode -y` |
| `do-codebase-memory` | Bring up `codebase-memory-mcp` for the owning Git checkout, verify the graph, and keep linked worktrees on the owner's graph. | `npx skills add vincentkoc/vstack --skill do-codebase-memory -y` |
| `do-docs` *(ambient)* | Build, review, and audit technical docs with Simplified Technical English and sharded large-tree audits. | `npx skills add vincentkoc/vstack --skill do-docs -y` |
| `do-integrations` | Design and review vendor-agnostic external integrations with API, RFC, SDK, and rollout plans. | `npx skills add vincentkoc/vstack --skill do-integrations -y` |
| `do-math` | Run replicable Lean 4 formal-math conjecture contributions, handing proof slicing and replay to `do-proof`. | `npx skills add vincentkoc/vstack --skill do-math -y` |
| `do-mine-goals` | Mine multi-harness and `bin/vgoal` SQLite goal history into evidence-backed, repeatable rerun suites. | `npx skills add vincentkoc/vstack --skill do-mine-goals -y` |
| `do-proof` | Execute scoped formal-proof, Lean 4, and property/differential testing workflows using Pea and `bin/vgoal` dead-end memory. | `npx skills add vincentkoc/vstack --skill do-proof -y` |
| `do-recovery` | Recover crashed, detached, or ambiguous Codex, Claude Code, OMP, and tmux cockpit sessions while preserving restore evidence. | `npx skills add vincentkoc/vstack --skill do-recovery -y` |
| `do-release` | Run software releases with strict target-SHA preflight checks, hold preservation, and separate install/upgrade verification. | `npx skills add vincentkoc/vstack --skill do-release -y` |
| `do-setup-test-lab` | Prepare a Mac and one physical Android or iPhone for authorized testing, with separate iPhone Mirroring setup. | `npx skills add vincentkoc/vstack --skill do-setup-test-lab -y` |
| `do-slicing` | Turn a large repository into ranked, reviewable semantic slices using local deterministic evidence. | `npx skills add vincentkoc/vstack --skill do-slicing -y` |
| `do-stack` | Freeze a spec, queue non-overlapping PR slices in `bin/vgoal`, and execute ready slices bottom-up with pinned base SHAs. | `npx skills add vincentkoc/vstack --skill do-stack -y` |
| `do-tmux` *(ambient)* | Keep tmux and `tt` pane state accurate, avoid destructive commands, and route multi-pane lane supervision. | `npx skills add vincentkoc/vstack --skill do-tmux -y` |
| `do-worktree` *(ambient)* | Create, inspect, and close out linked Git worktrees safely from verified healthy owners. | `npx skills add vincentkoc/vstack --skill do-worktree -y` |

### Standalone (2)

| Skill | What it does | Install |
|---|---|---|
| `github-dedupe` | Triage GitHub issue/PR clusters into evidence-based dedupe recommendations, canonical fixes, and safe closures. | `npx skills add vincentkoc/vstack --skill github-dedupe -y` |
| `x-release-post` | Draft a short X release announcement from verified release notes, with a length check and optional install reply. | `npx skills add vincentkoc/vstack --skill x-release-post -y` |

Local-only skills may live under ignored `private-skills/`, but must never be tracked in this public repository.

## Install

Install one skill:

```bash
# Core /v* commands
npx skills add vincentkoc/vstack --skill vstack -y
npx skills add vincentkoc/vstack --skill vbench -y
npx skills add vincentkoc/vstack --skill vdone -y
npx skills add vincentkoc/vstack --skill vno-comments -y
npx skills add vincentkoc/vstack --skill vreview -y
npx skills add vincentkoc/vstack --skill vship -y
npx skills add vincentkoc/vstack --skill vunslop -y

# tune-* ambient optimization
npx skills add vincentkoc/vstack --skill tune-branch-cleanup -y
npx skills add vincentkoc/vstack --skill tune-ci -y
npx skills add vincentkoc/vstack --skill tune-git-space -y
npx skills add vincentkoc/vstack --skill tune-hillclimb -y
npx skills add vincentkoc/vstack --skill tune-perf -y
npx skills add vincentkoc/vstack --skill tune-skills -y

# garden-* hygiene
npx skills add vincentkoc/vstack --skill garden-ci -y
npx skills add vincentkoc/vstack --skill garden-cleanup -y
npx skills add vincentkoc/vstack --skill garden-compat -y
npx skills add vincentkoc/vstack --skill garden-security -y
npx skills add vincentkoc/vstack --skill garden-tests -y

# drain-* backlog queues
npx skills add vincentkoc/vstack --skill drain-issues -y
npx skills add vincentkoc/vstack --skill drain-prs -y
npx skills add vincentkoc/vstack --skill drain-triage -y

# do-* targeted execution
npx skills add vincentkoc/vstack --skill do-airplane-mode -y
npx skills add vincentkoc/vstack --skill do-codebase-memory -y
npx skills add vincentkoc/vstack --skill do-docs -y
npx skills add vincentkoc/vstack --skill do-integrations -y
npx skills add vincentkoc/vstack --skill do-math -y
npx skills add vincentkoc/vstack --skill do-mine-goals -y
npx skills add vincentkoc/vstack --skill do-proof -y
npx skills add vincentkoc/vstack --skill do-recovery -y
npx skills add vincentkoc/vstack --skill do-release -y
npx skills add vincentkoc/vstack --skill do-setup-test-lab -y
npx skills add vincentkoc/vstack --skill do-slicing -y
npx skills add vincentkoc/vstack --skill do-stack -y
npx skills add vincentkoc/vstack --skill do-tmux -y
npx skills add vincentkoc/vstack --skill do-worktree -y

# Standalone
npx skills add vincentkoc/vstack --skill github-dedupe -y
npx skills add vincentkoc/vstack --skill x-release-post -y
```

List available public skills:

```bash
npx skills add vincentkoc/vstack --list
```

`do-airplane-mode` works across macOS, Linux, and Windows/WSL using an optional
installed `low-data` guard, plain Git local-cache commands, and loopback
local-model endpoints. Installing the skill does not install a network guard or
local model runtime.

Default sync targets are managed automatically by vercel skills.

## External skill references

- [Reverse Engineer Anything (REA)](https://github.com/morluto/rea) — upstream
  skill for investigating shipped applications, binaries, firmware, and recorded
  protocol traffic. [Skill listing](https://skills.sh/morluto/rea/reverse-engineer-anything).
  The unmodified skill and its references are retained under
  `vendor/morluto/reverse-engineer-anything`; `catalog.yaml` pins the upstream
  commit. Install directly with:

  ```bash
  npx skills add morluto/rea --skill reverse-engineer-anything -g -y
  ```

  The skill supplies instructions only. REA's CLI/MCP server and optional
  analysis engines are separate installations; follow the upstream setup guide
  when a concrete investigation requires them.

## Codex slash commands

This repo can also mirror Codex slash-command prompts from `vendor/` and sync them to `~/.codex/prompts`.

- `make sync` now syncs skills and slash commands for the `codex` profile.
- vendored command currently included: `/sectriage` from `steipete/agent-scripts`.

Local `make sync` and `make sync-copy` require macOS or Linux. Sync updates only
same-source symlinks or unchanged managed copies. An older unmarked copy can be
adopted when all content and modes match the current source. Different copies,
extra local files, and foreign links require reconciliation before sync. Failed
publication never overwrites an intervening destination; the error names any
retained recovery directory that needs review before retrying.

### Move one managed skill to a new source

Ordinary sync never infers a source change from a skill name. After verifying
both sources' ownership and revisions, transition one unchanged managed copy:

```bash
python3 scripts/managed_sync.py install-directory \
  --source /absolute/new-source/skill \
  --previous-source /absolute/old-source/skill \
  --destination /absolute/installed/skill --mode copy
```

The old source must still exist and match the installed marker's binding.
The installed content and modes must still match its recorded digest. Unmarked
copies, symlinks, missing destinations, local edits, extra files, and wrong old
bindings are refused. This operation copies the complete new skill, including
relative resources, and publishes its new source binding using the same staging,
no-replace, and recovery checks as ordinary sync. It does not alter either source
or sibling skills. No bulk-sync option, marker reset, or trust decision is implied.

On success, the command reports the retained `.agent-skills-stage-*` directory
on stderr. Its `previous/` directory holds the old installed copy and marker.
An open file descriptor can still write to that old copy after final validation;
another digest check cannot make deletion safe. Only explicit source transitions
retain successful recovery this way; ordinary sync cleanup is unchanged. Inspect
and reconcile the retained copy through the existing recovery owner, after old
writers have finished. Success does not authorize deleting that recovery.

Record the old and new source revisions in the existing task/change record before
running it. Keep immutable release sources intact; do not edit or repin a whole
release to update one skill. After success, use the new source for ordinary sync;
replaying the old binding is refused. A failed publication may also retain recovery
as described above: inspect that recovery before any retry, never remove markers
to force adoption. Source trust or release-ownership changes still require their
own authorization; this explicit operation is not a bypass.

## Repository layout

```text
skills/                      # First-party skills
  <skill-name>/
    SKILL.md|AGENT.md|AGENTS.md
    references/
    scripts/
private-skills/              # Private/local-only skills (not published)
  <skill-name>/
    SKILL.md|AGENT.md|AGENTS.md
    references/
    scripts/
harnesses/                   # Portable harness configs and optional overlays
principles/                  # Shared engineering rules referenced by skills
vendor/                      # Third-party mirrored/imported skills
.assets/                     # Shared visual assets (banner/icon)
models.toml                  # Semantic model tiers and ambient skill allowlist
bin/agent-skills             # List/validate/sync/import
bin/vgoal                    # /vgoal SQLite queue CLI launcher
bin/vstack-sync              # Multi-harness configuration sync
scripts/                     # Validation + publishing automation
catalog.yaml                 # Skill metadata catalog
.claude-plugin/marketplace.json
releases/skills.json
```

## Validation

`make validate` now runs:

1. repo policy checks (`Purpose/When to use/Workflow/Inputs/Outputs`, entry-file checks)
2. AgentSkills spec checks for local `SKILL.md` skills (`name`/`description` constraints, frontmatter validity, relative resource references, one-level reference depth)
3. public skill OpenAI metadata checks (`agents/openai.yaml`, required interface fields, default icons/brand from `AGENTS.md`, and icon path existence)

If installed, the external reference validator is also used:

```bash
skills-ref validate ./skills/<skill-name>
```

## Why vstack

Dotfiles configure machines.
`vstack` configures AI execution quality.

This repo is meant to be composable, auditable, and practical: skills should be testable artifacts, not throwaway prompt snippets.

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
