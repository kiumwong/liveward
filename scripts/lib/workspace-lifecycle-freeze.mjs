// Local-only operator rehearsal. External isolation, drain and exclusive
// control of both databases are prerequisites, not effects of these flags.
// There is intentionally no corresponding unfreeze or readiness operation.
import { sourceIdValid } from "../../src/auth/closure-source-identity.mjs";

const ledgerScope = `source_id=?1 AND singleton=1 AND EXISTS(
  SELECT 1 FROM workspace_erasure_authority a
  WHERE a.singleton=1 AND a.source_id=?1 AND a.incarnation=?2)`;
const sourceScope = `id=?1 AND singleton=1 AND EXISTS(
  SELECT 1 FROM workspace_erasure_authority a
  WHERE a.singleton=1 AND a.source_id=?1 AND a.incarnation=?2)`;

export async function freezeWorkspaceLifecycle(source, ledger, plan) {
  const { mode, sourceId, incarnation, isolated, exclusiveOperator } = plan ?? {};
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
    return { status: "refused" };
  const args = [sourceId, incarnation];
  const getSource = () =>
    source
      .prepare(`SELECT restore_ready FROM deployment_identity WHERE ${sourceScope}`)
      .bind(...args)
      .first();
  const getLedger = () =>
    ledger
      .prepare(`SELECT frozen FROM workspace_lifecycle_control WHERE ${ledgerScope}`)
      .bind(...args)
      .first();
  try {
    const prior = await getLedger();
    if (!prior || (prior.frozen !== 0 && prior.frozen !== 1)) return { status: "refused" };
  } catch {
    return { status: "refused" };
  }
  // The source statement is the same authoritative gate checked inside
  // ready-source erasure. Cut new destructive work there before freezing the
  // ledger. A lost source acknowledgement is not sufficient on its own.
  try {
    await source
      .prepare(`UPDATE deployment_identity SET restore_ready=0 WHERE ${sourceScope}`)
      .bind(...args)
      .run();
  } catch {
    // Verify the actual marker instead of assuming either commit or rollback.
  }
  try {
    if ((await getSource())?.restore_ready !== 0) return { status: "source_unconfirmed" };
  } catch {
    return { status: "source_unconfirmed" };
  }
  try {
    await ledger
      .prepare(`UPDATE workspace_lifecycle_control SET frozen=1 WHERE ${ledgerScope}`)
      .bind(...args)
      .run();
  } catch {
    // Never undo the source fence because of an independent outage.
  }
  try {
    if ((await getLedger())?.frozen !== 1) return { status: "source_frozen_ledger_unconfirmed" };
    if ((await getSource())?.restore_ready !== 0) return { status: "source_unconfirmed" };
    return { status: "frozen" };
  } catch {
    return { status: "both_unconfirmed" };
  }
}
