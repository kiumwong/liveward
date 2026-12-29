// V8-compatible restore confirmation controls; shared mount supplies existing
// styles, safe preview renderer, and the project-bound flow. No network here.
export function createProjectRestorePanel({
  document: doc,
  flow,
  renderPreview,
  clearPreview,
  onRestored,
  onStateChange,
}) {
  const root = doc.createElement("section");
  root.className = "workspace-restore-panel card";
  root.hidden = true;
  const heading = doc.createElement("h2");
  heading.textContent = "Restore saved version";
  heading.tabIndex = -1;
  const note = doc.createElement("p");
  note.setAttribute("role", "status");
  note.setAttribute("aria-live", "polite");
  const actions = doc.createElement("div");
  actions.className = "workspace-restore-actions";
  const makeButton = (text) => {
    const node = doc.createElement("button");
    node.type = "button";
    node.textContent = text;
    node.hidden = true;
    actions.appendChild(node);
    return node;
  };
  const confirm = makeButton("Restore as new draft");
  confirm.className = "primary";
  const cancel = makeButton("Cancel");
  const check = makeButton("Check restore status");
  root.append(heading, note, actions);
  let alive = true;
  let serial = 0;
  let returnFocus = null;
  let resultDelivered = false;

  function display(state) {
    if (!alive) return;
    note.textContent =
      state.message ??
      {
        loading: "Opening the saved version…",
        applying: "Restoring the saved version…",
        checking: "Checking restore status…",
      }[state.phase] ??
      "";
    const busy = ["loading", "applying", "checking"].includes(state.phase);
    root.setAttribute("aria-busy", String(busy));
    confirm.hidden = state.phase !== "preview";
    cancel.hidden = !["preview", "loading", "blocked", "restored"].includes(state.phase);
    check.hidden = state.phase !== "unknown";
    onStateChange?.(state);
  }

  function close(restoreFocus = true) {
    const state = flow.cancel();
    display(state);
    if (state.phase !== "idle") return;
    serial++;
    clearPreview?.();
    root.hidden = true;
    if (restoreFocus) returnFocus?.focus?.();
    returnFocus = null;
  }
  cancel.onclick = () => close();

  async function action(run) {
    const token = ++serial;
    const work = run();
    display(flow.getState());
    const result = await work;
    if (!alive || token !== serial) return;
    display(result);
    if (result.phase === "unknown") check.focus();
    if (result.phase === "restored" && !resultDelivered) {
      resultDelivered = true;
      try {
        await onRestored(result);
      } catch {
        if (alive && token === serial)
          note.textContent = "Version saved. Reopen the website to view it.";
      }
    }
  }
  confirm.onclick = () => {
    if (flow.getState().phase === "preview" && !confirm.hidden) void action(flow.confirm);
  };
  check.onclick = () => {
    if (flow.getState().phase === "unknown") void action(flow.checkStatus);
  };

  async function open(sourceRevisionId, trigger = null) {
    if (!alive) return;
    // Never supersede an in-flight or unconfirmed write with another selection.
    if (["applying", "checking", "unknown", "detached"].includes(flow.getState().phase)) return;
    resultDelivered = false;
    const token = ++serial;
    clearPreview?.();
    returnFocus = trigger;
    root.hidden = false;
    const work = flow.select(sourceRevisionId);
    display(flow.getState());
    heading.focus();
    const result = await work;
    if (!alive || token !== serial) return;
    if (result.phase === "preview") {
      try {
        // Do not offer confirmation until Studio's existing isolated preview succeeds.
        if (
          (await renderPreview(result.revision, { isCurrent: () => alive && token === serial })) !==
          true
        )
          throw Error("Preview unavailable");
      } catch {
        if (alive && token === serial) {
          flow.cancel();
          clearPreview?.();
          note.textContent = "Couldn't display this saved version. Your draft is unchanged.";
          confirm.hidden = true;
          cancel.hidden = false;
          check.hidden = true;
          root.setAttribute("aria-busy", "false");
          cancel.focus();
        }
        return;
      }
    }
    if (!alive || token !== serial) return;
    display(result);
    if (!cancel.hidden) cancel.focus();
  }

  function dispose() {
    alive = false;
    serial++;
    flow.cancel();
    clearPreview?.();
    root.remove();
  }

  return Object.freeze({ element: root, open, dismiss: () => close(false), dispose });
}
