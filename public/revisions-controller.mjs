// #184/V0.5.9 revision-history + restore controller (local prep,
// 2026-12-17 20:01 ET). Pure logic: no network/storage/timers/secrets.
// Invariants: restore NEVER rewrites history — it creates a NEW revision
// whose source is the exact chosen revision, CAS-based on the current
// head; a stale list (head moved since fetch) cannot restore; dirty /
// conflict / quarantined autosave states block restore so local work is
// never silently discarded; cross-project/foreign revisions fail closed
// identically to missing (no existence leak).
// Round 47: throwing accessors / revoked proxies fail closed here too
// (rounds 43-46 did bound-request/bound-session/workspace-session/
// autosave). Previously a throwing getter on input/row/model/opts/
// plan/result crashed listModel/restorePlan/settleRestore instead of
// refusing — a crash mid-restore leaves the mount with no blocked/
// refetch decision. Every export snapshots fields once through get();
// unreadable reads as malformed/null/refetch, and snapshot-once closes
// getter TOCTOU (checked value is the value used, incl. isCurrent
// derived from revision, never trusted from the row).
const int = (v) => Number.isInteger(v) && v >= 0;
const str = (v) => typeof v === "string" && v.length > 0;
const UNREADABLE = Symbol("unreadable");
function get(obj, key) {
  if (!obj || typeof obj !== "object") return undefined;
  try {
    return obj[key];
  } catch {
    return UNREADABLE;
  }
}
function isArr(v) {
  try {
    return Array.isArray(v);
  } catch {
    return false;
  }
}

// revisions: [{revision, createdAt}] as returned by server for THIS project.
// Returns null (fail closed) on any malformed/duplicate/non-monotonic input.
export function listModel(input) {
  const projectId = get(input, "projectId");
  const headRevision = get(input, "headRevision");
  const revisions = get(input, "revisions");
  if (!str(projectId) || !int(headRevision) || !isArr(revisions)) return null;
  const seen = new Set();
  const revs = [];
  try {
    for (const r of revisions) {
      const revision = get(r, "revision");
      if (
        !r ||
        typeof r !== "object" ||
        !int(revision) ||
        revision > headRevision ||
        seen.has(revision)
      )
        return null;
      seen.add(revision);
      revs.push(revision);
    }
  } catch {
    return null;
  }
  if (headRevision > 0 && !seen.has(headRevision)) return null; // head must be listed
  const rows = revs
    .sort((a, b) => b - a)
    .map((revision) =>
      Object.freeze({
        revision,
        isCurrent: revision === headRevision,
        // Current revision is not restorable (no-op would mint a duplicate).
        canRestore: revision !== headRevision,
        label:
          revision === headRevision ? `Revision ${revision} (current)` : `Revision ${revision}`,
      }),
    );
  return Object.freeze({ projectId, headRevision, rows: Object.freeze(rows) });
}

const block = (reason) => ({ action: "blocked", reason });

// Plan a restore. autosaveStatus is the autosave-controller status;
// fetchedHead is the head the list was fetched at, liveHead the newest
// known head — mismatch means the list is stale and must be refetched.
export function restorePlan(model, opts) {
  const sourceRevision = get(opts, "sourceRevision");
  const autosaveStatus = get(opts, "autosaveStatus");
  const liveHead = get(opts, "liveHead");
  const projectId = get(model, "projectId");
  const headRevision = get(model, "headRevision");
  const rowsIn = get(model, "rows");
  // A malformed/forged model (missing rows, junk row entries, non-token
  // project/head) fails closed — never throws into the mount.
  if (
    !model ||
    typeof model !== "object" ||
    !str(projectId) ||
    !int(headRevision) ||
    !isArr(rowsIn) ||
    !int(sourceRevision) ||
    !int(liveHead)
  )
    return block("malformed");
  const rows = [];
  try {
    for (const r of rowsIn) {
      const revision = get(r, "revision");
      if (!r || typeof r !== "object" || !int(revision)) return block("malformed");
      rows.push(revision);
    }
  } catch {
    return block("malformed");
  }
  if (liveHead !== headRevision) return block("stale_list_refetch");
  if (autosaveStatus === "quarantined") return block("quarantined");
  if (autosaveStatus === "conflict") return block("conflict_unresolved");
  if (
    autosaveStatus === "dirty" ||
    autosaveStatus === "saving" ||
    autosaveStatus === "offline" ||
    autosaveStatus === "error"
  )
    return block("unsaved_changes"); // save or discard first, explicitly
  if (autosaveStatus !== "clean") return block("malformed");
  if (!rows.includes(sourceRevision)) return block("not_found"); // foreign/missing indistinguishable
  if (sourceRevision === headRevision) return block("already_current");
  return {
    action: "send",
    reason: "ok",
    // CAS: server must reject if head moved past baseRevision (409 ->
    // autosave conflict flow), and mint head+1 with source recorded.
    request: Object.freeze({
      projectId,
      baseRevision: headRevision,
      sourceRevision,
      createsNewRevision: true,
      rewritesHistory: false,
    }),
    confirmCopy: `Restore revision ${sourceRevision}? This creates a new revision; revision ${headRevision} stays in history and can be restored back.`,
  };
}

// Settle a restore result. Only an ack minting exactly base+1 (or a
// higher server revision with source echo) is accepted; anything else
// is outcome-unknown — caller must refetch, never assume success/failure.
export function settleRestore(plan, result) {
  const request = get(plan, "request");
  const baseRevision = get(request, "baseRevision");
  const sourceRevision = get(request, "sourceRevision");
  if (
    !plan ||
    typeof plan !== "object" ||
    get(plan, "action") !== "send" ||
    !result ||
    typeof result !== "object" ||
    !request ||
    typeof request !== "object" ||
    !int(baseRevision) ||
    !int(sourceRevision)
  )
    return { action: "refetch", reason: "malformed" };
  const kind = get(result, "kind");
  if (kind === "restored") {
    const revision = get(result, "revision");
    if (
      !int(revision) ||
      revision <= baseRevision ||
      get(result, "sourceRevision") !== sourceRevision
    )
      return { action: "refetch", reason: "bad_ack" };
    return {
      action: "reload",
      reason: "restored",
      newHeadRevision: revision,
      undo: Object.freeze({ sourceRevision: baseRevision }),
    }; // restore-back = undo
  }
  if (kind === "conflict") return { action: "refetch", reason: "head_moved" };
  if (kind === "unauthorized") return { action: "quarantine", reason: "unauthorized" };
  return { action: "refetch", reason: "outcome_unknown" }; // offline/error/unknown
}
