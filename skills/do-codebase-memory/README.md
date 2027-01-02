# do-codebase-memory

Check that a linked worktree uses the code graph for its main checkout instead of building a second index.

Start here if a search misses a symbol you know exists. The agent traces the worktree to its owning checkout and runs a sample query to confirm which graph answers it.

## Install

```bash
npx skills add vincentkoc/vstack --skill do-codebase-memory -y
```

## Try it in your agent

> `/do-codebase-memory` Find the owner of this worktree and verify its codebase-memory-mcp graph with a query for the CLI entry point.

[Back to the vstack README](https://github.com/vincentkoc/vstack#readme) · [Skill instructions](SKILL.md)
