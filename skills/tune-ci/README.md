# tune-ci

Find where CI spends time and money, then compare savings against the checks contributors rely on.

Choose a workflow and a representative set of runs. The agent separates time spent waiting for a runner from time spent running jobs, so you can see whether a change would save minutes, money or both.

## Install

```bash
npx skills add vincentkoc/vstack --skill tune-ci -y
```

## Try it in your agent

> `/tune-ci` Compare queue time and runner minutes across the last 20 pull requests. Identify redundant builds without removing required checks.

[Back to the vstack README](https://github.com/vincentkoc/vstack#readme) · [Skill instructions](SKILL.md)
