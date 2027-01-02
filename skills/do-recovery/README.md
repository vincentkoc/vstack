# do-recovery

Identify a detached or interrupted agent session and plan how to resume it without losing work.

Share the last known project, pane or session ID. The agent checks what’s still running and shows which saved session it would resume, so you can avoid starting a second copy of the same task.

## Install

```bash
npx skills add vincentkoc/vstack --skill do-recovery -y
```

## Try it in your agent

> `/do-recovery` My Codex pane disappeared from the build window. Match the saved session to its checkout and show a recovery plan before restarting anything.

[Back to the vstack README](https://github.com/vincentkoc/vstack#readme) · [Skill instructions](SKILL.md)
