import { createHash, randomUUID } from 'node:crypto';
import { decodePlot } from './plot.mjs';

const nonempty = value => typeof value === 'string' && value.trim().length > 0;
const localId = id => nonempty(id) && !/[~\s\x00-\x1f]/.test(id);
const safeRelPath = p => typeof p === 'string' && p.length > 0 && p.length <= 512 &&
  !p.startsWith('/') && !p.includes('\\') && !/[\x00-\x1f]/.test(p) &&
  !p.split('/').some(seg => seg === '..' || seg === '.');
const failure = (code, detail) => Object.assign(new Error(`Backplane: ${code}`), { code, ...(detail ? { detail } : {}) });
const pickActions = new Set(['model', 'effort', 'speed', 'provider', 'runtime', 'interaction', 'account']);
const queueActions = new Set(['q-steer', 'q-remove', 'q-edit', 'q-up', 'q-resume', 'o-edit', 'o-remove']);
const envModes = new Set(['auto', 'worktree', 'local']);
const approvalScopes = new Set(['once', 'session', 'until_time', 'this_project']);

function validateAttachments(attachments) {
  if (attachments === undefined) return undefined;
  if (!Array.isArray(attachments) || attachments.length > 4) throw failure('INVALID_ATTACHMENTS');
  return attachments.map(item => {
    if (!item || typeof item !== 'object') throw failure('INVALID_ATTACHMENTS');
    const { name, mime, data } = item;
    if (!nonempty(name) || name.length > 160 || /[\\/\x00-\x1f]/.test(name)) throw failure('INVALID_ATTACHMENTS');
    if (!nonempty(mime) || !/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(mime)) throw failure('INVALID_ATTACHMENTS');
    if (typeof data !== 'string' || !data.length || data.length > 11 * 1024 * 1024) throw failure('INVALID_ATTACHMENTS');
    return { name, mime, data };
  });
}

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
  const subscribers = new Map();
  let closed = false, ready = false, viewers = false, id = 0;
  let features = new Set(), hubMeta = {};
  let watch, switching = false;

  function close(code = 'DISCONNECTED') {
    if (closed) return;
    closed = true;
    watch = undefined;
    subscribers.clear();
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
  function emitDelta(frame) {
    if (typeof frame.sub === 'number') {
      const cb = subscribers.get(frame.sub);
      if (cb) { try { cb(frame); } catch { /* listener error isolated */ } }
      return;
    }
    for (const cb of subscribers.values()) {
      try { cb(frame); } catch { /* listener error isolated */ }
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
        features = new Set(Array.isArray(frame.features) ? frame.features.filter(f => typeof f === 'string') : []);
        hubMeta = {
          version: typeof frame.version === 'string' ? frame.version : (typeof frame.ver === 'string' ? frame.ver : ''),
          hub: typeof frame.hub === 'string' ? frame.hub : '',
          noProvider: Boolean(frame.noProvider),
        };
        viewers = features.has('viewers');
        ready = true;
        clearTimeout(pending.get(0).timer);
        pending.get(0).resolve();
        pending.delete(0);
      } else if (frame.t === 'plot') {
        deliver(frame);
      } else if (frame.t === 'd') {
        emitDelta(frame);
      } else if (frame.t === 'reply' && pending.has(frame.id)) {
        const r = pending.get(frame.id);
        clearTimeout(r.timer);
        pending.delete(frame.id);
        if (frame.ok === true && frame.result && typeof frame.result === 'object') r.resolve(frame.result);
        else {
          const errorCode = typeof frame.errorCode === 'string' && /^[A-Z_]{1,40}$/.test(frame.errorCode)
            ? frame.errorCode
            : (frame.ok === false ? 'RPC_REFUSED' : 'INVALID_REPLY');
          const error = failure(errorCode);
          // A provider refusal can follow a successful create. Report only the
          // reconciliation ID, not a raw hub error or the original input.
          const created = frame.thread ?? frame.error?.thread;
          if (r.method === 'thread.create' && localId(created)) error.threadId = created;
          r.reject(error);
        }
      }
    } catch { close('INVALID_FRAME'); }
  };

  async function subscribe(topic, params, onDelta) {
    if (!nonempty(topic) || typeof onDelta !== 'function') throw failure('INVALID_SUBSCRIPTION');
    const result = await request('subscribe', { topic, ...params });
    const sub = result?.sub;
    if (!Number.isSafeInteger(sub)) throw failure('INVALID_REPLY');
    subscribers.set(sub, onDelta);
    return {
      sub,
      async unsubscribe() {
        subscribers.delete(sub);
        if (!closed && ready) {
          try { await request('unsubscribe', { sub }); } catch { /* closing */ }
        }
      },
    };
  }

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
  return {
    hello,
    request,
    viewer,
    subscribe,
    close,
    get closed() { return closed; },
    get watched() { return watch?.thread; },
    info() { return { ...hubMeta, features: [...features] }; },
  };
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
  async function resolvePickValue(c, thread, action, value) {
    if (action !== 'account' || !value || value.includes('\x1f')) return value;
    try {
      const res = await c.request('thread.picker', { thread });
      const sections = Array.isArray(res?.picker?.sections) ? res.picker.sections : [];
      const acct = sections.find(s => s?.action === 'account');
      const choices = Array.isArray(acct?.choices) ? acct.choices : [];
      const match = choices.find(ch => {
        const v = typeof ch?.value === 'string' ? ch.value : '';
        const l = typeof ch?.label === 'string' ? ch.label : '';
        return v === value || v.startsWith(`${value}\x1f`) || l === value || l.split(' · ')[0] === value;
      });
      if (match && typeof match.value === 'string') return match.value;
    } catch {
      /* fallback to raw value on hubs/mocks without thread.picker */
    }
    return value;
  }
  return {
    reconnect,
    disconnect() { active.close(); },
    info() { return active.info(); },
    listThreads({ before } = {}) { return list(active, before); },
    async accounts() {
      const res = await active.request('accounts.page', {});
      const providers = Array.isArray(res?.providers) ? res.providers : [];
      return providers.map(p => ({
        provider: typeof p.provider === 'string' ? p.provider : '',
        title: typeof p.title === 'string' ? p.title : '',
        accounts: (Array.isArray(p.accounts) ? p.accounts : []).map(a => ({
          id: typeof a.id === 'string' ? a.id : '',
          provider: typeof a.provider === 'string' ? a.provider : (p.provider ?? ''),
          label: typeof a.label === 'string' ? a.label : '',
          state: typeof a.state === 'string' ? a.state : '',
          active: Boolean(a.active),
          hold: Boolean(a.hold),
          out: Boolean(a.out),
        })),
      }));
    },
    async createThread({ title, text, env, provider, model, clientId, attachments, profile } = {}) {
      if (!nonempty(title) || (text !== undefined && !nonempty(text))) throw failure('INVALID_MESSAGE');
      if (env !== undefined && !envModes.has(env)) throw failure('INVALID_ENV');
      for (const [k, v] of [['provider', provider], ['model', model]]) {
        if (v !== undefined && (!nonempty(v) || v.length > 160 || /[\x00-\x1f]/.test(v))) throw failure(`INVALID_${k.toUpperCase()}`);
      }
      if (clientId !== undefined && !localId(clientId)) throw failure('INVALID_CLIENT_ID');
      const safeAttachments = validateAttachments(attachments);
      const picks = [];
      if (profile && typeof profile === 'object') {
        for (const k of ['provider', 'account', 'model', 'effort', 'runtime']) {
          const v = profile[k];
          if (v !== undefined) {
            if (!nonempty(v) || v.length > 160 || /[\x00-\x1f]/.test(v)) throw failure(`INVALID_${k.toUpperCase()}`);
            picks.push([k, v]);
          }
        }
      }
      assertCurrent?.();
      const c = active;
      // When profile settings (account, effort, runtime) are requested alongside
      // initial text, create the thread first, apply thread.pick, then send the
      // first message so turn 1 runs under the intended account & permissions.
      const deferSend = Boolean(text && picks.length > 0);
      const payload = {
        project: projectId,
        title,
        ...(clientId !== undefined ? { clientId } : {}),
        ...(env ? { env } : {}),
        ...(provider ? { provider } : {}),
        ...(model ? { model } : {}),
        ...(!deferSend && text !== undefined ? { text } : {}),
        ...(!deferSend && safeAttachments ? { attachments: safeAttachments } : {}),
      };
      const { thread } = await c.request('thread.create', payload);
      const created = check(thread);
      let latest = created;
      try {
        for (const [action, rawValue] of picks) {
          assertCurrent?.();
          const value = await resolvePickValue(c, created.id, action, rawValue);
          const picked = await c.request('thread.pick', { thread: created.id, action, value });
          if (picked?.thread) latest = check(picked.thread, created.id);
        }
        if (deferSend) {
          assertCurrent?.();
          const { entry } = await c.request('message.send', {
            thread: created.id,
            text,
            clientId: clientId ? `${clientId}:init` : randomUUID(),
            ...(safeAttachments ? { attachments: safeAttachments } : {}),
          });
          if (entry?.kind !== 'user') throw failure('INVALID_REPLY');
          latest = { ...latest, initialEntryId: entry.id };
        }
      } catch (err) {
        if (err && typeof err === 'object') err.threadId = created.id;
        throw err;
      }
      return latest;
    },
    async pickThread(thread, action, value) {
      const badChars = action === 'account' ? /[\x00-\x1e]/ : /[\x00-\x1f]/;
      if (!pickActions.has(action) || typeof value !== 'string' || value.length > 160 || badChars.test(value)) {
        throw failure('INVALID_PICK');
      }
      const c = active;
      await member(c, thread);
      assertCurrent?.();
      const resolved = await resolvePickValue(c, thread, action, value);
      const res = await c.request('thread.pick', { thread, action, value: resolved });
      return res?.thread ? check(res.thread, thread) : await member(c, thread);
    },
    async threadContext(thread) {
      const c = active;
      await member(c, thread);
      const res = await c.request('thread.context', { thread });
      return {
        thread,
        provider: typeof res?.provider === 'string' ? res.provider : '',
        model: typeof res?.model === 'string' ? res.model : '',
        cwd: typeof res?.cwd === 'string' ? res.cwd : '',
        mcp: Array.isArray(res?.mcp) ? res.mcp : (res?.mcp && typeof res.mcp === 'object' ? res.mcp : []),
        skills: Array.isArray(res?.skills) ? res.skills.map(s => (typeof s === 'string' ? s : s?.name)).filter(Boolean) : [],
      };
    },
    async threadUsage(thread) {
      const c = active;
      await member(c, thread);
      const res = await c.request('thread.usage', { thread });
      return { thread, usage: res?.usage ?? null, combo: res?.combo ?? null };
    },
    async followUp(thread, text, expected, updatedAt, opts = {}) {
      if (!nonempty(text)) throw failure('INVALID_MESSAGE');
      if (opts.clientId !== undefined && !localId(opts.clientId)) throw failure('INVALID_CLIENT_ID');
      const safeAttachments = validateAttachments(opts.attachments);
      const c = active;
      const row = await member(c, thread);
      if (row.waiting || row.state === 'asking') throw Object.assign(failure('APPROVAL_PENDING'), {notDispatched:true});
      if (expected && !expected.includes(row.state)) throw Object.assign(failure('STATE_CHANGED'), {notDispatched:true});
      if (updatedAt !== undefined && (row.updatedAt !== updatedAt ||
          (row.status && !['finished', 'settled', 'inactive'].includes(row.status)))) {
        throw Object.assign(failure('STATE_CHANGED'), {notDispatched:true});
      }
      assertCurrent?.();
      const { entry } = await c.request('message.send', {
        thread,
        text,
        clientId: opts.clientId ?? randomUUID(),
        ...(safeAttachments ? { attachments: safeAttachments } : {}),
      });
      if (entry?.kind !== 'user') throw failure('INVALID_REPLY');
      return entry;
    },
    async queue(thread) {
      const c = active;
      await member(c, thread);
      const res = await c.request('thread.queue', { thread });
      return { thread, rows: Array.isArray(res?.rows) ? res.rows : [], more: typeof res?.more === 'string' ? res.more : '' };
    },
    async queueAct(thread, action, value = '') {
      if (!queueActions.has(action) || typeof value !== 'string' || value.length > 4000) throw failure('INVALID_QUEUE_ACTION');
      const c = active;
      await member(c, thread);
      assertCurrent?.();
      return c.request('queue.act', { thread, action, value });
    },
    async diff(thread, { maxBytes = 512 * 1024 } = {}) {
      const c = active;
      await member(c, thread);
      const res = await c.request('viewer.diff', { thread });
      const raw = typeof res?.diff === 'string' ? res.diff : '';
      const buf = Buffer.from(raw, 'utf8');
      const truncated = buf.byteLength > maxBytes;
      const diff = truncated ? buf.subarray(0, maxBytes).toString('utf8') : raw;
      return { thread, diff, bytes: buf.byteLength, truncated };
    },
    async gitStatus(thread, path = '') {
      if (path !== '' && !safeRelPath(path)) throw failure('INVALID_PATH');
      const c = active;
      await member(c, thread);
      const res = await c.request('files.git', { thread, path });
      return {
        thread,
        repo: Boolean(res?.repo),
        branch: typeof res?.branch === 'string' ? res.branch : '',
        head: typeof res?.head === 'string' ? res.head : null,
        badges: res?.badges && typeof res.badges === 'object' ? res.badges : {},
      };
    },
    async findFiles(thread, q = '') {
      if (typeof q !== 'string' || q.length > 160 || /[\x00-\x1f]/.test(q)) throw failure('INVALID_QUERY');
      const c = active;
      await member(c, thread);
      const res = await c.request('files.find', { thread, q });
      return { thread, files: Array.isArray(res?.files) ? res.files.filter(f => typeof f === 'string') : [] };
    },
    async loadFile(thread, path) {
      if (!safeRelPath(path)) throw failure('INVALID_PATH');
      const c = active;
      await member(c, thread);
      const res = await c.request('files.load', { thread, path });
      if (typeof res?.size === 'number' && res.size > 8 * 1024 * 1024) throw failure('FILE_TOO_LARGE');
      return {
        thread,
        path: typeof res?.path === 'string' ? res.path : path,
        text: typeof res?.text === 'string' ? res.text : '',
        sha: typeof res?.sha === 'string' ? res.sha : '',
        size: typeof res?.size === 'number' ? res.size : 0,
        binary: Boolean(res?.binary),
        truncated: Boolean(res?.truncated),
        mtime: res?.mtime ?? null,
      };
    },
    async restore(thread, { turn, commit } = {}) {
      const hasTurn = Number.isInteger(turn) && turn >= 0;
      const hasCommit = nonempty(commit) && /^[0-9a-f]{4,64}$/i.test(commit);
      if (!hasTurn && !hasCommit) throw failure('INVALID_RESTORE');
      const c = active;
      await member(c, thread);
      assertCurrent?.();
      return c.request('thread.restore', {
        thread,
        ...(hasTurn ? { turn } : {}),
        ...(hasCommit ? { commit } : {}),
      });
    },
    async approvalCards() {
      const res = await active.request('approval.cards.get', {});
      const cards = Array.isArray(res?.cards) ? res.cards : [];
      return cards.map(card => ({
        approvalId: typeof card.approval_id === 'string' ? card.approval_id : (card.id ?? ''),
        gateKind: typeof card.gate_kind === 'string' ? card.gate_kind : '',
        status: typeof card.status === 'string' ? card.status : '',
        labelKey: typeof card.label_key === 'string' ? card.label_key : '',
        args: Array.isArray(card.args) ? card.args : [],
        scopes: Array.isArray(card.scopes) ? card.scopes.map(s => s?.scope).filter(Boolean) : [],
        expiresAtMs: typeof card.request_expires_at_ms === 'number' ? card.request_expires_at_ms : null,
        revision: typeof card.revision === 'string' ? card.revision : '',
      }));
    },
    async decideApproval({ id, scope = 'once', untilMs, deny = false } = {}) {
      if (!localId(id) || !approvalScopes.has(scope) || typeof deny !== 'boolean') throw failure('INVALID_APPROVAL');
      if (untilMs !== undefined && (!Number.isSafeInteger(untilMs) || untilMs <= 0)) throw failure('INVALID_APPROVAL');
      assertCurrent?.();
      return active.request('approval.cards.act', {
        id,
        scope,
        deny,
        ...(untilMs !== undefined ? { until_ms: untilMs } : {}),
      });
    },
    async answerAsk(askId, answer) {
      if (!localId(askId) || !nonempty(answer) || answer.length > 4000) throw failure('INVALID_ANSWER');
      assertCurrent?.();
      return active.request('ask.answer', { ask: askId, answer });
    },
    async watchThread(thread, onEvent) {
      if (typeof onEvent !== 'function') throw failure('INVALID_SUBSCRIPTION');
      const c = active;
      await member(c, thread);
      return c.subscribe('thread', { thread }, onEvent);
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
