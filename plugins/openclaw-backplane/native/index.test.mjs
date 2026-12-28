import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import { connect } from './index.mjs';

const row = { id: 't1', project: 'p1', title: 'Test', state: 'working', status: 'active', waiting: 0 };
const hello = { t: 'hello', proto: 'data/1', features: ['viewers'] };
const cfg = { origin: 'https://hub.invalid:8443', projectId: 'p1', allowedProjectIds: ['p1'], pairedDeviceToken: 'fixture' };
const list = { threads: [row], next: null };

function fixture(handler, greeting = hello, overrides = {}) {
  const sockets = [];
  class Socket {
    sent = [];
    constructor(url, opts) {
      Object.assign(this, { url, opts });
      sockets.push(this);
      if (greeting) queueMicrotask(() => this.emit(greeting));
    }
    close() { this.closed = true; this.onclose(); }
    emit(frame) { this.onmessage({ data: frame instanceof ArrayBuffer ? frame : JSON.stringify(frame) }); }
    send(text) {
      const request = JSON.parse(text);
      this.sent.push(request);
      const result = handler(request, this);
      if (result) this.emit({ t: 'reply', id: request.id, ok: true, result });
    }
  }
  return { sockets, start: () => connect({ ...cfg, ...overrides, WebSocketImpl: Socket }) };
}

test('protects the credential and checks a local allowlisted project before dialing', async () => {
  for (const overrides of [{ allowedProjectIds: [] }, { projectId: 'p2' }, { pairedDeviceToken: '' },
    { projectId: 'm~p', allowedProjectIds: ['m~p'] }, { origin: 'http://hub.invalid' },
    { origin: 'https://owner@hub.invalid' }, { origin: 'https://hub.invalid/?key=x' }]) {
    const f = fixture(null, hello, overrides);
    await assert.rejects(f.start());
    assert.equal(f.sockets.length, 0);
  }
  const f = fixture(null, { t: 'view' });
  await assert.rejects(f.start(), { code: 'PROTOCOL_MISMATCH' });
  assert.equal(f.sockets[0].closed, true);
});

test('uses data/1, only named operations, server defaults and unique message IDs', async () => {
  const f = fixture(({ m, p }) => ({
    'threads.list': list,
    'thread.create': { thread: row },
    'message.send': { entry: { kind: 'user', text: p.text, clientId: p.clientId } },
    'turn.interrupt': {},
  })[m]);
  const api = await f.start();
  const [ws] = f.sockets;
  assert.equal(ws.url, 'wss://hub.invalid:8443/ws?data=1&enc=json');
  assert.deepEqual(ws.opts, { headers: { Authorization: 'Bearer fixture' } });
  assert.equal(ws.binaryType, 'arraybuffer');
  assert.deepEqual(await api.createThread({ title: 'Test', text: 'Run', runtime: 'ignored', project: 'other' }), row);
  const a = await api.followUp('t1', 'A');
  const b = await api.followUp('t1', 'B');
  assert.match(a.clientId, /^[a-f0-9-]{36}$/);
  assert.notEqual(a.clientId, b.clientId);
  assert.deepEqual(await api.status('t1'), row);
  await api.interrupt('t1');
  assert.deepEqual(ws.sent[0], { id: 1, m: 'thread.create', p: { project: 'p1', title: 'Test', text: 'Run' } });
  assert.deepEqual(ws.sent[1].p, { project: 'p1', machine: '@here', limit: 200, before: '' });
  assert.deepEqual(ws.sent[2].p, { thread: 't1', text: 'A', clientId: a.clientId });
  assert.deepEqual(ws.sent.at(-1).p, { thread: 't1' });
  assert.deepEqual(ws.sent.map(x => x.m), ['thread.create', 'threads.list', 'message.send', 'threads.list', 'message.send', 'threads.list', 'threads.list', 'turn.interrupt']);
  assert.equal(api.request, undefined);
  api.disconnect();
});

test('rejects cross-project probes before sending a thread ID and rechecks returned ownership', async () => {
  const f = fixture(({ m }) => m === 'threads.list' ? list : { thread: { ...row, project: 'p2' }, entries: [] });
  const api = await f.start();
  for (const op of [api.readThread('t2'), api.interrupt('t2'), api.followUp('t2', 'X'), api.watchViewer('t2', 'board', () => {})]) {
    await assert.rejects(op, { code: 'THREAD_NOT_ALLOWED' });
  }
  assert.ok(f.sockets[0].sent.every(r => r.m === 'threads.list' && !r.p.thread));
  await assert.rejects(api.readThread('t1'), { code: 'THREAD_NOT_ALLOWED' });
  await assert.rejects(api.createThread({ title: 'T' }), { code: 'THREAD_NOT_ALLOWED' });
  api.disconnect();
});

test('walks scoped pages; reads posted simulation evidence, not hidden or live messages', async () => {
  const tool = { kind: 'tool', tool: { name: 'kicad_sim', state: 'done', summary: 'SIM_OK' } };
  const answer = { kind: 'assistant', text: 'ngspice: gain 1.7' };
  const f = fixture(({ m, p }) => m === 'threads.list' ? (p.before ? list : { threads: [], next: '12:t4' }) : {
    thread: row, entries: [{ kind: 'user', text: 'simulate' }, tool, answer, { ...answer, agentOnly: true }, { ...answer, live: true }], next: '12',
  });
  const api = await f.start();
  const page = await api.readThread('t1', { before: '44' });
  assert.equal(page.entries.length, 3);
  assert.deepEqual(page.simulationResults, [tool, answer]);
  assert.equal(page.next, '12');
  assert.equal(f.sockets[0].sent[1].p.before, '12:t4');
  assert.deepEqual(f.sockets[0].sent[2].p, { thread: 't1', before: '44', limit: 32 });
  api.disconnect();
});

test('provider refusal reports the already created thread without error text or a resend', async () => {
  const f = fixture(({ id }, ws) => ws.emit({ t: 'reply', id, ok: false, thread: 't1', error: 'private details' }));
  const api = await f.start();
  await assert.rejects(api.createThread({ title: 'T', text: 'Run' }), { code: 'RPC_REFUSED', threadId: 't1', message: 'Backplane: RPC_REFUSED' });
  assert.equal(f.sockets[0].sent.length, 1);
  api.disconnect();
});

// Exact raw plot header (plot.rs: 1: "plot", 31: key), key 2|a|, signed
// coordinates, two triangles and a byte string. Also test plain CBOR 'none'.
const bytes = hex => Uint8Array.from(Buffer.from(hex, 'hex')).buffer;
const mesh = bytes('a50164706c6f74181f64327c617c64626f783386200001020304616e02646d657368420102');
const none = bytes('a3617464706c6f74636b657964307c617c646e6f6e65646c6f7374');

test('filters late keys, buffers early binary plots, handles all viewer kinds and stops', async () => {
  const f = fixture(({ m, p }, ws) => {
    if (m === 'threads.list') return list;
    if (p.kind === '3d') ws.emit(mesh);
    return { keys: { board: ['0|a|'], schematic: ['1|a|'], '3d': ['2|a|'], '': [] }[p.kind] };
  });
  const api = await f.start();
  const frames = [];
  const [ws] = f.sockets;
  const watch = kind => api.watchViewer('t1', kind, frame => frames.push(frame));
  await assert.rejects(watch('other'), { code: 'INVALID_VIEWER' });
  await watch('board');
  ws.emit(none);
  await watch('schematic');
  ws.emit(none);
  ws.emit({ t: 'plot', key: '1|a|', none: 'empty' });
  await watch('3d');
  await api.stopViewer();
  ws.emit(mesh);
  assert.deepEqual(frames.map(x => x.key), ['0|a|', '1|a|', '2|a|']);
  assert.equal(frames[0].none, 'lost');
  assert.deepEqual(frames[2].box3, [-1, 0, 1, 2, 3, 4]);
  assert.deepEqual(frames[2].mesh, Uint8Array.of(1, 2));
  assert.deepEqual(ws.sent.filter(r => r.m === 'viewer.watch').map(r => r.p), ['board', 'schematic', '3d', ''].map(kind => ({ thread: 't1', kind })));
  api.disconnect();
});

test('drops pending writes, stale replies and preflight completions across reconnect', async () => {
  const f = fixture(({ m }) => m === 'threads.list' ? list : undefined);
  const api = await f.start();
  const pending = api.followUp('t1', 'once');
  await tick();
  const [old] = f.sockets;
  assert.equal(old.sent.at(-1).m, 'message.send');
  old.close();
  await assert.rejects(pending, { code: 'DISCONNECTED' });
  await api.reconnect();
  old.emit({ t: 'reply', id: 1, ok: true, result: {} });
  assert.deepEqual(f.sockets[1].sent, []);
  const interrupt = api.interrupt('t1');
  await api.reconnect();
  await assert.rejects(interrupt, { code: 'DISCONNECTED' });
  assert.deepEqual(f.sockets[1].sent.map(r => r.m), ['threads.list']);
  assert.deepEqual(f.sockets[2].sent, []);
  api.disconnect();
  await assert.rejects(api.status('t1'), { code: 'DISCONNECTED' });
});

test('times out a silent greeting or lost reply, never retries', async () => {
  for (const greeting of [null, hello]) {
    const f = fixture(() => {}, greeting, { timeoutMs: 20 });
    await assert.rejects(f.start().then(api => api.createThread({ title: 'Run' })), { code: 'TIMEOUT' });
    assert.equal(f.sockets.length, 1);
    assert.equal(f.sockets[0].closed, true);
    assert.equal(f.sockets[0].sent.length, greeting ? 1 : 0);
  }
});

test('refuses writes if the invocation retires or an approval arrives during membership refresh', async () => {
  let current = true;
  const f = fixture(() => { current = false; return list; }, hello, {
    assertCurrent() { if (!current) throw Error('retired'); },
  });
  const api = await f.start();
  await assert.rejects(api.followUp('t1', 'continue'), /retired/);
  await assert.rejects(api.interrupt('t1'), /retired/);
  await assert.rejects(api.createThread({ title: 'New' }), /retired/);
  assert.ok(f.sockets[0].sent.every(r => r.m === 'threads.list'));
  api.disconnect();
  const ask = fixture(() => ({ threads: [{ ...row, waiting: 1 }], next: null }));
  const pending = await ask.start();
  await assert.rejects(pending.followUp('t1', 'continue'), { code: 'APPROVAL_PENDING' });
  assert.deepEqual(ask.sockets[0].sent.map(r => r.m), ['threads.list']);
  pending.disconnect();
});
