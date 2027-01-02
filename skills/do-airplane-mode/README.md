# do-airplane-mode

Find out what you can still run offline and which steps would fetch data.

Before a flight, name the branch and the command you plan to run. The agent checks which Git objects and dependencies are already on disk and lists anything you still need to download.

## Install

```bash
npx skills add vincentkoc/vstack --skill do-airplane-mode -y
```

## Try it in your agent

> `/do-airplane-mode` I'm on a metered Linux connection. Can I build this branch from the local Git and dependency caches? Check only, without downloading anything.

[Back to the vstack README](https://github.com/vincentkoc/vstack#readme) · [Skill instructions](SKILL.md)
