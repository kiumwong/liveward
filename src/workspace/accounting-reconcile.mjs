// Local restore/erasure rehearsal only. Never mounted in production.
// The counters are derived from retained revisions, not from a backup's
// assertions. A mismatch freezes the caller; no silent counter repair.
const EXPECTED = (rolling) => `WITH payloads AS (
  SELECT project_id,owner,content AS payload,1 AS permanent FROM workspace_revisions
  ${rolling ? "UNION ALL SELECT project_id,owner,content,0 FROM workspace_rolling_drafts" : ""}
), scope_kinds(scope) AS (VALUES ('project'),('account'),('database')),
expected AS (
  SELECT scope,CASE scope WHEN 'project' THEN project_id WHEN 'account' THEN owner ELSE 'all' END AS scope_id,
    sum(length(CAST(payload AS BLOB))) AS content_bytes,
    sum(CASE WHEN permanent=1 AND json_extract(payload,'$.documentContractVersion')=1 THEN 1 ELSE 0 END) AS documents
  FROM payloads CROSS JOIN scope_kinds GROUP BY scope,scope_id
), missing AS (
  SELECT scope,scope_id,content_bytes,documents FROM expected
  EXCEPT SELECT scope,scope_id,content_bytes,documents FROM workspace_revision_usage
), extra AS (
  SELECT scope,scope_id,content_bytes,documents FROM workspace_revision_usage
  EXCEPT SELECT scope,scope_id,content_bytes,documents FROM expected
)
SELECT (SELECT count(*) FROM missing)+(SELECT count(*) FROM extra) AS mismatches`;

export async function checkWorkspaceAccounting(db, { mode, rollingAutosave = false } = {}) {
  if (mode !== "test") return { status: "disabled" };
  try {
    const row = await db.prepare(EXPECTED(rollingAutosave === true)).first();
    if (!Number.isSafeInteger(row?.mismatches) || row.mismatches < 0)
      return { status: "unavailable" };
    return { status: row.mismatches === 0 ? "consistent" : "frozen" };
  } catch {
    return { status: "unavailable" };
  }
}

// Balanced counters alone do not establish that restored pointers and
// receipts still identify the correct owner's immutable revision.
const POINTERS = `WITH latest AS (
  SELECT project_id, max(committed_version) AS version,
    min(committed_version) AS first_version, count(*) AS receipt_count
  FROM workspace_draft_operations GROUP BY project_id
)
SELECT
  EXISTS (
    SELECT 1 FROM workspace_projects p
    LEFT JOIN auth_accounts a ON a.id=p.owner
    LEFT JOIN workspace_revisions r ON r.id=p.revision_id
    LEFT JOIN latest l ON l.project_id=p.id
    WHERE a.id IS NULL OR (p.draft_version=0 AND (p.revision_id IS NOT NULL OR l.version IS NOT NULL))
      OR (p.draft_version>0 AND (
        r.id IS NULL OR r.project_id<>p.id OR r.owner<>p.owner
        OR l.version IS NULL OR l.version<>p.draft_version
        OR l.first_version<>1 OR l.receipt_count<>p.draft_version
        OR NOT EXISTS (SELECT 1 FROM workspace_draft_operations o
          WHERE o.project_id=p.id AND o.owner=p.owner AND o.committed_version=p.draft_version
            AND o.revision_id=p.revision_id)
      ))
  ) OR EXISTS (
    SELECT 1 FROM workspace_revisions r
    LEFT JOIN workspace_projects p ON p.id=r.project_id
    LEFT JOIN workspace_revisions parent ON parent.id=r.parent_id
    WHERE p.id IS NULL OR p.owner<>r.owner
      OR (SELECT count(*) FROM workspace_draft_operations o
        WHERE o.kind='apply' AND o.revision_id=r.id AND o.project_id=r.project_id
          AND o.owner=r.owner)<>1
      OR (r.parent_id IS NOT NULL AND (parent.id IS NULL
        OR parent.project_id<>r.project_id OR parent.owner<>r.owner OR parent.id=r.id))
  ) OR EXISTS (
    SELECT 1 FROM workspace_draft_operations o
    LEFT JOIN workspace_projects p ON p.id=o.project_id
    LEFT JOIN workspace_revisions r ON r.id=o.revision_id
    LEFT JOIN workspace_revisions prior ON prior.id=o.from_revision_id
    WHERE p.id IS NULL OR p.owner<>o.owner OR r.id IS NULL
      OR r.owner<>o.owner OR r.project_id<>o.project_id
      OR o.pending_content IS NOT NULL OR o.committed_version>p.draft_version
      OR (o.base_version=0 AND o.from_revision_id IS NOT NULL)
      OR (o.base_version>0 AND NOT EXISTS (
        SELECT 1 FROM workspace_draft_operations prev
        WHERE prev.project_id=o.project_id AND prev.owner=o.owner
          AND prev.committed_version=o.base_version AND prev.revision_id=o.from_revision_id))
      OR (o.from_revision_id IS NOT NULL AND (prior.id IS NULL
        OR prior.owner<>o.owner OR prior.project_id<>o.project_id))
      OR (o.kind='apply' AND (r.parent_id IS NOT o.from_revision_id
        OR r.content_hash IS NOT o.content_hash))
      OR (o.kind='undo' AND (prior.id IS NULL OR prior.parent_id IS NOT r.id))
  ) OR EXISTS (
    SELECT 1 FROM workspace_draft_operations GROUP BY project_id,committed_version
    HAVING count(*)<>1
  ) AS damaged`;

// Read-only, local operator check. The caller must hold the restore freeze
// across this check and the independent accounting check.
export async function checkWorkspacePointers(db, { mode } = {}) {
  if (mode !== "test") return { status: "disabled" };
  try {
    const row = await db.prepare(POINTERS).first();
    if (row?.damaged !== 0 && row?.damaged !== 1) return { status: "unavailable" };
    return { status: row.damaged === 0 ? "consistent" : "frozen" };
  } catch {
    return { status: "unavailable" };
  }
}
