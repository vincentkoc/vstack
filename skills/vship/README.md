# vship

Take a focused change through PR checks, publication and merge, with verification tied to the exact commit.

Give the agent a clean branch or an open PR and say where to stop. You can ask for a readiness check alone, or authorize publication and merge once the checks pass on the reviewed commit.

## Install

```bash
npx skills add vincentkoc/vstack --skill vship -y
```

## Try it in your agent

> `/vship` Check whether this branch is ready for a PR against main. Verify HEAD and the required checks, then show the proposed title and body. Stop before pushing.

[Back to the vstack README](https://github.com/vincentkoc/vstack#readme) · [Skill instructions](SKILL.md)
