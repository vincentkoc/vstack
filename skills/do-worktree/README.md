# do-worktree

Create a separate Git checkout from a verified base and track who owns it through cleanup.

Give the new branch a name and choose its starting revision. The agent confirms the checkout path and commit, then reports whether dependencies are ready or need a separate setup step.

## Install

```bash
npx skills add vincentkoc/vstack --skill do-worktree -y
```

## Try it in your agent

> `/do-worktree` Use gwt to create docs/install from the latest verified origin/main. Report the checkout path and base commit, and leave my current changes alone.

[Back to the vstack README](https://github.com/vincentkoc/vstack#readme) · [Skill instructions](SKILL.md)
