# drain-prs

Check a small batch of contributor bug fixes against the reported problems and repository rules before landing.

Choose a queue and limit the batch. For each PR, the agent checks that the bug exists before the patch and that the proposed change fixes it. Anything needing a design decision stays out of the batch.

## Install

```bash
npx skills add vincentkoc/vstack --skill drain-prs -y
```

## Try it in your agent

> `/drain-prs` As worker prs-1, review two candidates from this repo's vgoal queue bugfixes. Verify each fix and report blockers. Stop before merging.

[Back to the vstack README](https://github.com/vincentkoc/vstack#readme) · [Skill instructions](SKILL.md)
