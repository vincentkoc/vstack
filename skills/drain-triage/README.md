# drain-triage

Sort a mixed GitHub backlog into a ranked `bin/vgoal` queue of distinct, small bug fixes.

Start here when reports and proposed fixes overlap. The agent groups related threads, flags work that needs a maintainer’s decision and identifies which bugs are ready for someone to reproduce.

## Install

```bash
npx skills add vincentkoc/vstack --skill drain-triage -y
```

## Try it in your agent

> `/drain-triage` Triage issues #12 and #18 and PR #23 in this repo for goal inbox. Group duplicates and rank the independent fixes. Do not close anything.

[Back to the vstack README](https://github.com/vincentkoc/vstack#readme) · [Skill instructions](SKILL.md)
