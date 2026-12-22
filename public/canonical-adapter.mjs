// Studio mount <-> canonical captured client (#204 be926b7d) adapter shim.
// Local prep only (Dec 21). Flags default-off; publishing/FE-1 always off
// here. No fetch of its own: every network/storage effect goes through the
// injected captureBoundWorkspaceClient(...) lease. Fail-closed: any shape
// the canonical client does not offer (create/brief/rename/delete/restore)
// returns unsupported and sends nothing. Integer revision IDs are never
// synthesized from UUIDs (ChatGPT decision 7913346605); the mount model
// must learn revisionId+draftVersion — see report asks.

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
    !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(v));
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
];
export const adapterEnabled = (flags = {}) => {
  try {
    if (!flags || typeof flags !== "object") return false;
    for (const k of ADAPTER_OFF_FEATURES) if (k in flags && flags[k] !== false) return false;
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
    if (result?.status !== "ok" || !Array.isArray(result.projects))
      return { ...mapStatus(result?.status), projects: null };
    if (result.projects.length > ADAPTER_LIST_MAX) return blocked({ projects: null });
    const seen = new Set();
    const projects = [];
    for (const p of result.projects) {
      if (
        !isId(p?.id) ||
        seen.has(p.id) ||
        typeof p.title !== "string" ||
        !isTitle(p.title) ||
        !(p.revisionId === null || isId(p.revisionId)) ||
        !(p.inputVersion === undefined || p.inputVersion === null || isVersion(p.inputVersion)) ||
        (typeof p.title === "string" && p.title.trim() === "") ||
        (p.revisionId !== null && p.inputVersion === 0) ||
        (p.revisionId === null && isVersion(p.inputVersion) && p.inputVersion > 0)
      )
        return blocked({ projects: null });
      seen.add(p.id);
      projects.push(
        Object.freeze({
          projectId: p.id,
          title: p.title,
          inputVersion: p.inputVersion,
          revisionId: p.revisionId,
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
    const mapped = mapStatus(result?.status);
    if (!["ok", "empty", "unsupported_revision"].includes(result?.status))
      return { ...mapped, project: null };
    const p = result.project;
    if (!p || p.id !== projectId || !isVersion(p.draftVersion) || !isTitle(p.title))
      return blocked({ project: null });
    if (result.status === "empty") {
      if (p.revisionId !== null || p.draftVersion !== 0 || p.revision !== null)
        return blocked({ project: null });
      return {
        action: "accept",
        reason: "empty",
        project: Object.freeze({
          projectId,
          title: p.title ?? null,
          revisionId: null,
          draftVersion: 0,
          html: "",
        }),
      };
    }
    if (!isId(p.revisionId) || p.draftVersion === 0) return blocked({ project: null });
    if (result.status === "unsupported_revision")
      return {
        ...mapped,
        project: Object.freeze({
          projectId,
          revisionId: p.revisionId,
          draftVersion: p.draftVersion,
          html: null,
        }),
      };
    if (
      (p.revision &&
        "documentContractVersion" in p.revision &&
        p.revision.documentContractVersion !== 1) ||
      p.revision?.id !== "rev-" + p.revisionId ||
      typeof p.revision.html !== "string" ||
      p.revision.html.length > ADAPTER_HTML_MAX
    )
      return blocked({ project: null });
    return {
      action: "accept",
      reason: "ok",
      project: Object.freeze({
        projectId,
        title: p.title ?? null,
        revisionId: p.revisionId,
        draftVersion: p.draftVersion,
        html: p.revision.html,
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
    if (result?.status !== "ok")
      return { ...mapStatus(result?.status), stale: true, payload: null };
    if (
      result.projectId !== projectId ||
      !isVersion(result.draftVersion) ||
      !Array.isArray(result.revisions) ||
      result.revisions.length > ADAPTER_HISTORY_MAX ||
      !(result.draftVersion === 0 ? result.revisionId === null : isId(result.revisionId))
    )
      return blocked({ stale: true, payload: null });
    const seenRev = new Set();
    const seenVer = new Set();
    for (const r of result.revisions) {
      const rid = typeof r?.id === "string" && r.id.startsWith("rev-") ? r.id.slice(4) : r?.id;
      if (
        !r ||
        typeof r !== "object" ||
        !isId(rid) ||
        seenRev.has(rid) ||
        !(
          r.draftVersion === undefined ||
          (isVersion(r.draftVersion) && r.draftVersion <= result.draftVersion)
        ) ||
        !(
          r.html === undefined ||
          (typeof r.html === "string" && r.html.length <= ADAPTER_HTML_MAX)
        ) ||
        !isTitle(r.title)
      )
        return blocked({ stale: true, payload: null });
      if (r.draftVersion !== undefined && seenVer.has(r.draftVersion))
        return blocked({ stale: true, payload: null });
      if (r.draftVersion !== undefined) seenVer.add(r.draftVersion);
      seenRev.add(rid);
    }
    if (result.draftVersion > 0 && !seenRev.has(result.revisionId))
      return blocked({ stale: true, payload: null });
    const headEntry = result.revisions.find((r) => {
      const rid = typeof r?.id === "string" && r.id.startsWith("rev-") ? r.id.slice(4) : r?.id;
      return rid === result.revisionId;
    });
    if (
      headEntry &&
      headEntry.draftVersion !== undefined &&
      headEntry.draftVersion !== result.draftVersion
    )
      return blocked({ stale: true, payload: null });
    return {
      action: "accept",
      reason: "ok",
      stale: false,
      payload: Object.freeze({
        projectId,
        revisionId: result.revisionId,
        draftVersion: result.draftVersion,
        // Snapshot copies: post-accept mutation of caller objects
        // cannot spoof a validated title/html.
        revisions: Object.freeze(result.revisions.map((r) => Object.freeze({ ...r }))),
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
    const status = result?.status;
    // Bare ok/empty (200-equivalent) is never a receipt: unknown.
    if (status === "ok" || status === "empty") return unknown();
    const mapped = mapStatus(status);
    const baseId = ctx?.baseRevisionId ?? null;
    const baseVersion = ctx?.draftVersion;
    const hasCtx = Number.isSafeInteger(baseVersion) && baseVersion >= 0;
    const freshId = isId(result?.revisionId) && result.revisionId !== baseId;
    if (status === "confirmed") {
      const exact = hasCtx
        ? freshId && result.draftVersion === baseVersion + 1
        : isId(result.revisionId) && isVersion(result.draftVersion) && result.draftVersion > 0;
      if (!exact) return unknown();
      return {
        ...mapped,
        kind: "saved",
        revisionId: result.revisionId,
        draftVersion: result.draftVersion,
      };
    }
    if (status === "newer_revision") {
      // Validated exactly like confirmed: fresh uuid, version > head.
      // Malformed newer is unknown (latched), never conflict/clear.
      const valid = hasCtx
        ? freshId && Number.isSafeInteger(result.draftVersion) && result.draftVersion > baseVersion
        : isId(result.revisionId) && isVersion(result.draftVersion) && result.draftVersion > 0;
      if (!valid) return unknown();
      return {
        ...mapped,
        kind: "newer_revision",
        revisionId: result.revisionId,
        draftVersion: result.draftVersion,
      };
    }
    const known = [
      "session_changed",
      "session_ended",
      "stale_history",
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
      "no_pending_operation",
      "disabled",
      "invalid",
      "not_saved",
    ];
    if (!known.includes(status)) return unknown(); // 200/undefined/junk
    return {
      ...mapped,
      kind: mapped.unknown ? "still_unknown" : status,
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
} = {}) {
  const enabled = adapterEnabled(flags);
  let lease = null; // {client, contextIsCurrent, close}
  let leaseGen = 0; // bumped on refresh/close/session-end: in-flight
  // settlements captured under an older generation never paint.
  let capturePromise = null;
  const heads = new Map(); // projectId -> {revisionId, draftVersion} last canonical observation
  const unknown = new Set(); // projectIds with unresolved original receipt
  const conflict = new Set(); // projectIds latched newer_revision (reopen first)
  const pending = new Map(); // projectId -> {baseRevisionId, draftVersion} dispatched base
  const inFlight = new Set(); // single-flight save/check per project
  let closed = false;

  const off = () => ({ action: "blocked", reason: enabled ? "no_client" : "flag_off" });
  const current = () => {
    try {
      return !!lease && lease.contextIsCurrent() === true;
    } catch {
      return false;
    }
  };
  async function ensureLease() {
    if (closed || !enabled || typeof captureClient !== "function") return null;
    if (lease && current()) return lease;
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
  async function settleIdentity(result) {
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
      heads.clear();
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

  return Object.freeze({
    enabled,
    fe1: false,
    publishGate: () => ({ allowed: false, reason: "publishing_off" }),
    async refresh() {
      closed = false;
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
    isUnknown: (projectId) => unknown.has(projectId),

    async list() {
      const l = await ensureLease();
      if (!l) return { ...off(), projects: null };
      const gen = leaseGen;
      let result;
      try {
        result = await settleIdentity(await l.client.list());
      } catch {
        result = null;
      }
      if (!leaseStill(l, gen) && result?.status === "ok")
        return { ...mapStatus("session_changed"), projects: null };
      return adaptList(result);
    },
    async open(projectId) {
      if (!isId(projectId)) return { action: "blocked", reason: "invalid", project: null };
      if (inFlight.has(projectId))
        return { action: "blocked", reason: "save_in_flight", project: null };
      const l = await ensureLease();
      if (!l) return { ...off(), project: null };
      const gen = leaseGen;
      let result;
      try {
        result = await settleIdentity(await l.client.reopen(projectId));
      } catch {
        result = null;
      }
      const adapted = adaptReopen(result, projectId);
      if (adapted.action !== "accept") return adapted;
      if (!leaseStill(l, gen)) return { ...mapStatus("session_changed"), project: null };
      const knownHead = heads.get(projectId);
      if (
        knownHead &&
        (adapted.project.draftVersion < knownHead.draftVersion ||
          (adapted.project.draftVersion === knownHead.draftVersion &&
            adapted.project.revisionId !== knownHead.revisionId))
      )
        return { ...mapStatus("stale_history"), project: null };
      // Paint first: a throwing render seam must not clear conflict
      // or advance the head for content the user never saw.
      if (typeof setDraftHtml === "function") {
        try {
          setDraftHtml(adapted.project.html, adapted.project);
        } catch {
          return { action: "blocked", reason: "paint_failed", project: null };
        }
      }
      // Paint-seam reentrancy (close/refresh/session move during
      // setDraftHtml) must not accept or observe a head afterwards.
      if (closed || !leaseStill(l, gen)) return { ...mapStatus("session_changed"), project: null };
      observe(projectId, adapted.project.revisionId, adapted.project.draftVersion);
      conflict.delete(projectId); // reopen is the conflict remedy; unknown stays latched
      return { ...adapted, rendered: typeof setDraftHtml === "function" };
    },
    async history(projectId) {
      if (!isId(projectId))
        return { action: "blocked", reason: "invalid", stale: true, payload: null };
      const l = await ensureLease();
      if (!l) return { ...off(), stale: true, payload: null };
      const knownHead = heads.get(projectId);
      const minimum = knownHead?.draftVersion ?? 0;
      const gen = leaseGen;
      let result;
      try {
        result = await settleIdentity(await l.client.history(projectId, minimum));
      } catch {
        result = null;
      }
      const adapted = adaptHistoryResult(result, projectId);
      if (adapted.action === "accept") {
        if (!leaseStill(l, gen))
          return { ...mapStatus("session_changed"), stale: true, payload: null };
        if (
          knownHead &&
          (adapted.payload.draftVersion < knownHead.draftVersion ||
            (adapted.payload.draftVersion === knownHead.draftVersion &&
              adapted.payload.revisionId !== knownHead.revisionId))
        )
          return { ...mapStatus("stale_history"), stale: true, payload: null };
        observe(projectId, adapted.payload.revisionId, adapted.payload.draftVersion);
      }
      return adapted;
    },
    async save(projectId, html) {
      if (!isId(projectId)) return { action: "blocked", reason: "invalid" };
      if (inFlight.has(projectId))
        return { action: "blocked", reason: "save_in_flight", unknown: unknown.has(projectId) };
      if (unknown.has(projectId))
        return { action: "blocked", reason: "unknown_receipt_pending", unknown: true };
      if (conflict.has(projectId))
        return { action: "blocked", reason: "reopen_first", unknown: false };
      const head = heads.get(projectId);
      if (!head) return { action: "blocked", reason: "no_head" }; // must open/history first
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
      if (typeof draft !== "string") return { action: "blocked", reason: "no_editor" };
      if (draft.length > ADAPTER_HTML_MAX) return { action: "blocked", reason: "html_too_large" };
      inFlight.add(projectId); // synchronously, before any await
      try {
        const l = await ensureLease();
        if (!l) return off();
        const gen = leaseGen;
        const ctx = { baseRevisionId: head.revisionId, draftVersion: head.draftVersion };
        pending.set(projectId, ctx);
        let result;
        try {
          result = await settleIdentity(await l.client.save({ projectId, ...ctx, html: draft }));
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
          unknown.add(projectId);
          return {
            action: "unknown",
            reason: "unknown_receipt_pending",
            unknown: true,
            kind: "still_unknown",
          };
        }
        const adapted = adaptReceiptResult(result, ctx);
        if (adapted.kind === "saved") {
          observe(projectId, adapted.revisionId, adapted.draftVersion);
          pending.delete(projectId);
        } else if (adapted.unknown) {
          unknown.add(projectId); // incl. malformed newer / bare ok
        } else if (adapted.kind === "newer_revision") {
          conflict.add(projectId);
          observe(projectId, adapted.revisionId, adapted.draftVersion);
          pending.delete(projectId);
        } else if (adapted.kind === "conflict") {
          conflict.add(projectId);
        } else if (adapted.kind === "not_saved") {
          pending.delete(projectId);
        }
        return { ...adapted, unknown: unknown.has(projectId) };
      } finally {
        inFlight.delete(projectId);
      }
    },
    async check(projectId) {
      if (!isId(projectId))
        return { action: "blocked", reason: "invalid", unknown: unknown.has(projectId) };
      // Check is bound to a latched unknown + its dispatched base:
      // no pending receipt (incl. cross-project) dispatches nothing.
      if (!unknown.has(projectId) || !pending.has(projectId))
        return {
          action: "blocked",
          reason: "no_pending_operation",
          unknown: unknown.has(projectId),
        };
      if (inFlight.has(projectId))
        return { action: "blocked", reason: "save_in_flight", unknown: unknown.has(projectId) };
      inFlight.add(projectId);
      try {
        const l = await ensureLease();
        if (!l) return { ...off(), unknown: unknown.has(projectId) };
        const gen = leaseGen;
        const head = heads.get(projectId);
        const ctx =
          pending.get(projectId) ??
          (head ? { baseRevisionId: head.revisionId, draftVersion: head.draftVersion } : null);
        let result;
        try {
          result = await settleIdentity(await l.client.check(projectId));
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
        const adapted = adaptReceiptResult(result, ctx);
        // Only exact confirmed / valid newer clear unknown. Malformed
        // newer, bare ok, not_recorded, no_pending never clear it.
        if (adapted.kind === "saved") {
          unknown.delete(projectId);
          pending.delete(projectId);
          observe(projectId, adapted.revisionId, adapted.draftVersion);
        } else if (adapted.kind === "newer_revision") {
          unknown.delete(projectId);
          pending.delete(projectId);
          conflict.add(projectId);
          observe(projectId, adapted.revisionId, adapted.draftVersion);
        } else if (adapted.kind === "not_saved") {
          unknown.delete(projectId);
          pending.delete(projectId);
        } else if (adapted.unknown && unknown.has(projectId)) {
          // stays latched
        }
        return { ...adapted, unknown: unknown.has(projectId) };
      } finally {
        inFlight.delete(projectId);
      }
    },
    // No canonical client method + transport allowlist rejects these
    // routes: fail closed, send nothing, never fall back to mock fetch.
    async create() {
      return { action: "blocked", reason: "unsupported_create" };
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
