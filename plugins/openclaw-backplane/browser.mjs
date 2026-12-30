// Real built UI, gateway handlers and PNG renderer. Only the host and hub are synthetic.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import { register } from "./index.mjs";

const methods = new Map();
const projects = ["bench-a", "bench-b"].map((projectId) => ({ projectId, name: "Atlas" }));
function drawing(projectId) {
  // Compact native plot paths: info index, count, then zig-zag coordinate deltas.
  const chunks = [];
  function path(l, c, w, points) {
    let x = 0,
      y = 0;
    const bytes = [0, points.length];
    for (const [a, b] of points) {
      for (const delta of [a - x, b - y]) bytes.push((delta << 1) ^ (delta >> 31));
      x = a;
      y = b;
    }
    chunks.push({ l, c, w, m: 1, d: Uint8Array.from(bytes) });
  }
  const trace = projectId === "bench-a" ? 0x67e5c2 : 0x85baff;
  path(3, 0x4e7e89, 0, [
    [1, 1],
    [59, 1],
    [59, 35],
    [1, 35],
    [1, 1],
  ]);
  path(3, 0xcadce5, 0, [
    [24, 12],
    [36, 12],
    [36, 24],
    [24, 24],
    [24, 12],
  ]);
  for (let i = 0; i < 5; i++) {
    const y = 6 + 6 * i;
    for (const x of [6, 54]) path(12, 0xf5c17e, 3, [[x, y]]);
    path(3, trace, 1, [
      [6, y],
      [12, y],
      [20, 14 + 2 * i],
      [24, 14 + 2 * i],
    ]);
    path(3, trace, 1, [
      [54, y],
      [48, y],
      [40, 14 + 2 * i],
      [36, 14 + 2 * i],
    ]);
  }
  return { cs: chunks };
}
register(
  {
    pluginConfig: { projects },
    session: { controls: { registerControlUiDescriptor() {} } },
    registerTool() {},
    registerGatewayMethod(method, handler, { scope }) {
      assert.equal(scope, "operator.admin");
      methods.set(method, handler);
    },
  },
  ({ projectId }, _signal, run) => {
    const thread = {
      id: `${projectId}-1`,
      project: projectId,
      title: "Power board",
      state: "idle",
    };
    return run({
      listThreads({ before }) {
        return before
          ? { threads: [{ ...thread, id: `${projectId}-2` }], next: null }
          : { threads: [thread], next: "older" };
      },
      status(id) {
        assert.ok(id.startsWith(projectId));
        return { ...thread, id };
      },
      watchViewer(id, kind, emit) {
        emit(
          kind === "3d"
            ? { mesh: Uint8Array.of(64, 0, 0, 0, 100, 0, 0, 99, 100, 50), n: 1 }
            : drawing(projectId),
        );
      },
      readThread(id) {
        const x = Array.from({ length: 120 }, (_, i) => i / 120),
          y = x.map((v) => 3.3 * (1 - Math.exp(-10 * v) * Math.cos(24 * v)));
        return {
          thread: { ...thread, id },
          entries: [
            { kind: "assistant", text: JSON.stringify({ run: { waves: { "V(out)": { x, y } } } }) },
          ],
        };
      },
      info() {
        return { version: "0.17.3", features: ["viewer.diff", "accounts.page"] };
      },
      accounts() {
        return [
          {
            provider: "codex",
            title: "Codex",
            accounts: [{ id: "acc-1", provider: "codex", label: "Primary", state: "ok", active: true }],
          },
        ];
      },
      approvalCards() {
        return [];
      },
      diff(id) {
        assert.ok(id.startsWith(projectId));
        return {
          thread: id,
          diff: [
            "diff --git a/board.kicad_sch b/board.kicad_sch",
            "--- a/board.kicad_sch",
            "+++ b/board.kicad_sch",
            "@@ -10,2 +10,2 @@",
            '-(property "Value" "100nF")',
            '+(property "Value" "150nF <img src=x onerror=alert(1)>")',
          ].join("\n"),
          bytes: 196,
          truncated: false,
        };
      },
      gitStatus(id) {
        assert.ok(id.startsWith(projectId));
        return {
          thread: id,
          repo: true,
          branch: "worktree/power-board",
          head: "abc1234",
          badges: { "board.kicad_sch": "M" },
        };
      },
    });
  },
);
const manifest = JSON.parse(await readFile("openclaw.plugin.json"));
const source = await readFile(manifest.controlUi.entry, "utf8");
const browser = await chromium.launch({ executablePath: process.env.CAD_CHROMIUM });
try {
  const page = await browser.newPage({ viewport: { width: 1030, height: 675 } });
  const errors = [];
  page.setDefaultTimeout(6000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/*", (r) => {
    errors.push(r.request().url());
    return r.abort();
  });
  await page.exposeFunction("rpc", async (method, params) => {
    let response;
    await methods.get(method)({
      params,
      respond(ok, result) {
        if (ok) response = result;
      },
    });
    assert.ok(response);
    return response;
  });
  await page.setContent(`<style>
  body{margin:0;padding:14px;display:grid;grid-template-columns:1fr 1fr;gap:14px;background:#dce3eb}
  article{min-width:0;--bg:#eef2f7;--panel:white;--text:#162537;--muted:#4f6479;--border:#c3cedc;--accent:#047669}
  #b{color-scheme:dark;--bg:#111a26;--panel:#1e2938;--text:#e7efff;--muted:#b4c2d7;--border:#44576e;--accent:#64d7bf}
  #workspace{grid-column:1 / -1;height:620px;color-scheme:dark;--bg:#111a26;--panel:#1e2938;--text:#e7efff;--muted:#b4c2d7;--border:#44576e;--accent:#64d7bf}
  </style><article id="a"></article><article id="b"></article><article id="workspace" hidden></article>`);
  const navRegistration = await page.evaluate(async (source) => {
    const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
    const plugin = (await import(url)).default;
    URL.revokeObjectURL(url);
    let pageDef, navDef, panel, inline;
    window.end = plugin.activate({
      ui: {
        registerPage(value) {
          pageDef = value;
          return () => {};
        },
        registerNavigation(value) {
          navDef = value;
          return () => {};
        },
        registerPanel(value) {
          panel = value;
          return () => {};
        },
        registerInlineView(value) {
          inline = value;
          return () => {};
        },
      },
    });
    window.pageDef = pageDef;
    window.panes = {};
    window.openPane = (key, payload) => {
      const abort = new AbortController();
      const state = { abort, calls: [] };
      const host = {
        async request(method, params) {
          state.calls.push([method, params]);
          const result = await window.rpc(method, params);
          if (state.hold === method) {
            state.hold = null;
            await new Promise((resolve) => (state.release = resolve));
          }
          return result;
        },
      };
      state.ctx = {
        host,
        props: {
          sessionKey: `agent:demo:${key}`,
          agentId: "demo",
          ...(payload ? { payload, toolCallId: "plot", toolName: "backplane" } : {}),
        },
        signal: abort.signal,
        presented: true,
      };
      state.handle = (payload ? inline : panel).mount(document.getElementById(key), state.ctx);
      window.panes[key] = state;
    };
    window.openWorkspace = (props = {}) => {
      const abort = new AbortController();
      const host = { request: (method, params) => window.rpc(method, params) };
      const el = document.getElementById("workspace");
      el.hidden = false;
      const ctx = { host, props, signal: abort.signal, presented: true };
      const handle = pageDef.mount(el, ctx);
      window.workspaceState = { abort, ctx, handle };
    };
    openPane("a");
    openPane("b");
    return { pageId: pageDef?.id, nav: navDef };
  }, source);
  assert.equal(navRegistration.pageId, "workspace");
  assert.equal(navRegistration.nav?.id, "backplane");
  assert.equal(navRegistration.nav?.label, "Backplane");
  assert.equal(navRegistration.nav?.page?.id, "workspace");
  assert.equal(navRegistration.nav?.icon, undefined, "navigation entry must omit icon so manifest navigationIcon SVG renders");
  const a = page.locator("#a"),
    b = page.locator("#b");
  const project = (pane) => pane.getByLabel("Project", { exact: true });
  const thread = (pane) => pane.getByLabel("Thread", { exact: true });
  const image = (pane) => pane.locator("img");
  const ready = async (pane) => {
    await image(pane).waitFor();
    await image(pane).evaluate((el) => el.decode());
    return image(pane).getAttribute("src");
  };
  const shot = async (name) => {
    if (process.env.PREVIEW_SHOTS)
      await page.screenshot({
        path: join(process.env.PREVIEW_SHOTS, name + ".png"),
        fullPage: true,
      });
  };
  await project(a).selectOption({ label: "Atlas · bench-a" });
  await project(b).selectOption({ label: "Atlas · bench-b" });
  await a.getByText("Load older threads").click();
  await thread(a).selectOption({ label: "Power board · bench-a-2 · idle" });
  await thread(b).selectOption({ label: "Power board · bench-b-1 · idle" });
  const [first, second] = await Promise.all([ready(a), ready(b)]);
  assert.notEqual(first, second);
  await b.getByText("Simulation", { exact: true }).click();
  const wave = await ready(b);
  assert.notEqual(wave, second);
  await shot("projects");
  await a.getByLabel("Layer").selectOption("12");
  assert.notEqual(await ready(a), first);
  await a.getByText("3D", { exact: true }).click();
  const mesh = await ready(a);
  await a.getByText("Rotate 30°").click();
  assert.notEqual(await ready(a), mesh);
  await page.evaluate(() => (panes.a.hold = "backplane.preview"));
  await a.getByText("Go live").click();
  await page.waitForFunction(() => !!panes.a.release);
  await project(a).selectOption("bench-b");
  assert.equal(await image(a).getAttribute("src"), null);
  await thread(a).selectOption("bench-b-1");
  assert.equal(await ready(a), second);
  await page.evaluate(() => panes.a.release());
  assert.equal(await ready(a), second);
  assert.equal(await ready(b), wave);
  assert.equal(await a.getByText("Go live").getAttribute("aria-pressed"), "false");
  await a.getByText("Schematic").click();
  assert.notEqual(await ready(a), second);
  await page.evaluate(() => {
    const { ctx, handle } = panes.a;
    handle.update({ ...ctx, props: { ...ctx.props, sessionKey: "other" } });
  });
  assert.equal(await project(a).inputValue(), "");
  assert.equal(await image(a).getAttribute("src"), null);
  await page.evaluate(() => {
    panes.a.abort.abort();
    document.getElementById("a").hidden = true;
    document.body.style.gridTemplateColumns = "1fr";
  });
  assert.equal(await a.locator("div").count(), 0);
  await page.setViewportSize({ width: 320, height: 660 });
  assert.equal(await page.evaluate(() => document.body.scrollWidth), 320);
  await shot("compact");
  await page.evaluate(() => {
    panes.b.handle.update({ ...panes.b.ctx, presented: false });
  });
  assert.equal(await image(b).getAttribute("src"), null);
  await page.evaluate(() => {
    panes.b.handle.dispose();
    openPane("b", { projectId: "bench-b", threadId: "bench-b-1", kind: "board", layer: 12 });
  });
  await b.getByText("Refresh", { exact: true }).click();
  await ready(b);
  assert.equal(await b.getByLabel("Layer").inputValue(), "12");
  await page.evaluate(() => {
    panes.b.abort.abort();
    document.getElementById("b").hidden = true;
  });
  assert.equal(await b.locator("div").count(), 0);
  // Verify standalone Control UI sidebar page mounts without sessionKey, shows workspace metadata and safe Diff view.
  await page.setViewportSize({ width: 1030, height: 675 });
  await page.evaluate(() => window.openWorkspace({}));
  const ws = page.locator("#workspace");
  await project(ws).selectOption("bench-a");
  await ws.getByText("Hub 0.17.3").waitFor();
  assert.equal(await ws.getByText("Read-only").count(), 1);
  await thread(ws).selectOption("bench-a-1");
  await ready(ws);
  await ws.getByText("Branch worktree/power-board").waitFor();
  await shot("workspace-page");
  await ws.getByText("Diff", { exact: true }).click();
  await ws.getByText("M board.kicad_sch").waitFor();
  await ws.getByText('+(property "Value" "150nF <img src=x onerror=alert(1)>")').waitFor();
  assert.equal(await ws.locator("pre img").count(), 0);
  await shot("workspace-diff");
  await page.evaluate(() => {
    window.workspaceState.abort.abort();
    end();
  });
  assert.equal(await ws.locator("div").count(), 0);
  assert.deepEqual(errors, []);
  console.log(
    "PASS: two concurrent sessions, same names, thread pagination, five views + diff, sidebar page without sessionKey, rotate/layers, stale live frame, session reset, compact layout, inline payload, abort, no network",
  );
} finally {
  await browser.close();
}
