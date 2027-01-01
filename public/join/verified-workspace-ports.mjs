import { createDurableCreationPort } from "./creation-recovery.mjs";
import { clearGeneratedSections, generatedSectionsFor } from "../section-generated.mjs";
// Explicit local composition only. The staged graph is derived from #213
// canonical sources; no production static packaging or flag activation.
export function createVerifiedWorkspacePorts({
  mode,
  generated,
  fetchFn,
  hide,
  readIndexedDB,
  allowTransfer,
  allowRollingTransfer,
  allowBriefTransfer,
  name,
  rollingAutosave = false,
} = {}) {
  if (
    (mode !== "test" && !(typeof mode === "symbol" && mode === generated?.productionMode)) ||
    typeof fetchFn !== "function" ||
    typeof hide !== "function" ||
    typeof readIndexedDB !== "function" ||
    typeof allowTransfer !== "function" ||
    typeof allowBriefTransfer !== "function" ||
    ![
      "createStudioBindingReader",
      "createStudioBindingController",
      "captureBoundWorkspaceClient",
    ].every((k) => typeof generated?.[k] === "function")
  )
    throw Error("Explicit staged workspace ports required");
  const prefix = mode === "test" ? "lw-test-" : "lw-workspace-v1-";
  const journalName = name ?? prefix + "workspace-receipts";
  const controller = generated.createStudioBindingController({
    mode,
    hide,
    readBinding: generated.createStudioBindingReader({ mode, transport: fetchFn }),
  });
  let pending = null;
  let paused = false;
  let signedOut = false;
  let refreshEpoch = 0;
  const getIdentity = () => {
    const verified = controller.readIdentity();
    return verified ? Object.freeze({ ...verified, verified: true }) : null;
  };
  const refresh = () => {
    if (paused || signedOut) return Promise.resolve(null);
    if (pending) return pending;
    const task = controller.refresh().then(() => getIdentity());
    pending = task;
    void task
      .finally(() => {
        if (pending === task) pending = null;
      })
      .catch(() => {});
    return task;
  };
  const creation = createDurableCreationPort({
    captureLease: () =>
      generated.captureBoundWorkspaceClient({
        mode,
        controller,
        transport: fetchFn,
        readIndexedDB,
        name: prefix + "creation-receipts",
        allowTransfer,
        allowBriefTransfer,
      }),
    allowBriefTransfer,
  });
  return Object.freeze({
    getIdentity,
    refreshState: () => ({ epoch: refreshEpoch, paused: paused || signedOut, inFlight: !!pending }),
    createDurably: creation.create,
    readCreationPending: creation.readPending,
    refresh,
    invalidate() {
      refreshEpoch++;
      pending = null;
      controller.invalidate();
    },
    pause() {
      refreshEpoch++;
      paused = true;
      pending = null;
      controller.invalidate();
    },
    resume() {
      if (!signedOut) paused = false;
    },
    signOut() {
      clearGeneratedSections();
      refreshEpoch++;
      signedOut = true;
      paused = true;
      pending = null;
      controller.invalidate();
    },
    dispose() {
      refreshEpoch++;
      paused = true;
      pending = null;
      controller.dispose();
    },
    captureClient: () =>
      generated.captureBoundWorkspaceClient({
        mode,
        controller,
        transport: fetchFn,
        readIndexedDB,
        name: journalName,
        allowTransfer,
        allowRollingTransfer,
        allowBriefTransfer,
        // #69: an unchanged section-based Create page keeps its sections.
        sectionsFor: generatedSectionsFor,
        rollingAutosave: rollingAutosave === true,
      }),
    currentBuffer: () => controller.current(),
  });
}

// Synchronous browser lifecycle fencing. Visibility/focus hints are not
// identity authority: every resume reads the same verified controller.
export function connectVerifiedWorkspaceLifecycle({
  ports,
  doc,
  win,
  logout,
  refresh,
  start = false,
  // True only while Create is making a new website. Looking at another tab then keeps the
  // verified lease, so the answer can still be applied; Create re-reads the binding before
  // applying, and the return always starts a fresh check. Navigation, leaving the page and
  // signing out fence, hidden or not. onKept lets the host cover the view until that check.
  keepWhileHidden = () => false,
  onKept = () => {},
}) {
  let epoch = 0,
    pending = null,
    pendingEpoch = -1,
    startedEpoch = -1,
    queued = false,
    pageHidden = false,
    terminal = false;
  const visible = () => !terminal && !pageHidden && doc?.visibilityState !== "hidden";
  const pause = () => {
    if (terminal) return;
    epoch++;
    queued = false;
    ports.pause(); // synchronously fence identity/storage/paint
  };
  const resume = () => {
    if (!visible()) return;
    ports.resume();
    if (pending) {
      // Coalesce focus/pageshow/visibility hints in one identity epoch.
      // A new epoch needs exactly one fresh refresh after the previous
      // one drains. It is never allowed to authorize stale results.
      if (pendingEpoch !== epoch) queued = true;
      return pending;
    }
    const currentEpoch = epoch;
    pendingEpoch = currentEpoch;
    const current = () => visible() && epoch === currentEpoch;
    // Set the in-flight latch before invoking any user/transport callback.
    const task = Promise.resolve().then(() => {
      if (!current()) return null;
      startedEpoch = currentEpoch;
      return refresh(current);
    });
    pending = task;
    void task
      .catch(() => {})
      .finally(() => {
        if (pending !== task) return;
        pending = null;
        startedEpoch = -1;
        if (queued && visible()) {
          queued = false;
          resume();
        }
      })
      .catch(() => {});
    return task;
  };
  const visibility = () => {
    if (doc?.visibilityState !== "hidden") resume();
    else if (keepWhileHidden() === true) {
      epoch++; // a check that started before the tab was hidden cannot vouch for the return
      queued = false;
      onKept();
    } else pause();
  };
  // pagehide is independent of visibilityState (BFCache/Back navigation).
  // Only pageshow can release that fence, not a stray visible/focus hint.
  const pagehide = () => {
    if (terminal) return;
    pageHidden = true;
    pause();
  };
  const navigation = () => {
    if (!visible()) {
      // A hidden tab normally has no lease left. One kept for a running Create ends here.
      if (!terminal && (ports.getIdentity?.() || ports.refreshState?.().inFlight)) pause();
      return;
    }
    // A real navigation can arrive without pagehide, including while an
    // earlier lifecycle list is held. Invalidate a live lease synchronously;
    // a second hint while it is already fenced shares the pending refresh.
    // Do not let a prior read repaint the account after the navigation.
    // A started binding GET can contain a pre-navigation identity even
    // before it establishes a lease. Fence that epoch as well. Same-turn
    // initial hints before dispatch and hints while a prior epoch drains
    // share the next read.
    if (
      ports.getIdentity?.() ||
      ports.refreshState?.().inFlight ||
      (pending && startedEpoch === epoch)
    )
      pause();
    resume();
  };
  const pageshow = () => {
    if (terminal) return;
    pageHidden = false;
    navigation();
  };
  const signOut = () => {
    if (terminal) return;
    terminal = true;
    epoch++;
    queued = false;
    ports.signOut();
  };
  win?.addEventListener?.("pagehide", pagehide);
  win?.addEventListener?.("pageshow", pageshow);
  win?.addEventListener?.("popstate", navigation);
  win?.addEventListener?.("focus", resume);
  doc?.addEventListener?.("visibilitychange", visibility);
  logout?.addEventListener?.("click", signOut, true);
  const disconnect = () => {
    terminal = true;
    epoch++;
    queued = false;
    win?.removeEventListener?.("pagehide", pagehide);
    win?.removeEventListener?.("pageshow", pageshow);
    win?.removeEventListener?.("popstate", navigation);
    win?.removeEventListener?.("focus", resume);
    doc?.removeEventListener?.("visibilitychange", visibility);
    logout?.removeEventListener?.("click", signOut, true);
  };
  // Bootstrap may request the first read through the same event latch so
  // initial pageshow/focus cannot start a second identity/list/quota chain.
  // Lets a caller wait until the lifecycle read that is running (and the one queued behind it)
  // has settled, so a check made afterwards is not racing a focus refresh.
  const whenIdle = async () => {
    for (let i = 0; i < 3 && pending; i++) await pending.catch(() => {});
  };
  return Object.assign(disconnect, { initial: start ? resume() : null, whenIdle, recheck: resume });
}
