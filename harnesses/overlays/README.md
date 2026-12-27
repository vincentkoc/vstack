# Agent & Model Overlays

`harnesses/core/AGENTS.md` holds the portable global engineering rules synced across harnesses by `bin/vstack-sync`. Keep personal, persona, and organization-specific overrides out of this directory and supply them via `bin/vstack-sync --overlay <private-dir>`.

Overlays here separate model-specific guidance and are wired per harness at sync time:

| Overlay | Activation | Purpose |
|---|---|---|
| `gpt-6.x.md` | Linked to `$CODEX_HOME/overlays/gpt-6.x.md` (and composed into `$CODEX_HOME/AGENTS.override.md` when `--overlay` supplies private instructions) | Guardrails against checkbox theatre, metric laundering, and local-patch drift |
| `claude.md` | Linked to `~/.claude/rules/claude-overlay.md` by `bin/vstack-sync` | Action bias, literal-scope reminders, and concise evidence grounding |

## Private Overlay Layout

Pass `--overlay <dir>` to `bin/vstack-sync` to layer private files on top of the portable templates without modifying this repository:

- `AGENTS.md` (or `core/AGENTS.md`): appended to harness instructions (`$CODEX_HOME/AGENTS.override.md`, `~/.claude/CLAUDE.md`, etc.).
- `models.toml`: deep-merged onto the repository `models.toml` before rendering harness config templates.
- `overlays/*.md`: merged into `$CODEX_HOME/overlays/` (same-named files are concatenated; new files are linked).
- `<target>/<file>`: target-specific JSON overrides deep-merged into rendered config templates (`codex/hooks.json`, `claude/settings.json`, `factory/settings.json`, `factory/mcp.json`, `opencode/opencode.jsonc`, `omp/defaults.json`) or Markdown fragments (`claude/claude-overlay.md`, `omp/instructions.md`, `openclaw/SOUL.md`).
