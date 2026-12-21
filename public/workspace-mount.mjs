// Mounted Studio candidate entry point (local candidate, Dec 21).
// Wires the #184/#204 bound-session/workspace mount model into a real
// Studio DOM entry. Default-off: unless WORKSPACE_MOUNT_ENABLED is
// exactly "true", legacy Studio is untouched. Publishing stays off
// (FE-1 publish gate); no generation/inference happens here.
// Transport is same-origin fetch with the bound-request headers;
// identity/projects endpoints are injected so the exact #184/#204
// route mount (ChatGPT) can be pointed at without UI changes.
//
// Mounted-evidence fixes (Dec 21, local only — not pushed):
// - save copy reads the real autosave statuses (clean/dirty/saving/
//   conflict/offline/error/quarantined) via saveLabel; the previous
//   copy read invented fields, so a clean buffer never showed
//   "Saved" and the publish gate could never see a saved draft.
// - a lost/malformed save ack shows "Check save status" (unknown),
//   never a fake "Saved"; the buffer is unstuck to error+pending so
//   an explicit retry is CAS-protected.
// - dashboard list paints only on a bound-settle accept (array or
//   {projects,epoch,accountRef} payloads), without requiring an open
//   project; open() normalizes revision->baseRevision.
// - pageshow/popstate (native Back/Forward, BFCache) hides
//   account-bound UI synchronously, then re-verifies identity.
// - account switch in another tab (storage/BroadcastChannel hint)
//   re-verifies identity here; held Save/History/list responses
//   from the previous account are discarded, never settled/painted,
//   and quarantine is acknowledged so explicit re-open works.
// - storage-denied is probed and surfaced in UI; work continues
//   in-memory and nothing claims a local save.
// - edit() marks dirty and debounces autosave; focus is restored
//   across dashboard re-renders and moved to the heading on
//   dashboard navigation.
// - sign-out fix (evidence round 2): an identity 401 is a signed-out
//   read, not a malformed one — it ends the session, clears painted
//   account UI, fences held Save/History/list responses (never a
//   post-sign-out "Saved"), and shows truthful signed-out copy.
//   Transient/malformed reads still keep a provably live session.
// - a save in another tab surfaces a stale notice here instead of
//   going silently stale; coming back online retries a failed/
//   unknown save once (CAS-protected).
import {
  createSession,
  acceptIdentityRead,
  acknowledgeQuarantine,
  confirmSignOut,
  openProject,
  editProject,
} from "./workspace-session.mjs";
import { listVisibility, goToDashboard, cardBadge } from "./dashboard-nav.mjs";
import {
  planBoundRead,
  planBoundSave,
  settleBoundSave,
  settleBoundRead,
  capturePresentation,
  settlePresentation,
} from "./bound-session.mjs";
import { saveLabel } from "./autosave-controller.mjs";
import { fe1Enabled, fe1PublishGate } from "./r92-fe1.mjs";

export const mountEnabled = (flags = {}) => flags?.WORKSPACE_MOUNT_ENABLED === "true";

export function saveStatusCopy(session, { unknown = false } = {}) {
  const a = session?.autosave;
  if (unknown) return "Check save status";
  if (!a) return "Not saved yet";
  if (a.status === "unknown" || a.pendingUnknown) return "Check save status";
  if (a.status === "quarantined") return "Saved copy unavailable — your edits are kept here";
  return saveLabel(a); // clean->Saved, dirty, saving, conflict, offline, error
}

const IDENTITY_STORAGE_KEY = "liveward:identity-epoch";
const REMOTE_SAVE_STORAGE_KEY = "liveward:remote-save";

export function createStudioMount({
  document: doc,
  fetchFn,
  flags = {},
  endpoints = {},
  now = () => Date.now(),
  getDraftHtml = () => "",
  events = null,
  storage = undefined,
  channel = undefined,
  autosaveMs = 1500,
  timers = null,
} = {}) {
  const root = doc?.documentElement;
  if (!mountEnabled(flags)) {
    if (root) root.dataset.workspaceMount = "off";
    return Object.freeze({ enabled: false, reason: "flag_off" });
  }
  if (root) root.dataset.workspaceMount = "on";
  const setT = timers?.setTimeout ?? globalThis.setTimeout?.bind(globalThis);
  const clearT = timers?.clearTimeout ?? globalThis.clearTimeout?.bind(globalThis);
  let session = createSession();
  let saveUnknown = false;
  let checking = false;
  let signedOut = false;
  let staleNote = false;
  let autosaveTimer = null;
  let lastToken = null;
  const ep = { identity: "/api/account-binding", projects: "/api/projects", ...endpoints };

  const section = doc.createElement("section");
  section.id = "workspaceMount";
  section.setAttribute("aria-labelledby", "workspaceMountTitle");
  section.innerHTML =
    '<h2 id="workspaceMountTitle" tabindex="-1">Your websites</h2>' +
    '<p id="workspaceSaveStatus" role="status">Not saved yet</p>' +
    '<button id="workspaceCheckSave" type="button" hidden>Check save status</button>' +
    '<p id="workspaceStorageNote" role="note" hidden></p>' +
    '<ul id="workspaceProjectList"></ul>' +
    '<button id="workspaceSave" type="button">Save</button>' +
    '<button id="workspaceHistory" type="button">History</button>' +
    '<ul id="workspaceHistoryList"></ul>' +
    '<p id="workspacePublishNote">Publishing isn\'t available yet</p>';
  (doc.querySelector("main") || doc.body).appendChild(section);
  const titleEl = section.querySelector("#workspaceMountTitle");
  const statusEl = section.querySelector("#workspaceSaveStatus");
  const checkBtn = section.querySelector("#workspaceCheckSave");
  const storageNoteEl = section.querySelector("#workspaceStorageNote");
  const listEl = section.querySelector("#workspaceProjectList");
  const historyEl = section.querySelector("#workspaceHistoryList");

  // Storage probe: denied storage (private mode, blocked cookies)
  // must surface in UI, never throw or fake a local save.
  let store = storage;
  if (store === undefined) {
    try {
      store = globalThis.localStorage ?? null;
    } catch {
      store = null;
    }
  }
  let storageDenied = false;
  if (store) {
    try {
      store.setItem("liveward:probe", "1");
      store.removeItem("liveward:probe");
    } catch {
      storageDenied = true;
    }
  } else if (storage !== null) {
    storageDenied = typeof window !== "undefined";
  }
  if (storageDenied) {
    storageNoteEl.hidden = false;
    storageNoteEl.textContent =
      "Browser storage is unavailable here, so drafts can't be kept on this device. " +
      "Saving to your account still works while this tab stays open.";
  }
  const announceIdentity = () => {
    // Hint only (epoch, no account ref): other tabs re-verify.
    try {
      store?.setItem(IDENTITY_STORAGE_KEY, String(session.identity?.epoch ?? 0));
    } catch {
      /* denied: note already shown */
    }
    try {
      chan?.postMessage?.({ type: "identity", epoch: session.identity?.epoch ?? 0 });
    } catch {
      /* hint only */
    }
  };
  let chan = channel;
  if (chan === undefined) {
    try {
      chan =
        typeof window !== "undefined" && typeof BroadcastChannel === "function"
          ? new BroadcastChannel("liveward-identity")
          : null;
    } catch {
      chan = null;
    }
  }

  const render = () => {
    statusEl.textContent = checking
      ? "Checking your account…"
      : signedOut
        ? "You're signed out — sign in again to see your websites"
        : staleNote
          ? `${saveStatusCopy(session, { unknown: saveUnknown })} — a newer version was saved in another tab`
          : saveStatusCopy(session, { unknown: saveUnknown });
    checkBtn.hidden = !saveUnknown || signedOut;
  };
  const announceRemoteSave = (projectId) => {
    try {
      store?.setItem(REMOTE_SAVE_STORAGE_KEY, JSON.stringify({ projectId, at: now() }));
    } catch {
      /* hint only */
    }
    try {
      chan?.postMessage?.({ type: "saved", projectId });
    } catch {
      /* hint only */
    }
  };
  const onRemoteSave = (projectId) => {
    if (signedOut || session.identity?.status !== "active") return;
    const openId = session.autosave?.projectId;
    if (
      projectId &&
      openId === projectId &&
      ["dirty", "saving", "conflict", "error", "offline"].includes(session.autosave?.status)
    ) {
      staleNote = true;
      render(); // never silently stale over unsaved work
    } else {
      refreshProjects().catch(() => {});
    }
  };
  const hideAccountUi = () => {
    listEl.innerHTML = "";
    historyEl.innerHTML = "";
  };
  // After a switch/quarantine, acknowledge so an explicit re-open
  // under the new identity can proceed (never resurrects buffers).
  const ackQuarantineIfNeeded = () => {
    if (session.identity?.status === "quarantined" || session.autosave?.status === "quarantined")
      session = acknowledgeQuarantine(session);
  };
  const identityMatches = (binding) =>
    session.identity?.status === "active" &&
    session.identity.accountRef === binding?.accountRef &&
    session.identity.epoch === binding?.epoch;

  async function refreshIdentity() {
    let read = null,
      status = null,
      error = null;
    try {
      const res = await fetchFn(ep.identity, {
        credentials: "same-origin",
        cache: "no-store",
        redirect: "manual",
      });
      status = res?.status ?? null;
      const body = await res?.json?.().catch(() => null);
      if (res?.ok) read = body;
      else error = body?.error ?? null;
    } catch {
      read = null;
    }
    // 401/unauthorized is a signed-out read, NOT malformed: end the
    // session (epoch bump fences held responses), clear painted
    // account UI, and never let a held save settle "Saved" after.
    if (status === 401 || error === "unauthorized") {
      session = confirmSignOut(session, "sign_out_discard_local").session;
      signedOut = true;
      saveUnknown = false;
      staleNote = false;
      hideAccountUi();
      announceIdentity();
      render();
      return { session, accepted: false, reason: "signed_out", hideDraft: true };
    }
    const r = acceptIdentityRead(session, read, now());
    if (r.accepted) signedOut = false;
    session = r.session;
    if (r.hideDraft) {
      hideAccountUi();
      saveUnknown = false;
    }
    // Quarantine acknowledged here: held responses are fenced by
    // identityMatches/presentation at settle, so clearing the old
    // buffer now cannot let a late ack paint or mark anything saved.
    if (r.quarantineBuffers) ackQuarantineIfNeeded();
    if (r.accepted) announceIdentity();
    render();
    return r;
  }

  async function refreshProjects() {
    const plan = planBoundRead(session, "list", now());
    if (!plan.allowed) {
      render();
      return plan;
    }
    const focusedId = doc.activeElement?.dataset?.projectId ?? null;
    let res, payload;
    try {
      res = await fetchFn(ep.projects, {
        credentials: "same-origin",
        cache: "no-store",
        redirect: "manual",
        headers: plan.headers,
      });
      payload = await res.json().catch(() => null);
    } catch {
      listEl.innerHTML = "";
      statusEl.textContent = "Couldn't load your websites — try again";
      return { action: "none", reason: "transport_failed" };
    }
    // Held across an account switch: discard whole, never paint or
    // let the bound settle end the new identity.
    if (!identityMatches(plan.binding)) {
      ackQuarantineIfNeeded();
      render();
      return { action: "discard", reason: "identity_changed" };
    }
    if (res.status === 401 || (res.status === 409 && payload?.error === "session_changed")) {
      const r = await refreshIdentity();
      if (r.accepted) {
        render();
        return { action: "discard", reason: "session_changed" };
      }
      if (signedOut) {
        hideAccountUi();
        render();
        return { action: "discard", reason: "signed_out", hideDraft: true };
      }
    }
    const items = Array.isArray(payload) ? payload : payload?.projects;
    if (
      !Array.isArray(payload) &&
      payload &&
      (payload.epoch !== undefined || payload.accountRef !== undefined)
    ) {
      const vis = listVisibility(session, payload, now());
      if (vis.action !== "show") {
        hideAccountUi();
        render();
        return { action: "discard", reason: vis.reason };
      }
    }
    const settled = settleBoundRead(
      session,
      plan.binding,
      "list",
      { status: res.status, error: payload?.error },
      items,
      now(),
    );
    session = settled.session ?? session;
    if (settled.action !== "accept") {
      if (settled.hideDraft) hideAccountUi();
      ackQuarantineIfNeeded();
      render();
      return settled;
    }
    listEl.innerHTML = "";
    if (!items.length) {
      const li = doc.createElement("li");
      li.textContent = "No websites yet";
      listEl.appendChild(li);
    }
    for (const p of items) {
      const li = doc.createElement("li");
      const btn = doc.createElement("button");
      btn.type = "button";
      if (btn.dataset) btn.dataset.projectId = p.projectId;
      const badge = cardBadge(session, p.projectId);
      btn.textContent = (p.title || "Untitled website") + (badge ? ` — ${badge}` : "");
      btn.addEventListener("click", () => open(p));
      li.appendChild(btn);
      listEl.appendChild(li);
      if (focusedId && p.projectId === focusedId) btn.focus?.();
    }
    render();
    return settled;
  }

  function open(project) {
    const target = {
      projectId: project?.projectId,
      baseRevision: Number.isInteger(project?.baseRevision)
        ? project.baseRevision
        : Number.isInteger(project?.revision)
          ? project.revision
          : undefined,
    };
    const r = openProject(session, target, now());
    session = r.session ?? session;
    if (r.action === "opened" || r.action === "reloaded" || r.action === "already_open") {
      saveUnknown = false;
      lastToken = null;
    } else if (r.reason === "unsaved_changes") {
      statusEl.textContent = "Save your current website before opening another";
      return r;
    } else if (r.hideDraft) hideAccountUi();
    render();
    return r;
  }

  const tokenFor = (html) => {
    const s = typeof html === "string" ? html : "";
    return s.length ? `draft:${s.length}:${s}` : "draft:empty";
  };

  function edit(html) {
    const token = tokenFor(html ?? getDraftHtml());
    if (token === lastToken && session.autosave?.status === "clean") {
      render();
      return { action: "none", reason: "unchanged" };
    }
    const r = editProject(session, token);
    session = r.session ?? session;
    if (r.action === "schedule" || r.action === "coalesced") {
      lastToken = token;
      if (autosaveTimer !== null) clearT?.(autosaveTimer);
      autosaveTimer =
        setT?.(() => {
          autosaveTimer = null;
          save().catch(() => {});
        }, autosaveMs) ?? null;
    }
    render();
    return r;
  }

  async function save() {
    if (autosaveTimer !== null) {
      clearT?.(autosaveTimer);
      autosaveTimer = null;
    }
    if (session.autosave?.status === "clean" || !session.autosave) edit(getDraftHtml());
    else if (
      session.autosave?.status === "dirty" ||
      session.autosave?.status === "error" ||
      session.autosave?.status === "offline"
    ) {
      // Re-tokenize only if the draft actually moved since dispatch.
      const token = tokenFor(getDraftHtml());
      if (token !== lastToken) edit(getDraftHtml());
    }
    const plan = planBoundSave(session, now());
    session = plan.session ?? session;
    if (plan.action !== "send" || !plan.request) {
      render();
      return plan;
    }
    saveUnknown = false;
    render(); // Saving…
    let res = null,
      ack = null,
      transportFailed = false;
    try {
      res = await fetchFn(`${ep.projects}/${encodeURIComponent(plan.request.projectId)}/draft`, {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        redirect: "manual",
        headers: { ...plan.headers, "content-type": "application/json" },
        body: JSON.stringify(plan.request),
      });
      ack = await res.json().catch(() => null);
    } catch {
      transportFailed = true;
    }
    // Account switched (other tab) while held: discard the ack,
    // never mark the old buffer saved under the new account.
    if (!identityMatches(plan.binding)) {
      ackQuarantineIfNeeded();
      saveUnknown = false;
      render();
      return { action: "discard", reason: "identity_changed", hideDraft: true };
    }
    if (
      !transportFailed &&
      (res.status === 401 || (res.status === 409 && ack?.error === "session_changed"))
    ) {
      const r = await refreshIdentity();
      if (r.accepted) {
        saveUnknown = false;
        render();
        return { action: "discard", reason: "session_changed", hideDraft: true };
      }
      if (signedOut) {
        // Never settle the held ack after sign-out: no "Saved".
        saveUnknown = false;
        hideAccountUi();
        render();
        return { action: "discard", reason: "signed_out", hideDraft: true };
      }
      // Identity unreadable: fall through, bound settle decides.
    }
    // Normalize a plain {revision} ack into the autosave result the
    // bound layer settles; anything else stays malformed/unknown.
    let result = ack;
    if (
      !transportFailed &&
      ack &&
      typeof ack === "object" &&
      !ack.kind &&
      Number.isInteger(ack.revision)
    ) {
      result = {
        kind: res.status === 409 ? "conflict" : "saved",
        seq: plan.binding.saveSeq,
        epoch: plan.binding.epoch,
        revision: ack.revision,
        projectId: plan.request.projectId,
      };
    }
    let settled = transportFailed
      ? settleBoundSave(
          session,
          plan.binding,
          { status: 503 },
          { kind: "error", seq: plan.binding.saveSeq, epoch: plan.binding.epoch },
          now(),
        )
      : settleBoundSave(
          session,
          plan.binding,
          { status: res.status, error: ack?.error },
          result,
          now(),
        );
    session = settled.session ?? session;
    if (transportFailed || session.autosave?.status === "saving") {
      // Ack lost or unusable: unknown, never "Saved". Unstick a
      // still-saving buffer to error+pending for a CAS retry.
      if (session.autosave?.status === "saving") {
        const un = settleBoundSave(
          session,
          plan.binding,
          { status: 503 },
          { kind: "error", seq: plan.binding.saveSeq, epoch: plan.binding.epoch },
          now(),
        );
        session = un.session ?? session;
        settled = un;
      }
      saveUnknown = true;
    }
    if (settled.hideDraft) hideAccountUi();
    ackQuarantineIfNeeded();
    if (!saveUnknown && session.autosave?.status === "clean" && !signedOut) {
      staleNote = false;
      announceRemoteSave(plan.request.projectId);
    }
    render();
    return settled;
  }

  // Dot Dec 21 mounted acceptance: a History response held across a
  // Save must not move the editor off the newer saved revision; held
  // across an account switch it must not paint at all.
  async function history() {
    if (!session.autosave?.projectId) {
      render();
      return { stale: true, reason: "no_project" };
    }
    const before = session.autosave.baseRevision ?? null;
    const projectId = session.autosave.projectId;
    const plan = planBoundRead(session, "read", now());
    if (!plan.allowed) return plan;
    const token = capturePresentation(session, now());
    let res, payload;
    try {
      res = await fetchFn(`${ep.projects}/${encodeURIComponent(projectId)}/history`, {
        credentials: "same-origin",
        cache: "no-store",
        redirect: "manual",
        headers: plan.headers,
      });
      payload = await res.json().catch(() => null);
    } catch {
      return { stale: true, reason: "transport_failed" };
    }
    if (!identityMatches(plan.binding)) {
      ackQuarantineIfNeeded();
      render();
      return { stale: true, reason: "identity_changed" };
    }
    if (res.status === 401 || (res.status === 409 && payload?.error === "session_changed")) {
      const r = await refreshIdentity();
      if (r.accepted) {
        render();
        return { stale: true, reason: "session_changed" };
      }
      if (signedOut) {
        hideAccountUi();
        render();
        return { stale: true, reason: "signed_out" };
      }
      const settled = settleBoundRead(
        session,
        plan.binding,
        "read",
        { status: res.status, error: payload?.error },
        payload,
        now(),
        projectId,
      );
      session = settled.session ?? session;
      hideAccountUi();
      ackQuarantineIfNeeded();
      render();
      return { stale: true, reason: settled.reason };
    }
    if ((session.autosave?.baseRevision ?? null) !== before)
      return { stale: true, reason: "history_held_across_save" };
    if (!token || settlePresentation(session, token, now())?.action !== "present")
      return { stale: true, reason: "presentation_fenced" };
    const revisions = Array.isArray(payload) ? payload : payload?.revisions;
    if (
      !Array.isArray(revisions) ||
      revisions.some((r) => !Number.isInteger(r?.revision) || r.revision < 0) ||
      (payload &&
        !Array.isArray(payload) &&
        payload.projectId !== undefined &&
        payload.projectId !== projectId) ||
      (payload &&
        !Array.isArray(payload) &&
        payload.accountRef !== undefined &&
        payload.accountRef !== plan.binding.accountRef)
    )
      return { stale: true, reason: "malformed_payload" };
    historyEl.innerHTML = "";
    if (!revisions.length) {
      const li = doc.createElement("li");
      li.textContent = "No earlier revisions";
      historyEl.appendChild(li);
    }
    for (const rev of revisions) {
      const li = doc.createElement("li");
      li.textContent = `Revision ${rev.revision}` + (rev.revision === before ? " (current)" : "");
      historyEl.appendChild(li);
    }
    return { stale: false, revisions };
  }

  async function checkSaveStatus() {
    // Re-verify identity, then let History show the server head;
    // unknown clears only once identity is provably live again —
    // the retry Save itself is CAS-protected either way.
    const r = await refreshIdentity();
    if (r.accepted || session.identity?.status === "active") {
      const h = await history();
      if (!h.stale) saveUnknown = false;
    }
    render();
    return { unknown: saveUnknown };
  }

  section.querySelector("#workspaceSave").addEventListener("click", () => save());
  section.querySelector("#workspaceHistory").addEventListener("click", () => history());
  checkBtn.addEventListener("click", () => checkSaveStatus());

  // Native Back/Forward + BFCache: hide account-bound UI first,
  // then re-verify identity before repainting anything.
  const onNavShow = () => {
    checking = true;
    hideAccountUi();
    render();
    refreshIdentity()
      .then(() => refreshProjects())
      .catch(() => {})
      .finally(() => {
        checking = false;
        render();
      });
  };
  const ev = events ?? (typeof window !== "undefined" ? window : null);
  ev?.addEventListener?.("pageshow", onNavShow);
  ev?.addEventListener?.("popstate", onNavShow);
  // Account switch in another tab: hint -> re-verify here. Held
  // responses are fenced by identityMatches at settle time.
  ev?.addEventListener?.("storage", (e) => {
    if (e?.key === REMOTE_SAVE_STORAGE_KEY) {
      let projectId = null;
      try {
        projectId = JSON.parse(e.newValue ?? "null")?.projectId ?? null;
      } catch {
        /* hint only */
      }
      onRemoteSave(projectId);
    } else if (!e || e.key === IDENTITY_STORAGE_KEY || e.key === null)
      refreshIdentity()
        .then(() => refreshProjects())
        .catch(() => {});
  });
  // Back online: retry a failed/unknown save once (CAS-protected);
  // never auto-resend after sign-out or into a conflict.
  ev?.addEventListener?.("online", () => {
    if (signedOut || session.identity?.status !== "active") return;
    if (saveUnknown || ["error", "offline"].includes(session.autosave?.status))
      save().catch(() => {});
  });
  if (chan) {
    const onMsg = (e) => {
      const msg = e?.data ?? e;
      if (msg?.type === "saved") onRemoteSave(msg.projectId ?? null);
      else
        refreshIdentity()
          .then(() => refreshProjects())
          .catch(() => {});
    };
    if (typeof chan.addEventListener === "function") chan.addEventListener("message", onMsg);
    else chan.onmessage = onMsg;
  }

  render();
  return Object.freeze({
    enabled: true,
    fe1: fe1Enabled(flags),
    storageDenied,
    publishGate: () =>
      fe1PublishGate({ saved: saveStatusCopy(session, { unknown: saveUnknown }) === "Saved" }),
    refreshIdentity,
    refreshProjects,
    open,
    edit,
    save,
    history,
    checkSaveStatus,
    dashboard: () => {
      const r = goToDashboard(session, now());
      session = r.session ?? session;
      if (r.hideDraft) hideAccountUi();
      render();
      titleEl.focus?.();
      return r;
    },
    get session() {
      return session;
    },
    get saveUnknown() {
      return saveUnknown;
    },
    get signedOut() {
      return signedOut;
    },
  });
}

// Browser bootstrap (no-op under Node tests).
if (
  typeof document !== "undefined" &&
  typeof fetch === "function" &&
  typeof window !== "undefined"
) {
  const flags = globalThis.__LW_FLAGS__ ?? {};
  createStudioMount({ document, fetchFn: fetch.bind(globalThis), flags, events: window });
}
