// Kevin (Muse) #69 inspector DOM wiring + tap-to-select — local,
// 2026-12-29. Signal-gated by the caller (section-studio-host mounts
// this only after the section-config signal answers strict true and
// a verified head is open); switch stays OFF, nothing here fetches.
//
// Tap-to-select without relaxing the preview sandbox: the #preview
// iframe keeps sandbox="" and no script runs inside it. In select
// mode a PARENT-DOM overlay of labelled bands (manifest order, one
// band per section, >=44px) sits over the viewport; the user taps a
// labelled band, so selection never pretends to pixel hit-test the
// rendered page. Exact rendered geometry would need a renderer
// bridge; bands are the honest order-based selector until then.
//
// Honesty: the manifest declares no inspector fields, so nodes carry
// no editableFields and the payload says controls aren't available
// here — no fake inputs, no "Saved". The one real action offered is
// focusing the existing heading control in the section panel.
// Selection itself goes through the host's guarded select path
// (typed/previewing work blocks a switch until explicitly resolved).
import { createInspectorModel } from "./section-inspector.mjs";

const esc = (s) =>
  String(s ?? "").replace(
    /[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c],
  );

export function inspectorNodesFromSections(sections) {
  if (!Array.isArray(sections)) return null;
  const ids = sections.map((s) => s?.id);
  if (ids.some((id) => typeof id !== "string" || !id) || new Set(ids).size !== ids.length)
    return null; // unaddressable manifest: caller shows unsupported
  return sections.map((s) => ({
    id: s.id,
    type: "section",
    label:
      typeof s.label === "string" && s.label
        ? s.label
        : typeof s.kind === "string" && s.kind
          ? `${s.kind[0].toUpperCase()}${s.kind.slice(1)}`
          : s.id,
    // editableFields deliberately undeclared: the section contract
    // exposes heading editing in the panel below, not inspector
    // fields. Declaring catalog fields here would fake controls.
  }));
}

// Pure payload render: desktop inspector and mobile sheet share this
// exact HTML (sheet is not a reduced editor). Exported for tests.
export function renderInspectorPayload(inspector, { pending = null, headingEdit = false } = {}) {
  if (!inspector) return "";
  const crumbs = inspector.breadcrumb?.length
    ? `<nav aria-label="Breadcrumb">${inspector.breadcrumb
        .map((b) => `<span>${esc(b.title)}</span>`)
        .join(
          " &rsaquo; ",
        )} &rsaquo; <span aria-current="true">${esc(inspector.title)}</span></nav>`
    : "";
  const pendingHtml = pending
    ? `<p class="inspector-pending" role="alert">${esc(pending.announcement)}</p>` +
      `<div class="inspector-actions">` +
      `<button type="button" data-inspector-action="keep-editing">Keep editing</button>` +
      `<button type="button" data-inspector-action="discard-and-select">Discard and switch section</button>` +
      `</div>`
    : "";
  return (
    `<div class="inspector-payload" data-inspector-node="${esc(inspector.nodeId)}" data-inspector-status="${esc(inspector.status)}">` +
    crumbs +
    `<h4 tabindex="-1" data-inspector-heading>${esc(inspector.title)} section</h4>` +
    (inspector.message ? `<p class="inspector-note">${esc(inspector.message)}</p>` : "") +
    (headingEdit
      ? `<p class="inspector-note">You can edit this section's heading in the section controls below. Selecting a section doesn't save anything.</p>` +
        `<div class="inspector-actions"><button type="button" data-inspector-action="edit-heading">Edit heading</button></div>`
      : `<p class="inspector-note">Selecting a section doesn't save anything.</p>`) +
    pendingHtml +
    `<div class="inspector-actions"><button type="button" data-inspector-action="close">Close inspector</button></div>` +
    `</div>`
  );
}

export function createInspectorDom({
  document: doc,
  onSelect,
  onResolve,
  onEditHeading,
  onAnnouncement,
  onFocusReturnFallback,
  onSelectModeChange,
  getViewportWidth,
} = {}) {
  if (!doc || typeof onSelect !== "function")
    throw new TypeError("inspector-dom: pass { document, onSelect }");
  const model = createInspectorModel({ nodes: [] });
  const overlayEl = doc.createElement("div");
  overlayEl.id = "inspectorTapOverlay";
  overlayEl.className = "inspector-tap-overlay";
  overlayEl.hidden = true;
  const inspectorEl = doc.createElement("div");
  inspectorEl.id = "sectionInspector";
  inspectorEl.className = "section-inspector";
  inspectorEl.hidden = true;

  let nodes = [];
  let unsupported = true;
  let headingEdit = false;
  let selectMode = false;
  let open = false;
  let pending = null; // { pendingId, announcement }
  let disposed = false;

  const width = () => {
    try {
      const w =
        typeof getViewportWidth === "function" ? getViewportWidth() : doc.defaultView?.innerWidth;
      return Number.isFinite(w) ? w : 1280;
    } catch {
      return 1280;
    }
  };

  function render() {
    if (disposed) return;
    const showOverlay = selectMode && !unsupported && nodes.length > 0;
    overlayEl.hidden = !showOverlay;
    if (showOverlay) {
      const items = model.listItems();
      overlayEl.innerHTML =
        `<p class="inspector-overlay-note">Tap a labelled section to edit it. Bands follow the order of sections on the page.</p>` +
        `<div role="listbox" aria-label="Sections on this page">` +
        items
          .map(
            (i) =>
              `<button type="button" role="option" data-inspector-band="${esc(i.id)}" aria-selected="${i.selected}" aria-label="Edit ${esc(i.title)} section" tabindex="${i.tabIndex}" style="min-height:44px" class="inspector-band${i.selected ? " is-selected" : ""}">${esc(i.title)} section</button>`,
          )
          .join("") +
        `</div>`;
    } else {
      overlayEl.innerHTML = "";
    }
    const pres = model.presentation(width());
    inspectorEl.dataset.surface = pres.surface;
    inspectorEl.className = `section-inspector is-${pres.surface}`;
    const showInspector = open && !!pres.inspector;
    inspectorEl.hidden = !showInspector;
    inspectorEl.innerHTML = showInspector
      ? renderInspectorPayload(pres.inspector, { pending, headingEdit })
      : "";
  }

  function focusBand(id) {
    const el = overlayEl.querySelector?.(
      `[data-inspector-band="${String(id).replace(/["\\]/g, "\\$&")}"]`,
    );
    el?.focus?.();
    return !!el;
  }

  function applyFocusReturn(descriptor) {
    if (descriptor?.targetId) {
      const target = doc.getElementById?.(descriptor.targetId);
      if (target && !target.disabled && !target.hidden) {
        target.focus?.();
        return true;
      }
    }
    // Never invent a target: host fallback (the select-mode toggle),
    // else leave focus where it is rather than guessing.
    try {
      return onFocusReturnFallback?.() === true;
    } catch {
      return false;
    }
  }

  function select(id, origin = "pointer", returnFocusId) {
    if (disposed || unsupported) return { rejected: true, reason: "unsupported" };
    const result = onSelect(id, origin) ?? { rejected: true, reason: "no-result" };
    if (result.requiresResolve) {
      pending = {
        pendingId: result.pendingId ?? id,
        announcement:
          result.announcement ?? "Finish or discard your current change before switching sections.",
      };
      open = true;
      onAnnouncement?.(pending.announcement);
      render();
      return result;
    }
    if (result.rejected) {
      onAnnouncement?.("That section can't be selected right now. Nothing was changed.");
      render();
      return result;
    }
    pending = null;
    const opts = { origin };
    if (returnFocusId !== undefined) opts.returnFocusId = returnFocusId;
    model.select(id, opts);
    open = true;
    const title = nodes.find((n) => n.id === id)?.label ?? id;
    onAnnouncement?.(result.announcement ?? `${title} section selected.`);
    render();
    return result;
  }

  function close(reason = "close") {
    const result = model.close(reason);
    open = false;
    pending = null;
    render();
    if (result.closed) applyFocusReturn(result.focusReturn);
    return result;
  }

  function onOverlayClick(e) {
    const id = e.target?.closest?.("[data-inspector-band]")?.dataset?.inspectorBand;
    if (id) select(id, "pointer"); // return target stays the toggle, never the hiding overlay
  }
  function onInspectorClick(e) {
    const action = e.target?.closest?.("[data-inspector-action]")?.dataset?.inspectorAction;
    if (!action) return;
    if (action === "close") close("close");
    else if (action === "edit-heading") onEditHeading?.();
    else if (action === "keep-editing" || action === "discard-and-select") {
      const result = onResolve?.(action) ?? { rejected: true };
      pending = null;
      if (action === "discard-and-select" && !result.rejected && result.selectedId)
        model.select(result.selectedId, { origin: "pointer" });
      if (result.announcement) onAnnouncement?.(result.announcement);
      render();
    }
  }
  function onKey(e) {
    if (disposed || unsupported) return;
    const bandId = e.target?.closest?.("[data-inspector-band]")?.dataset?.inspectorBand;
    if (!bandId && !e.target?.closest?.("[data-inspector-node]")) return;
    if (e.key === "Tab") return; // never trapped
    const result = model.handleKey(e.key, bandId ? { currentFocusId: bandId } : {});
    if (!result.handled) return;
    e.preventDefault?.();
    if (result.action === "close") {
      selectMode = false;
      onSelectModeChange?.(false); // keep host toggle/mode in sync
      open = false;
      pending = null;
      render();
      applyFocusReturn(result.focusReturn);
      return;
    }
    if (result.action === "activate") {
      // Model already selected; route through host guard instead:
      // re-select via host, reverting model if the host blocks.
      const id = result.selectedId;
      const hostResult = onSelect(id, "keyboard") ?? { rejected: true };
      if (hostResult.requiresResolve || hostResult.rejected) {
        pending = hostResult.requiresResolve
          ? {
              pendingId: hostResult.pendingId ?? id,
              announcement:
                hostResult.announcement ??
                "Finish or discard your current change before switching sections.",
            }
          : pending;
        // Revert model selection to the host's current section.
        if (hostResult.selectedId) model.select(hostResult.selectedId, { origin: "keyboard" });
        open = true;
        onAnnouncement?.(
          pending?.announcement ?? "That section can't be selected right now. Nothing was changed.",
        );
      } else {
        pending = null;
        open = true;
        const title = nodes.find((n) => n.id === id)?.label ?? id;
        onAnnouncement?.(hostResult.announcement ?? `${title} section selected.`);
      }
      render();
      focusBand(model.getState().focusId);
      return;
    }
    render();
    if (result.focusId) focusBand(result.focusId);
  }

  overlayEl.addEventListener?.("click", onOverlayClick);
  overlayEl.addEventListener?.("keydown", onKey);
  inspectorEl.addEventListener?.("click", onInspectorClick);
  inspectorEl.addEventListener?.("keydown", onKey);
  const onResize = () => render();
  doc.defaultView?.addEventListener?.("resize", onResize);

  return {
    overlayEl,
    inspectorEl,
    model,
    get selectMode() {
      return selectMode;
    },
    get open() {
      return open;
    },
    get pending() {
      return pending;
    },
    // Host sync after load/apply/undo/external head move. Selection
    // follows the session; a removed selection closes honestly.
    sync({ sections, selectedId, unsupported: isUnsupported, headingEdit: canEditHeading } = {}) {
      if (disposed) return;
      const next = isUnsupported ? null : inspectorNodesFromSections(sections ?? []);
      unsupported = next === null || next.length === 0;
      headingEdit = !unsupported && canEditHeading === true;
      nodes = unsupported ? [] : next;
      const { cleared } = model.setNodes(nodes);
      if (cleared) {
        open = false;
        pending = null;
        onAnnouncement?.("That section is no longer available. Nothing was changed.");
      }
      if (!unsupported && selectedId && nodes.some((n) => n.id === selectedId)) {
        if (model.getState().selectedId !== selectedId)
          model.select(selectedId, { origin: "programmatic" });
      }
      if (unsupported) {
        selectMode = false;
        open = false;
        pending = null;
      }
      render();
    },
    setSelectMode(on, { returnFocusId } = {}) {
      if (disposed) return { rejected: true, reason: "disposed" };
      if (on && unsupported) return { rejected: true, reason: "unsupported", mode: "preview" };
      selectMode = on === true;
      if (selectMode && returnFocusId) {
        const current = model.getState().selectedId ?? nodes[0]?.id;
        if (current) model.select(current, { origin: "programmatic", returnFocusId });
      }
      if (!selectMode) {
        // Leaving select mode closes the inspector and returns focus.
        const result = model.close("select-mode-off");
        open = false;
        pending = null;
        render();
        if (result.closed) applyFocusReturn(result.focusReturn);
      } else {
        render();
        const focusId = model.getState().focusId ?? nodes[0]?.id;
        if (focusId) focusBand(focusId);
      }
      return { mode: selectMode ? "select" : "preview" };
    },
    select,
    close,
    refreshPresentation: render,
    payloadHtml: () =>
      renderInspectorPayload(model.presentation(width()).inspector, { pending, headingEdit }),
    dispose() {
      if (disposed) return;
      disposed = true;
      overlayEl.removeEventListener?.("click", onOverlayClick);
      overlayEl.removeEventListener?.("keydown", onKey);
      inspectorEl.removeEventListener?.("click", onInspectorClick);
      inspectorEl.removeEventListener?.("keydown", onKey);
      doc.defaultView?.removeEventListener?.("resize", onResize);
      overlayEl.remove?.();
      inspectorEl.remove?.();
    },
  };
}
