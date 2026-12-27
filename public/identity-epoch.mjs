// #184 Studio-mount identity-epoch guard (local prep, 2026-12-17 18:01 ET).
// Implements Dot 7820783911 + ChatGPT 7820886743 mount conditions as pure
// logic. No network, no storage, no secrets. accountRef is a memory-buffer
// namespace ONLY — never authorization; every decision below also requires
// a live, unexpired identity epoch from the (non-cacheable) identity read.
const str = (v) => typeof v === "string" && v.length > 0;
const int = (v) => Number.isInteger(v) && v >= 0;

// Snapshot-once (round 51): throwing getters / revoked proxies in state,
// read, or buffer read as malformed and fail closed (hide/quarantine),
// never crash the guard. Sign-out is never trapped by unreadable state.
function snap(raw, fields) {
  const out = {};
  try {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    for (const f of fields) out[f] = raw[f];
  } catch {
    return null;
  } // incl. Array.isArray on a revoked proxy
  return out;
}
const snapState = (raw) => snap(raw, ["epoch", "accountRef", "keyId", "expiresAt", "status"]);

// State: { epoch, accountRef, keyId, expiresAt, status }
// status: "active" | "expired" | "revoked" | "quarantined" | "signed_out"
export function initialState() {
  return Object.freeze({
    epoch: 0,
    accountRef: null,
    keyId: null,
    expiresAt: null,
    status: "signed_out",
  });
}

// Accept an identity read only if it is well-formed, strictly newer than
// the current epoch (delayed/stale responses rejected), and unexpired.
// A different accountRef or keyId quarantines prior buffers: the caller
// must drop/hide them, never auto-rebind them to the new identity.
export function acceptIdentity(rawState, rawRead, now) {
  const state = snapState(rawState);
  if (!state)
    return {
      state: initialState(),
      accepted: false,
      reason: "bad_state",
      quarantineBuffers: true,
      hideDraft: true,
    };
  // A rejected (malformed/stale) read keeps the draft only while the
  // current identity is provably live: active status alone is not proof
  // once the clock has passed expiresAt (or expiry/now is unknown) — a
  // transient bad read after expiry must still hide/quarantine, while a
  // bad read before expiry must not destroy unsaved work.
  const live =
    state.status === "active" &&
    Number.isFinite(now) &&
    Number.isFinite(state.expiresAt) &&
    state.expiresAt > now;
  const reject = (reason) => ({
    state: rawState,
    accepted: false,
    reason,
    quarantineBuffers: false,
    hideDraft: !live,
  });
  const read = snap(rawRead, ["epoch", "accountRef", "keyId", "expiresAt"]);
  if (!read) return reject("malformed");
  if (
    !int(read.epoch) ||
    !str(read.accountRef) ||
    !str(read.keyId) ||
    !Number.isFinite(read.expiresAt) ||
    !Number.isFinite(now)
  )
    return reject("malformed");
  if (!int(state.epoch))
    return {
      state: initialState(),
      accepted: false,
      reason: "bad_state",
      quarantineBuffers: true,
      hideDraft: true,
    };
  if (read.epoch <= state.epoch) return reject("stale_epoch"); // delayed response / Back-Forward replay
  if (read.expiresAt <= now) {
    return {
      state: Object.freeze({ ...state, epoch: read.epoch, status: "expired" }),
      accepted: false,
      reason: "expired",
      quarantineBuffers: false,
      hideDraft: true,
    };
  }
  const identityChanged = state.accountRef !== null && read.accountRef !== state.accountRef;
  const keyRotated = state.keyId !== null && read.keyId !== state.keyId;
  const quarantineBuffers = identityChanged || keyRotated;
  return {
    state: Object.freeze({
      epoch: read.epoch,
      accountRef: read.accountRef,
      keyId: read.keyId,
      expiresAt: read.expiresAt,
      status: quarantineBuffers ? "quarantined" : "active",
    }),
    accepted: true,
    reason: quarantineBuffers ? (identityChanged ? "account_switch" : "key_rotation") : "ok",
    quarantineBuffers, // caller drops old buffers; explicit re-open required, no auto-rebind
    hideDraft: quarantineBuffers,
  };
}

// Logout / revocation / expiry: bump epoch so any in-flight response from
// the old epoch is stale on arrival; hide draft immediately even if a
// refresh is unavailable. Never auto-resend queued saves after this.
export function endSession(state, kind) {
  const status = kind === "revoked" ? "revoked" : kind === "expired" ? "expired" : "signed_out";
  const snap = snapState(state);
  const epoch = snap && int(snap.epoch) ? snap.epoch + 1 : 1;
  return Object.freeze({ epoch, accountRef: null, keyId: null, expiresAt: null, status });
}

// Gate for showing a buffered draft or dispatching a save. Both require
// active status, matching epoch + accountRef + keyId, and unexpired.
// accountRef match alone is never sufficient.
export function mayUseBuffer(rawState, rawBuffer, now) {
  const state = snapState(rawState);
  if (!state || state.status !== "active")
    return { allowed: false, reason: "not_active", hideDraft: true, autoResend: false };
  if (!Number.isFinite(now) || !Number.isFinite(state.expiresAt) || state.expiresAt <= now)
    return { allowed: false, reason: "expired", hideDraft: true, autoResend: false };
  const buffer = snap(rawBuffer, ["epoch", "accountRef", "keyId"]);
  if (!buffer || !int(buffer.epoch) || !str(buffer.accountRef) || !str(buffer.keyId))
    return { allowed: false, reason: "malformed_buffer", hideDraft: true, autoResend: false };
  if (buffer.epoch !== state.epoch)
    return { allowed: false, reason: "stale_epoch", hideDraft: true, autoResend: false };
  if (buffer.accountRef !== state.accountRef)
    return { allowed: false, reason: "account_mismatch", hideDraft: true, autoResend: false };
  if (buffer.keyId !== state.keyId)
    return { allowed: false, reason: "key_mismatch", hideDraft: true, autoResend: false };
  return { allowed: true, reason: "ok", hideDraft: false, autoResend: false };
}

// After quarantine, buffers may only be used again via an explicit
// user re-open under the new identity (fresh buffer, new epoch) —
// this function deliberately offers no rebind path.
export function clearQuarantine(state) {
  const snap = snapState(state);
  if (!snap || snap.status !== "quarantined") return state;
  return Object.freeze({ ...snap, status: "active" }); // buffers already dropped by caller
}
