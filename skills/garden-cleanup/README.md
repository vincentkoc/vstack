# garden-cleanup

Remove obsolete code in one subsystem while preserving its public behavior.

Name a subsystem and the behavior that must stay intact. The agent checks callers before removing a path and reports what it kept when it couldn’t rule out a dependency.

## Install

```bash
npx skills add vincentkoc/vstack --skill garden-cleanup -y
```

## Try it in your agent

> `/garden-cleanup` Check the legacy CSV adapter at HEAD for remaining callers. Remove it only if unused and run the import tests.

[Back to the vstack README](https://github.com/vincentkoc/vstack#readme) · [Skill instructions](SKILL.md)
