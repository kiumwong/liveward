// Kevin (Muse) #69 joined Studio mount prep — local, 2026-12-26.
// Composes section-api-adapter + section-view for the joined Studio
// surface Job mounts. Fixture/synthetic transport only: NOT wired
// into Studio, NOT pushed, no CI/inference. What this layer adds over
// mountSectionPanel alone (the joined concerns):
//  1. Unsaved structured draft (revisionId "draft") is gated: no
//     section controls and no preview/apply against a non-existent
//     base revision until firstSave() receipts it. No fake Saved.
//  2. Preview-frame routing: candidate.html only while previewing
//     (labelled unsaved); base.html (exact reopen) otherwise.
//  3. Saved label derives ONLY from a validated receipt and is
//     withdrawn while typing/previewing/conflicted/unknown.
//  4. First-save lost-ack recovery stays reachable from the gate.
// Focus is restored across re-renders (captureFocus/restoreFocus in
// section-view; Job #69 8122590522) with heading/select fallback when
// the previously focused control is disabled or gone.
import { createSectionApiAdapter } from "./section-api-adapter.mjs";
import {
  sectionControlsView,
  renderSectionPanel,
  captureFocus,
  restoreFocus,
  buildSectionChanges,
  sectionFieldValues,
  SECTION_TEXT_FIELDS,
} from "./section-view.mjs";

const esc = (s) =>
  String(s ?? "").replace(
    /[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c],
  );

let mountSeq = 0;
export function createJoinedSectionMount({
  root,
  transport,
  idFactory,
  ids,
  onPreviewHtml,
  onSettledReceipt,
} = {}) {
  if (!root) throw new TypeError("joined-mount: pass { root, transport }");
  const panelIds = ids ?? { panel: `section-panel-${++mountSeq}` };
  const session = createSectionApiAdapter({ transport, idFactory });
  let typedFields = {},
    typedFor = null; // bound to section+revision
  let previewHtml = null,
    lastPreviewKey = undefined,
    disposed = false,
    busyAction = null;

  const unsavedDraft = () => session.base?.revisionId === "draft";
  // Dot 8123506423: dirty is truthful while typing, and the typed
  // field reseeds from the verified selected revision after a
  // successful Apply/Undo/reopen (never reusing a stale pre-Undo
  // edit in Preview), while conflict/unknown/invalid retain it.
  const currentFields = () =>
    session.base?.manifest?.sections?.find((x) => x.id === session.selectedId)?.fields ?? {};
  const typedHere = () =>
    typedFor?.sectionId === session.selectedId && typedFor?.revisionId === session.base?.revisionId
      ? typedFields
      : {};
  const clearTyped = () => {
    typedFields = {};
    typedFor = null;
  };
  const noteTyped = (key, value) => {
    if (!Object.keys(typedHere()).length && typedFor?.sectionId !== session.selectedId)
      typedFields = {};
    typedFields = { ...typedHere(), [key]: value };
    typedFor = { sectionId: session.selectedId, revisionId: session.base?.revisionId };
  };
  // Dirty is any typed/attempted field differing from the saved
  // revision (absent optional fields read as ""), not just the heading.
  const fieldsDirty = (values) =>
    SECTION_TEXT_FIELDS.some(
      (key) =>
        typeof values?.[key] === "string" &&
        values[key] !== (typeof currentFields()[key] === "string" ? currentFields()[key] : ""),
    );
  const typedDirty = () => fieldsDirty(typedHere());
  const dirty = () => typedDirty() || fieldsDirty(session.draftChanges);
  const reseedIfSettled = () => {
    if (["applied", "undone", "redone", "browsing"].includes(session.state)) clearTyped();
  };
  const savedLabel = () => {
    if (!session.receipt || unsavedDraft()) return null;
    if (session.receipt.revisionId !== session.base?.revisionId) return null;
    if (!["applied", "undone", "redone", "browsing"].includes(session.state)) return null;
    if (session.candidate || session.draftChanges || typedDirty()) return null;
    return `Saved · version ${session.receipt.draftVersion}`;
  };

  function render() {
    if (disposed) return;
    const focus = captureFocus(root);
    renderInner();
    restoreFocus(root, focus);
  }
  function renderInner() {
    previewHtml =
      session.state === "previewing" && session.candidate
        ? session.candidate.html
        : (session.base?.html ?? null);
    const unsaved = session.state === "previewing" || unsavedDraft();
    const key = `${unsaved}|${previewHtml}`;
    if (key !== lastPreviewKey) {
      // never reload the frame for no change
      lastPreviewKey = key;
      try {
        onPreviewHtml?.(previewHtml, { unsaved });
      } catch {
        /* panel still renders */
      }
    }
    if (!session.base) {
      root.innerHTML = `<section aria-label="Edit a section"><h3 tabindex="-1" data-section-heading>Edit a section</h3><p>Open a site to edit its sections.</p></section>`;
      return;
    }
    if (unsavedDraft()) {
      const unknown = session.state === "outcome-unknown";
      root.innerHTML = `<section aria-label="Edit a section">
  <h3 tabindex="-1" data-section-heading>Edit a section</h3>
  <p>Your new website isn't saved yet. Save it first, then you can edit its sections.</p>
  ${session.message ? `<p class="section-alert">${esc(session.message)}</p>` : ""}
  ${busyAction === "first-save" ? `<p class="section-busy" aria-busy="true">Saving your website…</p>` : ""}
  ${
    unknown
      ? `<button type="button" data-joined-action="resolve">Check whether it saved</button>`
      : `<button type="button" data-joined-action="first-save" ${busyAction ? "disabled" : ""}>Save website</button>`
  }
  <p aria-live="polite">${esc(unknown ? (session.message ?? "") : "")}</p>
</section>`;
      return;
    }
    const label = savedLabel();
    const view = sectionControlsView(session);
    // Typing survives re-render, same section+revision only. Title
    // keeps the view's legacy fallback unless actually typed.
    const typedValues = sectionFieldValues(session, typedHere());
    view.body = typedValues.body;
    view.ctaLabel = typedValues.ctaLabel;
    view.ctaTarget = typedValues.ctaTarget;
    if (typeof typedHere().title === "string") view.title = typedValues.title;
    if (typedDirty()) {
      view.unsavedChanges = true;
      if (view.controls?.redo) view.controls.redo.disabled = true;
    }
    root.innerHTML =
      (label ? `<p class="section-saved">${esc(label)}</p>` : "") +
      renderSectionPanel(view, panelIds);
  }

  // #69 head-update port: notify the host exactly once per validated
  // Apply/Undo/Redo receipt (incl. resolve-unknown settling applied/
  // undone/redone) so it can advance the workspace canonical head.
  // Preview/Cancel/failure/conflict/unknown never notify.
  let notifiedReceiptKey = null;
  const notifySettledReceipt = () => {
    if (disposed || typeof onSettledReceipt !== "function") return;
    if (!["applied", "undone", "redone"].includes(session.state) || !session.receipt) return;
    if (session.base?.revisionId !== session.receipt.revisionId) return;
    const key = `${session.state}|${session.receipt.operationId}|${session.receipt.revisionId}|${session.receipt.draftVersion}`;
    if (key === notifiedReceiptKey) return;
    notifiedReceiptKey = key;
    try {
      onSettledReceipt({
        kind: session.state,
        receipt: { ...session.receipt },
        base: {
          revisionId: session.base.revisionId,
          draftVersion: session.base.draftVersion,
          html: session.base.html ?? null,
        },
        reopenVerified: session.reopenVerified === true,
      });
    } catch {
      /* host port failure never breaks the panel; head stays stale */
    }
  };
  const act = async (fn) => {
    try {
      await fn();
    } catch {
      /* render honest state */
    }
    notifySettledReceipt();
    render();
  };
  const onClick = (e) => {
    const joined = e.target?.closest?.("[data-joined-action]")?.dataset?.joinedAction;
    if (joined === "first-save")
      return act(async () => {
        busyAction = "first-save";
        render();
        try {
          await session.firstSave();
          reseedIfSettled();
        } finally {
          busyAction = null;
        }
      });
    if (joined === "resolve")
      return act(async () => {
        await session.resolveUnknown();
        reseedIfSettled();
      });
    // #281 Add section: preview a new section of this kind (nothing written).
    const addKind = e.target?.closest?.("[data-add-kind]")?.dataset?.addKind;
    if (addKind) {
      if (typedDirty()) {
        render();
        return;
      } // typed work blocks the switch; never drop it
      return act(() => session.previewAdd(addKind));
    }
    const a = e.target?.closest?.("[data-section-action]")?.dataset?.sectionAction;
    if (!a) return;
    if (a === "preview") act(() => session.preview(buildSectionChanges(session, typedHere())));
    else if (a === "apply")
      act(async () => {
        await (session.pendingAdd ? session.applyAdd() : session.apply());
        reseedIfSettled();
      });
    else if (a === "cancel") {
      clearTyped();
      act(() => session.cancel());
    } else if (a === "undo") {
      if (typedDirty()) {
        render();
        return;
      } // never reseed-drop typed text
      act(async () => {
        await session.undo();
        reseedIfSettled();
      });
    } else if (a === "redo") {
      if (typedDirty()) {
        render();
        return;
      } // dirty blocks Redo; never reseed-drop typed text
      act(async () => {
        await session.redo();
        reseedIfSettled();
      });
    } else if (a === "history") {
      act(async () => {
        await session.loadHistory();
      });
    } else if (a === "reload")
      act(async () => {
        await (["conflict", "undo-refused", "redo-refused"].includes(session.state)
          ? session.reloadAndReview()
          : session.reloadLatest());
        reseedIfSettled();
      });
    else if (a === "resolve")
      act(async () => {
        await session.resolveUnknown();
        reseedIfSettled();
      });
  };
  const onChange = (e) => {
    if (e.target?.dataset && "sectionSelect" in e.target.dataset) {
      // Same guard as #180 list/tap: previewing or typed-but-
      // unpreviewed work blocks the dropdown switch (re-render
      // restores the select); nothing is silently cleared.
      if (
        e.target.value !== session.selectedId &&
        (typedDirty() ||
          [
            "previewing",
            "applying",
            "outcome-unknown",
            "conflict",
            "undo-refused",
            "redo-refused",
          ].includes(session.state))
      ) {
        render();
        return;
      }
      clearTyped();
      act(() => session.select(e.target.value));
    } else if (e.target?.dataset && "sectionCtaTarget" in e.target.dataset) {
      const wasDirty = typedDirty();
      noteTyped("ctaTarget", e.target.value);
      if (typedDirty() !== wasDirty) render();
    }
  };
  const onInput = (e) => {
    const d = e.target?.dataset ?? {};
    const key =
      "sectionTitle" in d
        ? "title"
        : "sectionBody" in d
          ? "body"
          : "sectionCtaLabel" in d
            ? "ctaLabel"
            : null;
    if (!key) return;
    const wasDirty = typedDirty();
    noteTyped(key, e.target.value);
    // Saved label must withdraw/return as dirty flips; re-render
    // only on the flip (typed fields preserved above, focus restored).
    if (typedDirty() !== wasDirty) render();
  };
  const onKey = (e) => {
    if (
      e.key === "Escape" &&
      ["previewing", "editing", "invalid", "reviewing", "failed"].includes(session.state)
    ) {
      clearTyped();
      act(() => session.cancel());
    } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      if (session.state === "previewing")
        act(async () => {
          await session.apply();
          reseedIfSettled();
        });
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
        act(() => session.preview(buildSectionChanges(session, typedHere())));
    }
  };
  root.addEventListener?.("click", onClick);
  root.addEventListener?.("change", onChange);
  root.addEventListener?.("input", onInput);
  root.addEventListener?.("keydown", onKey);
  render();

  return {
    session,
    render,
    // #180 list/tap selection enters through here (not session.select
    // directly) so a typed heading for the old section can never be
    // previewed against the new one.
    selectSection(id) {
      if (disposed) return session.state;
      const before = session.selectedId;
      const st = session.select(id);
      // Clear only when the switch actually happened (incl. selection
      // layer already moved it); a blocked switch keeps typed text.
      if (session.selectedId === id && (before !== id || typedFor?.sectionId !== id)) clearTyped();
      render();
      return st;
    },
    leaveGuard() {
      if (session.state === "outcome-unknown")
        return {
          blocked: true,
          reason: "outcome-unknown",
          message: "Check whether your change saved before leaving.",
        };
      if (session.state === "applying" || busyAction || session._writeBusy)
        return { blocked: true, reason: "saving", message: "Your change is still saving." };
      if (unsavedDraft())
        return {
          blocked: true,
          reason: "unsaved-website",
          message: "Save your website before leaving, or it will be lost.",
        };
      if (typedDirty() || session.draftChanges || session.state === "previewing")
        return {
          blocked: true,
          reason: "unsaved-changes",
          message: "You have unsaved section changes.",
        };
      return { blocked: false };
    },
    clearTyped() {
      clearTyped();
    },
    get typedTitle() {
      return typedHere().title ?? null;
    },
    get typedFields() {
      return { ...typedHere() };
    },
    get previewHtml() {
      return previewHtml;
    },
    get savedLabel() {
      return savedLabel();
    },
    get dirty() {
      return dirty();
    },
    get typedDirty() {
      return typedDirty();
    },
    async acceptGenerated(body) {
      if (disposed) return session.state;
      const s = session.acceptGenerated(body);
      reseedIfSettled();
      render();
      return s;
    },
    async firstSave() {
      if (disposed) return session.state;
      busyAction = "first-save";
      render();
      try {
        const s = await session.firstSave();
        reseedIfSettled();
        return s;
      } finally {
        busyAction = null;
        render();
      }
    },
    async load(revisionId, opts) {
      if (disposed) return session.state;
      const s = await session.load(revisionId, opts);
      reseedIfSettled();
      render();
      return s;
    },
    async openProjectRevision(read, opts) {
      if (disposed) return session.state;
      const s = await session.openProjectRevision(read, opts);
      reseedIfSettled();
      render();
      return s;
    },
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
