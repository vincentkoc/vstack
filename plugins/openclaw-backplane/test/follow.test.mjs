import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { register } from "../index.mjs";
import { connect } from "../native/index.mjs";

const options = { entryId: "u0", measure: "fc", minimum: 900, maximum: 1100, timeoutSeconds: 10 };
const user = (id) => ({ id, kind: "user" });
const result = (n, fc) => [
  { id: `tool${n}`, kind: "tool", tool: { name: "kicad_sim", state: "done" } },
  {
    id: `reply${n}`,
    kind: "assistant",
    text: JSON.stringify({ results: [{ run: { measures: { fc } } }], next: "not authorized" }),
  },
];
async function fixture(t, maxTurns = 3) {
  const dir = mkdtempSync(join(tmpdir(), "follow-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const config = { origin: "https://hub.invalid", allowControl: true, projectId: "project" };
  const thread = { id: "thread", state: "idle", updatedAt: 1 };
  const entries = [user("u0"), ...result(0, 1000)];
  const sent = [],
    delivered = [];
  const client = {
    async status() {
      return { ...thread };
    },
    async readThread(id) {
      assert.equal(id, thread.id);
      return structuredClone({ thread, entries });
    },
    async followUp(threadId, text, expected, updatedAt) {
      assert.equal(threadId, thread.id);
      assert.deepEqual(expected, ["idle"]);
      assert.equal(updatedAt, thread.updatedAt++);
      sent.push(text);
      const entry = user(`u${sent.length}`);
      entries.push(entry, ...result(sent.length, sent.length === 1 ? 1500 : 900));
      return entry;
    },
  };
  let factory;
  register(
    {
      pluginConfig: config,
      session: { controls: { registerControlUiDescriptor() {} } },
      runtime: { state: { resolveStateDir: () => dir } },
      registerGatewayMethod() {},
      registerTool(f) {
        factory = f;
      },
    },
    (_cfg, _signal, run) => run(client),
  );
  const ctx = {
    sessionKey: "chat",
    senderIsOwner: true,
    assertInvocationCurrent() {},
    delivery: { send: async (m) => delivered.push(m) },
  };
  const exec = async (action, args = {}, signal) =>
    (
      await factory.create(ctx).execute(
        "id",
        {
          action,
          jobId: "corner",
          projectId: config.projectId,
          ...args,
        },
        signal,
      )
    ).details;
  const { job } = await exec("job_attach", {
    threadId: thread.id,
    goal: "Adjust C1",
    doneWhen: "cutoff and diff",
    maxTurns,
  });
  const follow = (args, signal) =>
    exec("job_follow", { revision: job.revision, ...options, ...args }, signal);
  return { exec, follow, thread, entries, sent, delivered, client, ctx, config, job };
}

test("new results drive only approved directions; measured match delivered once without closing broader job", async (t) => {
  const f = await fixture(t);
  const out = await f.follow({
    text: "baseline",
    directions: ["change C1", "unused"],
    deliver: true,
  });
  assert.deepEqual(f.sent, ["baseline", "change C1"]);
  assert.equal(out.follow.status, "matched");
  assert.equal(out.follow.result.entryId, "reply2");
  assert.equal(out.follow.result.value, 900);
  assert.equal(out.job.phase, "active");
  assert.equal(out.job.turns, 2);
  assert.equal(out.job.lastPosted, "u2");
  assert.equal(out.delivery, "sent");
  assert.equal(f.delivered.length, 1);
  assert.match(f.delivered[0].text, /fc=900/);
  assert.doesNotMatch(JSON.stringify(out), /not authorized/);
  await assert.rejects(f.follow({ text: "replay" }), /stale/);
});

test("idle baseline, invalid bounds, wrong chat, disabled control and paused jobs cannot authorize sends", async (t) => {
  const f = await fixture(t);
  for (const args of [
    { maximum: 0 },
    { minimum: NaN },
    { timeoutSeconds: 181 },
    { directions: Array(4).fill("x") },
    { entryId: "" },
  ])
    await assert.rejects(f.follow(args), /entryId/);
  f.config.allowControl = false;
  await assert.rejects(f.follow(), /control/);
  f.config.allowControl = true;
  f.ctx.sessionKey = "other";
  await assert.rejects(f.follow(), /not found/);
  f.ctx.sessionKey = "chat";
  const idle = await f.follow({ directions: ["never"] });
  assert.match(idle.follow.reason, /idle at start/);
  const { job } = await f.exec("pause", { revision: idle.job.revision });
  await assert.rejects(f.follow({ revision: job.revision, text: "never" }), /active/);
  assert.deepEqual(f.sent, []);
});

test("watch an active turn; reject stale tools, unsupported claims, failures, approval, intervention and changed terminal pages", async (t) => {
  await Promise.all(
    [
      ["matched", () => {}],
      ["blocked", (e) => e.splice(-2, 1)],
      [
        "blocked",
        (e) => {
          e.at(-1).text = "done fc = 1000";
        },
      ],
      [
        "blocked",
        (e) => {
          e.at(-1).text = '{"run":{"measures":{"fc":"1000"}}}';
        },
      ],
      [
        "blocked",
        (e) => {
          e.at(-1).text = '{"run":{"measures":{"fc":1000},"error":"failure"}}';
        },
      ],
      [
        "blocked",
        (e) => {
          e.at(-2).tool.state = "failed";
        },
      ],
      ["blocked", (e) => e.push(user("external"))],
      [
        "blocked",
        (_, row) => {
          row.waiting = 1;
        },
      ],
      [
        "blocked",
        (_, row) => {
          row.state = "failed";
        },
      ],
      [
        "blocked",
        (_, row, n) => {
          if (n > 2) row.updatedAt++;
        },
      ],
    ].map(async ([wanted, mutate]) => {
      const f = await fixture(t);
      f.thread.state = "working";
      const read = f.client.readThread;
      let reads = 0;
      f.client.readThread = async (id) => {
        if (++reads === 2) {
          f.entries.push(...result(1, 1000));
          f.thread.state = "idle";
        }
        if (reads > 1) mutate(f.entries, f.thread, reads);
        return read(id);
      };
      const out = await f.follow({ directions: ["never"] });
      assert.equal(out.follow.status, wanted, out.follow.reason);
      assert.deepEqual(f.sent, []);
    }),
  );
});

test("out-of-range reports respect the original job budget and exact direction list", async (t) => {
  await Promise.all(
    [1, 3].map(async (max) => {
      const f = await fixture(t, max);
      const out = await f.follow({ text: "baseline", directions: max === 1 ? ["never"] : [] });
      assert.match(out.follow.reason, max === 1 ? /turn budget/ : /no approved/);
      assert.equal(out.follow.result.value, 1500);
      assert.deepEqual(f.sent, ["baseline"]);
    }),
  );
});

test("pause during a read, approval before send and expired host authority stop the monitor", async (t) => {
  for (const change of ["pause", "approval", "expire"]) {
    const f = await fixture(t);
    const read = f.client.readThread;
    let reads = 0;
    f.client.readThread = async (id) => {
      if (++reads === 1 && change === "pause") {
        const { job } = await f.exec("job_status", {});
        await f.exec("pause", { revision: job.revision });
      }
      if (reads === 2 && change === "approval") f.thread.waiting = 1;
      if (change === "expire")
        f.ctx.assertInvocationCurrent = () => {
          throw Error("expired");
        };
      return read(id);
    };
    const run = f.follow({ text: "never", deliver: true });
    if (change === "expire") {
      await assert.rejects(run, /expired/);
      assert.deepEqual(f.delivered, []);
    } else {
      const out = await run;
      assert.equal(out.follow.status, "blocked");
      assert.equal(out.job.turns, 0);
    }
    assert.deepEqual(f.sent, []);
  }
});

test("unknown delivery reserves the attempted turn and bars a repeat", async (t) => {
  const f = await fixture(t);
  f.client.followUp = async () => {
    throw Error("sensitive transport detail");
  };
  const out = await f.follow({ text: "once", deliver: true });
  assert.match(out.follow.reason, /uncertain/);
  assert.equal(out.job.pending, "job_follow");
  assert.equal(out.job.turns, 1);
  assert.doesNotMatch(JSON.stringify(f.delivered), /sensitive/);
  await assert.rejects(f.follow({ revision: out.job.revision }), /uncertain/);
});

test("timeout reports only to current chat; host abort stops waiting without delivery", async (t) => {
  const f = await fixture(t);
  f.thread.state = "working";
  const out = await f.follow({ timeoutSeconds: 1, deliver: true });
  assert.match(out.follow.reason, /timed out/);
  const abort = new AbortController();
  const running = f.follow({ revision: out.job.revision, deliver: true }, abort.signal);
  setImmediate(() => abort.abort());
  await assert.rejects(running, { name: "AbortError" });
  assert.equal(f.delivered.length, 1);
  assert.deepEqual(f.sent, []);
});

test("native final membership check rejects changed idle version before message.send", async () => {
  const methods = [];
  class Socket {
    constructor() {
      queueMicrotask(() => this.emit({ t: "hello", proto: "data/1" }));
    }
    emit(frame) {
      this.onmessage({ data: JSON.stringify(frame) });
    }
    send(raw) {
      const { id, m } = JSON.parse(raw);
      methods.push(m);
      this.emit({
        t: "reply",
        ok: true,
        id,
        result: { threads: [{ id: "t", project: "p", state: "idle", updatedAt: 2 }], next: null },
      });
    }
    close() {}
  }
  const client = await connect({
    origin: "https://hub.invalid",
    projectId: "p",
    allowedProjectIds: ["p"],
    pairedDeviceToken: "fixture",
    WebSocketImpl: Socket,
  });
  await assert.rejects(client.followUp("t", "never", ["idle"], 1), {
    code: "STATE_CHANGED",
    notDispatched: true,
  });
  assert.deepEqual(methods, ["threads.list"]);
  client.disconnect();
});

test("benign git warn notes and trailing design-change checkpoint steps do not block verified kicad_sim reports", async (t) => {
  const f = await fixture(t);
  f.thread.state = "working";
  const read = f.client.readThread;
  let reads = 0;
  f.client.readThread = async (id) => {
    if (++reads === 2) {
      f.entries.push(
        { id: "kd1", kind: "note", label: "git", tone: "warn", text: "git identity unset" },
        ...result(1, 1061.06),
        { id: "step:07836253bf0a0ef7219478afdf9278d3e25371d2", kind: "step", text: "{}" },
      );
      f.thread.state = "idle";
    }
    return read(id);
  };
  const out = await f.follow({});
  assert.equal(out.follow.status, "matched", out.follow.reason);
  assert.equal(out.follow.result.value, 1061.06);
  assert.equal(out.follow.result.toolId, "tool1");
  assert.equal(out.follow.result.entryId, "reply1");
});

test("codex report without kicad_sim tool activity stays blocked with a clear diagnostic", async (t) => {
  const f = await fixture(t);
  f.thread.state = "working";
  f.thread.provider = "codex";
  const read = f.client.readThread;
  let reads = 0;
  f.client.readThread = async (id) => {
    if (++reads === 2) {
      f.entries.push(
        { id: "reply_codex", kind: "assistant", text: '{"run":{"measures":{"fc":1061.06}}}' },
        { id: "step:deadbeef", kind: "step", text: "{}" },
      );
      f.thread.state = "idle";
    }
    return read(id);
  };
  const out = await f.follow({});
  assert.equal(out.follow.status, "blocked");
  assert.match(out.follow.reason, /Codex omits MCP tool logs/);
  assert.equal(out.follow.result, undefined);
});
