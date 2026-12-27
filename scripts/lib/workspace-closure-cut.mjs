// Local bounded pre-backup cut guard, operator-only and read-only.
// Does not establish external isolation, accept legacy history without
// separately verified provenance, or create a production backup.
import { sourceIdValid } from "../../src/auth/closure-source-identity.mjs";
import {
  encodeWorkspaceLifecycleSchema,
  workspaceLifecycleSchemaFence,
} from "../../src/auth/workspace-lifecycle-schema.mjs";
import {
  productionReceiptSchemaDigest,
  productionSchemaQuery,
} from "../../src/workspace/schema-attestation.mjs";
const held = (reason) => ({ status: "frozen", complete: false, reason });
const cap = 25;
export async function verifySourceClosureReceiptCut(source, ledger, plan = {}) {
  const {
    mode,
    sourceId,
    incarnation,
    protectedAccountId,
    reviewedSchema,
    receiptSchemaSha256,
    maxPages = 1,
  } = plan;
  if (
    mode !== "test" ||
    !Number.isSafeInteger(maxPages) ||
    maxPages < 1 ||
    maxPages > 10 ||
    !source ||
    !ledger ||
    source === ledger ||
    ![sourceId, incarnation, protectedAccountId].every(sourceIdValid) ||
    !/^[a-f0-9]{64}$/.test(receiptSchemaSha256 ?? "")
  )
    return held("input");
  const schema = encodeWorkspaceLifecycleSchema(reviewedSchema);
  if (!schema) return held("schema");
  const ids = [sourceId, incarnation, protectedAccountId];
  const pageRead = async (after) => {
    const [control, inactive, queue, erasure] = await source.batch([
      source
        .prepare(
          `SELECT 1 AS matched FROM deployment_identity d JOIN workspace_erasure_authority h ON h.singleton=1 AND h.source_id=d.id
   WHERE d.singleton=1 AND d.id=?1 AND d.restore_ready=0 AND h.incarnation=?2 AND h.protected_account_id=?3 AND ?4=1 ${workspaceLifecycleSchemaFence}`,
        )
        .bind(...ids, 1, schema),
      source
        .prepare(
          "SELECT id,issuer FROM auth_accounts WHERE active=0 AND (?1 IS NULL OR id>?1) ORDER BY id LIMIT ?2",
        )
        .bind(after.inactive, cap + 1),
      source
        .prepare(
          "SELECT account_id,closed_at FROM public_account_erasure_queue WHERE (?1 IS NULL OR account_id>?1) ORDER BY account_id LIMIT ?2",
        )
        .bind(after.queue, cap + 1),
      source
        .prepare(
          "SELECT account_id,source_id,incarnation,restore_run_id,closed_at,committed_at FROM workspace_erasure_receipts WHERE (?1 IS NULL OR account_id>?1) ORDER BY account_id LIMIT ?2",
        )
        .bind(after.erasure, cap + 1),
    ]);
    const [role, receipts, receiptSchema] = await ledger.batch([
      ledger
        .prepare(
          `SELECT 1 AS matched FROM workspace_lifecycle_control c JOIN workspace_erasure_authority h ON h.singleton=1 AND h.source_id=c.source_id
   WHERE c.singleton=1 AND c.source_id=?1 AND c.frozen=1 AND c.role='workspace_receipt_ledger' AND h.incarnation=?2 AND h.protected_account_id=?3`,
        )
        .bind(...ids),
      ledger
        .prepare(
          "SELECT account_id,closed_at,erased_at FROM workspace_closure_receipts WHERE (?1 IS NULL OR account_id>?1) ORDER BY account_id LIMIT ?2",
        )
        .bind(after.receipts, cap + 1),
      ledger.prepare(productionSchemaQuery),
    ]);
    if (
      [control, inactive, queue, erasure, role, receipts, receiptSchema].some(
        (r) => r?.success !== true,
      ) ||
      control.results?.[0]?.matched !== 1 ||
      role.results?.[0]?.matched !== 1 ||
      (await productionReceiptSchemaDigest(receiptSchema.results)) !== receiptSchemaSha256
    )
      return null;
    if (
      [inactive, queue, erasure, receipts].some(
        (r) => !Array.isArray(r.results) || r.results.length > cap + 1,
      )
    )
      return null;
    return {
      inactive: inactive.results,
      queue: queue.results,
      erasure: erasure.results,
      receipts: receipts.results,
    };
  };
  // One-page default keeps the original bounded gate. Explicit offline
  // rehearsal may sweep additional pages, each with exact source/ledger
  // controls and schema checks. No external freeze is created here.
  const read = async () => {
    const snapshot = { inactive: [], queue: [], erasure: [], receipts: [] };
    const after = { inactive: null, queue: null, erasure: null, receipts: null };
    const complete = new Set();
    for (let page = 0; page < maxPages; page++) {
      const data = await pageRead(after);
      if (!data) return null;
      for (const name of Object.keys(snapshot)) {
        const entries = data[name],
          key = name === "inactive" ? "id" : "account_id";
        if (complete.has(name)) {
          if (entries.length !== 0) return null;
          continue;
        }
        let previous = after[name];
        for (const row of entries) {
          const id = row[key];
          if (!sourceIdValid(id) || (previous !== null && id <= previous)) return null;
          previous = id;
        }
        const take = entries.slice(0, cap);
        snapshot[name].push(...take);
        if (take.length) after[name] = take.at(-1)[key];
        if (entries.length <= cap) complete.add(name);
      }
      if (complete.size === Object.keys(snapshot).length) return snapshot;
    }
    return null; // never claim full coverage if any inventory still has data
  };
  try {
    const snapshot = await read();
    if (!snapshot) return held("source_or_ledger");
    const { inactive, queue, erasure, receipts } = snapshot;
    if (
      inactive.some(
        (a) =>
          !sourceIdValid(a.id) ||
          a.id === protectedAccountId ||
          a.issuer !== "https://accounts.google.com",
      ) ||
      inactive.length !== queue.length ||
      inactive.some((a) => !queue.some((q) => q.account_id === a.id)) ||
      queue.some(
        (q) =>
          !sourceIdValid(q.account_id) || !Number.isSafeInteger(q.closed_at) || q.closed_at < 1,
      ) ||
      erasure.some(
        (r) =>
          !sourceIdValid(r.account_id) ||
          r.account_id === protectedAccountId ||
          r.source_id !== sourceId ||
          r.incarnation !== incarnation ||
          r.restore_run_id !== null ||
          !Number.isSafeInteger(r.closed_at) ||
          r.closed_at < 1 ||
          !Number.isSafeInteger(r.committed_at) ||
          r.committed_at < r.closed_at,
      )
    )
      return held("source_inventory");
    if (
      receipts.length !== queue.length + erasure.length ||
      !queue.every((q) =>
        receipts.some(
          (r) =>
            r.account_id === q.account_id && r.closed_at === q.closed_at && r.erased_at === null,
        ),
      ) ||
      !erasure.every((e) =>
        receipts.some(
          (r) =>
            r.account_id === e.account_id &&
            r.closed_at === e.closed_at &&
            r.erased_at === e.committed_at,
        ),
      )
    )
      return held("receipt_coverage");
    const final = await read();
    if (!final || JSON.stringify(final) !== JSON.stringify(snapshot)) return held("final_fence");
    return { status: "frozen", complete: true, closed: queue.length, erased: erasure.length };
  } catch {
    return held("unavailable");
  }
}
