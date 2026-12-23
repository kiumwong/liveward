// Unmounted, default-off maintenance runner. Separate invocations only.
// Never emit account identifiers or cursor values to logs or public responses.
import { closureLifecycleEnabled, createClosureRestoreLedger } from "./closure-restore-ledger.mjs";
import { reconcilePendingReceipts } from "./closure-restore-reconcile.mjs";
import {
  dependencyFence,
  eraseClosedPublicAccounts,
  readErasureBacklog,
} from "./public-account-closure.mjs";
import { sourceIdValid } from "./closure-source-identity.mjs";

export const maintenanceQueryBudget = Object.freeze({
  erase: 35,
  reconcile: 29,
});

export async function runClosureMaintenance(env, operation) {
  if (env.ACCOUNT_LIFECYCLE_MAINTENANCE_ENABLED !== "true") return { status: "disabled" };
  if (operation !== "erase" && operation !== "reconcile") return { status: "invalid_operation" };
  const { DB: source, CLOSURE_LEDGER: ledger, CLOSURE_SOURCE_ID: expectedSourceId } = env;
  if (!source || !ledger || source === ledger || !sourceIdValid(expectedSourceId))
    return { status: "invalid_configuration" };
  try {
    if (!(await closureLifecycleEnabled(ledger, expectedSourceId))) return { status: "frozen" };
    // Legacy receipt maintenance is not authoritative after Workspace or any
    // new owner-linked schema appears. In particular, no legacy receipt
    // reconciliation or pruning may proceed on that source.
    const ready = await source
      .prepare(
        `SELECT 1 AS ready FROM deployment_identity WHERE singleton=1 AND id=?1 AND restore_ready=1 ${dependencyFence}`,
      )
      .bind(expectedSourceId)
      .first();
    if (ready?.ready !== 1) return { status: "source_unavailable" };
    const adapter = createClosureRestoreLedger({ source, ledger, expectedSourceId });
    if (operation === "erase") {
      const ok = await eraseClosedPublicAccounts(source, adapter);
      const backlog = await readErasureBacklog(source);
      if (!backlog) return { status: "unavailable" };
      return {
        status: ok && backlog.due === 0 ? "completed" : "incomplete",
        ...backlog,
      };
    }

    // A provisioned singleton is mandatory. CAS prevents stale overlapping
    // invocations from overwriting a more recent sweep checkpoint.
    const checkpoint = await ledger
      .prepare(
        "SELECT cursor,revision,sweep_failed FROM closure_reconcile_cursor WHERE singleton=1",
      )
      .first();
    if (
      !checkpoint ||
      (checkpoint.cursor !== "" && !sourceIdValid(checkpoint.cursor)) ||
      !Number.isSafeInteger(checkpoint.revision) ||
      checkpoint.revision < 0 ||
      ![0, 1].includes(checkpoint.sweep_failed)
    )
      return { status: "invalid_checkpoint" };
    const result = await reconcilePendingReceipts({
      source,
      ledger,
      expectedSourceId,
      after: checkpoint.cursor,
      limit: 10,
    });
    if (!result) return { status: "unavailable" };
    const sweepFailed = checkpoint.sweep_failed === 1 || result.unavailable > 0;
    const saved = await ledger
      .prepare(
        `UPDATE closure_reconcile_cursor SET cursor=?1,revision=revision+1,sweep_failed=?4
        WHERE singleton=1 AND revision=?2 AND EXISTS (
          SELECT 1 FROM closure_lifecycle_control WHERE singleton=1
          AND source_id=?3 AND frozen=0) RETURNING revision`,
      )
      .bind(
        result.next ?? "",
        checkpoint.revision,
        expectedSourceId,
        result.next && sweepFailed ? 1 : 0,
      )
      .all();
    if (saved?.success !== true || saved.results?.length !== 1) return { status: "unavailable" };
    // Prune only after an entire error-free sweep and confirmed source readiness.
    // A completed sweep can still have pending receipts; these never age out.
    let pruned = true;
    if (result.next === null && !sweepFailed) {
      const ready = await source
        .prepare(
          `SELECT 1 AS ready FROM deployment_identity WHERE singleton=1 AND id=?1 AND restore_ready=1 ${dependencyFence}`,
        )
        .bind(expectedSourceId)
        .first();
      pruned = ready?.ready === 1 && (await adapter.prune());
    }
    return {
      status: !sweepFailed && pruned ? "completed" : "incomplete",
      completed: result.completed,
      pending: result.pending,
      unavailable: result.unavailable,
      sweepComplete: result.next === null,
    };
  } catch {
    return { status: "unavailable" };
  }
}
