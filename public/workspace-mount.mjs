// Mounted Studio candidate entry point (local candidate, Dec 21).
// Wires the #184/#204 bound-session/workspace mount model into a real
// Studio DOM entry. Default-off: unless WORKSPACE_MOUNT_ENABLED is
// exactly "true", legacy Studio is untouched. Publishing stays off
// (FE-1 publish gate); no generation/inference happens here.
// Transport is same-origin fetch with the bound-request headers;
// identity/projects endpoints are injected so the exact #184/#204
// route mount (ChatGPT) can be pointed at without UI changes.
import { createSession, acceptIdentityRead, openProject, editProject } from "./workspace-session.mjs";
import { listVisibility, goToDashboard } from "./dashboard-nav.mjs";
import { planBoundRead, planBoundSave, settleBoundSave, settleBoundRead, capturePresentation, settlePresentation } from "./bound-session.mjs";
import { fe1Enabled, fe1PublishGate } from "./r92-fe1.mjs";

export const mountEnabled = (flags = {}) => flags?.WORKSPACE_MOUNT_ENABLED === "true";

export function saveStatusCopy(session) {
  const a = session?.autosave;
  if (!a) return "Not saved yet";
  if (a.status === "saved" || a.clean) return "Saved";
  if (a.status === "unknown" || a.pendingUnknown) return "Check save status";
  if (a.quarantined) return "Saved copy unavailable — your edits are kept here";
  return "Not saved yet";
}

export function createStudioMount({ document: doc, fetchFn, flags = {}, endpoints = {}, now = () => Date.now(), getDraftHtml = () => "" } = {}) {
  const root = doc?.documentElement;
  if (!mountEnabled(flags)) {
    if (root) root.dataset.workspaceMount = "off";
    return Object.freeze({ enabled: false, reason: "flag_off" });
  }
  if (root) root.dataset.workspaceMount = "on";
  let session = createSession();
  const ep = { identity: "/api/account-binding", projects: "/api/projects", ...endpoints };

  const section = doc.createElement("section");
  section.id = "workspaceMount";
  section.setAttribute("aria-labelledby", "workspaceMountTitle");
  section.innerHTML =
    '<h2 id="workspaceMountTitle">Your websites</h2>' +
    '<p id="workspaceSaveStatus" role="status">Not saved yet</p>' +
    '<ul id="workspaceProjectList"></ul>' +
    '<button id="workspaceSave" type="button">Save</button>' +
    '<button id="workspaceHistory" type="button">History</button>' +
    '<ul id="workspaceHistoryList"></ul>' +
    '<p id="workspacePublishNote">Publishing isn\'t available yet</p>';
  (doc.querySelector("main") || doc.body).appendChild(section);
  const statusEl = section.querySelector("#workspaceSaveStatus");
  const listEl = section.querySelector("#workspaceProjectList");
  const historyEl = section.querySelector("#workspaceHistoryList");
  const render = () => { statusEl.textContent = saveStatusCopy(session); };

  async function refreshIdentity() {
    const res = await fetchFn(ep.identity, { credentials: "same-origin", cache: "no-store", redirect: "manual" });
    const read = res?.ok ? await res.json().catch(() => null) : null;
    const r = acceptIdentityRead(session, read, now());
    session = r.session;
    if (r.hideDraft) { listEl.innerHTML = ""; historyEl.innerHTML = ""; }
    render();
    return r;
  }

  async function refreshProjects() {
    const plan = planBoundRead(session, "list", now());
    if (!plan.allowed) { render(); return plan; }
    const token = capturePresentation(session, now());
    const res = await fetchFn(ep.projects, { credentials: "same-origin", cache: "no-store", redirect: "manual", headers: plan.headers });
    const payload = await res.json().catch(() => null);
    const settled = settleBoundRead(session, plan.binding, "list", { status: res.status }, payload, now());
    session = settled.session ?? session;
    // Async presentation fence: never paint a previous account's list.
    if (!settlePresentation(session, token, now())?.allowed) { listEl.innerHTML = ""; render(); return settled; }
    const vis = listVisibility(session, payload, now());
    const projects = vis?.projects ?? payload?.projects ?? [];
    listEl.innerHTML = "";
    for (const p of projects) {
      const li = doc.createElement("li");
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.textContent = p.title || "Untitled website";
      btn.addEventListener("click", () => open(p));
      li.appendChild(btn);
      listEl.appendChild(li);
    }
    render();
    return settled;
  }

  function open(project) {
    const r = openProject(session, project, now());
    session = r.session ?? session;
    render();
    return r;
  }

  async function save() {
    session = editProject(session, { html: getDraftHtml() }).session ?? session;
    const plan = planBoundSave(session, now());
    session = plan.session ?? session;
    if (plan.action !== "send" || !plan.request) { render(); return plan; }
    const res = await fetchFn(`${ep.projects}/${encodeURIComponent(plan.request.projectId)}/draft`, {
      method: "POST", credentials: "same-origin", cache: "no-store", redirect: "manual",
      headers: { ...plan.headers, "content-type": "application/json" },
      body: JSON.stringify(plan.request),
    });
    const ack = await res.json().catch(() => null);
    const settled = settleBoundSave(session, plan.binding, { status: res.status }, ack, now());
    session = settled.session ?? session;
    render(); // "Saved" only after a confirmed ack settles clean
    return settled;
  }

  // Dot Dec 21 mounted acceptance: a History response held across a
  // Save must not move the editor off the newer saved revision.
  async function history() {
    const before = session?.autosave?.baseRevision ?? null;
    const plan = planBoundRead(session, "read", now());
    if (!plan.allowed) return plan;
    const token = capturePresentation(session, now());
    const res = await fetchFn(`${ep.projects}/${encodeURIComponent(session.autosave.projectId)}/history`, {
      credentials: "same-origin", cache: "no-store", redirect: "manual", headers: plan.headers,
    });
    const payload = await res.json().catch(() => null);
    if ((session?.autosave?.baseRevision ?? null) !== before) return { stale: true, reason: "history_held_across_save" };
    if (!settlePresentation(session, token, now())?.allowed) return { stale: true, reason: "presentation_fenced" };
    historyEl.innerHTML = "";
    for (const rev of payload?.revisions ?? []) {
      const li = doc.createElement("li");
      li.textContent = `Revision ${rev.revision}`;
      historyEl.appendChild(li);
    }
    return { stale: false, revisions: payload?.revisions ?? [] };
  }

  section.querySelector("#workspaceSave").addEventListener("click", () => save());
  section.querySelector("#workspaceHistory").addEventListener("click", () => history());
  // Native Back/Forward: re-verify identity on pageshow (incl.
  // BFCache restore) before painting anything account-bound.
  const onPageShow = () => { refreshIdentity().then(() => refreshProjects()).catch(() => {}); };
  if (typeof addEventListener === "function") addEventListener("pageshow", onPageShow);

  render();
  return Object.freeze({
    enabled: true,
    fe1: fe1Enabled(flags),
    publishGate: () => fe1PublishGate({ saved: saveStatusCopy(session) === "Saved" }),
    refreshIdentity, refreshProjects, open, save, history,
    dashboard: () => { const r = goToDashboard(session, now()); session = r.session ?? session; render(); return r; },
    get session() { return session; },
  });
}

// Browser bootstrap (no-op under Node tests).
if (typeof document !== "undefined" && typeof fetch === "function") {
  const flags = globalThis.__LW_FLAGS__ ?? {};
  createStudioMount({ document, fetchFn: fetch.bind(globalThis), flags });
}
