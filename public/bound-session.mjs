// Round 27: bound-session composition (local prep, 2026-12-19).
// Wires the #204 account-binding header handoff (bound-request.mjs)
// into the #184 workspace session so the mount has one call for
// "dispatch this save, fenced to the displayed account" and one for
// settling its response. Pure logic: no network, storage, timers,
// or secrets; callers own transport and rendering.
//
// Fail-closed rules: a malformed/absent account ref blocks dispatch
// before anything is sent (buffer preserved, never claimed saved);
// session_changed/401/late-response-after-switch quarantine the
// buffer and end the identity with no replay; a plain version
// conflict keeps the binding and the local work.
import { captureBinding, boundRequestHeaders, settleBoundResponse } from "./bound-request.mjs";
import { dispatchSave, settleSave } from "./workspace-session.mjs";
import { endSession } from "./identity-epoch.mjs";
import { quarantine as quarantineSave } from "./autosave-controller.mjs";
import { syncRemoteMarkers } from "./remote-markers.mjs";

const freeze = (o) => Object.freeze(o);

// Round 44: throwing accessors / revoked proxies fail closed at the
// composition layer too (round 43 did bound-request.mjs). A getter
// that threw on session/identity/autosave/ack/payload/token crashed
// plan/settle/presentation instead of refusing — a crash mid-settle
// strands the buffer with no quarantine/hide decision. Every field
// read here goes through read()/has(); UNREADABLE never equals a
// real value, so fences treat it as malformed/mismatched.
const UNREADABLE = Symbol("unreadable");
function read(obj, key) {
  if (!obj || typeof obj !== "object") return undefined;
  try {
    return obj[key];
  } catch {
    return UNREADABLE;
  }
}
function has(obj, key) {
  if (!obj || typeof obj !== "object") return false;
  try {
    return key in obj;
  } catch {
    return true;
  }
}
function isArray(v) {
  try {
    return Array.isArray(v);
  } catch {
    return false;
  }
}
const identityOf = (session) => {
  const id = read(session, "identity");
  return id === UNREADABLE ? null : id;
};
const autosaveOf = (session) => {
  const a = read(session, "autosave");
  return a === UNREADABLE ? null : a;
};

// Headers for a read-only project request (list/read) fenced to the
// displayed identity. Fresh capture every call: a binding captured
// under a previous account/epoch is never reused.
export function planBoundRead(session, action, now) {
  if (action !== "list" && action !== "read")
    return freeze({
      allowed: false,
      reason: "unknown_action",
      headers: null,
      binding: null,
      autoResend: false,
    });
  const identity = identityOf(session);
  const binding = captureBinding(identity, now);
  if (!binding)
    return freeze({
      allowed: false,
      reason: "no_binding",
      headers: null,
      binding: null,
      autoResend: false,
    });
  const r = boundRequestHeaders(binding, identity, action, now);
  return freeze({ ...r, binding: r.allowed ? binding : null });
}

// Dispatch the pending save only with a live binding for the exact
// displayed identity. On refusal nothing is sent and the buffer is
// left exactly as dispatchSave left it (dirty work preserved;
// identity-gate failures quarantine through dispatchSave itself).
export function planBoundSave(session, now) {
  if (!autosaveOf(session))
    return freeze({
      session,
      action: "none",
      reason: "no_project",
      binding: null,
      headers: null,
      request: null,
      autoResend: false,
    });
  const identity = identityOf(session);
  const binding = captureBinding(identity, now);
  if (!binding) {
    const expiresAt = read(identity, "expiresAt");
    const live =
      read(identity, "status") === "active" &&
      Number.isFinite(now) &&
      Number.isFinite(expiresAt) &&
      expiresAt > now;
    return freeze({
      session,
      action: "blocked",
      reason: live ? "account_ref_malformed" : "identity_not_active",
      binding: null,
      headers: null,
      request: null,
      autoResend: false,
    });
  }
  const headers = boundRequestHeaders(binding, identity, "draft", now);
  if (!headers.allowed)
    return freeze({
      session,
      action: "blocked",
      reason: headers.reason,
      binding: null,
      headers: null,
      request: null,
      autoResend: false,
    });
  let sent;
  try {
    sent = dispatchSave(session, now);
  } catch {
    return freeze({
      session,
      action: "blocked",
      reason: "session_unreadable",
      binding: null,
      headers: null,
      request: null,
      autoResend: false,
    });
  }
  if (sent.action !== "send")
    return freeze({
      session: sent.session,
      action: sent.action,
      reason: sent.reason,
      binding: null,
      headers: null,
      request: null,
      autoResend: false,
    });
  // Round 64: stamp the binding with the exact dispatch it fences.
  // The identity triple alone cannot tell two saves apart: seq
  // resets when a project buffer is discarded/reopened, so a late
  // ack for a discarded project (same account, same seq) settled
  // against the newly opened project's in-flight save and marked
  // unsaved work "Saved" at the wrong revision. settleBoundSave
  // requires this stamp to match the live in-flight save exactly.
  const saveBinding = freeze({
    ...binding,
    saveProjectId: sent.request.projectId,
    saveSeq: sent.request.seq,
    saveBaseRevision: sent.request.baseRevision,
    saveSnapshot: sent.request.snapshot,
  });
  return freeze({
    session: sent.session,
    action: "send",
    reason: "ok",
    binding: saveBinding,
    headers: headers.headers,
    request: freeze({ ...sent.request, accountRef: binding.accountRef, epoch: binding.epoch }),
    autoResend: false,
  });
}

// Shared identity-invalidation settle: end identity, quarantine any
// buffer, hide draft, never replay. Used by save and read settles.
function quarantineSession(session, reason) {
  let next = session;
  try {
    const base = session ? syncRemoteMarkers(session) : session;
    if (base) {
      const autosave = autosaveOf(base);
      next = freeze({
        ...base,
        identity: endSession(identityOf(base), "signed_out"),
        autosave: autosave ? quarantineSave(autosave).state : null,
      });
    }
  } catch {
    next = session; // unreadable session: caller still hides/quarantines
  }
  return freeze({
    session: next,
    action: "quarantine",
    reason,
    hideDraft: true,
    autoResend: false,
    replay: false,
    payload: null,
  });
}

// Settle a bound save response. `ack` is the autosave result the
// caller derived from the body ({kind:"saved"|"conflict"|"error"|
// "offline", seq, epoch, revision?}); it is applied only when the
// bound layer accepts the response for this identity. Identity
// invalidation ignores the ack entirely.
export function settleBoundSave(session, binding, response, ack, now) {
  const bound = settleBoundResponse(binding, identityOf(session), response, now);
  if (bound.invalidateBinding) {
    // Round 66: identity invalidation quarantines the buffer the
    // save was dispatched from — but after an explicit sign-out and
    // a fresh login, a late ack from the previous identity must not
    // quarantine the new session's own in-flight save. When the
    // live identity is active and different from the binding's, and
    // the live buffer's in-flight stamp is not this binding's stamp,
    // the ack is simply stale. Same-buffer invalidation (stamp
    // matches, signed-out, or no live buffer) still quarantines.
    const identity = identityOf(session);
    const autosave = autosaveOf(session);
    const inFlight = read(autosave, "inFlight");
    const stampMatches =
      str(read(binding, "saveProjectId")) &&
      read(binding, "saveProjectId") === read(autosave, "projectId") &&
      inFlight &&
      typeof inFlight === "object" &&
      read(binding, "saveSeq") === read(inFlight, "seq") &&
      read(binding, "saveBaseRevision") === read(inFlight, "baseRevision") &&
      str(read(binding, "saveSnapshot")) &&
      read(binding, "saveSnapshot") === read(inFlight, "snapshot");
    const liveDifferentIdentity =
      read(identity, "status") === "active" &&
      str(read(identity, "accountRef")) &&
      (read(identity, "accountRef") !== read(binding, "accountRef") ||
        read(identity, "epoch") !== read(binding, "epoch"));
    if (
      liveDifferentIdentity &&
      autosave &&
      inFlight &&
      typeof inFlight === "object" &&
      !stampMatches
    )
      return freeze({
        session,
        action: "none",
        reason: "stale_ack",
        hideDraft: false,
        autoResend: false,
        replay: false,
      });
    return quarantineSession(session, bound.reason);
  }
  // Round 44: snapshot the ack once; a throwing ack getter is
  // malformed and settles nothing, and settleSave only ever sees
  // the snapshot (never a re-read that could change kind/project).
  let ackSnap = ack;
  if (ack && typeof ack === "object") {
    try {
      ackSnap = { ...ack };
    } catch {
      return freeze({
        session,
        action: "none",
        reason: "malformed_ack",
        hideDraft: false,
        autoResend: false,
        replay: false,
      });
    }
  }
  ack = ackSnap;
  // Round 64: dispatch stamp fence (see planBoundSave). Only the
  // binding minted for the exact live in-flight save — same
  // project, seq, base revision, and snapshot token — may settle
  // it. A late ack from a discarded/reopened buffer, or an
  // unstamped binding, settles nothing: it must never mark the
  // displayed project's work saved, conflicted, or errored.
  // Identity invalidation above still quarantines first.
  const autosave = autosaveOf(session);
  const inFlight = read(autosave, "inFlight");
  if (
    !str(read(binding, "saveProjectId")) ||
    read(binding, "saveProjectId") !== read(autosave, "projectId") ||
    !inFlight ||
    typeof inFlight !== "object" ||
    read(binding, "saveSeq") !== read(inFlight, "seq") ||
    read(binding, "saveBaseRevision") !== read(inFlight, "baseRevision") ||
    !str(read(binding, "saveSnapshot")) ||
    read(binding, "saveSnapshot") !== read(inFlight, "snapshot")
  )
    return freeze({
      session,
      action: "none",
      reason: "stale_ack",
      hideDraft: false,
      autoResend: false,
      replay: false,
    });
  // Round 34: save-ack project fence (round 31 analog for draft).
  // An ack naming a different project than the displayed buffer —
  // or a non-string projectId — is malformed and settles nothing:
  // a late ack must never mark another project's work saved, put
  // it in conflict, or flip it to error/offline.
  if (
    ack &&
    typeof ack === "object" &&
    "projectId" in ack &&
    (typeof ack.projectId !== "string" ||
      ack.projectId.length === 0 ||
      ack.projectId !== read(autosaveOf(session), "projectId"))
  )
    return freeze({
      session,
      action: "none",
      reason: "malformed_ack",
      hideDraft: false,
      autoResend: false,
      replay: false,
    });
  // Round 35: save-ack account fence. An ack naming a different
  // account than the binding the save was dispatched under — or a
  // corrupt accountRef — is malformed and settles nothing: a late
  // ack from another account must never mark this buffer saved,
  // conflicted, or errored. Acks without accountRef still settle.
  if (
    ack &&
    typeof ack === "object" &&
    "accountRef" in ack &&
    ack.accountRef !== read(binding, "accountRef")
  )
    return freeze({
      session,
      action: "none",
      reason: "malformed_ack",
      hideDraft: false,
      autoResend: false,
      replay: false,
    });
  if (bound.reason === "version_conflict") {
    if (ack?.kind !== "conflict")
      return freeze({
        session,
        action: "none",
        reason: "malformed_ack",
        hideDraft: false,
        autoResend: false,
        replay: false,
      });
    let r;
    try {
      r = settleSave(session, ack);
    } catch {
      return freeze({
        session,
        action: "none",
        reason: "session_unreadable",
        hideDraft: false,
        autoResend: false,
        replay: false,
      });
    }
    return freeze({
      session: r.session,
      action: r.action,
      reason: r.reason,
      hideDraft: false,
      autoResend: false,
      replay: false,
    });
  }
  if (!bound.accept) {
    if ((ack?.kind === "error" || ack?.kind === "offline") && bound.reason === "request_failed") {
      let r;
      try {
        r = settleSave(session, ack);
      } catch {
        return freeze({
          session,
          action: "none",
          reason: "session_unreadable",
          hideDraft: false,
          autoResend: false,
          replay: false,
        });
      }
      return freeze({
        session: r.session,
        action: r.action,
        reason: r.reason,
        hideDraft: false,
        autoResend: false,
        replay: false,
      });
    }
    return freeze({
      session,
      action: "none",
      reason: bound.reason,
      hideDraft: false,
      autoResend: false,
      replay: false,
    });
  }
  if (ack?.kind !== "saved")
    return freeze({
      session,
      action: "none",
      reason: "malformed_ack",
      hideDraft: false,
      autoResend: false,
      replay: false,
    });
  let r;
  try {
    r = settleSave(session, ack);
  } catch {
    return freeze({
      session,
      action: "none",
      reason: "session_unreadable",
      hideDraft: false,
      autoResend: false,
      replay: false,
    });
  }
  return freeze({
    session: r.session,
    action: r.action,
    reason: r.reason,
    hideDraft: false,
    autoResend: false,
    replay: false,
  });
}

// Settle a bound read (list/read planned by planBoundRead). The
// payload is handed to the caller only when the bound layer accepts
// the response for the still-displayed identity AND the payload
// shape is sane; identity invalidation quarantines exactly like a
// save, and a late read from a previous account is discarded whole
// (its project list must never render under the new account).
// Malformed payloads and plain failures change nothing and never
// auto-resend: the caller shows its error state and the user retries.
const str = (v) => typeof v === "string" && v.length > 0;
function saneRevision(v) {
  return v === undefined || (Number.isInteger(v) && v >= 0);
}
function validReadPayload(action, payload, expectedProjectId, accountRef, epoch) {
  // Round 32: a list with duplicate projectIds or corrupt revision
  // fields must not render (duplicates would let one row shadow
  // another's remote marker); same revision sanity on a read.
  // Round 36: account fence (round 35 analog for reads). A payload
  // or list item naming a different account than the binding the
  // read was dispatched under — or a corrupt accountRef — is
  // malformed whole: another account's projects must never render
  // under the displayed identity. No accountRef still accepts.
  // Round 37: epoch fence. Same account after re-login keeps its
  // accountRef, so round 36 alone would accept a payload echoing a
  // previous sign-in epoch. A payload/list item naming an epoch
  // other than the binding's (or a corrupt epoch) is malformed
  // whole; no epoch still accepts.
  const fenced = (p) =>
    (!has(p, "accountRef") || read(p, "accountRef") === accountRef) &&
    (!has(p, "epoch") || read(p, "epoch") === epoch);
  if (action === "list") {
    if (!isArray(payload)) return false;
    const seen = new Set();
    let items;
    try {
      items = [...payload];
    } catch {
      return false;
    }
    for (const p of items) {
      if (!p || typeof p !== "object" || isArray(p) || !str(read(p, "projectId"))) return false;
      const projectId = read(p, "projectId");
      if (seen.has(projectId)) return false;
      seen.add(projectId);
      if (!saneRevision(read(p, "revision")) || !saneRevision(read(p, "baseRevision")))
        return false;
      if (!fenced(p)) return false;
    }
    return true;
  }
  if (action === "read")
    return (
      !!payload &&
      typeof payload === "object" &&
      !isArray(payload) &&
      str(read(payload, "projectId")) &&
      fenced(payload) &&
      saneRevision(read(payload, "revision")) &&
      saneRevision(read(payload, "baseRevision")) &&
      (!str(expectedProjectId) || read(payload, "projectId") === expectedProjectId)
    );
  return false;
}
export function settleBoundRead(
  session,
  binding,
  action,
  response,
  payload,
  now,
  expectedProjectId,
) {
  if (action !== "list" && action !== "read")
    return freeze({
      session,
      action: "none",
      reason: "unknown_action",
      hideDraft: false,
      autoResend: false,
      replay: false,
      payload: null,
    });
  const bound = settleBoundResponse(binding, identityOf(session), response, now);
  if (bound.invalidateBinding) return quarantineSession(session, bound.reason);
  if (!bound.accept)
    return freeze({
      session,
      action: "none",
      reason: bound.reason,
      hideDraft: false,
      autoResend: false,
      replay: false,
      payload: null,
    });
  if (
    !validReadPayload(
      action,
      payload,
      expectedProjectId,
      read(binding, "accountRef"),
      read(binding, "epoch"),
    )
  )
    return freeze({
      session,
      action: "none",
      reason: "malformed_payload",
      hideDraft: false,
      autoResend: false,
      replay: false,
      payload: null,
    });
  return freeze({
    session,
    action: "accept",
    reason: "ok",
    hideDraft: false,
    autoResend: false,
    replay: false,
    payload,
  });
}

// Round 29: asynchronous preview/presentation recheck (the mount
// duty #204's LW60-BOUND-CLIENT-01 leaves to Muse: "recheck
// captured context before asynchronous preview/presentation, no
// owner-ID authority"). Capture the displayed context when async
// work (preview render, thumbnail, export) starts; before anything
// is shown, settle it against the live session. Anything captured
// under a previous identity/epoch/project, after expiry, or while
// quarantined is discarded whole — never presented under the new
// account, never replayed. The token carries no owner authority:
// it only fences presentation, it cannot authorize a request.
export function capturePresentation(session, now) {
  const id = identityOf(session);
  const autosave = autosaveOf(session);
  // Round 39: never mint a token settle will call malformed.
  // Epoch 0 is the signed-out sentinel (identity-epoch.mjs), so an
  // "active" epoch <= 0 is corrupt; a corrupt baseRevision would
  // start async work only to hide the draft at settle. Refuse at
  // capture instead — no work starts, nothing is hidden.
  const status = read(id, "status"),
    accountRef = read(id, "accountRef");
  const epoch = read(id, "epoch"),
    expiresAt = read(id, "expiresAt");
  const projectId = read(autosave, "projectId");
  const baseRevision = read(autosave, "baseRevision");
  if (
    !id ||
    status !== "active" ||
    !str(accountRef) ||
    !Number.isInteger(epoch) ||
    epoch < 1 ||
    !Number.isFinite(now) ||
    !Number.isFinite(expiresAt) ||
    expiresAt <= now ||
    !str(projectId) ||
    !Number.isInteger(baseRevision) ||
    baseRevision < 0 ||
    read(autosave, "status") === "quarantined" ||
    read(autosave, "status") === UNREADABLE
  )
    return null;
  return freeze({ epoch, accountRef, projectId, baseRevision });
}
export function settlePresentation(session, token, now) {
  const discard = (reason, hideDraft) =>
    freeze({
      session,
      action: "discard",
      reason,
      hideDraft,
      autoResend: false,
      replay: false,
    });
  // Round 38: revision fence. capturePresentation records the
  // baseRevision the async preview was rendered from, but settle
  // never compared it: a save/conflict/undo advancing the revision
  // mid-render would present the stale preview as current, and a
  // corrupt/missing baseRevision token was accepted whole. Require
  // a sane captured revision and discard when it has moved (the
  // new revision stays visible; only the stale preview is dropped).
  // Editing alone does not move baseRevision, so round 29's
  // edit-during-async-work still presents.
  const tRef = read(token, "accountRef"),
    tProject = read(token, "projectId");
  const tEpoch = read(token, "epoch"),
    tBase = read(token, "baseRevision");
  if (
    !token ||
    typeof token !== "object" ||
    !str(tRef) ||
    !str(tProject) ||
    !Number.isInteger(tEpoch) ||
    tEpoch < 1 ||
    !Number.isInteger(tBase) ||
    tBase < 0
  )
    return discard("malformed_token", true);
  const id = identityOf(session);
  const autosave = autosaveOf(session);
  if (!id || read(id, "status") !== "active") return discard("identity_not_active", true);
  if (read(id, "epoch") !== tEpoch || read(id, "accountRef") !== tRef)
    return discard("identity_changed", true);
  const expiresAt = read(id, "expiresAt");
  if (!Number.isFinite(now) || !Number.isFinite(expiresAt) || expiresAt <= now)
    return discard("identity_expired", true);
  if (
    read(autosave, "status") === "quarantined" ||
    read(autosave, "status") === UNREADABLE ||
    !autosave
  )
    return discard("quarantined", true);
  if (read(autosave, "projectId") !== tProject) return discard("project_changed", false);
  if (read(autosave, "baseRevision") !== tBase) return discard("revision_changed", false);
  return freeze({
    session,
    action: "present",
    reason: "ok",
    hideDraft: false,
    autoResend: false,
    replay: false,
  });
}

// Round 30: bound create/brief/receipt mutations — the remaining
// #204 project actions not covered by planBoundRead (list/read) or
// planBoundSave (draft). Same fencing: fresh capture at dispatch,
// brief/receipt require the displayed project, create is
// projectless. Settle never replays a mutation: identity
// invalidation quarantines, a version conflict keeps binding and
// buffer for the user to resolve, plain failure changes nothing.
const BOUND_MUTATIONS = new Set(["create", "brief", "receipt"]);
export function planBoundMutation(session, action, now) {
  const refuse = (reason) =>
    freeze({
      session,
      action: "blocked",
      reason,
      binding: null,
      headers: null,
      request: null,
      autoResend: false,
      replay: false,
    });
  if (!BOUND_MUTATIONS.has(action)) return refuse("unknown_action");
  const autosave = autosaveOf(session);
  const projectId = read(autosave, "projectId");
  if (action !== "create" && !str(projectId)) return refuse("no_project");
  if (read(autosave, "status") === "quarantined" || read(autosave, "status") === UNREADABLE)
    return refuse("quarantined");
  const identity = identityOf(session);
  const binding = captureBinding(identity, now);
  if (!binding) return refuse("no_binding");
  const r = boundRequestHeaders(binding, identity, action, now);
  if (!r.allowed) return refuse(r.reason);
  return freeze({
    session,
    action: "send",
    reason: "ok",
    binding,
    headers: r.headers,
    request: freeze({
      action,
      accountRef: binding.accountRef,
      epoch: binding.epoch,
      projectId: action === "create" ? null : projectId,
    }),
    autoResend: false,
    replay: false,
  });
}
export function settleBoundMutation(
  session,
  binding,
  action,
  response,
  payload,
  now,
  expectedProjectId,
) {
  if (!BOUND_MUTATIONS.has(action))
    return freeze({
      session,
      action: "none",
      reason: "unknown_action",
      hideDraft: false,
      autoResend: false,
      replay: false,
      payload: null,
    });
  const bound = settleBoundResponse(binding, identityOf(session), response, now);
  if (bound.invalidateBinding) return quarantineSession(session, bound.reason);
  if (!bound.accept)
    return freeze({
      session,
      action: "none",
      reason: bound.reason,
      hideDraft: false,
      autoResend: false,
      replay: false,
      payload: null,
    });
  // Round 31: project fence for brief/receipt. A late ack for a
  // project the user has since left (same account) must not settle
  // against the newly displayed project, and an ack naming a
  // different project is malformed. Caller passes the projectId
  // from planBoundMutation's request. Create is projectless.
  if (action !== "create" && str(expectedProjectId)) {
    if (read(autosaveOf(session), "projectId") !== expectedProjectId)
      return freeze({
        session,
        action: "none",
        reason: "project_changed",
        hideDraft: false,
        autoResend: false,
        replay: false,
        payload: null,
      });
    if (
      payload &&
      typeof payload === "object" &&
      has(payload, "projectId") &&
      read(payload, "projectId") !== expectedProjectId
    )
      return freeze({
        session,
        action: "none",
        reason: "malformed_payload",
        hideDraft: false,
        autoResend: false,
        replay: false,
        payload: null,
      });
  }
  // Round 33: mutation ack payload integrity, mirroring round 32
  // for reads. A success ack must be a plain object (never an
  // array/string/null the caller might render as a receipt), any
  // projectId it names must be a non-empty string, and revision
  // fields must be sane integers. Create must name the new project.
  const plain = !!payload && typeof payload === "object" && !isArray(payload);
  // Round 36: account fence for mutation acks too — a create/brief/
  // receipt ack naming another account (or a corrupt accountRef)
  // settles nothing; acks without accountRef still accept.
  // Round 37: epoch fence likewise — an ack echoing a previous
  // sign-in epoch (same account) settles nothing.
  if (
    !plain ||
    (has(payload, "accountRef") && read(payload, "accountRef") !== read(binding, "accountRef")) ||
    (has(payload, "epoch") && read(payload, "epoch") !== read(binding, "epoch")) ||
    (has(payload, "projectId") && !str(read(payload, "projectId"))) ||
    !saneRevision(read(payload, "revision")) ||
    !saneRevision(read(payload, "baseRevision")) ||
    (action === "create" && !str(read(payload, "projectId")))
  )
    return freeze({
      session,
      action: "none",
      reason: "malformed_payload",
      hideDraft: false,
      autoResend: false,
      replay: false,
      payload: null,
    });
  return freeze({
    session,
    action: "accept",
    reason: "ok",
    hideDraft: false,
    autoResend: false,
    replay: false,
    payload,
  });
}
