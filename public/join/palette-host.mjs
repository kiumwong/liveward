// #68 palette — Studio host wiring (Kevin, 2026-12-28; draft PR #263,
// switch off, not merged/live).
//
// Patch-ready host adapter for the byte-pinned palette module
// (public/join/palette-studio.mjs, hash 338bf478…ed08bd6 per fold prep).
// The module's two entry points are INJECTED, not imported, so this file
// is standalone-testable and the fold lane wires the real import:
//
//   import { createPaletteStudio, mountPalettePanel }
//     from "./join/palette-studio.mjs"; // [verify path on successor head]
//   const paletteHost = createPaletteHost({
//     createPaletteStudio, mountPalettePanel,
//     client,            // SAME bound save client as Studio Save — never
//                        // construct a second one (journal split breaks
//                        // outcome-unknown Check semantics).
//     root,              // dedicated #paletteStudio container (hidden
//                        // gate-off); legacy #paletteList is never touched.
//     hintElement,       // legacy Design-panel hint <p>; text swaps
//                        // gate-ON only, restored verbatim on teardown.
//     onPreviewFrame,    // (html|null) => paint preview frame only.
//     headUpdatePort,    // SAME port section Apply/Undo receipts use
//                        // [verify shape on successor head]; receives
//                        // exactly {revisionId, draftVersion, html, palette}.
//     isDirty,           // () => editor holds unsaved section/whole-draft
//                        // edits. Source of truth, read at click time.
//     storageBackend,    // optional {getItem,setItem,removeItem}
//                        // (e.g. window.localStorage); omit = no reload
//                        // re-entry lock (journal still guards the save).
//     onPalettePreviewStarted, // optional: clear section preview state.
//     onError,           // optional (error, context) sink; never throws
//                        // back into panel actions.
//   });
//   await paletteHost.mount({ gateOn, projectId, sessionKey });
//   paletteHost.beforeSectionPreview();   // before section preview paints
//   paletteHost.sectionPreviewEnded();
//   await paletteHost.notifySectionApplied(head); // after section receipt
//   paletteHost.refreshDirty();           // when editor dirty state flips
//   paletteHost.teardown("sign-out");     // sign-out / gate-off / switch
//
// Gate rule: the SAME editor signal as section editing — never a second
// flag. Signal OFF at boot touches nothing: no factory call, no mount,
// no open(), no storage read/write, no hint change, legacy panel intact.
//
// Decisions recorded in README.md: Apply (not preview) is blocked while
// dirty; pending-candidate storage is cleared on switch/sign-out per
// fold prep §2.3/§5; preview exclusivity is arbitrated here because the
// module has no onStateChange/host-message API.

export const PALETTE_PENDING_KEY_PREFIX = "liveward:palette-pending:";
export const DIRTY_APPLY_MESSAGE = "Save or discard your section edits first, then apply colours.";
export const GATE_ON_HINT =
  "Preview colours freely — previewing saves nothing. " +
  "Apply colours to save them as a new version of your site.";

const isNonEmptyString = (v) => typeof v === "string" && v.length > 0;

function isValidAppliedHead(head) {
  return (
    !!head &&
    (isNonEmptyString(head.revisionId) ||
      (typeof head.revisionId === "number" && Number.isFinite(head.revisionId))) &&
    typeof head.draftVersion === "number" &&
    Number.isFinite(head.draftVersion) &&
    typeof head.html === "string" &&
    !!head.palette &&
    typeof head.palette === "object"
  );
}

export function createPaletteHost(deps = {}) {
  const {
    createPaletteStudio,
    mountPalettePanel,
    client,
    root,
    hintElement = null,
    onPreviewFrame,
    headUpdatePort,
    isDirty = () => false,
    storageBackend = null,
    onPalettePreviewStarted = null,
    onError = null,
    // Injectable for tests; production timers re-check a dirty banner
    // that may only be the rolling working-draft bind settling after
    // the first Save (Dot native QA HOLD on #347, 2027-01-01).
    setTimer = (fn, ms) => setTimeout(fn, ms),
    clearTimer = (id) => clearTimeout(id),
  } = deps;
  if (typeof createPaletteStudio !== "function" || typeof mountPalettePanel !== "function")
    throw new TypeError("palette-host: inject { createPaletteStudio, mountPalettePanel }");
  if (!root || typeof root.addEventListener !== "function")
    throw new TypeError("palette-host: pass the #paletteStudio root element");
  if (typeof onPreviewFrame !== "function" || typeof headUpdatePort !== "function")
    throw new TypeError("palette-host: pass { onPreviewFrame, headUpdatePort }");

  let current = null; // { projectId, sessionKey, studio, panel, panelRoot, dirtyHint }
  let generation = 0; // invalidates callbacks from torn-down instances
  let originalHint = null; // legacy hint text, captured on first gate-on mount
  let hintSwapped = false;
  let palettePreviewActive = false;
  let sectionPreviewActive = false;
  let pendingRefresh = false;
  let dirtyRecheckTimer = null;
  let dirtyRechecks = 0;

  const report = (error, context) => {
    try {
      onError?.(error, context);
    } catch {
      // Error sink must never break panel actions.
    }
  };
  const dirtyNow = () => {
    try {
      return !!isDirty();
    } catch (error) {
      report(error, "isDirty");
      return true; // Fail closed: unknown dirty state blocks Apply.
    }
  };

  function stopDirtyRecheck() {
    if (dirtyRecheckTimer !== null) clearTimer(dirtyRecheckTimer);
    dirtyRecheckTimer = null;
    dirtyRechecks = 0;
  }

  function refreshDirty() {
    if (!current) return false;
    const dirty = dirtyNow();
    root.classList?.toggle?.("palette-host--dirty", dirty);
    if (current.dirtyHint) {
      current.dirtyHint.hidden = !dirty;
      if (dirty) current.dirtyHint.textContent = DIRTY_APPLY_MESSAGE;
    }
    // The dirty signal includes the rolling controller phase, which is
    // still "checking" when the palette mounts on the first Save and
    // settles without any palette event. Re-check on a bounded timer
    // so a stale "save or discard" banner clears itself; the Apply
    // capture guard still reads the live signal at click time, so
    // this never weakens the fail-closed block on real edits.
    if (!dirty) stopDirtyRecheck();
    else if (dirtyRecheckTimer === null && dirtyRechecks < 40) {
      dirtyRecheckTimer = setTimer(() => {
        dirtyRecheckTimer = null;
        dirtyRechecks++;
        refreshDirty();
      }, 250);
    }
    return dirty;
  }

  // Capture-phase guard on the outer root: mountPalettePanel delegates
  // clicks on the inner panel root (bubble), so capture here can stop a
  // dirty Apply before the module ever sees it. Zero saves, honest copy,
  // focus moves to the message (announces without a second live region —
  // the panel owns the exactly-one aria-live region).
  function onCaptureClick(event) {
    if (!current) return;
    if (event?.target?.dataset?.paletteAction !== "apply") return;
    if (!refreshDirty()) return;
    event.preventDefault?.();
    event.stopPropagation?.();
    event.stopImmediatePropagation?.();
    current.dirtyHint?.focus?.();
  }

  function restoreHint() {
    if (hintElement && hintSwapped) hintElement.textContent = originalHint;
    hintSwapped = false;
  }

  function teardown(reason = "teardown") {
    if (!current) {
      // Gate-off boot / repeat teardown: legacy Studio untouched. In
      // particular, never read or clear storage for a project that was
      // never mounted in this session.
      root.hidden = true;
      restoreHint();
      return { tornDown: false, reason };
    }
    const leaving = current;
    current = null;
    stopDirtyRecheck();
    generation++; // stale onPreview/onApplied from `leaving` are ignored
    pendingRefresh = false;
    root.removeEventListener?.("click", onCaptureClick, true);
    try {
      leaving.panel?.unmount?.();
    } catch (error) {
      report(error, "unmount");
    }
    if (palettePreviewActive && !sectionPreviewActive) {
      try {
        onPreviewFrame(null);
      } catch (error) {
        report(error, "preview-restore");
      }
    }
    palettePreviewActive = false;
    // Shared-browser hygiene (fold prep §2.3/§3/§5): the pending
    // candidate must not leak into the next project/session/account.
    // The save client's journal still guards an unconfirmed operation.
    if (storageBackend) {
      try {
        storageBackend.removeItem(PALETTE_PENDING_KEY_PREFIX + leaving.projectId);
      } catch (error) {
        report(error, "storage-clear");
      }
    }
    if (typeof root.replaceChildren === "function") root.replaceChildren();
    else root.innerHTML = "";
    root.classList?.remove?.("palette-host--dirty");
    root.hidden = true;
    restoreHint();
    return { tornDown: true, reason, projectId: leaving.projectId };
  }

  async function flushPendingRefresh() {
    if (!pendingRefresh || !current) return { refreshed: false, reason: "none-pending" };
    const view = current.studio.view();
    if (view.locked || view.state === "applying")
      return { refreshed: false, reason: "still-locked" };
    pendingRefresh = false;
    await current.studio.open(); // fresh head; never seed from stale buffer
    if (current) current.panel?.render?.();
    refreshDirty();
    return { refreshed: true };
  }

  // mountPalettePanel calls studio methods directly and the module has
  // no state-change callback, so wrap the async actions: after each one
  // settles, run any queued post-section-Apply refresh and re-check the
  // dirty guard. view/preview stay live delegations.
  function wrapStudio(studio) {
    const after =
      (fn) =>
      async (...args) => {
        try {
          return await fn(...args);
        } finally {
          await flushPendingRefresh().catch((error) => report(error, "refresh"));
          refreshDirty();
        }
      };
    return Object.freeze({
      view: () => studio.view(),
      open: () => studio.open(),
      preview: (candidate) => studio.preview(candidate),
      previewPreset: (name) => studio.previewPreset(name),
      previewReset: () => studio.previewReset(),
      cancel: () => {
        const result = studio.cancel();
        refreshDirty();
        return result;
      },
      apply: after(() => studio.apply()),
      reload: after(() => studio.reload()),
      checkSave: after(() => studio.checkSave()),
      undoPrevious: after(() => studio.undoPrevious()),
    });
  }

  async function mount({ gateOn, projectId, sessionKey } = {}) {
    if (!gateOn) {
      teardown("gate-off");
      return { mounted: false, reason: "gate-off" };
    }
    if (!isNonEmptyString(projectId) || !isNonEmptyString(sessionKey))
      throw new TypeError("palette-host: mount needs { projectId, sessionKey } strings");
    if (!client?.reopen || !client?.save || !client?.check)
      throw new TypeError("palette-host: pass the bound Studio save client");
    if (current && current.projectId === projectId && current.sessionKey === sessionKey) {
      refreshDirty();
      return { mounted: true, reused: true, view: current.studio.view() };
    }
    if (current) teardown("project-or-session-switch");

    const gen = ++generation;
    const storage = storageBackend
      ? {
          read: (key) => storageBackend.getItem(key),
          write: (key, value) => storageBackend.setItem(key, value),
          clear: (key) => storageBackend.removeItem(key),
        }
      : undefined;

    const onPreview = (html) => {
      if (gen !== generation || !current) return; // stale instance
      if (html !== null && html !== undefined) {
        palettePreviewActive = true;
        if (sectionPreviewActive) {
          sectionPreviewActive = false;
          try {
            onPalettePreviewStarted?.();
          } catch (error) {
            report(error, "palette-preview-started");
          }
        }
        onPreviewFrame(html);
      } else {
        palettePreviewActive = false;
        // A palette restore must not clear a section preview that has
        // since taken over the frame.
        if (!sectionPreviewActive) onPreviewFrame(null);
      }
    };
    const onApplied = (head) => {
      if (gen !== generation || !current) return false; // stale instance
      if (!isValidAppliedHead(head)) {
        report(new TypeError("palette-host: malformed applied head"), "onApplied");
        return false;
      }
      // Advance canonical head + Save base through the same port section
      // Apply/Undo use, with exactly the documented shape.
      headUpdatePort({
        revisionId: head.revisionId,
        draftVersion: head.draftVersion,
        html: head.html,
        palette: head.palette,
      });
      return true;
    };

    let studio;
    let panel;
    let panelRoot;
    let dirtyHint;
    try {
      studio = createPaletteStudio({ client, projectId, onPreview, onApplied, storage });
      const doc = root.ownerDocument;
      if (!doc?.createElement) throw new TypeError("palette-host: root has no ownerDocument");
      dirtyHint = doc.createElement("p");
      dirtyHint.className = "palette-dirty-hint hint";
      dirtyHint.hidden = true;
      dirtyHint.tabIndex = -1;
      panelRoot = doc.createElement("div");
      panelRoot.className = "palette-host-panel";
      root.appendChild(dirtyHint);
      root.appendChild(panelRoot);
      panel = mountPalettePanel({ root: panelRoot, studio: wrapStudio(studio) });
    } catch (error) {
      // Partial mount must leave legacy Studio exactly as it was.
      try {
        panel?.unmount?.();
      } catch {
        // Already failing; cleanup below is the priority.
      }
      if (typeof root.replaceChildren === "function") root.replaceChildren();
      else root.innerHTML = "";
      root.hidden = true;
      restoreHint();
      throw error;
    }

    current = { projectId, sessionKey, studio, panel, panelRoot, dirtyHint };
    root.addEventListener("click", onCaptureClick, true);
    if (hintElement) {
      if (!hintSwapped) originalHint = hintElement.textContent;
      hintElement.textContent = GATE_ON_HINT;
      hintSwapped = true;
    }
    root.hidden = false;
    refreshDirty();

    await studio.open(); // fresh reopen against the then-current head
    if (gen !== generation || !current || current.studio !== studio)
      return { mounted: false, reason: "superseded" };
    panel.render();
    refreshDirty();
    return { mounted: true, reused: false, view: studio.view() };
  }

  // Section preview is about to paint: palette preview yields first, so
  // "last preview wins" never happens silently. Sequential order is
  // palette-restore (null) THEN the section host paints its preview.
  function beforeSectionPreview() {
    if (current && palettePreviewActive) {
      current.studio.cancel(); // forwards onPreview(null) restore
      current.panel?.render?.();
      if (palettePreviewActive) {
        // Locked/applying: module cancel was a no-op. Force one restore
        // so the section preview starts from saved bytes.
        palettePreviewActive = false;
        onPreviewFrame(null);
      }
    }
    sectionPreviewActive = true;
  }

  function sectionPreviewEnded() {
    sectionPreviewActive = false;
  }

  // A section Apply/Undo receipt moved the shared head; palette's cached
  // head.html is stale. Re-open fresh now, or queue until the palette
  // panel unlocks (flushed by the wrapped studio actions above). A
  // stale palette Apply still surfaces the module's conflict lock —
  // the host never retries around it.
  async function notifySectionApplied() {
    if (!current) return { refreshed: false, reason: "not-mounted" };
    const view = current.studio.view();
    if (view.locked || view.state === "applying") {
      pendingRefresh = true;
      return { refreshed: false, reason: "queued-locked" };
    }
    await current.studio.open();
    if (current) current.panel?.render?.();
    refreshDirty();
    return { refreshed: true };
  }

  return Object.freeze({
    mount,
    teardown,
    refreshDirty,
    beforeSectionPreview,
    sectionPreviewEnded,
    notifySectionApplied,
    flushPendingRefresh,
    getState: () => ({
      mounted: !!current,
      projectId: current?.projectId ?? null,
      sessionKey: current?.sessionKey ?? null,
      palettePreviewActive,
      sectionPreviewActive,
      pendingRefresh,
      dirty: current ? dirtyNow() : false,
      storageEnabled: !!storageBackend,
      view: current ? current.studio.view() : null,
    }),
  });
}
