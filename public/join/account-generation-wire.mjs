// Account generation wire (standalone slice, 2026-12-21).
//
// Pure planning/copy/classification helpers plus a small controller
// the Studio mount can wire to its own cookie-authenticated transport.
// This module performs no network, storage, or timer work itself.
//
// Standing rules encoded here:
//   - Signed-in, verified accounts only. Guests and unverified
//     accounts are blocked before dispatch; nothing is sent for them.
//   - Generate and refine share one single-flight slot: a second
//     submit while one is in flight is refused, never queued.
//   - Refine sends the exact outbound HTML string it was given
//     (no trimming, normalising, or re-serialising).
//   - A caller-supplied canApply() lease fence is checked before
//     dispatch, again after the await, and once more immediately
//     before applying. A stale lease or an account switch discards
//     the result, including a late success.
//   - Personal limits (2 generations / 3 refinements a day) and the
//     shared daily pool of 25 have distinct copy. Unknown quota is
//     reported as unknown (null), never as 0.
//   - Reset copy is exactly "Resets daily" and nothing more specific.
//   - Requests are built from scratch with a content-type header
//     only; caller-supplied headers or credential fields are ignored,
//     and auth rides the same-origin cookie via the mount transport.
//   - No retry and no fallback: one accepted submit is dispatched
//     exactly once. An ambiguous failure (transport throw, timeout,
//     5xx, malformed success) latches a check-required state for that
//     account; nothing is redispatched until the mount has checked
//     the outcome and calls markChecked().

export const PERSONAL_DAILY_LIMITS = Object.freeze({
  generate: 2,
  refine: 3,
});

export const SHARED_DAILY_LIMIT = 25;

export const RESET_COPY = "Resets daily";

export const GENERATION_KINDS = Object.freeze(["generate", "refine"]);

const ACTIVE_STATUSES = new Set([
  "active",
  "signed_in",
  "signed-in",
  "authenticated",
]);

const GUEST_STATUSES = new Set(["guest", "anonymous", "signed_out", "signed-out"]);

function freeze(obj) {
  return Object.freeze(obj);
}

// Snapshot the identity fields exactly once; a throwing accessor or a
// non-object fails closed instead of crashing the guard.
function snapshotIdentity(identity) {
  if (!identity || typeof identity !== "object") return null;
  try {
    const {
      status,
      verified,
      emailVerified,
      guest,
      isGuest,
      kind,
      type,
      role,
      accountRef,
      accountId,
      id,
    } = identity;
    return {
      status,
      verified,
      emailVerified,
      guest,
      isGuest,
      kind,
      type,
      role,
      accountRef,
      accountId,
      id,
    };
  } catch {
    return null;
  }
}

function accountKeyFromSnapshot(snap) {
  for (const value of [snap.accountRef, snap.accountId, snap.id]) {
    if (typeof value === "string" && value.length > 0) return value;
  }
  return null;
}

// Stable per-account key used to fence account switches, or null when
// the identity carries no usable account identifier.
export function accountKeyOf(identity) {
  const snap = snapshotIdentity(identity);
  return snap ? accountKeyFromSnapshot(snap) : null;
}

// Classify an identity for generation. Only a signed-in, verified,
// non-guest account with an account key is allowed; everything else
// is blocked with a distinct reason and must not dispatch.
export function classifyIdentity(identity) {
  const blocked = (reason, copy) =>
    freeze({ allowed: false, reason, copy, accountKey: null });
  const snap = snapshotIdentity(identity);
  if (!snap) {
    return blocked("sign_in_required", "Sign in to generate your site.");
  }
  const isGuest =
    snap.guest === true ||
    snap.isGuest === true ||
    snap.kind === "guest" ||
    snap.type === "guest" ||
    snap.role === "guest" ||
    (typeof snap.status === "string" && GUEST_STATUSES.has(snap.status));
  if (isGuest) {
    return blocked(
      "guest_not_allowed",
      "Sign in with a verified account to generate your site.",
    );
  }
  if (snap.status !== undefined && snap.status !== null) {
    if (typeof snap.status !== "string" || !ACTIVE_STATUSES.has(snap.status)) {
      return blocked("sign_in_required", "Sign in to generate your site.");
    }
  }
  // Fail closed on contradiction: an explicit false anywhere blocks,
  // and at least one explicit true is required.
  if (snap.verified === false || snap.emailVerified === false) {
    return blocked(
      "unverified",
      "Verify your account before generating your site.",
    );
  }
  if (snap.verified !== true && snap.emailVerified !== true) {
    return blocked(
      "unverified",
      "Verify your account before generating your site.",
    );
  }
  const accountKey = accountKeyFromSnapshot(snap);
  if (accountKey === null) {
    return blocked("sign_in_required", "Sign in to generate your site.");
  }
  return freeze({ allowed: true, reason: null, copy: null, accountKey });
}

export function isVerifiedAccount(identity) {
  return classifyIdentity(identity).allowed;
}

function validCount(value, max) {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= max
  );
}

function nounFor(kind, count) {
  if (kind === "refine") return count === 1 ? "refinement" : "refinements";
  return count === 1 ? "generation" : "generations";
}

// Distinct copy for the personal limit versus the shared pool. The
// shared-pool copy says plainly that it is not the personal limit.
export function limitCopy({ kind = "generate", limitedBy = null } = {}) {
  if (limitedBy === "personal") {
    const limit = PERSONAL_DAILY_LIMITS[kind] ?? PERSONAL_DAILY_LIMITS.generate;
    return `You've used today's ${limit} ${nounFor(kind, limit)}. ${RESET_COPY}.`;
  }
  if (limitedBy === "shared") {
    return (
      `Today's shared pool of ${SHARED_DAILY_LIMIT} generations is full — ` +
      `this isn't your personal limit. ${RESET_COPY}.`
    );
  }
  return `Today's limit has been reached. ${RESET_COPY}.`;
}

// Normalise a quota payload for display. Unknown or malformed quota
// stays unknown: remaining counts are null, never 0, and no limit is
// inferred. Accepted shapes:
//   { known: true, generateRemaining, refineRemaining, sharedRemaining }
//   { known: true, personalRemaining, sharedRemaining }  (per-kind)
// Counts must be integers within their caps; anything else (floats,
// negatives, over-cap, strings) makes the whole view unknown rather
// than inventing a number.
export function quotaView(quota, kind = "generate") {
  const unknown = freeze({
    known: false,
    kind,
    personalRemaining: null,
    sharedRemaining: null,
    effectiveRemaining: null,
    limitedBy: null,
    canUse: null,
    copy: "We'll confirm today's remaining allowance before you continue.",
    resetCopy: RESET_COPY,
  });
  if (!quota || typeof quota !== "object") return unknown;
  let known, personal, shared;
  try {
    known = quota.known;
    personal =
      kind === "refine"
        ? (quota.refineRemaining ?? quota.personalRemaining)
        : (quota.generateRemaining ?? quota.personalRemaining);
    shared = quota.sharedRemaining;
  } catch {
    return unknown;
  }
  const personalCap = PERSONAL_DAILY_LIMITS[kind] ?? PERSONAL_DAILY_LIMITS.generate;
  if (known !== true) return unknown;
  if (!validCount(personal, personalCap)) return unknown;
  if (!validCount(shared, SHARED_DAILY_LIMIT)) return unknown;
  const effective = Math.min(personal, shared);
  const limitedBy =
    effective === 0 ? (personal === 0 ? "personal" : "shared") : null;
  return freeze({
    known: true,
    kind,
    personalRemaining: personal,
    sharedRemaining: shared,
    effectiveRemaining: effective,
    limitedBy,
    canUse: effective > 0,
    copy:
      effective === 0
        ? limitCopy({ kind, limitedBy })
        : `${effective} ${nounFor(kind, effective)} left today. ${RESET_COPY}.`,
    resetCopy: RESET_COPY,
  });
}

// Snapshot the payload fields exactly once; extra caller fields
// (headers, credential material, a stray html on generate) are never
// read into the request.
function snapshotPayload(payload) {
  if (!payload || typeof payload !== "object") return null;
  try {
    const { brief, prompt, instruction, html } = payload;
    return { brief, prompt, instruction, html };
  } catch {
    return null;
  }
}

function nonBlankString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

// Build the outbound request for one generation or refinement, or a
// refusal. The request is assembled from scratch: content-type header
// only, same-origin credentials for the mount's cookie transport, and
// a body containing only the fields for that kind. For refine, body
// .html is the exact string passed in. `path` is whatever route the
// mount supplies via options.endpoints; this module invents none.
export function buildGenerationRequest(kind, payload, options = {}) {
  const refuse = (reason, copy) =>
    freeze({ allowed: false, reason, copy, request: null });
  if (!GENERATION_KINDS.includes(kind)) {
    return refuse("unknown_kind", "That action isn't available.");
  }
  const snap = snapshotPayload(payload);
  if (!snap) return refuse("invalid_input", "Add a few details first.");
  let body;
  if (kind === "generate") {
    const brief = nonBlankString(snap.brief) ? snap.brief : snap.prompt;
    if (!nonBlankString(brief)) {
      return refuse("invalid_input", "Describe your site first.");
    }
    body = freeze({ brief });
  } else {
    if (!nonBlankString(snap.instruction)) {
      return refuse("invalid_input", "Describe the change you want first.");
    }
    if (typeof snap.html !== "string" || snap.html.length === 0) {
      return refuse("invalid_input", "There's no current site to refine yet.");
    }
    // Exact outbound HTML: the identical string, untouched.
    body = freeze({ instruction: snap.instruction, html: snap.html });
  }
  let path = null;
  try {
    const candidate = options?.endpoints?.[kind];
    if (typeof candidate === "string" && candidate.length > 0) path = candidate;
  } catch {
    path = null;
  }
  return freeze({
    allowed: true,
    reason: null,
    copy: null,
    request: freeze({
      kind,
      method: "POST",
      path,
      headers: freeze({ "content-type": "application/json" }),
      credentials: "same-origin",
      body,
    }),
  });
}

// Pure pre-dispatch decision: identity gate first, then input shape.
// A blocked plan carries no request, so there is nothing to dispatch.
export function planGeneration({ identity, kind, payload, endpoints } = {}) {
  const identityVerdict = classifyIdentity(identity);
  if (!identityVerdict.allowed) {
    return freeze({
      allowed: false,
      reason: identityVerdict.reason,
      copy: identityVerdict.copy,
      accountKey: null,
      request: null,
    });
  }
  const built = buildGenerationRequest(kind, payload, { endpoints });
  if (!built.allowed) {
    return freeze({
      allowed: false,
      reason: built.reason,
      copy: built.copy,
      accountKey: identityVerdict.accountKey,
      request: null,
    });
  }
  return freeze({
    allowed: true,
    reason: null,
    copy: null,
    accountKey: identityVerdict.accountKey,
    request: built.request,
  });
}

const AMBIGUOUS_COPY =
  "We couldn't confirm whether that went through. Check your site and " +
  "today's allowance before trying again — it won't be resent automatically.";

// Classify a settled transport outcome. `response` is either
// { status, body } from the mount transport or a direct body object.
// Ambiguous outcomes (throw, timeout, 5xx, malformed success, missing
// status) are marked check-required with redispatch refused: the
// request may already have counted or applied server-side. Definite
// refusals (validation, auth, limit, session change) are distinct.
export function classifyGenerationOutcome({ kind = "generate", response, error } = {}) {
  const ambiguous = (reason) =>
    freeze({
      status: "unknown",
      reason,
      copy: AMBIGUOUS_COPY,
      html: null,
      quota: quotaView(null, kind),
      ambiguous: true,
      action: "check",
      redispatch: false,
      retry: false,
      fallback: false,
    });
  if (error !== undefined && error !== null) {
    return ambiguous("transport_error");
  }
  if (!response || typeof response !== "object") {
    return ambiguous("malformed_response");
  }
  let status, body;
  try {
    status = response.status;
    body = response.body !== undefined ? response.body : response;
  } catch {
    return ambiguous("malformed_response");
  }
  // A direct body with no HTTP status is only a success when it
  // carries usable HTML; otherwise its outcome is unknowable.
  if (status === undefined || status === null) {
    let html, quota;
    try {
      html = body?.html;
      quota = body?.quota;
    } catch {
      return ambiguous("malformed_response");
    }
    if (typeof html === "string" && html.length > 0) {
      return freeze({
        status: "ok",
        reason: null,
        copy: null,
        html,
        quota: quotaView(quota, kind),
        ambiguous: false,
        action: "apply",
        redispatch: false,
        retry: false,
        fallback: false,
      });
    }
    return ambiguous("malformed_response");
  }
  if (!Number.isInteger(status)) return ambiguous("malformed_response");
  let html, quota, errorCode, limitedByRaw;
  try {
    html = body?.html;
    quota = body?.quota;
    errorCode = body?.error;
    limitedByRaw = body?.limitedBy ?? body?.limitReason ?? body?.scope;
  } catch {
    return ambiguous("malformed_response");
  }
  if (status >= 200 && status < 300) {
    if (typeof html !== "string" || html.length === 0) {
      return ambiguous("malformed_response");
    }
    return freeze({
      status: "ok",
      reason: null,
      copy: null,
      html,
      quota: quotaView(quota, kind),
      ambiguous: false,
      action: "apply",
      redispatch: false,
      retry: false,
      fallback: false,
    });
  }
  if (status === 429) {
    const limitedBy =
      limitedByRaw === "personal" || limitedByRaw === "shared"
        ? limitedByRaw
        : null;
    return freeze({
      status: "limit",
      reason: limitedBy === null ? "limit_unknown_scope" : `limit_${limitedBy}`,
      limitedBy,
      copy: limitCopy({ kind, limitedBy }),
      html: null,
      quota: quotaView(quota, kind),
      ambiguous: false,
      action: "none",
      redispatch: false,
      retry: false,
      fallback: false,
    });
  }
  if (status === 409 && errorCode === "session_changed") {
    return freeze({
      status: "stale",
      reason: "session_changed",
      copy: "Your session changed, so that result was discarded.",
      html: null,
      quota: quotaView(null, kind),
      ambiguous: false,
      action: "discard",
      redispatch: false,
      retry: false,
      fallback: false,
    });
  }
  if (status === 401) {
    return freeze({
      status: "blocked",
      reason: "sign_in_required",
      copy: "Sign in to generate your site.",
      html: null,
      quota: quotaView(null, kind),
      ambiguous: false,
      action: "none",
      redispatch: false,
      retry: false,
      fallback: false,
    });
  }
  if (status === 403) {
    return freeze({
      status: "blocked",
      reason: "unverified",
      copy: "Verify your account before generating your site.",
      html: null,
      quota: quotaView(null, kind),
      ambiguous: false,
      action: "none",
      redispatch: false,
      retry: false,
      fallback: false,
    });
  }
  if (status === 400 || status === 422) {
    return freeze({
      status: "invalid",
      reason: "invalid_input",
      copy: "That request couldn't be used. Adjust it and try again.",
      html: null,
      quota: quotaView(quota, kind),
      ambiguous: false,
      action: "none",
      redispatch: false,
      retry: false,
      fallback: false,
    });
  }
  if (status === 409) {
    return freeze({
      status: "conflict",
      reason: "conflict",
      copy: "Your site changed in the meantime, so that result was discarded.",
      html: null,
      quota: quotaView(quota, kind),
      ambiguous: false,
      action: "discard",
      redispatch: false,
      retry: false,
      fallback: false,
    });
  }
  // 408, 425, 5xx, and anything unrecognised: the request may have
  // been processed, so the outcome is ambiguous and must be checked,
  // never redispatched on assumption.
  return ambiguous(`http_${status}`);
}

// Controller the mount drives. Injected pieces:
//   dispatch(request)  -> Promise<response>   (mount transport, once)
//   getIdentity()      -> current identity    (re-read after await)
//   onApply(html, meta) optional; called only after every fence pass
//   endpoints          optional { generate, refine } route strings
// Each submit also takes a fence: { lease, canApply } where canApply
// is the mount's lease check. A missing or throwing canApply fails
// closed. There is deliberately no retry, queue, or fallback path.
export function createAccountGenerationWire({
  dispatch,
  getIdentity,
  onApply,
  endpoints,
} = {}) {
  if (typeof dispatch !== "function") {
    throw new TypeError("createAccountGenerationWire requires a dispatch function");
  }
  if (typeof getIdentity !== "function") {
    throw new TypeError("createAccountGenerationWire requires a getIdentity function");
  }
  let inFlight = false;
  // Account key with an ambiguous outcome awaiting a check, or null.
  let checkRequiredFor = null;

  function readIdentity() {
    try {
      return getIdentity();
    } catch {
      return null;
    }
  }

  function fencePasses(fence) {
    try {
      return typeof fence?.canApply === "function" && fence.canApply() === true;
    } catch {
      return false;
    }
  }

  const refused = (status, reason, copy) =>
    freeze({
      status,
      reason,
      copy,
      applied: false,
      html: null,
      quota: null,
      dispatched: false,
      redispatch: false,
      retry: false,
      fallback: false,
    });

  async function submit(kind, payload, fence) {
    // Single-flight is claimed synchronously, before any await, and
    // is shared across generate and refine.
    if (inFlight) {
      return refused(
        "blocked",
        "in_flight",
        "One generation is already in progress.",
      );
    }
    const plan = planGeneration({
      identity: readIdentity(),
      kind,
      payload,
      endpoints,
    });
    if (!plan.allowed) {
      return refused("blocked", plan.reason, plan.copy);
    }
    if (checkRequiredFor !== null && checkRequiredFor === plan.accountKey) {
      return refused(
        "blocked",
        "check_required",
        "Check whether the last attempt went through before trying again.",
      );
    }
    // Lease fence before dispatch: a stale lease sends nothing.
    if (!fencePasses(fence)) {
      return refused(
        "stale",
        "stale_lease",
        "Your site changed, so nothing was sent.",
      );
    }
    inFlight = true;
    let outcome;
    try {
      let response;
      let error;
      try {
        response = await dispatch(plan.request);
      } catch (err) {
        error = err ?? new Error("dispatch failed");
      }
      outcome = classifyGenerationOutcome({ kind, response, error });
      if (outcome.ambiguous) {
        // Latch before any discard decision: even if this result is
        // thrown away for staleness, the account may have been
        // charged, so a later submit for it must check first.
        checkRequiredFor = plan.accountKey;
      }
      // Lease fence after the await, plus an identity re-read: a
      // stale lease or an account switch discards the result whole,
      // with no HTML or quota leaking into the new context.
      const nowVerdict = classifyIdentity(readIdentity());
      if (
        !fencePasses(fence) ||
        !nowVerdict.allowed ||
        nowVerdict.accountKey !== plan.accountKey
      ) {
        return freeze({
          status: "stale",
          reason: "stale_or_account_changed",
          copy: "Your session changed, so that result was discarded.",
          applied: false,
          html: null,
          quota: null,
          dispatched: true,
          ambiguous: outcome.ambiguous,
          action: outcome.ambiguous ? "check" : "discard",
          redispatch: false,
          retry: false,
          fallback: false,
        });
      }
      if (outcome.status !== "ok") {
        return freeze({
          ...outcome,
          applied: false,
          dispatched: true,
        });
      }
      // Final fence immediately before applying.
      if (!fencePasses(fence)) {
        return freeze({
          status: "stale",
          reason: "stale_lease",
          copy: "Your site changed, so that result was discarded.",
          applied: false,
          html: null,
          quota: null,
          dispatched: true,
          ambiguous: false,
          action: "discard",
          redispatch: false,
          retry: false,
          fallback: false,
        });
      }
      if (typeof onApply === "function") {
        try {
          onApply(
            outcome.html,
            freeze({ kind, lease: fence?.lease ?? null, quota: outcome.quota }),
          );
        } catch {
          checkRequiredFor = plan.accountKey;
          return freeze({
            status: "unknown",
            reason: "apply_failed",
            copy: AMBIGUOUS_COPY,
            applied: false,
            html: outcome.html,
            quota: outcome.quota,
            dispatched: true,
            ambiguous: true,
            action: "check",
            redispatch: false,
            retry: false,
            fallback: false,
          });
        }
      }
      return freeze({
        ...outcome,
        applied: true,
        dispatched: true,
      });
    } finally {
      inFlight = false;
    }
  }

  return freeze({
    generate: (payload, fence) => submit("generate", payload, fence),
    refine: (payload, fence) => submit("refine", payload, fence),
    submit,
    // The mount calls this only after checking the ambiguous outcome
    // (site state and allowance). Until then, that account's submits
    // stay blocked; other accounts are unaffected.
    markChecked(accountKey) {
      if (accountKey === undefined || accountKey === checkRequiredFor) {
        checkRequiredFor = null;
      }
    },
    get inFlight() {
      return inFlight;
    },
    get checkRequiredFor() {
      return checkRequiredFor;
    },
  });
}
