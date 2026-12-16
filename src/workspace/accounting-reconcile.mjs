// Local restore/erasure rehearsal only. Never mounted in production.
// The counters are derived from retained revisions, not from a backup's
// assertions. A mismatch freezes the caller; no silent counter repair.
const EXPECTED = `WITH scopes AS (
  SELECT 'project' AS scope,project_id AS scope_id,content AS payload FROM workspace_revisions
  UNION ALL
  SELECT 'account',owner,content FROM workspace_revisions
  UNION ALL
  SELECT 'database','all',content FROM workspace_revisions
), expected AS (
  SELECT scope,scope_id,sum(length(CAST(payload AS BLOB))) AS content_bytes,
    sum(CASE WHEN json_extract(payload,'$.documentContractVersion')=1 THEN 1 ELSE 0 END) AS documents
  FROM scopes GROUP BY scope,scope_id
), missing AS (
  SELECT scope,scope_id,content_bytes,documents FROM expected
  EXCEPT SELECT scope,scope_id,content_bytes,documents FROM workspace_revision_usage
), extra AS (
  SELECT scope,scope_id,content_bytes,documents FROM workspace_revision_usage
  EXCEPT SELECT scope,scope_id,content_bytes,documents FROM expected
)
SELECT (SELECT count(*) FROM missing)+(SELECT count(*) FROM extra) AS mismatches`;

export async function checkWorkspaceAccounting(db, { mode } = {}) {
  if (mode !== "test") return { status: "disabled" };
  try {
    const row = await db.prepare(EXPECTED).first();
    if (!Number.isSafeInteger(row?.mismatches) || row.mismatches < 0)
      return { status: "unavailable" };
    return { status: row.mismatches === 0 ? "consistent" : "frozen" };
  } catch {
    return { status: "unavailable" };
  }
}
