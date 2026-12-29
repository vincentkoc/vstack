import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { register } from "../index.mjs";

const start = {
  goal: "Move the filter corner",
  doneWhen: "Report cutoff and revision",
  maxTurns: 3,
  title: "RC",
  text: "100 nF baseline",
};
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "bp-jobs-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const sent = [],
    row = { id: "t1", title: "RC", state: "working" },
    config = {
      origin: "https://hub.invalid",
      allowControl: true,
      projects: [
        { name: "Test", projectId: "p1", allowControl: true },
        { name: "Test", projectId: "p2" },
      ],
    };
  const client = {
    async createThread(input) {
      sent.push(input);
      return row;
    },
    async status(id) {
      assert.equal(id, "t1");
      return row;
    },
    async readThread(id) {
      return { thread: await client.status(id), entries: [] };
    },
    async interrupt(id) {
      sent.push({ id });
    },
    async followUp(id, text) {
      sent.push({ id, text });
      return { id: "msg" };
    },
  };
  function open(key = "one", projectId = "p1") {
    let factory;
    register(
      {
        pluginConfig: config,
        session: { controls: { registerControlUiDescriptor() {} } },
        runtime: { state: { resolveStateDir: () => dir } },
        registerGatewayMethod() {},
        registerTool(t) {
          factory = t;
        },
      },
      (cfg, signal, run) => run(client),
    );
    const ctx = { sessionKey: key, senderIsOwner: true, assertInvocationCurrent() {} };
    return async (action, params = {}) =>
      (await factory.create(ctx).execute("call", { action, jobId: "rc", projectId, ...params }))
        .details;
  }
  return { open, exec: open(), sent, client, row, config };
}
test("restart: recover goal, steer the running agent, explicitly finish after checking the evidence", async (t) => {
  const { exec, open, row, sent } = fixture(t);
  const first = await exec("job_start", start);
  assert.match(sent[0].text, /Report cutoff/);
  assert.equal(first.job.turns, 1);
  const restored = open();
  assert.deepEqual((await restored("job_status")).job, first.job);
  const second = await restored("steer", { revision: first.job.revision, text: "220 nF" });
  await assert.rejects(
    restored("steer", { revision: first.job.revision, text: "220 nF" }),
    /stale/,
  );
  row.state = "idle";
  const third = await restored("steer", { revision: second.job.revision, text: "150 nF" });
  assert.deepEqual(sent.slice(1), [
    { id: "t1", text: "220 nF" },
    { id: "t1", text: "150 nF" },
  ]);
  const revision = third.job.revision;
  await assert.rejects(exec("steer", { revision, text: "again" }), /remaining/);
  assert.match((await exec("job_status")).next, /Idle is not evidence/);
  await assert.rejects(exec("finish", { revision }), /verified evidence/);
  const result = await exec("finish", { revision, evidence: "rev C, cutoff 1061 Hz" });
  assert.equal(result.job.phase, "finished");
  await assert.rejects(exec("resume", { revision: result.job.revision, text: "more" }), /closed/);
});
test("attaching has no remote side effect, pause cannot imply rollback or an instant resume", async (t) => {
  const { exec, row, sent } = fixture(t);
  const attached = await exec("job_attach", {
    threadId: "t1",
    goal: start.goal,
    doneWhen: start.doneWhen,
  });
  assert.equal(sent.length, 0);
  const paused = await exec("pause", { revision: attached.job.revision });
  assert.equal(paused.receipt.interruptionRequested, true);
  assert.match((await exec("job_status")).next, /Pause requested/);
  const resume = { revision: paused.job.revision, text: "Only rerun the sweep" };
  await assert.rejects(exec("resume", resume), /phase/);
  row.state = "idle";
  await assert.rejects(exec("steer", resume), /phase/);
  const result = await exec("resume", resume);
  assert.equal(result.job.phase, "active");
  assert.deepEqual(sent, [{ id: "t1" }, { id: "t1", text: resume.text }]);
});
test("separate chat, project, origin, read-only controls and human decision gates", async (t) => {
  const { exec, open, config, row, sent } = fixture(t);
  const { job } = await exec("job_start", start);
  assert.deepEqual((await open("two")("jobs")).jobs, []);
  assert.deepEqual((await open("one", "p2")("jobs")).jobs, []);
  await assert.rejects(open("one", "p2")("job_start", start), /control/);
  const args = { revision: job.revision, text: "never" };
  row.waiting = 1;
  assert.match((await exec("job_status")).next, /Human decision/);
  for (const op of ["steer", "pause", "finish"])
    await assert.rejects(exec(op, args), /pending decision/);
  row.waiting = 0;
  config.allowControl = false;
  await assert.rejects(exec("steer", args), /control/);
  await assert.rejects(exec("steer", { ...args, threadId: "different" }), /bound/);
  assert.equal(sent.length, 1);
  config.origin = "https://different.invalid";
  assert.deepEqual((await exec("jobs")).jobs, []);
});
test("concurrent starts and competing steers never dispatch twice", async (t) => {
  const { exec, open, sent } = fixture(t);
  const parallel = async (a, b) => {
    const results = await Promise.allSettled([a, b]);
    assert.equal(results.filter((x) => x.status === "fulfilled").length, 1);
  };
  await parallel(exec("job_start", start), open()("job_start", start));
  assert.equal(sent.length, 1);
  const { job } = await exec("job_status");
  const args = { revision: job.revision, text: "once" };
  await parallel(exec("steer", args), open()("steer", args));
  assert.equal(sent.length, 2);
});
test("uncertain launch blocks replays, retains returned ID and reconciles only on the same thread", async (t) => {
  const { exec, open, client } = fixture(t);
  let calls = 0;
  client.createThread = async () => {
    calls++;
    throw Object.assign(new Error("no raw hub detail"), { threadId: "t1" });
  };
  await assert.rejects(exec("job_start", start), /outcome unknown/);
  const restored = open();
  await assert.rejects(restored("job_start", start), /already exists/);
  const { job } = await restored("job_status");
  assert.equal(job.threadId, "t1");
  assert.equal(job.pending, "job_start");
  const args = { revision: job.revision, evidence: "recovered original ID" };
  await assert.rejects(exec("steer", { ...args, text: "no" }), /uncertain/);
  await assert.rejects(exec("reconcile", args), /60 seconds/);
  t.mock.method(Date, "now", () => job.changedAt + 61000);
  await assert.rejects(exec("reconcile", { ...args, threadId: "other" }), /original thread/);
  const { job: fixed } = await restored("reconcile", args);
  assert.equal(fixed.phase, "paused");
  assert.equal(fixed.pending, null);
  assert.equal(calls, 1);
});
test("explicit redirects replace acceptance on acknowledgment, not on failure", async (t) => {
  const { exec, open, sent, client } = fixture(t);
  const { job } = await exec("job_start", start);
  const args = {
    revision: job.revision,
    text: "Rerun",
    goal: "Compare 150 nF",
    doneWhen: "Report both cutoffs",
  };
  await assert.rejects(exec("steer", { ...args, maxTurns: 50 }), /fixed/);
  const changed = await exec("steer", args);
  assert.equal(
    sent[1].text,
    "Updated objective: Compare 150 nF\nAcceptance: Report both cutoffs\nDirection: Rerun",
  );
  assert.equal(changed.job.goal, args.goal);
  client.followUp = async () => {
    throw new Error("private details");
  };
  await assert.rejects(
    exec("steer", { ...args, revision: changed.job.revision, doneWhen: "Unacknowledged" }),
    /outcome unknown/,
  );
  assert.equal((await open()("job_status")).job.doneWhen, args.doneWhen);
});
test("a human decision appearing immediately before an interrupt prevents dispatch", async (t) => {
  const { exec, row, sent, client } = fixture(t);
  const { job } = await exec("job_start", start);
  let n = 0;
  client.status = async () => ({ ...row, waiting: ++n > 1 });
  await assert.rejects(exec("pause", { revision: job.revision }), /outcome unknown/);
  assert.equal(sent.length, 1);
  client.readThread = async () => {
    throw new Error("private details");
  };
  await assert.rejects(
    exec("job_status"),
    /^Error: Backplane: REQUEST_FAILED\. Check pairing and thread\.$/,
  );
});
test("an active thread cannot be rebound or controlled directly from any chat", async (t) => {
  const { exec, open, sent } = fixture(t);
  await exec("job_start", start);
  const other = open("other");
  await assert.rejects(
    other("job_attach", { ...start, threadId: "t1", jobId: "second" }),
    /managed thread/,
  );
  for (const action of ["followup", "interrupt"])
    await assert.rejects(
      other(action, { jobId: undefined, threadId: "t1", text: "bypass" }),
      /managed thread/,
    );
  assert.equal(sent.length, 1);
});
test("recover a redirected objective from explicit evidence, without resending", async (t) => {
  const { exec, client, sent } = fixture(t);
  const { job } = await exec("job_start", start);
  client.followUp = async () => {
    throw new Error("lost acknowledgment");
  };
  await assert.rejects(
    exec("steer", { revision: job.revision, goal: "revised goal", text: "change" }),
    /unknown/,
  );
  const { job: pending } = await exec("job_status");
  assert.equal(pending.proposed.goal, "revised goal");
  t.mock.method(Date, "now", () => pending.changedAt + 61000);
  const args = { revision: pending.revision, evidence: "Read matching redirect in thread" };
  await assert.rejects(exec("reconcile", args), /acceptProposal/);
  const { job: fixed } = await exec("reconcile", { ...args, acceptProposal: true });
  assert.equal(fixed.goal, "revised goal");
  assert.equal(fixed.proposed, null);
  assert.equal(sent.length, 1);
});
test("a pre-send refusal consumes no turn or changes the job goal", async (t) => {
  const { exec, client, sent } = fixture(t);
  const { job } = await exec("job_attach", { ...start, threadId: "t1" });
  await exec("steer", { revision: job.revision, text: "begin" });
  assert.match(sent[0].text, /Move the filter corner/);
  client.followUp = async () => {
    throw Object.assign(new Error("pending"), { code: "APPROVAL_PENDING", notDispatched: true });
  };
  const current = (await exec("job_status")).job;
  await assert.rejects(
    exec("steer", { revision: current.revision, goal: "new", text: "change" }),
    /no command sent/,
  );
  const { job: restored } = await exec("job_status");
  assert.equal(restored.turns, current.turns);
  assert.equal(restored.pending, null);
  assert.equal(restored.goal, start.goal);
});
