# Principles

Short engineering rules referenced across skills, reviews, and PRs. Each file covers one rule.

- [enforce-up-the-ladder.md](enforce-up-the-ladder.md): push invariants into types, linters, and property or differential tests before relying on unit tests or comments.
- [explicit-state-machines.md](explicit-state-machines.md): model lifecycle states with tagged unions and explicit transitions instead of loose booleans.
- [property-and-diff-testing.md](property-and-diff-testing.md): test invariants and old-vs-new behavior on generated or real inputs, not only hand-picked examples.
- [no-comments.md](no-comments.md): keep license headers, public API docs, and external constraints; remove narration and encode internal rules in code.
- [subtract-before-adding.md](subtract-before-adding.md): delete dead code, duplicate paths, and stale flags before adding new layers.
- [fix-root-causes.md](fix-root-causes.md): fix the violated invariant at its owner instead of patching symptoms downstream.
- [prove-it-works.md](prove-it-works.md): bind claims to the exact revision, command output, and observed behavior.
- [no-metric-laundering.md](no-metric-laundering.md): keep workloads frozen, report errors and ranges, and prove the timed work ran.
- [guard-the-context-window.md](guard-the-context-window.md): load only the evidence needed for the current step and keep prompts and outputs compact.
- [pivot-on-plateau.md](pivot-on-plateau.md): stop repeating a stalled approach; change the hypothesis, measurement, or owner layer.
