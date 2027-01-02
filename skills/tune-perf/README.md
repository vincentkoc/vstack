# tune-perf

Profile a slow workload and keep an optimization only if the same workload gets faster without changing results.

Give the agent the command and input that feel slow. It measures where the time goes, tests one change and reports the before-and-after timings alongside a check that the result stayed correct.

## Install

```bash
npx skills add vincentkoc/vstack --skill tune-perf -y
```

## Try it in your agent

> `/tune-perf` Profile the CSV import benchmark at HEAD. Test one change at the biggest bottleneck and compare elapsed time and output with the baseline.

[Back to the vstack README](https://github.com/vincentkoc/vstack#readme) · [Skill instructions](SKILL.md)
