import { setTimeout as sleep } from "node:timers/promises";

// Only the private observe operation sees complete native entries. Never return
// a page or feed report text (including fields named "next") back to a writer.
export function samePage(a, b) {
  return (
    a.thread.id === b.thread.id &&
    a.thread.updatedAt === b.thread.updatedAt &&
    b.thread.state === "idle" &&
    !blocked(b.thread) &&
    JSON.stringify(a.entries) === JSON.stringify(b.entries)
  );
}

function blocked(row) {
  if (row.waiting || row.state === "asking" || row.status === "waiting")
    return "human decision required";
  if (row.state === "failed" || row.status === "failed") return "remote failure";
  if (
    !["working", "idle"].includes(row.state) ||
    row.archived ||
    (row.status &&
      !(row.state === "working" ? ["active"] : ["finished", "settled", "inactive"]).includes(
        row.status,
      ))
  )
    return "remote state changed or blocked";
}

function isCheckpointStep(entry) {
  return entry?.kind === "step" && !entry.tool && /^step:[0-9a-f]+$/i.test(entry.id ?? "");
}

function isBenignNote(entry) {
  return (
    entry?.kind === "note" &&
    (entry.tone === "thinking" || (entry.tone === "warn" && entry.label === "git"))
  );
}

function parseReport(report, seen, criterion) {
  if (
    report?.kind !== "assistant" ||
    seen.has(report.id) ||
    typeof report.text !== "string" ||
    report.text.length > 512000
  )
    return;
  const text = report.text.trim();
  let data;
  try {
    data = JSON.parse(text.match(/^```json\s+([\s\S]*?)\s*```$/i)?.[1] ?? text);
  } catch {
    return;
  }
  const valid = (row) =>
    row &&
    typeof row === "object" &&
    !Array.isArray(row) &&
    !row.error &&
    !row.failed &&
    !row.isError &&
    row.ok !== false &&
    row.success !== false &&
    (row.status === undefined || ["ok", "done", "success", "SIM_OK"].includes(row.status));
  if (!valid(data)) return;
  const rows = Object.hasOwn(data, "results") ? data.results : [data];
  if (
    !Array.isArray(rows) ||
    (data.results && data.run) ||
    !rows.every((r) => valid(r) && (!Object.hasOwn(r, "run") || valid(r.run)))
  )
    return;
  const run = rows.at(-1)?.run;
  const measures = run?.measures;
  if (
    !measures ||
    typeof measures !== "object" ||
    Array.isArray(measures) ||
    !Object.hasOwn(measures, criterion.measure)
  )
    return;
  const value = measures[criterion.measure];
  if (!Number.isFinite(value)) return;
  return { ...criterion, value, entryId: report.id };
}

// data/1 exposes a tool activity and a posted report, not a solver log. Check
// only the last report after the last tool, ignoring trailing git design-change
// checkpoints, and never accept a claim in prose or an older run.
function measurement(turn, seen, criterion) {
  const active = turn.filter((e) => !isCheckpointStep(e));
  const tool = active.findLast((e) => e.kind === "tool" || e.kind === "step");
  const report = active.at(-1);
  const parsed = parseReport(report, seen, criterion);
  if (!parsed) return;
  if (tool?.tool?.name !== "kicad_sim" || tool.tool.state !== "done" || seen.has(tool.id))
    return { missingTool: true };
  return { ...parsed, toolId: tool.id };
}

export async function follow({
  args,
  identifier,
  run,
  assertCurrent,
  current,
  getJob,
  claim,
  send,
  signal,
}) {
  const { entryId, measure, minimum, maximum, text, timeoutSeconds = 60, directions = [] } = args;
  const direction = (s) => typeof s === "string" && s.trim() && s.length <= 2000;
  if (
    !identifier(entryId) ||
    typeof measure !== "string" ||
    !/^[A-Za-z0-9_.-]{1,64}$/.test(measure) ||
    !Number.isFinite(minimum) ||
    !Number.isFinite(maximum) ||
    minimum > maximum ||
    !Number.isInteger(timeoutSeconds) ||
    timeoutSeconds < 1 ||
    timeoutSeconds > 180 ||
    (text !== undefined && !direction(text)) ||
    !Array.isArray(directions) ||
    directions.length > 3 ||
    !directions.every(direction)
  ) {
    throw new Error(
      "Backplane job: latest user entryId, measure, numeric minimum/maximum, 1–180 seconds and at most 3 bounded directions required",
    );
  }
  const { threadId } = getJob();
  const deadline = performance.now() + timeoutSeconds * 1000;
  const timer = AbortSignal.timeout(timeoutSeconds * 1000);
  const expired = () => timer.aborted || performance.now() >= deadline;
  const guard = {
    signal: AbortSignal.any([signal, timer]),
    check() {
      assertCurrent();
      if (!current() || expired()) throw new Error("Monitor stopped");
    },
  };
  let polls = 0,
    sent = 0,
    next = 0,
    anchor = entryId,
    result;
  const stop = (reason, status = "blocked") => ({ status, reason, polls, sent, result });
  const read = async () => {
    guard.check();
    const page = await run({ action: "observe", threadId }, guard);
    guard.check();
    return page;
  };
  const seen = new Set();
  // A CAS consumes the requested revision once. No persistent runner, queue or
  // lease: pause, steer, finish or a new owner invocation can supersede us.
  claim();
  try {
    while (polls < 90) {
      const page = await read();
      const { thread, entries } = page;
      polls++;
      const reason = blocked(thread);
      if (reason) return stop(reason);
      if (
        thread.id !== threadId ||
        !Number.isSafeInteger(thread.updatedAt) ||
        !entries.every((e) => identifier(e.id)) ||
        new Set(entries.map((e) => e.id)).size !== entries.length
      )
        return stop("unverifiable thread or entries");
      const index = entries.findLastIndex((e) => e.kind === "user");
      if (
        index < 0 ||
        entries[index].id !== anchor ||
        (sent && entries.slice(0, index).some((e) => e.kind === "user" && !seen.has(e.id)))
      )
        return stop("user intervention or missing turn anchor");
      const turn = entries.slice(index + 1);
      if (
        turn.some(
          (e) =>
            e.kind === "ask" ||
            e.ask ||
            e.tool?.state === "failed" ||
            !["assistant", "tool", "step", "note"].includes(e.kind) ||
            (e.kind === "note" && !isBenignNote(e)),
        )
      )
        return stop("decision, failure or intervention in turn");
      let instruction;
      if (polls === 1) {
        for (const entry of entries) seen.add(entry.id);
        if (thread.state === "idle") {
          if (!text) return stop("idle at start; no new result");
          instruction = text;
        } else if (text) return stop("cannot send initial direction to active turn");
      } else if (thread.state === "idle") {
        const measured = measurement(turn, seen, { measure, minimum, maximum });
        if (measured?.missingTool) {
          result = undefined;
          return stop(
            thread.provider === "codex"
              ? "report posted without kicad_sim tool activity (Backplane 0.17.3 Codex omits MCP tool logs)"
              : "missing or invalid new kicad_sim report",
          );
        }
        result = measured;
        if (!result || turn.some((e) => e.kind === "tool" && e.tool?.state !== "done"))
          return stop("missing or invalid new kicad_sim report");
        if (result.value >= minimum && result.value <= maximum) {
          if (!samePage(page, await read())) return stop("thread changed during verification");
          return stop("reported measurement in range; verify remaining job criteria", "matched");
        }
        instruction = directions[next++];
        if (!instruction) return stop("out of range; no approved direction left");
      }
      if (instruction) {
        if (getJob().turns >= getJob().maxTurns) return stop("turn budget exhausted");
        if (polls >= 90 || deadline - performance.now() < 1000)
          return stop("insufficient monitor budget");
        for (const entry of entries) seen.add(entry.id);
        guard.check();
        const { receipt } = await send(
          { action: "followup", threadId, text: instruction, expected: ["idle"], baseline: page },
          guard,
        );
        sent++;
        anchor = receipt.posted;
        if (seen.has(anchor)) return stop("duplicate receipt; inspect original thread");
      }
      if (polls < 90)
        await sleep(Math.min(2000, Math.max(1, deadline - performance.now())), undefined, {
          signal: guard.signal,
        });
    }
    return stop("poll budget exhausted");
  } catch {
    assertCurrent();
    if (!current()) return stop("job revision changed");
    if (getJob().pending)
      return stop("uncertain send; inspect original thread and reconcile, never replay");
    return stop(
      expired()
        ? "monitor timed out; check job_status"
        : "read or dispatch stopped; check job_status, never replay",
    );
  }
}
