// Frozen local import of historical evidence. Staging intentionally does not
// write workspace_closure_receipts. A legacy erased_at is not proof that the
// current Workspace schema has no residual owner data.
import { createHash } from "node:crypto";
import { sourceIdValid } from "../../src/auth/closure-source-identity.mjs";

const bound = 25;
const time = (n) => Number.isSafeInteger(n) && n > 0;
const no = (reason) => ({ status: "held", reason });
function encode(rows) {
  if (!Array.isArray(rows) || rows.length > bound || !rows.length) return null;
  let after = "";
  const normalized = [];
  for (const r of rows) {
    if (
      !sourceIdValid(r?.account_id) ||
      r.account_id <= after ||
      !time(r.closed_at) ||
      !(r.erased_at === null || (time(r.erased_at) && r.erased_at >= r.closed_at))
    )
      return null;
    after = r.account_id;
    normalized.push({ account_id: r.account_id, closed_at: r.closed_at, erased_at: r.erased_at });
  }
  return JSON.stringify(normalized);
}
export function digestLegacyReceiptCut(rows) {
  const encoded = encode(rows);
  return encoded === null
    ? null
    : createHash("sha256")
        .update("workspace-legacy-cut-v1\n" + encoded)
        .digest("hex");
}

export const legacyCutStagingSchema = [
  `CREATE TABLE workspace_legacy_import_pin (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
    source_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    cut_digest TEXT NOT NULL,
    receipt_count INTEGER NOT NULL CHECK(receipt_count BETWEEN 1 AND 25)
  ) STRICT`,
  `CREATE TABLE workspace_legacy_staged_receipts (
    run_id TEXT NOT NULL,
    account_id TEXT NOT NULL,
    closed_at INTEGER NOT NULL,
    erased_at INTEGER CHECK(erased_at IS NULL OR erased_at>=closed_at),
    PRIMARY KEY(run_id,account_id)
  ) STRICT`,
  `CREATE TRIGGER workspace_legacy_staged_no_change BEFORE UPDATE ON workspace_legacy_staged_receipts
    BEGIN SELECT RAISE(ABORT,'staged receipt evidence is immutable'); END`,
  `CREATE TRIGGER workspace_legacy_staged_no_retire BEFORE DELETE ON workspace_legacy_staged_receipts
    BEGIN SELECT RAISE(ABORT,'staged receipt retirement is unavailable'); END`,
  `CREATE TRIGGER workspace_legacy_staged_no_replace BEFORE INSERT ON workspace_legacy_staged_receipts
    WHEN EXISTS (SELECT 1 FROM workspace_legacy_staged_receipts
      WHERE run_id=NEW.run_id AND account_id=NEW.account_id)
    BEGIN SELECT RAISE(ABORT,'staged receipt evidence already exists'); END`,
];

const expected = `SELECT json_extract(value,'$.account_id') AS account_id,
    json_extract(value,'$.closed_at') AS closed_at,json_extract(value,'$.erased_at') AS erased_at
    FROM json_each(?5)`;
const pinned = `EXISTS(SELECT 1 FROM workspace_lifecycle_control c
    JOIN workspace_legacy_import_pin p ON p.singleton=1 AND p.source_id=c.source_id
    WHERE c.singleton=1 AND c.role='workspace_receipt_ledger' AND c.frozen=1
      AND c.source_id=?1 AND p.run_id=?2 AND p.cut_digest=?3 AND p.receipt_count=?4)`;
const staged = `SELECT account_id,closed_at,erased_at FROM workspace_legacy_staged_receipts
  WHERE run_id=?2`;
const matches = `
  NOT EXISTS (SELECT * FROM expected EXCEPT SELECT * FROM staged)
  AND NOT EXISTS (SELECT * FROM staged EXCEPT SELECT * FROM expected)`;
const stageSql = `
  WITH expected AS (${expected}), staged AS (${staged})
  INSERT INTO workspace_legacy_staged_receipts(run_id,account_id,closed_at,erased_at)
  SELECT ?2,e.account_id,e.closed_at,e.erased_at FROM expected e
  WHERE ${pinned}
  AND NOT EXISTS(SELECT * FROM staged EXCEPT SELECT * FROM expected)
  AND NOT EXISTS(SELECT 1 FROM workspace_closure_receipts b
    JOIN expected p ON p.account_id=b.account_id)
  AND NOT EXISTS(SELECT 1 FROM staged s WHERE s.account_id=e.account_id)`;
const verifySql = `
  WITH expected AS (${expected}), staged AS (${staged})
  SELECT 1 AS matched WHERE ${pinned} AND ${matches}
    AND NOT EXISTS(SELECT 1 FROM workspace_closure_receipts b
      JOIN expected p ON p.account_id=b.account_id)`;

// The independently approved cut must include the full bounded legacy
// inventory, captured under external isolation. The digest binds the exact
// historical timestamps, not a caller's computed guess from candidate rows.
export async function stageLegacyReceiptCut(legacy, candidate, plan) {
  try {
    const { mode, sourceId, runId, cutDigest, expectedCount, isolated, exclusiveOperator } =
      plan ?? {};
    if (
      mode !== "test" ||
      isolated !== true ||
      exclusiveOperator !== true ||
      !legacy ||
      !candidate ||
      legacy === candidate ||
      !sourceIdValid(sourceId) ||
      !sourceIdValid(runId) ||
      typeof cutDigest !== "string" ||
      !/^[a-f0-9]{64}$/.test(cutDigest) ||
      !Number.isInteger(expectedCount) ||
      expectedCount < 1 ||
      expectedCount > bound
    )
      return no("input");
    const readLegacy = async () => {
      const [control, history] = await legacy.batch([
        legacy
          .prepare(
            "SELECT 1 AS matched FROM closure_lifecycle_control WHERE singleton=1 AND source_id=?1 AND frozen=1",
          )
          .bind(sourceId),
        legacy
          .prepare(
            "SELECT account_id,closed_at,erased_at FROM closure_restore_ledger ORDER BY account_id LIMIT ?1",
          )
          .bind(bound + 1),
      ]);
      if (
        control?.success !== true ||
        control.results?.[0]?.matched !== 1 ||
        history?.success !== true ||
        history.results?.length !== expectedCount ||
        digestLegacyReceiptCut(history.results) !== cutDigest
      )
        return null;
      return history.results;
    };
    const rows = await readLegacy();
    if (!rows) return no("legacy_cut");
    const args = [sourceId, runId, cutDigest, expectedCount, encode(rows)];
    try {
      await candidate
        .prepare(stageSql)
        .bind(...args)
        .run();
    } catch {
      // Unknown acknowledgment is resolved only through exact readback.
    }
    const found = await candidate
      .prepare(verifySql)
      .bind(...args)
      .first();
    if (found?.matched !== 1) return no("staging_scope");
    if (!(await readLegacy())) return no("legacy_cut");
    return { status: "historical_review_only", staged: expectedCount };
  } catch {
    return no("unavailable");
  }
}
