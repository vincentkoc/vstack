import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

function openDb(dir) {
  const folder = join(dir, "openclaw-backplane");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(folder, "jobs.sqlite"));
  db.exec(`PRAGMA busy_timeout=2500;
    PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS watches(
      binding TEXT PRIMARY KEY,
      scope TEXT NOT NULL,
      job_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      session_key TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      last_state TEXT,
      last_updated_at INTEGER,
      last_progress_at INTEGER NOT NULL,
      stall_after_ms INTEGER NOT NULL DEFAULT 300000,
      active INTEGER NOT NULL DEFAULT 1,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS watch_events(
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      binding TEXT NOT NULL,
      dedupe_key TEXT NOT NULL UNIQUE,
      kind TEXT NOT NULL,
      summary TEXT NOT NULL,
      payload TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      notified INTEGER NOT NULL DEFAULT 0
    );`);
  return db;
}

export function registerWatch(dir, entry) {
  const now = Date.now();
  const db = openDb(dir);
  try {
    const stallAfterMs =
      Number.isInteger(entry.stallAfterMs) && entry.stallAfterMs >= 60_000 && entry.stallAfterMs <= 1_800_000
        ? entry.stallAfterMs
        : 300_000;
    db.prepare(
      `INSERT INTO watches(binding,scope,job_id,project_id,thread_id,session_key,agent_id,last_state,last_updated_at,last_progress_at,stall_after_ms,active,updated_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,1,?)
       ON CONFLICT(binding) DO UPDATE SET
         scope=excluded.scope,
         job_id=excluded.job_id,
         project_id=excluded.project_id,
         thread_id=excluded.thread_id,
         session_key=excluded.session_key,
         agent_id=excluded.agent_id,
         last_state=COALESCE(excluded.last_state, watches.last_state),
         last_updated_at=COALESCE(excluded.last_updated_at, watches.last_updated_at),
         last_progress_at=excluded.last_progress_at,
         stall_after_ms=excluded.stall_after_ms,
         active=1,
         updated_at=excluded.updated_at`,
    ).run(
      entry.binding,
      entry.scope,
      entry.jobId,
      entry.projectId,
      entry.threadId,
      entry.sessionKey,
      entry.agentId ?? "",
      entry.lastState ?? null,
      entry.lastUpdatedAt ?? null,
      now,
      stallAfterMs,
      now,
    );
    return db.prepare("SELECT * FROM watches WHERE binding=?").get(entry.binding);
  } finally {
    db.close();
  }
}

export function unregisterWatch(dir, binding) {
  const db = openDb(dir);
  try {
    const res = db
      .prepare("UPDATE watches SET active=0, updated_at=? WHERE binding=? AND active=1")
      .run(Date.now(), binding);
    return res.changes > 0;
  } finally {
    db.close();
  }
}

export function listWatches(dir, { scope, activeOnly = true } = {}) {
  const db = openDb(dir);
  try {
    if (scope && activeOnly) {
      return db
        .prepare("SELECT * FROM watches WHERE scope=? AND active=1 ORDER BY job_id")
        .all(scope);
    }
    if (scope) {
      return db.prepare("SELECT * FROM watches WHERE scope=? ORDER BY job_id").all(scope);
    }
    if (activeOnly) {
      return db.prepare("SELECT * FROM watches WHERE active=1 ORDER BY project_id, job_id").all();
    }
    return db.prepare("SELECT * FROM watches ORDER BY project_id, job_id").all();
  } finally {
    db.close();
  }
}

export function listWatchEvents(dir, binding, limit = 20) {
  const safeLimit = Number.isInteger(limit) && limit >= 1 && limit <= 100 ? limit : 20;
  const db = openDb(dir);
  try {
    return db
      .prepare(
        "SELECT id, binding, dedupe_key AS dedupeKey, kind, summary, payload, created_at AS createdAt, notified FROM watch_events WHERE binding=? ORDER BY id DESC LIMIT ?",
      )
      .all(binding, safeLimit)
      .map((row) => ({ ...row, payload: JSON.parse(row.payload), notified: Boolean(row.notified) }));
  } finally {
    db.close();
  }
}

export function recordWatchEvent(dir, { binding, dedupeKey, kind, summary, payload }) {
  const db = openDb(dir);
  try {
    const res = db
      .prepare(
        "INSERT OR IGNORE INTO watch_events(binding, dedupe_key, kind, summary, payload, created_at, notified) VALUES(?,?,?,?,?,?,0)",
      )
      .run(binding, dedupeKey, kind, summary, JSON.stringify(payload ?? {}), Date.now());
    return { inserted: res.changes === 1, id: Number(res.lastInsertRowid) };
  } finally {
    db.close();
  }
}

function updateWatchState(dir, binding, { lastState, lastUpdatedAt, lastProgressAt }) {
  const db = openDb(dir);
  try {
    db.prepare(
      "UPDATE watches SET last_state=?, last_updated_at=?, last_progress_at=?, updated_at=? WHERE binding=?",
    ).run(lastState ?? null, lastUpdatedAt ?? null, lastProgressAt, Date.now(), binding);
  } finally {
    db.close();
  }
}

function markNotified(dir, id) {
  const db = openDb(dir);
  try {
    db.prepare("UPDATE watch_events SET notified=1 WHERE id=?").run(id);
  } finally {
    db.close();
  }
}

export function evaluateWatchTransition(watch, row, cards = [], nowMs = Date.now()) {
  const pendingCards = Array.isArray(cards)
    ? cards.filter((c) => c?.status === "pending")
    : [];
  const waitingHuman = Boolean(
    row.waiting || row.state === "asking" || row.status === "waiting" || pendingCards.length > 0,
  );
  const remoteUpdatedAt = typeof row.updatedAt === "number" ? row.updatedAt : null;
  const progressed =
    remoteUpdatedAt !== null && remoteUpdatedAt !== watch.last_updated_at;
  const effectiveState = waitingHuman ? "awaiting_human" : row.state ?? "unknown";
  const nextProgressAt =
    effectiveState !== "working" || progressed || watch.last_state !== "working"
      ? nowMs
      : watch.last_progress_at;

  let event = null;
  if (waitingHuman && watch.last_state !== "awaiting_human") {
    const cardIds = pendingCards.map((c) => c.approvalId).sort().join(",");
    event = {
      kind: "approval_needed",
      dedupeKey: `${watch.binding}:approval:${remoteUpdatedAt ?? 0}:${cardIds}`,
      summary: `Backplane job ${watch.job_id} (${watch.thread_id}) needs owner decision${pendingCards.length ? ` (${pendingCards.length} approval card(s))` : " (pending question/approval)"}. Run approvals to review.`,
      payload: {
        jobId: watch.job_id,
        projectId: watch.project_id,
        threadId: watch.thread_id,
        state: row.state,
        pendingCards: pendingCards.map((c) => ({
          approvalId: c.approvalId,
          gateKind: c.gateKind,
          labelKey: c.labelKey,
        })),
      },
    };
  } else if (watch.last_state === "working" && effectiveState === "idle") {
    event = {
      kind: "turn_completed",
      dedupeKey: `${watch.binding}:done:${remoteUpdatedAt ?? nowMs}`,
      summary: `Backplane job ${watch.job_id} (${watch.thread_id}) finished its turn and is now idle. Inspect job_status and run verify before steering or finishing.`,
      payload: {
        jobId: watch.job_id,
        projectId: watch.project_id,
        threadId: watch.thread_id,
        updatedAt: remoteUpdatedAt,
      },
    };
  } else if (effectiveState === "failed" && watch.last_state !== "failed") {
    event = {
      kind: "turn_failed",
      dedupeKey: `${watch.binding}:fail:${remoteUpdatedAt ?? nowMs}`,
      summary: `Backplane job ${watch.job_id} (${watch.thread_id}) entered failed state. Inspect job_status and diff before retrying or restoring.`,
      payload: {
        jobId: watch.job_id,
        projectId: watch.project_id,
        threadId: watch.thread_id,
        updatedAt: remoteUpdatedAt,
      },
    };
  } else if (
    effectiveState === "working" &&
    nowMs - nextProgressAt >= watch.stall_after_ms
  ) {
    const bucket = Math.floor((nowMs - nextProgressAt) / watch.stall_after_ms);
    event = {
      kind: "stalled",
      dedupeKey: `${watch.binding}:stall:${remoteUpdatedAt ?? 0}:${bucket}`,
      summary: `Backplane job ${watch.job_id} (${watch.thread_id}) has been working with no progress for ${Math.round((nowMs - nextProgressAt) / 1000)}s. Inspect job_status, queue, or interrupt if wedged.`,
      payload: {
        jobId: watch.job_id,
        projectId: watch.project_id,
        threadId: watch.thread_id,
        stalledMs: nowMs - nextProgressAt,
        updatedAt: remoteUpdatedAt,
      },
    };
  }

  return {
    nextState: effectiveState,
    nextUpdatedAt: remoteUpdatedAt,
    nextProgressAt,
    event,
  };
}

export function createSupervisor({
  api,
  resolveConfig,
  connectClient,
  pollIntervalMs = 30_000,
  retryBaseMs = 2_000,
  retryMaxMs = 30_000,
  now = () => Date.now(),
}) {
  let running = false;
  let stateDir = null;
  let pollTimer = null;
  let lastError = null;
  // Map<projectId, { client, abort, subs: Map<threadId, { unsubscribe }>, retryMs, retryTimer, connecting }>
  const connections = new Map();
  const debounceTimers = new Map();

  function getDir() {
    return stateDir || api.runtime?.state?.resolveStateDir?.() || null;
  }

  function closeProject(projectId) {
    const conn = connections.get(projectId);
    if (!conn) return;
    connections.delete(projectId);
    if (conn.retryTimer) clearTimeout(conn.retryTimer);
    conn.abort?.abort();
    try {
      conn.client?.disconnect?.();
    } catch {
      /* ignore */
    }
  }

  function dispatchWakeup(watch, event) {
    const enqueue = api.runtime?.system?.enqueueSystemEvent;
    if (typeof enqueue !== "function") return false;
    try {
      enqueue(event.summary, {
        sessionKey: watch.session_key,
        contextKey: `backplane:${watch.project_id}:${watch.job_id}`,
      });
      return true;
    } catch {
      return false;
    }
  }

  async function inspectWatch(watch, client) {
    const dir = getDir();
    if (!dir || !running) return;
    let row;
    try {
      row = await client.status(watch.thread_id);
    } catch (err) {
      lastError = err?.code || err?.message || "STATUS_FAILED";
      return;
    }
    let cards = [];
    if (typeof client.approvalCards === "function") {
      try {
        cards = await client.approvalCards();
      } catch {
        cards = [];
      }
    }
    const transition = evaluateWatchTransition(watch, row, cards, now());
    updateWatchState(dir, watch.binding, {
      lastState: transition.nextState,
      lastUpdatedAt: transition.nextUpdatedAt,
      lastProgressAt: transition.nextProgressAt,
    });
    if (!transition.event) return;
    const saved = recordWatchEvent(dir, {
      binding: watch.binding,
      ...transition.event,
    });
    if (saved.inserted && dispatchWakeup(watch, transition.event)) {
      markNotified(dir, saved.id);
    }
  }

  function scheduleInspect(watch, client) {
    if (debounceTimers.has(watch.binding)) return;
    const timer = setTimeout(() => {
      debounceTimers.delete(watch.binding);
      if (running) void inspectWatch(watch, client);
    }, 250);
    timer.unref?.();
    debounceTimers.set(watch.binding, timer);
  }

  async function ensureProject(projectId, watches, config) {
    let conn = connections.get(projectId);
    if (conn?.connecting) return;
    if (!conn) {
      conn = {
        client: null,
        abort: new AbortController(),
        subs: new Map(),
        retryMs: retryBaseMs,
        retryTimer: null,
        connecting: true,
      };
      connections.set(projectId, conn);
      try {
        const client = await connectClient(
          { ...config, projectId },
          conn.abort.signal,
        );
        if (!running || connections.get(projectId) !== conn) {
          client.disconnect?.();
          return;
        }
        conn.client = client;
        conn.retryMs = retryBaseMs;
        conn.connecting = false;
        lastError = null;
      } catch (err) {
        conn.connecting = false;
        lastError = err?.code || err?.message || "CONNECT_FAILED";
        if (!running || connections.get(projectId) !== conn) return;
        const delay = conn.retryMs;
        conn.retryMs = Math.min(conn.retryMs * 2, retryMaxMs);
        conn.retryTimer = setTimeout(() => {
          conn.retryTimer = null;
          if (running) {
            closeProject(projectId);
            void sync();
          }
        }, delay);
        conn.retryTimer.unref?.();
        return;
      }
    }
    if (!conn.client) return;

    const wantedThreads = new Set(watches.map((w) => w.thread_id));
    for (const [threadId, sub] of conn.subs) {
      if (!wantedThreads.has(threadId)) {
        conn.subs.delete(threadId);
        void sub.unsubscribe?.();
      }
    }
    for (const watch of watches) {
      if (!conn.subs.has(watch.thread_id) && typeof conn.client.watchThread === "function") {
        try {
          const sub = await conn.client.watchThread(watch.thread_id, () => {
            const dir = getDir();
            if (!dir || !running) return;
            const fresh = listWatches(dir, { activeOnly: true }).find(
              (w) => w.binding === watch.binding,
            );
            if (fresh) scheduleInspect(fresh, conn.client);
          });
          conn.subs.set(watch.thread_id, sub);
        } catch (err) {
          lastError = err?.code || err?.message || "SUBSCRIBE_FAILED";
        }
      }
      await inspectWatch(watch, conn.client);
    }
  }

  async function sync() {
    if (!running) return;
    const dir = getDir();
    if (!dir) return;
    let active;
    try {
      active = listWatches(dir, { activeOnly: true });
    } catch (err) {
      lastError = err?.message || "STORE_FAILED";
      return;
    }
    if (!active.length) {
      for (const projectId of [...connections.keys()]) closeProject(projectId);
      return;
    }
    let config;
    try {
      config = resolveConfig();
    } catch (err) {
      lastError = err?.code || err?.message || "CONFIG_FAILED";
      return;
    }
    if (typeof config.deviceToken !== "string" || !config.deviceToken || !config.origin) {
      lastError = "SECRET_UNRESOLVED";
      return;
    }
    const allowed = new Set(
      Array.isArray(config.projects)
        ? config.projects.map((p) => p?.projectId).filter(Boolean)
        : config.projectId
          ? [config.projectId]
          : [],
    );
    const byProject = new Map();
    for (const watch of active) {
      if (!allowed.has(watch.project_id)) continue;
      if (!byProject.has(watch.project_id)) byProject.set(watch.project_id, []);
      byProject.get(watch.project_id).push(watch);
    }
    for (const projectId of [...connections.keys()]) {
      if (!byProject.has(projectId)) closeProject(projectId);
    }
    await Promise.all(
      [...byProject.entries()].map(([projectId, watches]) =>
        ensureProject(projectId, watches, config),
      ),
    );
  }

  return {
    async start(ctx) {
      stateDir = ctx?.stateDir || api.runtime?.state?.resolveStateDir?.() || stateDir;
      running = true;
      if (pollTimer) clearInterval(pollTimer);
      pollTimer = setInterval(() => {
        if (running) void sync();
      }, pollIntervalMs);
      pollTimer.unref?.();
      await sync();
    },
    async stop() {
      running = false;
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      for (const timer of debounceTimers.values()) clearTimeout(timer);
      debounceTimers.clear();
      for (const projectId of [...connections.keys()]) closeProject(projectId);
    },
    poke() {
      if (running) void sync();
    },
    sync,
    status() {
      const dir = getDir();
      const activeWatches = dir ? listWatches(dir, { activeOnly: true }).length : 0;
      return {
        running,
        activeWatches,
        connectedProjects: [...connections.entries()]
          .filter(([, c]) => Boolean(c.client))
          .map(([id]) => id),
        lastError,
      };
    },
  };
}
