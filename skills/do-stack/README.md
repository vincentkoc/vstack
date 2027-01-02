# do-stack

Split a specification into ordered pull requests and track their dependencies with vstack's `bin/vgoal`.

Start with the behavior you want and the checks each change must pass. The plan shows which PRs can proceed independently and which need an earlier change to land first.

## Install

```bash
npx skills add vincentkoc/vstack --skill do-stack -y
```

## Try it in your agent

> `/do-stack` Plan a stack for the attached CSV export spec against main. Separate the writer, CLI and docs, and give each PR a test. Stop before implementation.

[Back to the vstack README](https://github.com/vincentkoc/vstack#readme) · [Skill instructions](SKILL.md)
