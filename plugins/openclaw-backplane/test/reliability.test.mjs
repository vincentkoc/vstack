import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect } from "../native/index.mjs";
import { register } from "../index.mjs";
import {
  createSupervisor,
  evaluateWatchTransition,
  listWatchEvents,
  listWatches,
  registerWatch,
  unregisterWatch,
} from "../supervisor.mjs";
import { inspectPcb, inspectSchematic, verifyThread } from "../verify.mjs";

const SAMPLE_SCH_V10 = `(kicad_sch
  (version 20261130)
  (generator "eeschema")
  (generator_version "10.9")
  (lib_symbols
    (symbol "Device:C"
      (property "Reference" "C")
      (property "Value" "C")
    )
  )
  (symbol
    (lib_id "Device:R")
    (property "Reference" "R1")
    (property "Value" "1k")
    (property "Footprint" "Resistor_SMD:R_0603_1608Metric")
  )
  (symbol
    (lib_id "Device:C")
    (property "Reference" "C1")
    (property "Value" "150n")
    (property "Footprint" "Capacitor_SMD:C_0603_1608Metric")
  )
  (symbol
    (lib_id "power:GND")
    (property "Reference" "#PWR01")
    (property "Value" "GND")
  )
  (label "VOUT")
  (global_label "VIN")
)`;

const SAMPLE_PCB = `(kicad_pcb
  (version 20241229)
  (generator "pcbnew")
  (generator_version "9.0")
  (net 0 "")
  (net 1 "VOUT")
  (footprint "Resistor_SMD:R_0603_1608Metric"
    (layer "F.Cu")
    (property "Reference" "R1")
    (property "Value" "1k")
  )
  (segment (start 0 0) (end 10 0) (width 0.25) (layer "F.Cu") (net 1))
  (via (at 10 0) (size 0.6) (drill 0.3) (layers "F.Cu" "B.Cu") (net 1))
)`;

function makeMockWsFixture(handler, features = ["viewers", "files", "diff", "picker", "queue", "accounts", "approvalcards", "threadContext"]) {
  const sockets = [];
  class MockSocket {
    sent = [];
    constructor(url, opts) {
      Object.assign(this, { url, opts });
      sockets.push(this);
      queueMicrotask(() =>
        this.emit({ t: "hello", proto: "data/1", version: "0.17.3", hub: "lobster", features }),
      );
    }
    close() {
      this.closed = true;
      this.onclose?.();
    }
    emit(frame) {
      this.onmessage?.({ data: frame instanceof ArrayBuffer ? frame : JSON.stringify(frame) });
    }
    send(raw) {
      const req = JSON.parse(raw);
      this.sent.push(req);
      const res = handler(req, this);
      if (res !== undefined) {
        this.emit({ t: "reply", id: req.id, ok: true, result: res });
      }
    }
  }
  return {
    sockets,
    connect: (overrides = {}) =>
      connect({
        origin: "https://hub.invalid:10443",
        projectId: "p1",
        allowedProjectIds: ["p1"],
        pairedDeviceToken: "tok",
        WebSocketImpl: MockSocket,
        ...overrides,
      }),
  };
}

test("native Phase 1: thread profile defers send until account & runtime are picked, redacts emails, and validates file paths", async () => {
  const row = { id: "t1", project: "p1", title: "RC", state: "idle", waiting: 0, updatedAt: 100 };
  const f = makeMockWsFixture(({ m, p }) => {
    if (m === "threads.list") return { threads: [row], next: null };
    if (m === "thread.create") return { thread: row };
    if (m === "thread.picker") {
      return {
        picker: {
          sections: [
            {
              action: "account",
              choices: [{ label: "OCF · gateway", value: "acc-1\x1f2" }],
            },
          ],
        },
      };
    }
    if (m === "thread.pick") return { thread: { ...row, [p.action]: p.value } };
    if (m === "message.send") return { entry: { id: "e1", kind: "user", text: p.text, clientId: p.clientId } };
    if (m === "accounts.page") {
      return {
        providers: [
          {
            provider: "codex",
            title: "Codex",
            accounts: [
              { id: "acc-1", provider: "codex", label: "Main", email: "secret@example.com", state: "connected", active: true },
            ],
          },
        ],
      };
    }
    if (m === "thread.context") return { thread: "t1", provider: "codex", model: "o4", cwd: "/proj", mcp: ["backplane"], skills: [{ name: "kicad-bom" }] };
    if (m === "files.find") return { thread: "t1", files: ["lowpass.kicad_sch"] };
    if (m === "files.load") return { thread: "t1", path: p.path, text: SAMPLE_SCH_V10, sha: "abc", size: SAMPLE_SCH_V10.length, binary: false, truncated: false };
    if (m === "viewer.diff") return { thread: "t1", diff: "diff --git a/lowpass.kicad_sch b/lowpass.kicad_sch\n" };
    if (m === "files.git") return { thread: "t1", repo: true, branch: "worktree-1", head: "deadbeef", badges: { "lowpass.kicad_sch": "M" } };
    if (m === "thread.queue") return { rows: [{ id: "q1", text: "queued" }], more: "" };
    if (m === "queue.act") return {};
    if (m === "thread.restore") return {};
    if (m === "approval.cards.get") return { cards: [{ approval_id: "card-1", gate_kind: "bot_action", status: "pending", label_key: "run", args: [], scopes: [{ scope: "once" }], revision: "r1" }] };
    if (m === "approval.cards.act") return { ok: true };
    if (m === "ask.answer") return {};
    if (m === "subscribe") return { sub: 7 };
    if (m === "unsubscribe") return {};
    return {};
  });

  const client = await f.connect();
  const [ws] = f.sockets;

  const created = await client.createThread({
    title: "RC",
    text: "Run sim",
    env: "worktree",
    provider: "codex",
    clientId: "cid-1",
    profile: { provider: "codex", account: "acc-1", runtime: "auto-accept-edits" },
  });
  assert.equal(created.id, "t1");
  assert.equal(created.initialEntryId, "e1");
  // Verify exact ordering: thread.create (without text!) -> thread.pick(provider) -> thread.picker -> thread.pick(account with epoch!) -> thread.pick(runtime) -> message.send
  assert.equal(ws.sent[0].m, "thread.create");
  assert.equal(ws.sent[0].p.env, "worktree");
  assert.equal(ws.sent[0].p.text, undefined);
  assert.equal(ws.sent[1].m, "thread.pick");
  assert.equal(ws.sent[2].m, "thread.picker");
  assert.equal(ws.sent[3].m, "thread.pick");
  assert.equal(ws.sent[3].p.action, "account");
  assert.equal(ws.sent[3].p.value, "acc-1\x1f2");
  assert.equal(ws.sent[4].m, "thread.pick");
  assert.equal(ws.sent[4].p.action, "runtime");
  assert.equal(ws.sent[5].m, "message.send");
  assert.equal(ws.sent[5].p.clientId, "cid-1:init");

  // Accounts must redact email
  const accounts = await client.accounts();
  assert.equal(accounts[0].accounts[0].id, "acc-1");
  assert.equal(accounts[0].accounts[0].email, undefined);

  // Path traversal must fail closed before dialing hub
  await assert.rejects(client.loadFile("t1", "../secret"), { code: "INVALID_PATH" });
  await assert.rejects(client.loadFile("t1", "/etc/passwd"), { code: "INVALID_PATH" });
  const loaded = await client.loadFile("t1", "lowpass.kicad_sch");
  assert.equal(loaded.sha, "abc");

  // Subscribe receives push deltas
  const deltas = [];
  const sub = await client.watchThread("t1", (frame) => deltas.push(frame));
  ws.emit({ t: "d", sub: 7, k: "thread", thread: "t1" });
  assert.equal(deltas.length, 1);
  await sub.unsubscribe();

  // Queue, diff, approvals, ask, restore
  assert.equal((await client.queue("t1")).rows.length, 1);
  await client.queueAct("t1", "q-steer", "q1");
  assert.match((await client.diff("t1")).diff, /lowpass\.kicad_sch/);
  assert.equal((await client.approvalCards())[0].approvalId, "card-1");
  await client.decideApproval({ id: "card-1", scope: "once", deny: false });
  await client.answerAsk("ask-1", "Proceed");
  await client.restore("t1", { commit: "deadbeef" });
  client.disconnect();
});

test("Phase 1 tool: dynamic live config, explicit SECRET_UNRESOLVED error, and owner-gated confirm checks", async () => {
  const liveConfig = {
    origin: "https://hub.invalid:10443",
    allowControl: true,
    projects: [{ projectId: "p1", name: "RC", allowControl: true }],
    deviceToken: { source: "file", provider: "backplane_paired", id: "value" },
  };
  let factory;
  register({
    pluginConfig: liveConfig,
    session: { controls: { registerControlUiDescriptor() {} } },
    registerGatewayMethod() {},
    registerTool(t) {
      factory = t;
    },
    runtime: {
      config: {
        current: () => ({ plugins: { entries: { "openclaw-backplane": { config: liveConfig } } } }),
      },
    },
  });
  const ctx = { senderIsOwner: true, sessionKey: "s1", assertInvocationCurrent() {} };
  const exec = (args) => factory.create(ctx).execute("call", args);

  // Unresolved SecretRef surfaces SECRET_UNRESOLVED instead of generic REQUEST_FAILED
  await assert.rejects(exec({ action: "status", projectId: "p1" }), /SECRET_UNRESOLVED/);

  // Control actions requiring confirm fail closed without confirm: true
  const ops = [];
  let factory2;
  register(
    {
      pluginConfig: { ...liveConfig, deviceToken: "tok" },
      session: { controls: { registerControlUiDescriptor() {} } },
      registerGatewayMethod() {},
      registerTool(t) {
        factory2 = t;
      },
    },
    (_cfg, _sig, run) =>
      run({
        info: () => ({ version: "0.17.3", features: ["approvalcards"] }),
        accounts: async () => [{ provider: "codex", accounts: [{ id: "acc-1", state: "connected" }] }],
        approvalCards: async () => [{ approvalId: "c1", status: "pending", gateKind: "bot_action" }],
        status: async () => ({ id: "t1", state: "idle", waiting: 0 }),
        threadContext: async () => ({ thread: "t1", provider: "codex", mcp: ["backplane"], skills: [] }),
        threadUsage: async () => ({ thread: "t1", usage: { model: "o4" } }),
        gitStatus: async () => ({ thread: "t1", repo: true, branch: "master", badges: {} }),
        decideApproval: async (x) => ops.push({ decideApproval: x }),
        answerAsk: async (id, ans) => ops.push({ answerAsk: [id, ans] }),
        restore: async (t, p) => ops.push({ restore: [t, p] }),
      }),
  );
  const exec2 = (args) => factory2.create(ctx).execute("call", args);

  const pre = (await exec2({ action: "preflight", projectId: "p1", threadId: "t1" })).details;
  assert.equal(pre.hub.version, "0.17.3");
  assert.equal(pre.pendingApprovals.length, 1);
  assert.equal(pre.context.provider, "codex");

  await assert.rejects(exec2({ action: "approve", projectId: "p1", approvalId: "c1", decision: "allow_once" }), /REQUEST_FAILED|confirm/);
  await assert.rejects(exec2({ action: "answer", projectId: "p1", askId: "a1", text: "yes" }), /REQUEST_FAILED|confirm/);
  await assert.rejects(exec2({ action: "restore", projectId: "p1", threadId: "t1", commit: "deadbeef" }), /REQUEST_FAILED|confirm/);
  assert.equal(ops.length, 0);

  await exec2({ action: "approve", projectId: "p1", approvalId: "c1", decision: "allow_once", confirm: true });
  await exec2({ action: "answer", projectId: "p1", askId: "a1", text: "Go ahead", confirm: true });
  await exec2({ action: "restore", projectId: "p1", threadId: "t1", commit: "deadbeef", confirm: true });
  assert.equal(ops.length, 3);
});

test("Phase 2 supervisor: event transitions, deduplication, push wakeups, and clean disconnect on unwatch", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "bp-sup-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  // Pure transition matrix tests
  const baseWatch = {
    binding: "b1",
    job_id: "rc",
    project_id: "p1",
    thread_id: "t1",
    last_state: "working",
    last_updated_at: 1000,
    last_progress_at: 1000,
    stall_after_ms: 60_000,
  };
  const done = evaluateWatchTransition(baseWatch, { state: "idle", updatedAt: 2000 }, [], 5000);
  assert.equal(done.event.kind, "turn_completed");
  const stalled = evaluateWatchTransition(baseWatch, { state: "working", updatedAt: 1000 }, [], 65_000);
  assert.equal(stalled.event.kind, "stalled");
  const approval = evaluateWatchTransition(
    baseWatch,
    { state: "working", waiting: 0, updatedAt: 1500 },
    [{ approvalId: "card-9", status: "pending", gateKind: "bot_action", labelKey: "edit" }],
    3000,
  );
  assert.equal(approval.event.kind, "approval_needed");

  // Full supervisor lifecycle with push delta wakeup & deduplication
  const wakeups = [];
  let row = { id: "t1", state: "working", waiting: 0, updatedAt: 100 };
  let pushCb = null;
  let disconnected = 0;

  registerWatch(dir, {
    binding: "b-live",
    scope: "scope-1",
    jobId: "filter",
    projectId: "p1",
    threadId: "t1",
    sessionKey: "agent:main:main:thread:1",
    agentId: "main",
    lastState: "working",
    lastUpdatedAt: 100,
    stallAfterMs: 120_000,
  });
  assert.equal(listWatches(dir).length, 1);

  const supervisor = createSupervisor({
    api: {
      runtime: {
        state: { resolveStateDir: () => dir },
        system: { enqueueSystemEvent: (text, opts) => wakeups.push({ text, opts }) },
      },
    },
    resolveConfig: () => ({
      origin: "https://hub.invalid:10443",
      deviceToken: "tok",
      projects: [{ projectId: "p1", name: "RC", allowControl: true }],
    }),
    connectClient: async () => ({
      status: async () => row,
      approvalCards: async () => [],
      watchThread: async (_tid, cb) => {
        pushCb = cb;
        return { unsubscribe: async () => {} };
      },
      disconnect: () => {
        disconnected++;
      },
    }),
    pollIntervalMs: 60_000,
  });

  await supervisor.start({ stateDir: dir });
  assert.equal(supervisor.status().activeWatches, 1);
  assert.deepEqual(supervisor.status().connectedProjects, ["p1"]);
  assert.equal(wakeups.length, 0);

  // Thread finishes and hub pushes a delta frame
  row = { id: "t1", state: "idle", waiting: 0, updatedAt: 200 };
  pushCb({ t: "d", k: "thread" });
  await new Promise((r) => setTimeout(r, 350));
  assert.equal(wakeups.length, 1);
  assert.match(wakeups[0].text, /finished its turn/);
  assert.equal(wakeups[0].opts.sessionKey, "agent:main:main:thread:1");

  // Re-syncing the same idle state must NOT duplicate the wakeup
  await supervisor.sync();
  assert.equal(wakeups.length, 1);
  assert.equal(listWatchEvents(dir, "b-live").length, 1);

  // Unwatching closes the idle project connection
  assert.equal(unregisterWatch(dir, "b-live"), true);
  await supervisor.sync();
  assert.equal(disconnected, 1);
  assert.deepEqual(supervisor.status().connectedProjects, []);
  await supervisor.stop();
});

test("Phase 3 verifier: parses KiCad 10 schematic & PCB, checks assertions, and flags KiCad CLI version mismatch fail-closed", async (t) => {
  const sch = inspectSchematic(SAMPLE_SCH_V10);
  assert.equal(sch.generatorVersion, "10.9");
  assert.deepEqual(
    sch.components.map((c) => [c.ref, c.value]),
    [
      ["C1", "150n"],
      ["R1", "1k"],
    ],
  );
  assert.equal(sch.powerSymbolCount, 1);
  assert.deepEqual(sch.labels, ["VIN", "VOUT"]);

  const pcb = inspectPcb(SAMPLE_PCB);
  assert.equal(pcb.footprintCount, 1);
  assert.equal(pcb.tracks, 1);
  assert.equal(pcb.vias, 1);

  const client = {
    gitStatus: async () => ({ repo: true, branch: "worktree-1", head: "abc", badges: { "lowpass.kicad_sch": "M" } }),
    findFiles: async () => ({ files: ["lowpass.kicad_sch", "board.kicad_pcb"] }),
    diff: async () => ({ diff: "- 100n\n+ 150n\n", bytes: 15, truncated: false }),
    loadFile: async (_tid, path) => ({
      path,
      text: path.endsWith(".kicad_pcb") ? SAMPLE_PCB : SAMPLE_SCH_V10,
      sha: "sha1",
      size: 500,
      binary: false,
      truncated: false,
    }),
    readThread: async () => ({
      thread: { id: "t1", state: "idle" },
      entries: [{ id: "e2", kind: "assistant", text: '{"run":{"measures":{"fc":1061.06}}}' }],
    }),
  };

  // Passing verification (no CLI required)
  const pass = await verifyThread({
    client,
    threadId: "t1",
    runCli: false,
    expectComponents: [
      { ref: "C1", value: "150n" },
      { ref: "R1", value: "1k" },
    ],
    expectFilesModified: ["lowpass.kicad_sch"],
    measure: "fc",
    minimum: 1000,
    maximum: 1120,
  });
  assert.equal(pass.verdict, "pass");
  assert.equal(pass.steeringHint, null);

  // Failing component assertion emits actionable steeringHint
  const fail = await verifyThread({
    client,
    threadId: "t1",
    runCli: false,
    expectComponents: [{ ref: "C1", value: "220n" }],
  });
  assert.equal(fail.verdict, "fail");
  assert.match(fail.steeringHint, /Expected C1=220n, observed 150n/);

  // Mock KiCad 9 CLI hitting KiCad 10 file must return version_mismatch + verdict incomplete (never false pass!)
  const binDir = mkdtempSync(join(tmpdir(), "bp-kcli-"));
  t.after(() => rmSync(binDir, { recursive: true, force: true }));
  const fakeCli = join(binDir, "kicad-cli");
  writeFileSync(
    fakeCli,
    `#!/bin/sh
if [ "$1" = "--version" ]; then echo "9.0.8"; exit 0; fi
echo "Failed to load schematic" >&2
exit 3
`,
  );
  chmodSync(fakeCli, 0o755);

  const mismatch = await verifyThread({
    client,
    threadId: "t1",
    kicadCli: fakeCli,
    expectMaxErcErrors: 0,
  });
  assert.equal(mismatch.verdict, "incomplete");
  assert.equal(mismatch.schematics[0].erc.status, "version_mismatch");
  assert.equal(mismatch.schematics[0].erc.localVersion, "9.0.8");

  // Mock KiCad 10 CLI returning structured ERC/DRC violations -> fail with steeringHint
  const fakeCli10 = join(binDir, "kicad-cli-10");
  writeFileSync(
    fakeCli10,
    `#!/bin/sh
if [ "$1" = "--version" ]; then echo "10.9.0"; exit 0; fi
out="$6"
if [ "$1" = "sch" ]; then
  printf '{"sheets":[{"path":"/","violations":[{"type":"pin_not_connected","severity":"error","description":"Unconnected pin","items":[{"description":"Pin 1 of C1"}]}]}]}' > "$out"
else
  printf '{"violations":[],"unconnected_items":[]}' > "$out"
fi
exit 0
`,
  );
  chmodSync(fakeCli10, 0o755);
  const ercFail = await verifyThread({
    client,
    threadId: "t1",
    kicadCli: fakeCli10,
    expectMaxErcErrors: 0,
    expectMaxDrcErrors: 0,
  });
  assert.equal(ercFail.verdict, "fail");
  assert.equal(ercFail.schematics[0].erc.errors, 1);
  assert.equal(ercFail.schematics[0].erc.violations[0].type, "pin_not_connected");
  assert.equal(ercFail.pcbs[0].drc.status, "ok");
  assert.equal(ercFail.pcbs[0].drc.errors, 0);

  // Explicit paths verify gitignored/untracked boards even when files.find returns nothing
  let findCalled = false;
  const explicitClient = {
    ...client,
    findFiles: async () => {
      findCalled = true;
      return { files: [] };
    },
  };
  const explicitRes = await verifyThread({
    client: explicitClient,
    threadId: "t1",
    paths: ["work/P33/P33.kicad_pcb"],
    kicadCli: fakeCli10,
    expectMaxDrcErrors: 0,
  });
  assert.equal(findCalled, false);
  assert.equal(explicitRes.verdict, "pass");
  assert.equal(explicitRes.pcbs.length, 1);
  assert.equal(explicitRes.pcbs[0].path, "work/P33/P33.kicad_pcb");
  assert.equal(explicitRes.pcbs[0].drc.errors, 0);
});

test("Phase 1–2 integration: live secret reload recovery, job_start(watch:true), job_events, and auto-unwatch on finish", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "bp-int-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const cfg = {
    origin: "https://hub.invalid:10443",
    allowControl: true,
    projects: [{ projectId: "p1", name: "RC", allowControl: true }],
    deviceToken: { source: "file", provider: "backplane_paired", id: "value" },
  };
  let row = { id: "t1", title: "RC", state: "working", waiting: 0, updatedAt: 100 };
  let registeredService = null;
  let registeredReload = null;
  let factory = null;
  const createdPayloads = [];

  register(
    {
      pluginConfig: cfg,
      session: { controls: { registerControlUiDescriptor() {} } },
      registerGatewayMethod() {},
      registerService(svc) {
        registeredService = svc;
      },
      registerReload(rel) {
        registeredReload = rel;
      },
      registerTool(tool) {
        factory = tool;
      },
      runtime: {
        state: { resolveStateDir: () => dir },
        config: {
          current: () => ({ plugins: { entries: { "openclaw-backplane": { config: cfg } } } }),
        },
      },
    },
    (c, _sig, run) => {
      if (typeof c.deviceToken !== "string") {
        throw Object.assign(new Error("unresolved"), { code: "SECRET_UNRESOLVED", notDispatched: true });
      }
      return run({
        createThread: async (p) => {
          createdPayloads.push(p);
          return row;
        },
        status: async () => row,
        readThread: async () => ({ thread: row, entries: [] }),
      });
    },
  );
  assert.equal(registeredService.id, "openclaw-backplane-supervisor");
  assert.deepEqual(registeredReload.hotPrefixes, ["plugins.entries.openclaw-backplane"]);

  const ctx = { senderIsOwner: true, sessionKey: "chat-1", agentId: "main", assertInvocationCurrent() {} };
  const exec = (args) => factory.create(ctx).execute("call", { projectId: "p1", ...args });

  // Before secret resolution, job_start fails closed without consuming turns or wedging pending state
  await assert.rejects(
    exec({
      action: "job_start",
      jobId: "j1",
      goal: "Tune filter",
      doneWhen: "C1=150n verified",
      title: "RC",
      text: "Set C1 to 150n",
      env: "worktree",
      account: "acc-1",
      runtime: "auto-accept-edits",
      watch: true,
    }),
    /SECRET_UNRESOLVED/,
  );

  // Simulate live `openclaw secrets reload` without Gateway restart
  cfg.deviceToken = "resolved-live-token";
  const started = (
    await exec({
      action: "job_start",
      jobId: "j2",
      goal: "Tune filter",
      doneWhen: "C1=150n verified",
      title: "RC",
      text: "Set C1 to 150n",
      env: "worktree",
      account: "acc-1",
      runtime: "auto-accept-edits",
      watch: true,
    })
  ).details;
  assert.equal(started.job.threadId, "t1");
  assert.equal(createdPayloads[0].env, "worktree");
  assert.equal(createdPayloads[0].profile.account, "acc-1");
  assert.equal(createdPayloads[0].profile.runtime, "auto-accept-edits");
  assert.equal(listWatches(dir).length, 1);

  const events = (await exec({ action: "job_events", jobId: "j2" })).details;
  assert.deepEqual(events.events, []);

  // Finishing automatically unregisters the persistent watch
  row = { ...row, state: "idle", updatedAt: 200 };
  const finished = (
    await exec({ action: "finish", jobId: "j2", revision: started.job.revision, evidence: "Verified C1=150n" })
  ).details;
  assert.equal(finished.job.phase, "finished");
  assert.equal(listWatches(dir).length, 0);
});
