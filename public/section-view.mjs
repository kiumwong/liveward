// Kevin (Muse) #69 section-controls view — local, 2026-12-26.
// Mountable panel over section-api-adapter (Claude #244 ee8ba5b contract,
// Dot scoped acceptance 8109271834). Fixture/synthetic transport only:
// NOT wired into Studio, NOT pushed. Honest states only: preview is
// labelled unsaved, Applied/Undone show only from adapter receipt
// states, legacy/plain-HTML shows unsupported with no dead controls.
// Exactly one aria-live region; visible alert carries no live role.
const esc = (s) =>
  String(s ?? "").replace(
    /[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c],
  );

// Editable fields per section kind, mirroring the server contract in
// src/section.mjs (the browser cannot import src/). The server stays
// the validation authority: body is capped at 2000 chars, title and
// ctaLabel at 160, no field may be emptied (there is no delete in the
// edit contract), and ctaLabel/ctaTarget always travel as a pair
// whose target is another section's id (src/section-rules.mjs).
export const SECTION_FIELDS_BY_KIND = Object.freeze({
  header: Object.freeze(["title", "ctaLabel", "ctaTarget"]),
  hero: Object.freeze(["title", "body", "ctaLabel", "ctaTarget"]),
  services: Object.freeze(["title", "body"]),
  menu: Object.freeze(["title", "body"]),
  about: Object.freeze(["title", "body"]),
  gallery: Object.freeze(["title", "body"]),
  contact: Object.freeze(["title", "body"]),
  footer: Object.freeze(["title", "body"]),
});
export const SECTION_TEXT_FIELDS = Object.freeze(["title", "body", "ctaLabel", "ctaTarget"]);

const selectedSection = (session) =>
  session.base?.manifest?.sections?.find((s) => s.id === session.selectedId) ?? null;

// Effective field values for the selected section: a typed value wins,
// then an attempted (draftChanges) value, then the saved field. Absent
// fields read as "" so optional Description/button controls can render
// empty without claiming the field exists on the saved revision.
export function sectionFieldValues(session, typed = {}) {
  const fields = selectedSection(session)?.fields ?? {};
  const values = {};
  for (const key of SECTION_TEXT_FIELDS)
    values[key] =
      typeof typed?.[key] === "string"
        ? typed[key]
        : typeof session.draftChanges?.[key] === "string"
          ? session.draftChanges[key]
          : typeof fields[key] === "string"
            ? fields[key]
            : "";
  return values;
}

// The changes payload for Preview: only fields that differ from the
// saved revision, restricted to what this kind supports. Sending an
// untouched optional field would fail server-side (empty text, or a
// field the kind does not have), and a half-filled button must reach
// the adapter as a pair so its empty-field guard blocks it with the
// typed text kept, instead of silently dropping one half here. With
// nothing changed, re-preview the heading (the previous behaviour);
// a body-only section falls back to its first saved field.
export function buildSectionChanges(session, typed = {}) {
  const selected = selectedSection(session);
  const supported = SECTION_FIELDS_BY_KIND[selected?.kind] ?? ["title"];
  const fields = selected?.fields ?? {};
  const values = sectionFieldValues(session, typed);
  const changes = {};
  for (const key of supported)
    if (values[key] !== (typeof fields[key] === "string" ? fields[key] : ""))
      changes[key] = values[key];
  if ("ctaLabel" in changes || "ctaTarget" in changes) {
    changes.ctaLabel = values.ctaLabel;
    changes.ctaTarget = values.ctaTarget;
  }
  if (!Object.keys(changes).length) {
    const fallback = supported.find((key) => values[key]) ?? "title";
    changes[fallback] = values[fallback];
  }
  return changes;
}

const BUSY = ["applying"]; // + session write/preview in-flight below
export function sectionControlsView(session) {
  const sections = session.base?.manifest?.sections ?? [];
  const selected = sections.find((s) => s.id === session.selectedId) ?? null;
  const title = session.draftChanges?.title ?? selected?.fields?.title ?? selected?.title ?? "";
  const values = sectionFieldValues(session);
  const supported = SECTION_FIELDS_BY_KIND[selected?.kind] ?? ["title"];
  const sectionLabel = (s, i) => {
    const raw =
      typeof s.label === "string" && s.label
        ? s.label
        : typeof s.kind === "string" && s.kind
          ? `${s.kind[0].toUpperCase()}${s.kind.slice(1)}`
          : s.id;
    const dup =
      sections.filter((x) => (typeof x.label === "string" && x.label ? x.label : x.id) === raw)
        .length > 1;
    return dup ? `${raw} (${i + 1})` : raw;
  };
  const st = session.state;
  // Terminal/entry states stay editable with the selection retained
  // (Job #69 8122590522): browsing (entry), applied, undone and
  // nothing-to-undo must not lock the heading box. undo-refused and
  // outcome-unknown stay locked until reload/check resolves them.
  // Previewing locks the heading: Apply saves the previewed candidate,
  // so post-preview typing must not be silently dropped on reseed.
  const canEdit =
    !!selected &&
    [
      "browsing",
      "editing",
      "invalid",
      "conflict",
      "reviewing",
      "applied",
      "undone",
      "redone",
      "nothing-to-undo",
      "nothing-to-redo",
      "failed",
    ].includes(st);
  return {
    state: st,
    unsupported:
      st === "unsupported" ||
      (sections.length > 0 &&
        (sections.some((s) => typeof s.id !== "string" || !s.id) ||
          new Set(sections.map((s) => s.id)).size !== sections.length)),
    sections: sections.map((s, i) => ({
      id: s.id,
      label: sectionLabel(s, i),
      selected: s.id === session.selectedId,
    })),
    kind: selected?.kind ?? null,
    body: values.body,
    ctaLabel: values.ctaLabel,
    ctaTarget: values.ctaTarget,
    supportsBody: supported.includes("body"),
    supportsCta: supported.includes("ctaLabel"),
    // A saved button exists only when both halves are on the revision;
    // a half-typed pair is an attempt, not a button yet.
    hasCta:
      typeof selected?.fields?.ctaLabel === "string" &&
      typeof selected?.fields?.ctaTarget === "string",
    // Button destinations: every other section (a button never targets
    // its own section), labelled the same way as the section picker.
    ctaTargets: sections
      .map((s, i) => ({ id: s.id, label: sectionLabel(s, i) }))
      .filter((s) => s.id !== session.selectedId),
    busy: st === "applying" || !!session._writeBusy || !!session._previewInFlight,
    unsavedChanges: !!session.draftChanges && st !== "previewing",
    canReload:
      !!session.base?.revisionId &&
      session.base.revisionId !== "draft" &&
      (st === "failed" ||
        (st === "unsupported" && !!session.receipt) ||
        (["applied", "undone", "redone"].includes(st) && session.reopenVerified === false)),
    redone: st === "redone",
    // Generic chronological history: saved versions + current
    // marker only, never a provenance (undo/redo/restore) claim.
    history: Array.isArray(session.historyEntries)
      ? session.historyEntries.map((e) => ({
          revisionId: e.revisionId,
          label: "Saved version",
          date: new Date(e.createdAt).toISOString().slice(0, 10),
          isCurrent: e.isCurrent === true,
        }))
      : null,
    selectedId: session.selectedId,
    pendingAdd: session.pendingAdd ?? null,
    title,
    // Preview candidate html goes to the preview frame only, never here.
    previewUnsaved: st === "previewing",
    applied: st === "applied",
    undone: st === "undone",
    message: session.message ?? null,
    controls: {
      select: {
        disabled:
          st === "unsupported" ||
          BUSY.includes(st) ||
          !!session._writeBusy ||
          !sections.length ||
          ["previewing", "outcome-unknown", "conflict", "undo-refused", "redo-refused"].includes(
            st,
          ),
      },
      title: { disabled: !canEdit || !!session._writeBusy },
      body: { disabled: !canEdit || !!session._writeBusy },
      ctaLabel: {
        disabled: !canEdit || !!session._writeBusy || !sections.some((s) => s.id !== selected?.id),
      },
      ctaTarget: {
        disabled: !canEdit || !!session._writeBusy || !sections.some((s) => s.id !== selected?.id),
      },
      preview: { disabled: !canEdit || st === "previewing" || !!session._writeBusy },
      apply: { disabled: st !== "previewing" || !!session._writeBusy },
      cancel: {
        disabled:
          !session._previewInFlight &&
          !["previewing", "editing", "invalid", "reviewing", "failed"].includes(st),
      },
      undo: {
        disabled:
          !session.base ||
          !!session.draftChanges ||
          !!session._writeBusy ||
          !["browsing", "applied", "undone", "redone", "nothing-to-redo"].includes(st),
      },
      redo: {
        // Dirty typed work blocks Redo; no target = honest disabled.
        disabled: !(typeof session.canRedo === "function" && session.canRedo()),
      },
      history: {
        disabled:
          !session.base ||
          session.base.revisionId === "draft" ||
          !!session._writeBusy ||
          !!session._historyBusy,
      },
      reload: {
        disabled:
          !["conflict", "undo-refused", "redo-refused", "failed"].includes(st) &&
          !(st === "unsupported" && session.receipt),
      },
      resolve: { disabled: st !== "outcome-unknown" },
      add: {
        disabled:
          !session.base ||
          session.base.revisionId === "draft" ||
          !!session.draftChanges ||
          !!session._writeBusy ||
          sections.length >= 32 ||
          ![
            "browsing",
            "applied",
            "undone",
            "redone",
            "nothing-to-undo",
            "nothing-to-redo",
          ].includes(st),
      },
    },
    announcement:
      st === "applied"
        ? "Section change applied and saved."
        : st === "undone"
          ? "Last section change undone."
          : st === "redone"
            ? "Change redone. This is your saved draft — your published site is unchanged."
            : st === "previewing"
              ? "Preview ready. This preview is not saved yet."
              : st === "applying"
                ? "Applying and saving your change…"
                : (session.message ?? ""), // announced once via visually-hidden live region
  };
}

// Description (body) and button (ctaLabel/ctaTarget) controls, shown
// only for kinds whose contract carries those fields — a header has no
// description and most sections have no button, so offering the boxes
// there would be a dead control the server rejects. Optional fields
// render empty when absent; leaving both button boxes empty adds no
// button, and the hint says a saved button cannot be removed here
// because the edit contract has no delete.
function renderDescription(view, panelId) {
  if (!view.supportsBody) return "";
  const invalid = view.state === "invalid" ? ' aria-invalid="true"' : "";
  const describedBy =
    view.state === "invalid" && view.message ? ` aria-describedby="${esc(panelId)}-msg"` : "";
  return `
  <label for="${esc(panelId)}-body">Description</label>
  <textarea id="${esc(panelId)}-body" data-section-body rows="4" maxlength="2000" autocomplete="off"${invalid}${describedBy} ${view.controls.body.disabled ? "disabled" : ""}>${esc(view.body)}</textarea>`;
}
function renderCta(view, panelId) {
  if (!view.supportsCta) return "";
  const invalid = view.state === "invalid" ? ' aria-invalid="true"' : "";
  const hint = !view.ctaTargets.length
    ? "A button needs another section to link to."
    : view.hasCta
      ? "Button text and where it goes change together. A button can't be removed here yet."
      : "Optional. Fill in both to add a button to this section.";
  const opts =
    `<option value="" ${view.ctaTarget ? "" : "selected"}>Choose a section</option>` +
    view.ctaTargets
      .map(
        (s) =>
          `<option value="${esc(s.id)}" ${s.id === view.ctaTarget ? "selected" : ""}>${esc(s.label)}</option>`,
      )
      .join("");
  return `
  <fieldset class="section-cta">
  <legend>Button</legend>
  <label for="${esc(panelId)}-cta-label">Button text</label>
  <input id="${esc(panelId)}-cta-label" data-section-cta-label value="${esc(view.ctaLabel)}" maxlength="160" autocomplete="off"${invalid} aria-describedby="${esc(panelId)}-cta-hint" ${view.controls.ctaLabel.disabled ? "disabled" : ""}>
  <label for="${esc(panelId)}-cta-target">Button goes to</label>
  <select id="${esc(panelId)}-cta-target" data-section-cta-target${invalid} aria-describedby="${esc(panelId)}-cta-hint" ${view.controls.ctaTarget.disabled ? "disabled" : ""}>${opts}</select>
  <p class="section-note" id="${esc(panelId)}-cta-hint">${esc(hint)}</p>
  </fieldset>`;
}

export function renderSectionPanel(view, ids = {}) {
  const panelId = ids.panel ?? "section-panel";
  if (view.unsupported)
    return (
      `<section id="${esc(panelId)}" aria-labelledby="${esc(panelId)}-h"><h3 id="${esc(panelId)}-h" tabindex="-1" data-section-heading>Edit a section</h3>` +
      `<p>Section editing isn't available for this version of the site. It works on websites made with Create from a description, saved before any other change. Photo changes keep it; Refine, colours, HTML edits and Inspiration feature picks turn the site into a whole page, and older websites aren't section-based. You can keep editing the whole page as before.</p>` +
      (view.canReload
        ? `<button type="button" data-section-action="reload">Reload to check</button>`
        : "") +
      `<p aria-live="polite" style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap">${esc(view.announcement)}</p></section>`
    );
  const opts = view.sections
    .map(
      (s) =>
        `<option value="${esc(s.id)}" ${s.selected ? "selected" : ""}>${esc(s.label)}</option>`,
    )
    .join("");
  const btn = (action, label) =>
    `<button type="button" data-section-action="${action}" ${view.controls[action].disabled ? "disabled" : ""}>${label}</button>`;
  return `<section id="${esc(panelId)}" aria-labelledby="${esc(panelId)}-h" ${view.busy ? 'aria-busy="true"' : ""}>
  <h3 id="${esc(panelId)}-h" tabindex="-1" data-section-heading>Edit a section</h3>
  ${view.message ? `<p class="section-alert" id="${esc(panelId)}-msg">${esc(view.message)}</p>` : ""}
  ${view.busy ? `<p class="section-busy">${view.state === "applying" ? "Applying and saving…" : "Working…"}</p>` : ""}
  ${view.unsavedChanges && !view.previewUnsaved ? `<p class="section-unsaved">Unsaved changes — Preview to review them before applying.</p>` : ""}
  ${view.previewUnsaved ? `<p class="section-unsaved">Preview — not saved yet. Apply to save this change.</p>` : ""}
  <label for="${esc(panelId)}-select">Section</label>
  <select id="${esc(panelId)}-select" data-section-select ${view.controls.select.disabled ? "disabled" : ""}>${opts}</select>
  <label for="${esc(panelId)}-title">Heading</label>
  <input id="${esc(panelId)}-title" data-section-title value="${esc(view.title)}" autocomplete="off" ${view.state === "invalid" ? 'aria-invalid="true"' : ""} ${view.state === "invalid" && view.message ? `aria-describedby="${esc(panelId)}-msg"` : ""} ${view.controls.title.disabled ? "disabled" : ""}>${renderDescription(view, panelId)}${renderCta(view, panelId)}
  <fieldset class="section-add"><legend>Add a section</legend><p class="section-note">Preview first — nothing is saved until you Apply. Undo removes an added section.</p><div class="section-add-kinds">${[
    ["services", "Services"],
    ["menu", "Menu"],
    ["about", "About"],
    ["gallery", "Gallery"],
    ["contact", "Contact"],
  ]
    .map(
      ([kind, label]) =>
        `<button type="button" data-add-kind="${kind}" ${view.controls.add.disabled ? "disabled" : ""}>Add ${label}</button>`,
    )
    .join("")}</div></fieldset>
  <div class="section-actions">${btn("preview", "Preview")}${btn("apply", "Apply and save")}${btn("cancel", "Cancel")}${btn("undo", "Undo last change")}${btn("redo", "Redo")}${btn("history", "History")}${["conflict", "undo-refused", "redo-refused"].includes(view.state) ? btn("reload", "Reload latest and review") : view.canReload ? btn("reload", "Reload to check") : ""}${view.state === "outcome-unknown" ? btn("resolve", "Check whether it saved") : ""}</div>
  ${view.history ? `<div class="section-history"><h4>History</h4>${view.history.length ? `<ul>${view.history.map((e) => `<li>${esc(e.label)} · ${esc(e.date)}${e.isCurrent ? " · Current version" : ""}</li>`).join("")}</ul>` : `<p>No saved versions yet.</p>`}</div>` : ""}
  <p aria-live="polite" style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap">${esc(view.announcement)}</p>
</section>`;
}

// #180 editor-shell controls Job mounts beside the preview: select-mode
// toggle (aria-pressed, honest disabled when unbound/unsupported) and
// the roving-tabindex section list (44px rows from joined-selection).
export function renderSelectModeToggle({
  mode = "preview",
  available = false,
  unsupported = false,
} = {}) {
  const on = mode === "select";
  return (
    `<button type="button" data-shell-action="toggle-select" aria-pressed="${on}" ${!available || unsupported ? "disabled" : ""}>${on ? "Done selecting" : "Tap a section to edit"}</button>` +
    (!available && !unsupported
      ? `<p class="section-note">Tap-to-edit isn't available yet. Pick a section from the list.</p>`
      : "")
  );
}
export function renderSectionList(rows = []) {
  if (!rows.length) return "";
  return (
    `<div role="listbox" aria-label="Sections">` +
    rows
      .map(
        (r) =>
          `<div role="option" data-shell-section="${esc(r.id)}" aria-selected="${!!r.selected}" aria-label="${esc(r.ariaLabel ?? `Edit ${r.label} section`)}" tabindex="${r.tabIndex ?? -1}" style="min-height:${r.minHeightPx ?? 44}px" ${r.disabled ? 'aria-disabled="true"' : ""}>${esc(r.label)}</div>`,
      )
      .join("") +
    `</div>`
  );
}

// Focus restore across innerHTML re-render (Job #69 8122590522):
// remember which control had focus, re-focus its successor; if that
// control is now disabled/gone (e.g. Apply after applying), fall back
// to the heading input, then the section select — never BODY.
export function captureFocus(root) {
  const active = root?.ownerDocument?.activeElement;
  if (!active || active === root?.ownerDocument?.body) return null;
  if (root.contains && !root.contains(active)) return null;
  const d = active.dataset ?? {};
  const q = (v) => String(v).replace(/["\\]/g, "\\$&");
  const selector = d.sectionAction
    ? `[data-section-action="${q(d.sectionAction)}"]`
    : d.joinedAction
      ? `[data-joined-action="${q(d.joinedAction)}"]`
      : d.shellSection
        ? `[data-shell-section="${q(d.shellSection)}"]`
        : d.shellAction
          ? `[data-shell-action="${q(d.shellAction)}"]`
          : "sectionTitle" in d
            ? "[data-section-title]"
            : "sectionBody" in d
              ? "[data-section-body]"
              : "sectionCtaLabel" in d
                ? "[data-section-cta-label]"
                : "sectionCtaTarget" in d
                  ? "[data-section-cta-target]"
                  : "sectionSelect" in d
                    ? "[data-section-select]"
                    : null;
  if (!selector) return null;
  // Carry the caret: re-render on the dirty flip otherwise drops it
  // to the start/end of the heading while the user is typing.
  return {
    selector,
    selectionStart: active.selectionStart ?? null,
    selectionEnd: active.selectionEnd ?? null,
  };
}
export function restoreFocus(root, captured) {
  if (!captured || !root?.querySelector) return;
  const selector = typeof captured === "string" ? captured : captured.selector;
  let target = null;
  try {
    target = selector ? root.querySelector(selector) : null;
  } catch {
    target = null;
  }
  if (target && !target.disabled) {
    target.focus?.();
    if (
      typeof captured === "object" &&
      captured.selectionStart != null &&
      typeof target.setSelectionRange === "function"
    ) {
      const len = target.value?.length ?? 0;
      try {
        target.setSelectionRange(
          Math.min(captured.selectionStart, len),
          Math.min(captured.selectionEnd ?? captured.selectionStart, len),
        );
      } catch {
        return; // selection restore is best-effort; focus already restored
      }
    }
    return;
  }
  // Unsupported/unsaved panels have no title/select: the heading
  // (tabindex=-1) is the last resort, never BODY.
  for (const fallback of [
    "[data-section-title]",
    "[data-section-select]",
    "[data-section-heading]",
  ]) {
    const el = root.querySelector(fallback);
    if (el && !el.disabled) {
      el.focus?.();
      return;
    }
  }
}

// Controller: wraps adapter actions, re-renders after each settles.
// Field typing is local until Preview (adapter keeps typed edit on failure).
let panelSeq = 0;
export function mountSectionPanel({ root, session, ids } = {}) {
  if (!root || !session) throw new TypeError("section-view: pass { root, session }");
  const panelIds = ids ?? { panel: `section-panel-${++panelSeq}` };
  let typedFields = {},
    typedFor = null,
    disposed = false;
  const typed = () =>
    typedFor &&
    typedFor.sectionId === session.selectedId &&
    typedFor.revisionId === session.base?.revisionId
      ? typedFields
      : {};
  const clearTyped = () => {
    typedFields = {};
    typedFor = null;
  };
  const noteTyped = (key, value) => {
    if (
      !typedFor ||
      typedFor.sectionId !== session.selectedId ||
      typedFor.revisionId !== session.base?.revisionId
    )
      typedFields = {};
    typedFields = { ...typedFields, [key]: value };
    typedFor = { sectionId: session.selectedId, revisionId: session.base?.revisionId };
  };
  const render = () => {
    if (disposed) return;
    const focus = captureFocus(root);
    root.innerHTML = renderSectionPanel(sectionControlsView(session), panelIds);
    restoreFocus(root, focus);
  };
  const act = async (fn) => {
    try {
      await fn();
    } catch {
      /* session message/render stays honest */
    }
    render();
  };
  const onClick = (e) => {
    const addKind = e.target?.closest?.("[data-add-kind]")?.dataset?.addKind;
    if (addKind) {
      act(() => session.previewAdd(addKind));
      return;
    }
    const a = e.target?.closest?.("[data-section-action]")?.dataset?.sectionAction;
    if (!a) return;
    if (a === "preview") act(() => session.preview(buildSectionChanges(session, typed())));
    else if (a === "apply") act(() => (session.pendingAdd ? session.applyAdd() : session.apply()));
    else if (a === "cancel") {
      clearTyped();
      act(() => session.cancel());
    } else if (a === "undo") act(() => session.undo());
    else if (a === "redo") act(() => session.redo());
    else if (a === "history") act(() => session.loadHistory());
    else if (a === "reload")
      act(() =>
        ["conflict", "undo-refused", "redo-refused"].includes(session.state)
          ? session.reloadAndReview()
          : session.reloadLatest?.(),
      );
    else if (a === "resolve") act(() => session.resolveUnknown());
  };
  const onChange = (e) => {
    if (e.target?.dataset && "sectionSelect" in e.target.dataset) {
      const before = session.selectedId;
      act(() => session.select(e.target.value));
      if (session.selectedId !== before) clearTyped(); // blocked switch keeps typed text
    } else if (e.target?.dataset && "sectionCtaTarget" in e.target.dataset) {
      noteTyped("ctaTarget", e.target.value);
    }
  };
  const onInput = (e) => {
    const d = e.target?.dataset ?? {};
    if ("sectionTitle" in d) noteTyped("title", e.target.value);
    else if ("sectionBody" in d) noteTyped("body", e.target.value);
    else if ("sectionCtaLabel" in d) noteTyped("ctaLabel", e.target.value);
  };
  const onKey = (e) => {
    if (
      e.key === "Escape" &&
      ["previewing", "editing", "invalid", "reviewing", "failed"].includes(session.state)
    ) {
      clearTyped();
      act(() => session.cancel());
    } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      if (session.state === "previewing") act(() => session.apply());
      else if (
        [
          "browsing",
          "editing",
          "invalid",
          "applied",
          "undone",
          "redone",
          "nothing-to-undo",
          "nothing-to-redo",
          "reviewing",
          "failed",
        ].includes(session.state)
      )
        act(() => session.preview(buildSectionChanges(session, typed())));
    }
  };
  root.addEventListener?.("click", onClick);
  root.addEventListener?.("change", onChange);
  root.addEventListener?.("input", onInput);
  root.addEventListener?.("keydown", onKey);
  render();
  return {
    render,
    get disposed() {
      return disposed;
    },
    unmount() {
      if (disposed) return;
      disposed = true;
      session.dispose?.(); // sign-out/teardown destroys redo state
      root.removeEventListener?.("click", onClick);
      root.removeEventListener?.("change", onChange);
      root.removeEventListener?.("input", onInput);
      root.removeEventListener?.("keydown", onKey);
      root.innerHTML = "";
    },
  };
}
