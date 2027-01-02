# garden-tests

Find tests that duplicate other coverage and show which cases still protect distinct behavior.

Two tests can cover the same lines but catch different mistakes. The agent compares what each test asserts and checks the remaining coverage before recommending which cases to keep.

## Install

```bash
npx skills add vincentkoc/vstack --skill garden-tests -y
```

## Try it in your agent

> `/garden-tests` Compare the parser tests at HEAD. Which cases catch the same regression? Show coverage before proposing any removals.

[Back to the vstack README](https://github.com/vincentkoc/vstack#readme) · [Skill instructions](SKILL.md)
