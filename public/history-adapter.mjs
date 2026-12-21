// History adapter (Dec 21): mount adapts to #204 shape — UUID
// revisionId + independent numeric draftVersion (ChatGPT decision
// 7913346605). Never synthesize integer revision IDs. Legacy
// integer rows still accepted for the local mock. Pure, fail-closed.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function adaptHistory(payload, projectId) {
  const rows = Array.isArray(payload) ? payload : payload?.revisions;
  if (!Array.isArray(rows)) return null;
  if (
    payload &&
    !Array.isArray(payload) &&
    payload.projectId !== undefined &&
    payload.projectId !== projectId
  )
    return null;
  const currentId = payload?.revisionId ?? null;
  const draftVersion = Number.isInteger(payload?.draftVersion) ? payload.draftVersion : null;
  const out = [];
  for (const r of rows) {
    if (r && typeof r.revisionId === "string" && UUID.test(r.revisionId)) {
      if (!Number.isFinite(r.createdAt)) return null;
      out.push({
        revisionId: r.revisionId,
        createdAt: r.createdAt,
        current: r.revisionId === currentId,
        draftVersion: r.revisionId === currentId ? draftVersion : null,
        legacyRevision: null,
      });
    } else if (r && Number.isInteger(r.revision) && r.revision >= 0) {
      out.push({
        revisionId: null,
        createdAt: r.createdAt ?? null,
        current: false,
        draftVersion: null,
        legacyRevision: r.revision,
      });
    } else return null;
  }
  // Current pointer is authoritative even if not first (Dot 7913352057).
  return { rows: out, currentId, draftVersion };
}
