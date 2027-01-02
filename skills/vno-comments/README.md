# vno-comments

Replace comments that explain avoidable complexity with clearer code, while keeping required notices and API docs.

Point to a diff or directory. If a comment says a value must never be empty, the agent looks for a way to enforce that rule in the code. It keeps explanations of external constraints the code can’t express.

## Install

```bash
npx skills add vincentkoc/vstack --skill vno-comments -y
```

## Try it in your agent

> `/vno-comments` Review the comments in this diff. Replace narration with descriptive names and keep the license header and public API docs.

[Back to the vstack README](https://github.com/vincentkoc/vstack#readme) · [Skill instructions](SKILL.md)
