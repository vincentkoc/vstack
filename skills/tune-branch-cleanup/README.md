# tune-branch-cleanup

Audit an organization's merged branches and separate safe cleanup candidates from branches that still need review.

Name the organization and where to save the audit. For each branch, the report explains what proves it was merged or why it should stay. Review that list before approving any deletions.

## Install

```bash
npx skills add vincentkoc/vstack --skill tune-branch-cleanup -y
```

## Try it in your agent

> `/tune-branch-cleanup` Audit merged branches in our GitHub organization. Save the evidence in a local report and explain each exclusion. Do not delete anything.

[Back to the vstack README](https://github.com/vincentkoc/vstack#readme) · [Skill instructions](SKILL.md)
