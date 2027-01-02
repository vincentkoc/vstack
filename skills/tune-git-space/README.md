# tune-git-space

Measure where Git stores duplicate data and weigh space savings against checkout speed.

Start with a checkout or build host and describe the work it needs to support. The report weighs disk savings against the extra downloads and startup time you might pay on the next build.

## Install

```bash
npx skills add vincentkoc/vstack --skill tune-git-space -y
```

## Try it in your agent

> `/tune-git-space` Measure this repository's object store and linked worktrees. Estimate what each cleanup option would save without pruning anything.

[Back to the vstack README](https://github.com/vincentkoc/vstack#readme) · [Skill instructions](SKILL.md)
