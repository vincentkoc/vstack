# tune-hillclimb

Run a bounded [autoresearch-swarm](https://github.com/vincentkoc/autoresearch-swarm) experiment against a fixed workload and correctness checks.

Pick a metric, a set of files the agent can edit and a trial budget. Every candidate runs against the same inputs. The experiment log shows which changes helped, failed or produced incorrect results.

## Install

```bash
npx skills add vincentkoc/vstack --skill tune-hillclimb -y
```

## Try it in your agent

> `/tune-hillclimb` At HEAD, try five changes to src/parser on the same benchmark corpus. Minimize median parse time and reject any change that alters output.

[Back to the vstack README](https://github.com/vincentkoc/vstack#readme) · [Skill instructions](SKILL.md)
