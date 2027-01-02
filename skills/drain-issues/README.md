# drain-issues

Reproduce a batch of bug reports and queue confirmed fixes for later work in `bin/vgoal`.

Choose a repository, queue and batch size. Each report gets a reproduction attempt against a known revision. Confirmed bugs go to the fix queue with the steps another contributor needs to see the failure.

## Install

```bash
npx skills add vincentkoc/vstack --skill drain-issues -y
```

## Try it in your agent

> `/drain-issues` For this repo, take two reports from goal inbox as worker issues-1. Record reproductions and queue confirmed bugs under fixes. Leave GitHub unchanged.

[Back to the vstack README](https://github.com/vincentkoc/vstack#readme) · [Skill instructions](SKILL.md)
