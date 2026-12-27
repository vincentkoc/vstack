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

Portable AI engineering stack for Codex, Claude Code, Cursor, OpenClaw, and OMP: semantic model tiers (`models.toml`), ambient/foreground/background skill families (`tune-*`, `garden-*`, `drain-*`, `do-*`), direct commands (`/vbench`, `/vreview`, `/vno-comments`, `/vunslop`, `/vship`), SQLite `/vgoal` queue (`bin/vgoal`), and multi-harness sync (`bin/vstack-sync`). `.skills` is the dotfiles mindset applied to AI execution: instead of one-off prompts, this repo stores reusable skill units that bundle:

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

| Skill | What it does | Install |
|---|---|---|
| `codebase-memory-mcp` | Index canonical Git checkouts through a guarded CLI and audit duplicate worktree caches. | `npx skills add vincentkoc/vstack --skill codebase-memory-mcp -y` |
| `agent-device-lab` | Prepare physical Android and iPhone tests, with separate iPhone Mirroring setup. | `npx skills add vincentkoc/vstack --skill agent-device-lab -y` |
| `codex-goal-mining` | Mine local or fleet Codex goal history into evidence-backed rerun suites. | `npx skills add vincentkoc/vstack --skill codex-goal-mining -y` |
| `codex-session-recovery` | Recover Codex and Claude tmux sessions without overwriting restore evidence. | `npx skills add vincentkoc/vstack --skill codex-session-recovery -y` |
| `crabpot-perf-metrics` | Interpret Crabpot and OpenClaw performance artifacts without over-reading noise. | `npx skills add vincentkoc/vstack --skill crabpot-perf-metrics -y` |
| `crawlkit` | Maintain and release the shared crawl app Go library. | `npx skills add vincentkoc/vstack --skill crawlkit -y` |
| `graincrawl` | Maintain and release the local-first Granola archive CLI. | `npx skills add vincentkoc/vstack --skill graincrawl -y` |
| `do-airplane-mode` | Manage offline workflows with low-data guard, plain Git local caches, and loopback local models. | `npx skills add vincentkoc/vstack --skill do-airplane-mode -y` |
| `ghcrawl-cluster-operator` | Operate ghcrawl local sync, clustering, and cluster inspection from the CLI. | `npx skills add vincentkoc/vstack --skill ghcrawl-cluster-operator -y` |
| `openclaw-bun-upgrade` | Qualify and promote pinned Bun fork builds through the existing service owner. | `npx skills add vincentkoc/vstack --skill openclaw-bun-upgrade -y` |
| `github-dedupe` | Triage GitHub issue/PR clusters across repositories, preserving contributor credit while selecting canonical fixes and safe closures. | `npx skills add vincentkoc/vstack --skill github-dedupe -y` |
| `openclaw-pr-batch-sweep` | Select and land bounded batches of low-risk OpenClaw contributor pull requests. | `npx skills add vincentkoc/vstack --skill openclaw-pr-batch-sweep -y` |
| `tune-branch-cleanup` | Audit and safely prune stale merged branches across a GitHub organization. | `npx skills add vincentkoc/vstack --skill tune-branch-cleanup -y` |
| `operations-worktree` | Create safe git worktrees from fresh remote defaults instead of stale local branches. | `npx skills add vincentkoc/vstack --skill operations-worktree -y` |
| `do-slicing` | Build local feature, threat, issue, and support maps for focused repo review. | `npx skills add vincentkoc/vstack --skill do-slicing -y` |
| `technical-deslop` | Ship clean diffs fast: remove AI noise and keep behavior unchanged. | `npx skills add vincentkoc/vstack --skill technical-deslop -y` |
| `technical-documentation` | Build, review, and audit docs with Simplified Technical English, sharded large-tree audits, and Workflow/sub-agent fan-out. | `npx skills add vincentkoc/vstack --skill technical-documentation -y` |
| `vdone` | Close out a session with status and repo/branch/SHA/PR provenance; retain Markdown only when requested. | `npx skills add vincentkoc/vstack --skill vdone -y` |
| `technical-integrations` | Design integrations that land: vendor‑agnostic API/RFC/SDK plans with rollout safety. | `npx skills add vincentkoc/vstack --skill technical-integrations -y` |
| `technical-skill-finder` | Turn real agent pain into new skills: mine logs, rank wins, draft next steps. | `npx skills add vincentkoc/vstack --skill technical-skill-finder -y` |
| `tmux-lane-orchestrator` | Coordinate one tmux worker lane from its matching manager pane. | `npx skills add vincentkoc/vstack --skill tmux-lane-orchestrator -y` |
| `tune-ci` | Measure CI cost and feedback time, then cut avoidable work while keeping required checks. | `npx skills add vincentkoc/vstack --skill tune-ci -y` |
| `tune-git-space` | Reduce Git object storage and worktree footprint while measuring time to useful agent feedback. | `npx skills add vincentkoc/vstack --skill tune-git-space -y` |
| `tune-hillclimb` | Run bounded metric-driven optimization campaigns on autoresearch-swarm with durable queue and PR/submission bridges. | `npx skills add vincentkoc/vstack --skill tune-hillclimb -y` |
| `tune-perf` | Profile bottlenecks before editing, vet results with /vbench, keep or fully revert, and escalate hot paths to tune-hillclimb. | `npx skills add vincentkoc/vstack --skill tune-perf -y` |
| `x-release-post` | Draft an X release announcement from verified release notes, with a length check. | `npx skills add vincentkoc/vstack --skill x-release-post -y` |
| `do-math` | Screen, formalize, and prove Lean 4 conjectures for public hosts with do-proof verification. | `npx skills add vincentkoc/vstack --skill do-math -y` |

Local-only skills may live under ignored `private-skills/`, but must never be tracked in this public repository.

## Install

Install one skill:

```bash
npx skills add vincentkoc/vstack --skill ghcrawl-cluster-operator -y
npx skills add vincentkoc/vstack --skill agent-device-lab -y
npx skills add vincentkoc/vstack --skill codebase-memory-mcp -y
npx skills add vincentkoc/vstack --skill codex-goal-mining -y
npx skills add vincentkoc/vstack --skill codex-session-recovery -y
npx skills add vincentkoc/vstack --skill crabpot-perf-metrics -y
npx skills add vincentkoc/vstack --skill technical-deslop -y
npx skills add vincentkoc/vstack --skill technical-documentation -y
npx skills add vincentkoc/vstack --skill vdone -y
npx skills add vincentkoc/vstack --skill technical-integrations -y
npx skills add vincentkoc/vstack --skill technical-skill-finder -y
npx skills add vincentkoc/vstack --skill github-dedupe -y
npx skills add vincentkoc/vstack --skill openclaw-pr-batch-sweep -y
npx skills add vincentkoc/vstack --skill tune-branch-cleanup -y
npx skills add vincentkoc/vstack --skill openclaw-bun-upgrade -y
npx skills add vincentkoc/vstack --skill operations-worktree -y
npx skills add vincentkoc/vstack --skill crawlkit -y
npx skills add vincentkoc/vstack --skill graincrawl -y
npx skills add vincentkoc/vstack --skill do-airplane-mode -y
npx skills add vincentkoc/vstack --skill do-slicing -y
npx skills add vincentkoc/vstack --skill tmux-lane-orchestrator -y
npx skills add vincentkoc/vstack --skill tune-ci -y
npx skills add vincentkoc/vstack --skill tune-git-space -y
npx skills add vincentkoc/vstack --skill tune-hillclimb -y
npx skills add vincentkoc/vstack --skill tune-perf -y
npx skills add vincentkoc/vstack --skill x-release-post -y
npx skills add vincentkoc/vstack --skill do-math -y
```

List available public skills:

```bash
npx skills add vincentkoc/vstack --list
```

`do-airplane-mode` uses an already-installed compatible `low-data` command when
available, and falls back to plain Git local-cache and loopback local-model
workflows otherwise. Installing the skill does not install a network guard,
local model runtime, or change network mode.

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
vendor/                      # Third-party mirrored/imported skills
.assets/                     # Shared visual assets (banner/icon)
bin/agent-skills             # List/validate/sync/import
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

## Why .skills

Dotfiles configure machines.
`.skills` configures AI execution quality.

This repo is meant to be composable, auditable, and practical: skills should be testable artifacts, not throwaway prompt snippets.

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
