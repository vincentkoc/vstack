# tune-skills

Use selected agent runs to find repeated mistakes and test whether clearer skill instructions prevent them.

Start with a few redacted examples where the agent picked the wrong skill or missed a step. The agent turns them into repeatable cases and tests whether the revised wording changes the outcome.

## Install

```bash
npx skills add vincentkoc/vstack --skill tune-skills -y
```

## Try it in your agent

> `/tune-skills` Use these five redacted run summaries to find a recurring mistake in the release skill. Propose one edit and a replay test before changing it.

[Back to the vstack README](https://github.com/vincentkoc/vstack#readme) · [Skill instructions](SKILL.md)
