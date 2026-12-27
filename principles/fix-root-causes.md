# Fix Root Causes

Fix a violated invariant at the module that owns it, not in each caller that trips over it.

Downstream patches look small at first, but they leak the bug into every sibling path and future caller. Special-case checks for one fixture or ID hide the real defect until another input breaks.

Before editing:

1. Trace the bad state back to the producer or boundary where it first became possible.
2. Check sibling callers, lifecycle hooks, error paths, and tests that share that owner.
3. Compare fixing the owner against adding a local workaround.

A workaround is acceptable only when the owner cannot be changed (for example, an external dependency or frozen protocol). Even then, contain it in one adapter boundary, document the external constraint, and cover the boundary with a test.

Do not patch a failing test by loosening assertions or adding defaults that mask broken data.
