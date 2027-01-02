# do-credentials

Use a configured [Keymaker](https://github.com/vincentkoc/keymaker) profile to give a single command just the credentials it needs.

Name the profile, the registered key and the command that needs it. Keep the value out of your prompt. If setup is incomplete, the agent reports what’s missing without exposing the secret.

## Install

```bash
npx skills add vincentkoc/vstack --skill do-credentials -y
```

## Try it in your agent

> `/do-credentials` Check whether the build profile is ready for the release job. Report missing setup without reading or printing secret values.

[Back to the vstack README](https://github.com/vincentkoc/vstack#readme) · [Skill instructions](SKILL.md)
