# vbench

Check a performance claim by running the baseline and candidate on the same real inputs.

Provide the two revisions, a representative workload and the claim you want to check. The report includes the range of timings and any failed trials, so you can see whether the speedup holds across runs.

## Install

```bash
npx skills add vincentkoc/vstack --skill vbench -y
```

## Try it in your agent

> `/vbench` Test the claimed 2x import speedup on this branch against main. Use the attached dataset, verify identical row counts and report failed runs.

[Back to the vstack README](https://github.com/vincentkoc/vstack#readme) · [Skill instructions](SKILL.md)
