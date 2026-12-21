// Muse header/epoch handoff for workspace account binding (#204,
// exact head 9c53bf39, stacked on #184 70f35744). Pure logic: no
// network, storage, timers, or secrets. Callers own transport.
//
// Contract from #204: every project list/read/create/brief/draft/
// receipt request carries X-Liveward-Account-Ref with the opaque ref
// captured from the displayed identity; missing/malformed/mismatched
// refs return 409 {"error":"session_changed"}; anonymous is 401.
// The ref is a display namespace, never auth: the server derives the
// owner from the cookie independently. On session_changed the mount
// invalidates the current binding, quarantines stale buffers and
// late responses, and never replays under a different account.

export const ACCOUNT_REF_HEADER = "X-Liveward-Account-Ref";
export const PROJECT_ACTIONS = Object.freeze([
  "list",
  "read",
  "create",
  "brief",
  "draft",
  "receipt",
]);

const REF_RE = /^w1_[A-Za-z0-9_-]{43}$/;
const MUTATIONS = new Set(["create", "brief", "draft", "receipt"]);

function validRef(ref) {
  return typeof ref === "string" && REF_RE.test(ref);
}

// Round 41: a binding is only the exact triple captureBinding minted
// (epoch, accountRef, expiresAt). A hand-minted/corrupted binding with
// a past, non-finite, or mismatched expiry previously dispatched and
// settled as long as epoch+ref matched the live identity.
// Round 43: snapshot a binding's fields exactly once, fail closed on
// a throwing getter / revoked proxy. Previously matchesBinding
// re-read each field several times and a throwing accessor crashed
// the guard instead of refusing — a crash mid-dispatch/settle could
// strand buffers with no quarantine decision.
function snapshotBinding(binding) {
  if (!binding || typeof binding !== "object") return null;
  try {
    const { epoch, accountRef, expiresAt } = binding;
    return { epoch, accountRef, expiresAt };
  } catch {
    return null;
  }
}

function matchesBinding(binding, current) {
  const snap = snapshotBinding(binding);
  return (
    !!snap &&
    Number.isInteger(snap.epoch) &&
    snap.epoch >= 1 &&
    validRef(snap.accountRef) &&
    Number.isFinite(snap.expiresAt) &&
    snap.epoch === current.epoch &&
    snap.accountRef === current.accountRef &&
    snap.expiresAt === current.expiresAt
  );
}

// Capture the binding a request will be fenced to, from the identity
// state the user is actually looking at (identity-epoch.mjs shape).
// Returns null unless the identity is active, well-formed, unexpired.
export function captureBinding(identity, now) {
  if (!identity || typeof identity !== "object") return null;
  // Round 42: snapshot each field once. Re-reading a getter-backed
  // identity minted a binding carrying a ref/epoch that was never
  // the validated value.
  let status, epoch, accountRef, expiresAt;
  try {
    ({ status, epoch, accountRef, expiresAt } = identity);
  } catch {
    return null; // round 43: throwing accessor fails closed
  }
  if (status !== "active") return null;
  if (!validRef(accountRef)) return null;
  // Round 40: epoch 0 is the signed-out sentinel (identity-epoch.mjs);
  // an "active" epoch <= 0 is corrupt and must never mint a binding
  // (round 39 analog for presentation capture). Refusing here makes
  // every plan* refuse before dispatch and every settle fail closed.
  if (!Number.isInteger(epoch) || epoch < 1) return null;
  if (!Number.isFinite(expiresAt) || !Number.isFinite(now)) return null;
  if (expiresAt <= now) return null;
  return Object.freeze({ epoch, accountRef, expiresAt });
}

// Headers for one project request, re-checked at dispatch time: a
// binding captured before expiry or an identity change must not go
// out. Refusal never auto-resends; the caller re-reads identity and
// the user decides what happens to any unsaved buffer.
export function boundRequestHeaders(binding, identity, action, now) {
  const refuse = (reason) =>
    Object.freeze({ allowed: false, reason, headers: null, autoResend: false });
  if (!PROJECT_ACTIONS.includes(action)) return refuse("unknown_action");
  const snap = snapshotBinding(binding);
  if (!snap || !validRef(snap.accountRef)) return refuse("no_binding");
  const current = captureBinding(identity, now);
  if (!current) return refuse("identity_not_active");
  if (!matchesBinding(binding, current)) return refuse("binding_stale");
  return Object.freeze({
    allowed: true,
    reason: null,
    // Round 42: header carries the validated snapshot, never a
    // re-read of the caller's binding object.
    headers: Object.freeze({ [ACCOUNT_REF_HEADER]: current.accountRef }),
    autoResend: false,
  });
}

// Settle a response to a bound request. session_changed and 401 are
// identity invalidation, not version conflicts: invalidate the
// binding, quarantine buffers, hide the draft, never replay. A late
// success under a changed identity is discarded the same way. A
// plain 409 version conflict keeps the binding and passes through.
export function settleBoundResponse(binding, identity, response, now) {
  const invalidate = (reason) =>
    Object.freeze({
      accept: false,
      reason,
      invalidateBinding: true,
      quarantineBuffers: true,
      hideDraft: true,
      autoResend: false,
      replay: false,
    });
  if (!response || typeof response !== "object")
    return Object.freeze({
      accept: false,
      reason: "malformed_response",
      invalidateBinding: false,
      quarantineBuffers: false,
      hideDraft: false,
      autoResend: false,
      replay: false,
    });
  // Round 42: snapshot status/error once; a string/float status is
  // malformed, not a success ("200" and 200.5 previously accepted).
  let status, error;
  try {
    ({ status, error } = response);
  } catch {
    status = undefined; // round 43: throwing accessor is malformed
  }
  if (!Number.isInteger(status))
    return Object.freeze({
      accept: false,
      reason: "malformed_response",
      invalidateBinding: false,
      quarantineBuffers: false,
      hideDraft: false,
      autoResend: false,
      replay: false,
    });
  if (status === 409 && error === "session_changed")
    return invalidate("session_changed");
  if (status === 401) return invalidate("signed_out");
  const current = captureBinding(identity, now);
  if (!current || !matchesBinding(binding, current))
    return invalidate("late_response_identity_changed");
  if (status === 409)
    return Object.freeze({
      accept: false,
      reason: "version_conflict",
      invalidateBinding: false,
      quarantineBuffers: false,
      hideDraft: false,
      autoResend: false,
      replay: false,
    });
  if (status >= 200 && status < 300)
    return Object.freeze({
      accept: true,
      reason: null,
      invalidateBinding: false,
      quarantineBuffers: false,
      hideDraft: false,
      autoResend: false,
      replay: false,
    });
  return Object.freeze({
    accept: false,
    reason: "request_failed",
    invalidateBinding: false,
    quarantineBuffers: false,
    hideDraft: false,
    autoResend: false,
    replay: false,
  });
}

// A request fenced to one account is never replayed under another,
// and mutations are never auto-replayed at all. Read-only actions
// may be reissued as a brand-new request under the new binding only
// after identity is re-read and buffers are quarantined — that is a
// fresh capture, not a replay, so this guard always says no to
// replay itself.
export function mayReplayBoundRequest(request, newBinding) {
  if (!request || !newBinding) return false;
  try {
    const { accountRef, action } = request;
    const nextRef = newBinding.accountRef;
    if (!validRef(accountRef) || !validRef(nextRef)) return false;
    if (accountRef !== nextRef) return false;
    if (MUTATIONS.has(action)) return false;
  } catch {
    return false; // round 43: throwing accessor fails closed
  }
  return false;
}
