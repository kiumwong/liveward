// Read-only exact DDL attestation. A reviewed digest is supplied by the
// immutable release descriptor, never generated from a live target.
import { encodeWorkspaceLifecycleSchema } from "../auth/workspace-lifecycle-schema.mjs";
const required = [
  "table:auth_accounts",
  "table:auth_account_sessions",
  "table:public_oauth_flows",
  "table:public_oauth_session_links",
  "table:workspace_operations",
  "table:workspace_draft_operations",
  "table:workspace_revision_usage",
  "table:account_operations_cleanup",
  "table:workspace_erasure_authority",
  "table:workspace_erasure_receipts",
  "table:workspace_restore_run",
  "table:workspace_restore_receipts",
  "trigger:workspace_operation_write",
  "trigger:workspace_draft_operation_commit",
  "trigger:workspace_erasure_source_guard",
  "trigger:workspace_erasure_commit",
  "trigger:workspace_restore_source_guard",
  "trigger:workspace_restore_apply",
];
const order = (a, b) =>
  a.type < b.type ? -1 : a.type > b.type ? 1 : a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
export const productionSchemaQuery = `SELECT type,name,tbl_name,sql FROM sqlite_schema
  WHERE type IN ('table','index','trigger','view') AND sql IS NOT NULL
  AND substr(name,1,4)<>'_cf_' AND substr(name,1,7)<>'sqlite_'
  ORDER BY type,name LIMIT 129`;
export async function productionSchemaDigest(rows) {
  const encoded = encodeWorkspaceLifecycleSchema(rows);
  if (!encoded) return null;
  const canonical = JSON.parse(encoded).sort(order);
  const keys = new Set(canonical.map((r) => r.type + ":" + r.name));
  if (!required.every((k) => keys.has(k))) return null;
  const bytes = new TextEncoder().encode(
    "liveward-workspace-production-ddl-v1\n" + JSON.stringify(canonical),
  );
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

// The independent ledger has a different role and a smaller schema. Its
// immutable-receipt guards must be pinned separately from the source DDL.
const receiptRequired = [
  "table:workspace_lifecycle_control",
  "table:workspace_closure_receipts",
  "table:workspace_erasure_authority",
  "trigger:workspace_closure_receipt_no_replace",
  "trigger:workspace_closure_receipt_preserve",
  "trigger:workspace_closure_receipt_no_retire",
];
export async function productionReceiptSchemaDigest(rows) {
  if (!Array.isArray(rows) || rows.length < receiptRequired.length || rows.length > 32) return null;
  const keys = new Set(),
    canonical = [];
  const identifier = /^[a-zA-Z][a-zA-Z0-9_]{0,127}$/;
  for (const row of rows) {
    const { type, name, tbl_name, sql } = row ?? {};
    if (
      !["table", "index", "trigger", "view"].includes(type) ||
      !identifier.test(name ?? "") ||
      !identifier.test(tbl_name ?? "") ||
      typeof sql !== "string" ||
      !sql ||
      sql.length > 16384 ||
      keys.has(type + ":" + name.toLowerCase())
    )
      return null;
    keys.add(type + ":" + name.toLowerCase());
    canonical.push({ type, name, tbl_name, sql });
  }
  if (
    !receiptRequired.every((k) => keys.has(k)) ||
    [
      "table:auth_accounts",
      "table:workspace_projects",
      "table:deployment_identity",
      "table:closure_restore_ledger",
    ].some((k) => keys.has(k))
  )
    return null;
  const bytes = new TextEncoder().encode(
    "liveward-workspace-receipt-ddl-v1\n" + JSON.stringify(canonical.sort(order)),
  );
  if (bytes.byteLength > 32000) return null;
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
