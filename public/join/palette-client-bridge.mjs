// #68 palette — canonical-adapter client bridge (Kevin, 2026-12-29).
//
// palette-studio.mjs is bound to the studio-save-client shapes
// (reopen/save/check returning {status,...}). In the joined Studio the
// one bound save client lives behind canonical-adapter's lease; a
// second client would split the operation journal and break
// outcome-unknown Check semantics. This bridge therefore maps the
// SAME adapter's open/save/check results onto the palette shapes —
// no new route, operationId, or journal. Adapter latches
// (unknown/conflict/write-base/selected project) stay authoritative:
// reopen goes through adapter.open(paint:false), which is also what
// establishes the write base palette Apply CASes against, and
// structured (section-contract) revisions surface as
// unsupported_revision so the panel gates honestly with zero saves.
export function createPaletteClientBridge({
  adapter,
  // Bounded wait for a transient adapter lock (see reopen). Injectable
  // so tests never sleep; production defaults cover a rolling-draft
  // read settling after the first Save.
  reopenWaitMs = 100,
  reopenAttempts = 30,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  // Live owner/head identity for the open project, captured before
  // the first reopen attempt and re-read before every retry; any
  // move (project switch, account exit, head advance) cancels the
  // retry. Returns a comparable string or null when unverified.
  currentIdentity = null,
  // Mount-owned exact Apply intent and its read-only Check. In the
  // joined Studio these are required for Apply: the bound client's
  // transfer authorization only accepts candidate bytes the mount
  // declared, so a direct adapter save is refused local_only.
  saveCandidate = null,
  checkCandidate = null,
  // Durable-journal pending probe for reload recovery; mount-owned
  // and owner/head fenced in the joined Studio.
  pendingCandidate = null,
} = {}) {
  if (
    !adapter ||
    typeof adapter.open !== "function" ||
    typeof adapter.save !== "function" ||
    typeof adapter.check !== "function"
  )
    throw new TypeError("palette-client-bridge: pass the canonical adapter");

  const receiptStatus = (result) => {
    if (!result || typeof result !== "object") return { status: "outcome_unconfirmed" };
    if (result.kind === "saved")
      return {
        status: "confirmed",
        revisionId: result.revisionId,
        draftVersion: result.draftVersion,
      };
    if (result.kind === "newer_revision")
      return {
        status: "newer_revision",
        revisionId: result.revisionId,
        draftVersion: result.draftVersion,
      };
    if (result.kind === "conflict" || result.reason === "reopen_first")
      return { status: "conflict" };
    if (result.kind === "no_pending_operation") return { status: "no_pending_operation" };
    if (result.unknown === true || result.kind === "still_unknown")
      return { status: "outcome_unconfirmed" };
    if (result.reason === "save_in_flight") return { status: "busy" };
    if (result.reason === "unknown_receipt_pending") return { status: "outcome_unconfirmed" };
    // capacity/disabled/storage_unavailable/local_only/session_*/
    // not_saved/invalid/... pass through under their own names; the
    // palette module maps each to honest copy and never retries.
    return { status: typeof result.reason === "string" ? result.reason : "failed" };
  };

  return Object.freeze({
    async reopen(projectId) {
      // Dot native QA HOLD on #347 (2027-01-01): the first Save starts
      // the rolling working-draft bind, whose read holds the adapter
      // lock, and canonical-saved fires before that read settles. The
      // palette mount then hit save_in_flight and rendered a generic
      // load failure with blank controls, so the reopen waits out the
      // transient lock, bounded and fail-closed.
      // Second HOLD: that wait is NOT side-effect free on its own. If
      // the user moves from project A to B while the retry sleeps, an
      // unfenced retry reselects A in the shared adapter and B's next
      // save is refused wrong_editor. Capture the adapter selection
      // token and the live owner/head identity before the first
      // attempt and fence every retry to both; any move cancels the
      // retry without invoking adapter.open again. Without a token
      // there is no retry at all.
      const token =
        typeof adapter.selectionToken === "function" ? adapter.selectionToken(projectId) : null;
      const identity = typeof currentIdentity === "function" ? currentIdentity(projectId) : null;
      const identityRequired = typeof currentIdentity === "function";
      let result = await adapter.open(projectId, { paint: false });
      for (
        let attempt = 0;
        result?.reason === "save_in_flight" && attempt < reopenAttempts;
        attempt++
      ) {
        if (!token || (identityRequired && !identity)) break;
        await sleep(reopenWaitMs);
        if (identityRequired && currentIdentity(projectId) !== identity)
          return { status: "stale_selection" };
        result = await adapter.open(projectId, { paint: false, selectionToken: token });
        if (result?.reason === "stale_selection") return { status: "stale_selection" };
      }
      if (result?.action === "accept" && result.reason === "ok" && result.project)
        return {
          status: "ok",
          project: {
            id: projectId,
            revisionId: result.project.revisionId,
            draftVersion: result.project.draftVersion,
            revision: { documentContractVersion: 1, html: result.project.html },
          },
        };
      if (result?.action === "accept" && result.reason === "empty") return { status: "empty" };
      if (result?.reason === "unsupported_revision") return { status: "unsupported_revision" };
      if (result?.reason === "signed_out") return { status: "session_ended" };
      return { status: typeof result?.reason === "string" ? result.reason : "failed" };
    },
    async save({ projectId, baseRevisionId, draftVersion, html } = {}) {
      // Adapter save CASes on its own write base (established by the
      // reopen above) and refuses a mismatched ctx head as stale —
      // surface that as conflict, never dispatch around it. In the
      // joined Studio the mount-owned intent declares the exact
      // candidate bytes first (see saveCandidate above).
      const result =
        typeof saveCandidate === "function"
          ? await saveCandidate({ projectId, baseRevisionId, draftVersion, html })
          : await adapter.save(projectId, html, { baseRevisionId, draftVersion });
      if (
        [
          "stale_head",
          "wrong_editor",
          "stale_or_mismatched_receipt",
          "unsaved_whole_draft_edits",
          "reopen_first",
        ].includes(result?.reason)
      )
        return { status: "conflict" };
      if (["no_verified_head", "owner_mismatch", "identity_changed"].includes(result?.reason))
        return { status: "session_ended" };
      if (result?.reason === "save_in_flight") return { status: "busy" };
      if (result?.reason === "unknown_receipt_pending") return { status: "outcome_unconfirmed" };
      return receiptStatus(result);
    },
    async check(projectId) {
      return receiptStatus(
        typeof checkCandidate === "function"
          ? await checkCandidate(projectId)
          : await adapter.check(projectId),
      );
    },
    async pending(projectId) {
      if (typeof pendingCandidate === "function") {
        const result = await pendingCandidate(projectId);
        return { pending: result?.pending === true };
      }
      if (typeof adapter.pendingOperation === "function") {
        const result = await adapter.pendingOperation(projectId);
        return { pending: result?.pending === true };
      }
      return { pending: false };
    },
  });
}
