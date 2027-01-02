# garden-security

Fix a reported security issue and verify that the corrected behavior holds.

Start with an existing alert and describe the behavior you expect. The agent ties the correction to a regression check, using safe test data to show that the reported problem no longer occurs.

## Install

```bash
npx skills add vincentkoc/vstack --skill garden-security -y
```

## Try it in your agent

> `/garden-security` For the attached log-redaction alert at HEAD, make sure the logger masks sensitive fields. Verify the correction with dummy data only.

[Back to the vstack README](https://github.com/vincentkoc/vstack#readme) · [Skill instructions](SKILL.md)
