# github-dedupe

Compare related GitHub issues and pull requests and recommend which thread should stay open.

Give the agent a handful of issue or PR links. It compares reproduction steps and affected code, then recommends a thread to keep and explains which reports still need a separate fix.

## Install

```bash
npx skills add vincentkoc/vstack --skill github-dedupe -y
```

## Try it in your agent

> `/github-dedupe` Compare issues #41 and #52 with PR #60 in this repository. Show whether the same fix covers both reports. Plan only.

[Back to the vstack README](https://github.com/vincentkoc/vstack#readme) · [Skill instructions](SKILL.md)
