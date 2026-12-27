---
name: do-worktree
description: Create, inspect, and close out managed Git worktrees from a verified healthy owner, check dependency reuse, and report explicit checkout and recovery outcomes.
disable-model-invocation: false
license: MIT
metadata:
  source: "https://github.com/vincentkoc/vstack"
---

# do-worktree

## Purpose

Create and close out linked Git worktrees safely from verified healthy owners, avoiding stale bases, raw clones, and orphaned checkouts.

## When to use

- Creating a task branch in a new worktree.
- Managing concurrent worktrees across repositories.
- Avoiding branches rooted at stale local `main` or `HEAD`.
- Closing out, retaining, cancelling, or diagnosing a task-owned worktree.

## Workflow

1. Identify the lifecycle producer.
   - Determine whether the tree belongs to shell GWT, a repository-native wrapper, or an application-owned workspace/sandbox projection.
   - Resolve repository identity, canonical owning checkout, Git common directory, and existing worktree registrations. A `.git` entry does not turn an application workspace into a personal GWT task.
   - Preserve dirty owner state and read the repository's worktree and dependency rules.
2. Inspect existing registrations before creating a checkout.
   - Reuse an existing task-owned worktree only when repository identity, branch, and ownership match. Never adopt another session's checkout.
3. Require a healthy owning checkout accepted by the installed wrapper.
   - Never bypass a shallow, promisor, or unsafe owner with raw Git worktree creation, copied repos, or ad hoc clones.
   - A wrapper refusal stops creation, not diagnosis. Repair the same verified owner within task scope, then let the wrapper recheck it. Report the concrete blocker if no qualified owner exists.
4. Resolve the managed root.
   - Use `gwt help` for capability discovery and `gwt root` for the configured managed root. Keep new worktrees under that root or the repository-native managed root, never arbitrary sibling or temp directories.
   - On servers, respect account-specific `DOTFILES_WORKTREES_ROOT`. Verify host policy, actual account home, physical path, mount, and permissions separately; `gwt root` reports a value, not an access boundary. Changing it neither moves existing trees nor redirects application allocators.
5. Verify download policy and base freshness.
   - Check download policy before any fetch. Use `GIT_NO_LAZY_FETCH=1` for ad-hoc inspections. Task-required additive fetch or unshallow is not GC, repacking, pruning, or consolidation.
   - Respect contention, suppress automatic maintenance/pruning, and preserve local branches, index, patches, and registrations.
   - Distinguish a verified current remote base from a cached local ref. Report staleness gaps instead of substituting a stale base silently.
6. Select the creation-time closeout route supported on this host.
   - `gwt new <branch> <start-point> --finish-managed` when required, requested, or backed by a qualified closeout route. Keep runtime `CODEX_THREAD_ID`, or set a stable task-specific `GWT_OWNER_ID` outside Codex.
   - Ordinary `gwt new <branch> <start-point>` where repository policy allows, keeping normal ownership, recovery, and non-force removal guards.
   - Repository-native wrapper commands for repo-owned lifecycles.
   - Finish enrollment is optional and creation-only. It records ownership and does not authorize removal. Never unenroll, recreate, relocate, or adopt an existing tree to bypass its record. Stop if the wrapper is unavailable or still refuses the repaired owner.
7. Verify the new checkout.
   - Confirm returned path, managed root, registration, owner, branch, and HEAD.
   - For enrolled worktrees, confirm `retirement_state` is `enrolled` (or run `gwt finish-status --worktree <path> --read-only`). On partial failure, inspect checkout, registration, and lock before retrying.
8. Verify dependency reuse under [Dependency Ownership](#dependency-ownership).
9. Keep scratch bounded.
   - Reuse one private gitignored directory inside the task worktree when available.
   - Read [task artifacts](references/task-artifacts.md) before retaining evidence, publishing large artifacts, or writing resumable phase/blocker state.
10. Respect repository-native lifecycles.
    - For OpenClaw, follow its current `AGENTS.md` and native review/release helpers; do not override exact-head or evidence rules here.
11. Finish with an explicit [Closeout](#closeout) outcome.

## Dependency Ownership

Inspect the source pin and actual installed package-manager metadata separately: lockfile compatibility, workspace dependency graph, patches, platform, linker layout, and resolved dependency paths. A matching store path or major version does not prove compatibility, and a root symlink may not satisfy every workspace package.

APFS copy-on-write package imports share storage without sharing a Git checkout; they are neither Git snapshots nor cleanup, and logical sizes do not establish physical reclaim. Follow repository dependency rules and shared-symlink guards; use the repository's approved proof route when an install is incompatible or missing.

## Closeout

Preserve [agent history](references/task-artifacts.md#agent-history-is-not-task-scratch); task closeout never makes Codex, Claude Code, or other agent history disposable.

After the last consumer exits, delete task scratch before signoff even when the checkout stays. Remove only empty parent directories you created with `rmdir`; never declare a shared parent disposable to clear an empty ignored directory.

Report exact path, branch, HEAD, owner, remaining work, and one explicit checkout outcome:

- `retained`: checkout kept, with reason and next owner or action.
- `blocked`: missing proof or permission and exact unblock action.
- `removed`: authorized removal verified both path and registration absent.
- `unknown`: incomplete removal result; reconcile read-only before recovery, never retry automatically.

Routine disposal and guard rules:

- Normal owner finalization disposes of routine task logs, test captures, proof archives, build output, and checkpoints once required validation and delivery (or explicit cancellation/supersession) complete. Protect unfinished source, live owners, credentials, other-owner data, shared dependencies, and release/customer deliverables.
- Keep one execution owner for finite tasks. Verify path/registration, Git state, owners/holders/locks, and shared dependencies, then use the installed native closeout route and verify the outcome.
- If native closeout defers removal, record the exact retry command, owner, and clearing condition. Claim automatic retry only when an installed consumer actually owns it.
- For superseded or cancelled work without a matching PR, use `gwt cancel --reason <text>` when the installed helper advertises it, then follow the qualified finalized-task closeout route if available.

Personal GWT completion and release rules:

- `gwt finish` applies only to explicitly enrolled `--finish-managed` worktrees. Verify current task/host authorization and deployed-helper qualification before calling finish, release, or removal. Report-only lifecycles remain report-only.
- Verify live PR state (ready for review or merged, never draft alone), repository, target, and published head match the task and checkout.
- Use `gwt finish --pr <full URL>` for a single PR. Current helpers include release in plain finish; older helpers require `--release` or `gwt release`. Every enrolled owner must complete and release against the same proof. Generic Stop hooks are turn-scoped attention only, never completion or release.
- Only an explicitly authorized foreground published-ready route may remove a present checkout before merge (for a single PR, `gwt rm <literal-path> --finalized` from the owning checkout once all owners released and no pins remain). Normal finish/release, worker, and missing-checkout routes still require merged proof.
- For later changes to an already-retired PR checkout, create a fresh continuation branch and distinct managed path from the verified published PR head; never re-enroll the retired path.
- Keep `gwt finish-pin --reason <reason>` while unfinished work or recovery needs the checkout; only the pin's owner clears it with `gwt finish-unpin --reason <reason>`, and owners must release afresh afterward.
- Multi-PR same-target dependencies: pass `--target <final branch>` and repeat `--wait-for <full PR URL>` (all must merge at recorded heads before removal).
- Stacked PRs targeting another PR's branch: apply the same authorization and helper-qualification gates, verify `gwt help` advertises `--stack-parent` (and `--finalized` when applicable), and repeat `--stack-parent <full PR URL>` for each immediate parent through the final branch. Follow the [native GWT closeout instructions](https://github.com/vincentkoc/dotfiles/blob/master/functions/gwt/README.md#completion-and-unattended-removal). Never retarget, omit a dependency, or bypass a native refusal.
- `gwt resume`, `gwt cd`, reuse via `gwt new`, sparse-profile changes, head/target/dependency changes, and pin changes invalidate prior releases. Never sign off for another owner.
- `gwt finish-status` reads recorded state; `gwt finish-check` refreshes proof without removal. On activated hosts, `gwt finish-check --all --apply --policy <absolute path>` handles pending departure. Remember that CWD, FD, or mapped holders still block removal.

Enrollment discrepancies and stranded creation locks:

- If a checkout expected to be finish-managed reports `not-enrolled`, retain it and diagnose. Never call managed finish on ordinary or repo-native trees or retrofit enrollment. Unenrolled tasks use ordinary non-force `gwt rm`; name only known disposable ignored roots with repeated `--discard-ignored <relative-root>`. Enrolled finalized tasks use `gwt rm <literal-path> --finalized` when qualified.
- For a stranded GWT creation-only lock, prefer the native recovery command. If none exists, explicit user approval for that exact lock permits one `git -C <owner> worktree unlock <literal-path>` followed by ordinary non-force `gwt rm <literal-path>` only after current proof confirms:
  1. `gwt finish-status` reports `not-enrolled`, the checkout is finalized, clean, merged or superseded, with no unfinished work or shared consumer.
  2. Canonical owner, registration, and exact lock identity match the known GWT creation operation.
  3. No active creator, lifecycle operation, checkout/admin holder, or recovery pin remains.
- Recheck lock identity and holder visibility immediately before unlock; any drift, live activity, or incomplete visibility retains the checkout. Verify path and admin registration absence and preservation of the owner and sibling trees afterward. This exception allows no manual lockfile/ledger edits, force removal, adoption, or blanket unlocks.

## Inputs

- Branch name (required).
- Optional start-point (branch, tag, or commit).
- Canonical owner checkout and configured managed root.

## Outputs

- New or reused linked worktree on the target branch.
- Verified owner, managed path, registration, branch, HEAD, remote freshness, and dependency status.
- Explicit `retained`, `blocked`, verified `removed`, or unresolved `unknown` outcome.

## Flow

```mermaid
stateDiagram-v2
    [*] --> ResolveOwnerAndRegistrations
    ResolveOwnerAndRegistrations --> ReuseOwnedCheckout: exact task ownership matches
    ResolveOwnerAndRegistrations --> QualifyOwner: new checkout needed
    QualifyOwner --> RepairSameOwner: authorized repair needed
    RepairSameOwner --> QualifyOwner: repair changes evidence
    QualifyOwner --> ReportBlocked: no qualified owner or unresolved refusal
    QualifyOwner --> ChooseLifecycle: healthy owner and verified base
    ChooseLifecycle --> CreateEnrolledWorktree: required, requested, or qualified finish route
    ChooseLifecycle --> CreateWithWrapper: ordinary permitted or repo-native lifecycle
    CreateEnrolledWorktree --> VerifyCheckoutAndDependencies: enrollment recorded
    CreateEnrolledWorktree --> ReportBlocked: creation or enrollment refuses
    CreateWithWrapper --> VerifyCheckoutAndDependencies
    CreateWithWrapper --> ReportBlocked: wrapper refuses
    ReuseOwnedCheckout --> VerifyCheckoutAndDependencies
    VerifyCheckoutAndDependencies --> DoTask: qualified or code-only work
    VerifyCheckoutAndDependencies --> ReportBlocked: required execution unavailable
    DoTask --> ReportRetained: report-only, missing authorization, or qualification
    DoTask --> RecordFinish: enrolled, PR complete, authorized, and qualified
    DoTask --> CancelOwner: superseded or cancelled without matching PR
    CancelOwner --> NativeCloseout: authorized and qualified finalized route
    CancelOwner --> ReportRetained: native closeout unavailable or blocker
    RecordFinish --> SignOffOwner: older helper requires explicit release
    RecordFinish --> EvaluateRelease: completion includes release
    SignOffOwner --> EvaluateRelease: supported explicit release
    EvaluateRelease --> ReportRetained: pending proof, owners, pins, or guard
    EvaluateRelease --> ReportRemoved: qualified native removal verified
    EvaluateRelease --> ReportUnknown: incomplete removal or missing readback
    EvaluateRelease --> NativeCloseout: authorized published-ready manual route
    DoTask --> RecoverCreationLock: unenrolled creation lock with approval and proof
    RecoverCreationLock --> ReportRemoved: recovery and non-force removal verified
    RecoverCreationLock --> ReportRetained: unsafe lock or refusal
    RecoverCreationLock --> ReportUnknown: incomplete removal
    DoTask --> NativeCloseout: ordinary, repo-native, or authorized finalized task
    NativeCloseout --> ReportCheckout: native admission and ownership checks pass
    NativeCloseout --> ReportRetained: concrete native admission blocker
    NativeCloseout --> ReportUnknown: incomplete removal or missing readback
    ReportBlocked --> [*]
    ReportRetained --> [*]
    ReportCheckout --> [*]
    ReportRemoved --> [*]
    ReportUnknown --> [*]
```
