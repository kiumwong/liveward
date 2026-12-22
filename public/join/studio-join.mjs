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
import { SAVE_LABELS } from "./save-reopen-wire.mjs";
import { presentQuota, FROZEN_QUOTA_COPY, lintQuotaCopy } from "./quota-presenter.mjs";
import {
  createAccountQuotaPresentation,
  isCanonicalQuotaView,
} from "./kevin-account-quota-presentation.mjs";

export const JOIN_ENDPOINTS = Object.freeze({
  config: "/api/studio/config",
  identity: "/api/workspace/account-binding",
  generate: "/api/generate",
  quota: "/api/workspace/quota",
  draft: (projectId) => `/api/projects/${encodeURIComponent(projectId)}/draft`,
});
const ACCOUNT_REF = /^w1_[A-Za-z0-9_-]{43}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const OFF_FEATURES = Object.freeze([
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
]);
const freeze = (o) => Object.freeze(o);
const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
// Bounds (defence-in-depth placeholders — confirm caps with Dot):
export const JOIN_HTML_MAX = 1_000_000;
export const JOIN_TITLE_MAX = 500;
// Well-formed, unexpired, verified identity. {verified:true} alone,
// a missing/malformed accountRef, or an expired binding never dispatch.
// Snapshot identity fields exactly once (changing/throwing getters
// cannot validate as one account and dispatch as another).
export function snapshotIdentity(identity, now = Date.now()) {
  try {
    if (!identity || typeof identity !== "object") return null;
    const verified = identity.verified;
    const accountRef = identity.accountRef;
    const expiresAt = identity.expiresAt;
    if (
      verified !== true ||
      typeof accountRef !== "string" ||
      !ACCOUNT_REF.test(accountRef) ||
      !Number.isFinite(expiresAt) ||
      !Number.isFinite(now) ||
      expiresAt <= now
    )
      return null;
    return freeze({ verified: true, accountRef, expiresAt });
  } catch {
    return null;
  }
}
export function isBoundIdentity(identity, now = Date.now()) {
  return snapshotIdentity(identity, now) !== null;
}

// --- 1. Config flag + identity (Dot contract, Dec 21 NO-GO fix) ----
// Server config is { workspaceMountEnabled: boolean } — boolean true
// only; the old string "true" shape and any embedded account are NOT
// the contract and stay off. Identity comes separately from the
// cookie-bound account-binding endpoint: { status: "authenticated",
// accountRef: "w1_...", expiresAt: ISO }. No token, no browser
// storage, no synthesized epoch/keyId. Authenticated binding is the
// verified identity; anything else blocks generate/save closed.
export function parseStudioConfig(body) {
  const off = (reason) => freeze({ enabled: false, reason, flags: freeze({}), account: null });
  try {
    if (!isObj(body)) return off("config_malformed");
    // Off-features: strict boolean false only. "true"/1/"false"/nested
    // flags|features claims all refuse the join (fail closed).
    if (!Object.prototype.hasOwnProperty.call(body, "workspaceMountEnabled"))
      return off("config_malformed");
    const containers = [body];
    for (const nest of ["flags", "features"]) {
      if (nest in body && !Object.prototype.hasOwnProperty.call(body, nest))
        return off("config_malformed");
      if (nest in body && body[nest] !== undefined) {
        if (!isObj(body[nest])) return off("config_malformed");
        containers.push(body[nest]);
      }
    }
    // Deep nesting cannot hide an off-feature claim either.
    const seen = new Set(containers);
    for (let i = 0; i < containers.length; i++)
      for (const v of Object.values(containers[i]))
        if (isObj(v) && !seen.has(v)) {
          seen.add(v);
          containers.push(v);
        }
    for (const c of containers) {
      // A nested mount claim contradicting the top level refuses.
      if (c !== body && "workspaceMountEnabled" in c && c.workspaceMountEnabled !== true)
        return off("config_malformed");
      for (const k of OFF_FEATURES)
        if (k in c && c[k] !== false) return off("off_feature_enabled:" + k);
    }
    if (body.workspaceMountEnabled !== true) return off("flag_off");
  } catch {
    return off("config_malformed");
  }
  return freeze({
    enabled: true,
    reason: "flag_on",
    flags: freeze({ workspaceMountEnabled: true }),
    account: null, // identity is never embedded in config
  });
}

export function parseAccountBinding(body, now = Date.now()) {
  try {
    if (!isObj(body)) return null;
    // Snapshot each field exactly once: getters cannot validate as one
    // account/expiry and return as another.
    const status = body.status;
    const emailVerified = "emailVerified" in body ? body.emailVerified : undefined;
    const verified = "verified" in body ? body.verified : undefined;
    const accountRef = body.accountRef;
    const rawExpiry = body.expiresAt;
    if (status !== "authenticated") return null;
    // Present verified fields must be exactly true ("false"/0/null/1 refuse).
    if (emailVerified !== undefined && emailVerified !== true) return null;
    if (verified !== undefined && verified !== true) return null;
    if (typeof accountRef !== "string" || !ACCOUNT_REF.test(accountRef)) return null;
    // Full ISO timestamp with explicit zone only; date-only/timezone-less
    // expiries are ambiguous and refuse. Calendar fields are validated
    // component-wise: Date.parse rollover (Feb 30, 24:00) never extends
    // a binding.
    const m =
      typeof rawExpiry === "string" &&
      /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/.exec(
        rawExpiry,
      );
    if (!m) return null;
    const [, yy, mo, dd, hh, mi, ss] = m;
    const probe = new Date(Date.UTC(+yy, +mo - 1, +dd));
    if (
      probe.getUTCFullYear() !== +yy ||
      probe.getUTCMonth() !== +mo - 1 ||
      probe.getUTCDate() !== +dd ||
      +hh > 23 ||
      +mi > 59 ||
      +(ss ?? 0) > 59
    )
      return null;
    const expiresAt = Date.parse(rawExpiry);
    if (!Number.isFinite(expiresAt) || expiresAt <= now) return null;
    return freeze({
      status: "active",
      accountRef,
      verified: true,
      emailVerified: true,
      expiresAt,
      // Lease-local fence only (not a server epoch): identity switches
      // are detected by accountRef change, never by this number.
      epoch: 0,
    });
  } catch {
    return null;
  }
}

async function fetchJson(fetchFn, path) {
  try {
    const res = await fetchFn(path, {
      credentials: "same-origin",
      cache: "no-store",
      redirect: "manual",
      headers: { accept: "application/json" },
    });
    if (!res?.ok || res.redirected === true) return null;
    const ct = res.headers?.get?.("content-type");
    if (typeof ct === "string" && !/^application\/(json|[^;]*\+json)(;|$)/i.test(ct.trim()))
      return null;
    return await res.json().catch(() => null);
  } catch {
    return null;
  }
}

export async function fetchStudioConfig(fetchFn) {
  return parseStudioConfig(await fetchJson(fetchFn, JOIN_ENDPOINTS.config));
}

export async function fetchIdentity(fetchFn, now = Date.now()) {
  return parseAccountBinding(await fetchJson(fetchFn, JOIN_ENDPOINTS.identity), now);
}

// Bound canonical transport: the ONLY fetch the canonical Save /
// Generate clients receive from the join. It stamps the account
// reference on every request and the mutation header on writes, so
// no caller can dispatch the legacy headerless shape. Same-origin
// cookie auth, no-store, redirects refused, no Authorization/token.
export function createBoundCanonicalTransport({ fetchFn, identity } = {}) {
  return async (path, init = {}) => {
    const bound = snapshotIdentity(identity);
    if (!bound) throw new Error("canonical transport requires a bound identity");
    // Canonical routes only: /api/... same-origin, no traversal or
    // encoded separators, no protocol-relative/backslash/control smuggling.
    if (
      typeof path !== "string" ||
      !path.startsWith("/api/") ||
      path.includes("//") ||
      path.includes("\\") ||
      /[^\x21-\x7e]/.test(path) ||
      path.split("/").some((seg) => seg === ".." || seg === ".") ||
      /[?#;]/.test(path) ||
      /%(2e|2f|5c|3f|23|3b|0[0-9a-f]|1[0-9a-f]|7f|[89a-f][0-9a-f])/i.test(path) ||
      /%u/i.test(path) ||
      /%25/i.test(path)
    )
      throw new Error("canonical transport requires a canonical /api/ path");
    if (!init || typeof init !== "object" || Array.isArray(init))
      throw new Error("canonical transport init not allowed");
    for (const k of Object.keys(init))
      if (!["method", "headers", "body", "signal"].includes(k))
        throw new Error("canonical transport init key not allowed: " + k);
    // Snapshot init fields exactly once: getters cannot validate as
    // one request and dispatch as another (no spread re-read).
    const rawMethod = init.method;
    const rawHeaders = init.headers;
    const rawBody = init.body;
    const rawSignal = init.signal;
    if (rawMethod !== undefined && typeof rawMethod !== "string")
      throw new Error("canonical transport method not allowed");
    const method = String(rawMethod ?? "GET").toUpperCase();
    if (!["GET", "HEAD", "POST"].includes(method))
      throw new Error("canonical transport method not allowed");
    if (rawBody !== undefined && typeof rawBody !== "string")
      throw new Error("canonical transport body must be a JSON string");
    if (rawBody !== undefined) {
      try {
        JSON.parse(rawBody);
      } catch {
        throw new Error("canonical transport body must be valid JSON");
      }
    }
    if ((method === "GET" || method === "HEAD") && rawBody !== undefined)
      throw new Error("canonical transport body not allowed on " + method);
    if (rawHeaders !== undefined && (rawHeaders === null || typeof rawHeaders !== "object"))
      throw new Error("canonical transport headers not allowed");
    // Strip stamped/auth/cookie and any caller x-liveward-* spoof first.
    const drop = new Set(["authorization", "cookie"]);
    const headers = {};
    const raw = rawHeaders ?? {};
    const entries =
      typeof raw.entries === "function" && !Array.isArray(raw)
        ? [...raw.entries()]
        : Array.isArray(raw)
          ? raw
          : Object.entries(raw);
    const seenNames = new Set();
    for (const entry of entries) {
      const [k, v] = entry ?? [];
      if (
        typeof k !== "string" ||
        drop.has(k.toLowerCase()) ||
        k.toLowerCase().startsWith("x-liveward-")
      )
        continue;
      if (
        !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(k) ||
        typeof v !== "string" ||
        /[^\x20-\x7e]/.test(v) ||
        seenNames.has(k.toLowerCase())
      )
        throw new Error("canonical transport header not allowed");
      seenNames.add(k.toLowerCase());
      headers[k] = v;
    }
    headers["X-Liveward-Account-Ref"] = bound.accountRef;
    if (method !== "GET" && method !== "HEAD") {
      headers["X-Liveward-Mutation"] = "1";
      const ctKey = Object.keys(headers).find((k) => k.toLowerCase() === "content-type");
      if (rawBody !== undefined) {
        // A caller content-type cannot downgrade a JSON body to a
        // simple-request shape; only JSON types dispatch.
        if (ctKey && !/^application\/(json|[^;\s]*\+json)(;|$)/i.test(headers[ctKey].trim()))
          throw new Error("canonical transport content-type not allowed");
        if (!ctKey) headers["Content-Type"] = "application/json";
      }
    }
    const dispatched = {
      method,
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      headers,
    };
    if (rawBody !== undefined) dispatched.body = rawBody;
    if (rawSignal !== undefined) dispatched.signal = rawSignal;
    return fetchFn(path, dispatched);
  };
}

// --- 2. Quota fetch adapter consuming Kevin's interface -------------
// Kevin's canonical view (isCanonicalQuotaView) is the contract; this
// adapter only fetches GET /api/workspace/quota and maps the payload
// into that view + the frozen-copy presenter input. Malformed or
// partial payloads render unknown with no numbers. Identity switch
// clears the snapshot BEFORE any render (Kevin adapter decision,
// #219 comment 7934301962). Stop-waiting is presentation-only here:
// it never cancels or refunds a server request.
const resetSane = (v) => {
  // Daily reset: full ISO with zone, future, at most ~48h out. A
  // date-only or far-future reset is stale/forged, never known.
  if (
    typeof v !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/.test(v)
  )
    return false;
  const t = Date.parse(v);
  return Number.isFinite(t) && t > Date.now() && t <= Date.now() + 48 * 3600e3;
};
export function mapQuotaPayload(payload) {
  if (!isObj(payload)) return null;
  // Wrapper fields conflicting with the inner view refuse, not mask.
  if (isObj(payload.quota))
    for (const k of [
      "generateRemaining",
      "refineRemaining",
      "sharedAttemptsRemaining",
      "sharedComputeExhausted",
      "inFlight",
      "resetAtUtc",
      "status",
      "known",
    ])
      if (k in payload && payload[k] !== payload.quota[k]) return null;
  // An outer wrapper claim cannot hide behind an inner canonical view.
  if ("guestGenerationEnabled" in payload && payload.guestGenerationEnabled !== false) return null;
  const view = isObj(payload.quota) ? payload.quota : payload;
  // Already-canonical Kevin view passes through untouched.
  if (isCanonicalQuotaView(view)) return resetSane(view.resetAtUtc) ? freeze({ ...view }) : null;
  if ("guestGenerationEnabled" in view && view.guestGenerationEnabled !== false) return null;
  if (
    ("sharedComputeExhausted" in view && typeof view.sharedComputeExhausted !== "boolean") ||
    ("inFlight" in view && typeof view.inFlight !== "boolean")
  )
    return null;
  // Conflicting alias spellings refuse rather than picking one.
  for (const [a, b] of [
    ["generateRemaining", "generationsRemaining"],
    ["refineRemaining", "refinementsRemaining"],
    ["sharedAttemptsRemaining", "sharedRemaining"],
  ])
    if (a in view && b in view && view[a] !== view[b]) return null;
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
    resetAtUtc: typeof view.resetAtUtc === "string" ? view.resetAtUtc : "",
  };
  // A past/implausible reset means stale numbers: unknown, never known.
  if (!resetSane(candidate.resetAtUtc)) return null;
  return isCanonicalQuotaView(candidate) ? freeze(candidate) : null;
}

export function presenterInputFromView(view) {
  if (!isCanonicalQuotaView(view))
    return freeze({ generations: null, refinements: null, sharedPool: "unknown" });
  return freeze({
    generations: freeze({ remaining: view.generateRemaining }),
    refinements: freeze({ remaining: view.refineRemaining }),
    sharedPool:
      view.sharedAttemptsRemaining === 0 || view.sharedComputeExhausted ? "exhausted" : "available",
  });
}

export function createQuotaFetchAdapter({ fetchFn, presentation, announce } = {}) {
  let snapshot = null;
  let epoch = 0;
  let refreshSeq = 0;
  const render = (outcome = null) => {
    const presented = presentQuota(presenterInputFromView(snapshot));
    // Frozen copy guard: stale quota copy can never reach the page.
    if (!lintQuotaCopy([presented.copy, presented.announcement]).ok)
      throw new Error("stale quota copy rejected");
    // A paint/announce throw must not reject refresh or lose the
    // honest snapshot; presentation failure is contained here.
    try {
      presentation?.render(snapshot, outcome);
    } catch {
      /* contained */
    }
    try {
      announce?.(presented.announcement);
    } catch {
      /* contained */
    }
    return presented;
  };
  return freeze({
    get snapshot() {
      return snapshot;
    },
    async refresh() {
      const myEpoch = epoch;
      const mySeq = ++refreshSeq;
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
      if (myEpoch !== epoch || mySeq !== refreshSeq) return freeze({ stale: true });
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

// --- 3. Generation via the canonical account-generation client ----
// Dot NO-GO fix: no hand-rolled POST (it omitted mutation/account/
// operation fields). The join only constructs the canonical client
// (composition #213 createAccountGenerationClient) over the bound
// transport and applies its completed result behind the lease fence.
// Without the canonical factory/client, generation blocks closed and
// dispatches nothing — there is no legacy fallback.
export function createGenerationDispatch() {
  return async () => {
    throw new Error("canonical generation client required; hand-rolled dispatch removed");
  };
}

export function createCanonicalGeneration({
  fetchFn,
  identity,
  createAccountGenerationClient = null,
  generationClient = null,
  seam = null,
  onApply = null,
} = {}) {
  let client = generationClient;
  if (!client && typeof createAccountGenerationClient === "function" && identity) {
    try {
      client = createAccountGenerationClient({
        fetchFn: createBoundCanonicalTransport({ fetchFn, identity }),
        getIdentity: () => identity,
        captureEditor: () => ({
          html: seam?.getHtml?.() ?? "",
          projectId: seam?.lease?.().projectId ?? null,
        }),
        isEditorCurrent: (capture) => {
          try {
            const now = seam?.lease?.();
            return !!now && now.html === capture?.html && now.projectId === capture?.projectId;
          } catch {
            return false;
          }
        },
      });
    } catch {
      client = null;
    }
  }
  const boundRef = snapshotIdentity(identity)?.accountRef ?? null;
  let inFlight = false;
  const identityOk = () => boundRef !== null && snapshotIdentity(identity)?.accountRef === boundRef;
  return freeze({
    available: !!client,
    async submit(kind, payload, fence) {
      if (kind !== "generate" && kind !== "refine")
        return freeze({ status: "blocked", reason: "invalid_kind" });
      if (inFlight) return freeze({ status: "blocked", reason: "generation_in_flight" });
      if (!identityOk()) return freeze({ status: "blocked", reason: "unverified" });
      inFlight = true;
      try {
        return await submitInner(kind, payload, fence);
      } finally {
        inFlight = false;
      }
    },
  });
  async function submitInner(kind, payload, fence) {
    if (!identityOk()) return freeze({ status: "blocked", reason: "unverified" });
    if (!client) return freeze({ status: "blocked", reason: "canonical_client_missing" });
    let method;
    let genericSubmit;
    try {
      // Snapshot the generic submit once too: comparing against a
      // re-read getter could throw or swap after selection.
      method =
        kind === "refine"
          ? (client.refine ?? client.submitRefine)
          : (client.generate ?? client.submitGenerate);
      if (typeof method !== "function") {
        genericSubmit = client.submit;
        method = genericSubmit;
      }
    } catch {
      return freeze({ status: "blocked", reason: "canonical_client_missing" });
    }
    if (typeof method !== "function")
      return freeze({ status: "blocked", reason: "canonical_client_missing" });
    const accountRef = boundRef;
    let result;
    try {
      result =
        method === genericSubmit
          ? await method.call(client, kind, payload)
          : await method.call(client, payload);
    } catch {
      return freeze({ status: "unknown", reason: "outcome_unconfirmed" });
    }
    // Post-await identity recheck: revoked/expired/switched never applies.
    if (!identityOk()) return freeze({ status: "stale", reason: "identity_changed" });
    try {
      if (result?.status === "limit" || result?.status === "limited") {
        // Server copy is announced verbatim downstream: stale-policy
        // copy (guest/free-5/midnight) never passes through.
        const copy =
          typeof result.copy === "string" && lintQuotaCopy(result.copy).ok
            ? result.copy
            : undefined;
        return freeze({
          status: "limit",
          limitedBy: ["personal", "shared"].includes(result.limitedBy) ? result.limitedBy : null,
          copy,
        });
      }
      const html = typeof result?.html === "string" ? result.html : null;
      if (result?.status !== "completed" || !html)
        return freeze({
          status: ["blocked", "stale", "unknown"].includes(result?.status)
            ? result.status
            : "unknown",
          reason: result?.reason ?? "outcome_unconfirmed",
          copy:
            typeof result?.copy === "string" && lintQuotaCopy(result.copy).ok
              ? result.copy
              : undefined,
        });
      if (html.length > JOIN_HTML_MAX)
        return freeze({ status: "blocked", reason: "html_too_large" });
      // Double fence, both required: canonical canApply === true AND
      // lease fence canApply === true, fail-closed on throw/missing.
      let canApply = false;
      try {
        canApply = typeof result.canApply === "function" && result.canApply() === true;
      } catch {
        canApply = false;
      }
      if (!canApply) return freeze({ status: "stale", reason: "can_apply_false" });
      let leaseOk = false;
      try {
        leaseOk = !!fence && typeof fence.canApply === "function" && fence.canApply() === true;
      } catch {
        leaseOk = false;
      }
      if (!leaseOk) return freeze({ status: "stale", reason: "lease_moved" });
      if (!identityOk()) return freeze({ status: "stale", reason: "identity_changed" });
      // The draft was applied; a throwing announce/refresh seam
      // after apply must not report unknown (retry would re-debit).
      try {
        onApply?.(html, freeze({ kind }));
      } catch {
        /* applied */
      }
      return freeze({ status: "ok", html });
    } catch {
      return freeze({ status: "unknown", reason: "outcome_unconfirmed" });
    }
  }
}

// canApply lease fence over the app seam: the draft, project, and
// operation counter must be exactly as captured at submit time.
export function leaseFence(seam) {
  let lease = null;
  try {
    lease = seam.lease();
  } catch {
    lease = null;
  }
  const snap = (l) => {
    try {
      if (!l || typeof l !== "object") return null;
      const projectId = l.projectId,
        draftRevision = l.draftRevision,
        operationSeq = l.operationSeq,
        html = l.html;
      return typeof projectId === "string" &&
        projectId.length > 0 &&
        Number.isSafeInteger(draftRevision) &&
        draftRevision >= 0 &&
        Number.isSafeInteger(operationSeq) &&
        operationSeq >= 0 &&
        typeof html === "string"
        ? freeze({ projectId, draftRevision, operationSeq, html })
        : null;
    } catch {
      return null;
    }
  };
  const captured = snap(lease);
  return freeze({
    lease: captured,
    canApply: () => {
      try {
        if (!captured) return false;
        const now = snap(seam.lease());
        return (
          !!now &&
          now.projectId === captured.projectId &&
          now.draftRevision === captured.draftRevision &&
          now.operationSeq === captured.operationSeq &&
          now.html === captured.html
        );
      } catch {
        return false;
      }
    },
  });
}

// --- 4. Save through the bound canonical adapter -------------------
// Dot NO-GO fix: Save/Check go through the canonical bound client
// (journal + receipt + hash confirm inside it), constructed over the
// bound transport so account-ref + mutation headers are always sent.
// The join never hand-rolls the legacy {baseRevision,seq,
// idempotencyKey} body and never treats a bare 200 as Saved.
// Mapping: confirmed -> Saved (exact revisionId+draftVersion only);
// newer_revision -> conflict, never Saved, reopen before saving;
// outcome_unconfirmed/pending -> "Check save status", no resend;
// conflict/storage/session -> not saved, dispatch blocked as mapped.
// A legacy integer baseRevision cannot be synthesized into a UUID
// head: without baseRevisionId+draftVersion, save blocks closed.
export const receiptCheckStub = async () => null; // superseded by canonical check()

export function createJoinedSaver({
  fetchFn,
  identity,
  canonicalClient = null,
  createCanonicalSaveClient = null,
} = {}) {
  let client = canonicalClient;
  if (!client && typeof createCanonicalSaveClient === "function" && identity) {
    try {
      client = createCanonicalSaveClient({
        transport: createBoundCanonicalTransport({ fetchFn, identity }),
        fetchFn: createBoundCanonicalTransport({ fetchFn, identity }),
        getIdentity: () => identity,
      });
    } catch {
      client = null;
    }
  }
  // Per-project latch state: unknown/conflict/head never leak across
  // projects. label/lastProjectId keep the single-label UI contract.
  const projects = new Map(); // id -> {unknown, conflict, baseRevisionId, draftVersion}
  const inFlight = new Set(); // projectIds with save/check dispatched
  let label = SAVE_LABELS.notSavedYet;
  let lastProjectId = null;
  const boundRef = snapshotIdentity(identity)?.accountRef ?? null;
  const identityOk = () => boundRef !== null && snapshotIdentity(identity)?.accountRef === boundRef;
  const st = (id) => {
    if (!projects.has(id))
      projects.set(id, {
        unknown: false,
        conflict: false,
        baseRevisionId: null,
        draftVersion: null,
        label: SAVE_LABELS.notSavedYet,
      });
    return projects.get(id);
  };
  const anyUnknown = () => [...projects.values()].some((v) => v.unknown);
  const anyConflict = () => [...projects.values()].some((v) => v.conflict);

  // Exact receipt fence, fail-closed: confirmed only at base+1 with a
  // fresh uuid != base; newer only uuid != base and version > head;
  // malformed anything -> Check + unknown latched (never clears it).
  const settle = (result, ctx) => {
    const p = st(ctx.projectId);
    try {
      const status = result?.status;
      const revisionId = result?.revisionId;
      const draftVersion = result?.draftVersion;
      const resultProjectId = result?.projectId;
      if (resultProjectId !== undefined && resultProjectId !== ctx.projectId)
        throw new Error("receipt project mismatch");
      if (status === "not_saved") {
        p.pendingCtx = null;
        // Exact not_saved only: retry allowed, nothing resent here.
        p.unknown = false;
        label = p.conflict ? SAVE_LABELS.conflict : SAVE_LABELS.unsaved;
        p.label = label;
        return freeze({
          action: "retry_allowed",
          reason: "receipt_not_saved",
          label,
          saveUnknown: false,
        });
      }
      const freshId =
        Number.isSafeInteger(ctx.draftVersion) &&
        ctx.draftVersion >= 0 &&
        typeof revisionId === "string" &&
        UUID.test(revisionId) &&
        revisionId !== ctx.baseRevisionId;
      if (
        status === "confirmed" &&
        freshId &&
        Number.isSafeInteger(draftVersion) &&
        draftVersion === ctx.draftVersion + 1
      ) {
        label = SAVE_LABELS.saved;
        p.label = label;
        p.unknown = false;
        p.conflict = false;
        p.baseRevisionId = revisionId;
        p.draftVersion = draftVersion;
        return freeze({ action: "saved", revisionId, draftVersion, label, saveUnknown: p.unknown });
      }
      if (
        status === "newer_revision" &&
        freshId &&
        Number.isSafeInteger(draftVersion) &&
        draftVersion > ctx.draftVersion
      ) {
        label = SAVE_LABELS.conflict;
        p.label = label;
        p.unknown = false;
        p.conflict = true;
        return freeze({
          action: "conflict",
          reason: "newer_revision",
          revisionId,
          draftVersion,
          label,
          saveUnknown: p.unknown,
        });
      }
      if (status === "conflict") {
        label = SAVE_LABELS.conflict;
        p.label = label;
        p.conflict = true; // unknown (if latched) is preserved
        return freeze({ action: "conflict", reason: "conflict", label, saveUnknown: p.unknown });
      }
      label = SAVE_LABELS.unknown;
      p.label = label;
      p.unknown = true;
      return freeze({
        action: "unknown",
        reason: typeof status === "string" ? status : "outcome_unconfirmed",
        label,
        saveUnknown: true,
      });
    } catch {
      label = SAVE_LABELS.unknown;
      p.label = label;
      p.unknown = true;
      return freeze({ action: "unknown", reason: "outcome_unconfirmed", label, saveUnknown: true });
    }
  };
  const latchUnknown = (projectId, reason) => {
    const p = st(projectId);
    p.unknown = true;
    label = SAVE_LABELS.unknown;
    p.label = label;
    return freeze({ action: "unknown", reason, label, saveUnknown: true });
  };

  return freeze({
    available: !!client,
    state: (projectId = lastProjectId) => {
      const p = projectId ? projects.get(projectId) : null;
      return freeze({
        label: p ? p.label : label,
        saveUnknown: p ? p.unknown : anyUnknown(),
        conflict: p ? p.conflict : anyConflict(),
        projectId: projectId ?? null,
      });
    },
    // Reopen remedy for conflict (never clears a latched unknown:
    // that still requires exact Check settlement first).
    noteReopened(projectId, head = {}) {
      try {
        const { baseRevisionId = null, draftVersion } = head ?? {};
        const headOk =
          typeof projectId === "string" &&
          UUID.test(projectId) &&
          Number.isSafeInteger(draftVersion) &&
          draftVersion >= 0 &&
          draftVersion < Number.MAX_SAFE_INTEGER &&
          ((draftVersion === 0 && baseRevisionId === null) ||
            (draftVersion > 0 && typeof baseRevisionId === "string" && UUID.test(baseRevisionId)));
        if (!headOk) return freeze({ action: "blocked", reason: "invalid_head" });
        if (inFlight.has(projectId)) return freeze({ action: "blocked", reason: "save_in_flight" });
        const p = st(projectId);
        // Reopen never regresses a known head: a stale reopened base
        // would re-dispatch over a confirmed newer revision.
        if (p.draftVersion !== null && draftVersion < p.draftVersion)
          return freeze({ action: "blocked", reason: "stale_head" });
        if (
          p.draftVersion !== null &&
          draftVersion === p.draftVersion &&
          baseRevisionId !== p.baseRevisionId
        )
          return freeze({ action: "blocked", reason: "stale_head" });
        p.conflict = false;
        p.fence = { baseRevisionId, draftVersion };
        p.baseRevisionId = baseRevisionId;
        p.draftVersion = draftVersion;
        if (!p.unknown) {
          p.label = SAVE_LABELS.notSavedYet;
          if (lastProjectId === projectId) label = p.label;
        }
        return freeze({ action: "reopened", saveUnknown: p.unknown, conflict: false });
      } catch {
        return freeze({ action: "blocked", reason: "invalid_head" });
      }
    },
    label: () => label,
    async save({ projectId, baseRevisionId = null, draftVersion, html } = {}) {
      const known = typeof projectId === "string" ? projects.get(projectId) : null;
      if (!identityOk())
        return freeze({
          action: "blocked",
          reason: "unverified",
          label,
          saveUnknown: known?.unknown ?? anyUnknown(),
        });
      let saveFn = null;
      try {
        saveFn = client?.save;
      } catch {
        saveFn = null;
      }
      if (typeof saveFn !== "function")
        return freeze({
          action: "blocked",
          reason: "canonical_client_missing",
          label,
          saveUnknown: known?.unknown ?? anyUnknown(),
        });
      const headOk =
        typeof projectId === "string" &&
        UUID.test(projectId) &&
        Number.isSafeInteger(draftVersion) &&
        draftVersion >= 0 &&
        draftVersion < Number.MAX_SAFE_INTEGER &&
        ((draftVersion === 0 && baseRevisionId === null) ||
          (draftVersion > 0 && typeof baseRevisionId === "string" && UUID.test(baseRevisionId))) &&
        typeof html === "string";
      if (!headOk)
        return freeze({
          action: "blocked",
          reason: "invalid_head",
          label,
          saveUnknown: known?.unknown ?? anyUnknown(),
        });
      if (html.length > JOIN_HTML_MAX)
        return freeze({
          action: "blocked",
          reason: "html_too_large",
          label,
          saveUnknown: known?.unknown ?? false,
        });
      const p = st(projectId);
      if (inFlight.has(projectId))
        return freeze({
          action: "blocked",
          reason: "save_in_flight",
          label,
          saveUnknown: p.unknown,
        });
      if (p.unknown)
        return freeze({
          action: "blocked",
          reason: "check_first",
          label: SAVE_LABELS.unknown,
          saveUnknown: true,
        });
      if (p.conflict)
        return freeze({
          action: "blocked",
          reason: "reopen_first",
          label: SAVE_LABELS.conflict,
          saveUnknown: p.unknown,
        });
      if (
        p.fence &&
        (p.fence.baseRevisionId !== baseRevisionId || p.fence.draftVersion !== draftVersion)
      )
        return freeze({ action: "blocked", reason: "stale_head", label, saveUnknown: p.unknown });
      // Once a head is known (confirmed/reopened/dispatched), only
      // that exact base may dispatch; replaying an older base blocks.
      if (
        p.draftVersion !== null &&
        (p.baseRevisionId !== baseRevisionId || p.draftVersion !== draftVersion)
      )
        return freeze({ action: "blocked", reason: "stale_head", label, saveUnknown: p.unknown });
      p.fence = null;
      // Single-flight latch set synchronously before any await.
      inFlight.add(projectId);
      lastProjectId = projectId;
      p.baseRevisionId = baseRevisionId;
      p.draftVersion = draftVersion;
      // Pin the dispatched base: noteReopened while unknown must not
      // move the receipt-check context to the reopened head.
      p.pendingCtx = { baseRevisionId, draftVersion };
      let result;
      try {
        result = await saveFn.call(client, { projectId, baseRevisionId, draftVersion, html });
      } catch {
        result = null;
      } finally {
        inFlight.delete(projectId);
      }
      // Post-await identity recheck before painting Saved/conflict.
      if (!identityOk()) return latchUnknown(projectId, "identity_changed");
      return settle(result, { projectId, baseRevisionId, draftVersion });
    },
    async check(projectId = lastProjectId) {
      // Bound to the latched project + its exact dispatched base.
      if (!projectId || !projects.get(projectId)?.unknown) {
        if (anyUnknown())
          return freeze({
            action: "blocked",
            reason: "cross_project_check",
            label: SAVE_LABELS.unknown,
            saveUnknown: true,
          });
        return freeze({ action: "none", label, saveUnknown: false });
      }
      const p = st(projectId);
      if (!identityOk())
        return freeze({
          action: "unknown",
          reason: "unverified",
          label: SAVE_LABELS.unknown,
          saveUnknown: true,
        });
      let checkFn = null;
      try {
        checkFn = client?.check;
      } catch {
        checkFn = null;
      }
      if (typeof checkFn !== "function")
        return freeze({ action: "unknown", label: SAVE_LABELS.unknown, saveUnknown: true });
      if (inFlight.has(projectId))
        return freeze({
          action: "blocked",
          reason: "save_in_flight",
          label: SAVE_LABELS.unknown,
          saveUnknown: true,
        });
      inFlight.add(projectId);
      lastProjectId = projectId;
      const ctx = {
        projectId,
        baseRevisionId: p.pendingCtx?.baseRevisionId ?? p.baseRevisionId,
        draftVersion: p.pendingCtx?.draftVersion ?? p.draftVersion,
      };
      let result;
      try {
        result = await checkFn.call(client, projectId);
      } catch {
        result = null;
      } finally {
        inFlight.delete(projectId);
      }
      if (!identityOk()) return latchUnknown(projectId, "identity_changed");
      // not_recorded/no_pending/malformed newer never clear unknown;
      // only exact confirmed (base+1) or valid newer settle it.
      return settle(result, ctx);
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
    if (["status", "alert", "log"].includes(el.getAttribute?.("role"))) el.removeAttribute("role");
    demoted += 1;
  }
  return demoted;
}

export function createLiveRegion(doc) {
  let el = doc.getElementById?.("joinLiveRegion");
  if (el) {
    el.hidden = false;
    if (el.style) {
      el.style.display = "";
      el.style.visibility = "";
    }
    el.removeAttribute?.("aria-hidden");
    el.setAttribute?.("role", "status");
    el.setAttribute?.("aria-live", "polite");
    el.setAttribute?.("aria-atomic", "true");
  }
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
      if (typeof message !== "string" || !message.trim() || message === last) return false;
      last = message;
      el.textContent = message;
      return true;
    },
  });
}

function seamHead(seam) {
  try {
    const h = seam?.head?.() ?? seam?.lease?.();
    if (h && typeof h === "object")
      return {
        projectId: h.projectId ?? null,
        baseRevisionId: h.baseRevisionId ?? h.revisionId ?? null,
        draftVersion: h.draftVersion,
      };
  } catch {}
  return null;
}

// --- 6. Bootstrap: config -> mount + wires, or legacy untouched -----
async function bootstrapStudioJoinInner({
  document: doc,
  window: win,
  fetchFn,
  createStudioMount,
  seam = null,
  canonicalClient = null,
  createCanonicalSaveClient = null,
  createAccountGenerationClient = null,
  generationClient = null,
} = {}) {
  const config = await fetchStudioConfig(fetchFn);
  if (!config.enabled) {
    if (doc?.documentElement) doc.documentElement.dataset.workspaceMount = "off";
    return freeze({ enabled: false, reason: config.reason });
  }
  const appSeam = seam ?? win?.__LW_JOIN_SEAM__ ?? null;
  const live = createLiveRegion(doc);
  const identity = await fetchIdentity(fetchFn); // null: blocks closed
  const saver = createJoinedSaver({
    fetchFn,
    identity,
    canonicalClient,
    createCanonicalSaveClient,
  });
  const mount = createStudioMount({
    document: doc,
    fetchFn,
    flags: config.flags,
    events: win,
    getDraftHtml: () => appSeam?.getHtml?.() ?? "",
    setDraftHtml: (html) => appSeam?.applyGenerated?.(html, "reopen"),
    externalSave: async ({ projectId, baseRevisionId, draftVersion, html }) => {
      const head = seamHead(appSeam);
      // Seam head for a different project never redirects this save;
      // a matching seam head is authoritative whole (no field mixing
      // with the mount head), otherwise the mount head stands.
      if (head?.projectId && head.projectId !== projectId) {
        const blocked = freeze({
          action: "blocked",
          reason: "cross_project_head",
          label: SAVE_LABELS.unknown,
          saveUnknown: true,
        });
        live.announce(blocked.label);
        return blocked;
      }
      const seamHeadAuthoritative =
        head?.projectId === projectId &&
        (head.baseRevisionId != null || head.draftVersion !== undefined);
      const r = await saver.save({
        projectId,
        baseRevisionId: seamHeadAuthoritative ? head.baseRevisionId : (baseRevisionId ?? null),
        draftVersion: seamHeadAuthoritative ? head.draftVersion : draftVersion,
        html,
      });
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
  // Generation: canonical client only (see section 3). Verified
  // identity from account-binding; canApply + lease double fence;
  // apply only through the seam. No canonical client = blocked.
  const generation = createCanonicalGeneration({
    fetchFn,
    identity,
    createAccountGenerationClient,
    generationClient,
    seam: appSeam,
    onApply: (html, meta) => {
      appSeam?.applyGenerated?.(html, meta.kind);
      live.announce(
        meta.kind === "refine" ? "Refinement ready to review" : "Your site is ready to review",
      );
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
    if (r.status === "limit")
      quotaAdapter.renderOutcome({
        status: "limit",
        reason:
          r.limitedBy === "shared"
            ? "shared_attempts"
            : kind === "refine"
              ? "personal_refine"
              : "personal_generate",
      });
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
    new win.MutationObserver(() => live.announce(statusEl.textContent)).observe(statusEl, {
      childList: true,
      characterData: true,
      subtree: true,
    });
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

const bootstrappedDocs = new WeakSet();
export async function bootstrapStudioJoin(opts = {}) {
  // One join per document: a second bootstrap must not double-intercept
  // buttons, duplicate the quota root, or double-dispatch generation.
  try {
    const doc = opts.document;
    if (doc && (typeof doc === "object" || typeof doc === "function")) {
      if (bootstrappedDocs.has(doc))
        return freeze({ enabled: false, reason: "already_bootstrapped" });
      bootstrappedDocs.add(doc);
    }
    return await bootstrapStudioJoinInner(opts);
  } catch {
    try {
      if (opts.document?.documentElement)
        opts.document.documentElement.dataset.workspaceMount = "off";
    } catch {
      /* fail closed regardless */
    }
    return freeze({ enabled: false, reason: "bootstrap_failed" });
  }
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
