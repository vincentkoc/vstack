"""Lightweight SQLite state machine and PR queue store for /vgoal."""

from __future__ import annotations

import argparse
from collections.abc import Sequence
from contextlib import contextmanager
from dataclasses import asdict, dataclass
from enum import StrEnum
import json
import os
from pathlib import Path
import posixpath
import sqlite3
import sys
import time
from typing import Iterator

DEFAULT_DB_PATH = ".vgoal/state.sqlite"
DEFAULT_BUSY_TIMEOUT_MS = 5000
BRIEF_MAX_LINES = 80
BRIEF_MAX_DEAD_ENDS = 8
BRIEF_MAX_BLOCKERS = 5


class GoalMode(StrEnum):
    FOREGROUND = "foreground"
    BACKGROUND = "background"
    AMBIENT = "ambient"


class GoalState(StrEnum):
    SETUP_FREEZE = "SETUP_FREEZE"
    SLICE = "SLICE"
    EXECUTE = "EXECUTE"
    VERIFY = "VERIFY"
    LAND_CHECKPOINT = "LAND_CHECKPOINT"
    PIVOT = "PIVOT"
    BLOCKED_GATE = "BLOCKED_GATE"
    COMPLETE = "COMPLETE"


class BlockerKind(StrEnum):
    RATE_LIMIT_TOKENS = "rate_limit_tokens"
    RATE_LIMIT_GITHUB = "rate_limit_github"
    DISK_SPACE = "disk_space"
    AUTH_CRED = "auth_cred"
    CI_QUEUE = "ci_queue"
    OWNER_DECISION = "owner_decision"
    EXTERNAL_DEP = "external_dep"
    TOOL_ERROR = "tool_error"


class QueueStatus(StrEnum):
    PENDING = "pending"
    CLAIMED = "claimed"
    MERGED = "merged"
    SKIPPED = "skipped"
    BLOCKED = "blocked"


ALLOWED_TRANSITIONS: dict[GoalState, frozenset[GoalState]] = {
    GoalState.SETUP_FREEZE: frozenset(
        {GoalState.SLICE, GoalState.PIVOT, GoalState.BLOCKED_GATE}
    ),
    GoalState.SLICE: frozenset(
        {GoalState.EXECUTE, GoalState.PIVOT, GoalState.BLOCKED_GATE}
    ),
    GoalState.EXECUTE: frozenset(
        {GoalState.VERIFY, GoalState.PIVOT, GoalState.BLOCKED_GATE}
    ),
    GoalState.VERIFY: frozenset(
        {
            GoalState.LAND_CHECKPOINT,
            GoalState.EXECUTE,
            GoalState.PIVOT,
            GoalState.BLOCKED_GATE,
        }
    ),
    GoalState.LAND_CHECKPOINT: frozenset(
        {
            GoalState.SLICE,
            GoalState.PIVOT,
            GoalState.BLOCKED_GATE,
            GoalState.COMPLETE,
        }
    ),
    GoalState.PIVOT: frozenset(
        {GoalState.SETUP_FREEZE, GoalState.SLICE, GoalState.BLOCKED_GATE}
    ),
    GoalState.BLOCKED_GATE: frozenset(
        {
            GoalState.SETUP_FREEZE,
            GoalState.SLICE,
            GoalState.EXECUTE,
            GoalState.VERIFY,
            GoalState.LAND_CHECKPOINT,
            GoalState.PIVOT,
        }
    ),
    GoalState.COMPLETE: frozenset(),
}

ALLOWED_QUEUE_COMPLETION_STATUSES: frozenset[QueueStatus] = frozenset(
    {
        QueueStatus.MERGED,
        QueueStatus.SKIPPED,
        QueueStatus.BLOCKED,
        QueueStatus.PENDING,
    }
)


class VGoalError(Exception):
    """Base error for vgoal store operations."""


class GoalNotFoundError(VGoalError):
    """Raised when a goal_id does not exist."""


class GoalAlreadyExistsError(VGoalError):
    """Raised when initializing a goal_id that already exists."""


class QueueItemNotFoundError(VGoalError):
    """Raised when a queue item_id does not exist for the goal."""


class RevisionConflictError(VGoalError):
    """Raised when expected_revision does not match the current revision."""


class InvalidTransitionError(VGoalError):
    """Raised when a state or queue transition violates the state machine."""


class GoalCompletedError(InvalidTransitionError):
    """Raised when attempting to reopen or mutate a completed goal."""


@dataclass(frozen=True)
class Goal:
    goal_id: str
    title: str
    pack: str
    mode: GoalMode
    state: GoalState
    repo: str
    baseline_sha: str
    finish_line: str
    active_run_id: str | None
    revision: int
    tokens_used: int
    active_seconds: float
    created_at: float
    updated_at: float


@dataclass(frozen=True)
class QueueItem:
    item_id: str
    goal_id: str
    seq: int
    title: str
    depends_on: tuple[str, ...]
    paths: tuple[str, ...]
    status: QueueStatus
    worker_id: str | None
    pr_url: str | None
    head_sha: str | None
    merge_sha: str | None
    created_at: float
    updated_at: float


@dataclass(frozen=True)
class DeadEnd:
    id: int
    goal_id: str
    summary: str
    error_signature: str
    created_at: float


@dataclass(frozen=True)
class Receipt:
    id: int
    goal_id: str
    item_id: str | None
    head_sha: str | None
    check_cmd: str | None
    exit_code: int | None
    pr_url: str | None
    merge_sha: str | None
    note: str | None
    created_at: float


@dataclass(frozen=True)
class Blocker:
    id: int
    goal_id: str
    kind: BlockerKind
    detail: str
    reset_at: str | None
    active: bool
    created_at: float
    cleared_at: float | None


@dataclass(frozen=True)
class Event:
    id: int
    goal_id: str
    from_state: GoalState | None
    to_state: GoalState
    revision: int
    note: str | None
    created_at: float


@dataclass(frozen=True)
class DeadEndResult:
    dead_end: DeadEnd
    created: bool
    revision: int


@dataclass(frozen=True)
class GoalStatus:
    goal: Goal
    queue: tuple[QueueItem, ...]
    blockers: tuple[Blocker, ...]
    dead_ends: tuple[DeadEnd, ...]
    receipts: tuple[Receipt, ...]
    events: tuple[Event, ...]


def _sql_in(enum_cls: type[StrEnum]) -> str:
    return ", ".join(f"'{member.value}'" for member in enum_cls)


SCHEMA_SQL = f"""
CREATE TABLE IF NOT EXISTS goals (
    goal_id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    pack TEXT NOT NULL,
    mode TEXT NOT NULL CHECK (mode IN ({_sql_in(GoalMode)})),
    state TEXT NOT NULL CHECK (state IN ({_sql_in(GoalState)})),
    repo TEXT NOT NULL,
    baseline_sha TEXT NOT NULL,
    finish_line TEXT NOT NULL,
    active_run_id TEXT,
    revision INTEGER NOT NULL CHECK (revision >= 0),
    tokens_used INTEGER NOT NULL DEFAULT 0 CHECK (tokens_used >= 0),
    active_seconds REAL NOT NULL DEFAULT 0.0 CHECK (active_seconds >= 0.0),
    created_at REAL NOT NULL,
    updated_at REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS queue_items (
    item_id TEXT PRIMARY KEY,
    goal_id TEXT NOT NULL REFERENCES goals(goal_id) ON DELETE CASCADE,
    seq INTEGER NOT NULL,
    title TEXT NOT NULL,
    depends_on_json TEXT NOT NULL,
    paths_json TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ({_sql_in(QueueStatus)})),
    worker_id TEXT,
    pr_url TEXT,
    head_sha TEXT,
    merge_sha TEXT,
    created_at REAL NOT NULL,
    updated_at REAL NOT NULL,
    UNIQUE(goal_id, seq)
);

CREATE TABLE IF NOT EXISTS dead_ends (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    goal_id TEXT NOT NULL REFERENCES goals(goal_id) ON DELETE CASCADE,
    summary TEXT NOT NULL,
    error_signature TEXT NOT NULL,
    created_at REAL NOT NULL,
    UNIQUE(goal_id, error_signature)
);

CREATE TABLE IF NOT EXISTS receipts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    goal_id TEXT NOT NULL REFERENCES goals(goal_id) ON DELETE CASCADE,
    item_id TEXT REFERENCES queue_items(item_id) ON DELETE SET NULL,
    head_sha TEXT,
    check_cmd TEXT,
    exit_code INTEGER,
    pr_url TEXT,
    merge_sha TEXT,
    note TEXT,
    created_at REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS blockers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    goal_id TEXT NOT NULL REFERENCES goals(goal_id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ({_sql_in(BlockerKind)})),
    detail TEXT NOT NULL,
    reset_at TEXT,
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    created_at REAL NOT NULL,
    cleared_at REAL
);

CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    goal_id TEXT NOT NULL REFERENCES goals(goal_id) ON DELETE CASCADE,
    from_state TEXT CHECK (from_state IS NULL OR from_state IN ({_sql_in(GoalState)})),
    to_state TEXT NOT NULL CHECK (to_state IN ({_sql_in(GoalState)})),
    revision INTEGER NOT NULL,
    note TEXT,
    created_at REAL NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_queue_items_goal_status_seq
    ON queue_items(goal_id, status, seq);
CREATE INDEX IF NOT EXISTS idx_dead_ends_goal_id
    ON dead_ends(goal_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_blockers_goal_active
    ON blockers(goal_id, active, id DESC);
CREATE INDEX IF NOT EXISTS idx_events_goal_rev
    ON events(goal_id, revision);
CREATE INDEX IF NOT EXISTS idx_receipts_goal_id
    ON receipts(goal_id, id DESC);
"""


def default_db_path() -> Path:
    return Path(os.environ.get("VGOAL_DB") or DEFAULT_DB_PATH)


def normalize_path(raw: str) -> str:
    cleaned = raw.strip().replace("\\", "/")
    if not cleaned:
        raise ValueError("path must not be empty")
    normalized = posixpath.normpath(cleaned)
    if normalized == ".":
        return "."
    return normalized.strip("/") or "/"


def normalize_paths(paths: list[str] | tuple[str, ...] | None) -> tuple[str, ...]:
    if not paths:
        return ()
    return tuple(sorted({normalize_path(p) for p in paths}))


def paths_overlap(left: str, right: str) -> bool:
    a = normalize_path(left)
    b = normalize_path(right)
    if a == b or a in (".", "/") or b in (".", "/"):
        return True
    return a.startswith(f"{b}/") or b.startswith(f"{a}/")


def _next_eligible(items: Sequence[QueueItem]) -> QueueItem | None:
    merged_ids = {
        item.item_id for item in items if item.status is QueueStatus.MERGED
    }
    claimed_paths = [
        path
        for item in items
        if item.status is QueueStatus.CLAIMED
        for path in item.paths
    ]
    for item in items:
        if item.status is not QueueStatus.PENDING:
            continue
        if not all(dep in merged_ids for dep in item.depends_on):
            continue
        if any(
            paths_overlap(path, active_path)
            for path in item.paths
            for active_path in claimed_paths
        ):
            continue
        return item
    return None


def _single_line(text: str, limit: int = 120) -> str:
    collapsed = " ".join(text.split())
    if len(collapsed) <= limit:
        return collapsed
    return collapsed[: limit - 3] + "..."


def _require_non_empty(value: str, field: str) -> str:
    cleaned = value.strip()
    if not cleaned:
        raise ValueError(f"{field} must not be empty")
    return cleaned


def _goal_from_row(row: sqlite3.Row) -> Goal:
    return Goal(
        goal_id=row["goal_id"],
        title=row["title"],
        pack=row["pack"],
        mode=GoalMode(row["mode"]),
        state=GoalState(row["state"]),
        repo=row["repo"],
        baseline_sha=row["baseline_sha"],
        finish_line=row["finish_line"],
        active_run_id=row["active_run_id"],
        revision=row["revision"],
        tokens_used=row["tokens_used"],
        active_seconds=row["active_seconds"],
        created_at=row["created_at"],
        updated_at=row["updated_at"],
    )


def _queue_item_from_row(row: sqlite3.Row) -> QueueItem:
    return QueueItem(
        item_id=row["item_id"],
        goal_id=row["goal_id"],
        seq=row["seq"],
        title=row["title"],
        depends_on=tuple(json.loads(row["depends_on_json"])),
        paths=tuple(json.loads(row["paths_json"])),
        status=QueueStatus(row["status"]),
        worker_id=row["worker_id"],
        pr_url=row["pr_url"],
        head_sha=row["head_sha"],
        merge_sha=row["merge_sha"],
        created_at=row["created_at"],
        updated_at=row["updated_at"],
    )


def _dead_end_from_row(row: sqlite3.Row) -> DeadEnd:
    return DeadEnd(
        id=row["id"],
        goal_id=row["goal_id"],
        summary=row["summary"],
        error_signature=row["error_signature"],
        created_at=row["created_at"],
    )


def _receipt_from_row(row: sqlite3.Row) -> Receipt:
    return Receipt(
        id=row["id"],
        goal_id=row["goal_id"],
        item_id=row["item_id"],
        head_sha=row["head_sha"],
        check_cmd=row["check_cmd"],
        exit_code=row["exit_code"],
        pr_url=row["pr_url"],
        merge_sha=row["merge_sha"],
        note=row["note"],
        created_at=row["created_at"],
    )


def _blocker_from_row(row: sqlite3.Row) -> Blocker:
    return Blocker(
        id=row["id"],
        goal_id=row["goal_id"],
        kind=BlockerKind(row["kind"]),
        detail=row["detail"],
        reset_at=row["reset_at"],
        active=bool(row["active"]),
        created_at=row["created_at"],
        cleared_at=row["cleared_at"],
    )


def _event_from_row(row: sqlite3.Row) -> Event:
    return Event(
        id=row["id"],
        goal_id=row["goal_id"],
        from_state=GoalState(row["from_state"]) if row["from_state"] is not None else None,
        to_state=GoalState(row["to_state"]),
        revision=row["revision"],
        note=row["note"],
        created_at=row["created_at"],
    )


class VGoalStore:
    """SQLite-backed state machine and PR queue manager for goals."""

    def __init__(self, db_path: str | Path | None = None) -> None:
        self.db_path = Path(db_path) if db_path is not None else default_db_path()
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._conn = sqlite3.connect(
            str(self.db_path),
            timeout=DEFAULT_BUSY_TIMEOUT_MS / 1000.0,
            isolation_level=None,
        )
        self._conn.row_factory = sqlite3.Row
        self._conn.execute("PRAGMA journal_mode=WAL")
        self._conn.execute("PRAGMA foreign_keys=ON")
        self._conn.execute(f"PRAGMA busy_timeout={DEFAULT_BUSY_TIMEOUT_MS}")
        self._conn.execute("PRAGMA synchronous=NORMAL")
        self._conn.executescript(SCHEMA_SQL)

    def close(self) -> None:
        self._conn.close()

    def __enter__(self) -> VGoalStore:
        return self

    def __exit__(self, exc_type: object, exc: object, tb: object) -> None:
        self.close()

    @contextmanager
    def _transaction(self, *, write: bool) -> Iterator[sqlite3.Connection]:
        self._conn.execute("BEGIN IMMEDIATE" if write else "BEGIN")
        try:
            yield self._conn
        except BaseException:
            self._conn.execute("ROLLBACK")
            raise
        else:
            self._conn.execute("COMMIT")

    def _fetch_goal(self, goal_id: str) -> Goal:
        row = self._conn.execute(
            "SELECT * FROM goals WHERE goal_id = ?", (goal_id,)
        ).fetchone()
        if row is None:
            raise GoalNotFoundError(f"goal not found: {goal_id}")
        return _goal_from_row(row)

    def _require_not_complete(self, goal: Goal) -> None:
        if goal.state is GoalState.COMPLETE:
            raise GoalCompletedError(
                f"goal '{goal.goal_id}' is already complete — kick back to owner"
            )

    def _require_revision(self, goal: Goal, expected_revision: int) -> None:
        if goal.revision != expected_revision:
            raise RevisionConflictError(
                f"revision conflict for '{goal.goal_id}': "
                f"expected {expected_revision}, actual {goal.revision}"
            )

    def _has_active_blockers(self, goal_id: str) -> bool:
        return self._conn.execute(
            "SELECT 1 FROM blockers WHERE goal_id = ? AND active = 1 LIMIT 1", (goal_id,)
        ).fetchone() is not None

    def _validate_transition(self, goal: Goal, to_state: GoalState) -> None:
        if to_state not in ALLOWED_TRANSITIONS[goal.state]:
            raise InvalidTransitionError(
                f"invalid transition {goal.state.value} -> {to_state.value}"
            )
        if to_state is not GoalState.BLOCKED_GATE and self._has_active_blockers(goal.goal_id):
            raise InvalidTransitionError(
                f"goal '{goal.goal_id}' has active blockers; clear them with resume first"
            )

    def _record_event(
        self,
        goal_id: str,
        from_state: GoalState | None,
        to_state: GoalState,
        revision: int,
        note: str | None,
        now: float,
    ) -> None:
        self._conn.execute(
            """
            INSERT INTO events (goal_id, from_state, to_state, revision, note, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (
                goal_id,
                from_state.value if from_state is not None else None,
                to_state.value,
                revision,
                note,
                now,
            ),
        )

    def _bump_revision(self, goal: Goal, now: float) -> int:
        next_revision = goal.revision + 1
        cur = self._conn.execute(
            """
            UPDATE goals
            SET revision = ?, updated_at = ?
            WHERE goal_id = ? AND revision = ?
            """,
            (next_revision, now, goal.goal_id, goal.revision),
        )
        if cur.rowcount != 1:
            raise RevisionConflictError(
                f"revision conflict while updating '{goal.goal_id}'"
            )
        return next_revision

    def init_goal(
        self,
        *,
        goal_id: str,
        title: str,
        pack: str = "default",
        mode: GoalMode | str = GoalMode.FOREGROUND,
        repo: str = "",
        baseline_sha: str,
        finish_line: str,
        active_run_id: str | None = None,
        tokens_used: int = 0,
        active_seconds: float = 0.0,
    ) -> Goal:
        gid = _require_non_empty(goal_id, "goal_id")
        clean_title = _require_non_empty(title, "title")
        clean_pack = _require_non_empty(pack, "pack")
        clean_baseline = _require_non_empty(baseline_sha, "baseline_sha")
        clean_finish = _require_non_empty(finish_line, "finish_line")
        resolved_mode = mode if isinstance(mode, GoalMode) else GoalMode(mode)
        if tokens_used < 0:
            raise ValueError("tokens_used must be >= 0")
        if active_seconds < 0:
            raise ValueError("active_seconds must be >= 0")
        now = time.time()
        with self._transaction(write=True):
            try:
                self._conn.execute(
                    """
                    INSERT INTO goals (
                        goal_id, title, pack, mode, state, repo, baseline_sha,
                        finish_line, active_run_id, revision, tokens_used,
                        active_seconds, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        gid,
                        clean_title,
                        clean_pack,
                        resolved_mode.value,
                        GoalState.SETUP_FREEZE.value,
                        repo.strip(),
                        clean_baseline,
                        clean_finish,
                        active_run_id,
                        1,
                        int(tokens_used),
                        float(active_seconds),
                        now,
                        now,
                    ),
                )
            except sqlite3.IntegrityError as exc:
                raise GoalAlreadyExistsError(f"goal already exists: {gid}") from exc
            self._record_event(gid, None, GoalState.SETUP_FREEZE, 1, "init", now)
            return self._fetch_goal(gid)

    def get_goal(self, goal_id: str) -> Goal:
        return self._fetch_goal(goal_id)

    def list_goals(self) -> tuple[Goal, ...]:
        rows = self._conn.execute(
            "SELECT * FROM goals ORDER BY updated_at DESC, goal_id ASC"
        ).fetchall()
        return tuple(_goal_from_row(row) for row in rows)

    def transition(
        self,
        *,
        goal_id: str,
        to_state: GoalState | str,
        expected_revision: int,
        note: str | None = None,
        tokens_used: int | None = None,
        active_seconds: float | None = None,
        active_run_id: str | None = None,
    ) -> Goal:
        target = to_state if isinstance(to_state, GoalState) else GoalState(to_state)
        if tokens_used is not None and tokens_used < 0:
            raise ValueError("tokens_used must be >= 0")
        if active_seconds is not None and active_seconds < 0:
            raise ValueError("active_seconds must be >= 0")
        now = time.time()
        with self._transaction(write=True):
            goal = self._fetch_goal(goal_id)
            self._require_not_complete(goal)
            self._require_revision(goal, expected_revision)
            self._validate_transition(goal, target)
            next_revision = goal.revision + 1
            next_tokens = (
                max(goal.tokens_used, int(tokens_used))
                if tokens_used is not None
                else goal.tokens_used
            )
            next_seconds = (
                max(goal.active_seconds, float(active_seconds))
                if active_seconds is not None
                else goal.active_seconds
            )
            next_run_id = active_run_id if active_run_id is not None else goal.active_run_id
            cur = self._conn.execute(
                """
                UPDATE goals
                SET state = ?, revision = ?, tokens_used = ?, active_seconds = ?,
                    active_run_id = ?, updated_at = ?
                WHERE goal_id = ? AND revision = ?
                """,
                (
                    target.value,
                    next_revision,
                    next_tokens,
                    next_seconds,
                    next_run_id,
                    now,
                    goal.goal_id,
                    expected_revision,
                ),
            )
            if cur.rowcount != 1:
                raise RevisionConflictError(
                    f"revision conflict for '{goal.goal_id}': expected {expected_revision}"
                )
            self._record_event(
                goal.goal_id, goal.state, target, next_revision, note, now
            )
            return self._fetch_goal(goal.goal_id)

    def block(
        self,
        *,
        goal_id: str,
        kind: BlockerKind | str,
        detail: str,
        reset_at: str | None = None,
        expected_revision: int | None = None,
        note: str | None = None,
    ) -> tuple[Goal, Blocker]:
        blocker_kind = kind if isinstance(kind, BlockerKind) else BlockerKind(kind)
        clean_detail = _require_non_empty(detail, "detail")
        now = time.time()
        with self._transaction(write=True):
            goal = self._fetch_goal(goal_id)
            self._require_not_complete(goal)
            if expected_revision is not None:
                self._require_revision(goal, expected_revision)
            if goal.state is not GoalState.BLOCKED_GATE:
                self._validate_transition(goal, GoalState.BLOCKED_GATE)
            cur = self._conn.execute(
                """
                INSERT INTO blockers (goal_id, kind, detail, reset_at, active, created_at, cleared_at)
                VALUES (?, ?, ?, ?, 1, ?, NULL)
                """,
                (goal.goal_id, blocker_kind.value, clean_detail, reset_at, now),
            )
            blocker_id = cur.lastrowid
            next_revision = goal.revision + 1
            upd = self._conn.execute(
                """
                UPDATE goals
                SET state = ?, revision = ?, updated_at = ?
                WHERE goal_id = ? AND revision = ?
                """,
                (
                    GoalState.BLOCKED_GATE.value,
                    next_revision,
                    now,
                    goal.goal_id,
                    goal.revision,
                ),
            )
            if upd.rowcount != 1:
                raise RevisionConflictError(
                    f"revision conflict for '{goal.goal_id}'"
                )
            event_note = note or f"blocked:{blocker_kind.value}"
            self._record_event(
                goal.goal_id,
                goal.state,
                GoalState.BLOCKED_GATE,
                next_revision,
                event_note,
                now,
            )
            blocker_row = self._conn.execute(
                "SELECT * FROM blockers WHERE id = ?", (blocker_id,)
            ).fetchone()
            return self._fetch_goal(goal.goal_id), _blocker_from_row(blocker_row)

    def _previous_active_state(self, goal_id: str) -> GoalState:
        row = self._conn.execute(
            """
            SELECT from_state FROM events
            WHERE goal_id = ? AND to_state = ? AND from_state IS NOT NULL
              AND from_state != ?
            ORDER BY id DESC LIMIT 1
            """,
            (goal_id, GoalState.BLOCKED_GATE.value, GoalState.BLOCKED_GATE.value),
        ).fetchone()
        if row is None:
            return GoalState.SLICE
        prev = GoalState(row["from_state"])
        if prev is GoalState.COMPLETE:
            return GoalState.SLICE
        return prev

    def resume(
        self,
        *,
        goal_id: str,
        expected_revision: int,
        to_state: GoalState | str | None = None,
        active_run_id: str | None = None,
        tokens_used: int | None = None,
        active_seconds: float | None = None,
        clear_blockers: bool = False,
        clear_blocker_kind: BlockerKind | str | None = None,
        note: str | None = None,
    ) -> Goal:
        if tokens_used is not None and tokens_used < 0:
            raise ValueError("tokens_used must be >= 0")
        if active_seconds is not None and active_seconds < 0:
            raise ValueError("active_seconds must be >= 0")
        resolved_kind = (
            clear_blocker_kind
            if clear_blocker_kind is None or isinstance(clear_blocker_kind, BlockerKind)
            else BlockerKind(clear_blocker_kind)
        )
        now = time.time()
        with self._transaction(write=True):
            goal = self._fetch_goal(goal_id)
            self._require_not_complete(goal)
            self._require_revision(goal, expected_revision)
            if clear_blockers:
                self._conn.execute(
                    """
                    UPDATE blockers SET active = 0, cleared_at = ?
                    WHERE goal_id = ? AND active = 1
                    """,
                    (now, goal.goal_id),
                )
            elif resolved_kind is not None:
                self._conn.execute(
                    """
                    UPDATE blockers SET active = 0, cleared_at = ?
                    WHERE goal_id = ? AND active = 1 AND kind = ?
                    """,
                    (now, goal.goal_id, resolved_kind.value),
                )

            if to_state is not None:
                target = to_state if isinstance(to_state, GoalState) else GoalState(to_state)
                if target is not goal.state:
                    self._validate_transition(goal, target)
            elif goal.state is GoalState.BLOCKED_GATE and (
                clear_blockers or resolved_kind is not None
            ):
                if not self._has_active_blockers(goal.goal_id):
                    target = self._previous_active_state(goal.goal_id)
                    self._validate_transition(goal, target)
                else:
                    target = goal.state
            else:
                target = goal.state

            next_revision = goal.revision + 1
            next_tokens = (
                max(goal.tokens_used, int(tokens_used))
                if tokens_used is not None
                else goal.tokens_used
            )
            next_seconds = (
                max(goal.active_seconds, float(active_seconds))
                if active_seconds is not None
                else goal.active_seconds
            )
            next_run_id = active_run_id if active_run_id is not None else goal.active_run_id
            upd = self._conn.execute(
                """
                UPDATE goals
                SET state = ?, revision = ?, tokens_used = ?, active_seconds = ?,
                    active_run_id = ?, updated_at = ?
                WHERE goal_id = ? AND revision = ?
                """,
                (
                    target.value,
                    next_revision,
                    next_tokens,
                    next_seconds,
                    next_run_id,
                    now,
                    goal.goal_id,
                    expected_revision,
                ),
            )
            if upd.rowcount != 1:
                raise RevisionConflictError(
                    f"revision conflict for '{goal.goal_id}': expected {expected_revision}"
                )
            self._record_event(
                goal.goal_id,
                goal.state,
                target,
                next_revision,
                note or "resume",
                now,
            )
            return self._fetch_goal(goal.goal_id)

    def queue_add(
        self,
        *,
        goal_id: str,
        title: str,
        depends_on: list[str] | tuple[str, ...] | None = None,
        paths: list[str] | tuple[str, ...] | None = None,
        item_id: str | None = None,
        seq: int | None = None,
    ) -> QueueItem:
        clean_title = _require_non_empty(title, "title")
        norm_paths = normalize_paths(paths)
        deps = tuple(sorted({d.strip() for d in (depends_on or ()) if d.strip()}))
        now = time.time()
        with self._transaction(write=True):
            goal = self._fetch_goal(goal_id)
            self._require_not_complete(goal)
            if seq is None:
                row = self._conn.execute(
                    "SELECT COALESCE(MAX(seq), 0) AS max_seq FROM queue_items WHERE goal_id = ?",
                    (goal.goal_id,),
                ).fetchone()
                resolved_seq = int(row["max_seq"]) + 1
            else:
                resolved_seq = int(seq)
            resolved_id = (
                _require_non_empty(item_id, "item_id")
                if item_id is not None
                else f"{goal.goal_id}-q{resolved_seq}"
            )
            if resolved_id in deps:
                raise ValueError(f"queue item '{resolved_id}' cannot depend on itself")
            for dep_id in deps:
                dep_row = self._conn.execute(
                    "SELECT item_id FROM queue_items WHERE goal_id = ? AND item_id = ?",
                    (goal.goal_id, dep_id),
                ).fetchone()
                if dep_row is None:
                    raise QueueItemNotFoundError(
                        f"dependency queue item not found for '{goal.goal_id}': {dep_id}"
                    )
            try:
                self._conn.execute(
                    """
                    INSERT INTO queue_items (
                        item_id, goal_id, seq, title, depends_on_json, paths_json,
                        status, worker_id, pr_url, head_sha, merge_sha,
                        created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, ?, ?)
                    """,
                    (
                        resolved_id,
                        goal.goal_id,
                        resolved_seq,
                        clean_title,
                        json.dumps(list(deps)),
                        json.dumps(list(norm_paths)),
                        QueueStatus.PENDING.value,
                        now,
                        now,
                    ),
                )
            except sqlite3.IntegrityError as exc:
                raise VGoalError(
                    f"duplicate queue item id or seq for '{goal.goal_id}': "
                    f"item_id={resolved_id} seq={resolved_seq}"
                ) from exc
            self._bump_revision(goal, now)
            row = self._conn.execute(
                "SELECT * FROM queue_items WHERE item_id = ?", (resolved_id,)
            ).fetchone()
            return _queue_item_from_row(row)

    def queue_claim(self, *, goal_id: str, worker_id: str) -> QueueItem | None:
        clean_worker = _require_non_empty(worker_id, "worker_id")
        now = time.time()
        with self._transaction(write=True):
            goal = self._fetch_goal(goal_id)
            self._require_not_complete(goal)
            if goal.state is GoalState.BLOCKED_GATE or self._has_active_blockers(goal.goal_id):
                raise InvalidTransitionError(
                    f"goal '{goal.goal_id}' is paused; inspect blockers before resuming"
                )
            rows = self._conn.execute(
                "SELECT * FROM queue_items WHERE goal_id = ? ORDER BY seq ASC",
                (goal.goal_id,),
            ).fetchall()
            items = [_queue_item_from_row(row) for row in rows]
            item = _next_eligible(items)
            if item is None:
                return None
            self._conn.execute(
                """
                UPDATE queue_items
                SET status = ?, worker_id = ?, updated_at = ?
                WHERE item_id = ? AND goal_id = ? AND status = ?
                """,
                (
                    QueueStatus.CLAIMED.value,
                    clean_worker,
                    now,
                    item.item_id,
                    goal.goal_id,
                    QueueStatus.PENDING.value,
                ),
            )
            self._bump_revision(goal, now)
            updated = self._conn.execute(
                "SELECT * FROM queue_items WHERE item_id = ?", (item.item_id,)
            ).fetchone()
            return _queue_item_from_row(updated)

    def queue_complete(
        self,
        *,
        goal_id: str,
        item_id: str,
        status: QueueStatus | str = QueueStatus.MERGED,
        worker_id: str | None = None,
        pr_url: str | None = None,
        head_sha: str | None = None,
        merge_sha: str | None = None,
        check_cmd: str | None = None,
        exit_code: int | None = None,
        note: str | None = None,
    ) -> QueueItem:
        target = status if isinstance(status, QueueStatus) else QueueStatus(status)
        if target not in ALLOWED_QUEUE_COMPLETION_STATUSES:
            raise InvalidTransitionError(
                f"invalid queue completion status: {target.value}"
            )
        now = time.time()
        with self._transaction(write=True):
            goal = self._fetch_goal(goal_id)
            self._require_not_complete(goal)
            row = self._conn.execute(
                "SELECT * FROM queue_items WHERE goal_id = ? AND item_id = ?",
                (goal.goal_id, item_id),
            ).fetchone()
            if row is None:
                raise QueueItemNotFoundError(
                    f"queue item not found for '{goal.goal_id}': {item_id}"
                )
            item = _queue_item_from_row(row)
            if item.status is QueueStatus.MERGED:
                raise InvalidTransitionError(
                    f"queue item '{item.item_id}' is already merged"
                )
            if (
                worker_id is not None
                and item.status is QueueStatus.CLAIMED
                and item.worker_id is not None
                and item.worker_id != worker_id
            ):
                raise InvalidTransitionError(
                    f"queue item '{item.item_id}' is claimed by '{item.worker_id}', not '{worker_id}'"
                )
            next_worker = None if target is QueueStatus.PENDING else (worker_id or item.worker_id)
            next_pr_url = pr_url if pr_url is not None else item.pr_url
            next_head_sha = head_sha if head_sha is not None else item.head_sha
            next_merge_sha = merge_sha if merge_sha is not None else item.merge_sha
            self._conn.execute(
                """
                UPDATE queue_items
                SET status = ?, worker_id = ?, pr_url = ?, head_sha = ?, merge_sha = ?, updated_at = ?
                WHERE item_id = ? AND goal_id = ?
                """,
                (
                    target.value,
                    next_worker,
                    next_pr_url,
                    next_head_sha,
                    next_merge_sha,
                    now,
                    item.item_id,
                    goal.goal_id,
                ),
            )
            if any(
                val is not None
                for val in (head_sha, check_cmd, exit_code, pr_url, merge_sha, note)
            ):
                self._conn.execute(
                    """
                    INSERT INTO receipts (
                        goal_id, item_id, head_sha, check_cmd, exit_code,
                        pr_url, merge_sha, note, created_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        goal.goal_id,
                        item.item_id,
                        next_head_sha,
                        check_cmd,
                        exit_code,
                        next_pr_url,
                        next_merge_sha,
                        note,
                        now,
                    ),
                )
            self._bump_revision(goal, now)
            updated = self._conn.execute(
                "SELECT * FROM queue_items WHERE item_id = ?", (item.item_id,)
            ).fetchone()
            return _queue_item_from_row(updated)

    def add_dead_end(
        self,
        *,
        goal_id: str,
        summary: str,
        error_signature: str,
    ) -> DeadEndResult:
        clean_summary = _require_non_empty(summary, "summary")
        clean_signature = _require_non_empty(error_signature, "error_signature")
        now = time.time()
        with self._transaction(write=True):
            goal = self._fetch_goal(goal_id)
            self._require_not_complete(goal)
            cur = self._conn.execute(
                """
                INSERT OR IGNORE INTO dead_ends (goal_id, summary, error_signature, created_at)
                VALUES (?, ?, ?, ?)
                """,
                (goal.goal_id, clean_summary, clean_signature, now),
            )
            created = cur.rowcount == 1
            revision = self._bump_revision(goal, now) if created else goal.revision
            row = self._conn.execute(
                """
                SELECT * FROM dead_ends WHERE goal_id = ? AND error_signature = ?
                """,
                (goal.goal_id, clean_signature),
            ).fetchone()
            return DeadEndResult(
                dead_end=_dead_end_from_row(row),
                created=created,
                revision=revision,
            )

    def status(self, goal_id: str) -> GoalStatus:
        return self._read_status(goal_id, brief=False)

    def _read_status(self, goal_id: str, *, brief: bool) -> GoalStatus:
        # Pin a WAL snapshot across all queries. Writers can still commit while we read.
        with self._transaction(write=False) as conn:
            goal = self._fetch_goal(goal_id)
            queue_rows = conn.execute(
                "SELECT * FROM queue_items WHERE goal_id = ? ORDER BY seq ASC",
                (goal_id,),
            ).fetchall()
            if brief:
                blocker_rows = conn.execute(
                    "SELECT * FROM blockers WHERE goal_id = ? AND active = 1 ORDER BY id DESC LIMIT ?",
                    (goal_id, BRIEF_MAX_BLOCKERS),
                ).fetchall()
                dead_end_rows = conn.execute(
                    "SELECT * FROM dead_ends WHERE goal_id = ? ORDER BY id DESC LIMIT ?",
                    (goal_id, BRIEF_MAX_DEAD_ENDS),
                ).fetchall()
                receipt_rows = event_rows = ()
            else:
                blocker_rows = conn.execute(
                    "SELECT * FROM blockers WHERE goal_id = ? ORDER BY active DESC, id DESC",
                    (goal_id,),
                ).fetchall()
                dead_end_rows = conn.execute(
                    "SELECT * FROM dead_ends WHERE goal_id = ? ORDER BY id DESC",
                    (goal_id,),
                ).fetchall()
                receipt_rows = conn.execute(
                    "SELECT * FROM receipts WHERE goal_id = ? ORDER BY id DESC",
                    (goal_id,),
                ).fetchall()
                event_rows = conn.execute(
                    "SELECT * FROM events WHERE goal_id = ? ORDER BY revision ASC, id ASC",
                    (goal_id,),
                ).fetchall()
        return GoalStatus(
            goal=goal,
            queue=tuple(_queue_item_from_row(r) for r in queue_rows),
            blockers=tuple(_blocker_from_row(r) for r in blocker_rows),
            dead_ends=tuple(_dead_end_from_row(r) for r in dead_end_rows),
            receipts=tuple(_receipt_from_row(r) for r in receipt_rows),
            events=tuple(_event_from_row(r) for r in event_rows),
        )

    def brief(self, goal_id: str) -> str:
        st = self._read_status(goal_id, brief=True)
        goal = st.goal
        lines: list[str] = [
            f"GOAL {goal.goal_id} | {goal.state.value} | rev={goal.revision} | mode={goal.mode.value} | pack={goal.pack}",
            f"Title: {_single_line(goal.title, 110)}",
            f"Finish: {_single_line(goal.finish_line, 110)}",
            f"Baseline: {goal.baseline_sha}" + (f" | Repo: {goal.repo}" if goal.repo else ""),
            f"Accounting: tokens={goal.tokens_used} active_seconds={goal.active_seconds:.1f}"
            + (f" run={goal.active_run_id}" if goal.active_run_id else ""),
        ]
        if st.blockers:
            lines.append("Blockers:")
            for blocker in st.blockers:
                reset = f" reset_at={blocker.reset_at}" if blocker.reset_at else ""
                lines.append(
                    f"  - [{blocker.kind.value}]{reset} {_single_line(blocker.detail, 95)}"
                )
        counts = {status: 0 for status in QueueStatus}
        claimed_items: list[QueueItem] = []
        for item in st.queue:
            counts[item.status] += 1
            if item.status is QueueStatus.CLAIMED and len(claimed_items) < 5:
                claimed_items.append(item)
        lines.append(
            "Queue: "
            + " ".join(f"{status.value}={counts[status]}" for status in QueueStatus)
        )
        for item in claimed_items[:5]:
            worker = item.worker_id or "-"
            path_text = ",".join(item.paths) if item.paths else "-"
            lines.append(
                f"  Active #{item.seq} {item.item_id} ({worker}): {_single_line(item.title, 70)} [{_single_line(path_text, 40)}]"
            )
        if goal.state is GoalState.BLOCKED_GATE or st.blockers:
            lines.append("  Next: paused until the goal resumes")
        elif goal.state is not GoalState.COMPLETE and counts[QueueStatus.PENDING]:
            next_item = _next_eligible(st.queue)
            if next_item is None:
                lines.append("  Next: none eligible (waiting on dependencies or path locks)")
            else:
                deps = ",".join(next_item.depends_on) if next_item.depends_on else "-"
                lines.append(
                    f"  Next #{next_item.seq} {next_item.item_id}: "
                    f"{_single_line(next_item.title, 75)} (deps={deps})"
                )
        if st.dead_ends:
            lines.append(f"Dead ends (latest {len(st.dead_ends)}):")
            for dead_end in st.dead_ends:
                lines.append(
                    f"  - [{_single_line(dead_end.error_signature, 36)}] {_single_line(dead_end.summary, 80)}"
                )
        return "\n".join(lines[:BRIEF_MAX_LINES])


def _emit_json(payload: object) -> None:
    print(json.dumps(payload, indent=2, sort_keys=True))


def _goal_summary_text(goal: Goal) -> str:
    return (
        f"{goal.goal_id}: state={goal.state.value} rev={goal.revision} "
        f"tokens={goal.tokens_used} active_seconds={goal.active_seconds:.1f}"
    )


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="vgoal",
        description="Lightweight SQLite /vgoal state machine and do-stack PR queue CLI.",
    )
    parser.add_argument(
        "--db",
        default=None,
        help="Path to SQLite DB (default: $VGOAL_DB or .vgoal/state.sqlite).",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    p_init = sub.add_parser("init", help="Initialize a new goal in SETUP_FREEZE.")
    p_init.add_argument("--goal-id", required=True)
    p_init.add_argument("--title", required=True)
    p_init.add_argument("--pack", default="default")
    p_init.add_argument("--mode", choices=[m.value for m in GoalMode], default=GoalMode.FOREGROUND.value)
    p_init.add_argument("--repo", default="")
    p_init.add_argument("--baseline-sha", required=True)
    p_init.add_argument("--finish-line", required=True)
    p_init.add_argument("--active-run-id", default=None)
    p_init.add_argument("--json", action="store_true")

    p_qadd = sub.add_parser("queue-add", help="Add a PR slice to a goal queue.")
    p_qadd.add_argument("--goal-id", required=True)
    p_qadd.add_argument("--title", required=True)
    p_qadd.add_argument("--item-id", default=None)
    p_qadd.add_argument("--seq", type=int, default=None)
    p_qadd.add_argument("--depends-on", action="append", default=[])
    p_qadd.add_argument("--path", dest="paths", action="append", default=[])
    p_qadd.add_argument("--json", action="store_true")

    p_qclaim = sub.add_parser(
        "queue-claim",
        help="Atomically claim the next eligible queue item with disjoint paths.",
    )
    p_qclaim.add_argument("--goal-id", required=True)
    p_qclaim.add_argument("--worker-id", required=True)
    p_qclaim.add_argument("--json", action="store_true")

    p_qdone = sub.add_parser(
        "queue-complete",
        help="Record queue item completion and optional verification receipt.",
    )
    p_qdone.add_argument("--goal-id", required=True)
    p_qdone.add_argument("--item-id", required=True)
    p_qdone.add_argument(
        "--status",
        choices=[s.value for s in sorted(ALLOWED_QUEUE_COMPLETION_STATUSES, key=lambda x: x.value)],
        default=QueueStatus.MERGED.value,
    )
    p_qdone.add_argument("--worker-id", default=None)
    p_qdone.add_argument("--pr-url", default=None)
    p_qdone.add_argument("--head-sha", default=None)
    p_qdone.add_argument("--merge-sha", default=None)
    p_qdone.add_argument("--check-cmd", default=None)
    p_qdone.add_argument("--exit-code", type=int, default=None)
    p_qdone.add_argument("--note", default=None)
    p_qdone.add_argument("--json", action="store_true")

    p_trans = sub.add_parser("transition", help="Transition goal state with CAS revision check.")
    p_trans.add_argument("--goal-id", required=True)
    p_trans.add_argument("--to", dest="to_state", choices=[s.value for s in GoalState], required=True)
    p_trans.add_argument("--expected-revision", type=int, required=True)
    p_trans.add_argument("--note", default=None)
    p_trans.add_argument("--tokens-used", type=int, default=None)
    p_trans.add_argument("--active-seconds", type=float, default=None)
    p_trans.add_argument("--active-run-id", default=None)
    p_trans.add_argument("--json", action="store_true")

    p_dead = sub.add_parser("dead-end", help="Record a deduplicated dead-end entry.")
    p_dead.add_argument("--goal-id", required=True)
    p_dead.add_argument("--summary", required=True)
    p_dead.add_argument("--error-signature", required=True)
    p_dead.add_argument("--json", action="store_true")

    p_block = sub.add_parser("block", help="Record an active blocker and enter BLOCKED_GATE.")
    p_block.add_argument("--goal-id", required=True)
    p_block.add_argument("--kind", choices=[k.value for k in BlockerKind], required=True)
    p_block.add_argument("--detail", required=True)
    p_block.add_argument("--reset-at", default=None)
    p_block.add_argument("--expected-revision", type=int, default=None)
    p_block.add_argument("--note", default=None)
    p_block.add_argument("--json", action="store_true")

    p_resume = sub.add_parser(
        "resume",
        help="Resume a non-complete goal with CAS and monotonic accounting.",
    )
    p_resume.add_argument("--goal-id", required=True)
    p_resume.add_argument("--expected-revision", type=int, required=True)
    p_resume.add_argument("--to", dest="to_state", choices=[s.value for s in GoalState], default=None)
    p_resume.add_argument("--active-run-id", default=None)
    p_resume.add_argument("--tokens-used", type=int, default=None)
    p_resume.add_argument("--active-seconds", type=float, default=None)
    p_resume.add_argument("--clear-blockers", action="store_true")
    p_resume.add_argument(
        "--clear-blocker-kind",
        choices=[k.value for k in BlockerKind],
        default=None,
    )
    p_resume.add_argument("--note", default=None)
    p_resume.add_argument("--json", action="store_true")

    p_brief = sub.add_parser("brief", help="Print a compact plain-English slice card (<=80 lines).")
    p_brief.add_argument("--goal-id", required=True)
    p_brief.add_argument("--json", action="store_true")

    p_status = sub.add_parser("status", help="Show goal state, queue, blockers, and ledger.")
    p_status.add_argument("--goal-id", default=None)
    p_status.add_argument("--json", action="store_true")

    return parser


def main(argv: list[str] | None = None) -> int:
    parser = _build_parser()
    args = parser.parse_args(argv)
    db_path = Path(args.db) if args.db else default_db_path()
    try:
        with VGoalStore(db_path) as store:
            cmd = args.command
            if cmd == "init":
                goal = store.init_goal(
                    goal_id=args.goal_id,
                    title=args.title,
                    pack=args.pack,
                    mode=args.mode,
                    repo=args.repo,
                    baseline_sha=args.baseline_sha,
                    finish_line=args.finish_line,
                    active_run_id=args.active_run_id,
                )
                if args.json:
                    _emit_json(asdict(goal))
                else:
                    print(_goal_summary_text(goal))
                return 0

            if cmd == "queue-add":
                item = store.queue_add(
                    goal_id=args.goal_id,
                    title=args.title,
                    item_id=args.item_id,
                    seq=args.seq,
                    depends_on=args.depends_on,
                    paths=args.paths,
                )
                if args.json:
                    _emit_json(asdict(item))
                else:
                    print(f"{item.item_id}: seq={item.seq} status={item.status.value} title={item.title}")
                return 0

            if cmd == "queue-claim":
                item = store.queue_claim(goal_id=args.goal_id, worker_id=args.worker_id)
                if args.json:
                    _emit_json({"claimed": asdict(item) if item is not None else None})
                elif item is None:
                    print("no claimable queue item")
                else:
                    print(f"{item.item_id}: claimed by {item.worker_id} (seq={item.seq})")
                return 0

            if cmd == "queue-complete":
                item = store.queue_complete(
                    goal_id=args.goal_id,
                    item_id=args.item_id,
                    status=args.status,
                    worker_id=args.worker_id,
                    pr_url=args.pr_url,
                    head_sha=args.head_sha,
                    merge_sha=args.merge_sha,
                    check_cmd=args.check_cmd,
                    exit_code=args.exit_code,
                    note=args.note,
                )
                if args.json:
                    _emit_json(asdict(item))
                else:
                    print(f"{item.item_id}: status={item.status.value}")
                return 0

            if cmd == "transition":
                goal = store.transition(
                    goal_id=args.goal_id,
                    to_state=args.to_state,
                    expected_revision=args.expected_revision,
                    note=args.note,
                    tokens_used=args.tokens_used,
                    active_seconds=args.active_seconds,
                    active_run_id=args.active_run_id,
                )
                if args.json:
                    _emit_json(asdict(goal))
                else:
                    print(_goal_summary_text(goal))
                return 0

            if cmd == "dead-end":
                result = store.add_dead_end(
                    goal_id=args.goal_id,
                    summary=args.summary,
                    error_signature=args.error_signature,
                )
                if args.json:
                    _emit_json(asdict(result))
                else:
                    tag = "added" if result.created else "duplicate"
                    print(
                        f"dead-end {tag}: {result.dead_end.error_signature} (rev={result.revision})"
                    )
                return 0

            if cmd == "block":
                goal, blocker = store.block(
                    goal_id=args.goal_id,
                    kind=args.kind,
                    detail=args.detail,
                    reset_at=args.reset_at,
                    expected_revision=args.expected_revision,
                    note=args.note,
                )
                if args.json:
                    _emit_json({"goal": asdict(goal), "blocker": asdict(blocker)})
                else:
                    print(
                        f"{goal.goal_id}: state={goal.state.value} rev={goal.revision} blocker={blocker.kind.value}"
                    )
                return 0

            if cmd == "resume":
                goal = store.resume(
                    goal_id=args.goal_id,
                    expected_revision=args.expected_revision,
                    to_state=args.to_state,
                    active_run_id=args.active_run_id,
                    tokens_used=args.tokens_used,
                    active_seconds=args.active_seconds,
                    clear_blockers=args.clear_blockers,
                    clear_blocker_kind=args.clear_blocker_kind,
                    note=args.note,
                )
                if args.json:
                    _emit_json(asdict(goal))
                else:
                    print(_goal_summary_text(goal))
                return 0

            if cmd == "brief":
                text = store.brief(args.goal_id)
                if args.json:
                    _emit_json({"goal_id": args.goal_id, "brief": text})
                else:
                    print(text)
                return 0

            if cmd == "status":
                if args.goal_id:
                    st = store.status(args.goal_id)
                    if args.json:
                        _emit_json(asdict(st))
                    else:
                        print(store.brief(args.goal_id))
                else:
                    goals = store.list_goals()
                    if args.json:
                        _emit_json({"goals": [asdict(g) for g in goals]})
                    elif not goals:
                        print("no goals")
                    else:
                        for goal in goals:
                            print(_goal_summary_text(goal))
                return 0
    except (VGoalError, ValueError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
