# do-slicing

Map a large codebase into reviewable changes using the actual callers, dependencies and tests.

Use this when a feature spans too many files to review at once. The agent groups related code and ranks possible starting points, with the files and dependencies behind each suggestion.

## Install

```bash
npx skills add vincentkoc/vstack --skill do-slicing -y
```

## Try it in your agent

> `/do-slicing` Map the import pipeline at HEAD into three reviewable changes. Show the files, tests and dependencies for each. Leave the code alone.

[Back to the vstack README](https://github.com/vincentkoc/vstack#readme) · [Skill instructions](SKILL.md)
