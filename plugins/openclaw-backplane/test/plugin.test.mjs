import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { register } from "../index.mjs";

function fixture(allowControl = false, config = { projectId: "p1" }) {
  const messages = [];
  const thread = { id: "a", state: "idle", waiting: 0 };
  let factory;
  const methods = new Map(),
    opened = [];
  const api = {
    pluginConfig: { allowControl, ...config },
    session: {
      controls: {
        registerControlUiDescriptor: (d) => assert.deepEqual(d.requiredScopes, ["operator.admin"]),
      },
    },
    registerGatewayMethod(method, handler, options) {
      assert.equal(options.scope, "operator.admin");
      methods.set(method, handler);
    },
    registerTool(tool, options) {
      assert.equal(options.workspaceAccess, false);
      factory = tool;
    },
    inlineView(id, payload, { summary }) {
      return { content: [{ type: "text", text: summary }], details: { id, payload } };
    },
    runtime: {
      channel: {
        media: {
          async saveMediaBuffer(buf, mime, folder) {
            assert.equal(mime, "image/png");
            assert.equal(folder, "outbound");
            assert.ok(buf.length > 1000);
            return { path: "preview.png" };
          },
        },
      },
    },
  };
  const client = {
    async listThreads() {
      return { threads: [thread], next: null };
    },
    async createThread(args) {
      messages.push(args);
      return thread;
    },
    async status(id) {
      assert.equal(id, thread.id);
      return thread;
    },
    async followUp(id, text) {
      messages.push({ id, text });
      return { id: "e" };
    },
    async interrupt(id) {
      messages.push({ id });
    },
    async watchViewer(id, kind, emit) {
      emit({
        cs: [{ l: 3, m: 1, w: 2, c: 0x55ffaa, a: 255, d: Uint8Array.of(0, 2, 0, 0, 10, 10) }],
      });
    },
    async readThread() {
      return {
        thread,
        entries: [
          { id: "s", kind: "assistant", text: '{"run":{"waves":{"I":{"x":[0,1],"y":[1,0]}}}}' },
        ],
      };
    },
  };
  const ctx = {
    senderIsOwner: true,
    sessionKey: "test",
    assertInvocationCurrent() {},
    delivery: { send: (m) => messages.push(m) },
  };
  register(api, (cfg, _signal, run) => {
    opened.push(cfg.projectId);
    return run(client);
  });
  const exec = (args) => factory.create(ctx).execute("id", args);
  return {
    exec,
    factory,
    ctx,
    rpc: methods.get("backplane.preview"),
    thread,
    messages,
    client,
    methods,
    opened,
  };
}

test("only a foreground owner can use the tool and writes default off", async () => {
  const { exec, factory, ctx, messages } = fixture();
  for (const other of [
    { senderIsOwner: false },
    { sandboxed: true },
    { backgroundRun: {} },
    { sessionKey: "" },
  ])
    assert.equal(factory.create({ ...ctx, ...other }), null);
  for (const action of ["start", "followup", "interrupt", "approve"])
    await assert.rejects(exec({ action, threadId: "a", text: "yes" }));
  assert.deepEqual(messages, []);
});
test("start once, continue exact thread, stop for approvals and reconcile uncertainty", async () => {
  const { exec, thread, messages, client } = fixture(true);
  const { threadId } = (await exec({ action: "start", title: "test", text: "Render" })).details;
  assert.equal(threadId, "a");
  thread.state = "asking";
  await assert.rejects(exec({ action: "followup", threadId, text: "yes" }), /pending/);
  thread.state = "idle";
  await exec({ action: "followup", threadId, text: "report" });
  await exec({ action: "interrupt", threadId });
  assert.equal((await exec({ action: "read", threadId })).details.entries[0].id, "s");
  assert.deepEqual(messages, [
    { title: "test", text: "Render" },
    { id: "a", text: "report" },
    { id: "a" },
  ]);
  let sends = 0;
  client.createThread = () => {
    sends++;
    throw Error("private detail");
  };
  await assert.rejects(
    exec({ action: "start", title: "x", text: "x" }),
    (e) => e.message.includes("unknown") && !e.message.includes("private detail"),
  );
  assert.equal(sends, 1);
});
test("preview RPC cannot dispatch, and explicit image delivery has no destination argument", async () => {
  const { exec, rpc, messages } = fixture();
  const params = { action: "preview", threadId: "a", kind: "board" };
  await rpc({
    params: { ...params, action: "start" },
    respond(ok, value) {
      assert.equal(ok, true);
      assert.deepEqual(value.layers, [3]);
      assert.ok(value.image.startsWith("iVBOR"));
    },
  });
  const result = await exec(params);
  assert.equal(result.content[1].type, "image");
  assert.deepEqual(messages, []);
  await exec({ ...params, kind: "simulation", deliver: true });
  assert.equal(messages.length, 1);
  assert.equal(messages[0].mediaUrl, "preview.png");
  assert.match(messages[0].text, /not independently verified/);
});
test("do not attribute an old simulation to a new request or deliver after cancellation", async () => {
  const { exec, client, ctx, messages } = fixture();
  const args = { action: "preview", kind: "simulation", threadId: "a", deliver: true };
  const old = await client.readThread();
  client.readThread = () => ({
    ...old,
    entries: [...old.entries, { kind: "user", text: "change it" }],
  });
  await assert.rejects(exec(args));
  client.readThread = () => {
    ctx.assertInvocationCurrent = () => {
      throw Error("cancelled");
    };
    return old;
  };
  await assert.rejects(exec(args), /cancelled/);
  assert.deepEqual(messages, []);
});

const projects = [
  { projectId: "p1", name: "Probe", allowControl: true },
  { projectId: "p2", name: "Probe" },
];
test("allowlist is explicit, names are labels and project choice is never sticky", async () => {
  const { exec, ctx, factory, opened, messages, thread } = fixture(true, {
    projects,
    deviceToken: "not-public",
  });
  const other = factory.create({ ...ctx, sessionKey: "another" });
  thread.title = "Revision B";
  assert.deepEqual((await exec({ action: "projects" })).details.projects, [
    projects[0],
    { ...projects[1], allowControl: false },
  ]);
  for (const projectId of [undefined, "", null, "Probe", "unknown"]) {
    for (const action of ["status", "read", "preview", "followup", "interrupt", "start"]) {
      await assert.rejects(exec({ projectId, action, title: "new", text: "send" }), /project/i);
    }
  }
  for (const action of ["start", "interrupt", "followup"]) {
    await assert.rejects(exec({ action, projectId: "p2", title: "new", text: "send" }), /disabled/);
  }
  assert.deepEqual(opened, []);
  assert.deepEqual(messages, []);
  const [a, b] = await Promise.all([
    exec({ action: "status", projectId: "p1" }),
    other.execute("id", { action: "status", projectId: "p2" }),
  ]);
  assert.deepEqual([a.details.projectId, b.details.projectId], ["p1", "p2"]);
  assert.equal(a.details.threads[0].title, thread.title);
  await assert.rejects(exec({ action: "start", title: "new", text: "send" }), /projectId/);
  await exec({ action: "start", projectId: "p1", title: "new", text: "send" });
  const view = await other.execute("id", { action: "preview", projectId: "p2", threadId: "a" });
  assert.deepEqual(view.details.payload, {
    projectId: "p2",
    threadId: "a",
    title: thread.title,
    kind: "board",
  });
  assert.deepEqual(opened, ["p1", "p2", "p1", "p2"]);
  assert.equal(messages.length, 1);
  await assert.rejects(
    fixture(false, { projects }).exec({
      action: "start",
      projectId: "p1",
      title: "new",
      text: "send",
    }),
    /disabled/,
  );
});

test("ambiguous or malformed configuration fails closed even with a legacy default", async () => {
  for (const config of [
    { projects, projectId: "p1" },
    { projects: [] },
    { projects: [projects[0], projects[0]] },
    { projects: [{ projectId: "x~p", name: "X" }] },
    { projects: [{ projectId: "x", name: " " }] },
  ]) {
    const { exec, opened } = fixture(true, config);
    await assert.rejects(exec({ action: "status", projectId: "p1" }));
    assert.deepEqual(opened, []);
  }
});

test("panel catalog and paging are admin reads only; no sessionKey or action can select a different project", async () => {
  const { methods, opened, messages, client, thread } = fixture(true, { projects });
  async function rpc(name, params) {
    let result;
    await methods.get(`backplane.${name}`)({
      params,
      respond(ok, value) {
        result = { ok, value };
      },
    });
    return result;
  }
  assert.equal((await rpc("projects", {})).value.projects.length, 2);
  for (const method of ["threads", "preview"]) {
    for (const projectId of [undefined, "other"])
      assert.equal((await rpc(method, { projectId, threadId: "a", sessionKey: "test" })).ok, false);
  }
  assert.deepEqual(opened, []);
  client.listThreads = ({ before }) => ({
    threads: [thread],
    next: before === "older" ? null : "older",
  });
  assert.equal(
    (await rpc("threads", { projectId: "p2", action: "start", before: "older" })).value.next,
    null,
  );
  const { value } = await rpc("preview", { projectId: "p1", threadId: "a", action: "interrupt" });
  assert.deepEqual([value.projectId, value.threadId, value.kind], ["p1", "a", "board"]);
  assert.deepEqual(opened, ["p2", "p1"]);
  assert.deepEqual(messages, []);
});

test("workspace preflight and diff RPCs are admin read-only and enforce project allowlist", async () => {
  const { methods, opened, messages, client, thread } = fixture(true, { projects });
  client.info = () => ({ version: "0.17.3", features: ["viewer.diff"] });
  client.accounts = async () => [{ provider: "codex", title: "Codex", accounts: [] }];
  client.approvalCards = async () => [];
  client.diff = async (id) => ({ thread: id, diff: "+line", bytes: 5, truncated: false });
  client.gitStatus = async (id) => ({
    thread: id,
    repo: true,
    branch: "main",
    head: "deadbeef",
    badges: { "board.kicad_pcb": "M" },
  });
  async function rpc(name, params) {
    let result;
    await methods.get(`backplane.${name}`)({
      params,
      respond(ok, value) {
        result = { ok, value };
      },
    });
    return result;
  }
  for (const method of ["preflight", "diff"]) {
    assert.equal((await rpc(method, { projectId: "other", threadId: "a" })).ok, false);
    assert.equal((await rpc(method, { threadId: "a" })).ok, false);
  }
  assert.equal((await rpc("diff", { projectId: "p1" })).ok, false);
  assert.deepEqual(opened, []);
  const pre = await rpc("preflight", { projectId: "p2" });
  assert.equal(pre.ok, true);
  assert.equal(pre.value.projectId, "p2");
  assert.equal(pre.value.allowControl, false);
  assert.equal(pre.value.hub.version, "0.17.3");
  const diff = await rpc("diff", { projectId: "p1", threadId: thread.id });
  assert.equal(diff.ok, true);
  assert.equal(diff.value.projectId, "p1");
  assert.equal(diff.value.diff, "+line");
  assert.equal(diff.value.git.branch, "main");
  assert.deepEqual(opened, ["p2", "p1"]);
  assert.deepEqual(messages, []);
});

test("manifest declares sidebar page, navigation and self-contained packaged SVG icons", async () => {
  const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  const manifest = JSON.parse(
    await readFile(new URL("../openclaw.plugin.json", import.meta.url), "utf8"),
  );
  assert.deepEqual(manifest.uiCapabilities, ["page", "navigation", "panel", "inline"]);
  assert.equal(manifest.controlUi.navigationIcon, "assets/icon.svg");
  assert.equal(manifest.controlUi.panelIcon, "assets/icon.svg");
  assert.ok(pkg.files.includes("assets/icon.svg"));
  const svg = await readFile(new URL("../assets/icon.svg", import.meta.url), "utf8");
  assert.ok(Buffer.byteLength(svg, "utf8") <= 16 * 1024);
  assert.match(svg.trim(), /^<svg\b[^>]*xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.match(svg, /viewBox="0 0 24 24"/);
  assert.doesNotMatch(svg, /<!doctype|<!entity|<\s*(?:script|foreignObject|image|use|iframe)\b|\b(?:href|xlink:href|src)\s*=/i);
});
