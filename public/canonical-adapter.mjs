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

export const adapterEnabled = (flags = {}) =>
  flags?.WORKSPACE_MOUNT_ENABLED === "true" && flags?.CANONICAL_CLIENT_ENABLED === "true";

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
  if (result?.status !== "ok" || !Array.isArray(result.projects))
    return { ...mapStatus(result?.status), projects: null };
  const projects = [];
  for (const p of result.projects) {
    if (
      !isId(p?.id) ||
      typeof p.title !== "string" ||
      !(p.revisionId === null || isId(p.revisionId))
    )
      return { action: "blocked", reason: "malformed_payload", projects: null };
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
}

// reopen(): ok|empty|unsupported_revision with project{...draftVersion,
// revisionId, revision:{id:'rev-'+uuid,documentContractVersion,html}|null}
export function adaptReopen(result, projectId) {
  const mapped = mapStatus(result?.status);
  if (!["ok", "empty", "unsupported_revision"].includes(result?.status))
    return { ...mapped, project: null };
  const p = result.project;
  if (!p || p.id !== projectId || !isVersion(p.draftVersion))
    return { action: "blocked", reason: "malformed_payload", project: null };
  if (result.status === "empty") {
    if (p.revisionId !== null || p.draftVersion !== 0 || p.revision !== null)
      return { action: "blocked", reason: "malformed_payload", project: null };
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
  if (!isId(p.revisionId) || p.draftVersion === 0)
    return { action: "blocked", reason: "malformed_payload", project: null };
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
  if (p.revision?.id !== "rev-" + p.revisionId || typeof p.revision.html !== "string")
    return { action: "blocked", reason: "malformed_payload", project: null };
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
}

// history(id, minimumDraftVersion): ok payload is exactly the mount's
// adaptHistory UUID form. stale_history/session_changed paint nothing.
export function adaptHistoryResult(result, projectId) {
  if (result?.status !== "ok") return { ...mapStatus(result?.status), stale: true, payload: null };
  if (
    result.projectId !== projectId ||
    !isVersion(result.draftVersion) ||
    !Array.isArray(result.revisions)
  )
    return { action: "blocked", reason: "malformed_payload", stale: true, payload: null };
  return {
    action: "accept",
    reason: "ok",
    stale: false,
    payload: Object.freeze({
      projectId,
      revisionId: result.revisionId,
      draftVersion: result.draftVersion,
      revisions: result.revisions,
    }),
  };
}

// save()/check() confirmed -> mount check vocabulary, but with
// revisionId+draftVersion (mount's integer `revision > baseRevision`
// test cannot be satisfied honestly; see report ask 4).
export function adaptReceiptResult(result) {
  const mapped = mapStatus(result?.status);
  if (result?.status === "confirmed") {
    if (!isId(result.revisionId) || !isVersion(result.draftVersion) || result.draftVersion === 0)
      return {
        action: "unknown",
        reason: "unknown_receipt_pending",
        unknown: true,
        kind: "still_unknown",
      };
    return {
      ...mapped,
      kind: "saved",
      revisionId: result.revisionId,
      draftVersion: result.draftVersion,
    };
  }
  if (result?.status === "newer_revision")
    return {
      ...mapped,
      kind: "newer_revision",
      revisionId: result.revisionId ?? null,
      draftVersion: result.draftVersion ?? null,
    };
  // Canonical check() collapses not_recorded to outcome_unconfirmed:
  // there is no honest 'not_saved' outcome to offer the mount.
  return {
    ...mapped,
    kind: mapped.unknown ? "still_unknown" : (result?.status ?? "still_unknown"),
  };
}

export function createCanonicalAdapter({
  flags = {},
  captureClient = null, // async () => captureBoundWorkspaceClient(...) | null
  getDraftHtml = null,
  setDraftHtml = null,
} = {}) {
  const enabled = adapterEnabled(flags);
  let lease = null; // {client, contextIsCurrent, close}
  const heads = new Map(); // projectId -> {revisionId, draftVersion} last canonical observation
  const writeBases = new Map(); // only reopened content or our confirmed save
  const unknown = new Set(); // projectIds with unresolved original receipt

  const off = () => ({ action: "blocked", reason: enabled ? "no_client" : "flag_off" });
  let generation = 0;
  let pendingCapture = null;
  const current = (captured) => {
    try {
      return !!captured && lease === captured && captured.contextIsCurrent() === true;
    } catch {
      return false;
    }
  };
  async function retire() {
    generation++;
    pendingCapture = null;
    const old = lease;
    lease = null;
    // These observations belong to one lease only. The canonical durable
    // journal, not this transient Set, guards unresolved original receipts.
    heads.clear();
    writeBases.clear();
    unknown.clear();
    try {
      await old?.close();
    } catch {
      /* fence already applied */
    }
  }
  async function ensureLease() {
    if (!enabled || typeof captureClient !== "function") return null;
    if (current(lease)) return lease;
    if (pendingCapture) return pendingCapture;
    if (lease) {
      const retired = retire();
      const expected = generation;
      await retired;
      if (generation !== expected) return null;
      if (pendingCapture) return pendingCapture;
    }
    const expected = generation;
    const capture = (async () => {
      const captured = await captureClient();
      if (!captured?.client || typeof captured.contextIsCurrent !== "function") return null;
      if (expected !== generation) {
        await captured.close();
        return null;
      }
      lease = captured;
      if (current(captured)) return captured;
      await retire();
      return null;
    })();
    pendingCapture = capture;
    try {
      return await capture;
    } finally {
      if (pendingCapture === capture) pendingCapture = null;
    }
  }
  const stale = () => ({ status: "session_changed" });
  // A stale result must not close a replacement lease or mutate any of
  // its observations, even when the old transport reports success.
  async function settleIdentity(captured, result) {
    if (lease !== captured) return stale();
    if (result?.status === "session_changed" || result?.status === "session_ended") {
      await retire();
      return result;
    }
    return current(captured) ? result : stale();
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
      // Explicit re-capture after identity re-verification by the caller.
      const retired = retire();
      const expected = generation;
      await retired;
      if (expected !== generation) return off();
      return (await ensureLease()) ? { action: "accept", reason: "captured" } : off();
    },
    async close() {
      await retire();
    },
    head: (projectId) => heads.get(projectId) ?? null,
    isUnknown: (projectId) => unknown.has(projectId),

    async list() {
      const l = await ensureLease();
      if (!l) return { ...off(), projects: null };
      const result = await settleIdentity(l, await l.client.list());
      if (!current(l) && result.status === "ok")
        return { ...mapStatus("session_changed"), projects: null };
      return adaptList(result);
    },
    async open(projectId) {
      if (!isId(projectId)) return { action: "blocked", reason: "invalid", project: null };
      const l = await ensureLease();
      if (!l) return { ...off(), project: null };
      const result = await settleIdentity(l, await l.client.reopen(projectId));
      const adapted = adaptReopen(result, projectId);
      if (adapted.action !== "accept") return adapted;
      if (!current(l)) return { ...mapStatus("session_changed"), project: null };
      const observed = heads.get(projectId);
      if (
        observed &&
        (observed.draftVersion > adapted.project.draftVersion ||
          (observed.draftVersion === adapted.project.draftVersion &&
            observed.revisionId !== adapted.project.revisionId))
      )
        return { ...mapStatus("stale_history"), project: null };
      observe(projectId, adapted.project.revisionId, adapted.project.draftVersion);
      writeBases.set(projectId, heads.get(projectId));
      // Exact-content render seam: only paint html the canonical client
      // verified, only while this lease is still the displayed account.
      if (typeof setDraftHtml === "function") setDraftHtml(adapted.project.html, adapted.project);
      return { ...adapted, rendered: typeof setDraftHtml === "function" };
    },
    async history(projectId) {
      if (!isId(projectId))
        return { action: "blocked", reason: "invalid", stale: true, payload: null };
      const l = await ensureLease();
      if (!l) return { ...off(), stale: true, payload: null };
      const minimum = heads.get(projectId)?.draftVersion ?? 0;
      const result = await settleIdentity(l, await l.client.history(projectId, minimum));
      const adapted = adaptHistoryResult(result, projectId);
      if (adapted.action === "accept") {
        if (!current(l)) return { ...mapStatus("session_changed"), stale: true, payload: null };
        observe(projectId, adapted.payload.revisionId, adapted.payload.draftVersion);
      }
      return adapted;
    },
    async save(projectId, html) {
      if (!isId(projectId)) return { action: "blocked", reason: "invalid" };
      if (unknown.has(projectId))
        return { action: "blocked", reason: "unknown_receipt_pending", unknown: true };
      const l = lease;
      const head = writeBases.get(projectId);
      if (!head) return { action: "blocked", reason: "no_head" }; // must reopen exact content
      if (head !== heads.get(projectId)) return mapStatus("newer_revision");
      const draft =
        typeof html === "string"
          ? html
          : typeof getDraftHtml === "function"
            ? getDraftHtml()
            : null;
      if (typeof draft !== "string") return { action: "blocked", reason: "no_editor" };
      if (!current(l)) {
        if (lease === l) await retire();
        return mapStatus("session_changed");
      }
      const result = await settleIdentity(
        l,
        await l.client.save({
          projectId,
          baseRevisionId: head.revisionId,
          draftVersion: head.draftVersion,
          html: draft,
        }),
      );
      const adapted = adaptReceiptResult(result);
      if (!current(l)) {
        return result?.status === "session_ended" ? adapted : adaptReceiptResult(stale());
      }
      if (adapted.kind === "saved") {
        observe(projectId, adapted.revisionId, adapted.draftVersion);
        const observed = heads.get(projectId);
        if (
          writeBases.get(projectId) === head &&
          observed?.revisionId === adapted.revisionId &&
          observed.draftVersion === adapted.draftVersion
        )
          writeBases.set(projectId, observed);
      } else if (adapted.unknown) {
        unknown.add(projectId); // dispatch gate closed until check() resolves
      } else if (adapted.kind === "newer_revision" && isVersion(adapted.draftVersion)) {
        observe(projectId, adapted.revisionId, adapted.draftVersion);
      }
      return adapted;
    },
    async check(projectId) {
      if (!isId(projectId))
        return { action: "blocked", reason: "invalid", unknown: unknown.has(projectId) };
      const l = await ensureLease();
      if (!l) return { ...off(), unknown: unknown.has(projectId) };
      const priorBase = writeBases.get(projectId);
      const result = await settleIdentity(l, await l.client.check(projectId));
      const adapted = adaptReceiptResult(result);
      if (!current(l)) {
        return result?.status === "session_ended" ? adapted : adaptReceiptResult(stale());
      }
      if (adapted.kind === "saved" || adapted.kind === "newer_revision") {
        unknown.delete(projectId);
        if (isVersion(adapted.draftVersion))
          observe(projectId, adapted.revisionId, adapted.draftVersion);
        const observed = heads.get(projectId);
        if (
          adapted.kind === "saved" &&
          priorBase &&
          writeBases.get(projectId) === priorBase &&
          observed?.revisionId === adapted.revisionId &&
          observed.draftVersion === adapted.draftVersion
        )
          writeBases.set(projectId, observed);
      }
      // no_pending_operation does NOT clear an adapter-observed unknown:
      // if we saw outcome_unconfirmed a journal record should exist.
      return { ...adapted, unknown: unknown.has(projectId) };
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
