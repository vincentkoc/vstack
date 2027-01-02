# garden-ci

Trace a failed CI run to the first broken step and verify the fix without dropping checks.

Share the run link and failing commit. If ten jobs fail because one build never produced its artifact, the agent starts with that build and checks the repair against the original failure.

## Install

```bash
npx skills add vincentkoc/vstack --skill garden-ci -y
```

## Try it in your agent

> `/garden-ci` Use the linked main-branch run and its commit to reproduce the packaging failure. Show the first failing command and how to verify a fix.

[Back to the vstack README](https://github.com/vincentkoc/vstack#readme) · [Skill instructions](SKILL.md)
