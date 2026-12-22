// Read-only local evidence after explicit external traffic isolation and
// source-first freeze. It does not reconcile, cancel, retry or refund any
// operation; a clear result is not a reopen or hosted-drain decision.
import { sourceIdValid } from "../../src/auth/closure-source-identity.mjs";
import { checkPinnedWorkspaceSchema } from "./workspace-schema-review.mjs";

const held = (reason) => ({ status: "frozen", quiescent: false, reason });
export async function verifyWorkspaceDrain(source, ledger, plan) {
  const { mode, sourceId, incarnation, isolated, exclusiveOperator, fixtureSchemaPin } = plan ?? {};
  if (
    mode !== "test" ||
    isolated !== true ||
    exclusiveOperator !== true ||
    !source ||
    !ledger ||
    source === ledger ||
    !sourceIdValid(sourceId) ||
    !sourceIdValid(incarnation)
  )
    return held("input");
  const args = [sourceId, incarnation];
  const frozenLedger = () =>
    ledger
      .prepare(
        `SELECT 1 AS matched
    FROM workspace_lifecycle_control c JOIN workspace_erasure_authority h ON h.source_id=c.source_id
    WHERE c.singleton=1 AND h.singleton=1 AND c.source_id=?1 AND h.incarnation=?2
      AND c.role='workspace_receipt_ledger' AND c.frozen=1`,
      )
      .bind(...args)
      .first();
  try {
    if ((await frozenLedger())?.matched !== 1) return held("ledger_not_frozen");
    if (
      (await checkPinnedWorkspaceSchema(source, fixtureSchemaPin, { mode })).status !==
      "fixture_schema_matches"
    )
      return held("fixture_schema");
    const state = await source
      .prepare(
        `
      SELECT
      EXISTS(SELECT 1 FROM account_operations WHERE state IN ('reserved','dispatched','unknown')) AS generation,
      EXISTS(SELECT 1 FROM workspace_draft_operations WHERE pending_content IS NOT NULL) AS workspace,
      EXISTS(SELECT 1 FROM public_oauth_flows WHERE phase IN (0,1)
        AND expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER)) AS oauth,
      EXISTS(SELECT 1 FROM account_operations_cleanup) AS cleanup,
      EXISTS(SELECT 1 FROM public_account_erasure_write) AS erasure,
      EXISTS(SELECT 1 FROM public_account_closure_write) AS closure
      FROM deployment_identity d JOIN workspace_erasure_authority h ON h.source_id=d.id
      WHERE d.singleton=1 AND h.singleton=1 AND d.id=?1 AND h.incarnation=?2 AND d.restore_ready=0`,
      )
      .bind(...args)
      .first();
    if (!state) return held("source_not_frozen");
    const obligations = ["generation", "workspace", "oauth", "cleanup", "erasure", "closure"];
    if (!obligations.every((key) => state[key] === 0 || state[key] === 1))
      return held("unavailable");
    if ((await frozenLedger())?.matched !== 1) return held("ledger_not_frozen");
    const outstanding = obligations.filter((key) => state[key] === 1);
    return outstanding.length
      ? { status: "frozen", quiescent: false, reason: "outstanding_work", outstanding }
      : { status: "frozen", quiescent: true };
  } catch {
    return held("unavailable");
  }
}
