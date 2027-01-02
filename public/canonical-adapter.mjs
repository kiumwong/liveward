// Studio mount <-> canonical captured client (#204 be926b7d) adapter shim.
// Local prep only (Dec 21). Flags default-off; publishing/FE-1 always off
// here. No fetch of its own: every network/storage effect goes through the
// injected captureBoundWorkspaceClient(...) lease. Fail-closed: any shape
// the canonical client does not offer (create/brief/rename/delete/restore)
// returns unsupported and sends nothing. Integer revision IDs are never
// synthesized from UUIDs (ChatGPT decision 7913346605); the mount model
// must learn revisionId+draftVersion — see report asks.

import { createProjectRestoreClient } from "./project-restore-client.mjs";

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const isId = (v) => typeof v === "string" && UUID_V4.test(v);
const isVersion = (v) => Number.isSafeInteger(v) && v >= 0 && v < Number.MAX_SAFE_INTEGER;
// Bounds (defence-in-depth placeholders — confirm caps with Dot):
export const ADAPTER_HTML_MAX = 1_000_000;
export const ADAPTER_TITLE_MAX = 500;
export const ADAPTER_LIST_MAX = 500;
export const ADAPTER_HISTORY_MAX = 500;
const isTitle = (v) =>
  v === null ||
  v === undefined ||
  (typeof v === "string" &&
    v.length <= ADAPTER_TITLE_MAX &&
    // No control chars or bidi overrides: titles paint in the dashboard
    // and must not spoof neighbouring text.
    ![...v].some((c) => {
      const n = c.codePointAt(0);
      return (
        n <= 0x1f ||
        n === 0x7f ||
        n === 0x00ad ||
        n === 0x061c ||
        n === 0x180e ||
        (n >= 0x200b && n <= 0x200f) ||
        (n >= 0x202a && n <= 0x202e) ||
        (n >= 0x2060 && n <= 0x2069) ||
        n === 0xfeff
      );
    }));
const blocked = (extra = {}) => ({ action: "blocked", reason: "malformed_payload", ...extra });

const ADAPTER_OFF_FEATURES = [
  "guest",
  "guestGeneration",
  "guest_generation",
  "sectionEditing",
  "section_editing",
  "publishing",
  "publish",
  "billing",
  "payments",
  "aiPhotos",
  "ai_photos",
  "guestGenerationEnabled",
  "guestAccess",
  "sectionEditingEnabled",
  "publishingEnabled",
  "billingEnabled",
  "aiPhotosEnabled",
  "aiImageGeneration",
  "ai_image_generation",
  "guest_mode",
  "enable_guest",
  "enableGuest",
  "enableGuestGeneration",
  "ai_images",
  "aiImages",
  "subscriptionsEnabled",
  "subscriptions",
  "section_editing_enabled",
  "publish_enabled",
  "publishing_enabled",
  "billing_enabled",
  "ai_photos_enabled",
  "enablePublishing",
  "allowGuestGeneration",
  "aiPhotoGeneration",
  "paymentsEnabled",
  "checkoutEnabled",
  "customDomainEnabled",
  "customDomainsEnabled",
];
const normKey = (k) =>
  String(k)
    .toLowerCase()
    .replace(/[-_\s]/g, "");
const OFF_FEATURE_KEYS = new Set(ADAPTER_OFF_FEATURES.map(normKey));
export const adapterEnabled = (flags = {}) => {
  try {
    if (!flags || typeof flags !== "object" || Array.isArray(flags)) return false;
    // Nested/array off-feature claims refuse, any case/separator spelling.
    const seen = new Set();
    const stack = [flags];
    while (stack.length) {
      const c = stack.pop();
      if (!c || typeof c !== "object" || seen.has(c)) continue;
      seen.add(c);
      for (const k of ADAPTER_OFF_FEATURES) if (k in c && c[k] !== false) return false;
      for (const [k, v] of Object.entries(c)) {
        if (OFF_FEATURE_KEYS.has(normKey(k)) && v !== false) return false;
        if (v && typeof v === "object") stack.push(v);
      }
    }
    const pair = (x, y) =>
      (x in flags || y in flags) &&
      (!(x in flags) || flags[x] === true) &&
      (!(y in flags) || flags[y] === true);
    return (
      pair("workspaceMountEnabled", "WORKSPACE_MOUNT_ENABLED") &&
      pair("canonicalClientEnabled", "CANONICAL_CLIENT_ENABLED")
    );
  } catch {
    return false;
  }
};

// Canonical status -> mount vocabulary. Unknown statuses fail closed.
export function mapStatus(status) {
  switch (status) {
    case "ok":
    case "empty":
    case "confirmed":
      return { action: "accept", reason: status };
    case "session_changed":
      return {
        action: "discard",
        reason: "session_changed",
        hideDraft: true,
        quarantineBuffers: true,
      };
    case "session_ended":
      return { action: "discard", reason: "signed_out", hideDraft: true, quarantineBuffers: true };
    case "stale_history":
      return { action: "discard", reason: "stale_history" };
    case "stale_base":
    case "conflict":
      return { action: "conflict", reason: "conflict" };
    case "newer_revision":
      return { action: "conflict", reason: "newer_revision" };
    case "outcome_unconfirmed":
    case "pending_operation":
    case "not_recorded": // Dot 7934595139: Check-only, no resend, never not_saved
      // Original receipt unresolved: block ALL new Save dispatch, Check only.
      return { action: "unknown", reason: "unknown_receipt_pending", unknown: true };
    case "storage_unavailable":
      return { action: "blocked", reason: "storage_unavailable" };
    case "local_only":
      return { action: "blocked", reason: "local_only" };
    case "busy":
      return { action: "blocked", reason: "busy" };
    case "not_found":
      return { action: "blocked", reason: "not_found" };
    case "capacity":
      return { action: "blocked", reason: "capacity" };
    case "rolling_resolution_required":
      return { action: "blocked", reason: "rolling_resolution_required" };
    case "unsupported_revision":
      return { action: "blocked", reason: "unsupported_revision" };
    case "not_saved":
      return { action: "retry_allowed", reason: "not_saved" };
    case "no_pending_operation":
      return { action: "none", reason: "no_pending_operation" };
    case "disabled":
      return { action: "blocked", reason: "disabled" };
    case "invalid":
      return { action: "blocked", reason: "invalid" };
    default:
      return { action: "blocked", reason: "malformed_payload" };
  }
}

// list(): {status:'ok',projects:[{id,title,inputVersion,revisionId}]}
// Mount paints p.projectId/p.title; baseRevision is NOT derivable (no
// draftVersion in summary) — open() must reopen() before edit/save.
export function adaptList(result) {
  try {
    const status = result?.status;
    const rawProjects = result?.projects;
    if (status !== "ok" || !Array.isArray(rawProjects))
      return { ...mapStatus(status), projects: null };
    if (rawProjects.length > ADAPTER_LIST_MAX) return blocked({ projects: null });
    const seen = new Set();
    const projects = [];
    for (const p of rawProjects) {
      // Snapshot fields exactly once (getter TOCTOU cannot validate
      // as one title/version and paint another).
      const pid = p?.id,
        title = p?.title,
        revisionId = p?.revisionId,
        inputVersion = p?.inputVersion,
        publicationState = p?.publicationState;
      if (
        !isId(pid) ||
        seen.has(pid) ||
        typeof title !== "string" ||
        !isTitle(title) ||
        !(revisionId === null || isId(revisionId)) ||
        !isVersion(inputVersion) ||
        inputVersion === 0 ||
        title.trim() === "" ||
        (publicationState !== undefined &&
          !["private", "published", "unpublished_changes", "unconfirmed"].includes(
            publicationState,
          ))
      )
        return blocked({ projects: null });
      seen.add(pid);
      projects.push(
        Object.freeze({
          projectId: pid,
          title,
          inputVersion,
          revisionId,
          ...(publicationState !== undefined ? { publicationState } : {}),
          draftVersion: null, // unknown until reopen/history; never guess
          baseRevision: null, // legacy integer model cannot be fed from UUIDs
        }),
      );
    }
    return { action: "accept", reason: "ok", projects };
  } catch {
    return blocked({ projects: null });
  }
}

// reopen(): ok|empty|unsupported_revision with project{...draftVersion,
// revisionId, revision:{id:'rev-'+uuid,documentContractVersion,html}|null}
export function adaptReopen(result, projectId) {
  try {
    const status = result?.status;
    const mapped = mapStatus(status);
    if (!["ok", "empty", "unsupported_revision"].includes(status))
      return { ...mapped, project: null };
    const p = result.project;
    // Snapshot fields exactly once (getter TOCTOU cannot swap html).
    const pid = p?.id,
      title = p?.title,
      revisionId = p?.revisionId,
      draftVersion = p?.draftVersion,
      revision = p?.revision,
      structured = p?.structured;
    if (
      !p ||
      pid !== projectId ||
      !isVersion(draftVersion) ||
      typeof title !== "string" ||
      !isTitle(title) ||
      title.trim() === ""
    )
      return blocked({ project: null });
    if (status === "empty") {
      if (revisionId !== null || draftVersion !== 0 || revision !== null)
        return blocked({ project: null });
      return {
        action: "accept",
        reason: "empty",
        project: Object.freeze({
          projectId,
          title,
          revisionId: null,
          draftVersion: 0,
          html: "",
        }),
      };
    }
    if (!isId(revisionId) || draftVersion === 0) return blocked({ project: null });
    if (status === "unsupported_revision")
      return {
        ...mapped,
        project: Object.freeze({ projectId, revisionId, draftVersion, html: null }),
      };
    const revId = revision?.id;
    const contract = revision?.documentContractVersion;
    const html = revision?.html;
    if (
      contract !== 1 ||
      revId !== "rev-" + revisionId ||
      typeof html !== "string" ||
      html.length === 0 ||
      html.length > ADAPTER_HTML_MAX
    )
      return blocked({ project: null });
    return {
      action: "accept",
      reason: "ok",
      project: Object.freeze({
        projectId,
        title,
        revisionId,
        draftVersion,
        html,
        // #69: a section-based page, changed only through section editing.
        ...(structured === true ? { structured: true } : {}),
      }),
    };
  } catch {
    return blocked({ project: null });
  }
}

// history(id, minimumDraftVersion): ok payload is exactly the mount's
// adaptHistory UUID form. stale_history/session_changed paint nothing.
export function adaptHistoryResult(result, projectId) {
  try {
    const status = result?.status;
    if (status !== "ok") return { ...mapStatus(status), stale: true, payload: null };
    const rProjectId = result.projectId;
    const rRevisionId = result.revisionId;
    const rDraftVersion = result.draftVersion;
    const rawRevisions = result.revisions;
    if (
      rProjectId !== projectId ||
      !isVersion(rDraftVersion) ||
      !Array.isArray(rawRevisions) ||
      rawRevisions.length > ADAPTER_HISTORY_MAX ||
      !(rDraftVersion === 0 ? rRevisionId === null && rawRevisions.length === 0 : isId(rRevisionId))
    )
      return blocked({ stale: true, payload: null });
    const seenRev = new Set();
    const seenVer = new Set();
    const revisions = [];
    for (const r of rawRevisions) {
      // Snapshot known fields exactly once; extra/nested caller
      // objects never pass through (post-accept mutation cannot spoof).
      const rawId = r?.revisionId ?? r?.id,
        draftVersion = r?.draftVersion,
        createdAt = r?.createdAt,
        title = r?.title,
        html = r?.html;
      const rid = typeof rawId === "string" && rawId.startsWith("rev-") ? rawId.slice(4) : rawId;
      if (
        !r ||
        typeof r !== "object" ||
        !isId(rid) ||
        seenRev.has(rid) ||
        // Every entry is a real revision: version 1..head required
        // (head entry included); draft-0 history has no entries.
        !(
          draftVersion === undefined ||
          (isVersion(draftVersion) && draftVersion >= 1 && draftVersion <= rDraftVersion)
        ) ||
        !(Number.isSafeInteger(createdAt) && createdAt >= 0 && createdAt <= 8.64e15) ||
        !(
          html === undefined ||
          (typeof html === "string" && html.trim().length > 0 && html.length <= ADAPTER_HTML_MAX)
        ) ||
        !(
          title === undefined ||
          (typeof title === "string" && isTitle(title) && title.trim() !== "")
        )
      )
        return blocked({ stale: true, payload: null });
      if (draftVersion !== undefined && seenVer.has(draftVersion))
        return blocked({ stale: true, payload: null });
      if (draftVersion !== undefined) seenVer.add(draftVersion);
      seenRev.add(rid);
      const entry = { id: rawId, revisionId: rid };
      if (createdAt !== undefined) entry.createdAt = createdAt;
      if (draftVersion !== undefined) entry.draftVersion = draftVersion;
      if (title !== undefined) entry.title = title;
      if (html !== undefined) entry.html = html;
      revisions.push(Object.freeze(entry));
    }
    if (rDraftVersion > 0 && !seenRev.has(rRevisionId))
      return blocked({ stale: true, payload: null });
    const headEntry = revisions.find((r) => {
      const rid = typeof r.id === "string" && r.id.startsWith("rev-") ? r.id.slice(4) : r.id;
      return rid === rRevisionId;
    });
    if (
      headEntry &&
      headEntry.draftVersion !== undefined &&
      headEntry.draftVersion !== rDraftVersion
    )
      return blocked({ stale: true, payload: null });
    return {
      action: "accept",
      reason: "ok",
      stale: false,
      payload: Object.freeze({
        projectId,
        revisionId: rRevisionId,
        draftVersion: rDraftVersion,
        revisions: Object.freeze(revisions),
      }),
    };
  } catch {
    return blocked({ stale: true, payload: null });
  }
}

// save()/check() confirmed -> mount check vocabulary, but with
// revisionId+draftVersion (mount's integer `revision > baseRevision`
// test cannot be satisfied honestly; see report ask 4).
export function adaptReceiptResult(result, ctx = null) {
  const unknown = () => ({
    action: "unknown",
    reason: "unknown_receipt_pending",
    unknown: true,
    kind: "still_unknown",
  });
  try {
    // Snapshot fields exactly once (getter TOCTOU cannot validate
    // as one revision/version and return another).
    const status = result?.status;
    const revisionId = result?.revisionId;
    const draftVersion = result?.draftVersion;
    // Bare ok/empty (200-equivalent) is never a receipt: unknown.
    if (status === "ok" || status === "empty") return unknown();
    const mapped = mapStatus(status);
    const baseId = ctx?.baseRevisionId ?? null;
    const baseVersion = ctx?.draftVersion;
    const hasCtx = Number.isSafeInteger(baseVersion) && baseVersion >= 0;
    const freshId = isId(revisionId) && revisionId !== baseId;
    if (status === "confirmed") {
      const exact = hasCtx
        ? freshId && draftVersion === baseVersion + 1
        : isId(revisionId) && isVersion(draftVersion) && draftVersion > 0;
      if (!exact) return unknown();
      return { ...mapped, kind: "saved", revisionId, draftVersion };
    }
    if (status === "newer_revision") {
      const valid = hasCtx
        ? freshId && Number.isSafeInteger(draftVersion) && draftVersion > baseVersion
        : isId(revisionId) && isVersion(draftVersion) && draftVersion > 0;
      if (!valid) return unknown();
      return { ...mapped, kind: "newer_revision", revisionId, draftVersion };
    }
    const known = [
      "session_changed",
      "session_ended",
      "stale_history",
      "stale_base",
      "conflict",
      "outcome_unconfirmed",
      "pending_operation",
      "not_recorded",
      "storage_unavailable",
      "local_only",
      "busy",
      "not_found",
      "capacity",
      "unsupported_revision",
      "rolling_resolution_required",
      "no_pending_operation",
      "disabled",
      "invalid",
      "not_saved",
    ];
    if (!known.includes(status)) return unknown(); // 200/undefined/junk
    return {
      ...mapped,
      kind: mapped.unknown ? "still_unknown" : status === "stale_base" ? "conflict" : status,
    };
  } catch {
    return unknown();
  }
}

export function createCanonicalAdapter({
  flags = {},
  captureClient = null, // async () => captureBoundWorkspaceClient(...) | null
  getDraftHtml = null,
  setDraftHtml = null,
  rollingAutosave = false,
} = {}) {
  const enabled = adapterEnabled(flags);
  let lease = null; // {client, contextIsCurrent, close}
  let leaseGen = 0; // bumped on refresh/close/session-end: in-flight
  // settlements captured under an older generation never paint.
  let capturePromise = null;
  const heads = new Map(); // projectId -> {revisionId, draftVersion} last canonical observation
  const writeBases = new Map(); // established only by successful reopen or own confirmed save
  const unknown = new Set(); // projectIds with unresolved original receipt
  const conflict = new Set(); // projectIds latched newer_revision (reopen first)
  const pending = new Map(); // projectId -> {baseRevisionId, draftVersion} dispatched base
  const inFlight = new Set(); // single-flight save/check per project
  let closed = false;
  let fenced = false; // session_changed/ended: explicit refresh only
  let identityGen = 0; // bumped on identity-change refresh
  let selection = 0;
  let selectedProject = null;
  const attempted = new Map(); // digest only, never stores editor HTML
  const digest = async (html) => {
    try {
      const bytes = await globalThis.crypto.subtle.digest(
        "SHA-256",
        new globalThis.TextEncoder().encode(html),
      );
      return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
    } catch {
      return null;
    }
  };

  const off = () => ({ action: "blocked", reason: enabled ? "no_client" : "flag_off" });
  const current = () => {
    try {
      return !!lease && lease.contextIsCurrent() === true;
    } catch {
      return false;
    }
  };
  async function ensureLease() {
    if (closed || fenced || !enabled || typeof captureClient !== "function") return null;
    if (lease && current()) return lease;
    if (lease) {
      await settleIdentity(lease, leaseGen, { status: "session_changed" });
      return null; // do not implicitly switch account/editor
    }
    if (capturePromise) return capturePromise;
    const gen = leaseGen;
    capturePromise = (async () => {
      if (lease) {
        const old = lease;
        lease = null;
        try {
          await old.close();
        } catch {
          /* fence already applied */
        }
      }
      let captured = null;
      try {
        captured = await captureClient();
      } catch {
        captured = null;
      }
      if (gen !== leaseGen) {
        try {
          await captured?.close();
        } catch {
          /* superseded capture discarded */
        }
        return null;
      }
      if (!captured?.client || typeof captured.contextIsCurrent !== "function") return null;
      lease = captured;
      return current() ? lease : null;
    })();
    const mine = capturePromise;
    try {
      return await mine;
    } finally {
      // A superseded capture settling late must not clobber the
      // successor's promise (that allowed a duplicate third capture).
      if (capturePromise === mine) capturePromise = null;
    }
  }
  const leaseStill = (l, gen) => lease === l && gen === leaseGen && current();
  // Identity loss closes the lease; recapture only on explicit refresh()
  // after the binding controller re-verifies (never auto under new account).
  async function settleIdentity(captured, gen, result) {
    if (lease !== captured || gen !== leaseGen) return { status: "stale_lease" };
    let status;
    try {
      status = result?.status;
    } catch {
      return null;
    }
    if (status === "session_changed" || status === "session_ended") {
      const old = lease;
      lease = null;
      leaseGen += 1;
      fenced = true;
      heads.clear();
      writeBases.clear();
      attempted.clear();
      selectedProject = null;
      selection += 1;
      // Receipt/conflict latches belong to the old session: they must
      // never dispatch a check under a recaptured (new-account) lease.
      unknown.clear();
      conflict.clear();
      pending.clear();
      try {
        await old?.close();
      } catch {
        /* already fenced */
      }
    }
    return result;
  }
  const observe = (projectId, revisionId, draftVersion) => {
    const prev = heads.get(projectId);
    if (!prev || draftVersion > prev.draftVersion)
      heads.set(projectId, { revisionId, draftVersion });
  };

  // Rolling requests share the selected canonical lease and write lock.
  // Never advance immutable Save pointers or expose a stale account's copy.
  async function rollingRequest(projectId, method, fields = null) {
    const head = writeBases.get(projectId);
    if (!rollingAutosave || !enabled) return { status: "disabled" };
    if (
      !isId(projectId) ||
      !head ||
      !head.revisionId ||
      heads.get(projectId) !== head ||
      selectedProject !== projectId ||
      inFlight.has(projectId) ||
      unknown.has(projectId) ||
      conflict.has(projectId)
    )
      return { status: "blocked" };
    const selected = selection;
    const idGen = identityGen;
    inFlight.add(projectId);
    try {
      const l = await ensureLease();
      if (
        !l ||
        idGen !== identityGen ||
        selection !== selected ||
        selectedProject !== projectId ||
        writeBases.get(projectId) !== head
      )
        return { status: "session_changed" };
      const gen = leaseGen;
      if (typeof l.client[method] !== "function") return { status: "disabled" };
      let result;
      try {
        result = await settleIdentity(
          l,
          gen,
          await l.client[method](
            method === "readRolling"
              ? projectId
              : {
                  ...fields,
                  projectId,
                  baseRevisionId: head.revisionId,
                  draftVersion: head.draftVersion,
                },
          ),
        );
      } catch {
        return { status: "outcome_unconfirmed" };
      }
      if (
        !leaseStill(l, gen) ||
        selection !== selected ||
        selectedProject !== projectId ||
        writeBases.get(projectId) !== head
      )
        return { status: "session_changed" };
      return result;
    } finally {
      inFlight.delete(projectId);
    }
  }

  return Object.freeze({
    enabled,
    rollingEnabled: enabled && rollingAutosave === true,
    readRolling: (projectId) => rollingRequest(projectId, "readRolling"),
    putRolling: (projectId, fields) => rollingRequest(projectId, "putRolling", fields),
    discardRolling: (projectId, fields) => rollingRequest(projectId, "discardRolling", fields),
    fe1: false,
    publishGate: () => ({ allowed: false, reason: "publishing_off" }),
    async captureRestorePorts(projectId) {
      if (
        !isId(projectId) ||
        selectedProject !== projectId ||
        inFlight.has(projectId) ||
        unknown.has(projectId) ||
        conflict.has(projectId)
      )
        return null;
      const l = await ensureLease();
      if (!l || !l.journal || typeof l.restoreTransport !== "function") return null;
      const gen = leaseGen;
      const selected = selection;
      const contextIsCurrent = () =>
        leaseStill(l, gen) && selection === selected && selectedProject === projectId;
      if (!contextIsCurrent()) return null;
      const client = createProjectRestoreClient({
        transport: l.restoreTransport,
        contextIsCurrent,
      });
      return Object.freeze({ ...client, journal: l.journal, contextIsCurrent });
    },
    async refresh() {
      if (closed) return { action: "blocked", reason: "closed" };
      fenced = false;
      {
        identityGen += 1;
        // Old account latches must never dispatch under the new lease.
        heads.clear();
        writeBases.clear();
        attempted.clear();
        selectedProject = null;
        selection += 1;
        unknown.clear();
        conflict.clear();
        pending.clear();
      }
      // Explicit re-capture after identity re-verification by the caller.
      const old = lease;
      lease = null;
      leaseGen += 1;
      capturePromise = null;
      try {
        await old?.close();
      } catch {
        /* ignore */
      }
      return (await ensureLease()) ? { action: "accept", reason: "captured" } : off();
    },
    async close() {
      closed = true;
      const old = lease;
      lease = null;
      leaseGen += 1;
      capturePromise = null;
      heads.clear();
      writeBases.clear();
      attempted.clear();
      selectedProject = null;
      selection += 1;
      unknown.clear();
      conflict.clear();
      pending.clear();
      try {
        await old?.close();
      } catch {
        /* ignore */
      }
    },
    head: (projectId) => heads.get(projectId) ?? null,
    // Selection-bound reopen fence (Dot HOLD #347, second round): a
    // caller that must wait and retry a read-only reopen captures this
    // token first and passes it back to open(); if the user moved to
    // another project, signed out, or the head moved meanwhile, the
    // retry is discarded before it can reselect the stale project.
    selectionToken: (projectId) => {
      const head = heads.get(projectId) ?? null;
      return Object.freeze({
        selection,
        selectedProject,
        identityGen,
        leaseGen,
        fenced,
        closed,
        projectId,
        revisionId: head?.revisionId ?? null,
        draftVersion: head?.draftVersion ?? null,
      });
    },
    isUnknown: (projectId) => unknown.has(projectId),
    // #69 head-update port: a validated section Apply/Undo receipt
    // (section-api-adapter already proved draftVersion = base + 1)
    // advances the write base so a later whole-draft Save CASes
    // against the section revision instead of conflicting. Narrow
    // and fail-closed: only the selected project, only from the
    // exact current write base, only under the live lease, and
    // never while a save/check is in flight or an unknown/conflict
    // latch stands (those keep their reopen/check remedies). The
    // caller (workspace-mount) owner-fences before calling; the
    // server still re-verifies every write.
    advanceHeadFromSectionReceipt(receipt) {
      const blocked = (reason) => ({ action: "blocked", reason });
      if (!enabled || closed || fenced || !current()) return blocked("no_live_lease");
      const { projectId, baseRevisionId, baseDraftVersion, revisionId, draftVersion } =
        receipt ?? {};
      if (
        !isId(projectId) ||
        !isId(baseRevisionId) ||
        !isId(revisionId) ||
        revisionId === baseRevisionId ||
        !isVersion(baseDraftVersion) ||
        draftVersion !== baseDraftVersion + 1
      )
        return blocked("malformed_receipt");
      if (selectedProject !== projectId) return blocked("wrong_editor");
      if (inFlight.has(projectId) || pending.has(projectId)) return blocked("save_in_flight");
      if (unknown.has(projectId)) return blocked("unknown_receipt_pending");
      if (conflict.has(projectId)) return blocked("reopen_first");
      const base = writeBases.get(projectId);
      const known = heads.get(projectId);
      if (
        !base ||
        base !== known ||
        base.revisionId !== baseRevisionId ||
        base.draftVersion !== baseDraftVersion
      )
        return blocked("stale_head");
      const head = { revisionId, draftVersion };
      heads.set(projectId, head);
      writeBases.set(projectId, head);
      return { action: "accept", reason: "section_receipt", head: { ...head } };
    },

    async list({ dashboard = false } = {}) {
      const l = await ensureLease();
      if (!l) return { ...off(), projects: null };
      const gen = leaseGen;
      let result;
      try {
        result = await settleIdentity(
          l,
          gen,
          await l.client.list(dashboard ? { dashboard: true } : undefined),
        );
      } catch {
        result = null;
      }
      // Any result from a moved lease is discarded, not just ok:
      // a stale conflict/unknown must not paint under a new session.
      if (
        !leaseStill(l, gen) &&
        result?.status !== "session_changed" &&
        result?.status !== "session_ended"
      )
        return { ...mapStatus("session_changed"), projects: null };
      const adapted = adaptList(result);
      // A list older than a known canonical head paints nothing stale.
      if (
        adapted.action === "accept" &&
        adapted.projects.some((p) => {
          const h = heads.get(p.projectId);
          return h && h.draftVersion > 0 && p.revisionId !== h.revisionId;
        })
      )
        return { ...mapStatus("stale_history"), projects: null };
      return adapted;
    },
    async open(projectId, { paint = true, selectionToken = null } = {}) {
      if (!isId(projectId)) return { action: "blocked", reason: "invalid", project: null };
      if (selectionToken !== null) {
        const head = heads.get(projectId) ?? null;
        if (
          typeof selectionToken !== "object" ||
          selectionToken.selection !== selection ||
          selectionToken.selectedProject !== selectedProject ||
          selectionToken.identityGen !== identityGen ||
          selectionToken.leaseGen !== leaseGen ||
          selectionToken.fenced !== fenced ||
          selectionToken.closed !== closed ||
          selectionToken.projectId !== projectId ||
          selectionToken.revisionId !== (head?.revisionId ?? null) ||
          selectionToken.draftVersion !== (head?.draftVersion ?? null)
        )
          return { action: "discard", reason: "stale_selection", project: null };
      }
      if (inFlight.has(projectId))
        return { action: "blocked", reason: "save_in_flight", project: null };
      const priorSelected = selectedProject;
      const opening = ++selection;
      selectedProject = null;
      const l = await ensureLease();
      if (!l) return { ...off(), project: null };
      const gen = leaseGen;
      // A paint:false probe of the already-open project (the palette
      // reopening a section-based site, which answers
      // unsupported_revision) must not deselect it: the next section
      // Undo/Redo receipt would be refused wrong_editor and its paint
      // reverted (Dot native HOLD #347, Redo timeout). Restore the
      // selection on any non-accept outcome that is still this
      // opening under the same lease; a moved selection or session
      // never restores.
      const restoreSelection = () => {
        if (opening === selection && priorSelected === projectId && leaseStill(l, gen))
          selectedProject = projectId;
      };
      let result;
      try {
        result = await settleIdentity(l, gen, await l.client.reopen(projectId));
      } catch {
        result = null;
      }
      const adapted = adaptReopen(result, projectId);
      if (opening !== selection)
        return { action: "discard", reason: "stale_selection", project: null };
      if (adapted.action !== "accept") {
        if (
          !leaseStill(l, gen) &&
          result?.status !== "session_changed" &&
          result?.status !== "session_ended"
        )
          return { ...mapStatus("session_changed"), project: null };
        if (result?.status !== "session_changed" && result?.status !== "session_ended")
          restoreSelection();
        return adapted;
      }
      if (!leaseStill(l, gen)) return { ...mapStatus("session_changed"), project: null };
      const knownHead = heads.get(projectId);
      if (
        knownHead &&
        (adapted.project.draftVersion < knownHead.draftVersion ||
          (adapted.project.draftVersion === knownHead.draftVersion &&
            adapted.project.revisionId !== knownHead.revisionId))
      ) {
        restoreSelection();
        return { ...mapStatus("stale_history"), project: null };
      }
      // Paint first: a throwing render seam must not clear conflict
      // or advance the head for content the user never saw.
      if (paint && typeof setDraftHtml === "function") {
        try {
          setDraftHtml(adapted.project.html, adapted.project);
        } catch {
          restoreSelection();
          return { action: "blocked", reason: "paint_failed", project: null };
        }
      }
      // Paint-seam reentrancy (close/refresh/session move during
      // setDraftHtml) must not accept or observe a head afterwards.
      if (closed || !leaseStill(l, gen)) return { ...mapStatus("session_changed"), project: null };
      if (opening !== selection)
        return { action: "discard", reason: "stale_selection", project: null };
      selectedProject = projectId;
      observe(projectId, adapted.project.revisionId, adapted.project.draftVersion);
      writeBases.set(projectId, heads.get(projectId));
      conflict.delete(projectId); // reopen is the conflict remedy; unknown stays latched
      return { ...adapted, rendered: paint && typeof setDraftHtml === "function" };
    },
    async history(projectId) {
      if (!isId(projectId))
        return { action: "blocked", reason: "invalid", stale: true, payload: null };
      // History must not move the head while a save/check is in flight.
      if (inFlight.has(projectId))
        return { action: "blocked", reason: "save_in_flight", stale: true, payload: null };
      const l = await ensureLease();
      if (!l) return { ...off(), stale: true, payload: null };
      const knownHead = heads.get(projectId);
      const minimum = knownHead?.draftVersion ?? 0;
      const gen = leaseGen;
      let result;
      try {
        result = await settleIdentity(l, gen, await l.client.history(projectId, minimum));
      } catch {
        result = null;
      }
      const adapted = adaptHistoryResult(result, projectId);
      let hStatus;
      try {
        hStatus = result?.status;
      } catch {
        hStatus = null;
      }
      if (
        adapted.action !== "accept" &&
        !leaseStill(l, gen) &&
        hStatus !== "session_changed" &&
        hStatus !== "session_ended"
      )
        return { ...mapStatus("session_changed"), stale: true, payload: null };
      if (adapted.action === "accept") {
        if (!leaseStill(l, gen))
          return { ...mapStatus("session_changed"), stale: true, payload: null };
        const latestHead = heads.get(projectId);
        if (
          latestHead &&
          (adapted.payload.draftVersion < latestHead.draftVersion ||
            (adapted.payload.draftVersion === latestHead.draftVersion &&
              adapted.payload.revisionId !== latestHead.revisionId))
        )
          return { ...mapStatus("stale_history"), stale: true, payload: null };
        if (
          selectedProject === projectId &&
          latestHead &&
          adapted.payload.draftVersion > latestHead.draftVersion
        )
          conflict.add(projectId);
        observe(projectId, adapted.payload.revisionId, adapted.payload.draftVersion);
      }
      return adapted;
    },
    async save(projectId, html, ctxHead = null) {
      if (!isId(projectId)) return { action: "blocked", reason: "invalid" };
      if (inFlight.has(projectId))
        return { action: "blocked", reason: "save_in_flight", unknown: unknown.has(projectId) };
      if (unknown.has(projectId))
        return { action: "blocked", reason: "unknown_receipt_pending", unknown: true };
      if (conflict.has(projectId))
        return { action: "blocked", reason: "reopen_first", unknown: false };
      const head = writeBases.get(projectId);
      if (!head) return { action: "blocked", reason: "no_head" };
      if (selectedProject !== projectId) return { action: "blocked", reason: "wrong_editor" };
      if (head !== heads.get(projectId)) return { action: "blocked", reason: "reopen_first" };
      const capturedSelection = selection;
      if (
        ctxHead?.rollingToken !== undefined &&
        (rollingAutosave !== true || !isId(ctxHead.rollingToken))
      )
        return { action: "blocked", reason: "invalid_rolling_token" };
      if (ctxHead) {
        // Mount-supplied selected head seeds the adapter (join never
        // calls adapter.open); a mismatch with a known head is stale.
        const { baseRevisionId = null, draftVersion } = ctxHead;
        const ctxOk =
          Number.isSafeInteger(draftVersion) &&
          draftVersion >= 0 &&
          draftVersion < Number.MAX_SAFE_INTEGER &&
          ((draftVersion === 0 && baseRevisionId === null) ||
            (draftVersion > 0 && isId(baseRevisionId)));
        if (!ctxOk) return { action: "blocked", reason: "invalid_head" };
        if (head && (head.revisionId !== baseRevisionId || head.draftVersion !== draftVersion))
          return { action: "blocked", reason: "stale_head", unknown: unknown.has(projectId) };
      }
      let draft;
      try {
        draft =
          typeof html === "string"
            ? html
            : typeof getDraftHtml === "function"
              ? getDraftHtml()
              : null;
      } catch {
        draft = null;
      }
      if (typeof draft !== "string" || draft.trim().length === 0)
        return { action: "blocked", reason: "no_editor" };
      if (draft.length > ADAPTER_HTML_MAX) return { action: "blocked", reason: "html_too_large" };
      inFlight.add(projectId); // synchronously, before any await
      try {
        const l = await ensureLease();
        if (!l) return off();
        if (
          selectedProject !== projectId ||
          selection !== capturedSelection ||
          writeBases.get(projectId) !== head
        )
          return { action: "blocked", reason: "wrong_editor" };
        // Head may have moved while capturing the lease: never
        // dispatch from a stale base.
        const headNow = heads.get(projectId);
        if (
          headNow &&
          (headNow.revisionId !== head.revisionId || headNow.draftVersion !== head.draftVersion)
        )
          return { action: "blocked", reason: "stale_head", unknown: unknown.has(projectId) };
        if (typeof l.client.save !== "function")
          return { action: "blocked", reason: "no_client", unknown: unknown.has(projectId) };
        if (!headNow || headNow !== head) return { action: "blocked", reason: "reopen_first" };
        const gen = leaseGen;
        const idGen = identityGen;
        const ctx = { baseRevisionId: head.revisionId, draftVersion: head.draftVersion };
        pending.set(projectId, ctx);
        const attemptSelection = selection;
        const contentHash = digest(draft);
        attempted.delete(projectId);
        let result;
        try {
          result = await settleIdentity(
            l,
            gen,
            await l.client.save({
              projectId,
              ...ctx,
              html: draft,
              ...(ctxHead?.rollingToken ? { rollingToken: ctxHead.rollingToken } : {}),
            }),
          );
        } catch {
          result = null;
        }
        let rStatus;
        try {
          rStatus = result?.status;
        } catch {
          rStatus = null;
        }
        if (closed) {
          pending.delete(projectId);
          return { action: "blocked", reason: "closed", unknown: false };
        }
        if (rStatus === "session_changed" || rStatus === "session_ended") {
          pending.delete(projectId);
          conflict.delete(projectId);
          return { ...adaptReceiptResult(result, ctx), unknown: unknown.has(projectId) };
        }
        // Post-await lease/identity recheck: never paint Saved/conflict
        // or clear gates under a moved context (incl. refresh to a new
        // lease mid-save); latch unknown instead.
        if (!leaseStill(l, gen)) {
          if (idGen === identityGen) unknown.add(projectId);
          return {
            action: "unknown",
            reason: "unknown_receipt_pending",
            unknown: unknown.has(projectId),
            kind: "still_unknown",
          };
        }
        const adapted = adaptReceiptResult(result, ctx);
        if (adapted.kind === "saved") {
          observe(projectId, adapted.revisionId, adapted.draftVersion);
          if (
            capturedSelection === selection &&
            selectedProject === projectId &&
            writeBases.get(projectId) === head
          )
            writeBases.set(projectId, heads.get(projectId));
          pending.delete(projectId);
        } else if (adapted.unknown) {
          unknown.add(projectId); // incl. malformed newer / bare ok
          if (
            rStatus === "outcome_unconfirmed" &&
            attemptSelection === selection &&
            selectedProject === projectId
          )
            attempted.set(projectId, { ctx, selection: attemptSelection, contentHash });
        } else if (adapted.kind === "newer_revision") {
          conflict.add(projectId);
          observe(projectId, adapted.revisionId, adapted.draftVersion);
          pending.delete(projectId);
        } else if (adapted.kind === "conflict") {
          conflict.add(projectId);
          pending.delete(projectId);
        } else if (adapted.kind === "not_saved") {
          pending.delete(projectId);
        } else if (!adapted.unknown) {
          pending.delete(projectId); // terminal blocked: no stale check ctx
        }
        return { ...adapted, unknown: unknown.has(projectId) };
      } finally {
        inFlight.delete(projectId);
      }
    },
    // Read-only durable-journal probe (Dot HOLD #347): after a reload
    // the in-memory unknown latch is gone, but the account-bound
    // journal still holds a lost-acknowledgement operation. Surface
    // its existence and captured base without settling it; only an
    // explicit Check resolves it. A journal read failure fails
    // closed as pending-unknown rather than presenting clean state.
    async pendingOperation(projectId) {
      if (!isId(projectId)) return { pending: false, reason: "invalid" };
      if (unknown.has(projectId)) return { pending: true, reason: "unknown_latched" };
      if (selectedProject !== projectId || inFlight.has(projectId))
        return { pending: true, reason: "not_selected_or_busy" };
      const l = await ensureLease();
      if (!l || !l.journal || typeof l.journal.read !== "function")
        return { pending: true, reason: "journal_unavailable" };
      const gen = leaseGen;
      let record;
      try {
        record = await l.journal.read(projectId);
      } catch {
        return { pending: true, reason: "journal_unreadable" };
      }
      if (!leaseStill(l, gen)) return { pending: true, reason: "session_changed" };
      if (!record) return { pending: false, reason: "no_pending_operation" };
      if (
        record.projectId !== projectId ||
        !isId(record.operationId) ||
        !isVersion(record.draftVersion) ||
        (record.draftVersion === 0
          ? record.baseRevisionId !== null
          : !isId(record.baseRevisionId)) ||
        typeof record.contentHash !== "string" ||
        !/^[0-9a-f]{64}$/.test(record.contentHash)
      )
        return { pending: true, reason: "journal_malformed" };
      return {
        pending: true,
        reason: "pending_operation",
        baseRevisionId: record.baseRevisionId,
        draftVersion: record.draftVersion,
        rolling: record.rollingToken !== undefined,
      };
    },
    async check(projectId) {
      if (!isId(projectId))
        return { action: "blocked", reason: "invalid", unknown: unknown.has(projectId) };
      // Check is bound to a latched unknown + its dispatched base, or
      // (Dot durable journal) to the selected project after reload:
      // the canonical client addresses its journal by projectId and
      // answers no_pending_operation when nothing is recorded. A
      // different project's latched unknown still blocks cross-checks.
      if (!unknown.has(projectId) && unknown.size > 0)
        return {
          action: "blocked",
          reason: "cross_project_check",
          unknown: false,
        };
      if (inFlight.has(projectId))
        return { action: "blocked", reason: "save_in_flight", unknown: unknown.has(projectId) };
      inFlight.add(projectId);
      try {
        const l = await ensureLease();
        if (!l) return { ...off(), unknown: unknown.has(projectId) };
        if (typeof l.client.check !== "function")
          return { action: "blocked", reason: "no_client", unknown: unknown.has(projectId) };
        const gen = leaseGen;
        const head = heads.get(projectId);
        const pendingBase = pending.get(projectId);
        let ctx =
          pendingBase ??
          (head ? { baseRevisionId: head.revisionId, draftVersion: head.draftVersion } : null);
        let result;
        try {
          result = await settleIdentity(
            l,
            gen,
            await l.client.check(projectId, { includeContext: true }),
          );
          const checkedBase = result?.checkedBase;
          // A freshly reopened editor may already show the confirmed new head.
          // Validate Check against the same operation's captured journal base,
          // not that newly observed head. Never replace an in-memory base.
          if (
            !pendingBase &&
            checkedBase &&
            isVersion(checkedBase.draftVersion) &&
            (checkedBase.draftVersion === 0
              ? checkedBase.baseRevisionId === null
              : isId(checkedBase.baseRevisionId))
          )
            ctx = {
              baseRevisionId: checkedBase.baseRevisionId,
              draftVersion: checkedBase.draftVersion,
            };
        } catch {
          result = null;
        }
        let rStatus;
        try {
          rStatus = result?.status;
        } catch {
          rStatus = null;
        }
        if (closed) {
          pending.delete(projectId);
          return { action: "blocked", reason: "closed", unknown: false };
        }
        if (rStatus === "session_changed" || rStatus === "session_ended")
          return { ...adaptReceiptResult(result, ctx), unknown: unknown.has(projectId) };
        if (!leaseStill(l, gen))
          return {
            action: "unknown",
            reason: "unknown_receipt_pending",
            unknown: unknown.has(projectId),
            kind: "still_unknown",
          };
        let adapted = adaptReceiptResult(result, ctx);
        if (adapted.kind === "saved") {
          const attempt = attempted.get(projectId);
          const hash = attempt ? await attempt.contentHash : null;
          if (!leaseStill(l, gen))
            return {
              action: "unknown",
              reason: "unknown_receipt_pending",
              unknown: unknown.has(projectId),
              kind: "still_unknown",
            };
          const own =
            attempt &&
            attempt.ctx === ctx &&
            attempt.selection === selection &&
            selectedProject === projectId &&
            hash !== null &&
            hash === result.contentHash;
          attempted.delete(projectId);
          if (!own)
            adapted = {
              ...adapted,
              action: "conflict",
              reason: "newer_revision",
              kind: "newer_revision",
            };
        }
        const headNow = heads.get(projectId);
        if (
          (adapted.kind === "saved" || adapted.kind === "newer_revision") &&
          headNow &&
          (adapted.draftVersion < headNow.draftVersion ||
            (adapted.draftVersion === headNow.draftVersion &&
              adapted.revisionId !== headNow.revisionId))
        ) {
          // Receipt settled below an already-known newer head: never
          // paint Saved or regress; reopen is the remedy.
          unknown.delete(projectId);
          pending.delete(projectId);
          conflict.add(projectId);
          return {
            action: "conflict",
            reason: "stale_receipt",
            kind: "newer_revision",
            revisionId: headNow.revisionId,
            draftVersion: headNow.draftVersion,
            unknown: false,
          };
        }
        // Only exact confirmed / valid newer clear unknown. Malformed
        // newer, bare ok, not_recorded, no_pending never clear it.
        if (adapted.kind === "saved") {
          unknown.delete(projectId);
          pending.delete(projectId);
          observe(projectId, adapted.revisionId, adapted.draftVersion);
          if (selectedProject === projectId) writeBases.set(projectId, heads.get(projectId));
        } else if (adapted.kind === "newer_revision") {
          unknown.delete(projectId);
          pending.delete(projectId);
          conflict.add(projectId);
          observe(projectId, adapted.revisionId, adapted.draftVersion);
        } else if (adapted.kind === "not_saved") {
          unknown.delete(projectId);
          pending.delete(projectId);
        } else if (adapted.kind === "conflict") {
          // Receipt resolved as conflict: reopen is the remedy, the
          // unknown latch must not deadlock Check forever.
          unknown.delete(projectId);
          pending.delete(projectId);
          conflict.add(projectId);
        } else if (adapted.kind === "no_pending_operation" && unknown.has(projectId)) {
          // Empty journal does not resolve a latched receipt.
          return {
            action: "unknown",
            reason: "unknown_receipt_pending",
            unknown: true,
            kind: "still_unknown",
          };
        } else if (adapted.unknown) {
          unknown.add(projectId); // incl. durable-check malformed receipt
          if (ctx && !pending.has(projectId)) pending.set(projectId, ctx);
        } else if (adapted.kind === "no_pending_operation" && !unknown.has(projectId)) {
          pending.delete(projectId);
        }
        return { ...adapted, unknown: unknown.has(projectId) };
      } finally {
        inFlight.delete(projectId);
      }
    },
    // No canonical client method + transport allowlist rejects these
    // routes: fail closed, send nothing, never fall back to mock fetch.
    async create(input = {}) {
      const { operationId, title, brief } = input;
      if (
        !isId(operationId) ||
        typeof title !== "string" ||
        !title.trim() ||
        title.trim().length > 120 ||
        !isTitle(title) ||
        typeof brief !== "string" ||
        brief.length > 4000
      )
        return { action: "blocked", reason: "invalid" };
      const l = await ensureLease();
      if (!l) return off();
      if (typeof l.client.createProject !== "function")
        return { action: "blocked", reason: "unsupported_create" };
      const gen = leaseGen;
      let result;
      try {
        result = await settleIdentity(
          l,
          gen,
          await l.client.createProject({ operationId, title: title.trim(), brief }),
        );
      } catch {
        result = null;
      }
      if (!leaseStill(l, gen)) return { action: "discard", reason: "session_changed" };
      if (
        result?.status === "accepted" &&
        result.operationId === operationId &&
        isId(result.projectId) &&
        result.inputVersion === 1 &&
        result.title === title.trim()
      ) {
        return { action: "accept", reason: "created", projectId: result.projectId, operationId };
      }
      if (["invalid", "local_only", "capacity", "conflict", "busy"].includes(result?.status))
        return mapStatus(result.status);
      return { action: "unknown", reason: "creation_unconfirmed", operationId };
    },
    async brief() {
      return { action: "blocked", reason: "unsupported_brief" };
    },
    async renameProject() {
      return { action: "blocked", reason: "unsupported_rename" };
    },
    async deleteProject() {
      return { action: "blocked", reason: "unsupported_delete" };
    },
    async restoreRevision() {
      return { action: "blocked", reason: "unsupported_restore" };
    },
  });
}
