// Studio join (Job lane, Dec 21 21:28 ET) — JOIN ACTUAL LOCAL PAGE.
// Local candidate only: $0, no push, flag default-off. This module is
// the seam between the actual Studio page (index.html/app.js), the
// workspace mount (workspace-mount.mjs), the account generation wire,
// the save/reopen wire, and Kevin's quota presentation (#219 lane:
// consumed, not rebuilt — see kevin-account-quota-presentation.mjs).
//
// Dot-confirmed backend seams (composition #213 da8810cc, draft):
//   GET  /api/studio/config
//   POST /api/generate
//   GET  /api/workspace/quota
//   POST /api/projects/:id/draft  + operations read (exact read path
//        not yet confirmed — receipt check stays unknown, no resend)
// Nothing here invents a route beyond those four. Auth rides the
// same-origin cookie; no founder token is read, sent, or required in
// joined mode. Guest/section/publishing/billing/AI photos stay off:
// if config claims any of them on, the join refuses to mount.
import { createAccountGenerationWire } from "./account-generation-wire.mjs";
import { createSaveReopenWire, SAVE_LABELS } from "./save-reopen-wire.mjs";
import { presentQuota, FROZEN_QUOTA_COPY, lintQuotaCopy } from "./quota-presenter.mjs";
import {
  createAccountQuotaPresentation,
  isCanonicalQuotaView,
} from "./kevin-account-quota-presentation.mjs";

export const JOIN_ENDPOINTS = Object.freeze({
  config: "/api/studio/config",
  generate: "/api/generate",
  quota: "/api/workspace/quota",
  draft: (projectId) => `/api/projects/${encodeURIComponent(projectId)}/draft`,
});
export const OFF_FEATURES = Object.freeze([
  "guest",
  "guestGeneration",
  "sectionEditing",
  "publishing",
  "billing",
  "aiPhotos",
]);
const freeze = (o) => Object.freeze(o);
const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);

// --- 1. Config flag fetch: default false, exact "true" only ---------
// Boolean true, "True", "1", truthy objects: all OFF. Any transport
// error, non-OK status, redirect, or malformed body: OFF (fail
// closed, legacy page untouched).
export function parseStudioConfig(body) {
  const off = (reason) =>
    freeze({ enabled: false, reason, flags: freeze({}), account: null });
  if (!isObj(body)) return off("config_malformed");
  const flags = isObj(body.flags) ? body.flags : body;
  for (const k of OFF_FEATURES) {
    if (flags?.[k] === "true" || flags?.[k] === true)
      return off("off_feature_enabled:" + k);
  }
  if (flags?.WORKSPACE_MOUNT_ENABLED !== "true") return off("flag_off");
  // Account identity is accepted only in an exact, strict shape.
  // Verified must be boolean true; anything else is unverified and
  // generation/save stay blocked downstream (never guessed).
  const a = isObj(body.account) ? body.account : null;
  const account =
    a &&
    typeof a.accountRef === "string" &&
    a.accountRef.length > 0 &&
    Number.isInteger(a.epoch) &&
    a.epoch >= 0
      ? freeze({
          status: a.status === "active" ? "active" : "signed_out",
          accountRef: a.accountRef,
          epoch: a.epoch,
          verified: a.verified === true,
          // Omit (never false) when unproven: an explicit false is a
          // contradiction signal downstream and must mean "known
          // unverified", not "field absent".
          ...(a.emailVerified === true ? { emailVerified: true } : {}),
        })
      : null;
  return freeze({
    enabled: true,
    reason: "flag_on",
    flags: freeze({ WORKSPACE_MOUNT_ENABLED: "true" }),
    account,
  });
}

export async function fetchStudioConfig(fetchFn) {
  try {
    const res = await fetchFn(JOIN_ENDPOINTS.config, {
      credentials: "same-origin",
      cache: "no-store",
      redirect: "manual",
      headers: { accept: "application/json" },
    });
    if (!res?.ok) return parseStudioConfig(null);
    return parseStudioConfig(await res.json().catch(() => null));
  } catch {
    return parseStudioConfig(null);
  }
}

// --- 2. Quota fetch adapter consuming Kevin's interface -------------
// Kevin's canonical view (isCanonicalQuotaView) is the contract; this
// adapter only fetches GET /api/workspace/quota and maps the payload
// into that view + the frozen-copy presenter input. Malformed or
// partial payloads render unknown with no numbers. Identity switch
// clears the snapshot BEFORE any render (Kevin adapter decision,
// #219 comment 7934301962). Stop-waiting is presentation-only here:
// it never cancels or refunds a server request.
export function mapQuotaPayload(payload) {
  if (!isObj(payload)) return null;
  const view = isObj(payload.quota) ? payload.quota : payload;
  // Already-canonical Kevin view passes through untouched.
  if (isCanonicalQuotaView(view)) return freeze({ ...view });
  const int = (v) => (Number.isInteger(v) ? v : null);
  const gen = int(view.generateRemaining ?? view.generationsRemaining);
  const ref = int(view.refineRemaining ?? view.refinementsRemaining);
  const shared = int(view.sharedAttemptsRemaining ?? view.sharedRemaining);
  if (gen === null || ref === null || shared === null) return null;
  const candidate = {
    status: "known",
    known: true,
    generateCap: 2,
    generateRemaining: gen,
    refineCap: 3,
    refineRemaining: ref,
    sharedAttemptCap: 25,
    sharedAttemptsRemaining: shared,
    sharedComputeExhausted: view.sharedComputeExhausted === true,
    inFlight: view.inFlight === true,
    guestGenerationEnabled: false,
    resetAtUtc:
      typeof view.resetAtUtc === "string" ? view.resetAtUtc : "",
  };
  return isCanonicalQuotaView(candidate) ? freeze(candidate) : null;
}

export function presenterInputFromView(view) {
  if (!isCanonicalQuotaView(view))
    return freeze({ generations: null, refinements: null, sharedPool: "unknown" });
  return freeze({
    generations: freeze({ remaining: view.generateRemaining }),
    refinements: freeze({ remaining: view.refineRemaining }),
    sharedPool:
      view.sharedAttemptsRemaining === 0 || view.sharedComputeExhausted
        ? "exhausted"
        : "available",
  });
}

export function createQuotaFetchAdapter({ fetchFn, presentation, announce } = {}) {
  let snapshot = null;
  let epoch = 0;
  const render = (outcome = null) => {
    const presented = presentQuota(presenterInputFromView(snapshot));
    // Frozen copy guard: stale quota copy can never reach the page.
    if (!lintQuotaCopy([presented.copy, presented.announcement]).ok)
      throw new Error("stale quota copy rejected");
    presentation?.render(snapshot, outcome);
    announce?.(presented.announcement);
    return presented;
  };
  return freeze({
    get snapshot() {
      return snapshot;
    },
    async refresh() {
      const myEpoch = epoch;
      let payload = null;
      try {
        const res = await fetchFn(JOIN_ENDPOINTS.quota, {
          credentials: "same-origin",
          cache: "no-store",
          redirect: "manual",
          headers: { accept: "application/json" },
        });
        if (res?.ok) payload = await res.json().catch(() => null);
      } catch {
        payload = null;
      }
      if (myEpoch !== epoch) return freeze({ stale: true }); // identity moved
      snapshot = mapQuotaPayload(payload);
      return freeze({ stale: false, known: snapshot !== null, presented: render() });
    },
    // Clear first, render second: old account numbers never paint
    // under a new identity, even for one frame.
    identitySwitch() {
      epoch += 1;
      snapshot = null;
      return render({ status: "session_changed" });
    },
    renderOutcome: (outcome) => render(outcome),
  });
}

// --- 3. Generation dispatch (token-free, verified-only) -------------
// The wire owns identity gating, single-flight, canApply fence, and
// outcome classification. This dispatch only performs the one POST
// the wire authorized: content-type header only, cookie auth, no
// Authorization header, no token field, no retry, no fallback.
export function createGenerationDispatch(fetchFn) {
  return async (request) => {
    const res = await fetchFn(request.path ?? JOIN_ENDPOINTS.generate, {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      redirect: "manual",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request.body),
    });
    const body = await res.json().catch(() => null);
    return freeze({ status: res.status, body });
  };
}

// canApply lease fence over the app seam: the draft, project, and
// operation counter must be exactly as captured at submit time.
export function leaseFence(seam) {
  const lease = seam.lease();
  return freeze({
    lease,
    canApply: () => {
      try {
        const now = seam.lease();
        return (
          now.projectId === lease.projectId &&
          now.draftRevision === lease.draftRevision &&
          now.operationSeq === lease.operationSeq &&
          now.html === lease.html
        );
      } catch {
        return false;
      }
    },
  });
}

// --- 4. Save through the save/reopen wire ---------------------------
// One wire per verified identity+epoch. "Saved" only on the wire's
// exact ack; unknown => "Check save status", and the wire yields no
// further dispatch until an exact receipt resolves it (no resend).
// Receipt read path is unconfirmed, so the default receipt check is
// a named stub that resolves nothing — uncertainty stays visible.
export const receiptCheckStub = async () => null; // TODO(Dot/ChatGPT): operations-read path

export function createJoinedSaver({ fetchFn, identity, receiptCheck = receiptCheckStub } = {}) {
  const wire = createSaveReopenWire({
    accountRef: identity?.accountRef,
    epoch: identity?.epoch,
  });
  let openedFor = null;
  const ensureOpen = ({ projectId, baseRevision, snapshot }) => {
    const key = `${projectId}@${baseRevision}`;
    if (openedFor === key && wire.state().projectId === projectId) return null;
    const r = wire.open({ projectId, revision: baseRevision, snapshot });
    if (r.action !== "opened") return r;
    openedFor = key;
    return null;
  };
  return freeze({
    wire,
    state: () => wire.state(),
    label: () => wire.state().label,
    async save({ projectId, baseRevision, html }) {
      const snapshot = `html:${html.length}:${html}`;
      // Open at the exact base revision with a placeholder snapshot:
      // opening with the html itself would paint clean/"Saved"
      // without any dispatch. The edit below makes it dirty, and
      // only the exact ack may settle it back to Saved.
      const blocked = ensureOpen({
        projectId,
        baseRevision,
        snapshot: wire.state().savedSnapshot ?? `base:${projectId}@${baseRevision}`,
      });
      if (blocked && wire.state().status === "empty") return freeze({ ...blocked, saveUnknown: false });
      wire.edit(snapshot, identity);
      const plan = wire.requestSave(identity);
      if (plan.action !== "dispatch_save")
        return freeze({
          ...plan,
          saveUnknown: wire.state().saveUnknown,
          label: wire.state().label,
        });
      let ack;
      try {
        const res = await fetchFn(JOIN_ENDPOINTS.draft(projectId), {
          method: "POST",
          credentials: "same-origin",
          cache: "no-store",
          redirect: "manual",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            baseRevision: plan.request.baseRevision,
            html,
            seq: plan.request.seq,
            idempotencyKey: plan.request.idempotencyKey,
          }),
        });
        const body = await res.json().catch(() => null);
        ack = {
          kind: isObj(body) ? body.kind : undefined,
          status: res.status,
          projectId: isObj(body) ? body.projectId : undefined,
          baseRevision: isObj(body) ? body.baseRevision : undefined,
          revision: isObj(body) ? body.revision : undefined,
          seq: isObj(body) ? body.seq : undefined,
          idempotencyKey: isObj(body) ? body.idempotencyKey : undefined,
        };
      } catch {
        ack = null;
      }
      const settled = ack ? wire.settle(ack) : wire.settleUnknown({});
      if (settled.action === "saved" || settled.action === "saved_snapshot")
        openedFor = `${projectId}@${settled.revision}`;
      return freeze({
        ...settled,
        label: wire.state().label,
        saveUnknown: wire.state().saveUnknown,
      });
    },
    async check() {
      const st = wire.state();
      if (!st.saveUnknown) return freeze({ action: "none", label: st.label });
      const receipt = await receiptCheck({
        projectId: st.projectId,
        baseRevision: st.baseRevision,
      }).catch(() => null);
      const r = receipt ? wire.resolveUnknown(receipt) : freeze({ action: "unknown" });
      return freeze({ ...r, label: wire.state().label, saveUnknown: wire.state().saveUnknown });
    },
  });
}

// --- 5. Single live region ------------------------------------------
// Joined mode has exactly one announcer: #joinLiveRegion. Every other
// aria-live / role=status|alert|log in the page is demoted (text and
// layout untouched) so screen readers hear one queue, not fifteen.
export function demoteLiveRegions(doc, keepId = "joinLiveRegion") {
  const els = doc.querySelectorAll('[aria-live], [role="status"], [role="alert"], [role="log"]');
  let demoted = 0;
  for (const el of els) {
    if (el.id === keepId) continue;
    el.removeAttribute?.("aria-live");
    if (["status", "alert", "log"].includes(el.getAttribute?.("role")))
      el.removeAttribute("role");
    demoted += 1;
  }
  return demoted;
}

export function createLiveRegion(doc) {
  let el = doc.getElementById?.("joinLiveRegion");
  if (!el) {
    el = doc.createElement("p");
    el.id = "joinLiveRegion";
    el.setAttribute("role", "status");
    el.setAttribute("aria-live", "polite");
    el.setAttribute("aria-atomic", "true");
    el.className = "hint";
    (doc.querySelector("main") || doc.body).appendChild(el);
  }
  let last = "";
  return freeze({
    element: el,
    announce(message) {
      if (typeof message !== "string" || !message.trim() || message === last)
        return false;
      last = message;
      el.textContent = message;
      return true;
    },
  });
}

// --- 6. Bootstrap: config -> mount + wires, or legacy untouched -----
export async function bootstrapStudioJoin({
  document: doc,
  window: win,
  fetchFn,
  createStudioMount,
  seam = null,
} = {}) {
  const config = await fetchStudioConfig(fetchFn);
  if (!config.enabled) {
    if (doc?.documentElement) doc.documentElement.dataset.workspaceMount = "off";
    return freeze({ enabled: false, reason: config.reason });
  }
  const appSeam = seam ?? win?.__LW_JOIN_SEAM__ ?? null;
  const live = createLiveRegion(doc);
  const identity = config.account; // may be null: everything blocks closed
  const saver = createJoinedSaver({ fetchFn, identity });
  const mount = createStudioMount({
    document: doc,
    fetchFn,
    flags: config.flags,
    events: win,
    getDraftHtml: () => appSeam?.getHtml?.() ?? "",
    setDraftHtml: (html) => appSeam?.applyGenerated?.(html, "reopen"),
    externalSave: async ({ projectId, baseRevision, html }) => {
      const r = await saver.save({ projectId, baseRevision, html });
      live.announce(r.label === SAVE_LABELS.saved ? "Saved" : r.label);
      return r;
    },
    externalCheckSave: async () => {
      const r = await saver.check();
      live.announce(r.label);
      return r;
    },
  });
  // Quota: Kevin presentation consumed as-is (copy patched to frozen
  // "Resets daily" in the joined copy; interface unchanged).
  const quotaRoot = doc.createElement("div");
  quotaRoot.id = "joinQuota";
  (doc.querySelector("main") || doc.body).appendChild(quotaRoot);
  let quotaAdapter = null;
  const presentation = createAccountQuotaPresentation({
    root: quotaRoot,
    onCheckAgain: () => quotaAdapter?.refresh(),
    onStopWaiting: () => live.announce("Stopped waiting. Your draft is unchanged."),
  });
  quotaAdapter = createQuotaFetchAdapter({
    fetchFn,
    presentation,
    announce: (m) => live.announce(m),
  });
  // Generation wire: verified-only via config account; canApply fence
  // over the app seam; apply only through the seam's commitDraft.
  const generation = createAccountGenerationWire({
    dispatch: createGenerationDispatch(fetchFn),
    getIdentity: () => identity,
    endpoints: { generate: JOIN_ENDPOINTS.generate, refine: JOIN_ENDPOINTS.generate },
    onApply: (html, meta) => {
      appSeam?.applyGenerated?.(html, meta.kind);
      live.announce(meta.kind === "refine" ? "Refinement ready to review" : "Your site is ready to review");
      quotaAdapter.refresh().catch(() => {});
    },
  });
  const submit = async (kind, payload) => {
    if (!appSeam) {
      live.announce("Sign in with a verified account to generate your site.");
      return freeze({ status: "blocked", reason: "seam_missing" });
    }
    const r = await generation.submit(kind, payload, leaseFence(appSeam));
    if (r.status !== "ok" && r.copy) live.announce(r.copy);
    if (r.status === "limit") quotaAdapter.renderOutcome({ status: "limit", reason: r.limitedBy === "shared" ? "shared_attempts" : kind === "refine" ? "personal_refine" : "personal_generate" });
    return r;
  };
  // Intercept the actual page buttons in capture phase so the legacy
  // founder-token path can never run in joined mode.
  const intercept = (id, kind, payloadOf) => {
    const btn = doc.getElementById?.(id);
    btn?.addEventListener?.(
      "click",
      (e) => {
        e.preventDefault?.();
        e.stopImmediatePropagation?.();
        submit(kind, payloadOf()).catch(() => {});
      },
      true,
    );
  };
  intercept("generate", "generate", () => ({
    brief: doc.getElementById("prompt")?.value ?? "",
  }));
  intercept("refine", "refine", () => ({
    instruction: doc.getElementById("refineInput")?.value ?? "",
    html: appSeam?.getHtml?.() ?? "",
  }));
  // Joined mode UI: token panel hidden + unused, stale session-only
  // copy replaced, publishing stays off, one live region only.
  appSeam?.setJoinedMode?.(true);
  for (const id of ["token", "profileButton"]) {
    const el = doc.getElementById?.(id);
    if (el) el.hidden = true;
  }
  const signin = doc.getElementById?.("signinState");
  if (signin)
    signin.textContent = identity?.verified
      ? `Signed in. ${FROZEN_QUOTA_COPY}`
      : `Sign in with a verified account to generate. ${FROZEN_QUOTA_COPY}`;
  demoteLiveRegions(doc);
  // Mount save-status text feeds the single live region.
  const statusEl = doc.getElementById?.("workspaceSaveStatus");
  if (statusEl && typeof win?.MutationObserver === "function") {
    new win.MutationObserver(() => live.announce(statusEl.textContent)).observe(
      statusEl,
      { childList: true, characterData: true, subtree: true },
    );
  }
  await mount.refreshIdentity?.().catch(() => {});
  await mount.refreshProjects?.().catch(() => {});
  await quotaAdapter.refresh().catch(() => {});
  live.announce(FROZEN_QUOTA_COPY);
  return freeze({
    enabled: true,
    reason: "joined",
    mount,
    generation,
    saver,
    quotaAdapter,
    liveRegion: live,
    submit,
  });
}

// Browser entry (no-op under Node tests).
if (
  typeof globalThis.document !== "undefined" &&
  typeof globalThis.fetch === "function" &&
  typeof globalThis.window !== "undefined"
) {
  import("../workspace-mount.mjs")
    .then(({ createStudioMount }) =>
      bootstrapStudioJoin({
        document: globalThis.document,
        window: globalThis.window,
        fetchFn: globalThis.fetch.bind(globalThis),
        createStudioMount,
      }),
    )
    .catch(() => {
      // Config/mount failure: legacy page stays as-is, flag off.
      globalThis.document.documentElement.dataset.workspaceMount = "off";
    });
}
