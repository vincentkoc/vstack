# tune-flaky-tests

Rank recurring failures across distinct runs and check whether a test can catch the regression it claims to cover.

Set a time window and name the suite. The agent groups failures by cause, counts distinct runs and checks whether a revised test catches a realistic fault that the original missed.

## Install

```bash
npx skills add vincentkoc/vstack --skill tune-flaky-tests -y
```

## Try it in your agent

> `/tune-flaky-tests` Review the last 30 main-branch runs for the checkout suite. Separate fixture failures from product bugs and show one regression the tests miss.

[Back to the vstack README](https://github.com/vincentkoc/vstack#readme) · [Skill instructions](SKILL.md)
