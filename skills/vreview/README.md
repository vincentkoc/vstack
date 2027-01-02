# vreview

Get a read-only review of a change, ranked by the impact of each finding.

Tell the agent what the change is supposed to guarantee. Findings come in order of severity, with file locations, a concrete way the change could fail and a suggested fix for each issue.

## Install

```bash
npx skills add vincentkoc/vstack --skill vreview -y
```

## Try it in your agent

> `/vreview` Review this branch against main. Check whether cancelling an import leaves partial rows. Cite the relevant lines and missing tests without editing files.

[Back to the vstack README](https://github.com/vincentkoc/vstack#readme) · [Skill instructions](SKILL.md)
