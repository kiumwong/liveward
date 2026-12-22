// This guard is for a caller-pinned, reviewed migration manifest, never a
// manifest read from the database that is about to be changed.
const TYPES = new Set(["table", "index", "trigger", "view"]);
const REQUIRED = [
  "table:workspace_projects",
  "table:workspace_operations",
  "table:workspace_revisions",
  "table:account_operations",
  "table:generation_quota",
  "table:deployment_identity",
  "trigger:public_account_closure_commit",
  "trigger:public_account_erasure_commit",
  "trigger:account_operations_kept",
  "trigger:account_operations_charge",
];
const identifier = /^[a-zA-Z][a-zA-Z0-9_]{0,127}$/;

export function encodeWorkspaceLifecycleSchema(manifest) {
  try {
    if (!Array.isArray(manifest) || manifest.length < REQUIRED.length || manifest.length > 128)
      return null;
    const entries = [];
    const seen = new Set();
    for (const row of manifest) {
      if (!row || typeof row !== "object" || Array.isArray(row)) return null;
      const { type, name, tbl_name, sql } = row;
      if (
        !TYPES.has(type) ||
        typeof name !== "string" ||
        !identifier.test(name) ||
        typeof tbl_name !== "string" ||
        !identifier.test(tbl_name) ||
        typeof sql !== "string" ||
        !sql ||
        sql.length > 16_384
      )
        return null;
      const key = type + ":" + name.toLowerCase();
      if (seen.has(key)) return null;
      seen.add(key);
      entries.push({ type, name, tbl_name, sql });
    }
    if (!REQUIRED.every((key) => seen.has(key))) return null;
    const serialized = JSON.stringify(entries);
    return new TextEncoder().encode(serialized).byteLength <= 90_000 ? serialized : null;
  } catch {
    return null;
  }
}

// Evaluated inside the account write, not as an application-side preflight.
// The two set differences refuse unexpected, missing or changed definitions.
export const workspaceLifecycleSchemaFence = `
  AND EXISTS (
    WITH expected AS (
      SELECT json_extract(value,'$.type') AS type,
             json_extract(value,'$.name') AS name,
             json_extract(value,'$.tbl_name') AS tbl_name,
             json_extract(value,'$.sql') AS sql FROM json_each(?5)
    ), observed AS (
      SELECT type,name,tbl_name,sql FROM sqlite_schema
      WHERE type IN ('table','index','trigger','view') AND sql IS NOT NULL
        AND substr(name,1,4)<>'_cf_' AND substr(name,1,7)<>'sqlite_'
    )
    SELECT 1
    WHERE NOT EXISTS (SELECT * FROM expected EXCEPT SELECT * FROM observed)
      AND NOT EXISTS (SELECT * FROM observed EXCEPT SELECT * FROM expected)
  )`;
