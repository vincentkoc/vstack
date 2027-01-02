# garden-compat

Compare behavior across operating systems, architectures or runtimes before proposing a compatibility fix.

Specify the platforms and versions you support. The result separates combinations that passed, those that failed and those nobody could run, so a missing runner doesn’t look like a product regression.

## Install

```bash
npx skills add vincentkoc/vstack --skill garden-compat -y
```

## Try it in your agent

> `/garden-compat` Compare the CLI at HEAD on Linux x64 and macOS arm64 with Node 22. Mark untested combinations and propose a fix before editing.

[Back to the vstack README](https://github.com/vincentkoc/vstack#readme) · [Skill instructions](SKILL.md)
