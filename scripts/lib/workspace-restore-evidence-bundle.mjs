// Read-only local operator evidence. A complete packet is NOT permission
// to reconnect a restored database, loosen freeze, or deploy anything.
import { sourceIdValid } from "../../src/auth/closure-source-identity.mjs";
import { verifyRevisionEvidence } from "../../src/workspace/restore-evidence.mjs";
import {
  checkWorkspaceAccounting,
  checkWorkspacePointers,
} from "../../src/workspace/accounting-reconcile.mjs";
import { verifyFrozenWorkspaceSweep } from "./workspace-restore-candidate.mjs";

const maxOwners = 8;
const maxProjects = 40;
const maxRevisions = 64;
const maxBytes = 8 * 1024 * 1024;
const held = (reason) => ({ status: "frozen", packetComplete: false, reason });
const digest = /^[a-f0-9]{64}$/;
const count = (n, max) => Number.isSafeInteger(n) && n >= 0 && n <= max;

// expectedOwners is a separate retained, complete owner inventory captured
// from the appropriate pre-restore state (surviving and close-only owners).
// The target never supplies expected bytes, pointers or allowed owner IDs.
// All reads assume external exclusive control and a frozen disposable target.
export async function verifyWorkspaceRestoreEvidenceBundle(source, ledger, options) {
  try {
    const { sweep, expectedOwners } = options ?? {};
    if (
      sweep?.mode !== "test" ||
      !Array.isArray(expectedOwners) ||
      expectedOwners.length > maxOwners
    )
      return held("input");
    let cursor = "",
      projectTotal = 0,
      revisionTotal = 0;
    for (const row of expectedOwners) {
      const e = row?.evidence;
      if (
        !sourceIdValid(row?.owner) ||
        row.owner <= cursor ||
        e?.status !== "captured" ||
        e.version !== 2 ||
        !count(e.projectCount, maxProjects) ||
        e.projectCount < 1 ||
        !count(e.count, maxRevisions) ||
        typeof e.digest !== "string" ||
        !digest.test(e.digest)
      )
        return held("expected_inventory");
      cursor = row.owner;
      projectTotal += e.projectCount;
      revisionTotal += e.count;
    }
    if (projectTotal > maxProjects || revisionTotal > maxRevisions) return held("scope_bound");
    const baseline = await verifyFrozenWorkspaceSweep(source, ledger, sweep);
    if (baseline.covered !== true) return held("receipt_coverage");
    const snapshot = () =>
      source.batch([
        source
          .prepare("SELECT owner FROM workspace_projects GROUP BY owner ORDER BY owner LIMIT ?")
          .bind(maxOwners + 1),
        source
          .prepare("SELECT COUNT(*) AS projects FROM (SELECT 1 FROM workspace_projects LIMIT ?)")
          .bind(maxProjects + 1),
        source
          .prepare(
            `SELECT COUNT(*) AS revisions, COALESCE(sum(bytes),0) AS bytes
        FROM (SELECT length(CAST(content AS BLOB)) AS bytes FROM workspace_revisions LIMIT ?)`,
          )
          .bind(maxRevisions + 1),
      ]);
    const checkSnapshot = async () => {
      const [owners, projects, revs] = await snapshot();
      return (
        [owners, projects, revs].every((r) => r?.success === true) &&
        owners.results?.length === expectedOwners.length &&
        expectedOwners.every((row, i) => row.owner === owners.results[i].owner) &&
        projects.results?.[0]?.projects === projectTotal &&
        revs.results?.[0]?.revisions === revisionTotal &&
        count(revs.results?.[0]?.bytes, maxBytes)
      );
    };
    if (!(await checkSnapshot())) return held("workspace_inventory");
    for (const row of expectedOwners) {
      if (
        (
          await verifyRevisionEvidence(source, {
            mode: "test",
            owner: row.owner,
            expected: row.evidence,
          })
        ).status !== "consistent"
      )
        return held("workspace_evidence");
    }
    if (
      (await checkWorkspaceAccounting(source, { mode: "test" })).status !== "consistent" ||
      (await checkWorkspacePointers(source, { mode: "test" })).status !== "consistent"
    )
      return held("workspace_consistency");
    const fk = await source.prepare("PRAGMA foreign_key_check").all();
    if (fk?.success !== true || fk.results?.length !== 0) return held("foreign_keys");
    const grants = await source
      .prepare("SELECT 1 AS remains FROM account_operations_cleanup LIMIT 1")
      .first();
    if (grants) return held("cleanup_grant");
    if (
      !(await checkSnapshot()) ||
      (await verifyFrozenWorkspaceSweep(source, ledger, sweep)).covered !== true
    )
      return held("final_fence");
    return {
      status: "frozen",
      packetComplete: true,
      ownersChecked: expectedOwners.length,
      projectsChecked: projectTotal,
      revisionsChecked: revisionTotal,
      receiptsChecked: baseline.receipts,
    };
  } catch {
    return held("unavailable");
  }
}
