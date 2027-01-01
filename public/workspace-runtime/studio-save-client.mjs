import { studioModeAllowed } from "./studio-client-mode.mjs";
// Unmounted Studio save controller for the local workspace rehearsal.
// No default network transport, storage or automatic retry. Caller supplies a
// durable metadata journal and explicit transfer policy; HTML stays in Studio.
import { validPrivateDocument } from "./document.mjs";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const id = (v) => typeof v === "string" && uuid.test(v);
const version = (v) => Number.isSafeInteger(v) && v >= 0 && v < Number.MAX_SAFE_INTEGER;
const unknown = () => ({ status: "outcome_unconfirmed" });
const changed = () => ({ status: "session_changed" });
const exactError = (value, code) =>
  value !== null &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.keys(value).length === 1 &&
  value.error === code;
const exactKeys = (value, keys) =>
  value !== null &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.keys(value).length === keys.length &&
  keys.every((key) => Object.hasOwn(value, key));
const validTitle = (title) =>
  typeof title === "string" &&
  !!title.trim() &&
  title.length <= 120 &&
  title.isWellFormed() &&
  !title.includes("\0");
const validBrief = (brief) =>
  typeof brief === "string" && brief.length <= 4000 && brief.isWellFormed();
const validSummary = (p) =>
  exactKeys(p, ["id", "title", "inputVersion", "revisionId"]) &&
  id(p.id) &&
  validTitle(p.title) &&
  version(p.inputVersion) &&
  p.inputVersion > 0 &&
  (p.revisionId === null || id(p.revisionId));
const validHistory = (v, projectId) =>
  exactKeys(v, ["projectId", "revisionId", "draftVersion", "revisions"]) &&
  v.projectId === projectId &&
  version(v.draftVersion) &&
  (v.draftVersion === 0 ? v.revisionId === null : id(v.revisionId)) &&
  Array.isArray(v.revisions) &&
  v.revisions.length <= 200 &&
  v.revisions.every(
    (r) =>
      exactKeys(r, ["revisionId", "createdAt"]) &&
      id(r.revisionId) &&
      Number.isSafeInteger(r.createdAt) &&
      r.createdAt >= 0,
  ) &&
  new Set(v.revisions.map((r) => r.revisionId)).size === v.revisions.length &&
  (v.revisionId === null
    ? v.revisions.length === 0
    : v.revisions.some((r) => r.revisionId === v.revisionId));
const validRecord = (r, projectId) =>
  r &&
  r.projectId === projectId &&
  id(r.operationId) &&
  version(r.draftVersion) &&
  (r.draftVersion === 0 ? r.baseRevisionId === null : id(r.baseRevisionId)) &&
  typeof r.contentHash === "string" &&
  /^[0-9a-f]{64}$/.test(r.contentHash) &&
  (r.rollingToken === undefined || (id(r.rollingToken) && r.draftVersion > 0));

// A section revision opens in Studio as the page the trusted renderer makes
// for it, without the renderer's CSP meta: the same bytes section-based
// Create returned, so an unchanged first Save confirms exactly (#69).
// Must equal public/content-csp.js CONTENT_CSP (tests/section-studio-save.test.mjs).
export const RENDERER_CSP_META =
  '<meta http-equiv="Content-Security-Policy" content="' +
  "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'; object-src 'none'; frame-src 'none'; connect-src 'none'" +
  '">';
const studioHtml = (html) =>
  typeof html === "string" && html.split(RENDERER_CSP_META).length === 2
    ? html.replace(RENDERER_CSP_META, "")
    : null;

async function hash(html) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(html));
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function createStudioSaveClient({
  mode,
  transport,
  journal,
  allowTransfer = () => false,
  allowRollingTransfer = null,
  allowBriefTransfer = () => false,
  // A mounted caller must bind this synchronous predicate to its captured
  // account/session epoch. The default is for isolated legacy test fixtures.
  contextIsCurrent = () => true,
  newId = () => crypto.randomUUID(),
  // Optional (#69): the exact {sectionContractVersion, sections} that a
  // section-based Create rendered into these page bytes, or null. Only a
  // first Save of a new website uses it; anything else saves the HTML.
  sectionsFor = null,
  rollingAutosave = false,
} = {}) {
  const enabled = studioModeAllowed(mode);
  const rollingEnabled = enabled && rollingAutosave === true;
  let rollingCapability =
    mode === "test" && rollingEnabled ? { available: true, writeAllowed: true } : null;
  async function ensureRollingCapability(refresh = false) {
    if (!rollingEnabled) return { status: "disabled" };
    if (mode === "test" || (rollingCapability && !refresh))
      return { status: "ok", value: rollingCapability };
    const result = await request("/api/workspace/rolling-capability");
    if (result.status !== "ok") {
      rollingCapability = null;
      return result;
    }
    const cap = result.value;
    if (
      !exactKeys(cap, ["available", "writeAllowed"]) ||
      typeof cap.available !== "boolean" ||
      typeof cap.writeAllowed !== "boolean" ||
      (!cap.available && cap.writeAllowed)
    ) {
      rollingCapability = null;
      return unknown();
    }
    rollingCapability = { available: cap.available, writeAllowed: cap.writeAllowed };
    return { status: "ok", value: rollingCapability };
  }
  const firstSaveSections = (html) => {
    try {
      const s = typeof sectionsFor === "function" ? sectionsFor(html) : null;
      return s &&
        typeof s === "object" &&
        Object.keys(s).length === 2 &&
        s.sectionContractVersion === 1 &&
        Array.isArray(s.sections)
        ? s
        : null;
    } catch {
      return null;
    }
  };
  const busy = new Set();
  // Per captured lease; only successful canonical observations, not list data
  // or receipt IDs. The History response may race a later acknowledged Save.
  const observed = new Map();
  function observe(projectId, value) {
    const previous = observed.get(projectId);
    if (!previous || value.draftVersion > previous.draftVersion)
      observed.set(projectId, { revisionId: value.revisionId, draftVersion: value.draftVersion });
  }
  const route = (projectId) => "/api/projects/" + projectId;
  const currentContext = () => {
    try {
      return contextIsCurrent() === true;
    } catch {
      // Identity state can become unavailable during logout or unmount.
      // Treat that as a lost session, not a rejected promise or stale notice.
      return false;
    }
  };
  async function request(
    path,
    body,
    method = body === undefined ? "GET" : "POST",
    expectedStatus = 200,
    readHeaders = undefined,
  ) {
    // No await between the epoch check and transport invocation.
    if (!currentContext()) return changed();
    const response = await transport(path, {
      method,
      credentials: "same-origin",
      redirect: "error",
      cache: "no-store",
      ...(body === undefined
        ? readHeaders
          ? { headers: readHeaders }
          : {}
        : {
            headers: { "Content-Type": "application/json", "X-Liveward-Mutation": "1" },
            body: JSON.stringify(body),
          }),
    });
    if (!currentContext()) return changed();
    if (!response || response.redirected) return unknown();
    const value = await response.json();
    if (!currentContext()) return changed();
    if (response.status === 401 && exactError(value, "session_ended")) {
      return { status: "session_ended" };
    }
    if (response.status === 404 && exactError(value, "not_found")) {
      return { status: "not_found" };
    }
    if (response.status === 409 && exactError(value, "session_changed")) return changed();
    if (response.status === 409 && exactError(value, "conflict")) {
      return { status: "conflict" };
    }
    if (rollingEnabled && response.status === 409 && path.includes("/rolling-draft")) {
      for (const status of ["stale_base", "unsupported_revision", "rolling_paused"]) {
        if (exactError(value, status)) return { status };
      }
    }
    if (
      rollingEnabled &&
      response.status === 429 &&
      path.endsWith("/rolling-draft") &&
      exactError(value, "rolling_limit")
    )
      return { status: "rolling_limit" };
    if (response.status === 503 && exactError(value, "capacity_unavailable")) {
      return { status: "capacity" };
    }
    if (response.status !== expectedStatus) return unknown();
    return { status: "ok", value };
  }
  async function current(projectId, { render = true } = {}) {
    const result = await request(route(projectId));
    if (result.status !== "ok") return result;
    const p = result.value?.project;
    if (!p || p.id !== projectId || !version(p.draftVersion)) return unknown();
    if (p.revisionId === null && p.draftVersion === 0 && p.revision === null) {
      observe(projectId, p);
      return { status: "empty", project: p };
    }
    if (!id(p.revisionId) || p.draftVersion === 0 || p.revision?.id !== "rev-" + p.revisionId) {
      return unknown();
    }
    if (p.revision.documentContractVersion !== 1 && p.revision.sectionContractVersion === 1) {
      if (!render) {
        observe(projectId, p);
        return { status: "structured", project: p };
      }
      // Section revision: read the page rendered from exactly this revision.
      const rendered = await request(
        route(projectId) + "/revisions/" + encodeURIComponent(p.revisionId),
      );
      // A server without the section routes cannot render it for Studio.
      if (rendered.status === "not_found") {
        observe(projectId, p);
        return { status: "unsupported_revision", project: p };
      }
      if (rendered.status !== "ok") return rendered;
      const html = studioHtml(rendered.value?.html);
      if (
        rendered.value?.projectId !== projectId ||
        rendered.value?.revisionId !== p.revisionId ||
        !validPrivateDocument({ documentContractVersion: 1, html })
      )
        return unknown();
      observe(projectId, p);
      return {
        status: "ok",
        // structured marks a page that only the section routes may change.
        project: {
          ...p,
          structured: true,
          revision: { id: p.revision.id, documentContractVersion: 1, html },
        },
      };
    }
    if (p.revision.documentContractVersion !== 1) {
      observe(projectId, p);
      return { status: "unsupported_revision", project: p };
    }
    if (!validPrivateDocument({ documentContractVersion: 1, html: p.revision.html })) {
      return unknown();
    }
    observe(projectId, p);
    return { status: "ok", project: p };
  }
  async function confirm(record, receipt) {
    if (!id(receipt?.revisionId) || receipt.draftVersion !== record.draftVersion + 1) {
      return unknown();
    }
    let live = await current(record.projectId, { render: false });
    if (
      live.status !== "ok" &&
      live.status !== "unsupported_revision" &&
      live.status !== "structured"
    ) {
      return live.status === "empty" ? unknown() : live;
    }
    const p = live.project;
    // A receipt proves one write, not the currently visible draft.
    if (p.draftVersion < receipt.draftVersion) return unknown();
    if (p.draftVersion > receipt.draftVersion) {
      if (!currentContext()) return changed();
      if (!(await journal.clear(record.projectId, record.operationId))) return unknown();
      return { status: "newer_revision", revisionId: p.revisionId, draftVersion: p.draftVersion };
    }
    // Same-version mismatches indicate inconsistent authority, not a newer edit.
    if (p.revisionId !== receipt.revisionId) return unknown();
    // A section first Save confirms against the page rendered from what was
    // stored, which must be the exact bytes that were saved (#69).
    if (live.status === "structured") {
      live = await current(record.projectId);
      if (
        live.status !== "ok" ||
        live.project.revisionId !== receipt.revisionId ||
        live.project.draftVersion !== receipt.draftVersion
      )
        return unknown();
    }
    if (live.status !== "ok") return unknown();
    if ((await hash(live.project.revision.html)) !== record.contentHash) return unknown();
    if (!currentContext()) return changed();
    if (!(await journal.clear(record.projectId, record.operationId))) return unknown();
    return {
      status: "confirmed",
      revisionId: p.revisionId,
      draftVersion: p.draftVersion,
      contentHash: record.contentHash,
    };
  }
  async function dispatch(record, html, firstAttempt = false) {
    // The first Save of an unchanged section-based Create page stores its
    // section revision; every other Save stores the HTML document (#69).
    const sections =
      record.draftVersion === 0 && record.baseRevisionId === null ? firstSaveSections(html) : null;
    if (record.rollingToken !== undefined && !rollingEnabled) return unknown();
    const result = await request(
      route(record.projectId) + (record.rollingToken ? "/rolling-draft/promote" : "/draft"),
      {
        operationId: record.operationId,
        baseRevisionId: record.baseRevisionId,
        draftVersion: record.draftVersion,
        ...(record.rollingToken ? { expectedToken: record.rollingToken } : {}),
        ...(sections ? { revision: sections } : { document: { documentContractVersion: 1, html } }),
      },
    );
    // A terminal refusal after a previous unknown attempt is not sufficient
    // to discard that original operation. Keep the journal for status check.
    if (result.status !== "ok") {
      if (
        firstAttempt &&
        ["capacity", "conflict", "stale_base", "unsupported_revision"].includes(result.status)
      ) {
        if (!currentContext()) return changed();
        if (!(await journal.clear(record.projectId, record.operationId))) return unknown();
      }
      return result;
    }
    return confirm(record, result.value);
  }
  // A local journal error before dispatch is not evidence that a remote
  // mutation happened. Distinguish it from a lost response after a POST.
  async function readPending(projectId) {
    try {
      return { record: await journal.read(projectId) };
    } catch {
      return { status: "storage_unavailable" };
    }
  }
  async function reservePending(record) {
    try {
      return { reserved: await journal.reserve(record) };
    } catch {
      return { status: "storage_unavailable" };
    }
  }
  async function guarded(projectId, task) {
    if (!enabled) return { status: "disabled" };
    if (!id(projectId)) return { status: "invalid" };
    if (!currentContext()) return changed();
    if (busy.has(projectId)) return { status: "busy" };
    busy.add(projectId);
    try {
      if (!currentContext()) return changed();
      const result = await task();
      return currentContext() ? result : changed();
    } catch {
      // A rejected old-session request is not a notice for the new session.
      return currentContext() ? unknown() : changed();
    } finally {
      busy.delete(projectId);
    }
  }
  async function readRollingSnapshot(projectId, refreshCapability = true) {
    if (!rollingEnabled) return { status: "disabled" };
    const capability = await ensureRollingCapability(refreshCapability);
    if (capability.status !== "ok") return capability;
    if (!capability.value.available) return { status: "disabled" };
    const presentation = mode === "test" ? {} : { writeAllowed: capability.value.writeAllowed };
    if (!id(projectId)) return { status: "invalid" };
    const r = await request(route(projectId) + "/rolling-draft");
    if (r.status !== "ok") return r;
    const value = r.value;
    if (!exactKeys(value, ["rolling"])) return unknown();
    if (value.rolling === null) return { status: "ok", rolling: null, ...presentation };
    const slot = value.rolling;
    if (
      !exactKeys(slot, ["token", "baseRevisionId", "draftVersion", "html", "updatedAt", "stale"]) ||
      !id(slot.token) ||
      !id(slot.baseRevisionId) ||
      !version(slot.draftVersion) ||
      slot.draftVersion < 1 ||
      !validPrivateDocument({ documentContractVersion: 1, html: slot.html }) ||
      !Number.isSafeInteger(slot.updatedAt) ||
      slot.updatedAt < 0 ||
      typeof slot.stale !== "boolean"
    )
      return unknown();
    return { status: "ok", rolling: slot, ...presentation };
  }

  // List and history do not acquire the mutation lock, touch the journal,
  // or perform Save/Check. They may run with denied IndexedDB; the mounted
  // caller must still fence paint against its own current project and epoch.
  async function readOnly(task) {
    if (!enabled) return { status: "disabled" };
    if (!currentContext()) return changed();
    try {
      const result = await task();
      return currentContext() ? result : changed();
    } catch {
      return currentContext() ? unknown() : changed();
    }
  }
  // An operation acknowledgement is intentionally not a current project:
  // its stored inputVersion belongs to this exact operation, and the server
  // response's null revisionId does not say that today's draft is empty.
  function briefAcknowledgement(result, operationId, expectedVersion, projectId, title) {
    if (result.status !== "ok") return result;
    const value = result.value;
    const p = value?.project;
    if (
      !exactKeys(value, ["project"]) ||
      !validSummary(p) ||
      p.inputVersion !== expectedVersion ||
      p.revisionId !== null ||
      (projectId !== null && p.id !== projectId) ||
      (title !== null && p.title !== title)
    )
      return unknown();
    return {
      status: "accepted",
      operationId,
      projectId: p.id,
      inputVersion: p.inputVersion,
      title: p.title,
    };
  }
  return Object.freeze({
    list({ dashboard = false } = {}) {
      return readOnly(async () => {
        const result = await request(
          "/api/projects",
          undefined,
          "GET",
          200,
          dashboard ? { Accept: "application/vnd.liveward.dashboard+json" } : undefined,
        );
        if (result.status !== "ok") return result;
        const value = result.value;
        if (
          !exactKeys(value, ["projects"]) ||
          !Array.isArray(value.projects) ||
          value.projects.length > 50 ||
          !value.projects.every((p) => {
            if (!dashboard || !p || !Object.hasOwn(p, "publicationState")) return validSummary(p);
            const { publicationState, ...summary } = p;
            return (
              validSummary(summary) &&
              ["private", "published", "unpublished_changes", "unconfirmed"].includes(
                publicationState,
              )
            );
          }) ||
          new Set(value.projects.map((p) => p.id)).size !== value.projects.length
        )
          return unknown();
        return { status: "ok", projects: value.projects };
      });
    },
    history(projectId, minimumDraftVersion = 0) {
      return readOnly(async () => {
        if (!id(projectId) || !version(minimumDraftVersion)) return { status: "invalid" };
        const result = await request(route(projectId) + "/history");
        if (result.status !== "ok") return result;
        const value = result.value;
        if (!validHistory(value, projectId)) return unknown();
        const previous = observed.get(projectId);
        if (value.draftVersion < Math.max(minimumDraftVersion, previous?.draftVersion ?? 0))
          return { status: "stale_history" };
        if (
          previous?.draftVersion === value.draftVersion &&
          previous.revisionId !== value.revisionId
        )
          return unknown();
        observe(projectId, value);
        return { status: "ok", ...value };
      });
    },
    // Explicit caller-supplied operation IDs: the mount keeps original intent
    // under the captured lease. No implicit IDs, retries or journal overwrite.
    createProject({ operationId, title, brief } = {}) {
      return guarded(operationId, async () => {
        if (!validTitle(title) || !validBrief(brief)) return { status: "invalid" };
        const normalized = title.trim();
        if (
          (await allowBriefTransfer({ kind: "create", operationId, title: normalized, brief })) !==
          true
        )
          return { status: "local_only" };
        const result = await request(
          "/api/projects",
          { operationId, title: normalized, brief },
          "POST",
          201,
        );
        return briefAcknowledgement(result, operationId, 1, null, normalized);
      });
    },
    saveBrief({ projectId, operationId, expectedInputVersion, brief } = {}) {
      return guarded(projectId, async () => {
        if (
          !id(operationId) ||
          !version(expectedInputVersion) ||
          expectedInputVersion < 1 ||
          expectedInputVersion >= Number.MAX_SAFE_INTEGER - 1 ||
          !validBrief(brief)
        )
          return { status: "invalid" };
        if (
          (await allowBriefTransfer({
            kind: "brief",
            projectId,
            operationId,
            expectedInputVersion,
            brief,
          })) !== true
        )
          return { status: "local_only" };
        const result = await request(
          route(projectId),
          { operationId, expectedInputVersion, brief },
          "PATCH",
        );
        return briefAcknowledgement(result, operationId, expectedInputVersion + 1, projectId, null);
      });
    },
    reopen(projectId) {
      return guarded(projectId, () => current(projectId));
    },
    save({ projectId, baseRevisionId, draftVersion, html, rollingToken } = {}) {
      return guarded(projectId, async () => {
        if (
          rollingToken !== undefined &&
          (!rollingEnabled || !id(rollingToken) || draftVersion < 1)
        )
          return { status: "invalid" };
        if (
          !version(draftVersion) ||
          !(draftVersion === 0 ? baseRevisionId === null : id(baseRevisionId)) ||
          !validPrivateDocument({ documentContractVersion: 1, html })
        ) {
          return { status: "invalid" };
        }
        if ((await allowTransfer(html)) !== true) return { status: "local_only" };
        const pending = await readPending(projectId);
        if (pending.status) return pending;
        if (pending.record) return { status: "pending_operation" };
        // A whole-page Save over a section head (photo, Refine, palette,
        // autosave) is stored as a whole page; sections then report
        // unavailable for that site rather than refusing the edit (#69).
        const access = await current(projectId, { render: false });
        if (access.status !== "ok" && access.status !== "empty" && access.status !== "structured")
          return access;
        if (
          access.project.revisionId !== baseRevisionId ||
          access.project.draftVersion !== draftVersion
        ) {
          return { status: "conflict" };
        }
        if (rollingEnabled && draftVersion > 0 && rollingToken === undefined) {
          const working = await readRollingSnapshot(projectId, false);
          if (working.status !== "ok" && working.status !== "disabled") return working;
          if (working.rolling) return { status: "rolling_resolution_required" };
        }
        if (rollingToken !== undefined) {
          const capability = await ensureRollingCapability();
          if (capability.status !== "ok") return capability;
          if (!capability.value.available) return { status: "rolling_resolution_required" };
        }
        const record = {
          projectId,
          operationId: newId(),
          baseRevisionId,
          draftVersion,
          contentHash: await hash(html),
          ...(rollingToken !== undefined ? { rollingToken } : {}),
        };
        if (!validRecord(record, projectId)) return { status: "invalid" };
        // Reserve atomically before the first write. Journal stores no HTML.
        if (!currentContext()) return changed();
        const reservation = await reservePending(record);
        if (reservation.status) return reservation;
        if (reservation.reserved !== true) return { status: "pending_operation" };
        // Only a definitive write refusal on the first attempt clears the
        // journal. A failed confirmation read must preserve the operation.
        return dispatch(record, html, true);
      });
    },
    // Local rolling mode. The lease-bound caller holds the token from an
    // exact read/ack. An unconfirmed write is resolved by reading the slot;
    // never silently replay or proceed with another token.
    readRolling(projectId) {
      return readOnly(() => readRollingSnapshot(projectId));
    },
    putRolling({ projectId, operationId, baseRevisionId, draftVersion, expectedToken, html } = {}) {
      return guarded(projectId, async () => {
        if (!rollingEnabled) return { status: "disabled" };
        const capability = await ensureRollingCapability();
        if (capability.status !== "ok") return capability;
        if (!capability.value.available) return { status: "disabled" };
        if (!capability.value.writeAllowed) return { status: "rolling_paused" };
        if (
          !id(operationId) ||
          !id(baseRevisionId) ||
          !version(draftVersion) ||
          draftVersion < 1 ||
          !(expectedToken === null || id(expectedToken)) ||
          operationId === expectedToken ||
          !validPrivateDocument({ documentContractVersion: 1, html })
        )
          return { status: "invalid" };
        const transfer =
          typeof allowRollingTransfer === "function"
            ? await allowRollingTransfer({ projectId, baseRevisionId, draftVersion, html })
            : mode === "test"
              ? await allowTransfer(html)
              : false;
        if (transfer !== true) return { status: "local_only" };
        const pending = await readPending(projectId);
        if (pending.status) return pending;
        if (pending.record) return { status: "pending_operation" };
        const live = await current(projectId, { render: false });
        if (live.status === "structured") return { status: "unsupported_revision" };
        if (live.status !== "ok") return live;
        if (
          live.project.revisionId !== baseRevisionId ||
          live.project.draftVersion !== draftVersion
        )
          return { status: "conflict" };
        const r = await request(
          route(projectId) + "/rolling-draft",
          {
            operationId,
            baseRevisionId,
            draftVersion,
            expectedToken,
            document: { documentContractVersion: 1, html },
          },
          "PUT",
        );
        if (r.status === "rolling_paused" && rollingCapability)
          rollingCapability = { ...rollingCapability, writeAllowed: false };
        if (r.status !== "ok") return r;
        if (
          !exactKeys(r.value, ["token", "baseRevisionId", "draftVersion"]) ||
          r.value.token !== operationId ||
          r.value.baseRevisionId !== baseRevisionId ||
          r.value.draftVersion !== draftVersion
        )
          return unknown();
        return { status: "confirmed", ...r.value };
      });
    },
    discardRolling({ projectId, expectedToken, confirmed = false } = {}) {
      return guarded(projectId, async () => {
        if (!rollingEnabled) return { status: "disabled" };
        const capability = await ensureRollingCapability();
        if (capability.status !== "ok") return capability;
        if (!capability.value.available) return { status: "disabled" };
        if (confirmed !== true || !id(expectedToken)) return { status: "invalid" };
        const pending = await readPending(projectId);
        if (pending.status) return pending;
        if (pending.record) return { status: "pending_operation" };
        const r = await request(route(projectId) + "/rolling-draft/discard", { expectedToken });
        if (r.status !== "ok") return r;
        return exactKeys(r.value, ["rolling"]) && r.value.rolling === null
          ? { status: "confirmed" }
          : unknown();
      });
    },
    check(projectId, { includeContext = false } = {}) {
      return guarded(projectId, async () => {
        const pending = await readPending(projectId);
        if (pending.status) return pending;
        const record = pending.record;
        if (!record) return { status: "no_pending_operation" };
        if (!validRecord(record, projectId)) return unknown();
        const result = await request(route(projectId) + "/draft/operations/" + record.operationId);
        if (result.status !== "ok") return result;
        if (result.value?.status === "not_recorded") return unknown();
        if (result.value?.status !== "recorded") return unknown();
        const checked = await confirm(record, result.value);
        // The original journal record is the base of the operation, not the
        // currently reopened head. It may already have been cleared by confirm.
        // Return only the two existing base fields when the local adapter asks.
        if (includeContext === true && ["confirmed", "newer_revision"].includes(checked.status))
          return {
            ...checked,
            checkedBase: {
              baseRevisionId: record.baseRevisionId,
              draftVersion: record.draftVersion,
            },
          };
        return checked;
      });
    },
    replay(projectId, html) {
      return guarded(projectId, async () => {
        const pending = await readPending(projectId);
        if (pending.status) return pending;
        const record = pending.record;
        if (!validRecord(record, projectId)) return unknown();
        if (
          !validPrivateDocument({ documentContractVersion: 1, html }) ||
          (await hash(html)) !== record.contentHash
        )
          return { status: "original_draft_required" };
        if ((await allowTransfer(html)) !== true) return { status: "local_only" };
        // Revalidate the current account's access before sending the original
        // bytes. A different signed-in account must not replay a private draft.
        // As in save(): a whole-page replay over a section head is stored.
        const access = await current(projectId, { render: false });
        if (access.status !== "ok" && access.status !== "empty" && access.status !== "structured")
          return access;
        return dispatch(record, html);
      });
    },
  });
}
