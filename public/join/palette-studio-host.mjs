// #68 palette — Studio sync host (Kevin, 2026-12-29).
//
// The palette counterpart of section-studio-host.mjs: mounts the real
// palette-studio module (injected by studio-join, byte-pinned
// 338bf478…ed08bd6) into the existing #paletteStudio container in the
// Design panel, through palette-host.mjs, ONLY when the SAME
// section-config signal answers strict true and a verified canonical
// head is open. Never a second flag: signal off / no head / sign-out
// leaves legacy Studio (read-only #paletteList + hint) untouched and
// makes no palette call. Legacy/token HTML edits for real via the
// bound save client; structured sites reopen as unsupported_revision
// and the panel says so honestly with zero saves.
import { createPaletteHost } from "./palette-host.mjs";
import { createSectionSignalGate } from "../section-signal-gate.mjs";
import { loadSectionEditingFlag } from "../studio-section-config-client.mjs";

export function createPaletteStudioHost({
  document: doc,
  fetchFn,
  getHead,
  getAccountRef,
  createPaletteStudio,
  mountPalettePanel,
  client,
  onPreviewFrame,
  headUpdatePort,
  isDirty = () => false,
  storageBackend = null,
  onPalettePreviewStarted = null,
  onError = null,
  loadFlag = loadSectionEditingFlag,
} = {}) {
  if (!doc || typeof getHead !== "function" || typeof getAccountRef !== "function")
    throw new TypeError("palette-studio-host: pass { document, fetchFn, getHead, getAccountRef }");
  if (typeof createPaletteStudio !== "function" || typeof mountPalettePanel !== "function")
    throw new TypeError("palette-studio-host: inject the real palette-studio entry points");
  if (!client?.reopen || !client?.save || !client?.check)
    throw new TypeError("palette-studio-host: pass the bound palette client bridge");
  if (typeof onPreviewFrame !== "function" || typeof headUpdatePort !== "function")
    throw new TypeError("palette-studio-host: pass { onPreviewFrame, headUpdatePort }");

  const gate = createSectionSignalGate({ loadFlag, fetchFn });
  let host = null; // palette-host, constructed lazily once root exists
  let signalFor = null;
  let signalOn = false;
  let loadedKey = null; // account|project|revision|draftVersion palette last opened on
  let disposed = false;
  let syncing = null;

  const ensureHost = () => {
    if (host) return host;
    const root = doc.getElementById?.("paletteStudio") ?? null;
    if (!root || typeof root.addEventListener !== "function") return null;
    host = createPaletteHost({
      createPaletteStudio,
      mountPalettePanel,
      client,
      root,
      hintElement: doc.getElementById?.("paletteHint") ?? null,
      onPreviewFrame,
      // Palette's own Apply advances the canonical head through the
      // same port family section receipts use; remember the new key
      // so the next sync does not re-open palette as if an external
      // writer had moved the head.
      headUpdatePort: (applied) => {
        const result = headUpdatePort(applied);
        if (result?.action === "accept") {
          const accountRef = getAccountRef();
          const head = getHead();
          if (accountRef && head)
            loadedKey = `${accountRef}|${head.projectId}|${head.revisionId}|${head.draftVersion}`;
        }
        return result;
      },
      isDirty,
      storageBackend,
      onPalettePreviewStarted,
      onError,
    });
    return host;
  };

  // ChatGPT #267 review: the head captured before an await (flag check
  // or mount/reopen) may be closed/switched within the same account
  // while that await is pending. Re-read and require the exact same
  // account/project/revision/draftVersion before mounting or keeping
  // a mounted palette; otherwise tear down and open nothing stale.
  const headStillCurrent = (expectedHead, expectedAccountRef) => {
    if (disposed) return false;
    let currentHead = null;
    let currentAccountRef = null;
    try {
      currentHead = getHead();
      currentAccountRef = getAccountRef();
    } catch {
      return false;
    }
    return (
      currentAccountRef === expectedAccountRef &&
      currentHead !== null &&
      typeof currentHead === "object" &&
      currentHead.accountRef === expectedAccountRef &&
      currentHead.projectId === expectedHead.projectId &&
      currentHead.revisionId === expectedHead.revisionId &&
      currentHead.draftVersion === expectedHead.draftVersion
    );
  };
  const staleHead = () => {
    host?.teardown("head-changed");
    loadedKey = null;
    return { mounted: false, reason: "head-changed" };
  };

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
      host?.teardown("no-verified-head");
      loadedKey = null;
      return { mounted: false, reason: "no-verified-head" };
    }
    if (signalFor !== accountRef) {
      gate.reset();
      signalFor = accountRef;
      signalOn = await gate.check({ workspaceMounted: true });
      if (!headStillCurrent(head, accountRef)) return staleHead();
    }
    if (!signalOn) {
      // Gate-off touches nothing: palette-host mount({gateOn:false})
      // is only called on a host that already exists (was mounted);
      // a never-mounted palette constructs nothing at all.
      if (host) await host.mount({ gateOn: false });
      loadedKey = null;
      return { mounted: false, reason: "section-editing-off" };
    }
    if (!headStillCurrent(head, accountRef)) return staleHead();
    const paletteHost = ensureHost();
    if (!paletteHost) return { mounted: false, reason: "no-palette-root" };
    const result = await paletteHost.mount({
      gateOn: true,
      projectId: head.projectId,
      sessionKey: accountRef,
    });
    // Mount/reopen was async: if the project closed or switched while
    // it was pending, do not keep (or render as current) the stale
    // project. Teardown clears the panel and restores legacy hint.
    if (!headStillCurrent(head, accountRef)) return staleHead();
    const key = `${accountRef}|${head.projectId}|${head.revisionId}|${head.draftVersion}`;
    if (result.mounted && result.reused && loadedKey !== null && loadedKey !== key) {
      // Head moved under a mounted palette (section Apply/Undo,
      // reopen, other save): re-open fresh so palette never previews
      // or CASes from stale bytes. Locked panels queue the refresh.
      await paletteHost.notifySectionApplied();
      if (!headStillCurrent(head, accountRef)) return staleHead();
    }
    if (result.mounted) loadedKey = key;
    paletteHost.refreshDirty();
    return { mounted: result.mounted, reason: result.reason ?? "mounted", view: result.view };
  }

  return Object.freeze({
    sync() {
      if (syncing) return syncing.then(() => this.sync());
      syncing = syncOnce().finally(() => {
        syncing = null;
      });
      return syncing;
    },
    get mounted() {
      return host?.getState().mounted ?? false;
    },
    get host() {
      return host;
    },
    beforeSectionPreview: () => host?.beforeSectionPreview(),
    sectionPreviewEnded: () => host?.sectionPreviewEnded(),
    notifySectionApplied: async () => {
      const result = (await host?.notifySectionApplied()) ?? {
        refreshed: false,
        reason: "not-mounted",
      };
      // The section receipt already advanced the canonical head;
      // adopt its key so sync does not refresh a second time.
      const accountRef = getAccountRef();
      const head = getHead();
      if (accountRef && head)
        loadedKey = `${accountRef}|${head.projectId}|${head.revisionId}|${head.draftVersion}`;
      return result;
    },
    // Section Apply/Undo/Redo receipt moved the head; adopt its key
    // without reopening the palette (section sites are unsupported
    // for colour editing, and a reopen would churn the shared
    // adapter selection mid-edit, Dot HOLD #347).
    adoptHeadKey() {
      const accountRef = getAccountRef();
      const head = getHead();
      if (accountRef && head && head.accountRef === accountRef)
        loadedKey = `${accountRef}|${head.projectId}|${head.revisionId}|${head.draftVersion}`;
    },
    refreshDirty: () => host?.refreshDirty() ?? false,
    dispose() {
      disposed = true;
      gate.dispose();
      host?.teardown("dispose");
      loadedKey = null;
    },
  });
}
