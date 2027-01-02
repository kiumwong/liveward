// Whole-project version restore interaction. Unmounted until the shared
// account-bound ports are available. Preview content is data for Studio's
// existing isolated preview, never HTML for a parent-document injection.

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const id = (value) => typeof value === "string" && uuid.test(value);
const valid = (head) =>
  head?.clean === true &&
  typeof head.leaseKey === "string" &&
  head.leaseKey.length > 0 &&
  id(head.projectId) &&
  id(head.revisionId) &&
  Number.isSafeInteger(head.draftVersion) &&
  head.draftVersion > 0 &&
  head.draftVersion < Number.MAX_SAFE_INTEGER;
const sameHead = (a, b) =>
  valid(a) &&
  valid(b) &&
  a.leaseKey === b.leaseKey &&
  a.projectId === b.projectId &&
  a.revisionId === b.revisionId &&
  a.draftVersion === b.draftVersion;

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonical(value[key])]),
    );
  return value;
}
function comparable(revision) {
  if (revision?.documentContractVersion === 1 && typeof revision.html === "string")
    return JSON.stringify([1, revision.html]);
  if (revision?.sectionContractVersion === 1 && Array.isArray(revision.sections))
    return JSON.stringify([
      "structured",
      canonical(revision.sections),
      canonical(revision.theme ?? null),
    ]);
  return null;
}

const copy = {
  unavailable: "This saved version is unavailable. Reopen the project and try again.",
  conflict: "A newer version exists. Reopen before restoring.",
  capacity: "Your saved-version limit has been reached. The current version is unchanged.",
  unknown: "Couldn't confirm the restore. Check its status before trying again.",
  detached: "Your account or website changed. Reopen the website to check its saved version.",
  restored: "Version restored as a new private draft.",
  pending_operation:
    "A saved change is awaiting confirmation. Reopen the website and check its status first.",
  storage_unavailable:
    "Restore is unavailable because this browser could not record the pending change. Your saved version is unchanged.",
  unsupported: "This version cannot yet be restored from Studio.",
};

export function createProjectRestoreFlow({
  getHead,
  preview,
  restore,
  readCurrent,
  readRendered,
  allowStructured = false,
  check,
  journal,
  newId = () => globalThis.crypto.randomUUID(),
}) {
  if (!journal || typeof journal.reserve !== "function" || typeof journal.clear !== "function")
    throw Error("Restore requires the existing account-bound save journal");
  let state = Object.freeze({ phase: "idle" });
  let generation = 0;
  let selected = null;
  let pending = null;

  const head = () => {
    try {
      return getHead();
    } catch {
      return null;
    }
  };
  const set = (phase, extra = {}) => (state = Object.freeze({ phase, ...extra }));
  const fail = (status) => {
    selected = null;
    pending = null;
    return set("blocked", { status, message: copy[status] ?? copy.unavailable });
  };
  const unknown = () => set("unknown", { message: copy.unknown });
  const detached = () => set("detached", { message: copy.detached });
  const isBusy = () => ["applying", "checking", "unknown", "detached"].includes(state.phase);

  async function select(sourceRevisionId) {
    if (isBusy()) return state;
    const before = head();
    if (!valid(before) || !id(sourceRevisionId) || sourceRevisionId === before.revisionId)
      return fail("unavailable");
    const captured = Object.freeze({ ...before });
    const token = ++generation;
    selected = null;
    set("loading");
    let result;
    try {
      result = await preview({ projectId: captured.projectId, sourceRevisionId });
    } catch {
      result = null;
    }
    if (token !== generation) return state;
    if (!sameHead(captured, head())) return fail("conflict");
    if (
      result?.status !== "ok" ||
      result.projectId !== captured.projectId ||
      result.sourceRevisionId !== sourceRevisionId ||
      result.revisionId !== captured.revisionId ||
      result.draftVersion !== captured.draftVersion ||
      result.revision?.id !== "rev-" + sourceRevisionId
    )
      return fail(result?.status === "conflict" ? "conflict" : "unavailable");
    let content;
    try {
      content = comparable(result.revision);
    } catch {
      return fail("unavailable");
    }
    if (content === null) return fail("unavailable");
    // The existing journal hashes the trusted Studio rendering, not a
    // conversion of structured data. Verify the exact historical manifest
    // (all fields, photos, credits and ordering) before enabling Restore.
    const structured = result.revision.sectionContractVersion === 1;
    let html = result.revision.html;
    if (structured) {
      if (!allowStructured || typeof readRendered !== "function") return fail("unsupported");
      let rendered;
      try {
        rendered = await readRendered({
          projectId: captured.projectId,
          revisionId: sourceRevisionId,
        });
      } catch {
        return token === generation ? fail("unavailable") : state;
      }
      if (token !== generation) return state;
      if (!sameHead(captured, head())) return fail("conflict");
      if (
        rendered?.status !== "ok" ||
        rendered.projectId !== captured.projectId ||
        rendered.revisionId !== sourceRevisionId ||
        rendered.revision?.id !== "rev-" + sourceRevisionId ||
        comparable(rendered.revision) !== content ||
        typeof rendered.html !== "string"
      )
        return fail("unavailable");
      html = rendered.html;
    }
    selected = { captured, sourceRevisionId, content, html, structured };
    return set("preview", {
      sourceRevisionId,
      revision: structured ? { ...result.revision, html } : result.revision,
      message: "Restore this version as a new private draft? Your saved history is kept.",
    });
  }

  function cancel() {
    if (isBusy()) return state;
    generation++;
    selected = null;
    return set("idle");
  }

  async function clearIntent(intent) {
    try {
      return (await journal.clear(intent.captured.projectId, intent.operationId)) === true;
    } catch {
      return false;
    }
  }

  async function settle(receipt) {
    const intent = pending;
    if (!intent) return unknown();
    if (!sameHead(intent.captured, head())) return detached();
    if (
      !id(receipt?.revisionId) ||
      receipt.revisionId === intent.captured.revisionId ||
      receipt.revisionId === intent.sourceRevisionId ||
      receipt.draftVersion !== intent.captured.draftVersion + 1
    )
      return unknown();
    let current;
    try {
      current = await readCurrent(intent.captured.projectId);
    } catch {
      return unknown();
    }
    if (!sameHead(intent.captured, head())) return detached();
    if (
      current?.status !== "ok" ||
      current.projectId !== intent.captured.projectId ||
      current.revisionId !== receipt.revisionId ||
      current.draftVersion !== receipt.draftVersion ||
      current.revision?.id !== "rev-" + receipt.revisionId
    )
      return unknown();
    try {
      if (comparable(current.revision) !== intent.content) return unknown();
    } catch {
      return unknown();
    }
    let renderedHtml = null;
    if (intent.structured) {
      let rendered;
      try {
        rendered = await readRendered({
          projectId: current.projectId,
          revisionId: current.revisionId,
        });
      } catch {
        return unknown();
      }
      if (!sameHead(intent.captured, head())) return detached();
      if (
        rendered?.status !== "ok" ||
        rendered.projectId !== current.projectId ||
        rendered.revisionId !== current.revisionId ||
        rendered.revision?.id !== "rev-" + current.revisionId ||
        comparable(rendered.revision) !== intent.content ||
        rendered.html !== intent.html
      )
        return unknown();
      renderedHtml = rendered.html;
    }
    if (!(await clearIntent(intent))) return unknown();
    if (!sameHead(intent.captured, head())) return detached();
    pending = null;
    selected = null;
    return set("restored", {
      projectId: current.projectId,
      revisionId: current.revisionId,
      draftVersion: current.draftVersion,
      revision: intent.structured ? { ...current.revision, html: renderedHtml } : current.revision,
      message: copy.restored,
    });
  }

  async function confirm() {
    if (state.phase !== "preview" || !selected) return state;
    if (!sameHead(selected.captured, head())) return fail("conflict");
    const operationId = newId();
    if (!id(operationId)) return fail("unavailable");
    pending = { ...selected, operationId };
    const intent = pending;
    set("applying");
    // Use the same five-field, project-keyed reservation as ordinary Save.
    // Only a digest of the retained HTML is persisted, never HTML or source
    // metadata. After reload, existing Save Check reconciles the operation
    // read-only; it does not infer that this was a Restore or replay a write.
    let reserved;
    try {
      const digest = await globalThis.crypto.subtle.digest(
        "SHA-256",
        new globalThis.TextEncoder().encode(intent.html),
      );
      const contentHash = [...new Uint8Array(digest)]
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join("");
      if (!sameHead(intent.captured, head())) return detached();
      reserved = await journal.reserve({
        projectId: intent.captured.projectId,
        operationId,
        baseRevisionId: intent.captured.revisionId,
        draftVersion: intent.captured.draftVersion,
        contentHash,
      });
    } catch {
      return sameHead(intent.captured, head()) ? fail("storage_unavailable") : detached();
    }
    if (reserved !== true)
      return sameHead(intent.captured, head()) ? fail("pending_operation") : detached();
    if (!sameHead(intent.captured, head())) {
      await clearIntent(intent);
      return detached();
    }
    let result;
    try {
      result = await restore({
        projectId: intent.captured.projectId,
        sourceRevisionId: intent.sourceRevisionId,
        operationId,
        baseRevisionId: intent.captured.revisionId,
        draftVersion: intent.captured.draftVersion,
      });
    } catch {
      return unknown();
    }
    if (!sameHead(intent.captured, head())) return detached();
    if (result?.status === "ok") return settle(result);
    if (
      [
        "conflict",
        "capacity",
        "source_unavailable",
        "not_found",
        "invalid",
        "already_current",
      ].includes(result?.status)
    ) {
      if (!(await clearIntent(intent))) return unknown();
      if (!sameHead(intent.captured, head())) return detached();
      return fail(
        result.status === "capacity" || result.status === "conflict"
          ? result.status
          : "unavailable",
      );
    }
    return unknown();
  }

  async function checkStatus() {
    if (state.phase !== "unknown" || !pending || typeof check !== "function") return state;
    if (!sameHead(pending.captured, head())) return detached();
    const intent = pending;
    set("checking");
    let result;
    try {
      result = await check({
        projectId: intent.captured.projectId,
        operationId: intent.operationId,
      });
    } catch {
      return unknown();
    }
    if (!sameHead(intent.captured, head())) return detached();
    // Not recorded is only an observation. Never start another write here.
    if (result?.status !== "recorded") return unknown();
    return settle(result);
  }

  return Object.freeze({ getState: () => state, select, cancel, confirm, checkStatus });
}
