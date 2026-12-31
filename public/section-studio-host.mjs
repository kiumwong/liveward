// Kevin (Muse) #69 Studio host wiring — local, 2026-12-28.
// The piece Job asked Kevin for on #244 (8155610061): mount the #256
// section editor panel into the REAL Studio host — the existing
// #sectionsPanel tab panel in public/index.html, previewing into the
// existing #preview iframe — against the real #244 section API via
// studio-host-bridge's allowlisted transport. Switch stays off:
// nothing mounts, no section call is made, and the legacy read-only
// outline is untouched unless GET /api/studio/section-config answers
// strict true (studio-section-config-client + section-signal-gate) AND a
// verified account has a canonical project head open
// (workspace-mount readCanonicalHead). Account/project/revision
// changes rebind or tear down; sign-out restores the legacy panel.
//
// After a validated Apply/Undo/Redo receipt the host forwards it to the
// workspace-mount head-update port (onHeadAdvance) so the canonical
// head/write base advance instead of going stale until reopen; the
// port owner-fences and rejects stale/mismatched receipts, and
// Preview/Cancel/failure/sign-out never advance anything.
// Tap-to-select + inspector (inspector-dom.mjs, 2026-12-29): a
// parent-DOM labelled-band overlay over #viewport — the preview
// iframe sandbox is NOT relaxed and no script runs inside it.
// Bands follow manifest order (honest order-based selection, not
// rendered-geometry hit-testing). Mounted only with this host, so
// signal-off creates no overlay/inspector and touches nothing.
// Preview srcdoc is only written while the Sections panel is
// visible so app.js render keeps owning the frame elsewhere.
import { createStudioSectionHost } from "./studio-host-bridge.mjs";
import { createSectionSignalGate } from "./section-signal-gate.mjs";
import { loadSectionEditingFlag } from "./studio-section-config-client.mjs";
import { CONTENT_CSP } from "./content-csp.js";

// The editor holds a section page exactly as Studio reopens it: the
// rendered page without the renderer's CSP meta (#69).
const RENDERER_CSP_META = `<meta http-equiv="Content-Security-Policy" content="${CONTENT_CSP}">`;
const editorHtml = (html) =>
  html.split(RENDERER_CSP_META).length === 2 ? html.replace(RENDERER_CSP_META, "") : html;
import { createInspectorDom, inspectorNodesFromSections } from "./inspector-dom.mjs";

export function createSectionStudioHost({
  document: doc,
  fetchFn,
  getHead,
  getAccountRef,
  loadFlag = loadSectionEditingFlag,
  onAnnouncement,
  onHeadAdvance,
  onSectionPreviewPaint = null,
} = {}) {
  if (!doc || typeof getHead !== "function" || typeof getAccountRef !== "function")
    throw new TypeError("section-studio-host: pass { document, fetchFn, getHead, getAccountRef }");
  const gate = createSectionSignalGate({ loadFlag, fetchFn });
  let host = null;
  let hostKey = null; // account|project the live host is bound to
  let loadedKey = null; // account|project|revision|draftVersion loaded
  let signalFor = null; // accountRef the cached signal answer belongs to
  let signalOn = false;
  let container = null;
  let shellEl = null;
  let panelRoot = null;
  let inspector = null;
  let hiddenLegacy = [];
  let pendingPreview = null;
  let disposed = false;
  let syncing = null;
  // Head-update binding: the exact head/account this host loaded,
  // advanced only by an accepted receipt. Generation fences
  // receipts settling after teardown/account switch.
  let boundHead = null;
  let boundAccount = null;
  let generation = 0;
  let forwardedReceiptKey = null;

  const panel = () => doc.getElementById?.("sectionsPanel") ?? null;
  const previewFrame = () => doc.getElementById?.("preview") ?? null;

  // Bridge writes candidate/base HTML here; forward to the real
  // #preview frame only while Sections is the visible tab, else
  // stash and apply on the next sync that finds it visible.
  const previewProxy = {
    get srcdoc() {
      return previewFrame()?.srcdoc ?? pendingPreview ?? "";
    },
    set srcdoc(html) {
      // Palette preview yields before a section preview paints, so
      // the shared frame never silently switches owners.
      try {
        onSectionPreviewPaint?.();
      } catch {
        // Exclusivity hook must never block the section preview.
      }
      pendingPreview = html;
      const frame = previewFrame();
      if (frame && panel() && !panel().hidden && frame.srcdoc !== html) frame.srcdoc = html;
    },
  };

  function syncInspector() {
    if (!inspector || !host) return;
    const sections = host.session.base?.manifest?.sections ?? [];
    inspector.sync({
      sections,
      selectedId: host.session.selectedId,
      unsupported: host.session.state === "unsupported",
      headingEdit: host.session.state !== "unsupported" && sections.length > 0,
    });
  }
  function renderShell() {
    if (shellEl && host) shellEl.innerHTML = host.shellHtml();
    syncInspector();
  }
  function onShellClick(e) {
    const toggle = e.target?.closest?.("[data-shell-action]")?.dataset?.shellAction;
    const row = e.target?.closest?.("[data-shell-section]")?.dataset?.shellSection;
    if (!host || (!toggle && !row)) return;
    const result = toggle ? host.shellAction(toggle) : host.shellAction("select-section", row);
    if (result?.announcement) onAnnouncement?.(result.announcement);
    if (toggle === "toggle-select" && inspector && !result?.rejected)
      inspector.setSelectMode(host.selection.mode === "select");
    renderShell();
  }
  function onShellKey(e) {
    if (!host || !e.target?.closest?.("[data-shell-section]")) return;
    if (!["ArrowDown", "ArrowUp", "Home", "End", "Enter", " "].includes(e.key)) return;
    e.preventDefault?.();
    const result = host.key(e.key);
    if (result?.announcement) onAnnouncement?.(result.announcement);
    renderShell();
    // Roving tabindex: keep DOM focus on the newly focused row.
    const focused = host.rows().find((r) => r.tabIndex === 0);
    if (focused) shellEl?.querySelector?.(`[data-shell-section="${focused.id}"]`)?.focus?.();
  }
  function onPanelClick() {
    // Panel-internal actions (preview/apply/undo/redo/…) settle async;
    // refresh the shell list after the mount re-renders.
    globalThis.queueMicrotask(() => {
      host?.refresh();
      renderShell();
    });
  }

  function teardown() {
    generation += 1;
    boundHead = null;
    boundAccount = null;
    forwardedReceiptKey = null;
    if (inspector) inspector.dispose();
    inspector = null;
    if (host) host.unmount();
    host = null;
    hostKey = null;
    loadedKey = null;
    pendingPreview = null;
    if (container) {
      container.removeEventListener?.("click", onShellClick);
      container.removeEventListener?.("keydown", onShellKey);
      container.removeEventListener?.("click", onPanelClick);
      container.remove?.();
    }
    container = shellEl = panelRoot = null;
    for (const el of hiddenLegacy) el.hidden = false;
    hiddenLegacy = [];
  }

  // Forward one validated Apply/Undo/Redo receipt to the workspace head
  // port. Every binding is re-checked at settle time: same host
  // generation, same account, canonical head still the bound base,
  // receipt advances it by exactly one version, and the exact
  // revision was reopened (html is the reopened bytes, never the
  // provisional candidate). Anything else leaves the head stale —
  // the whole-draft Save conflict/reopen remedy stands — and says so.
  function forwardReceipt(gen, { receipt, base, reopenVerified } = {}) {
    if (disposed || gen !== generation || !host || !boundHead || !boundAccount) return;
    const key = `${receipt?.operationId}|${receipt?.revisionId}|${receipt?.draftVersion}`;
    if (key === forwardedReceiptKey) return;
    forwardedReceiptKey = key;
    const stale = () => onAnnouncement?.("Saved. Reopen the site before saving other changes.");
    let head = null;
    let accountRef = null;
    try {
      head = getHead();
      accountRef = getAccountRef();
    } catch {
      head = null;
    }
    if (
      typeof onHeadAdvance !== "function" ||
      reopenVerified !== true ||
      typeof base?.html !== "string" ||
      !base.html ||
      accountRef !== boundAccount ||
      head?.projectId !== boundHead.projectId ||
      head?.revisionId !== boundHead.revisionId ||
      head?.draftVersion !== boundHead.draftVersion ||
      head?.accountRef !== boundAccount ||
      receipt?.revisionId !== base?.revisionId ||
      receipt?.draftVersion !== boundHead.draftVersion + 1 ||
      base?.draftVersion !== receipt?.draftVersion
    )
      return stale();
    let result = null;
    try {
      result = onHeadAdvance({
        projectId: boundHead.projectId,
        accountRef: boundAccount,
        baseRevisionId: boundHead.revisionId,
        baseDraftVersion: boundHead.draftVersion,
        revisionId: receipt.revisionId,
        draftVersion: receipt.draftVersion,
        html: editorHtml(base.html),
      });
    } catch {
      result = null;
    }
    if (result?.action !== "accept") return stale();
    boundHead = {
      projectId: boundHead.projectId,
      revisionId: receipt.revisionId,
      draftVersion: receipt.draftVersion,
      accountRef: boundAccount,
    };
    // The editor session already sits on the receipt revision; a
    // later sync must not reload it as if the head had just moved.
    loadedKey = `${boundAccount}|${boundHead.projectId}|${boundHead.revisionId}|${boundHead.draftVersion}`;
  }

  function mountIntoPanel(head, accountRef) {
    const hostPanel = panel();
    if (!hostPanel) return false;
    container = doc.createElement("div");
    container.id = "sectionEditorHost";
    container.className = "section-editor-host";
    shellEl = doc.createElement("div");
    shellEl.className = "section-editor-shell";
    panelRoot = doc.createElement("div");
    panelRoot.className = "section-editor-panel";
    container.appendChild(shellEl);
    container.appendChild(panelRoot);
    inspector = createInspectorDom({
      document: doc,
      onSelect: (id) => host.selectFromList(id),
      onResolve: (action) =>
        action === "discard-and-select" ? host.confirmDiscardAndSelect() : host.keepEditing(),
      onEditHeading: () => panelRoot?.querySelector?.("[data-section-title]")?.focus?.(),
      onAnnouncement,
      onSelectModeChange: (on) => {
        if (host && (host.selection.mode === "select") !== on) {
          host.setSelectMode(on);
          renderShell();
        }
      },
      onFocusReturnFallback: () => {
        const toggle = shellEl?.querySelector?.('[data-shell-action="toggle-select"]');
        if (toggle && !toggle.disabled) {
          toggle.focus?.();
          return true;
        }
        return false;
      },
    });
    container.insertBefore
      ? container.insertBefore(inspector.inspectorEl, panelRoot)
      : container.appendChild(inspector.inspectorEl);
    const viewport = doc.getElementById?.("viewport") ?? null;
    if (viewport?.appendChild) {
      try {
        if (viewport.style && !viewport.style.position) viewport.style.position = "relative";
      } catch {
        // Overlay still renders in flow; positioning is progressive.
      }
      viewport.appendChild(inspector.overlayEl);
    }
    // Legacy read-only outline yields only while the editor mounts;
    // teardown restores it exactly (switch-off parity).
    hiddenLegacy = [...(hostPanel.children ?? [])].filter((el) => !el.hidden);
    for (const el of hiddenLegacy) el.hidden = true;
    hostPanel.appendChild(container);
    container.addEventListener?.("click", onShellClick);
    container.addEventListener?.("keydown", onShellKey);
    panelRoot.addEventListener?.("click", onPanelClick);
    const gen = generation;
    host = createStudioSectionHost({
      enabled: true,
      root: panelRoot,
      previewFrame: previewProxy,
      fetchFn,
      projectId: head.projectId,
      getAccountRef,
      onAnnouncement,
      onSettledReceipt: (settled) => forwardReceipt(gen, settled),
      // Tap overlay is available only with a real viewport to cover
      // and an addressable, supported section manifest.
      tapSelectAvailable: () => {
        const sections = host?.session.base?.manifest?.sections ?? [];
        return (
          !!doc.getElementById?.("viewport") &&
          host?.session.state !== "unsupported" &&
          (inspectorNodesFromSections(sections)?.length ?? 0) > 0
        );
      },
    });
    hostKey = `${accountRef}|${head.projectId}`;
    boundHead = { ...head };
    boundAccount = accountRef;
    renderShell();
    return true;
  }

  async function syncOnce() {
    if (disposed) return { mounted: false, reason: "disposed" };
    let head = null;
    let accountRef = null;
    try {
      head = getHead();
      accountRef = getAccountRef();
    } catch {
      head = null;
    }
    const bound =
      head &&
      typeof head.projectId === "string" &&
      head.projectId &&
      typeof head.revisionId === "string" &&
      head.revisionId &&
      typeof accountRef === "string" &&
      head.accountRef === accountRef;
    if (!bound) {
      teardown();
      return { mounted: false, reason: "no-verified-head" };
    }
    if (signalFor !== accountRef) {
      // New account context: a previous answer never carries over.
      gate.reset();
      signalFor = accountRef;
      signalOn = await gate.check({ workspaceMounted: true });
      if (disposed || getAccountRef() !== accountRef) {
        teardown();
        return { mounted: false, reason: "account-changed" };
      }
    }
    if (!signalOn) {
      teardown();
      return { mounted: false, reason: "section-editing-off" };
    }
    if (host && hostKey !== `${accountRef}|${head.projectId}`) teardown();
    if (!host && !mountIntoPanel(head, accountRef))
      return { mounted: false, reason: "no-sections-panel" };
    const key = `${accountRef}|${head.projectId}|${head.revisionId}|${head.draftVersion}`;
    if (loadedKey !== key) {
      loadedKey = key;
      await host.openProjectRevision(
        { revisionId: head.revisionId, draftVersion: head.draftVersion },
        {},
      );
      // External head move (reopen/other save): the loaded revision
      // is the new receipt base. An accepted section receipt sets
      // loadedKey itself, so it never lands here as a reload.
      boundHead = { ...head };
      boundAccount = accountRef;
      renderShell();
    }
    // Apply any stashed preview now that Sections may be visible.
    if (pendingPreview != null) previewProxy.srcdoc = pendingPreview;
    return { mounted: true, state: host.session.state };
  }

  return {
    // Idempotent; call on stage changes, project open, identity
    // settle. Concurrent calls share one run, then re-sync once so
    // a head change mid-flight is never lost.
    sync() {
      if (syncing) return syncing.then(() => this.sync());
      syncing = syncOnce().finally(() => {
        syncing = null;
      });
      return syncing;
    },
    get mounted() {
      return !!host;
    },
    get host() {
      return host;
    },
    get inspector() {
      return inspector;
    },
    leaveGuard: () => (host ? host.leaveGuard() : { blocked: false }),
    dispose() {
      disposed = true;
      gate.dispose();
      teardown();
    },
  };
}
