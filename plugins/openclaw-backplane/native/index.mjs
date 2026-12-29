import { createHash, randomUUID } from 'node:crypto';
import { decodePlot } from './plot.mjs';

const nonempty = value => typeof value === 'string' && value.trim().length > 0;
const localId = id => nonempty(id) && !/[~\s\x00-\x1f]/.test(id);
const failure = code => Object.assign(new Error(`Backplane: ${code}`), { code });

function endpoint(origin) {
  const url = typeof origin === 'string' && URL.canParse(origin) && new URL(origin);
  if (!url || url.username || url.password || url.pathname !== '/' || url.search || url.hash ||
      !(url.protocol === 'https:' || (url.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)))) {
    throw failure('INVALID_ORIGIN');
  }
  return `${url.protocol === 'https:' ? 'wss' : 'ws'}://${url.host}/ws?data=1&enc=json`;
}

// One generation owns its own socket, pending requests and viewer. Never transfer
// work across generations, even when a disconnect races a membership check.
function channel(url, pairedDeviceToken, timeoutMs, WebSocketImpl) {
  let socket;
  try {
    socket = new WebSocketImpl(url, { headers: { Authorization: `Bearer ${pairedDeviceToken}` } });
  } catch { throw failure('CONNECT_FAILED'); }
  socket.binaryType = 'arraybuffer';
  const pending = new Map();
  let closed = false, ready = false, viewers = false, id = 0;
  let watch, switching = false;

  function close(code = 'DISCONNECTED') {
    if (closed) return;
    closed = true;
    watch = undefined;
    for (const request of pending.values()) {
      clearTimeout(request.timer);
      request.reject(failure(code));
    }
    pending.clear();
    try { socket.close(); } catch { /* already closed */ }
  }
  function wait(n, method) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => close('TIMEOUT'), timeoutMs);
      pending.set(n, { method, resolve, reject, timer });
    });
  }
  const hello = wait(0);
  function request(m, p) {
    if (closed || !ready) throw failure('DISCONNECTED');
    const result = wait(++id, m);
    try { socket.send(JSON.stringify({ id, m, p })); }
    catch { close(); }
    return result;
  }
  function deliver(frame) {
    if (!watch) return;
    if (!watch.keys) {
      // viewer.watch can complete off the socket loop, after the first plot.
      if (watch.early.length >= 64) return close('VIEWER_OVERFLOW');
      watch.early.push(frame);
    } else if (watch.keys.has(frame.key)) {
      watch.onUpdate(frame);
    }
  }
  socket.onclose = () => close();
  socket.onerror = () => close('SOCKET_ERROR');
  socket.onmessage = ({ data }) => {
    if (closed) return;
    try {
      if ((typeof data === 'string' ? data.length : data.byteLength) > 64 * 1024 * 1024) return close('FRAME_TOO_LARGE');
      const frame = typeof data === 'string' ? JSON.parse(data) : decodePlot(data);
      if (!ready) {
        if (frame.t !== 'hello' || frame.proto !== 'data/1') return close('PROTOCOL_MISMATCH');
        viewers = Array.isArray(frame.features) && frame.features.includes('viewers');
        ready = true;
        clearTimeout(pending.get(0).timer);
        pending.get(0).resolve();
        pending.delete(0);
      } else if (frame.t === 'plot') {
        deliver(frame);
      } else if (frame.t === 'reply' && pending.has(frame.id)) {
        const r = pending.get(frame.id);
        clearTimeout(r.timer);
        pending.delete(frame.id);
        if (frame.ok === true && frame.result && typeof frame.result === 'object') r.resolve(frame.result);
        else {
          const error = failure(frame.ok === false ? 'RPC_REFUSED' : 'INVALID_REPLY');
          // A provider refusal can follow a successful create. Report only the
          // reconciliation ID, not a raw hub error or the original input.
          const created = frame.thread ?? frame.error?.thread;
          if (r.method === 'thread.create' && localId(created)) error.threadId = created;
          r.reject(error);
        }
      }
    } catch { close('INVALID_FRAME'); }
  };

  async function viewer(thread, kind, onUpdate) {
    if (!viewers) throw failure('VIEWERS_UNAVAILABLE');
    if (switching) throw failure('VIEWER_BUSY');
    switching = true;
    watch = kind ? { thread, onUpdate, early: [] } : undefined;
    try {
      const { keys } = await request('viewer.watch', { thread, kind });
      if (closed) throw failure('DISCONNECTED');
      if (!kind) return;
      if (!Array.isArray(keys) || !keys.every(nonempty)) throw failure('INVALID_REPLY');
      watch.keys = new Set(keys);
      for (const frame of watch.early.splice(0)) deliver(frame);
      return { thread, kind, keys };
    } catch (error) {
      // A refused switch can leave the old watch on the hub. Drop both.
      close();
      throw error;
    } finally { switching = false; }
  }
  return { hello, request, viewer, close, get watched() { return watch?.thread; } };
}

/** Connect one operator-allowlisted local project over Backplane's native data/1 API. */
export async function connect({ origin, projectId, allowedProjectIds, pairedDeviceToken, assertCurrent, signal,
  timeoutMs = 20_000, WebSocketImpl = globalThis.WebSocket }) {
  const url = endpoint(origin);
  if (!localId(projectId) || !Array.isArray(allowedProjectIds) || !allowedProjectIds.includes(projectId)) {
    throw failure('PROJECT_NOT_ALLOWED');
  }
  if (!nonempty(pairedDeviceToken) || /\s/.test(pairedDeviceToken)) throw failure('PAIRING_REQUIRED');
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) throw failure('INVALID_TIMEOUT');
  let active;
  async function reconnect() {
    active?.close();
    const c = channel(url, pairedDeviceToken, timeoutMs, WebSocketImpl);
    active = c;
    const abort = () => c.close('CANCELLED');
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    try { await c.hello; }
    finally { signal?.removeEventListener('abort', abort); }
  }
  await reconnect();

  function check(row, thread = row?.id) {
    if (!localId(thread) || row?.id !== thread || row.project !== projectId) throw failure('THREAD_NOT_ALLOWED');
    return row;
  }
  async function list(c, before = '') {
    if (typeof before !== 'string') throw failure('INVALID_CURSOR');
    const { threads, next } = await c.request('threads.list', { project: projectId, machine: '@here', limit: 200, before });
    if (!Array.isArray(threads) || !(next === null || nonempty(next))) throw failure('INVALID_REPLY');
    return { threads: threads.map(row => check(row)), next };
  }
  // Never probe a caller-selected thread with an unscoped read. Refresh the
  // project's list before each operation: threads can move or be archived.
  async function member(c, thread) {
    if (!localId(thread)) throw failure('THREAD_NOT_ALLOWED');
    let before = '';
    const seen = new Set();
    while (before !== null && !seen.has(before) && seen.size < 100) {
      seen.add(before);
      const page = await list(c, before);
      const row = page.threads.find(t => t.id === thread);
      if (row) return row;
      before = page.next;
    }
    throw failure('THREAD_NOT_ALLOWED');
  }
  return {
    reconnect,
    disconnect() { active.close(); },
    listThreads({ before } = {}) { return list(active, before); },
    async createThread({ title, text } = {}) {
      if (!nonempty(title) || (text !== undefined && !nonempty(text))) throw failure('INVALID_MESSAGE');
      assertCurrent?.();
      const { thread } = await active.request('thread.create', { project: projectId, title, text });
      return check(thread);
    },
    async followUp(thread, text, expected, updatedAt) {
      if (!nonempty(text)) throw failure('INVALID_MESSAGE');
      const c = active;
      const row = await member(c, thread);
      if (row.waiting || row.state === 'asking') throw Object.assign(failure('APPROVAL_PENDING'), {notDispatched:true});
      if (expected && !expected.includes(row.state)) throw Object.assign(failure('STATE_CHANGED'), {notDispatched:true});
      if (updatedAt !== undefined && (row.updatedAt !== updatedAt ||
          (row.status && !['finished', 'settled', 'inactive'].includes(row.status)))) {
        throw Object.assign(failure('STATE_CHANGED'), {notDispatched:true});
      }
      assertCurrent?.();
      const { entry } = await c.request('message.send', { thread, text, clientId: randomUUID() });
      if (entry?.kind !== 'user') throw failure('INVALID_REPLY');
      return entry;
    },
    status(thread) { return member(active, thread); },
    async readThread(thread, { before = '' } = {}) {
      if (typeof before !== 'string') throw failure('INVALID_CURSOR');
      const c = active;
      await member(c, thread);
      const page = await c.request('thread.entries', { thread, before, limit: 32 });
      check(page.thread, thread);
      if (!Array.isArray(page.entries)) throw failure('INVALID_REPLY');
      const entries = page.entries.filter(e => !e.agentOnly && !e.live);
      const simulationResults = entries.filter(e => ['assistant', 'tool', 'note'].includes(e.kind) &&
        /kicad[ _-]sim|ngspice|\bsimulat(?:e|ion|ed|ing)\b|\bSIM_(?:OK|FAILED)\b/i.test(`${e.tool?.name} ${e.tool?.summary} ${e.text}`));
      return { thread: page.thread, entries, simulationResults, next: page.next };
    },
    // Only a posted assistant reply can name a snapshot. Never accept a path
    // from an agent or browser, even for an otherwise approved project.
    async original(thread, { entryId, imageIndex = 0 } = {}) {
      const c = active;
      const page = await this.readThread(thread);
      const entry = page.entries.findLast(e => e.kind === 'assistant' || e.kind === 'user');
      if (entry?.kind !== 'assistant' || !localId(entry.id) || (entryId !== undefined && entry.id !== entryId) ||
          !Array.isArray(entry.images) || !Number.isSafeInteger(imageIndex) || imageIndex < 0 ||
          !nonempty(entry.images[imageIndex])) throw failure('ORIGINAL_UNAVAILABLE');
      if (c !== active) throw failure('DISCONNECTED');
      const file = await c.request('message.image', { entry: entry.id, path: entry.images[imageIndex] });
      if (!Number.isSafeInteger(file?.bytes) || file.bytes < 24 || file.bytes > 8 * 1024 * 1024 ||
          typeof file.data !== 'string' || file.data.length !== 4 * Math.ceil(file.bytes / 3)) throw failure('INVALID_IMAGE');
      const png = Buffer.from(file.data, 'base64');
      if (png.length !== file.bytes || createHash('sha256').update(png).digest('hex') !== file.sha256 ||
          file.mime !== 'image/png' || png.toString('hex', 0, 8) !== '89504e470d0a1a0a' ||
          png.toString('ascii', 12, 16) !== 'IHDR') throw failure('INVALID_IMAGE');
      const w = png.readUInt32BE(16), h = png.readUInt32BE(20);
      if (!w || !h || w > 16384 || h > 16384 || w * h > 64000000) throw failure('INVALID_IMAGE');
      const row = await member(c, thread);
      return { thread: row, png, sha256: file.sha256, entryId: entry.id, imageIndex, imageCount: entry.images.length };
    },
    async interrupt(thread, expected) {
      const c = active;
      const row = await member(c, thread);
      if (row.waiting || row.state === 'asking') throw Object.assign(failure('APPROVAL_PENDING'), {notDispatched:true});
      if (expected && !expected.includes(row.state)) throw Object.assign(failure('STATE_CHANGED'), {notDispatched:true});
      assertCurrent?.();
      return c.request('turn.interrupt', { thread });
    },
    async watchViewer(thread, kind, onUpdate) {
      if (!['board', 'schematic', '3d'].includes(kind) || typeof onUpdate !== 'function') throw failure('INVALID_VIEWER');
      const c = active;
      await member(c, thread);
      return c.viewer(thread, kind, onUpdate);
    },
    async stopViewer() {
      const c = active;
      if (c.watched) await c.viewer(c.watched, '');
    },
  };
}
