// Landing composer state (#228/#293, founder corrections
// 2026-12-29 and 2026-12-31): a genuine NEW, unassociated,
// unfinished brief + inspiration persists within the current
// browser session only (sessionStorage: survives refresh,
// in-session navigation and the sign-in continuation in this tab;
// a fresh browser session / new tab starts empty). There is no
// 7-day generic draft: the former global draft (LANDING_STATE_KEY)
// is retired and removed on sight, never restored. Once a project
// is created/associated the home draft is consumed (content lives
// only in the project; home is empty; reopening restores project
// state, not the composer). The session draft is identity-fenced
// (guest, or one account) so sign-out / account switch never
// exposes a prior account's unfinished idea. The explicit sign-in
// continuation below remains the bounded proof for the guest ->
// signed-in transfer. The decide*/retention helpers remain for
// the legacy value's classification and existing tests.
//
// Two-tab guard (#58 acceptance addition 8129616777): an older open
// tab must not restore an intentionally cleared brief or replace
// newer work from another tab. Clearing therefore writes a
// timestamped tombstone (no brief content) instead of removing the
// key, each tab tracks the savedAt and exact bytes it last wrote,
// restored, or adopted, persist() re-reads storage before writing,
// and a storage event applies the same adoption immediately.
export const LANDING_STATE_KEY = "lw-landing-state-v1";
export const LANDING_STATE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

// Monotonic nextSavedAt can legitimately stamp a value slightly
// ahead of the wall clock (lastKnown+1 within the same millisecond,
// accumulating over rapid writes). Treating any future savedAt as
// expired made a tab's own clear tombstone unreadable to a
// same-millisecond reader, so a stale tab could resurrect the
// cleared brief. Allow a bounded future tolerance; anything further
// ahead (clock moved backwards, corrupt value) is still expired and
// never adopted. Cost: retention can extend by at most this much.
export const FUTURE_TOLERANCE_MS = 60 * 1000;

export function landingStateExpired(savedAt, nowMs) {
  return (
    !Number.isFinite(savedAt) ||
    !Number.isFinite(nowMs) ||
    savedAt > nowMs + FUTURE_TOLERANCE_MS ||
    nowMs - savedAt > LANDING_STATE_RETENTION_MS
  );
}

// Classify a raw stored value. Legacy session state (no savedAt)
// is reported separately so existing migration behaviour is kept.
export function parseStoredLandingState(raw, nowMs) {
  if (raw == null || raw === "") return { kind: "empty", savedAt: null };
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { kind: "invalid", savedAt: null };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    return { kind: "invalid", savedAt: null };
  if (!Number.isFinite(parsed.savedAt))
    return { kind: "legacy", savedAt: null, state: parsed, raw };
  if (landingStateExpired(parsed.savedAt, nowMs))
    return { kind: "expired", savedAt: parsed.savedAt, raw };
  if (parsed.cleared === true) return { kind: "cleared", savedAt: parsed.savedAt, raw };
  return { kind: "state", savedAt: parsed.savedAt, state: parsed, raw };
}

export function nextSavedAt(nowMs, lastKnownSavedAt) {
  const base = Number.isFinite(lastKnownSavedAt) ? lastKnownSavedAt + 1 : 0;
  // A non-finite clock must not produce a NaN savedAt (JSON would
  // store it as null and the value would parse as legacy, losing
  // the clear/write ordering). Fall back to the monotonic base.
  if (!Number.isFinite(nowMs)) return base;
  return Math.max(nowMs, base);
}

export function clearedTombstone(nowMs, lastKnownSavedAt) {
  return JSON.stringify({
    cleared: true,
    savedAt: nextSavedAt(nowMs, lastKnownSavedAt),
  });
}

// Decide what a tab may do when it wants to persist, given the
// state currently in storage (already parsed) and what this tab
// last knew. Returns:
//  {action:"write"}                          safe to persist local
//  {action:"adopt", stored}                  newer state elsewhere;
//                                            load it, drop stale local
//  {action:"adopt-clear", stored}            cleared elsewhere;
//                                            empty composer, no write
export function decidePersist({ lastKnownSavedAt, lastKnownRaw, stored }) {
  // Only a live state or clear can win. An expired stored value
  // (including a far-future-dated one, e.g. clock moved backwards)
  // must never be adopted even when its savedAt is newer than this
  // tab last knew, or a brief past the 7-day window would
  // resurrect; the tab instead writes fresh (the integration layer
  // must only call persist on user action, never a bare pageshow
  // re-save).
  if (
    stored &&
    (stored.kind === "state" || stored.kind === "cleared") &&
    Number.isFinite(stored.savedAt) &&
    (!Number.isFinite(lastKnownSavedAt) ||
      stored.savedAt > lastKnownSavedAt ||
      // Same-millisecond cross-tab tie: monotonic savedAt is
      // per-tab, so two tabs can both write savedAt=N. If the
      // stored bytes are not the bytes this tab last wrote,
      // restored, or adopted, another tab won the tie and its
      // intent must be adopted, not silently overwritten.
      (stored.savedAt === lastKnownSavedAt &&
        typeof lastKnownRaw === "string" &&
        typeof stored.raw === "string" &&
        stored.raw !== lastKnownRaw))
  ) {
    return stored.kind === "cleared"
      ? { action: "adopt-clear", stored }
      : { action: "adopt", stored };
  }
  return { action: "write" };
}

// Same decision for a storage event (another tab already wrote).
// Identical semantics: newer-than-known wins, including clears.
export function decideStorageEvent({ lastKnownSavedAt, lastKnownRaw, stored }) {
  const decision = decidePersist({ lastKnownSavedAt, lastKnownRaw, stored });
  return decision.action === "write" ? { action: "ignore", stored } : decision;
}

// Decide which stored copy restore() should use when both durable
// (localStorage) and session (sessionStorage fallback / legacy)
// copies may exist. A session copy is written when a durable write
// failed, so it can be NEWER than the durable copy; the older
// durable copy must not win on reload. A newer clear tombstone in
// either store beats an older state in the other. Legacy session
// state (no savedAt) only wins when there is no live durable copy.
// Returns {source:"durable"|"session"|"none", stored, migrate};
// migrate means the session winner should be copied to durable
// storage (preserving its savedAt) and dropped only on success.
export function decideRestore({ durable, session }) {
  const live = (s) =>
    s && (s.kind === "state" || s.kind === "cleared") && Number.isFinite(s.savedAt);
  const dLive = live(durable);
  const sLive = live(session);
  if (dLive && sLive) {
    if (session.savedAt > durable.savedAt)
      return { source: "session", stored: session, migrate: true };
    if (
      session.savedAt === durable.savedAt &&
      typeof session.raw === "string" &&
      session.raw !== durable.raw
    )
      return { source: "session", stored: session, migrate: true };
    return { source: "durable", stored: durable, migrate: false };
  }
  if (sLive) return { source: "session", stored: session, migrate: true };
  if (dLive) return { source: "durable", stored: durable, migrate: false };
  if (session && session.kind === "legacy")
    return { source: "session", stored: session, migrate: true };
  return { source: "none", stored: null, migrate: false };
}

export const CONTINUATION_KEY = "lw-landing-continuation-v1";
export const CONTINUATION_TTL_MS = 30 * 60 * 1000;
// Bounded return transaction (Dot reviews 8238778815, 8239904302):
// the record alone is never proof of returning from sign-in, and
// neither is stored phase "google" (the owner releases its Web
// Lock leaving for Google, so a copied/plain tab could inherit
// that phase while the owner is away). Landing mints a random
// single-use nonce when the customer explicitly chooses Google
// sign-in; sign-in.html adopts that transaction only in the tab
// that arrives with the nonce, reloads at sign-in holding the tab
// lock, or arrives on the server's Google success redirect
// (#complete) in that tab, and mints a short-lived return proof
// on its Continue CTA only after the resulting session verifies
// as an authenticated, email-verified account. Plain/failed
// (#signin-failed)/cancel arrivals, a plain homepage visit, a
// duplicated tab's copied session storage, expiry, an account
// change, or missing Web Locks discard the record instead of
// reviving it.
// Consumed/discarded nonces are tombstoned in local storage (nonce
// only, never brief content) so a copied tab cannot consume the
// same transaction after the owner tab has ended it.
export const CONTINUATION_PROOF_KEY = "lw-landing-return-proof-v1";
export const CONTINUATION_CONSUMED_KEY = "lw-landing-continuation-consumed-v1";
export const CONTINUATION_PROOF_TTL_MS = 2 * 60 * 1000;
export const CONTINUATION_PHASES = ["to-signin", "at-signin", "google", "returning"];

export function validContinuationNonce(nonce) {
  return typeof nonce === "string" && /^[0-9a-f]{32}$/.test(nonce);
}

export function makeContinuation(state, nowMs, nonce) {
  return JSON.stringify({
    ...state,
    intent: "auth-return",
    nonce,
    phase: "to-signin",
    savedAt: nowMs,
  });
}

// Lenient nonce extraction so an expired/invalid record can still
// be tombstoned (killing copied-tab copies) on discard.
export function continuationNonce(raw) {
  try {
    const parsed = JSON.parse(raw);
    return validContinuationNonce(parsed?.nonce) ? parsed.nonce : null;
  } catch {
    return null;
  }
}

// Valid only for the exact explicit intent, a well-formed nonce, a
// known transaction phase, inside the short window, with no
// far-future stamp. Anything else is discarded. Records written
// before the return-transaction fix have no nonce and are invalid,
// so a stale pre-fix record can never revive a brief.
export function parseContinuation(raw, nowMs) {
  if (raw == null || raw === "") return { kind: "empty" };
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { kind: "invalid" };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { kind: "invalid" };
  if (
    parsed.intent !== "auth-return" ||
    parsed.cleared === true ||
    !validContinuationNonce(parsed.nonce) ||
    !CONTINUATION_PHASES.includes(parsed.phase)
  )
    return { kind: "invalid" };
  if (
    !Number.isFinite(parsed.savedAt) ||
    !Number.isFinite(nowMs) ||
    parsed.savedAt > nowMs + FUTURE_TOLERANCE_MS ||
    nowMs - parsed.savedAt > CONTINUATION_TTL_MS
  )
    return { kind: "expired" };
  return { kind: "state", state: parsed, savedAt: parsed.savedAt, nonce: parsed.nonce };
}

export function makeReturnProof(nonce, nowMs) {
  return JSON.stringify({ intent: "auth-return-proof", nonce, mintedAt: nowMs });
}

// The proof is minted only by sign-in.html's authenticated
// Continue CTA in the transaction-owning tab; it is short-lived
// and must name the same nonce as the continuation record.
export function parseReturnProof(raw, nowMs) {
  if (raw == null || raw === "") return { kind: "empty" };
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { kind: "invalid" };
  }
  if (
    !parsed ||
    typeof parsed !== "object" ||
    Array.isArray(parsed) ||
    parsed.intent !== "auth-return-proof" ||
    !validContinuationNonce(parsed.nonce)
  )
    return { kind: "invalid" };
  if (
    !Number.isFinite(parsed.mintedAt) ||
    !Number.isFinite(nowMs) ||
    parsed.mintedAt > nowMs + FUTURE_TOLERANCE_MS ||
    nowMs - parsed.mintedAt > CONTINUATION_PROOF_TTL_MS
  )
    return { kind: "expired" };
  return { kind: "state", nonce: parsed.nonce, mintedAt: parsed.mintedAt };
}

// Tombstone set: { nonce: expiryMs }, pruned on every read/write
// and capped so it cannot grow without bound. Nonces only.
export function parseConsumedContinuations(raw, nowMs) {
  const out = {};
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return out;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return out;
  for (const [nonce, expiry] of Object.entries(parsed)) {
    if (validContinuationNonce(nonce) && Number.isFinite(expiry) && expiry > nowMs)
      out[nonce] = expiry;
  }
  return out;
}

export function addConsumedContinuation(raw, nonce, nowMs) {
  const set = parseConsumedContinuations(raw, nowMs);
  if (validContinuationNonce(nonce))
    set[nonce] = nowMs + CONTINUATION_TTL_MS + CONTINUATION_PROOF_TTL_MS;
  const entries = Object.entries(set)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 20);
  return JSON.stringify(Object.fromEntries(entries));
}

// --- Session home draft (founder correction 2026-12-31) ---
// sessionStorage only: this tab's browser session. Never written
// to localStorage, so a fresh browser session starts empty and
// there is no 7-day (or any multi-day) generic retention. No TTL
// inside the session: the session itself is the boundary (a tab
// left open keeps its unfinished idea; sessionStorage copied by
// tab duplication is fenced by identity + consumption tombstones
// in the landing, not by expiry).
export const SESSION_DRAFT_KEY = "lw-home-session-draft-v1";
// Nonce-only tombstones (localStorage, no brief content) so a
// copied tab cannot revive a draft lineage already consumed by
// project creation, explicit fresh start, or sign-out/switch.
export const SESSION_DRAFT_CONSUMED_KEY = "lw-home-session-draft-consumed-v1";
export const SESSION_DRAFT_CONSUMED_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const GUEST_OWNER = "guest";

// Owner fencing token for an account identity key
// (JSON {ref, epoch} from landingIdentityKey). Epoch is ignored:
// a same-account token refresh must not fence out its own draft.
// The ref itself is never stored; two cyrb53 hashes (~106 bits)
// are a mismatch detector, not a security boundary against
// same-origin script (which could read sessionStorage anyway).
function cyrb53(str, seed) {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, "0") + (h1 >>> 0).toString(16).padStart(8, "0");
}
export function sessionDraftOwner(identityKey) {
  if (typeof identityKey !== "string" || !identityKey) return null;
  let ref = identityKey;
  try {
    const parsed = JSON.parse(identityKey);
    if (parsed && typeof parsed.ref === "string" && parsed.ref) ref = parsed.ref;
  } catch {
    void 0;
  }
  return "acct:" + cyrb53(ref, 0) + cyrb53(ref, 0x9e3779b9);
}
export function validSessionDraftOwner(owner) {
  return owner === GUEST_OWNER || (typeof owner === "string" && /^acct:[0-9a-f]{32}$/.test(owner));
}

export function makeSessionDraft(state, owner, draftId, nowMs) {
  return JSON.stringify({
    ...state,
    intent: "home-session-draft",
    owner,
    draftId,
    savedAt: nowMs,
  });
}

export function parseSessionDraft(raw, nowMs) {
  if (raw == null || raw === "") return { kind: "empty" };
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { kind: "invalid" };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { kind: "invalid" };
  if (
    parsed.intent !== "home-session-draft" ||
    parsed.cleared === true ||
    !validSessionDraftOwner(parsed.owner) ||
    !validContinuationNonce(parsed.draftId)
  )
    return { kind: "invalid" };
  if (
    !Number.isFinite(parsed.savedAt) ||
    !Number.isFinite(nowMs) ||
    parsed.savedAt > nowMs + FUTURE_TOLERANCE_MS
  )
    return { kind: "invalid" };
  return {
    kind: "state",
    state: parsed,
    owner: parsed.owner,
    draftId: parsed.draftId,
    savedAt: parsed.savedAt,
  };
}

// Decide a stored session draft against the identity answer.
// identity: {kind:"unknown"} (account check not settled: an
// account-owned draft is held unapplied, never shown on spec),
// {kind:"signed-out"}, or {kind:"account", owner}.
// A guest draft may be adopted by the first signed-in account in
// this session (the sign-in continuation); it is then rebound to
// that account so a later sign-out/switch fences it. An
// account-owned draft restores only for that same account.
export function decideSessionDraft(owner, identity) {
  if (!validSessionDraftOwner(owner)) return "discard";
  if (owner === GUEST_OWNER) return identity?.kind === "account" ? "adopt-rebind" : "restore";
  if (!identity || identity.kind === "unknown") return "hold";
  if (identity.kind === "account" && identity.owner === owner) return "restore";
  return "discard";
}

// Tombstone set for consumed draft lineages: { draftId: expiryMs },
// pruned/capped like continuation tombstones. Ids only.
export function parseConsumedSessionDrafts(raw, nowMs) {
  const out = {};
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return out;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return out;
  for (const [id, expiry] of Object.entries(parsed)) {
    if (validContinuationNonce(id) && Number.isFinite(expiry) && expiry > nowMs) out[id] = expiry;
  }
  return out;
}
export function addConsumedSessionDraft(raw, draftId, nowMs) {
  const set = parseConsumedSessionDrafts(raw, nowMs);
  if (validContinuationNonce(draftId)) set[draftId] = nowMs + SESSION_DRAFT_CONSUMED_TTL_MS;
  const entries = Object.entries(set)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 20);
  return JSON.stringify(Object.fromEntries(entries));
}

// Project association may consume the home draft only when the
// association is the accepted outcome of the exact dispatched
// request AND the composer still holds that dispatched brief
// (Dot 8258959681). A late/duplicate response is ignored; a brief
// changed or newly typed while Create was in flight is a separate
// unassociated idea and must survive (same-session refresh too).
export function decideAssociationConsumption({
  dispatchedFingerprint,
  currentFingerprint,
  accepted,
} = {}) {
  if (!accepted || !dispatchedFingerprint) return "ignore-late";
  return currentFingerprint === dispatchedFingerprint ? "consume" : "keep-new-draft";
}
