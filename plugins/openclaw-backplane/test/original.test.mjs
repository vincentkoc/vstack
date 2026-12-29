import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createCanvas } from "@napi-rs/canvas";
import { connect } from "../native/index.mjs";
import { register } from "../index.mjs";
const thread = { id: "t", project: "p", state: "idle" };
const reply = { id: "reply", kind: "assistant", images: ["a.png", "b.png"] };
const png = createCanvas(32, 16).toBuffer("image/png");
const sha256 = createHash("sha256").update(png).digest("hex");
async function fixture({ entries = [reply], change = {}, removed = false } = {}) {
  const requests = [];
  let checks = 0;
  class Socket {
    constructor() {
      queueMicrotask(() => this.emit({ t: "hello", proto: "data/1" }));
    }
    emit(f) {
      this.onmessage({ data: JSON.stringify(f) });
    }
    close() {
      this.onclose();
    }
    send(body) {
      const { id, m, p } = JSON.parse(body);
      requests.push({ m, p });
      let result;
      if (m === "threads.list")
        result = { threads: removed && ++checks > 1 ? [] : [thread], next: null };
      if (m === "thread.entries") result = { thread, entries };
      if (m === "message.image")
        result = {
          mime: "image/png",
          sha256,
          bytes: png.length,
          data: png.toString("base64"),
          ...change,
        };
      this.emit({ t: "reply", id, ok: true, result });
    }
  }
  const client = await connect({
    origin: "https://fixture.invalid",
    projectId: "p",
    allowedProjectIds: ["p"],
    pairedDeviceToken: "fixture",
    WebSocketImpl: Socket,
  });
  return { client, requests };
}
test("original PNG picks only a snapshot named by the latest reply; public result never includes a path", async () => {
  const { client, requests } = await fixture();
  const value = await client.original("t", { entryId: "reply", imageIndex: 1, path: "other.png" });
  assert.deepEqual(requests.find((r) => r.m === "message.image").p, {
    entry: "reply",
    path: "b.png",
  });
  assert.deepEqual(value, { png, sha256, thread, entryId: "reply", imageCount: 2, imageIndex: 1 });
  client.disconnect();
});
test("never substitutes an older original, a private note, or a different reply", async () => {
  for (const [entries, opts] of [
    [[reply, { kind: "user" }], {}],
    [[reply, { kind: "assistant", id: "new" }], {}],
    [[{ ...reply, agentOnly: true }], {}],
    [[{ ...reply, live: true }], {}],
    [[reply], { entryId: "old" }],
    [[reply], { imageIndex: 2 }],
  ]) {
    const { client, requests } = await fixture({ entries });
    await assert.rejects(client.original("t", opts), { code: "ORIGINAL_UNAVAILABLE" });
    assert.equal(
      requests.some((r) => r.m === "message.image"),
      false,
    );
    client.disconnect();
  }
});
test("rejects changed project membership, mismatched digest, type, size and malformed dimensions", async () => {
  const bad = Buffer.from(png);
  bad.writeUInt32BE(65536, 16);
  for (const o of [
    { removed: true },
    { change: { mime: "text/html" } },
    { change: { bytes: 1 } },
    { change: { sha256: "bad" } },
    {
      change: {
        data: bad.toString("base64"),
        sha256: createHash("sha256").update(bad).digest("hex"),
      },
    },
  ]) {
    const { client } = await fixture(o);
    await assert.rejects(client.original("t"), {
      code: o.removed ? "THREAD_NOT_ALLOWED" : "INVALID_IMAGE",
    });
    client.disconnect();
  }
});
test("tool reports count, pins inline reply and sends exact bytes only to the initiating conversation", async () => {
  const { client } = await fixture();
  let exec;
  const sent = [];
  register(
    {
      pluginConfig: { projectId: "p" },
      session: { controls: { registerControlUiDescriptor() {} } },
      registerGatewayMethod() {},
      registerTool(tool) {
        exec = tool.create({
          senderIsOwner: true,
          sessionKey: "fixture",
          assertInvocationCurrent() {},
          delivery: { send: (m) => sent.push(m) },
        }).execute;
      },
      inlineView: (_, props) => ({ props, content: [] }),
      runtime: {
        channel: {
          media: {
            async saveMediaBuffer(bytes, mime) {
              assert.deepEqual(bytes, png);
              assert.equal(mime, "image/png");
              return { path: "saved.png" };
            },
          },
        },
      },
    },
    async (_c, _s, op) => op(client),
  );
  const page = await exec("read", { action: "read", threadId: "t" });
  assert.equal(page.details.entries[0].imageCount, 2);
  const result = await exec("image", {
    action: "preview",
    kind: "original",
    threadId: "t",
    imageIndex: 1,
    entryId: "reply",
    deliver: true,
  });
  assert.equal(result.props.entryId, "reply");
  assert.equal(result.props.imageIndex, 1);
  assert.equal(result.content.at(-1).data, png.toString("base64"));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].mediaUrl, "saved.png");
  client.disconnect();
});
