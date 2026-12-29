// Review-only whole-project restore. No route or schema change.
// A restore copies retained content into a NEW revision via the existing
// revision store. It does not move the current pointer back or prune history.
import { createWorkspaceActorScope } from "./actor-scope.mjs";
import { decodePrivateDocument } from "./document.mjs";
import { contractRevisionId } from "./revisions.mjs";
import { validateManifest } from "../section.mjs";

const isId = (value) => contractRevisionId(value) !== null;
const validVersion = (value) =>
  Number.isSafeInteger(value) && value >= 1 && value < Number.MAX_SAFE_INTEGER;
const unconfirmed = () => ({ status: "outcome_unconfirmed" });

// Only for retained snapshots in the same project. The shared store owns
// actual append, version check, capacity, accounting and operation receipts.
export function createProjectRevisionRestore(
  db,
  { revisions, expectedAccountId, sourceFence, documentOnly = false },
) {
  if (!revisions || typeof revisions.apply !== "function") throw Error("Revision store required");
  const scope = createWorkspaceActorScope(expectedAccountId, sourceFence);
  async function preview(input) {
    if (!isId(input.projectId) || !isId(input.sourceRevisionId)) return { status: "not_found" };
    if (
      typeof input.sessionDigest !== "string" ||
      !/^[A-Za-z0-9_-]{43}$/.test(input.sessionDigest) ||
      !Number.isSafeInteger(input.now) ||
      input.now < 0
    )
      return { status: "session_ended" };

    try {
      const result = await db
        .prepare(
          `WITH ${scope.actor(5)}
           SELECT p.id AS project_id, p.revision_id AS head_id, p.draft_version,
                  r.id AS source_id, r.content
           FROM actor a
           LEFT JOIN workspace_projects p ON p.owner=a.id AND p.id=?3
           LEFT JOIN workspace_revisions r ON r.owner=a.id AND r.project_id=p.id AND r.id=?4`,
        )
        .bind(
          ...scope.args(input.sessionDigest, input.now, input.projectId, input.sourceRevisionId),
        )
        .all();
      if (!result?.success || !Array.isArray(result.results)) return unconfirmed();
      if (result.results.length === 0) return { status: "session_ended" };
      if (result.results.length !== 1) return unconfirmed();
      const row = result.results[0];
      if (row.project_id === null || row.source_id === null) return { status: "not_found" };
      if (
        row.project_id !== input.projectId ||
        row.source_id !== input.sourceRevisionId ||
        !isId(row.head_id) ||
        !validVersion(row.draft_version) ||
        typeof row.content !== "string"
      )
        return unconfirmed();
      const id = contractRevisionId(row.source_id);
      const parsed = JSON.parse(row.content);
      const revision = Object.hasOwn(parsed, "documentContractVersion")
        ? decodePrivateDocument(row.content, id)
        : { ...parsed, id };
      if (!Object.hasOwn(revision, "documentContractVersion")) validateManifest(revision);
      return {
        status: "ok",
        projectId: row.project_id,
        sourceRevisionId: row.source_id,
        revisionId: row.head_id,
        draftVersion: row.draft_version,
        revision,
      };
    } catch {
      return unconfirmed();
    }
  }

  async function restore(input) {
    if (
      !isId(input.operationId) ||
      !isId(input.baseRevisionId) ||
      !validVersion(input.draftVersion) ||
      !isId(input.projectId) ||
      !isId(input.sourceRevisionId)
    )
      return { status: "invalid" };
    if (input.baseRevisionId === input.sourceRevisionId) return { status: "already_current" };
    const source = await preview(input);
    if (source.status !== "ok")
      return {
        status: source.status === "outcome_unconfirmed" ? "source_unavailable" : source.status,
      };
    if (documentOnly && source.revision.documentContractVersion !== 1)
      return { status: "unsupported_revision" };
    // Never replace the requested base with the latest head from preview.
    // The original optimistic write and its operation receipt determine the result.
    try {
      return await revisions.apply({
        sessionDigest: input.sessionDigest,
        now: input.now,
        operationId: input.operationId,
        projectId: input.projectId,
        baseRevisionId: input.baseRevisionId,
        draftVersion: input.draftVersion,
        revision: source.revision,
      });
    } catch {
      return unconfirmed();
    }
  }
  return Object.freeze({ preview, restore });
}
