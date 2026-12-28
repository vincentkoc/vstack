import test from "node:test";
import assert from "node:assert/strict";
import { register } from "../index.mjs";

function fixture(allowControl = false) {
  const messages = [];
  const thread = { id: "a", state: "idle", waiting: 0 };
  let factory, rpc;
  const api = {
    pluginConfig: { allowControl },
    session: {
      controls: {
        registerControlUiDescriptor: (d) => assert.deepEqual(d.requiredScopes, ["operator.admin"]),
      },
    },
    registerGatewayMethod(method, handler, options) {
      assert.equal(options.scope, "operator.admin");
      rpc = handler;
    },
    registerTool(tool) {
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
  register(api, (_cfg, _signal, run) => run(client));
  const exec = (args) => factory.create(ctx).execute("id", args);
  return { exec, factory, ctx, rpc, thread, messages, client };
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
