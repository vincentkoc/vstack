"""Unit and seeded property tests for scripts/vgoal_store.py and bin/vgoal."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import random
import sqlite3
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
SCRIPTS_DIR = ROOT / "scripts"
BIN_VGOAL = ROOT / "bin" / "vgoal"
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

from vgoal_store import (
    ALLOWED_TRANSITIONS,
    BRIEF_MAX_LINES,
    BlockerKind,
    GoalCompletedError,
    GoalMode,
    GoalNotFoundError,
    GoalState,
    InvalidTransitionError,
    QueueItemNotFoundError,
    QueueStatus,
    RevisionConflictError,
    VGoalError,
    VGoalStore,
    paths_overlap,
)


def _allowed_db_files(db_path: Path) -> set[str]:
    name = db_path.name
    return {name, f"{name}-wal", f"{name}-shm"}


class VGoalStoreUnitTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.tmpdir = Path(self._tmp.name)
        self.db_path = self.tmpdir / ".vgoal" / "state.sqlite"
        self.store = VGoalStore(self.db_path)

    def tearDown(self) -> None:
        self.store.close()
        self._tmp.cleanup()

    def _run_cli(self, *args: str, env: dict[str, str] | None = None, cwd: Path | None = None) -> subprocess.CompletedProcess[str]:
        merged_env = os.environ.copy()
        if env is not None:
            merged_env.update(env)
        return subprocess.run(
            [str(BIN_VGOAL), *args],
            cwd=cwd or self.tmpdir,
            env=merged_env,
            capture_output=True,
            text=True,
            check=False,
        )

    def _advance_to_complete(self, goal_id: str) -> int:
        rev = self.store.get_goal(goal_id).revision
        for state in (
            GoalState.SLICE,
            GoalState.EXECUTE,
            GoalState.VERIFY,
            GoalState.LAND_CHECKPOINT,
            GoalState.COMPLETE,
        ):
            goal = self.store.transition(
                goal_id=goal_id,
                to_state=state,
                expected_revision=rev,
            )
            rev = goal.revision
        return rev

    def test_enums_and_schema_pragmas(self) -> None:
        self.assertEqual([m.value for m in GoalMode], ["foreground", "background", "ambient"])
        self.assertEqual(
            [m.value for m in GoalState],
            [
                "SETUP_FREEZE",
                "SLICE",
                "EXECUTE",
                "VERIFY",
                "LAND_CHECKPOINT",
                "PIVOT",
                "BLOCKED_GATE",
                "COMPLETE",
            ],
        )
        self.assertEqual(
            [m.value for m in BlockerKind],
            [
                "rate_limit_tokens",
                "rate_limit_github",
                "disk_space",
                "auth_cred",
                "ci_queue",
                "owner_decision",
                "external_dep",
                "tool_error",
            ],
        )
        self.assertEqual(
            [m.value for m in QueueStatus],
            ["pending", "claimed", "merged", "skipped", "blocked"],
        )
        conn = sqlite3.connect(self.db_path)
        try:
            tables = {
                row[0]
                for row in conn.execute(
                    "SELECT name FROM sqlite_master WHERE type='table'"
                ).fetchall()
            }
            self.assertTrue(
                {"goals", "queue_items", "dead_ends", "receipts", "blockers", "events"}.issubset(
                    tables
                )
            )
            mode = conn.execute("PRAGMA journal_mode").fetchone()[0]
            self.assertEqual(mode.lower(), "wal")
        finally:
            conn.close()
        self.assertEqual(
            self.store._conn.execute("PRAGMA foreign_keys").fetchone()[0], 1
        )
        self.assertEqual(
            self.store._conn.execute("PRAGMA busy_timeout").fetchone()[0], 5000
        )
        self.assertTrue(set(p.name for p in self.db_path.parent.iterdir()).issubset(_allowed_db_files(self.db_path)))

    def test_invalid_transitions_and_cas_conflicts(self) -> None:
        goal = self.store.init_goal(
            goal_id="g-cas",
            title="CAS test",
            baseline_sha="abc1234",
            finish_line="All checks green",
        )
        self.assertEqual(goal.state, GoalState.SETUP_FREEZE)
        self.assertEqual(goal.revision, 1)

        with self.assertRaises(InvalidTransitionError):
            self.store.transition(
                goal_id="g-cas",
                to_state=GoalState.COMPLETE,
                expected_revision=goal.revision,
            )

        with self.assertRaises(InvalidTransitionError):
            self.store.transition(
                goal_id="g-cas",
                to_state=GoalState.VERIFY,
                expected_revision=goal.revision,
            )

        goal2 = self.store.transition(
            goal_id="g-cas",
            to_state=GoalState.SLICE,
            expected_revision=1,
        )
        self.assertEqual(goal2.revision, 2)

        with self.assertRaises(RevisionConflictError):
            self.store.transition(
                goal_id="g-cas",
                to_state=GoalState.EXECUTE,
                expected_revision=1,
            )

        with self.assertRaises(RevisionConflictError):
            self.store.resume(
                goal_id="g-cas",
                expected_revision=1,
                tokens_used=100,
            )

        with self.assertRaises(RevisionConflictError):
            self.store.block(
                goal_id="g-cas",
                kind=BlockerKind.CI_QUEUE,
                detail="runners full",
                expected_revision=1,
            )

    def test_complete_is_strictly_terminal(self) -> None:
        self.store.init_goal(
            goal_id="g-done",
            title="Terminal test",
            baseline_sha="deadbeef",
            finish_line="Shipped",
        )
        rev = self._advance_to_complete("g-done")

        with self.assertRaises(GoalCompletedError) as ctx:
            self.store.resume(goal_id="g-done", expected_revision=rev)
        self.assertIn("already complete — kick back to owner", str(ctx.exception))

        for target in GoalState:
            with self.assertRaises(GoalCompletedError):
                self.store.transition(
                    goal_id="g-done",
                    to_state=target,
                    expected_revision=rev,
                )

        with self.assertRaises(GoalCompletedError):
            self.store.block(
                goal_id="g-done",
                kind=BlockerKind.OWNER_DECISION,
                detail="cannot block completed goal",
            )
        with self.assertRaises(GoalCompletedError):
            self.store.queue_add(goal_id="g-done", title="late slice")
        with self.assertRaises(GoalCompletedError):
            self.store.queue_claim(goal_id="g-done", worker_id="w1")
        with self.assertRaises(GoalCompletedError):
            self.store.add_dead_end(
                goal_id="g-done",
                summary="late error",
                error_signature="sig-late",
            )
        self.assertEqual(self.store.get_goal("g-done").state, GoalState.COMPLETE)
        self.assertEqual(self.store.get_goal("g-done").revision, rev)

    def test_monotonic_accounting_across_resume(self) -> None:
        goal = self.store.init_goal(
            goal_id="g-mono",
            title="Accounting test",
            baseline_sha="1111111",
            finish_line="Done",
        )
        goal = self.store.transition(
            goal_id="g-mono",
            to_state=GoalState.SLICE,
            expected_revision=goal.revision,
            tokens_used=1200,
            active_seconds=45.5,
        )
        goal = self.store.resume(
            goal_id="g-mono",
            expected_revision=goal.revision,
            active_run_id="run-2",
            tokens_used=300,
            active_seconds=10.0,
        )
        self.assertEqual(goal.tokens_used, 1200)
        self.assertEqual(goal.active_seconds, 45.5)
        self.assertEqual(goal.active_run_id, "run-2")

        goal = self.store.resume(
            goal_id="g-mono",
            expected_revision=goal.revision,
            tokens_used=0,
            active_seconds=0.0,
        )
        self.assertEqual(goal.tokens_used, 1200)
        self.assertEqual(goal.active_seconds, 45.5)

        goal = self.store.resume(
            goal_id="g-mono",
            expected_revision=goal.revision,
            tokens_used=2500,
            active_seconds=90.25,
        )
        self.assertEqual(goal.tokens_used, 2500)
        self.assertEqual(goal.active_seconds, 90.25)

        with self.assertRaises(ValueError):
            self.store.resume(
                goal_id="g-mono",
                expected_revision=goal.revision,
                tokens_used=-1,
            )
        with self.assertRaises(ValueError):
            self.store.resume(
                goal_id="g-mono",
                expected_revision=goal.revision,
                active_seconds=-0.5,
            )

    def test_blockers_rate_limits_and_selective_clearing(self) -> None:
        goal = self.store.init_goal(
            goal_id="g-rl",
            title="Rate limits",
            baseline_sha="2222222",
            finish_line="Complete after resets",
        )
        goal = self.store.transition(
            goal_id="g-rl", to_state=GoalState.SLICE, expected_revision=goal.revision
        )
        goal = self.store.transition(
            goal_id="g-rl", to_state=GoalState.EXECUTE, expected_revision=goal.revision
        )

        goal, b1 = self.store.block(
            goal_id="g-rl",
            kind=BlockerKind.RATE_LIMIT_GITHUB,
            detail="secondary rate limit hit",
            reset_at="2026-12-27T18:30:00Z",
        )
        self.assertEqual(goal.state, GoalState.BLOCKED_GATE)
        self.assertTrue(b1.active)
        self.assertEqual(b1.kind, BlockerKind.RATE_LIMIT_GITHUB)

        goal, b2 = self.store.block(
            goal_id="g-rl",
            kind=BlockerKind.RATE_LIMIT_TOKENS,
            detail="provider token bucket exhausted",
            reset_at="2026-12-27T19:00:00Z",
        )
        self.assertEqual(goal.state, GoalState.BLOCKED_GATE)
        self.assertTrue(b2.active)

        goal = self.store.resume(
            goal_id="g-rl",
            expected_revision=goal.revision,
            clear_blocker_kind=BlockerKind.RATE_LIMIT_GITHUB,
        )
        self.assertEqual(goal.state, GoalState.BLOCKED_GATE)
        active = [b for b in self.store.status("g-rl").blockers if b.active]
        self.assertEqual([b.kind for b in active], [BlockerKind.RATE_LIMIT_TOKENS])

        goal = self.store.resume(
            goal_id="g-rl",
            expected_revision=goal.revision,
            clear_blocker_kind=BlockerKind.RATE_LIMIT_TOKENS,
        )
        self.assertEqual(goal.state, GoalState.EXECUTE)
        active = [b for b in self.store.status("g-rl").blockers if b.active]
        self.assertEqual(active, [])

    def test_paused_queue_refuses_claim_and_early_exit_without_partial_writes(self) -> None:
        self.store.init_goal(goal_id="held", title="queue", baseline_sha="abc", finish_line="done")
        item = self.store.queue_add(goal_id="held", title="next", paths=["a"])
        self.store.block(goal_id="held", kind="owner_decision", detail="review")
        goal, _ = self.store.block(goal_id="held", kind="ci_queue", detail="waiting")
        before = self.store.status("held")
        with VGoalStore(self.db_path) as worker:
            with self.assertRaisesRegex(InvalidTransitionError, "paused"):
                worker.queue_claim(goal_id="held", worker_id="second")
            self.assertNotIn("Next #", worker.brief("held"))
        with self.assertRaisesRegex(InvalidTransitionError, "active blocker"):
            self.store.transition(
                goal_id="held", to_state="EXECUTE", expected_revision=goal.revision
            )
        with self.assertRaisesRegex(InvalidTransitionError, "active blocker"):
            self.store.resume(
                goal_id="held", to_state="EXECUTE", expected_revision=goal.revision,
                clear_blocker_kind="ci_queue",
            )
        self.assertEqual(self.store.status("held"), before)
        self.store.resume(
            goal_id="held", to_state="EXECUTE", expected_revision=goal.revision,
            clear_blockers=True,
        )
        self.assertIn("Next #", self.store.brief("held"))
        claimed = self.store.queue_claim(goal_id="held", worker_id="first")
        self.assertEqual(claimed.item_id, item.item_id)

    def test_manual_pause_and_legacy_active_blocker_prevent_dispatch(self) -> None:
        goal = self.store.init_goal(
            goal_id="gate", title="queue", baseline_sha="abc", finish_line="done"
        )
        self.store.transition(
            goal_id="gate", to_state="BLOCKED_GATE", expected_revision=goal.revision
        )
        self.store.queue_add(goal_id="gate", title="pending")
        with self.assertRaises(InvalidTransitionError):
            self.store.queue_claim(goal_id="gate", worker_id="w")
        goal, _ = self.store.block(goal_id="gate", kind="owner_decision", detail="review")
        # Earlier versions could leave a live blocker behind on an explicit transition.
        self.store._conn.execute("UPDATE goals SET state = 'SLICE' WHERE goal_id = 'gate'")
        with self.assertRaises(InvalidTransitionError):
            self.store.queue_claim(goal_id="gate", worker_id="w")
        with self.assertRaises(InvalidTransitionError):
            self.store.transition(goal_id="gate", to_state="EXECUTE", expected_revision=goal.revision)
        self.assertNotIn("Next #", self.store.brief("gate"))
        self.store.resume(goal_id="gate", clear_blockers=True, expected_revision=goal.revision)
        self.assertIsNotNone(self.store.queue_claim(goal_id="gate", worker_id="w"))

    def test_status_and_brief_use_one_snapshot_during_concurrent_block(self) -> None:
        for view in ("status", "brief"):
            with self.subTest(view=view), VGoalStore(self.db_path) as writer:
                writer.init_goal(goal_id=view, title="queue", baseline_sha="abc", finish_line="done")
                writer.queue_add(goal_id=view, title="pending")
                read = getattr(self.store, view)
                before = read(view)
                commits = []

                def interleave(sql: str) -> None:
                    if not commits and "FROM queue_items" in sql:
                        commits.append(writer.block(goal_id=view, kind="ci_queue", detail="wait"))

                self.store._conn.set_trace_callback(interleave)
                try:
                    during = read(view)
                finally:
                    self.store._conn.set_trace_callback(None)
                self.assertEqual(len(commits), 1)
                self.assertEqual(during, before)
                self.assertNotEqual(read(view), before)
                self.assertFalse(self.store._conn.in_transaction)

    def test_brief_reads_only_visible_history_and_status_remains_complete(self) -> None:
        self.store.init_goal(goal_id="long", title="queue", baseline_sha="abc", finish_line="done")
        item = self.store.queue_add(goal_id="long", title="slice")
        self.store.queue_complete(goal_id="long", item_id=item.item_id, note="recorded")
        for i in range(12):
            self.store.add_dead_end(goal_id="long", summary=f"case-{i}", error_signature=f"sig-{i}")
            self.store.block(goal_id="long", kind="ci_queue", detail=f"wait-{i}")
        queries = []
        self.store._conn.set_trace_callback(queries.append)
        try:
            brief = self.store.brief("long")
        finally:
            self.store._conn.set_trace_callback(None)
        self.assertIn("case-4", brief)
        self.assertNotIn("case-3", brief)
        self.assertIn("wait-7", brief)
        self.assertNotIn("wait-6", brief)
        sql = " ".join(queries).lower()
        self.assertNotIn("from events", sql)
        self.assertNotIn("from receipts", sql)
        self.assertRegex(sql, r"from dead_ends[^;]*?limit 8")
        self.assertRegex(sql, r"from blockers[^;]*?limit 5")
        full = self.store.status("long")
        self.assertEqual((len(full.blockers), len(full.dead_ends), len(full.receipts)), (12, 12, 1))
        self.assertEqual(len(full.events), 13)

    def test_dead_end_deduplication_and_brief_cap(self) -> None:
        self.store.init_goal(
            goal_id="g-de-1",
            title="Dead end goal 1",
            baseline_sha="3333333",
            finish_line="Clean run",
        )
        self.store.init_goal(
            goal_id="g-de-2",
            title="Dead end goal 2",
            baseline_sha="3333333",
            finish_line="Clean run",
        )
        first = self.store.add_dead_end(
            goal_id="g-de-1",
            summary="Retry with --force timed out",
            error_signature="TIMEOUT_FORCE_PUSH",
        )
        self.assertTrue(first.created)
        dup = self.store.add_dead_end(
            goal_id="g-de-1",
            summary="Different wording same sig",
            error_signature="TIMEOUT_FORCE_PUSH",
        )
        self.assertFalse(dup.created)
        self.assertEqual(dup.revision, first.revision)
        self.assertEqual(dup.dead_end.id, first.dead_end.id)
        self.assertEqual(dup.dead_end.summary, "Retry with --force timed out")

        other = self.store.add_dead_end(
            goal_id="g-de-2",
            summary="Same sig on another goal",
            error_signature="TIMEOUT_FORCE_PUSH",
        )
        self.assertTrue(other.created)

        for idx in range(12):
            self.store.add_dead_end(
                goal_id="g-de-1",
                summary=f"Attempt {idx} failed cleanly",
                error_signature=f"ERR_{idx}",
            )
        for idx in range(8):
            self.store.queue_add(
                goal_id="g-de-1",
                title=f"Slice {idx}",
                paths=[f"pkg/mod_{idx}.py"],
            )
            self.store.queue_claim(goal_id="g-de-1", worker_id=f"w{idx}")
        self.store.block(
            goal_id="g-de-1",
            kind=BlockerKind.DISK_SPACE,
            detail="low space on scratch",
        )
        card = self.store.brief("g-de-1")
        lines = card.splitlines()
        self.assertLessEqual(len(lines), BRIEF_MAX_LINES)
        self.assertIn("ERR_11", card)
        self.assertNotIn("ERR_0]", card)
        self.assertIn("disk_space", card)
        self.assertIn("3333333", card)

    def test_paths_overlap_helper(self) -> None:
        self.assertTrue(paths_overlap("scripts/a.py", "./scripts//a.py"))
        self.assertTrue(paths_overlap("scripts", "scripts/sub/file.py"))
        self.assertTrue(paths_overlap("scripts/sub/file.py", "scripts/"))
        self.assertTrue(paths_overlap(".", "anything/here.py"))
        self.assertFalse(paths_overlap("scripts/foo", "scripts/foobar.py"))
        self.assertFalse(paths_overlap("a/b.py", "a/c.py"))

    def test_queue_dependencies_path_isolation_and_receipts(self) -> None:
        self.store.init_goal(
            goal_id="g-q",
            title="Stacked PR queue",
            baseline_sha="4444444",
            finish_line="All stacked PRs merged",
        )
        q1 = self.store.queue_add(
            goal_id="g-q",
            item_id="q1",
            title="Core schema",
            paths=["./scripts/core/"],
        )
        q2 = self.store.queue_add(
            goal_id="g-q",
            item_id="q2",
            title="Overlapping core patch",
            paths=["scripts/core/schema.py"],
        )
        q3 = self.store.queue_add(
            goal_id="g-q",
            item_id="q3",
            title="Disjoint sibling patch",
            paths=["scripts/core_utils/helper.py"],
        )
        q4 = self.store.queue_add(
            goal_id="g-q",
            item_id="q4",
            title="Depends on q1 and q3",
            depends_on=["q1", "q3"],
            paths=["tests/integration.py"],
        )
        self.assertEqual((q1.seq, q2.seq, q3.seq, q4.seq), (1, 2, 3, 4))

        with self.assertRaises(QueueItemNotFoundError):
            self.store.queue_add(
                goal_id="g-q",
                item_id="q-bad",
                title="Bad dep",
                depends_on=["does-not-exist"],
            )
        with self.assertRaises(ValueError):
            self.store.queue_add(
                goal_id="g-q",
                item_id="q-self",
                title="Self dep",
                depends_on=["q-self"],
            )
        with self.assertRaises(VGoalError):
            self.store.queue_add(
                goal_id="g-q",
                item_id="q1",
                title="Dup id",
            )

        c1 = self.store.queue_claim(goal_id="g-q", worker_id="w1")
        self.assertIsNotNone(c1)
        self.assertEqual(c1.item_id, "q1")

        c2 = self.store.queue_claim(goal_id="g-q", worker_id="w2")
        self.assertIsNotNone(c2)
        self.assertEqual(c2.item_id, "q3")

        self.assertIsNone(self.store.queue_claim(goal_id="g-q", worker_id="w3"))

        done_q1 = self.store.queue_complete(
            goal_id="g-q",
            item_id="q1",
            worker_id="w1",
            status=QueueStatus.MERGED,
            head_sha="h111",
            merge_sha="m111",
            pr_url="https://github.com/org/repo/pull/1",
            check_cmd="python3 -m unittest",
            exit_code=0,
            note="green",
        )
        self.assertEqual(done_q1.status, QueueStatus.MERGED)
        with self.assertRaises(InvalidTransitionError):
            self.store.queue_complete(
                goal_id="g-q",
                item_id="q1",
                status=QueueStatus.SKIPPED,
            )

        c3 = self.store.queue_claim(goal_id="g-q", worker_id="w3")
        self.assertIsNotNone(c3)
        self.assertEqual(c3.item_id, "q2")

        self.assertIsNone(self.store.queue_claim(goal_id="g-q", worker_id="w4"))
        self.store.queue_complete(
            goal_id="g-q",
            item_id="q3",
            worker_id="w2",
            status=QueueStatus.SKIPPED,
        )
        self.assertIsNone(self.store.queue_claim(goal_id="g-q", worker_id="w4"))

        receipts = self.store.status("g-q").receipts
        self.assertEqual(len(receipts), 1)
        self.assertEqual(receipts[0].merge_sha, "m111")
        self.assertEqual(receipts[0].exit_code, 0)

    def test_concurrent_queue_claim_isolation(self) -> None:
        self.store.init_goal(
            goal_id="g-conc",
            title="Concurrent claim test",
            baseline_sha="5555555",
            finish_line="No double claims",
        )
        for i in range(6):
            self.store.queue_add(
                goal_id="g-conc",
                item_id=f"c{i}",
                title=f"Item {i}",
                paths=["shared/dir"] if i < 3 else [f"isolated/f{i}.py"],
            )

        def claim(worker_num: int) -> str | None:
            with VGoalStore(self.db_path) as worker_store:
                item = worker_store.queue_claim(
                    goal_id="g-conc",
                    worker_id=f"worker-{worker_num}",
                )
                return item.item_id if item is not None else None

        with ThreadPoolExecutor(max_workers=6) as pool:
            results = list(pool.map(claim, range(6)))

        claimed = [r for r in results if r is not None]
        self.assertEqual(len(claimed), len(set(claimed)))
        self.assertEqual(sum(1 for cid in claimed if cid in {"c0", "c1", "c2"}), 1)
        self.assertEqual(set(claimed) & {"c3", "c4", "c5"}, {"c3", "c4", "c5"})

    def test_cli_end_to_end_and_env_default_db(self) -> None:
        env_db = self.tmpdir / "custom" / "vgoal.sqlite"
        env = {"VGOAL_DB": str(env_db)}

        res = self._run_cli(
            "init",
            "--goal-id",
            "cli-1",
            "--title",
            "CLI workflow",
            "--pack",
            "core",
            "--mode",
            "background",
            "--repo",
            "org/repo",
            "--baseline-sha",
            "deadbeef",
            "--finish-line",
            "All CLI checks pass",
            "--json",
            env=env,
        )
        self.assertEqual(res.returncode, 0, res.stderr)
        goal = json.loads(res.stdout)
        self.assertEqual(goal["state"], "SETUP_FREEZE")
        self.assertEqual(goal["revision"], 1)

        res = self._run_cli(
            "queue-add",
            "--goal-id",
            "cli-1",
            "--item-id",
            "p1",
            "--title",
            "First slice",
            "--path",
            "src/a.py",
            "--json",
            env=env,
        )
        self.assertEqual(res.returncode, 0, res.stderr)
        res = self._run_cli(
            "queue-add",
            "--goal-id",
            "cli-1",
            "--item-id",
            "p2",
            "--title",
            "Second slice",
            "--depends-on",
            "p1",
            "--path",
            "src/b.py",
            "--json",
            env=env,
        )
        self.assertEqual(res.returncode, 0, res.stderr)

        res = self._run_cli(
            "queue-claim",
            "--goal-id",
            "cli-1",
            "--worker-id",
            "agent-1",
            "--json",
            env=env,
        )
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertEqual(json.loads(res.stdout)["claimed"]["item_id"], "p1")

        res = self._run_cli(
            "queue-complete",
            "--goal-id",
            "cli-1",
            "--item-id",
            "p1",
            "--status",
            "merged",
            "--head-sha",
            "aaa111",
            "--merge-sha",
            "bbb222",
            "--pr-url",
            "https://github.com/org/repo/pull/10",
            "--check-cmd",
            "pytest",
            "--exit-code",
            "0",
            "--json",
            env=env,
        )
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertEqual(json.loads(res.stdout)["status"], "merged")

        res = self._run_cli(
            "dead-end",
            "--goal-id",
            "cli-1",
            "--summary",
            "Flaky mirror",
            "--error-signature",
            "MIRROR_503",
            "--json",
            env=env,
        )
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertTrue(json.loads(res.stdout)["created"])

        res = self._run_cli(
            "dead-end",
            "--goal-id",
            "cli-1",
            "--summary",
            "Flaky mirror repeat",
            "--error-signature",
            "MIRROR_503",
            "--json",
            env=env,
        )
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertFalse(json.loads(res.stdout)["created"])

        rev = json.loads(
            self._run_cli("status", "--goal-id", "cli-1", "--json", env=env).stdout
        )["goal"]["revision"]

        res = self._run_cli(
            "transition",
            "--goal-id",
            "cli-1",
            "--to",
            "SLICE",
            "--expected-revision",
            str(rev),
            "--tokens-used",
            "500",
            "--active-seconds",
            "12.5",
            "--json",
            env=env,
        )
        self.assertEqual(res.returncode, 0, res.stderr)
        rev = json.loads(res.stdout)["revision"]

        stale = self._run_cli(
            "transition",
            "--goal-id",
            "cli-1",
            "--to",
            "EXECUTE",
            "--expected-revision",
            str(rev - 1),
            env=env,
        )
        self.assertEqual(stale.returncode, 2)
        self.assertIn("revision conflict", stale.stderr)

        res = self._run_cli(
            "block",
            "--goal-id",
            "cli-1",
            "--kind",
            "rate_limit_github",
            "--detail",
            "api limit",
            "--reset-at",
            "2026-12-27T19:00:00Z",
            "--json",
            env=env,
        )
        self.assertEqual(res.returncode, 0, res.stderr)
        rev = json.loads(res.stdout)["goal"]["revision"]

        res = self._run_cli(
            "resume",
            "--goal-id",
            "cli-1",
            "--expected-revision",
            str(rev),
            "--tokens-used",
            "100",
            "--active-seconds",
            "2.0",
            "--clear-blockers",
            "--json",
            env=env,
        )
        self.assertEqual(res.returncode, 0, res.stderr)
        resumed = json.loads(res.stdout)
        self.assertEqual(resumed["state"], "SLICE")
        self.assertEqual(resumed["tokens_used"], 500)
        self.assertEqual(resumed["active_seconds"], 12.5)
        rev = resumed["revision"]

        for state in ("EXECUTE", "VERIFY", "LAND_CHECKPOINT", "COMPLETE"):
            step = self._run_cli(
                "transition",
                "--goal-id",
                "cli-1",
                "--to",
                state,
                "--expected-revision",
                str(rev),
                "--json",
                env=env,
            )
            self.assertEqual(step.returncode, 0, step.stderr)
            rev = json.loads(step.stdout)["revision"]

        refused = self._run_cli(
            "resume",
            "--goal-id",
            "cli-1",
            "--expected-revision",
            str(rev),
            env=env,
        )
        self.assertEqual(refused.returncode, 2)
        self.assertIn("already complete — kick back to owner", refused.stderr)

        brief = self._run_cli("brief", "--goal-id", "cli-1", env=env)
        self.assertEqual(brief.returncode, 0, brief.stderr)
        self.assertLessEqual(len(brief.stdout.splitlines()), BRIEF_MAX_LINES)
        self.assertIn("deadbeef", brief.stdout)
        self.assertIn("MIRROR_503", brief.stdout)

        listing = self._run_cli("status", "--json", env=env)
        self.assertEqual(listing.returncode, 0, listing.stderr)
        self.assertEqual(len(json.loads(listing.stdout)["goals"]), 1)

        listing_text = self._run_cli("status", env=env)
        self.assertEqual(listing_text.returncode, 0, listing_text.stderr)
        self.assertIn("cli-1: state=COMPLETE", listing_text.stdout)

        self.assertTrue(
            {p.name for p in env_db.parent.iterdir()}.issubset(_allowed_db_files(env_db))
        )

    def test_missing_goal_raises(self) -> None:
        with self.assertRaises(GoalNotFoundError):
            self.store.get_goal("nope")

    def test_default_sqlite_path_relative_to_cwd(self) -> None:
        isolated = self.tmpdir / "workspace"
        isolated.mkdir()
        clean_env = os.environ.copy()
        clean_env.pop("VGOAL_DB", None)
        res = subprocess.run(
            [
                str(BIN_VGOAL),
                "init",
                "--goal-id",
                "def-1",
                "--title",
                "Default path test",
                "--baseline-sha",
                "abcdef0",
                "--finish-line",
                "Created in .vgoal/state.sqlite",
            ],
            cwd=isolated,
            env=clean_env,
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(res.returncode, 0, res.stderr)
        default_db = isolated / ".vgoal" / "state.sqlite"
        self.assertTrue(default_db.exists())
        self.assertEqual([p.name for p in isolated.iterdir()], [".vgoal"])
        self.assertTrue(
            {p.name for p in default_db.parent.iterdir()}.issubset(
                _allowed_db_files(default_db)
            )
        )


class VGoalPropertyTests(unittest.TestCase):
    def test_seeded_random_state_machine_invariants(self) -> None:
        path_pool = [
            "scripts/a.py",
            "scripts/b.py",
            "scripts/sub",
            "scripts/sub/x.py",
            "tests/t1.py",
            "tests/t2.py",
            "docs/readme.md",
        ]
        all_states = list(GoalState)
        all_blockers = list(BlockerKind)

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for seed in range(250):
                rng = random.Random(seed)
                run_dir = root / f"s{seed}"
                db_path = run_dir / "state.sqlite"
                goal_id = f"prop-{seed}"

                with VGoalStore(db_path) as store:
                    goal = store.init_goal(
                        goal_id=goal_id,
                        title=f"Property seed {seed}",
                        mode=rng.choice(list(GoalMode)),
                        baseline_sha=f"{seed:07x}",
                        finish_line="Satisfy all invariants",
                    )
                    prev_state = goal.state
                    prev_rev = goal.revision
                    max_tokens = goal.tokens_used
                    max_seconds = goal.active_seconds
                    reached_complete = False
                    known_items: list[str] = []
                    claimed_items: dict[str, str] = {}
                    seen_sigs: set[str] = set()
                    active_blocks = 0

                    for step in range(20):
                        action = rng.choice(
                            [
                                "transition",
                                "transition",
                                "resume",
                                "block",
                                "dead_end",
                                "queue_add",
                                "queue_claim",
                                "queue_complete",
                                "brief",
                            ]
                        )

                        if action == "transition":
                            target = rng.choice(all_states)
                            use_stale = rng.random() < 0.2
                            exp_rev = max(0, prev_rev - 1) if use_stale else prev_rev
                            reported_tokens = max(0, max_tokens + rng.randint(-50, 200))
                            reported_seconds = max(0.0, max_seconds + rng.uniform(-5.0, 15.0))
                            if reached_complete:
                                with self.assertRaises(GoalCompletedError):
                                    store.transition(
                                        goal_id=goal_id,
                                        to_state=target,
                                        expected_revision=exp_rev,
                                        tokens_used=reported_tokens,
                                        active_seconds=reported_seconds,
                                    )
                            elif use_stale:
                                with self.assertRaises(RevisionConflictError):
                                    store.transition(
                                        goal_id=goal_id,
                                        to_state=target,
                                        expected_revision=exp_rev,
                                        tokens_used=reported_tokens,
                                        active_seconds=reported_seconds,
                                    )
                            elif target not in ALLOWED_TRANSITIONS[prev_state] or (
                                active_blocks and target is not GoalState.BLOCKED_GATE
                            ):
                                with self.assertRaises(InvalidTransitionError):
                                    store.transition(
                                        goal_id=goal_id,
                                        to_state=target,
                                        expected_revision=exp_rev,
                                        tokens_used=reported_tokens,
                                        active_seconds=reported_seconds,
                                    )
                            else:
                                goal = store.transition(
                                    goal_id=goal_id,
                                    to_state=target,
                                    expected_revision=exp_rev,
                                    tokens_used=reported_tokens,
                                    active_seconds=reported_seconds,
                                )
                                self.assertIn(goal.state, ALLOWED_TRANSITIONS[prev_state])
                                self.assertEqual(goal.revision, prev_rev + 1)
                                prev_state = goal.state
                                prev_rev = goal.revision

                        elif action == "resume":
                            use_stale = rng.random() < 0.2
                            exp_rev = max(0, prev_rev - 1) if use_stale else prev_rev
                            target = rng.choice([None, *all_states])
                            clear_all = rng.random() < 0.4
                            reported_tokens = max(0, max_tokens + rng.randint(-200, 300))
                            reported_seconds = max(0.0, max_seconds + rng.uniform(-20.0, 20.0))
                            if reached_complete:
                                with self.assertRaises(GoalCompletedError) as ctx:
                                    store.resume(
                                        goal_id=goal_id,
                                        expected_revision=exp_rev,
                                        to_state=target,
                                        tokens_used=reported_tokens,
                                        active_seconds=reported_seconds,
                                        clear_blockers=clear_all,
                                    )
                                self.assertIn("already complete", str(ctx.exception))
                            elif use_stale:
                                with self.assertRaises(RevisionConflictError):
                                    store.resume(
                                        goal_id=goal_id,
                                        expected_revision=exp_rev,
                                        to_state=target,
                                        tokens_used=reported_tokens,
                                        active_seconds=reported_seconds,
                                        clear_blockers=clear_all,
                                    )
                            elif (
                                target is not None
                                and target is not prev_state
                                and (
                                    target not in ALLOWED_TRANSITIONS[prev_state]
                                    or (active_blocks and not clear_all)
                                )
                            ):
                                with self.assertRaises(InvalidTransitionError):
                                    store.resume(
                                        goal_id=goal_id,
                                        expected_revision=exp_rev,
                                        to_state=target,
                                        tokens_used=reported_tokens,
                                        active_seconds=reported_seconds,
                                        clear_blockers=clear_all,
                                    )
                            else:
                                goal = store.resume(
                                    goal_id=goal_id,
                                    expected_revision=exp_rev,
                                    to_state=target,
                                    tokens_used=reported_tokens,
                                    active_seconds=reported_seconds,
                                    clear_blockers=clear_all,
                                )
                                if clear_all:
                                    active_blocks = 0
                                if goal.state is not prev_state:
                                    self.assertIn(goal.state, ALLOWED_TRANSITIONS[prev_state])
                                self.assertEqual(goal.revision, prev_rev + 1)
                                prev_state = goal.state
                                prev_rev = goal.revision

                        elif action == "block":
                            kind = rng.choice(all_blockers)
                            if reached_complete:
                                with self.assertRaises(GoalCompletedError):
                                    store.block(goal_id=goal_id, kind=kind, detail="blocked")
                            else:
                                goal, _ = store.block(
                                    goal_id=goal_id, kind=kind, detail=f"detail-{step}"
                                )
                                active_blocks += 1
                                self.assertEqual(goal.state, GoalState.BLOCKED_GATE)
                                self.assertEqual(goal.revision, prev_rev + 1)
                                prev_state = goal.state
                                prev_rev = goal.revision

                        elif action == "dead_end":
                            sig = f"SIG_{rng.randint(0, 4)}"
                            if reached_complete:
                                with self.assertRaises(GoalCompletedError):
                                    store.add_dead_end(
                                        goal_id=goal_id,
                                        summary="nope",
                                        error_signature=sig,
                                    )
                            else:
                                res = store.add_dead_end(
                                    goal_id=goal_id,
                                    summary=f"dead end {step}",
                                    error_signature=sig,
                                )
                                if sig in seen_sigs:
                                    self.assertFalse(res.created)
                                    self.assertEqual(res.revision, prev_rev)
                                else:
                                    self.assertTrue(res.created)
                                    self.assertEqual(res.revision, prev_rev + 1)
                                    seen_sigs.add(sig)
                                    prev_rev = res.revision

                        elif action == "queue_add":
                            deps = rng.sample(known_items, k=min(len(known_items), rng.randint(0, 2)))
                            paths = rng.sample(path_pool, k=rng.randint(1, 2))
                            if reached_complete:
                                with self.assertRaises(GoalCompletedError):
                                    store.queue_add(
                                        goal_id=goal_id,
                                        title=f"Slice {step}",
                                        depends_on=deps,
                                        paths=paths,
                                    )
                            else:
                                item = store.queue_add(
                                    goal_id=goal_id,
                                    title=f"Slice {step}",
                                    depends_on=deps,
                                    paths=paths,
                                )
                                known_items.append(item.item_id)
                                prev_rev += 1

                        elif action == "queue_claim":
                            worker = f"w-{rng.randint(0, 3)}"
                            if reached_complete:
                                with self.assertRaises(GoalCompletedError):
                                    store.queue_claim(goal_id=goal_id, worker_id=worker)
                            elif prev_state is GoalState.BLOCKED_GATE:
                                with self.assertRaises(InvalidTransitionError):
                                    store.queue_claim(goal_id=goal_id, worker_id=worker)
                            else:
                                item = store.queue_claim(goal_id=goal_id, worker_id=worker)
                                if item is not None:
                                    claimed_items[item.item_id] = worker
                                    prev_rev += 1

                        elif action == "queue_complete" and known_items:
                            item_id = rng.choice(known_items)
                            target_status = rng.choice(
                                [
                                    QueueStatus.MERGED,
                                    QueueStatus.SKIPPED,
                                    QueueStatus.BLOCKED,
                                    QueueStatus.PENDING,
                                ]
                            )
                            if reached_complete:
                                with self.assertRaises(GoalCompletedError):
                                    store.queue_complete(
                                        goal_id=goal_id,
                                        item_id=item_id,
                                        status=target_status,
                                    )
                            else:
                                st_before = {
                                    i.item_id: i.status for i in store.status(goal_id).queue
                                }
                                if st_before[item_id] is QueueStatus.MERGED:
                                    with self.assertRaises(InvalidTransitionError):
                                        store.queue_complete(
                                            goal_id=goal_id,
                                            item_id=item_id,
                                            status=target_status,
                                        )
                                else:
                                    store.queue_complete(
                                        goal_id=goal_id,
                                        item_id=item_id,
                                        status=target_status,
                                    )
                                    claimed_items.pop(item_id, None)
                                    prev_rev += 1

                        elif action == "brief":
                            card = store.brief(goal_id)
                            self.assertLessEqual(len(card.splitlines()), BRIEF_MAX_LINES)

                        st = store.status(goal_id)
                        self.assertEqual(st.goal.revision, prev_rev)
                        self.assertEqual(sum(b.active for b in st.blockers), active_blocks)
                        if active_blocks:
                            self.assertEqual(st.goal.state, GoalState.BLOCKED_GATE)
                        self.assertGreaterEqual(st.goal.tokens_used, max_tokens)
                        self.assertGreaterEqual(st.goal.active_seconds, max_seconds)
                        max_tokens = st.goal.tokens_used
                        max_seconds = st.goal.active_seconds
                        if prev_state is GoalState.COMPLETE:
                            reached_complete = True
                        if reached_complete:
                            self.assertEqual(st.goal.state, GoalState.COMPLETE)

                        merged_ids = {
                            i.item_id for i in st.queue if i.status is QueueStatus.MERGED
                        }
                        active_claimed = [
                            i for i in st.queue if i.status is QueueStatus.CLAIMED
                        ]
                        for item in active_claimed:
                            for dep in item.depends_on:
                                self.assertIn(dep, merged_ids)
                        for idx, left in enumerate(active_claimed):
                            for right in active_claimed[idx + 1 :]:
                                for lp in left.paths:
                                    for rp in right.paths:
                                        self.assertFalse(paths_overlap(lp, rp))

                        for ev_a, ev_b in zip(st.events, st.events[1:]):
                            self.assertGreater(ev_b.revision, ev_a.revision)
                            self.assertEqual(ev_b.from_state, ev_a.to_state)
                            if (
                                ev_a.to_state is GoalState.BLOCKED_GATE
                                and ev_b.to_state is GoalState.BLOCKED_GATE
                                and (ev_b.note or "").startswith("blocked:")
                            ):
                                continue
                            if ev_b.from_state == ev_b.to_state and ev_b.note == "resume":
                                continue
                            self.assertIn(ev_b.to_state, ALLOWED_TRANSITIONS[ev_a.to_state])

                        files = {p.name for p in run_dir.iterdir()}
                        self.assertTrue(files.issubset(_allowed_db_files(db_path)), files)


if __name__ == "__main__":
    unittest.main()
