// Independent assessment of a staged historical cut. This operator can
// report coverage but cannot promote a receipt, erase anything or reopen.
import { sourceIdValid } from "../../src/auth/closure-source-identity.mjs";
import { digestLegacyReceiptCut } from "./workspace-legacy-cut.mjs";

const maxReceipts = 25;
const held = (reason) => ({ status: "frozen", provenanceComplete: false, reason });
const time = (value) => Number.isSafeInteger(value) && value > 0;

// This namespace belongs on a distinct, independently controlled local
// evidence database, never either ledger. Records are custodian assertions;
// this helper verifies matching provenance, not the custodian's authority.
export const legacyProvenanceEvidenceSchema = [
  `CREATE TABLE workspace_history_proof_control (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
    source_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    artifact_ref TEXT NOT NULL,
    cut_digest TEXT NOT NULL,
    receipt_count INTEGER NOT NULL CHECK(receipt_count BETWEEN 1 AND 25),
    role TEXT NOT NULL CHECK(role='workspace_history_custody'),
    frozen INTEGER NOT NULL CHECK(frozen IN (0,1))
  ) STRICT`,
  `CREATE TABLE workspace_history_owner_proofs (
    run_id TEXT NOT NULL,
    account_id TEXT NOT NULL,
    closed_at INTEGER NOT NULL,
    erased_at INTEGER CHECK(erased_at IS NULL OR erased_at>=closed_at),
    scope TEXT NOT NULL CHECK(scope IN ('closure_only','legacy_only_verified','workspace_absence_verified')),
    verified_through INTEGER NOT NULL,
    reviewed_schema INTEGER NOT NULL CHECK(reviewed_schema IN (0,1)),
    owner_absence INTEGER NOT NULL CHECK(owner_absence IN (0,1)),
    accounting_verified INTEGER NOT NULL CHECK(accounting_verified IN (0,1)),
    PRIMARY KEY(run_id,account_id)
  ) STRICT`,
];

export async function assessStagedLegacyProvenance(candidate, custody, plan) {
  try {
    const {
      mode,
      sourceId,
      runId,
      artifactRef,
      cutDigest,
      expectedCount,
      isolated,
      exclusiveOperator,
    } = plan ?? {};
    if (
      mode !== "test" ||
      isolated !== true ||
      exclusiveOperator !== true ||
      !candidate ||
      !custody ||
      candidate === custody ||
      !sourceIdValid(sourceId) ||
      !sourceIdValid(runId) ||
      !sourceIdValid(artifactRef) ||
      typeof cutDigest !== "string" ||
      !/^[a-f0-9]{64}$/.test(cutDigest) ||
      !Number.isInteger(expectedCount) ||
      expectedCount < 1 ||
      expectedCount > maxReceipts
    )
      return held("input");
    async function staged() {
      const [control, rows] = await candidate.batch([
        candidate
          .prepare(
            `SELECT 1 AS matched FROM workspace_lifecycle_control c
          JOIN workspace_legacy_import_pin p ON p.singleton=1 AND p.source_id=c.source_id
          WHERE c.singleton=1 AND c.role='workspace_receipt_ledger' AND c.frozen=1
            AND c.source_id=?1 AND p.run_id=?2 AND p.cut_digest=?3 AND p.receipt_count=?4`,
          )
          .bind(sourceId, runId, cutDigest, expectedCount),
        candidate
          .prepare(
            "SELECT account_id,closed_at,erased_at FROM workspace_legacy_staged_receipts WHERE run_id=?1 ORDER BY account_id LIMIT ?2",
          )
          .bind(runId, maxReceipts + 1),
      ]);
      if (
        control?.success !== true ||
        control.results?.[0]?.matched !== 1 ||
        rows?.success !== true ||
        rows.results?.length !== expectedCount ||
        digestLegacyReceiptCut(rows.results) !== cutDigest
      )
        return null;
      return rows.results;
    }
    async function proofs() {
      const [control, rows] = await custody.batch([
        custody
          .prepare(
            `SELECT 1 AS matched FROM workspace_history_proof_control
          WHERE singleton=1 AND role='workspace_history_custody' AND frozen=1
            AND source_id=?1 AND run_id=?2 AND artifact_ref=?3 AND cut_digest=?4 AND receipt_count=?5`,
          )
          .bind(sourceId, runId, artifactRef, cutDigest, expectedCount),
        custody
          .prepare(
            `SELECT account_id,closed_at,erased_at,scope,verified_through,
          reviewed_schema,owner_absence,accounting_verified FROM workspace_history_owner_proofs
          WHERE run_id=?1 AND verified_through<=unixepoch() AND closed_at<=unixepoch()
            AND (erased_at IS NULL OR erased_at<=unixepoch())
          ORDER BY account_id LIMIT ?2`,
          )
          .bind(runId, maxReceipts + 1),
      ]);
      if (
        control?.success !== true ||
        control.results?.[0]?.matched !== 1 ||
        rows?.success !== true ||
        rows.results?.length !== expectedCount
      )
        return null;
      return rows.results;
    }

    const before = await staged(),
      proof = await proofs();
    if (!before) return held("staged_cut");
    if (!proof) return held("custody_cut");
    let closedOnly = 0,
      legacyScoped = 0,
      workspaceScoped = 0;
    for (let i = 0; i < before.length; i++) {
      const row = before[i],
        p = proof[i];
      if (
        row.account_id !== p.account_id ||
        row.closed_at !== p.closed_at ||
        row.erased_at !== p.erased_at ||
        !time(p.verified_through) ||
        p.reviewed_schema !== 1
      )
        return held("receipt_proof");
      if (row.erased_at === null) {
        if (p.scope !== "closure_only" || p.verified_through < row.closed_at)
          return held("closure_proof");
        closedOnly++;
        continue;
      }
      if (p.verified_through < row.erased_at) return held("historical_scope");
      if (p.scope === "legacy_only_verified") legacyScoped++;
      else if (
        p.scope === "workspace_absence_verified" &&
        p.owner_absence === 1 &&
        p.accounting_verified === 1
      )
        workspaceScoped++;
      else return held("historical_scope");
    }
    const finalStage = await staged(),
      finalProof = await proofs();
    if (!finalStage || !finalProof || JSON.stringify(proof) !== JSON.stringify(finalProof))
      return held("cut_changed");
    return {
      status: "frozen",
      provenanceComplete: true,
      closedOnly,
      legacyScoped,
      workspaceScoped,
    };
  } catch {
    return held("unavailable");
  }
}
