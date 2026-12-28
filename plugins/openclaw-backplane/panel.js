const views = { board: "PCB", schematic: "Schematic", "3d": "3D", simulation: "Simulation" };
const styles = `
:host { display:block; min-width:0; container-type:inline-size; color:var(--text,CanvasText); font: 14px/1.45 var(--font-sans,system-ui,sans-serif) }
* { box-sizing:border-box; min-width:0 }
[hidden] { display:none !important }
section { --line:var(--border,ButtonBorder); --paper:var(--panel,Canvas); --ink:var(--accent,Highlight); display:grid; gap:14px; padding:14px; background:var(--paper); border:1px solid var(--line); border-radius:16px; overflow-wrap:anywhere }
header,.row,nav { display:flex; align-items:center; flex-wrap:wrap; gap:8px }
header { font-weight:650; font-size:16px }
header span { margin-left:auto; color:var(--muted,inherit); font-size:12px; font-weight:500 }
.choices { display:grid; grid-template-columns:2fr 3fr; gap:10px }
label { display:grid; gap:5px; font-weight:600; font-size:13px }
button,select { border:1px solid var(--line); background:var(--paper); color:inherit; border-radius:9px; font:500 14px/1.25 var(--font-sans,system-ui,sans-serif); min-height:38px; padding:8px 10px; cursor:pointer }
select { width:100%; text-overflow:ellipsis }
button:hover:not(:disabled),select:hover:not(:disabled) { border-color:var(--ink) }
:focus-visible { outline:2px solid var(--ink); outline-offset:2px }
button:disabled,select:disabled { cursor:default; color:var(--muted,GrayText) }
nav { display:grid; grid-template-columns:auto 1fr auto 1fr; background:var(--bg,ButtonFace); padding:4px; gap:4px; border-radius:12px }
nav button { background:none; border-color:transparent; font-weight:600 }
button[aria-pressed=true] { background:color-mix(in srgb,var(--ink) 12%,var(--paper)); border-color:var(--ink) }
.row > * { flex:1 1 auto }
.row select { width:auto }
figure { display:grid; margin:0; place-items:center; overflow:hidden; border:1px solid var(--line); border-radius:12px; background:var(--bg,Canvas); min-height:10em }
figure:has(img:not([hidden])) { background:#101921 }
img { display:block; width:100%; height:auto }
output { display:block; color:var(--muted,inherit); font-size:13px; font-variant-numeric:tabular-nums }
figure output { padding:24px; text-align:center; max-width:35ch; font-size:14px }
@container (max-width:460px) { .choices { grid-template-columns:1fr } section { padding:10px; gap:10px } }
@container (max-width:365px) { nav { grid-template-columns:1fr 1fr } .row > * { flex:1 1 40% } .row select { flex-basis:100% } }
`;

function mount(container, context) {
  const root = document.createElement("div");
  const ui = root.attachShadow({ mode: "open" });
  // Only static markup here. Project names, thread titles and results are untrusted.
  ui.innerHTML = `<style>${styles}</style>
    <section aria-label="Backplane preview">
      <header>Backplane <span>Read-only preview</span></header>
      <div class="choices">
        <label>Project<select aria-label="Project"></select></label>
        <label>Thread<select aria-label="Thread"></select></label>
      </div>
      <button id="more" hidden>Load older threads</button>
      <nav aria-label="View"></nav>
      <figure><output></output><img hidden></figure>
      <div class="row">
        <select aria-label="Layer"><option value="">Composite</option></select>
        <button id="rotate" hidden>Rotate 30°</button>
        <button id="refresh">Refresh</button>
        <button id="live" aria-pressed="false">Go live</button>
      </div>
      <output id="status" hidden></output>
    </section>`;
  container.append(root);
  const [project, thread, layer] = ui.querySelectorAll("select");
  const nav = ui.querySelector("nav");
  const image = ui.querySelector("img");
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
  function showHint(text) {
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
    signalName = undefined;
    layer.length = 1;
    layer.value = "";
    layer.hidden = kind !== "board" && kind !== "schematic";
    layer.disabled = true;
    rotate.hidden = kind !== "3d";
    live.disabled = rotate.disabled = !thread.value;
    for (const button of nav.children) {
      button.ariaPressed = String(button.value === kind);
      button.disabled = !thread.value;
    }
  }
  for (const [value, name] of Object.entries(views)) {
    const button = document.createElement("button");
    button.textContent = name;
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
        reset(payload.kind);
        angle = payload.angle ?? 30;
        signalName = payload.signalName;
        if (payload.layer != null)
          layer.add(new Option(`Layer ${payload.layer}`, String(payload.layer), true, true));
        showHint("Refresh to see the latest result, not the original snapshot.");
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
    if (layer.value) params.layer = Number(layer.value);
    if (kind === "simulation" && signalName) params.signalName = signalName;
    if (image.hidden) showHint(`Loading ${views[kind]}…`);
    try {
      const reply = await current.host.request("backplane.preview", params);
      if (!active(seq)) return;
      if (reply.projectId !== projectId || reply.threadId !== threadId || reply.kind !== kind)
        throw Error("Unexpected preview");
      if (reply.layers) {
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
        kind === "simulation"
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
