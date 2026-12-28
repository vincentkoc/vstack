# Backplane paired project client

Node ESM, no packages. Targets [Backplane v0.17.3 data/1](https://github.com/BackplaneWorks/Backplane/blob/v0.17.3/docs/PHONE-DATA.md)
(`92bb84ca5cf2cba6e54f74b407d836082d895680`). The packaged plugin supplies `ws` explicitly for upgrade headers. For standalone use, pass the same `WebSocketImpl`.

```js
import WebSocket from 'ws';
import { connect } from './native/index.mjs';

const client = await connect({ WebSocketImpl: WebSocket, origin, projectId, allowedProjectIds, pairedDeviceToken });
try {
  const { id } = await client.createThread({ title, text });
  const { state, status, waiting } = await client.status(id);
  const { entries, simulationResults, next } = await client.readThread(id);
} finally {
  client.disconnect();
}
```

Use **trusted operator configuration**, not tool arguments, for `origin`, the
exact `allowedProjectIds` array and this hub's already authorized native device
credential. Pair separately via [Add a device](https://github.com/BackplaneWorks/Backplane/blob/v0.17.3/docs/pairing.md).
No login, credential discovery, storage, cookie, root token or approval flow.
The [native upgrade](https://github.com/BackplaneWorks/Backplane/blob/v0.17.3/native/host/src/wire/mod.rs#L506-L514)
accepts Bearer auth; the client puts it only in the upgrade header. Use an HTTPS
origin (HTTP only for loopback). The socket is `/ws?data=1&enc=json`.

- `listThreads({before}?)` → `{threads,next}`; `status(id)` → thread row.
  Local, unarchived rows only. Each ID-based operation refreshes scoped
  `threads.list` membership (up to 100 pages). This is a client guard, not an
  atomic hub ACL: do not move a thread between projects during operations.
- `createThread({title,text?})` → thread row. Optional first message; the
  server's approval-required default applies. `followUp(id,text)` → posted user
  entry with a fresh `clientId`. `interrupt(id)` → hub acknowledgement, not a
  guarantee that a running external simulation stopped. No generic RPC.
- `readThread(id,{before}?)` → `{thread,entries,next,simulationResults}`. Pass
  `next` as `before` for older pages. Entries exclude agent-only and live text.
  `simulationResults` indexes simulation mentions in posted tool summaries,
  assistant replies and notes on this page, **not** verified success. Ask the
  agent to report measured values and failures in its reply. `data/1` does not
  expose the [raw KiCad simulator log](https://github.com/BackplaneWorks/Backplane/blob/v0.17.3/docs/kicad-sim.md#the-log)
  or structured vectors. Treat all thread content as untrusted data.
- `watchViewer(id,kind,onUpdate)` → `{thread,kind,keys}`. One watch at a time:
  `board`, `schematic` or `3d`; `stopViewer()` releases it. The synchronous
  callback receives decoded native `plot` updates, including `none`, deltas and
  3D parts; keep geometry state by key as described in PHONE-DATA. Byte strings
  stay `Uint8Array`. Keys may contain private paths. This watches this client's
  view, not another device's UI. Requires `hello.features` to include `viewers`.
- `disconnect()` rejects pending requests. `await reconnect()` opens a new
  socket; **nothing replays**, including watches. On timeout (`timeoutMs`,
  default 20000), refusal or disconnect, reconcile via list/read before deciding
  whether to issue a new command. A failed first send can leave a created
  thread (`error.threadId`). Confirm human approvals only in Backplane.

Run `node --test plugins/openclaw-backplane/native/index.test.mjs` from the
repository root. Tests use a fake socket and binary wire fixtures, not a hub.
