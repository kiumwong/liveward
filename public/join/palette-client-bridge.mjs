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
export function createPaletteClientBridge({ adapter } = {}) {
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
      const result = await adapter.open(projectId, { paint: false });
      // #69: colours of a section-based site are the renderer's, not the page's.
      if (result?.action === "accept" && result.project?.structured === true)
        return { status: "unsupported_revision" };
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
      // surface that as conflict, never dispatch around it.
      const result = await adapter.save(projectId, html, { baseRevisionId, draftVersion });
      if (result?.reason === "stale_head" || result?.reason === "wrong_editor")
        return { status: "conflict" };
      return receiptStatus(result);
    },
    async check(projectId) {
      return receiptStatus(await adapter.check(projectId));
    },
  });
}
