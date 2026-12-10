// Section revision history (#69, #117 item 10). Offline candidate: not
// mounted, no migration applied. Each edit creates an immutable revision and
// moves the project's draft pointer in one statement; undo moves the pointer
// back to the parent. Publishing stays separate, so nothing here changes a
// live site.
//
// `owner` must come from the canonical, session-authorized account lookup
// (#114) inside the same request; this module never trusts a browser-supplied
// owner. Every write is guarded by the expected draft (compare-and-swap), so
// two tabs can never silently overwrite each other.
import { validateManifest } from "../section.mjs";

const MAX_CONTENT = 65536;
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const isId = (v) => typeof v === "string" && ID.test(v);
// Revision ids must also be valid section-contract ids (lowercase, starting
// with a letter), because the editor passes them to previewEdit.
const REV = /^rev-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const isRev = (v) => typeof v === "string" && REV.test(v);

async function sha256(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function encode(revision) {
  validateManifest(revision);
  const content = JSON.stringify({
    sectionContractVersion: revision.sectionContractVersion,
    sections: revision.sections.map((s) => ({ id: s.id, kind: s.kind, fields: { ...s.fields } })),
  });
  if (new TextEncoder().encode(content).byteLength > MAX_CONTENT) throw Error("Revision too large");
  return content;
}

export function createRevisionStore(db, { newId = () => "rev-" + crypto.randomUUID() } = {}) {
  const draft = (owner, projectId) =>
    db
      .prepare(
        "SELECT revision_id AS revisionId, version FROM workspace_drafts WHERE project_id=?1 AND owner=?2",
      )
      .bind(projectId, owner)
      .first();

  return {
    // Returns { status: "ok", revisionId, version } | { status: "conflict" | "invalid" }.
    async apply({ owner, projectId, operationId, baseRevisionId, revision, now }) {
      if (
        typeof owner !== "string" ||
        !owner ||
        !isId(projectId) ||
        !isId(operationId) ||
        !(baseRevisionId === null || isRev(baseRevisionId)) ||
        !Number.isSafeInteger(now)
      )
        return { status: "invalid" };
      let content;
      try {
        content = encode(revision);
      } catch {
        return { status: "invalid" };
      }
      const hash = await sha256(content);
      const id = newId();
      if (!isRev(id)) return { status: "invalid" };
      // Inserted only if the draft still points at the base (or, for the
      // first revision, no draft exists yet). The trigger advances the draft.
      const inserted = await db
        .prepare(
          `INSERT INTO workspace_revisions(id, project_id, owner, parent_id, operation_id, content_hash, content, created_at)
           SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8
           WHERE NOT EXISTS (SELECT 1 FROM workspace_revisions WHERE owner=?3 AND operation_id=?5)
             AND (
               (?4 IS NULL AND NOT EXISTS (SELECT 1 FROM workspace_drafts WHERE project_id=?2))
               OR EXISTS (SELECT 1 FROM workspace_drafts WHERE project_id=?2 AND owner=?3 AND revision_id=?4)
             )`,
        )
        .bind(id, projectId, owner, baseRevisionId, operationId, hash, content, now)
        .run();
      if (inserted.meta?.changes === 1) {
        const current = await draft(owner, projectId);
        return current?.revisionId === id
          ? { status: "ok", revisionId: id, version: current.version }
          : { status: "conflict" };
      }
      // Replay of the same operation: same base and content means it already
      // committed; anything else reusing the operation ID is a conflict.
      const prior = await db
        .prepare(
          "SELECT id, project_id AS projectId, parent_id AS parentId, content_hash AS hash FROM workspace_revisions WHERE owner=?1 AND operation_id=?2",
        )
        .bind(owner, operationId)
        .first();
      if (
        prior &&
        prior.projectId === projectId &&
        prior.parentId === baseRevisionId &&
        prior.hash === hash
      ) {
        const current = await draft(owner, projectId);
        return {
          status: "ok",
          revisionId: prior.id,
          version: current?.version ?? null,
          replay: true,
        };
      }
      return { status: "conflict" };
    },

    // Moves the draft to the current revision's parent, if the caller still
    // sees `expectedVersion`. Earlier revisions are kept for redo/history.
    async undo({ owner, projectId, expectedVersion, now }) {
      if (
        typeof owner !== "string" ||
        !owner ||
        !isId(projectId) ||
        !Number.isSafeInteger(expectedVersion)
      )
        return { status: "invalid" };
      const moved = await db
        .prepare(
          `UPDATE workspace_drafts SET
             revision_id=(SELECT parent_id FROM workspace_revisions WHERE id=workspace_drafts.revision_id),
             version=version+1, updated_at=?4
           WHERE project_id=?1 AND owner=?2 AND version=?3
             AND (SELECT parent_id FROM workspace_revisions WHERE id=workspace_drafts.revision_id) IS NOT NULL`,
        )
        .bind(projectId, owner, expectedVersion, now)
        .run();
      if (moved.meta?.changes !== 1) return { status: "conflict" };
      const current = await draft(owner, projectId);
      return { status: "ok", revisionId: current.revisionId, version: current.version };
    },

    // The current draft revision for the owner, or null.
    async current({ owner, projectId }) {
      const row = await db
        .prepare(
          `SELECT r.id, r.content, d.version FROM workspace_drafts d
           JOIN workspace_revisions r ON r.id=d.revision_id
           WHERE d.project_id=?1 AND d.owner=?2`,
        )
        .bind(projectId, owner)
        .first();
      if (!row) return null;
      return {
        revisionId: row.id,
        version: row.version,
        revision: { id: row.id, ...JSON.parse(row.content) },
      };
    },
  };
}
