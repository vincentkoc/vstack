/* Viewer chrome and rail icons adapted from BackplaneWorks/Backplane v0.17.3:
 * assets/web/style.css, web/src/{shell.css,rail.ts,viewers/responsive.css}.
 * MIT License
 *
 * Copyright (c) 2026 i2cjak
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
const views = {
  board: "PCB",
  schematic: "Schematic",
  "3d": "3D",
  simulation: "Simulation",
  original: "Originals",
};
const icons = {
  original: "M3 4h18v16H3z M3 16l5-5 4 4 3-3 6 6 M16 8h1v1h-1z",
  board:
    "M3 3h18v18H3z M9 3v6h6 M9 21v-6 M15 9a2 2 0 1 0 0-4 2 2 0 0 0 0 4z M9 15a2 2 0 1 0 0-4 2 2 0 0 0 0 4z",
  schematic: "M6 6h12v12H6z M9 2v4 M15 2v4 M9 18v4 M15 18v4 M2 9h4 M2 15h4 M18 9h4 M18 15h4",
  "3d": "M21 16V8l-9-5-9 5v8l9 5 9-5z M3.3 7L12 12l8.7-5 M12 22V12",
  simulation: "M12 14l4-4 M3.3 19a10 10 0 1 1 17.4 0",
};
const styles = `
:host { display:block; min-width:0; container-type:inline-size; font:13px/1.5 system-ui,sans-serif }
* { box-sizing:border-box; min-width:0 }
[hidden] { display:none !important }
section {
  --bg:light-dark(#fafaf8,#0d0f12); --panel:light-dark(#f1f0ec,#13161b);
  --raise:light-dark(#e8e7e2,#1a1e25); --line:light-dark(#d3d1ca,#262b34);
  --rule:light-dark(#bcbab2,#353c49); --text:light-dark(#1b1d21,#d9dde4);
  --accent:light-dark(#1f6fd1,#5fb3ff); --dim:light-dark(#5b6068,#8a93a3);
  display:flex; background:var(--panel); color:var(--text); overflow-wrap:anywhere;
}
.viewer { flex:1; display:flex; flex-direction:column }
header,footer,.choices,.actions { display:flex; align-items:center; gap:4px }
header,footer { flex-wrap:wrap; gap:6px; padding:5px 10px }
header { min-height:36px; border-bottom:1px solid var(--rule) }
footer { border-top:1px solid var(--rule) }
.choices { flex:1 1 240px }
.choices select:first-child { flex:2 }
.choices select:last-child { flex:3 }
#target { flex:1 1 180px; font-size:12px; overflow:hidden; white-space:nowrap; text-overflow:ellipsis }
.actions { flex-wrap:wrap }
button,select {
  height:24px; padding:0 8px; border:1px solid var(--line); border-radius:0;
  background:var(--bg); color:inherit; font:11px/1 system-ui,sans-serif; cursor:pointer; white-space:nowrap;
}
select { padding:0 6px; text-overflow:ellipsis; max-width:100% }
button:hover:not(:disabled),select:hover:not(:disabled) { background:var(--raise) }
button[aria-pressed=true] { border-color:var(--accent); color:var(--accent) }
:focus-visible { outline:2px solid var(--accent); outline-offset:-2px }
button:disabled,select:disabled { cursor:default; color:var(--dim) }
figure { margin:0; width:100%; overflow:auto; background:var(--bg) }
figure:has(img:not([hidden])) { aspect-ratio:var(--ratio,3/2); max-height:70dvh; background:#08090b }
img { display:block; width:100%; height:100%; object-fit:contain; cursor:zoom-in }
figure.original img { width:auto; height:auto; margin:auto; cursor:zoom-out }
figure output { display:block; max-width:320px; margin:24px auto; padding:14px 16px; text-align:center }
#status { flex:1 1 140px; color:var(--dim); font:11px/1.4 ui-monospace,monospace }
nav { display:flex; flex-direction:column; width:72px; border-left:1px solid var(--rule); background:var(--bg) }
nav button {
  display:flex; flex-direction:column; align-items:center; justify-content:center; gap:3px;
  height:48px; padding:0 2px; border:0; border-left:2px solid transparent;
  color:color-mix(in srgb,var(--text) 78%,var(--bg));
}
nav svg { width:18px; height:18px; stroke:currentColor; stroke-width:1.75; stroke-linecap:square; fill:none }
nav button[aria-pressed=true] { background:var(--raise); color:var(--text); font-weight:600 }
nav button[aria-pressed=true] svg { color:var(--accent); stroke-width:2.15 }
@container (max-width:600px) {
  section { flex-direction:column }
  header,footer { padding:4px 8px; min-height:40px }
  button,select { height:30px; font-size:12px }
  nav { flex-direction:row; width:auto; border:0; border-top:1px solid var(--rule); overflow-x:auto }
  nav button { flex:1 0 auto; height:44px; font-size:10px; border:0; border-top:2px solid transparent }
  nav svg { width:15px; height:15px }
}
`;

function mount(container, context) {
  const root = document.createElement("div");
  const ui = root.attachShadow({ mode: "open" });
  // Only static markup here. Project names, thread titles and results are untrusted.
  ui.innerHTML = `<style>${styles}</style>
    <section aria-label="Backplane read-only preview">
      <div class="viewer">
        <header>
          <div class="choices">
            <select aria-label="Project"></select>
            <select aria-label="Thread"></select>
          </div>
          <span id="target" hidden></span>
          <button id="more" hidden>Load older threads</button>
          <div class="actions">
            <select aria-label="Layer"><option value="">Composite</option></select>
            <button id="rotate" hidden>Rotate 30°</button>
            <button id="fit" aria-pressed="true" disabled>Fit</button>
            <button id="original" aria-pressed="false" title="Original size" disabled>1:1</button>
          </div>
        </header>
        <figure><output></output><img hidden></figure>
        <footer>
          <button id="refresh">Refresh</button>
          <button id="live" aria-pressed="false">Go live</button>
          <output id="status" hidden></output>
        </footer>
      </div>
      <nav aria-label="View"></nav>
    </section>`;
  container.append(root);
  const [project, thread, layer] = ui.querySelectorAll("select");
  const nav = ui.querySelector("nav");
  const target = ui.getElementById("target");
  const figure = ui.querySelector("figure");
  const image = ui.querySelector("img");
  const fit = ui.getElementById("fit");
  const original = ui.getElementById("original");
  const hint = ui.querySelector("figure output");
  const status = ui.getElementById("status");
  const more = ui.getElementById("more");
  const rotate = ui.getElementById("rotate");
  const refresh = ui.getElementById("refresh");
  const live = ui.getElementById("live");
  let current,
    generation = 0,
    timer,
    nextPage,
    kind,
    angle,
    imageIndex,
    selectedReply,
    signalName;

  function active(seq = generation) {
    return (
      seq === generation &&
      current.presented &&
      !current.signal.aborted &&
      !!current.props.sessionKey
    );
  }
  function stop() {
    generation++;
    clearTimeout(timer);
    live.ariaPressed = "false";
    live.textContent = "Go live";
  }
  // Inspect the received PNG locally. Polling the same view keeps its scroll position.
  function inspect(full) {
    figure.classList.toggle("original", full);
    fit.ariaPressed = String(!full);
    original.ariaPressed = String(full);
    figure.tabIndex = full ? 0 : -1;
    figure.scrollLeft = full ? (figure.scrollWidth - figure.clientWidth) / 2 : 0;
    figure.scrollTop = full ? (figure.scrollHeight - figure.clientHeight) / 2 : 0;
  }
  image.onload = () => {
    if (image.hidden) return;
    figure.style.setProperty("--ratio", `${image.naturalWidth}/${image.naturalHeight}`);
    fit.disabled = original.disabled = false;
  };
  fit.onclick = () => inspect(false);
  original.onclick = () => inspect(true);
  image.onclick = () => inspect(original.ariaPressed !== "true");
  function showHint(text) {
    inspect(false);
    fit.disabled = original.disabled = true;
    image.hidden = true;
    image.removeAttribute("src");
    image.alt = "";
    hint.hidden = false;
    hint.textContent = text;
    status.hidden = true;
    status.textContent = "";
  }
  function reset(view = "board") {
    stop();
    showHint("");
    kind = view;
    angle = 30;
    imageIndex = 0;
    selectedReply = undefined;
    signalName = undefined;
    layer.setAttribute("aria-label", kind === "original" ? "Reply image" : "Layer");
    layer.replaceChildren(new Option("Composite", ""));
    layer.hidden = kind !== "board" && kind !== "schematic";
    layer.disabled = true;
    rotate.hidden = kind !== "3d";
    live.disabled = kind === "original" || !thread.value;
    rotate.disabled = !thread.value;
    for (const button of nav.children) {
      button.ariaPressed = String(button.value === kind);
      button.disabled = !thread.value;
    }
  }
  for (const [value, name] of Object.entries(views)) {
    const button = document.createElement("button");
    button.innerHTML = `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${icons[value]}"/></svg>${name}`;
    button.value = value;
    button.onclick = () => {
      reset(value);
      load();
    };
    nav.append(button);
  }
  function clearThreads() {
    thread.replaceChildren(new Option("Choose a thread", ""));
    thread.disabled = true;
    nextPage = null;
    more.hidden = true;
    reset();
  }
  async function listProjects() {
    ui.querySelector(".choices").hidden = !!current.props.payload;
    target.hidden = true;
    target.textContent = target.title = "";
    project.replaceChildren(new Option("Choose a project", ""));
    project.disabled = true;
    clearThreads();
    refresh.disabled = !active();
    if (!active()) return;
    const seq = generation;
    const { payload } = current.props;
    showHint("Loading approved projects…");
    try {
      const { projects } = await current.host.request("backplane.projects", {});
      if (!active(seq)) return;
      for (const { projectId, name } of projects) {
        project.add(new Option(name === projectId ? name : `${name} · ${projectId}`, projectId));
      }
      // A historical inline view must never follow a new default project.
      if (payload) {
        project.value = payload.projectId ?? "";
        if (!project.value || !payload.threadId || !Object.hasOwn(views, payload.kind)) {
          refresh.disabled = true;
          showHint("Original target unavailable. Open the Backplane panel to choose a project.");
          return;
        }
        thread.replaceChildren(new Option(payload.title || payload.threadId, payload.threadId));
        target.textContent = `${project.selectedOptions[0].text} · ${thread.selectedOptions[0].text}`;
        target.title = `${target.textContent} · ${thread.value}`;
        target.hidden = false;
        reset(payload.kind);
        angle = payload.angle ?? 30;
        signalName = payload.signalName;
        imageIndex = payload.imageIndex ?? 0;
        if (payload.layer != null)
          layer.add(new Option(`Layer ${payload.layer}`, String(payload.layer), true, true));
        showHint(
          kind === "original"
            ? "Refresh to retrieve this exact reply image."
            : "Refresh to see the latest result, not the original snapshot.",
        );
        return;
      }
      project.disabled = false;
      if (projects.length === 1) {
        project.value = projects[0].projectId;
        await listThreads();
      } else showHint("Choose an approved project to browse its threads.");
    } catch {
      if (active(seq))
        showHint(
          "Projects unavailable. Check the approved projects and admin access, then refresh.",
        );
    }
  }
  async function listThreads(before) {
    if (!before) clearThreads();
    if (!active()) return;
    const projectId = project.value;
    if (!projectId) return showHint("Choose an approved project to browse its threads.");
    const seq = ++generation;
    more.hidden = true;
    showHint("Loading threads…");
    try {
      const page = await current.host.request("backplane.threads", {
        projectId,
        ...(before ? { before } : {}),
      });
      if (!active(seq)) return;
      if (page.projectId !== projectId) throw Error("Unexpected project");
      for (const row of page.threads) {
        thread.add(
          new Option(`${row.title || "Untitled"} · ${row.threadId} · ${row.state}`, row.threadId),
        );
      }
      nextPage = page.next;
      more.hidden = !nextPage;
      thread.disabled = thread.length === 1;
      showHint(
        thread.disabled
          ? "No threads on this page. Check the project or refresh."
          : "Choose a thread to inspect its latest PCB.",
      );
    } catch {
      if (!active(seq)) return;
      more.hidden = !before;
      showHint("Threads unavailable. Check pairing and project access, then refresh.");
    }
  }
  async function load() {
    if (!active() || !project.value || !thread.value) return;
    clearTimeout(timer);
    const seq = ++generation;
    const projectId = project.value,
      threadId = thread.value;
    const params = { projectId, threadId, kind, angle };
    if (kind === "original") {
      params.imageIndex = imageIndex;
      if (selectedReply) params.entryId = selectedReply;
      if (current.props.payload?.kind === "original")
        params.entryId = current.props.payload.entryId;
    } else {
      if (layer.value) params.layer = Number(layer.value);
      // An exported view has its own theme, independent of the surrounding chat.
      if (current.props.payload?.theme) params.theme = current.props.payload.theme;
    }
    if (kind === "simulation" && signalName) params.signalName = signalName;
    if (image.hidden) showHint(`Loading ${views[kind]}…`);
    try {
      const reply = await current.host.request("backplane.preview", params);
      if (!active(seq)) return;
      if (reply.projectId !== projectId || reply.threadId !== threadId || reply.kind !== kind)
        throw Error("Unexpected preview");
      if (kind === "original") {
        if (
          reply.imageIndex !== imageIndex ||
          (params.entryId && reply.entryId !== params.entryId) ||
          !Number.isInteger(reply.imageCount) ||
          reply.imageCount <= imageIndex ||
          reply.imageCount > 256
        )
          throw Error("Unexpected image");
        selectedReply = reply.entryId;
        layer.replaceChildren();
        for (let i = 0; i < reply.imageCount; i++)
          layer.add(new Option(`Image ${i + 1} of ${reply.imageCount}`, String(i)));
        layer.value = String(imageIndex);
        layer.hidden = reply.imageCount === 1;
        layer.disabled = false;
      } else if (reply.layers) {
        layer.length = 1;
        for (const id of reply.layers) layer.add(new Option(`Layer ${id}`, String(id)));
        layer.value = String(params.layer ?? "");
        layer.disabled = false;
      }
      image.alt = reply.label;
      image.src = "data:image/png;base64," + reply.image;
      image.hidden = false;
      hint.hidden = true;
      status.hidden = false;
      status.textContent = `${reply.state} · ${reply.label} · ${new Date().toLocaleTimeString()}`;
      if (live.ariaPressed === "true") timer = setTimeout(load, 5000);
    } catch {
      if (!active(seq)) return;
      stop();
      showHint(
        kind === "original"
          ? "No matching original PNG in the latest reply. Choose a generated view or check the thread."
          : kind === "simulation"
            ? "No reported waveform. Check the latest kicad_sim result for waves."
            : "Preview unavailable. Check the thread and drawing, or try another view.",
      );
    }
  }
  project.onchange = () => listThreads();
  more.onclick = () => listThreads(nextPage);
  thread.onchange = () => {
    reset();
    more.hidden = !!thread.value || !nextPage;
    if (thread.value) load();
    else showHint("Choose a thread to inspect its latest PCB.");
  };
  rotate.onclick = () => {
    angle = (angle + 30) % 360;
    showHint("");
    load();
  };
  layer.onchange = () => {
    if (kind === "original") imageIndex = Number(layer.value);
    showHint("");
    load();
  };
  refresh.onclick = () => (thread.value ? load() : project.value ? listThreads() : listProjects());
  live.onclick = () => {
    if (live.ariaPressed === "true") {
      stop();
      if (image.hidden) showHint("Paused. Refresh to load a preview.");
      return;
    }
    live.ariaPressed = "true";
    live.textContent = "Pause";
    load();
  };
  function dispose() {
    current.signal.removeEventListener("abort", dispose);
    stop();
    root.remove();
  }
  function update(next) {
    const changed =
      !current ||
      current.signal !== next.signal ||
      current.presented !== next.presented ||
      current.props.sessionKey !== next.props.sessionKey ||
      current.props.agentId !== next.props.agentId ||
      current.props.toolCallId !== next.props.toolCallId ||
      JSON.stringify(current.props.payload) !== JSON.stringify(next.props.payload);
    current?.signal.removeEventListener("abort", dispose);
    current = next;
    if (next.signal.aborted) return dispose();
    next.signal.addEventListener("abort", dispose, { once: true });
    if (changed) listProjects();
  }
  update(context);
  return { update, dispose };
}
export default {
  id: "openclaw-backplane",
  activate(host) {
    const panel = host.ui.registerPanel({
      id: "project",
      label: "Backplane",
      icon: "activity",
      mount,
    });
    const inline = host.ui.registerInlineView({ id: "plot", version: 1, mount });
    return () => {
      inline();
      panel();
    };
  },
};
