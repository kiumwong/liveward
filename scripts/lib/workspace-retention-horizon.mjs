// Review-only local operator evidence. Nothing here retires a marker,
// prunes a receipt, freezes serving traffic or activates a hosted policy.
import { sourceIdValid } from "../../src/auth/closure-source-identity.mjs";

export const retentionInventoryCandidateSchema = [
  `CREATE TABLE workspace_retention_inventory (
    inventory_id TEXT PRIMARY KEY,
    source_id TEXT NOT NULL,
    pinned_at INTEGER NOT NULL,
    backup_count INTEGER NOT NULL,
    all_surfaces_verified INTEGER NOT NULL CHECK(all_surfaces_verified IN (0,1)),
    legacy_pruner_excluded INTEGER NOT NULL CHECK(legacy_pruner_excluded IN (0,1))
  ) STRICT`,
  `CREATE TABLE workspace_retention_backups (
    inventory_id TEXT NOT NULL REFERENCES workspace_retention_inventory(inventory_id),
    artifact_id TEXT NOT NULL,
    source_id TEXT NOT NULL,
    oldest_state_at INTEGER,
    unrestorable_after INTEGER,
    state TEXT NOT NULL CHECK(state IN ('restorable','unavailable','unknown')),
    lineage_verified INTEGER NOT NULL CHECK(lineage_verified IN (0,1)),
    retirement_verified INTEGER NOT NULL CHECK(retirement_verified IN (0,1)),
    PRIMARY KEY(inventory_id,artifact_id)
  ) STRICT`,
];
const maxBackups = 64;
const safeTime = (n) => Number.isSafeInteger(n) && n >= 0;
const retain = (reason) => ({ status: "retain", reason });

// The inventory must be held in the independent ledger and populated by a
// trusted custodian from all restore surfaces, including historical source
// lineages, manual/rollback exports, holds and provider recovery windows.
// Deadline values are planning bounds, never proof that bytes were deleted.
export async function reviewWorkspaceReceiptHorizon(ledger, plan) {
  try {
    const {
      mode,
      sourceId,
      inventoryId,
      accountId,
      closedAt,
      erasedAt,
      expectedPinnedAt,
      expectedBackupCount,
      retentionThrough,
      safetySeconds,
      maxInventoryAge,
    } = plan ?? {};
    if (
      mode !== "test" ||
      !ledger ||
      !sourceIdValid(sourceId) ||
      !sourceIdValid(inventoryId) ||
      !sourceIdValid(accountId) ||
      !safeTime(closedAt) ||
      !closedAt ||
      !safeTime(erasedAt) ||
      erasedAt < closedAt ||
      !safeTime(expectedPinnedAt) ||
      !Number.isInteger(expectedBackupCount) ||
      expectedBackupCount < 0 ||
      expectedBackupCount > maxBackups ||
      !safeTime(retentionThrough) ||
      !safeTime(safetySeconds) ||
      safetySeconds < 1 ||
      !safeTime(maxInventoryAge) ||
      maxInventoryAge < 1
    )
      return retain("input");
    // One read snapshot over the immutable-for-review inventory and receipt.
    const [control, receipt, inventory, backups] = await ledger.batch([
      ledger
        .prepare(
          "SELECT unixepoch() AS now FROM workspace_lifecycle_control WHERE singleton=1 AND source_id=?1 AND frozen=1",
        )
        .bind(sourceId),
      ledger
        .prepare("SELECT closed_at,erased_at FROM workspace_closure_receipts WHERE account_id=?1")
        .bind(accountId),
      ledger
        .prepare(
          "SELECT source_id,pinned_at,backup_count,all_surfaces_verified,legacy_pruner_excluded FROM workspace_retention_inventory WHERE inventory_id=?1",
        )
        .bind(inventoryId),
      ledger
        .prepare(
          "SELECT artifact_id,source_id,oldest_state_at,unrestorable_after,state,lineage_verified,retirement_verified FROM workspace_retention_backups WHERE inventory_id=?1 ORDER BY artifact_id LIMIT ?2",
        )
        .bind(inventoryId, maxBackups + 1),
    ]);
    if ([control, receipt, inventory, backups].some((x) => x?.success !== true))
      return retain("unavailable");
    const now = control.results?.[0]?.now,
      row = receipt.results?.[0],
      pin = inventory.results?.[0];
    if (!safeTime(now) || erasedAt > now) return retain("ledger");
    if (row?.closed_at !== closedAt || row.erased_at !== erasedAt) return retain("receipt");
    if (
      pin?.source_id !== sourceId ||
      pin.pinned_at !== expectedPinnedAt ||
      pin.pinned_at < erasedAt ||
      pin.pinned_at > now ||
      now - pin.pinned_at > maxInventoryAge ||
      pin.all_surfaces_verified !== 1 ||
      pin.backup_count !== expectedBackupCount ||
      !Array.isArray(backups.results) ||
      backups.results.length !== expectedBackupCount
    )
      return retain("inventory");
    if (pin.legacy_pruner_excluded !== 1) return retain("legacy_pruner");
    let latest = erasedAt,
      previous = "";
    for (const b of backups.results) {
      if (
        b.source_id !== sourceId ||
        !sourceIdValid(b.artifact_id) ||
        b.artifact_id <= previous ||
        b.lineage_verified !== 1
      )
        return retain("lineage");
      previous = b.artifact_id;
      if (b.state === "unavailable") {
        if (b.retirement_verified !== 1) return retain("retirement_unverified");
        continue;
      }
      if (
        b.state !== "restorable" ||
        b.retirement_verified !== 0 ||
        !safeTime(b.oldest_state_at) ||
        b.oldest_state_at > pin.pinned_at
      )
        return retain("backup_unknown");
      // Use the age of data inside the artifact, not its export time.
      // Include ties: a same-second snapshot can precede that erasure.
      if (b.oldest_state_at > erasedAt) continue;
      if (!safeTime(b.unrestorable_after) || b.unrestorable_after < now)
        return retain("backup_horizon_unknown");
      latest = Math.max(latest, b.unrestorable_after);
    }
    const requiredThrough = latest + safetySeconds;
    if (!safeTime(requiredThrough)) return retain("backup_horizon_unknown");
    if (retentionThrough < requiredThrough)
      return { status: "retain", reason: "policy_too_short", requiredThrough };
    return { status: "policy_review_only", requiredThrough, backupsChecked: expectedBackupCount };
  } catch {
    return retain("unavailable");
  }
}
