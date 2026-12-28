function mount(container, context) {
  let current = context,
    timer,
    generation = 0,
    angle = 30;
  const root = document.createElement("section");
  root.style.cssText = "display:grid;gap:12px;padding:12px;min-width:0";
  const thread = document.createElement("input");
  thread.placeholder = "Backplane thread ID";
  thread.setAttribute("aria-label", thread.placeholder);
  thread.value = current.props.payload?.threadId ?? "";
  const tools = document.createElement("div");
  tools.style.cssText = "display:flex;gap:8px;flex-wrap:wrap";
  function add(tag, label) {
    const node = document.createElement(tag);
    node.setAttribute("aria-label", label);
    tools.append(node);
    return node;
  }
  const kind = add("select", "View");
  for (const [value, label] of Object.entries({
    board: "PCB",
    schematic: "Schematic",
    "3d": "3D mesh",
    simulation: "Simulation",
  }))
    kind.add(new Option(label, value));
  kind.value = current.props.payload?.kind ?? "board";
  const layer = add("select", "Layer");
  layer.add(new Option("Composite", ""));
  const rotate = add("button", "Rotate mesh");
  rotate.textContent = "Rotate 30°";
  const refresh = add("button", "Refresh");
  refresh.textContent = "Refresh";
  const live = add("button", "Live updates");
  live.textContent = "Go live";
  live.ariaPressed = "false";
  const status = document.createElement("output");
  status.setAttribute("aria-live", "polite");
  const image = document.createElement("img");
  image.style.cssText = "width:100%;border-radius:8px";
  image.hidden = true;
  root.append(thread, tools, status, image);
  container.append(root);
  function stop() {
    generation++;
    clearTimeout(timer);
    live.ariaPressed = "false";
    live.textContent = "Go live";
  }
  function reset() {
    stop();
    image.hidden = true;
    image.removeAttribute("src");
    status.textContent = "";
    layer.hidden = !["board", "schematic"].includes(kind.value);
    rotate.hidden = kind.value !== "3d";
    layer.length = 1;
    layer.value = "";
    angle = 30;
  }
  async function load() {
    clearTimeout(timer);
    const threadId = thread.value.trim();
    if (!threadId) {
      reset();
      status.textContent = "Enter the thread ID returned by Backplane.";
      return;
    }
    const seq = ++generation;
    status.textContent = "Loading…";
    try {
      const reply = await current.host.request("backplane.preview", {
        threadId,
        kind: kind.value,
        angle,
        ...(layer.value ? { layer: Number(layer.value) } : {}),
      });
      if (seq !== generation || current.signal.aborted) return;
      if (reply.layers) {
        const before = layer.value;
        layer.length = 1;
        for (const id of reply.layers) layer.add(new Option(`Layer ${id}`, String(id)));
        layer.value = before;
      }
      image.alt = reply.label;
      image.src = "data:image/png;base64," + reply.image;
      image.hidden = false;
      status.textContent = `${reply.state} · ${reply.label} · ${new Date().toLocaleTimeString()}`;
      if (live.ariaPressed === "true") timer = setTimeout(load, 5000);
    } catch {
      if (seq !== generation) return;
      reset();
      status.textContent =
        "Preview unavailable. Check pairing, thread, plot or simulation report, then refresh.";
    }
  }
  thread.oninput = reset;
  kind.onchange = () => {
    reset();
    load();
  };
  rotate.onclick = () => {
    angle = (angle + 30) % 360;
    load();
  };
  refresh.onclick = layer.onchange = load;
  live.onclick = () => {
    if (live.ariaPressed === "true") {
      stop();
      status.textContent = "Paused";
      return;
    }
    live.ariaPressed = "true";
    live.textContent = "Pause";
    load();
  };
  reset();
  return {
    update(next) {
      if (
        next.props.sessionKey !== current.props.sessionKey ||
        next.props.payload?.threadId !== current.props.payload?.threadId ||
        !next.presented
      ) {
        reset();
        thread.value = next.props.payload?.threadId ?? "";
      }
      current = next;
    },
    dispose() {
      stop();
      root.remove();
    },
  };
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
