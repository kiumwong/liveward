// Liveward mount slice (2026-12-21 21:08 ET) — save/reopen wire.
// Pure module: no network, storage, timers, DOM, or secrets. The mount
// owns transport/debounce and executes the effect descriptors returned
// here ({action:"dispatch_save", request}, {action:"schedule_autosave"},
// {action:"receipt_check"}, {action:"reopen", pin}, ...). This module
// never sends anything itself, so "no resend" is structural: a blocked
// state simply never yields another dispatch_save effect.
//
// Invariants:
//  1. "Saved" only on an exact ack: ack.projectId === dispatched
//     project, ack.baseRevision === dispatched base, ack.revision is
//     an integer > base. Optional echo fields (seq, idempotencyKey,
//     accountRef, epoch), when present, must also match exactly.
//     A stale ack (nothing in flight) settles nothing.
//  2. Unknown outcome (timeout/network/malformed ack/any 5xx incl.
//     503) => label "Check save status", never "Saved", and no new
//     dispatch until an exact receipt check resolves it. Resolving
//     "not_saved" only *allows* an explicit retry; it does not send.
//  3. Autosave is strict-verified only: identity must be active with
//     verified === true (or emailVerified === true) — truthy strings
//     / 1 / "yes" do not count — and accountRef+epoch must match the
//     binding this buffer was opened under. Guests/unverified never
//     dispatch.
//  4. Reopen is pinned to an exact revision: a payload returning any
//     other revision (newer, older, string-coerced) is rejected whole
//     and local work is preserved. Reopen never clobbers dirty /
//     unknown / conflicted local work (except the explicit
//     take-server conflict path, and even then local is kept until
//     the exact pinned payload lands).
//  5. Conflict (409) preserves the local snapshot, blocks dispatch,
//     and never auto-overwrites; resolution is explicit only.
//  6. Account switch / 401 fences the wire terminally: no dispatch,
//     late acks ignored, local snapshot retained but not sendable.
//     Mount creates a fresh wire after re-verifying the new account.
//  7. BFCache restore (pageshow persisted) hides trust synchronously:
//     label leaves "Saved" for "Checking your account…", dispatch is
//     blocked, and an in-flight save becomes unknown (its ack, if it
//     ever arrives, is not trusted). Only an exact re-verify of the
//     same account+epoch restores the prior label — or "Check save
//     status" if a save was in flight.
//  8. A dirty edit during a save is never false-Saved: the ack marks
//     only the dispatched snapshot saved; newer local work stays
//     "Unsaved changes" with a schedule_autosave effect.

const str = (v) => typeof v === "string" && v.length > 0;
const int = (v) => Number.isInteger(v) && v >= 0;
const UNREADABLE = Symbol("unreadable");
function get(obj, key) {
  if (!obj || typeof obj !== "object") return undefined;
  try {
    return obj[key];
  } catch {
    return UNREADABLE;
  }
}
const has = (obj, key) => {
  try {
    return !!obj && typeof obj === "object" && key in obj;
  } catch {
    return false;
  }
};

export const SAVE_LABELS = Object.freeze({
  saved: "Saved",
  unsaved: "Unsaved changes",
  saving: "Saving…",
  unknown: "Check save status",
  conflict: "A newer version exists",
  checking: "Checking your account…",
  accountChanged: "Account changed",
  notSavedYet: "Not saved yet",
});

// Strict verified: boolean true only, active status only.
export function isStrictlyVerified(identity) {
  if (!identity || typeof identity !== "object") return false;
  if (get(identity, "status") !== "active") return false;
  // Contradictory verified fields refuse: neither may be
  // present-but-not-true, and at least one must be true.
  const v = get(identity, "verified");
  const e = get(identity, "emailVerified");
  if ((v !== undefined && v !== true) || (e !== undefined && e !== true)) return false;
  return v === true || e === true;
}

export function createSaveReopenWire(init = {}) {
  const accountRef = get(init, "accountRef");
  const epoch = get(init, "epoch");
  const identityOk = str(accountRef) && int(epoch);

  // status: empty|clean|dirty|saving|unknown|conflict|fenced
  let status = identityOk ? "empty" : "fenced";
  let fenceReason = identityOk ? null : "malformed_identity";
  let projectId = null;
  let baseRevision = null; // last confirmed-saved revision
  let savedSnapshot = null;
  let localSnapshot = null;
  let inFlight = null; // {seq, projectId, baseRevision, snapshot, idempotencyKey}
  let seq = 0;
  let conflictRevision = null;
  let unknownSave = null; // dispatched save whose outcome is unknown
  let reopenPin = null; // {projectId, revision, mode:"open"|"take_server"}
  let needsReverify = false;
  let lastError = null;
  const usedIdempotencyKeys = new Set();

  const dirty = () => localSnapshot !== null && localSnapshot !== savedSnapshot;

  function label() {
    if (status === "fenced") return SAVE_LABELS.accountChanged;
    if (needsReverify) return SAVE_LABELS.checking;
    if (status === "unknown") return SAVE_LABELS.unknown;
    if (status === "conflict") return SAVE_LABELS.conflict;
    if (status === "saving") return SAVE_LABELS.saving;
    if (status === "empty") return SAVE_LABELS.notSavedYet;
    return dirty() ? SAVE_LABELS.unsaved : SAVE_LABELS.saved;
  }

  function state() {
    return Object.freeze({
      status,
      saveState: label(),
      label: label(),
      projectId,
      baseRevision,
      savedRevision: baseRevision,
      conflictRevision,
      dirty: dirty(),
      inFlight: inFlight !== null,
      saveUnknown: status === "unknown",
      conflict: status === "conflict",
      fenced: status === "fenced",
      fenceReason,
      needsReverify,
      canSave: !needsReverify && status === "dirty" && inFlight === null,
      localSnapshot,
      savedSnapshot,
      reopenPin: reopenPin ? Object.freeze({ ...reopenPin }) : null,
      lastError,
    });
  }
  const out = (action, extra = {}) =>
    Object.freeze({ action, saveState: label(), dirty: dirty(), ...extra });

  function fence(reason) {
    status = "fenced";
    fenceReason = reason;
    inFlight = null; // late acks find nothing to settle; never resent
    unknownSave = null;
    needsReverify = false;
    reopenPin = null;
    return out("fenced", { reason, canSave: false });
  }

  // Returns null if identity may act on this buffer, else a result.
  // A different account/epoch is an account switch: fence terminally.
  function checkIdentity(identity) {
    if (status === "fenced") return out("blocked", { reason: fenceReason ?? "fenced" });
    if (needsReverify) return out("blocked", { reason: "needs_reverify" });
    const ref = get(identity, "accountRef");
    const ep = get(identity, "epoch");
    if (ref === UNREADABLE || ep === UNREADABLE)
      return out("blocked", { reason: "identity_unreadable" });
    if ((str(ref) && ref !== accountRef) || (int(ep) && ep !== epoch))
      return fence("account_switch");
    if (ref !== accountRef || ep !== epoch) return out("blocked", { reason: "identity_mismatch" });
    if (!isStrictlyVerified(identity)) return out("blocked", { reason: "not_verified" });
    return null;
  }

  // Optional echo fields: present-but-mismatched (or unreadable) fails.
  function echoOk(obj, expected) {
    for (const [key, want] of Object.entries(expected)) {
      if (!has(obj, key)) continue;
      if (get(obj, key) !== want) return false;
    }
    return true;
  }

  function markUnknown(reason) {
    unknownSave = inFlight;
    inFlight = null;
    status = "unknown";
    lastError = reason;
    return out("unknown", {
      reason,
      saveUnknown: true,
      canSave: false,
      nextStep: "receipt_check",
      // Receipt check must name exactly this dispatched save.
      receiptFor: unknownSave
        ? Object.freeze({
            projectId: unknownSave.projectId,
            baseRevision: unknownSave.baseRevision,
            seq: unknownSave.seq,
            idempotencyKey: unknownSave.idempotencyKey,
          })
        : null,
    });
  }

  return {
    state,

    // Open a buffer at an exact server revision (dashboard reopen
    // normally goes through beginReopen/applyReopen; open() is the
    // already-verified-payload shortcut and demands the same exact
    // fields). Refuses to clobber unsaved local work.
    open(payload = {}) {
      if (status === "fenced") return out("blocked", { reason: fenceReason ?? "fenced" });
      if (needsReverify) return out("blocked", { reason: "needs_reverify" });
      if (dirty() || status === "unknown" || status === "conflict" || inFlight)
        return out("blocked", { reason: "local_work_preserved" });
      const pid = get(payload, "projectId");
      const rev = get(payload, "revision");
      const snap = get(payload, "snapshot");
      if (!str(pid) || !int(rev) || !str(snap)) return out("blocked", { reason: "malformed_open" });
      if (!echoOk(payload, { accountRef, epoch })) return fence("account_switch");
      projectId = pid;
      baseRevision = rev;
      savedSnapshot = snap;
      localSnapshot = snap;
      conflictRevision = null;
      unknownSave = null;
      reopenPin = null;
      lastError = null;
      status = "clean";
      return out("opened", { projectId, revision: rev });
    },

    // Record a local edit (snapshot = opaque token/hash; content
    // never enters this module). Always preserved locally, even when
    // autosave is blocked; only the dispatch is gated.
    edit(snapshot, identity) {
      if (!str(snapshot)) return out("blocked", { reason: "malformed_snapshot" });
      if (status === "fenced") return out("blocked", { reason: fenceReason ?? "fenced" });
      if (status === "empty") return out("blocked", { reason: "no_project_open" });
      localSnapshot = snapshot;
      if (status === "clean" || status === "dirty") status = dirty() ? "dirty" : "clean";
      // saving/unknown/conflict: status stands; dirty() tracks the
      // newer local work so an ack can never claim it saved.
      if (identity !== undefined) {
        const blocked = checkIdentity(identity);
        if (blocked) return out(blocked.action, { reason: blocked.reason, localPreserved: true });
      }
      if (status === "unknown")
        return out("blocked", {
          reason: "save_unknown_no_resend",
          localPreserved: true,
          nextStep: "receipt_check",
        });
      if (status === "conflict")
        return out("blocked", { reason: "conflict_unresolved", localPreserved: true });
      if (needsReverify) return out("blocked", { reason: "needs_reverify", localPreserved: true });
      if (!dirty()) return out("none", { reason: "back_to_saved_snapshot" });
      return out("schedule_autosave", { reason: inFlight ? "edit_during_save" : "dirty" });
    },

    canAutosave(identity) {
      return checkIdentity(identity) === null && state().canSave;
    },

    // Ask to dispatch the pending save. Yields the request effect
    // only when strict-verified, same account/epoch, dirty, and not
    // in-flight/unknown/conflicted/fenced. Every other path yields
    // no request — in particular unknown never resends.
    requestSave(identity, opts = {}) {
      const blocked = checkIdentity(identity);
      if (blocked) return blocked;
      if (status === "unknown")
        return out("blocked", { reason: "save_unknown_no_resend", nextStep: "receipt_check" });
      if (status === "conflict") return out("blocked", { reason: "conflict_unresolved" });
      if (inFlight) return out("blocked", { reason: "save_in_flight" });
      if (status === "empty") return out("blocked", { reason: "no_project_open" });
      if (!dirty()) return out("noop", { reason: "not_dirty" });
      const suppliedKey = get(opts, "idempotencyKey");
      seq += 1;
      // A reused idempotency key for a different snapshot would let a
      // server dedupe return the first save's ack for new work: mint
      // a fresh key instead of dispatching the reused one.
      const key =
        str(suppliedKey) && !usedIdempotencyKeys.has(suppliedKey)
          ? suppliedKey
          : `${projectId}:${epoch}:${seq}`;
      usedIdempotencyKeys.add(key);
      inFlight = Object.freeze({
        seq,
        projectId,
        baseRevision,
        snapshot: localSnapshot,
        idempotencyKey: key,
      });
      status = "saving";
      lastError = null;
      return out("dispatch_save", {
        request: Object.freeze({
          projectId,
          baseRevision,
          snapshot: inFlight.snapshot,
          seq,
          idempotencyKey: inFlight.idempotencyKey,
          accountRef,
          epoch,
        }),
      });
    },

    // Settle the in-flight save with a transport ack. Mount wraps
    // the raw response into {kind, status, projectId, baseRevision,
    // revision, seq?, idempotencyKey?, accountRef?, epoch?}.
    settle(ack = {}) {
      if (status === "fenced") return out("ignored", { reason: "fenced_ack_ignored" });
      if (needsReverify) return out("ignored", { reason: "needs_reverify_ack_ignored" });
      if (!inFlight) return out("ignored", { reason: "stale_ack" });
      const kind = get(ack, "kind");
      const http = get(ack, "status");
      if (kind === UNREADABLE || http === UNREADABLE) return markUnknown("ack_unreadable");

      // Definitive auth loss: fence, never resend under this buffer.
      if (kind === "unauthorized" || http === 401 || http === 403) return fence("unauthorized");
      // Unknown outcome class first: 5xx (incl. 503), timeout,
      // network, or an explicit unknown — even if the body claims
      // "saved", a 503 is never Saved.
      if (
        kind === "unknown" ||
        kind === "timeout" ||
        kind === "network" ||
        http === 408 || // timeout: the save may have landed
        http === 429 || // rate-limited: outcome not definitive here
        (int(http) && http >= 500 && http <= 599)
      )
        return markUnknown(int(http) ? `http_${http}` : String(kind));

      const pid = get(ack, "projectId");
      const ackBase = get(ack, "baseRevision");
      const exactTarget = pid === inFlight.projectId && ackBase === inFlight.baseRevision;
      const echoes = echoOk(ack, {
        seq: inFlight.seq,
        idempotencyKey: inFlight.idempotencyKey,
        accountRef,
        epoch,
      });

      if (kind === "conflict" || http === 409) {
        if (!exactTarget || !echoes) return markUnknown("conflict_ack_mismatch");
        const serverRev = get(ack, "serverRevision") ?? get(ack, "revision");
        conflictRevision = int(serverRev) && serverRev > baseRevision ? serverRev : null;
        inFlight = null;
        status = "conflict"; // localSnapshot untouched: preserved
        lastError = "conflict";
        return out("conflict", {
          reason: "conflict",
          conflictRevision,
          localPreserved: true,
          copy: "Review the newer version before saving again.",
        });
      }

      if (kind === "saved" || http === 200 || http === 201) {
        const rev = get(ack, "revision");
        if (!exactTarget || !echoes || !int(rev) || rev <= inFlight.baseRevision)
          return markUnknown("ack_mismatch");
        // Exact ack: only the dispatched snapshot becomes saved.
        baseRevision = rev;
        savedSnapshot = inFlight.snapshot;
        inFlight = null;
        lastError = null;
        if (dirty()) {
          status = "dirty";
          return out("saved_snapshot", {
            reason: "edit_during_save_still_unsaved",
            revision: rev,
            nextStep: "schedule_autosave",
          });
        }
        status = "clean";
        return out("saved", { revision: rev });
      }

      // Definitive 4xx rejection: not saved, not unknown; local work
      // stays dirty and an explicit retry is allowed after a fix.
      if (int(http) && http >= 400 && http <= 499) {
        // A rejection naming another project/base/echo settles
        // nothing: the dispatched save's outcome stays unknown.
        if (!exactTarget || !echoes) return markUnknown("rejection_ack_mismatch");
        const rejRev = get(ack, "revision");
        if (int(rejRev) && rejRev > inFlight.baseRevision)
          return markUnknown("rejection_ack_mismatch");
        inFlight = null;
        status = dirty() ? "dirty" : "clean";
        lastError = `http_${http}`;
        return out("rejected", { reason: `http_${http}`, localPreserved: true });
      }

      return markUnknown("ack_malformed");
    },

    // Transport threw / timed out with no ack at all.
    settleUnknown(info = {}) {
      if (status === "fenced") return out("ignored", { reason: "fenced" });
      if (!inFlight) return out("ignored", { reason: "nothing_in_flight" });
      const http = get(info, "status");
      return markUnknown(int(http) ? `http_${http}` : "unknown_outcome");
    },

    // Resolve an unknown save via receipt check. Receipt must name
    // exactly the dispatched project+base (echoes must match if
    // present). Anything else leaves "Check save status" standing.
    resolveUnknown(receipt = {}) {
      if (status !== "unknown" || !unknownSave)
        return out("ignored", { reason: "no_unknown_save" });
      const outcome = get(receipt, "outcome");
      const exact =
        get(receipt, "projectId") === unknownSave.projectId &&
        get(receipt, "baseRevision") === unknownSave.baseRevision &&
        echoOk(receipt, {
          seq: unknownSave.seq,
          idempotencyKey: unknownSave.idempotencyKey,
          accountRef,
          epoch,
        });
      if (!exact || (outcome !== "saved" && outcome !== "not_saved"))
        return out("unknown", { reason: "receipt_mismatch", nextStep: "receipt_check" });
      // not_saved naming a saved revision is contradictory: the save
      // may have landed, so retry stays blocked (Check first).
      if (outcome === "not_saved" && get(receipt, "revision") !== undefined)
        return out("unknown", { reason: "receipt_mismatch", nextStep: "receipt_check" });
      if (outcome === "saved") {
        const rev = get(receipt, "revision");
        if (!int(rev) || rev <= unknownSave.baseRevision)
          return out("unknown", { reason: "receipt_bad_revision", nextStep: "receipt_check" });
        baseRevision = rev;
        savedSnapshot = unknownSave.snapshot;
        unknownSave = null;
        lastError = null;
        status = dirty() ? "dirty" : "clean";
        return out(dirty() ? "saved_snapshot" : "saved", {
          revision: rev,
          ...(dirty()
            ? { reason: "edit_during_save_still_unsaved", nextStep: "schedule_autosave" }
            : {}),
        });
      }
      // not_saved: retry becomes allowed, but nothing is resent here.
      unknownSave = null;
      lastError = null;
      status = dirty() ? "dirty" : "clean";
      return out("retry_allowed", { reason: "receipt_not_saved" });
    },

    // Explicit conflict resolution only; no default, no overwrite.
    resolveConflict(choice) {
      if (status !== "conflict") return out("ignored", { reason: "not_conflict" });
      if (choice === "keep_mine") {
        if (conflictRevision === null)
          return out("blocked", { reason: "conflict_revision_unknown", nextStep: "reopen_check" });
        baseRevision = conflictRevision; // rebase for a fresh CAS save
        conflictRevision = null;
        status = dirty() ? "dirty" : "clean";
        return out("schedule_autosave", { reason: "keep_mine", localPreserved: true });
      }
      if (choice === "take_server") {
        if (conflictRevision === null)
          return out("blocked", { reason: "conflict_revision_unknown", nextStep: "reopen_check" });
        reopenPin = Object.freeze({ projectId, revision: conflictRevision, mode: "take_server" });
        // Local stays preserved until the exact pinned payload lands.
        return out("reopen", { pin: reopenPin, localPreserved: true });
      }
      return out("blocked", { reason: "unknown_choice", localPreserved: true });
    },

    // Pin a reopen to an exact revision. Blocked while local work
    // would be clobbered (dirty/unknown/conflict/in-flight).
    beginReopen(pin = {}) {
      if (status === "fenced") return out("blocked", { reason: fenceReason ?? "fenced" });
      if (needsReverify) return out("blocked", { reason: "needs_reverify" });
      const pid = get(pin, "projectId");
      const rev = get(pin, "revision");
      if (!str(pid) || !int(rev)) return out("blocked", { reason: "malformed_pin" });
      if (dirty() || status === "unknown" || status === "conflict" || inFlight)
        return out("blocked", { reason: "local_work_preserved" });
      reopenPin = Object.freeze({ projectId: pid, revision: rev, mode: "open" });
      return out("reopen", { pin: reopenPin });
    },

    // Apply a reopen payload only if it is exactly the pinned
    // project+revision (strict integer, no coercion). Any mismatch
    // rejects whole; current buffer/local work is untouched.
    applyReopen(payload = {}) {
      if (status === "fenced") return out("blocked", { reason: fenceReason ?? "fenced" });
      if (needsReverify) return out("blocked", { reason: "needs_reverify" });
      if (!reopenPin) return out("blocked", { reason: "no_reopen_pin" });
      const pid = get(payload, "projectId");
      const rev = get(payload, "revision");
      const snap = get(payload, "snapshot");
      if (pid !== reopenPin.projectId || rev !== reopenPin.revision || !int(rev))
        return out("reopen_mismatch", {
          reason: "revision_pin_mismatch",
          expected: reopenPin,
          got: Object.freeze({
            projectId: str(pid) ? pid : null,
            revision: int(rev) ? rev : null,
          }),
          localPreserved: true,
        });
      if (!str(snap)) return out("blocked", { reason: "malformed_snapshot", localPreserved: true });
      if (!echoOk(payload, { accountRef, epoch })) return fence("account_switch");
      projectId = pid;
      baseRevision = rev;
      savedSnapshot = snap;
      localSnapshot = snap;
      conflictRevision = null;
      unknownSave = null;
      inFlight = null;
      reopenPin = null;
      lastError = null;
      status = "clean";
      return out("opened", { projectId, revision: rev });
    },

    // Account switch detected elsewhere (storage/BroadcastChannel
    // hint re-verified by mount, sign-out, identity rotation).
    // Same account+epoch is a no-op; anything else fences.
    fenceAccount(identity) {
      if (status === "fenced") return out("fenced", { reason: fenceReason });
      if (identity && typeof identity === "object") {
        const ref = get(identity, "accountRef");
        const ep = get(identity, "epoch");
        if (ref === accountRef && ep === epoch && get(identity, "status") === "active")
          return out("none", { reason: "same_account" });
        return fence(str(ref) && ref !== accountRef ? "account_switch" : "identity_ended");
      }
      return fence("identity_ended");
    },

    // BFCache / native Back-Forward: a persisted restore must
    // re-verify before anything is trusted or dispatched again.
    onPageShow(event = {}) {
      if (get(event, "persisted") !== true) return out("none", { reason: "not_bfcache" });
      if (status === "fenced") return out("fenced", { reason: fenceReason });
      if (inFlight) {
        unknownSave = inFlight; // outcome unknowable across restore
        inFlight = null;
        status = "unknown";
        lastError = "bfcache_during_save";
      }
      needsReverify = true;
      return out("reverify", { reason: "bfcache_restore", nextStep: "identity_check" });
    },

    // Complete the BFCache re-verify. Exact same account+epoch and
    // strict-verified restores trust (unknown stays unknown);
    // anything else fences as an account switch / ended identity.
    reverify(identity) {
      if (!needsReverify) return out("none", { reason: "no_reverify_pending" });
      const ref = get(identity, "accountRef");
      const ep = get(identity, "epoch");
      if (ref !== accountRef || ep !== epoch)
        return fence(str(ref) && ref !== accountRef ? "account_switch" : "identity_ended");
      if (!isStrictlyVerified(identity)) return fence("not_verified");
      needsReverify = false;
      return out("reverified", {
        reason: status === "unknown" ? "save_still_unknown" : "identity_confirmed",
        ...(status === "unknown" ? { nextStep: "receipt_check" } : {}),
      });
    },
  };
}
