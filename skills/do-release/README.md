# do-release

Check a release against a specific commit and verify fresh installs separately from upgrades.

Name the version, commit and distribution channel. A preflight checks the changelog, signing setup and release holds. After publication, the agent reports whether new users can install and existing users can upgrade.

## Install

```bash
npx skills add vincentkoc/vstack --skill do-release -y
```

## Try it in your agent

> `/do-release` Run preflight only for v1.4.0 at the current HEAD. Check the package contents and list the install and upgrade tests still needed. Do not publish.

[Back to the vstack README](https://github.com/vincentkoc/vstack#readme) · [Skill instructions](SKILL.md)
