// #204/#60 mounted Studio: closed-handle fencing (local prep, 2026-12-20).
// Dot exact 3ca69749 review: fence updates by the closed handle/epoch
// before rendering; a close returns session_changed but is NOT account-wide
// sign-out and must not clear newer or dirty editor state. A potentially
// submitted Save retains its original receipt for read-only reconciliation,
// never replay. Pure logic: no network, storage, or DOM.

const str = (v) => typeof v === "string" && v.length > 0;
const int = (v) => Number.isSafeInteger(v) && v >= 0;

// Snapshot-once: throwing getters / revoked proxies read as malformed.
function snap(raw, fields) {
  if (!raw || typeof raw !== "object") return null;
  const out = {};
  try {
    for (const f of fields) out[f] = raw[f];
  } catch {
    return null;
  }
  return out;
}

// State: { handles: { [handleId]: { accountRef, epoch, closed } },
//          editor: { handleId, epoch, dirty, revision } | null,
//          receipts: { [handleId]: receiptRef } }
export function initialFence() {
  return Object.freeze({ handles: Object.freeze({}), editor: null, receipts: Object.freeze({}) });
}

export function registerHandle(rawState, rawHandle) {
  const h = snap(rawHandle, ["handleId", "accountRef", "epoch"]);
  if (!rawState || !h || !str(h.handleId) || !str(h.accountRef) || !int(h.epoch))
    return { state: rawState, accepted: false, reason: "malformed" };
  if (rawState.handles[h.handleId])
    return { state: rawState, accepted: false, reason: "duplicate_handle" };
  const handles = Object.freeze({
    ...rawState.handles,
    [h.handleId]: Object.freeze({ accountRef: h.accountRef, epoch: h.epoch, closed: false }),
  });
  return { state: Object.freeze({ ...rawState, handles }), accepted: true };
}

// Editor state is owned by exactly one handle+epoch. Only that live handle
// may replace it; a newer handle takes over only via explicit openEditor
// after the previous editor is clean or explicitly discarded by the user.
export function openEditor(rawState, rawOpen) {
  const o = snap(rawOpen, ["handleId", "epoch", "revision", "discardDirty"]);
  if (!rawState || !o || !str(o.handleId) || !int(o.epoch) || !int(o.revision))
    return { state: rawState, accepted: false, reason: "malformed" };
  const handle = rawState.handles[o.handleId];
  if (!handle || handle.closed)
    return { state: rawState, accepted: false, reason: "session_changed" };
  if (handle.epoch !== o.epoch) return { state: rawState, accepted: false, reason: "stale_epoch" };
  const cur = rawState.editor;
  if (cur && cur.dirty && cur.handleId !== o.handleId && o.discardDirty !== true)
    return { state: rawState, accepted: false, reason: "dirty_editor_preserved" };
  const editor = Object.freeze({
    handleId: o.handleId,
    epoch: o.epoch,
    dirty: false,
    revision: o.revision,
  });
  return { state: Object.freeze({ ...rawState, editor }), accepted: true };
}

export function markDirty(rawState, rawMark) {
  const m = snap(rawMark, ["handleId", "epoch"]);
  if (!rawState || !m || !str(m.handleId) || !int(m.epoch))
    return { state: rawState, accepted: false, reason: "malformed" };
  const handle = rawState.handles[m.handleId];
  if (!handle || handle.closed)
    return { state: rawState, accepted: false, reason: "session_changed" };
  const cur = rawState.editor;
  if (!cur || cur.handleId !== m.handleId || cur.epoch !== m.epoch)
    return { state: rawState, accepted: false, reason: "not_editor_owner" };
  return {
    state: Object.freeze({ ...rawState, editor: Object.freeze({ ...cur, dirty: true }) }),
    accepted: true,
  };
}

// Closing one captured client: session_changed for that handle only.
// Sibling handles (same or other account) stay live; the editor — dirty or
// newer — is preserved untouched. An in-flight possibly-submitted Save
// keeps its receipt for read-only reconciliation; replay is never offered.
export function closeHandle(rawState, rawClose) {
  const c = snap(rawClose, ["handleId", "pendingReceiptRef"]);
  if (!rawState || !c || !str(c.handleId))
    return { state: rawState, accepted: false, reason: "malformed", signOut: false, replay: false };
  const handle = rawState.handles[c.handleId];
  if (!handle)
    return {
      state: rawState,
      accepted: false,
      reason: "unknown_handle",
      signOut: false,
      replay: false,
    };
  if (handle.closed)
    return {
      state: rawState,
      accepted: false,
      reason: "already_closed",
      signOut: false,
      replay: false,
    };
  const handles = Object.freeze({
    ...rawState.handles,
    [c.handleId]: Object.freeze({ ...handle, closed: true }),
  });
  const receipts = str(c.pendingReceiptRef)
    ? Object.freeze({ ...rawState.receipts, [c.handleId]: c.pendingReceiptRef })
    : rawState.receipts;
  return {
    state: Object.freeze({ ...rawState, handles, receipts }),
    accepted: true,
    reason: "session_changed",
    signOut: false, // never account-wide
    replay: false,
    reconcileReceipt: str(c.pendingReceiptRef) ? c.pendingReceiptRef : null,
    editorPreserved: rawState.editor,
  };
}

// Gate every render/update from a transport result through here first.
export function mayRender(rawState, rawUpdate) {
  const u = snap(rawUpdate, ["handleId", "epoch"]);
  if (!rawState || !u || !str(u.handleId) || !int(u.epoch))
    return { allowed: false, reason: "malformed", clearEditor: false, signOut: false };
  const handle = rawState.handles[u.handleId];
  if (!handle || handle.closed)
    return { allowed: false, reason: "session_changed", clearEditor: false, signOut: false };
  if (handle.epoch !== u.epoch)
    return { allowed: false, reason: "stale_epoch", clearEditor: false, signOut: false };
  return { allowed: true, clearEditor: false, signOut: false };
}
