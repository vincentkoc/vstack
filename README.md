<div align="center">

  ![vstack banner](.assets/banner.jpg)

# vstack

The AI factory by Vincent Koc: portable skills, semantic model tiers, durable `/vgoal` queues, and multi-harness configs for Codex, Claude Code, Cursor, OpenClaw, OMP, Factory, and OpenCode.

[![CI](https://img.shields.io/github/actions/workflow/status/vincentkoc/vstack/validate.yml?event=pull_request&label=CI)](https://github.com/vincentkoc/vstack/actions/workflows/validate.yml)
[![Release](https://img.shields.io/github/actions/workflow/status/vincentkoc/vstack/release.yml?label=Release)](https://github.com/vincentkoc/vstack/actions/workflows/release.yml)
[![Verify installs](https://img.shields.io/github/actions/workflow/status/vincentkoc/vstack/verify-install.yml?label=Install%20verify)](https://github.com/vincentkoc/vstack/actions/workflows/verify-install.yml)
[![CodeQL](https://img.shields.io/github/actions/workflow/status/vincentkoc/vstack/codeql.yml?branch=main&label=CodeQL)](https://github.com/vincentkoc/vstack/actions/workflows/codeql.yml)
[![License](https://img.shields.io/github/license/vincentkoc/vstack?label=License)](LICENSE)
[![Latest tag](https://img.shields.io/github/v/tag/vincentkoc/vstack?label=Release)](https://github.com/vincentkoc/vstack/tags)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md)

</div>

## Quick Start

Install any public skill (or list all available skills):

```bash
npx skills add vincentkoc/vstack --list
npx skills add vincentkoc/vstack --skill vreview -y
npx skills add vincentkoc/vstack --skill tune-flaky-tests -y
npx skills add vincentkoc/vstack --skill do-kicad -y
npx skills add vincentkoc/vstack --skill do-backplane -y
```

Preview and apply portable harness configs across installed agent CLIs:

```bash
./bin/vstack-sync --dry-run
./bin/vstack-sync --overlay /path/to/private-overlay
```

Track a multi-slice goal and PR queue in SQLite (`.vgoal/state.sqlite` by default):

```bash
./bin/vgoal init \
  --goal-id my-goal \
  --title "Fix retry backoff" \
  --baseline-sha "$(git rev-parse HEAD)" \
  --finish-line "Retry test passes and PR is ready"
./bin/vgoal brief --goal-id my-goal
```

## Architecture: Three Modes, Four Families

Tasks route through [`skills/vstack/SKILL.md`](skills/vstack/SKILL.md) to one execution mode, one skill family or direct utility command, and a semantic capability tier from [`models.toml`](models.toml).

![vstack architecture](.assets/architecture.png)

CI enforces ambient invocation parity in [`scripts/validate_spec.py`](scripts/validate_spec.py). Every skill listed under `[ambient].allowed_skills` in [`models.toml`](models.toml) must set `disable-model-invocation: false` in its `SKILL.md` and `policy.allow_implicit_invocation: true` in its `agents/openai.yaml`. Every other public skill must set the inverse (`true` and `false`).

## Skill Catalog

All 43 public local skills (excluding internal `example-skill`). Install any skill with:

```bash
npx skills add vincentkoc/vstack --skill <name> -y
```

Replace `<name>` with any skill slug below. `npx skills add vincentkoc/vstack --list` prints the current public list.

### Core `/v*` (7)

| Skill | Purpose |
|---|---|
| [`vstack`](skills/vstack/SKILL.md) | Route each task to one execution mode, skill family or utility command, and worker contract. |
| [`vbench`](skills/vbench/SKILL.md) | Build a frozen real-workload benchmark harness and vet performance claims against seven failure checks. |
| [`vdone`](skills/vdone/SKILL.md) | Close out a work session cleanly alongside `/vbench`, `/vreview`, `/vno-comments`, `/vunslop`, and `/vship`. |
| [`vno-comments`](skills/vno-comments/SKILL.md) | Strip unnecessary comments from code and replace warning narration with structural enforcement. |
| [`vreview`](skills/vreview/SKILL.md) | Perform a read-only adversarial review of a diff or design to expose broken invariants and weak fixes. |
| [`vship`](skills/vship/SKILL.md) | Ship small, focused PRs with exact-HEAD proof, clean `ghx` publishing, squash merge, and branch cleanup. |
| [`vunslop`](skills/vunslop/SKILL.md) | Edit prose so it reads like direct technical writing from an engineer who built and verified the work. |

### `tune-*` (7, ambient)

All seven `tune-*` skills are in `[ambient].allowed_skills` in [`models.toml`](models.toml).

| Skill | Purpose |
|---|---|
| [`tune-branch-cleanup`](skills/tune-branch-cleanup/SKILL.md) | Audit and safely prune stale merged branches across a GitHub organization. |
| [`tune-ci`](skills/tune-ci/SKILL.md) | Measure CI cost and feedback time, then cut avoidable work while keeping required checks. |
| [`tune-flaky-tests`](skills/tune-flaky-tests/SKILL.md) | Rank recurring failures and prove existing tests catch realistic regressions they used to miss. |
| [`tune-git-space`](skills/tune-git-space/SKILL.md) | Reduce Git object storage and worktree footprint while measuring time to useful agent feedback. |
| [`tune-hillclimb`](skills/tune-hillclimb/SKILL.md) | Run bounded, reproducible metric-driven optimization campaigns on `autoresearch-swarm`. |
| [`tune-perf`](skills/tune-perf/SKILL.md) | Profile one verified bottleneck before editing, vet results with `/vbench`, and keep only proven wins. |
| [`tune-skills`](skills/tune-skills/SKILL.md) | Mine recurring agent friction, check-clean-trim skills, and run calibrated hillclimbs on `autoresearch-swarm`. |

### `garden-*` (5)

| Skill | Purpose |
|---|---|
| [`garden-ci`](skills/garden-ci/SKILL.md) | Diagnose and repair real CI failures on `main` and release workflows at their owning layer. |
| [`garden-cleanup`](skills/garden-cleanup/SKILL.md) | Remove dead code, duplicate paths, and leftover shims in bounded tranches without changing behavior. |
| [`garden-compat`](skills/garden-compat/SKILL.md) | Verify compatibility across OS, architecture, and runtime cells and propose fixes before editing. |
| [`garden-security`](skills/garden-security/SKILL.md) | Remediate real security, CodeQL, auth, isolation, and credential defects with verifiable proof. |
| [`garden-tests`](skills/garden-tests/SKILL.md) | Trim dead, duplicate, or low-signal tests one subsystem at a time while preserving coverage floors. |

### `drain-*` (3)

All `drain-*` skills enforce a hard fence: **no feature work** and **no dependency work** (no updates, refactors, or patch removals). Items outside that boundary are logged and deferred with explicit prefixes (`excluded:feature`, `excluded:dep-update`, `excluded:dep-refactor`, `excluded:dep-patch-removal`, `deferred:garden-security`, `deferred:owner-review`).

| Skill | Purpose |
|---|---|
| [`drain-issues`](skills/drain-issues/SKILL.md) | Reproduce open bug reports, close verified duplicates or non-reproducing issues, and queue small fixes in `bin/vgoal`. |
| [`drain-prs`](skills/drain-prs/SKILL.md) | Screen, verify, and land bounded batches of low-risk contributor bugfix PRs tracked in `bin/vgoal`. |
| [`drain-triage`](skills/drain-triage/SKILL.md) | Turn raw GitHub backlogs into a clean, deduplicated, ranked queue of small admissible bugfixes in `bin/vgoal`. |

### `do-*` (19)

| Skill | Mode | Purpose |
|---|---|---|
| [`do-airplane-mode`](skills/do-airplane-mode/SKILL.md) | explicit | Run offline and metered-network workflows across macOS, Linux, and Windows/WSL using an optional `low-data` guard, plain Git local-cache commands, and loopback local-model endpoints. |
| [`do-backplane`](skills/do-backplane/SKILL.md) | explicit | Follow a paired Backplane thread and return progress, board views and simulation waveforms to the requesting conversation. |
| [`do-credentials`](skills/do-credentials/SKILL.md) | explicit | Broker scoped, vault-pinned secrets and ephemeral TTL SSH agents for commands, `ssh`, `mosh`, or `rsync` via [`vincentkoc/keymaker`](https://github.com/vincentkoc/keymaker). |
| [`do-codebase-memory`](skills/do-codebase-memory/SKILL.md) | explicit | Bring up `codebase-memory-mcp` for the owning Git checkout, verify the graph, and keep linked worktrees on the owner's graph. |
| [`do-cliff-tables`](skills/do-cliff-tables/SKILL.md) | ambient | Render maturity, benchmark, and current-vs-gaps comparisons as compact 10-step bar tables in Markdown and Overprint HTML. |
| [`do-docs`](skills/do-docs/SKILL.md) | ambient | Build, review, and audit technical docs with Simplified Technical English and sharded large-tree audits. |
| [`do-influencers-pov`](skills/do-influencers-pov/SKILL.md) | explicit | Map what named builders, founders and investors think about a topic, or turn eval runs into internal gist notes, with fact-checked quotes, clean stance views, code compare and optional Cloudflare Pages publishing. |
| [`do-integrations`](skills/do-integrations/SKILL.md) | explicit | Design and review vendor-agnostic external integrations with API, RFC, SDK, and rollout plans. |
| [`do-kicad`](skills/do-kicad/SKILL.md) | explicit | Edit an isolated KiCad project, reopen it and compare rule checks, schematic parity, renders and exports. |
| [`do-math`](skills/do-math/SKILL.md) | explicit | Run replicable Lean 4 formal-math conjecture contributions, handing proof slicing and replay to `do-proof`. |
| [`do-mine-goals`](skills/do-mine-goals/SKILL.md) | explicit | Mine multi-harness and `bin/vgoal` SQLite goal history into evidence-backed, repeatable rerun suites. |
| [`do-proof`](skills/do-proof/SKILL.md) | explicit | Execute scoped formal-proof, Lean 4, and property/differential testing workflows using Pea and `bin/vgoal` dead-end memory. |
| [`do-recovery`](skills/do-recovery/SKILL.md) | explicit | Recover crashed, detached, or ambiguous Codex, Claude Code, OMP, and tmux cockpit sessions while preserving restore evidence. |
| [`do-release`](skills/do-release/SKILL.md) | explicit | Run software releases with strict target-SHA preflight checks, hold preservation, and separate install/upgrade verification. |
| [`do-setup-test-lab`](skills/do-setup-test-lab/SKILL.md) | explicit | Prepare a Mac and one physical Android or iPhone for authorized testing, with separate iPhone Mirroring setup. |
| [`do-slicing`](skills/do-slicing/SKILL.md) | explicit | Turn a large repository into ranked, reviewable semantic slices using local deterministic evidence. |
| [`do-stack`](skills/do-stack/SKILL.md) | explicit | Freeze a spec, queue non-overlapping PR slices in `bin/vgoal`, and execute ready slices bottom-up with pinned base SHAs. |
| [`do-tmux`](skills/do-tmux/SKILL.md) | ambient | Keep tmux and `tt` pane state accurate, avoid destructive commands, and route multi-pane lane supervision. |
| [`do-website-prep`](skills/do-website-prep/SKILL.md) | explicit | Make a project site launch-ready: domain redirects, crawl files, per-language pages with their own canonical and share card in nine languages, cache rules and a live checker. |
| [`do-worktree`](skills/do-worktree/SKILL.md) | ambient | Create, inspect, and close out linked Git worktrees safely from verified healthy owners. |

### Standalone (3)

| Skill | Purpose |
|---|---|
| [`give-back`](skills/give-back/SKILL.md) | Find who to sponsor, a fix or trace to share, or where to contribute time, compute or storage. |
| [`github-dedupe`](skills/github-dedupe/SKILL.md) | Triage GitHub issue/PR clusters into evidence-based dedupe recommendations, canonical fixes, and safe closures. |
| [`x-release-post`](skills/x-release-post/SKILL.md) | Draft a short X release announcement from verified release notes, with a length check and optional install reply. |

`do-airplane-mode` supports macOS, Linux, and Windows/WSL using an optional installed `low-data` guard, plain Git local-cache commands, and loopback local-model endpoints. Installing the skill does not install a network guard or local model runtime.

Local-only skills may live under ignored `private-skills/`, and CI fails if any file under `private-skills/` other than `.gitkeep` is tracked in Git.

## Core Stack Components

### OpenClaw engineering plugins

Open a file without creating a project or pairing a device. Choose the plugin for the file, not the repo it came from:

- [3D viewer](plugins/openclaw-3d-preview/) — inline **Files** preview for STL, triangulated OBJ, STEP/STP and GLB models. Try the top view to check hole placement, then orbit to check the recesses.
- [KiCad viewer](plugins/openclaw-cad-preview/) — inline **Files** preview for local `.kicad_pcb` and `.kicad_sch` drawings. Use `/do-kicad` for edits and rule checks.
- [Backplane](plugins/openclaw-backplane/) — Control UI sidebar workspace page, chat panel and `/do-backplane` workflow for paired engineering threads (PCB, Schematic, 3D, Simulation, Originals and Diff). Pairing is only needed for live work.

The skill installer does not install plugins. The 3D and KiCad viewers register inline **Files** preview renderers only (no sidebar page), while Backplane adds a dedicated **Backplane** Control UI sidebar page alongside its chat panel and inline plots. If you use the old combined CAD viewer, update `openclaw-cad-preview` to 0.2.0 or later (or disable it) before enabling `openclaw-3d-preview` so only one viewer handles each model.

### Semantic Model Tiers (`models.toml`)

Skills request capability tiers instead of concrete provider model names: `deep`, `fast`, `light`, and `panel`. Concrete mappings live solely in [`models.toml`](models.toml). [`scripts/resolve_model.py`](scripts/resolve_model.py) resolves `--tier` and optional `--provider`, and deep-merges an `--override <file.toml>` when a machine or user supplies private overrides. [`scripts/validate_spec.py`](scripts/validate_spec.py) rejects hardcoded model IDs in skill Markdown and bare tier names in frontmatter, `model:`/`model=` fields, or backticks.

### Durable `/vgoal` Queue (`bin/vgoal`)

[`bin/vgoal`](bin/vgoal) wraps [`scripts/vgoal_store.py`](scripts/vgoal_store.py), a Python standard-library SQLite store running in WAL mode with foreign keys and `BEGIN IMMEDIATE` transactions. State transitions enforce compare-and-swap (CAS) checks on `revision`, keeping concurrent workers from clobbering each other. `queue-claim` picks the next eligible `do-stack` PR slice whose paths do not overlap already-claimed work, `dead-end` deduplicates failures by `(goal_id, error_signature)`, and blockers record structured pause causes including `rate_limit_github` and `rate_limit_tokens`. State stays in `.vgoal/state.sqlite` (override via `--db` or `$VGOAL_DB`) instead of scattering JSON or Markdown dumps across repositories; `brief` prints a compact slice card capped at 80 lines.

A paused goal rejects new claims. Resolve its blockers before resuming with `bin/vgoal resume --goal-id <id> --expected-revision <rev> --clear-blocker-kind <kind>`. Clearing one kind keeps the goal paused while others remain. An explicit transition that would leave active blockers fails without changing the revision or clearing any blockers.

`status` and `brief` each read a consistent snapshot. The brief skips receipts and events and shows at most five active blockers and eight recent dead ends. Use `status --goal-id <id> --json` for the full history.

### Multi-Harness Sync (`bin/vstack-sync` + `harnesses/`)

[`bin/vstack-sync`](bin/vstack-sync) syncs portable templates from [`harnesses/`](harnesses/) across seven harnesses: `codex`, `claude`, `cursor`, `openclaw`, `omp`, `factory`, and `opencode`. Templates expand `{{tiers.<tier>.<key>}}` (and `:name` suffix form) from `models.toml` merged with an optional `<overlay>/models.toml`. Pass `--overlay <dir>` to layer private instructions and JSON/JSONC overrides, `--dry-run` to preview changes, and `--check` to exit non-zero on drift. Managed paths are tracked in `~/.local/state/vstack-sync/manifest.json`; non-symlink user files and foreign symlinks are preserved with a warning instead of overwritten. See [`harnesses/overlays/README.md`](harnesses/overlays/README.md) for the overlay layout.

#### OpenClaw workspace instructions

OpenClaw bootstraps `AGENTS.md` directly from each agent's workspace, not from
ancestor directories. Sync resolves the default agent's workspace with
`openclaw agents list --json` (normally `~/.openclaw/workspace`). This delegates
configured paths, config includes, environment overrides, and workspace defaults
to the installed OpenClaw CLI; vstack does not parse OpenClaw config itself.
`--home` supplies the discovery command's `HOME`, while explicit OpenClaw
environment overrides remain in effect. Sync must run on the workspace host;
it does not copy instructions to a remote Gateway.

```bash
# Preview one default agent, or select an agent/profile explicitly.
./bin/vstack-sync --targets openclaw --dry-run
./bin/vstack-sync --targets openclaw --openclaw-profile work --openclaw-agent writer --dry-run
# Offline/custom install: bypass discovery with a concrete local workspace.
./bin/vstack-sync --targets openclaw --openclaw-workspace /path/to/workspace --overlay /path/to/overlay --dry-run
```

Repeat `--openclaw-agent ID` to select multiple agents; shared workspaces sync
only once. Without selection, other agents are untouched. CLI discovery failure,
invalid output, or an ambiguous default stops the whole plan before writes.
For installer compatibility, an implicit all-target invocation (no `--targets`
or OpenClaw selection flags) warns and skips OpenClaw when its executable is
absent; other harnesses still sync, and no OpenClaw workspace is guessed or written.
Explicit OpenClaw targets or agent/profile selection still fail without the CLI.
If OpenClaw is not installed or its CLI is incompatible, supply
`--openclaw-workspace PATH`, or exclude `openclaw` using `--targets`.
The workspace override cannot be combined with agent/profile selection.

The workspace receives a managed regular file containing core instructions
followed by shared and `openclaw/AGENTS.md` overlay fragments. Regular files avoid
out-of-workspace symlinks rejected by guarded OpenClaw bootstrap readers.
`openclaw/SOUL.md`, if supplied, is copied as a managed regular file and also
targets that workspace; otherwise existing `SOUL.md` is untouched. Legacy
`~/.openclaw/AGENTS.md` and `~/.openclaw/SOUL.md` files are not migrated or deleted.
Unmanaged workspace files and foreign links are preserved, and make OpenClaw
`--check` fail rather than claim the policy is installed. Locally edited managed
files are likewise preserved. Other harnesses retain their existing `--check`
semantics for preserved overrides. Foreign dangling links are also preserved;
missing link targets alone do not establish managed ownership.

For an existing unmanaged workspace, retain its original bytes, review the
composed core plus overlay, and put all required local instructions in the
overlay. Only after explicit owner reconciliation, move the old destination to
an owner-retained backup and run the same command without `--dry-run`; then run
it with `--check`. There is no force/takeover flag. Do not hand-edit the manifest.
Keep the overlay source for subsequent syncs. A filesystem check does not prove
runtime injection: before rollout, compare the composed file size with the
installed OpenClaw's per-file/total bootstrap limits (`bootstrapMaxChars` and
`bootstrapTotalMaxChars` where supported), and verify the actual injected
instructions in a fresh session. Truncation can omit appended local rules even
when file sync succeeds; vstack does not change those limits.

### Engineering Principles (`principles/`)

Ten single-rule files referenced across skills, reviews, and PRs (index in [`principles/README.md`](principles/README.md)):

| Principle | Rule |
|---|---|
| [`enforce-up-the-ladder.md`](principles/enforce-up-the-ladder.md) | Push invariants into types, linters, and property or differential tests before relying on unit tests or comments. |
| [`explicit-state-machines.md`](principles/explicit-state-machines.md) | Model lifecycle states with tagged unions and explicit transitions instead of loose booleans. |
| [`fix-root-causes.md`](principles/fix-root-causes.md) | Fix the violated invariant at its owner instead of patching symptoms downstream. |
| [`guard-the-context-window.md`](principles/guard-the-context-window.md) | Load only the evidence needed for the current step and keep prompts and outputs compact. |
| [`no-comments.md`](principles/no-comments.md) | Keep license headers, public API docs, and external constraints; remove narration and encode internal rules in code. |
| [`no-metric-laundering.md`](principles/no-metric-laundering.md) | Keep workloads frozen, report errors and ranges, and prove the timed work ran. |
| [`pivot-on-plateau.md`](principles/pivot-on-plateau.md) | Stop repeating a stalled approach; change the hypothesis, measurement, or owner layer. |
| [`property-and-diff-testing.md`](principles/property-and-diff-testing.md) | Test invariants and old-vs-new behavior on generated or real inputs, not only hand-picked examples. |
| [`prove-it-works.md`](principles/prove-it-works.md) | Bind claims to the exact revision, command output, and observed behavior. |
| [`subtract-before-adding.md`](principles/subtract-before-adding.md) | Delete dead code, duplicate paths, and stale flags before adding new layers. |

## Configuration Ownership & External Skills

| Configuration | Owner |
|---|---|
| Reusable skills, references, bundled scripts, and portable harness templates/overlays (`harnesses/`) | This repository (`vincentkoc/vstack`) |
| OS, shell, and machine bootstrap (delegates AI harness sync to `vstack-sync`) | [`vincentkoc/dotfiles`](https://github.com/vincentkoc/dotfiles) |
| Repository-specific `AGENTS.md` instructions | The repository they govern |
| Secrets, MCP registrations, and private fleet configs | Private overlays and machine bootstrap |

### External Skill References

- [Reverse Engineer Anything (REA)](https://github.com/morluto/rea) ([skill listing](https://skills.sh/morluto/rea/reverse-engineer-anything)): unmodified skill and references mirrored under `vendor/morluto/reverse-engineer-anything`, pinned in [`catalog.yaml`](catalog.yaml). Install directly with `npx skills add morluto/rea --skill reverse-engineer-anything -g -y`. The skill contains instructions only; REA's CLI/MCP server and analysis engines are installed separately.

### Codex Slash Commands

`make sync` (and `make sync-copy`) installs skills for `codex` and `cursor` and syncs vendored Codex slash-command prompts into `~/.codex/prompts`. Currently vendored: `/sectriage` from `steipete/agent-scripts` (`vendor/steipete/agent-scripts/docs/slash-commands/sectriage.md`).

Preview both profiles with `./bin/agent-skills sync --profile codex,cursor --dry-run`. Preview and apply check the whole plan for existing ownership conflicts before writing anything. Apply checks each destination again before publishing. A race or I/O failure during publication can still leave earlier items installed.

Local `make sync` and `make sync-copy` require macOS or Linux. Sync updates only same-source symlinks or unchanged managed copies. An older unmarked copy can be adopted when all content and modes match the current source. Different copies, extra local files, and foreign links require reconciliation before sync. Failed publication never overwrites an intervening destination; the error names any retained recovery directory that needs review before retrying.

<details>
<summary>Move one existing symlink to an identical source</summary>

After verifying both revisions and ownership, name the old target, the new target and the installed link explicitly. Use absolute paths with no symlinked parents.

```bash
python3 scripts/managed_sync.py install-directory --mode symlink \
  --relink-from /absolute/old-source/skill \
  --source /absolute/new-source/skill \
  --destination /absolute/installed/skill
```

Use `install-file` for a single prompt. The link must point directly to the old target. Both sources must be owned by the current user, contain no symlinks, and match in names, contents and modes. A successful move leaves both sources intact. Ordinary sync never moves foreign links.

</details>

<details>
<summary>Advanced: Move one managed skill to a new source</summary>

Ordinary sync never infers a source change from a skill name. After verifying both sources' ownership and revisions, transition one unchanged managed copy:

```bash
python3 scripts/managed_sync.py install-directory \
  --source /absolute/new-source/skill \
  --previous-source /absolute/old-source/skill \
  --destination /absolute/installed/skill --mode copy
```

The old source must still exist and match the installed marker's binding. The installed content and modes must still match its recorded digest. Unmarked copies, symlinks, missing destinations, local edits, extra files, and wrong old bindings are refused. This operation copies the complete new skill, including relative resources, and publishes its new source binding using the same staging, no-replace, and recovery checks as ordinary sync. It does not alter either source or sibling skills. No bulk-sync option, marker reset, or trust decision is implied.

On success, the command reports the retained `.agent-skills-stage-*` directory on stderr. Its `previous/` directory holds the old installed copy and marker. An open file descriptor can still write to that old copy after final validation; another digest check cannot make deletion safe. Only explicit source transitions retain successful recovery this way; ordinary sync cleanup is unchanged. Inspect and reconcile the retained copy through the existing recovery owner, after old writers have finished. Success does not authorize deleting that recovery.

Record the old and new source revisions in the existing task/change record before running it. Keep immutable release sources intact; do not edit or repin a whole release to update one skill. After success, use the new source for ordinary sync; replaying the old binding is refused. A failed publication may also retain recovery as described above: inspect that recovery before any retry, never remove markers to force adoption. Source trust or release-ownership changes still require their own authorization; this explicit operation is not a bypass.

</details>

## Repository Layout

```text
skills/                         # 43 public local skills + internal example-skill
  <skill-name>/
    SKILL.md
    agents/openai.yaml
    assets/icon.jpg
    references/
    scripts/
plugins/                        # Independent OpenClaw viewers and Backplane client
private-skills/                 # Local-only skills (gitignored, never tracked)
harnesses/                      # Portable templates for 7 harnesses + overlays/
principles/                     # 10 single-rule engineering principles
vendor/                         # Mirrored third-party skills and slash commands
bin/
  agent-skills                  # List, validate, sync, and import skills
  vgoal                         # SQLite /vgoal state machine and queue CLI
  vstack-sync                   # Multi-harness config renderer and syncer
scripts/                        # Validation, model resolution, sync, and release helpers
tests/                          # Python unittest suite
.assets/                        # Shared banner, icon, and architecture diagram assets
.claude-plugin/marketplace.json # Generated Claude plugin marketplace manifest
releases/skills.json            # Generated release index
models.toml                     # Semantic model tiers and ambient allowlist
catalog.yaml                    # Skill and vendor metadata catalog
skills.sh.json                  # skills.sh repository metadata
Makefile                        # Local check, sync, and release targets
```

## Validation & Contributing

| Command | Action |
|---|---|
| `make validate` | Runs repo policy checks (`scripts/validate.sh`), AgentSkills spec checks, OpenAI metadata checks, ambient parity, hardcoded model-ID bans, and `private-skills/` tracking guard (`scripts/validate_spec.py`). |
| `./bin/agent-skills validate PATH [PATH ...]` | Checks the specification of each selected skill directory or `SKILL.md` file. Links to the same directory count once. |
| `make test` | Runs Node and Python tests under `skills/` plus `python3 -m unittest discover -s tests -p '*_test.py'`. |
| `make sync-icons` | Copies `.assets/icon.jpg` into each local skill's `assets/icon.jpg`. |
| `make ci` | Runs `marketplace`, `releases-index`, `validate`, `test`, `precommit-run`, and `check-generated`. |

To check an installed skill, run `./bin/agent-skills validate ~/.codex/skills/my-skill`. External directories stay outside the repository's ambient allowlist. Run `make validate` for the full repository checks.

When `skills-ref` is on `PATH`, path checks, `make validate` and `make validate-spec` also check temporary copies. vstack validates `disable-model-invocation` on the original and omits it only from the copy passed to `skills-ref@0.1.5`.

Read [CONTRIBUTING.md](CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) before opening a PR.
