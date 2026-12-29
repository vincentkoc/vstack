import { follow } from "./follow.mjs";
import { listWatchEvents, registerWatch, unregisterWatch } from "./supervisor.mjs";
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export const jobActions = [
  "jobs",
  "job_start",
  "job_attach",
  "job_status",
  "job_follow",
  "job_watch",
  "job_unwatch",
  "job_events",
  "steer",
  "pause",
  "resume",
  "finish",
  "reconcile",
];
const clean = (v, n) => typeof v === "string" && v.trim().length > 0 && v.length <= n;
function requireJob(ok, message) {
  if (!ok) throw new Error(`Backplane job: ${message}`);
}
export const awaitingHuman = "approval or question pending in Backplane";
const pending = (row) => row.state === awaitingHuman;
const quiet = (row) => ["idle", "failed"].includes(row.state) && !pending(row);
function nextStep(job, row) {
  if (job.pending)
    return "Check the original thread. Resolve uncertainty with reconcile; never replay.";
  if (pending(row)) return "Human decision in Backplane; do not answer or continue.";
  if (job.phase === "finished") return "Closed locally; no further sends.";
  if (job.phase === "paused")
    return quiet(row)
      ? "Paused. Resume only on explicit direction."
      : "Pause requested; check remote work before continuing.";
  if (!quiet(row)) return "In progress; wait or steer only on explicit direction.";
  if (row.state === "failed") return "Inspect the failure. Do not retry automatically.";
  return "Review the actual artifacts against doneWhen. Idle is not evidence of completion.";
}

// Compare-and-swap before each remote write covers concurrent calls, host
// restarts and a lost reply. Never keep a transaction open over the network.
const key = (...values) => createHash("sha256").update(JSON.stringify(values)).digest("hex");
const binding = (origin, project, thread) => key(new URL(origin).origin, project, thread);

export function checkUnmanaged(api, config, projectId, threadId) {
  const dir = api.runtime.state?.resolveStateDir();
  if (!dir) return; // Legacy hosts without persistent job support.
  const db = store(dir, "");
  try {
    requireJob(
      !db.bound(binding(config.origin, projectId, threadId)),
      "managed thread; use job_status and job controls in the original chat",
    );
  } finally {
    db.close();
  }
}
function store(dir, scope, origin) {
  const folder = join(dir, "openclaw-backplane");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(folder, "jobs.sqlite"));
  try {
    db.exec(`PRAGMA busy_timeout=2500;
      CREATE TABLE IF NOT EXISTS jobs(scope TEXT NOT NULL,name TEXT NOT NULL,rev INTEGER NOT NULL,body TEXT NOT NULL,binding TEXT UNIQUE,PRIMARY KEY(scope,name));`);
    return {
      close: () => db.close(),
      bound: (id) => db.prepare("SELECT 1 FROM jobs WHERE binding=?").get(id),
      list: () =>
        db
          .prepare("SELECT body FROM jobs WHERE scope=? ORDER BY name")
          .all(scope)
          .map((r) => JSON.parse(r.body)),
      get: (name) => {
        const row = db.prepare("SELECT body FROM jobs WHERE scope=? AND name=?").get(scope, name);
        return row && JSON.parse(row.body);
      },
      save: (job, patch) => {
        const rev = job.revision + 1,
          updated = { ...job, ...patch, revision: rev, changedAt: Date.now() };
        const body = JSON.stringify(updated);
        const bound =
          updated.threadId && updated.phase !== "finished"
            ? binding(origin, job.projectId, updated.threadId)
            : null;
        const r =
          job.revision === 0
            ? db
                .prepare("INSERT OR IGNORE INTO jobs VALUES(?,?,?,?,?)")
                .run(scope, job.jobId, rev, body, bound)
            : db
                .prepare(
                  "UPDATE OR IGNORE jobs SET rev=?,body=?,binding=? WHERE scope=? AND name=? AND rev=?",
                )
                .run(rev, body, bound, scope, job.jobId, job.revision);
        requireJob(
          r.changes === 1,
          "managed thread or concurrent change; inspect job_status before continuing",
        );
        return updated;
      },
    };
  } catch (e) {
    db.close();
    throw e;
  }
}

export async function manage({
  api,
  ctx,
  config,
  project,
  args,
  run,
  assertCurrent,
  identifier,
  signal,
  supervisor,
}) {
  const { action, jobId, revision, threadId, text, goal, doneWhen, evidence, maxTurns = 6 } = args;
  const { projectId, allowControl } = project;
  const stateDir = api.runtime.state.resolveStateDir();
  const scope = key(ctx.agentId ?? "", ctx.sessionKey, new URL(config.origin).origin, projectId);
  const redirect = action === "steer" || action === "resume";
  const readonlyJob =
    action === "jobs" || action === "job_status" || action === "job_events";
  requireJob(
    action === "job_start" ||
      action === "job_attach" ||
      readonlyJob ||
      (args.maxTurns === undefined && (redirect || (goal === undefined && doneWhen === undefined))),
    "goal and doneWhen may change only on steer or resume; budget is fixed",
  );
  const db = store(stateDir, scope, config.origin);
  try {
    if (action === "jobs") return { jobs: db.list() };
    requireJob(
      typeof jobId === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(jobId),
      "choose a short jobId (letters, numbers, dash, underscore)",
    );
    let job = db.get(jobId);
    const create = action === "job_start" || action === "job_attach";
    requireJob(
      create ? !job : job,
      create ? "already exists; inspect job_status" : "not found in this chat and project",
    );
    requireJob(
      threadId === undefined || action === "job_attach" || action === "reconcile",
      "thread already bound",
    );
    const save = (patch) => {
      assertCurrent();
      job = db.save(job, patch);
    };
    const jobBinding = (tid) => binding(config.origin, projectId, tid);
    const enrollWatch = (tid, remoteRow) => {
      const stallAfterMs =
        args.stallAfterSeconds !== undefined ? args.stallAfterSeconds * 1000 : 300_000;
      const watch = registerWatch(stateDir, {
        binding: jobBinding(tid),
        scope,
        jobId,
        projectId,
        threadId: tid,
        sessionKey: ctx.sessionKey,
        agentId: ctx.agentId ?? "",
        lastState: remoteRow?.state ?? null,
        lastUpdatedAt: remoteRow?.updatedAt ?? null,
        stallAfterMs,
      });
      supervisor?.poke?.();
      return watch;
    };
    if (create) {
      requireJob(
        clean(goal, 2000) &&
          clean(doneWhen, 2000) &&
          Number.isInteger(maxTurns) &&
          maxTurns >= 1 &&
          maxTurns <= 50,
        "goal, doneWhen and a 1–50 turn budget required",
      );
      job = { jobId, projectId, goal, doneWhen, maxTurns, turns: 0, phase: "active", revision: 0 };
      if (action === "job_attach") {
        requireJob(identifier(threadId), "exact existing thread required");
        const row = await run({ action: "status", threadId });
        save({ threadId });
        const watch = args.watch ? enrollWatch(threadId, row) : undefined;
        return { job, remote: row, ...(watch ? { watch } : {}) };
      }
      requireJob(
        allowControl && clean(args.title, 160) && clean(text, 11000),
        "control, title and bounded first instruction required",
      );
    } else if (action === "job_status") {
      if (!job.threadId)
        return {
          job,
          next:
            job.phase === "not-started"
              ? "No send attempted. Correct the connection and use a new jobId."
              : nextStep(job, {}),
        };
      const remote = await run({ action: "read", threadId: job.threadId });
      return { job, remote, next: nextStep(job, remote) };
    } else if (action === "job_events") {
      requireJob(job.threadId, "no thread; inspect job_status");
      const events = listWatchEvents(stateDir, jobBinding(job.threadId), args.limit);
      return { job, events, supervisor: supervisor?.status?.() };
    } else if (action === "job_watch") {
      requireJob(job.threadId, "no thread; inspect job_status");
      requireJob(job.phase !== "finished", "already closed");
      const remote = await run({ action: "status", threadId: job.threadId });
      const watch = enrollWatch(job.threadId, remote);
      return { job, remote, watch, supervisor: supervisor?.status?.() };
    } else if (action === "job_unwatch") {
      requireJob(job.threadId, "no thread; inspect job_status");
      const unwatched = unregisterWatch(stateDir, jobBinding(job.threadId));
      supervisor?.poke?.();
      return { job, unwatched, supervisor: supervisor?.status?.() };
    } else {
      requireJob(revision === job.revision, "stale revision; inspect job_status");
      requireJob(job.phase !== "finished", "already closed");
      if (action === "reconcile") {
        requireJob(
          job.pending && Date.now() - job.changedAt > 60000,
          "only reconcile an uncertain write after 60 seconds",
        );
        requireJob(
          clean(evidence, 2000) &&
            identifier(job.threadId ?? threadId) &&
            (!job.threadId || !threadId || threadId === job.threadId),
          "verify the original thread and supply evidence",
        );
        const id = job.threadId ?? threadId,
          remote = await run({ action: "read", threadId: id });
        if (job.proposed)
          requireJob(
            typeof args.acceptProposal === "boolean",
            "check the thread and specify acceptProposal for the proposed goal change",
          );
        save({
          threadId: id,
          pending: null,
          reconciliation: evidence,
          phase: "paused",
          ...(args.acceptProposal ? job.proposed : {}),
          proposed: null,
        });
        return { job, remote };
      }
      requireJob(job.threadId, "no thread; inspect job_status");
      requireJob(!job.pending, "uncertain dispatch; inspect the thread and reconcile first");
    }
    if (action === "job_follow") {
      requireJob(allowControl && job.phase === "active", "active job with control required");
      const current = () => db.get(jobId).revision === job.revision;
      const outcome = await follow({
        args,
        identifier,
        run,
        assertCurrent,
        current,
        signal,
        getJob: () => job,
        claim: () => save({}),
        send: dispatch,
      });
      return { job: db.get(jobId), follow: outcome };
    }
    let op;
    if (action === "job_start") {
      op = {
        action: "start",
        title: args.title,
        text: `Objective: ${goal}\nAcceptance: ${doneWhen}\nFirst step: ${text}\nStop at human decisions. Report revision and evidence; do not self-approve.`,
        ...(args.env !== undefined ? { env: args.env } : {}),
        ...(args.provider !== undefined ? { provider: args.provider } : {}),
        ...(args.account !== undefined ? { account: args.account } : {}),
        ...(args.model !== undefined ? { model: args.model } : {}),
        ...(args.effort !== undefined ? { effort: args.effort } : {}),
        ...(args.runtime !== undefined ? { runtime: args.runtime } : {}),
        ...(args.attachments !== undefined ? { attachments: args.attachments } : {}),
      };
    } else {
      const remote = await run({ action: "status", threadId: job.threadId });
      requireJob(!pending(remote), "resolve the pending decision in Backplane first");
      if (action === "finish") {
        requireJob(
          remote.state === "idle" && clean(evidence, 2000),
          "idle thread and verified evidence required",
        );
        save({ phase: "finished", evidence });
        unregisterWatch(stateDir, jobBinding(job.threadId));
        supervisor?.poke?.();
        return { job, remote };
      }
      if (action === "pause") {
        if (quiet(remote)) {
          save({ phase: "paused" });
          return { job, remote };
        }
        requireJob(allowControl && remote.state === "working", "cannot interrupt in this state");
        op = { action: "interrupt", threadId: job.threadId, expected: ["working"] };
      } else {
        requireJob(
          allowControl && clean(text, 11000) && job.turns < job.maxTurns,
          "control, explicit direction and remaining turns required",
        );
        requireJob(
          action === "resume"
            ? job.phase === "paused" && quiet(remote)
            : action === "steer" &&
                job.phase === "active" &&
                (quiet(remote) || remote.state === "working"),
          "check job phase and remote state",
        );
        requireJob(
          (goal === undefined || clean(goal, 2000)) &&
            (doneWhen === undefined || clean(doneWhen, 2000)),
          "provide a nonempty objective or acceptance criteria",
        );
        const direction =
          goal === undefined && doneWhen === undefined && (job.turns > 0 || action === "resume")
            ? text
            : `Updated objective: ${goal ?? job.goal}\nAcceptance: ${doneWhen ?? job.doneWhen}\nDirection: ${text}`;
        op = {
          action: "followup",
          threadId: job.threadId,
          text: direction,
          expected: action === "resume" ? ["idle", "failed"] : ["idle", "failed", "working"],
        };
      }
    }
    return await dispatch(op);

    // Manual and monitored sends share one reservation, receipt and recovery path.
    async function dispatch(op, guard) {
      const priorTurns = job.turns;
      const proposed =
        redirect && (goal !== undefined || doneWhen !== undefined)
          ? { goal: goal ?? job.goal, doneWhen: doneWhen ?? job.doneWhen }
          : null;
      save({ pending: action, proposed, turns: job.turns + (action === "pause" ? 0 : 1) });
      let receipt;
      try {
        receipt = await run(op, guard);
      } catch (e) {
        const code = /^[A-Z_]{1,40}$/.test(e?.code) ? ` (${e.code})` : "";
        if (e?.notDispatched && !e.threadId) {
          save({
            pending: null,
            proposed: null,
            turns: priorTurns,
            ...(action === "job_start" ? { phase: "not-started" } : {}),
          });
          throw new Error(
            `Backplane job: no command sent${code}; remote work outcome unknown. Check job_status.`,
          );
        }
        if (action === "job_start" && identifier(e?.threadId)) save({ threadId: e.threadId });
        throw new Error(
          `Backplane job: outcome unknown${code}; inspect job_status and original thread. Do not resend.`,
        );
      }
      requireJob(
        (action !== "job_follow" || identifier(receipt.posted)) &&
          identifier(receipt.threadId) &&
          (!job.threadId || job.threadId === receipt.threadId),
        "missing receipt; reconcile first",
      );
      save({
        threadId: receipt.threadId,
        phase: action === "pause" ? "paused" : "active",
        pending: null,
        proposed: null,
        goal: goal ?? job.goal,
        doneWhen: doneWhen ?? job.doneWhen,
        lastAction: action,
        lastPosted: receipt.posted ?? null,
      });
      if (action === "job_start" && args.watch) {
        enrollWatch(receipt.threadId, { state: receipt.state ?? "working", updatedAt: receipt.updatedAt });
      }
      return { job, receipt };
    }
  } finally {
    db.close();
  }
}
