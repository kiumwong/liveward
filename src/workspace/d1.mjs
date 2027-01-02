// Unmounted private-workspace storage. The caller passes a server-derived digest
// and time, never an account ID. See tests for the proposed local-only schema.
import { createWorkspaceActorScope } from "./actor-scope.mjs";
import { MAX_MANIFEST_BYTES, validateManifest } from "../section.mjs";
import { decodePrivateDocument, MAX_DOCUMENT_RECORD_BYTES } from "./document.mjs";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const digest = /^[A-Za-z0-9_-]{43}$/;
const isUuid = (value) => typeof value === "string" && uuid.test(value);
const revisionUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const isRevisionUuid = (value) => typeof value === "string" && revisionUuid.test(value);
const maxProjects = 50;
const maxOperations = 5000;
const validVersion = (v) => Number.isSafeInteger(v) && v >= 1;
const validBrief = (v) => typeof v === "string" && v.length <= 4000 && v.isWellFormed();
const unknown = () => ({ status: "outcome_unconfirmed" });
const ended = () => ({ status: "session_ended" });
const validContext = ({ sessionDigest, now }) =>
  typeof sessionDigest === "string" &&
  digest.test(sessionDigest) &&
  Number.isSafeInteger(now) &&
  now >= 0;

function project(row, brief = false) {
  return {
    id: row.project_id,
    title: row.title,
    inputVersion: row.input_version,
    revisionId: null,
    ...(brief ? { brief: row.brief } : {}),
  };
}

async function fingerprint(values) {
  const bytes = new TextEncoder().encode(JSON.stringify(values));
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), (x) => x.toString(16).padStart(2, "0")).join("");
}

function rows(result) {
  if (result?.success !== true || !Array.isArray(result.results)) throw Error("Unconfirmed result");
  return result.results;
}

export function createD1WorkspaceStore(
  db,
  { expectedAccountId, sourceFence, dashboardPublication = false } = {},
) {
  const scope = createWorkspaceActorScope(expectedAccountId, sourceFence);
  async function mutate(input, kind) {
    if (!validContext(input)) return ended();
    const { sessionDigest, now, operationId, brief } = input;
    const create = kind === "create";
    const title = create && typeof input.title === "string" ? input.title.trim() : null;
    const expected = create ? 0 : input.expectedInputVersion;
    if (
      !isUuid(operationId) ||
      !validBrief(brief) ||
      (create
        ? !title || title.length > 120 || !title.isWellFormed() || title.includes("\0")
        : !isUuid(input.projectId) ||
          !validVersion(expected) ||
          expected >= Number.MAX_SAFE_INTEGER)
    )
      return unknown();

    try {
      const hash = await fingerprint([
        kind,
        create ? null : input.projectId,
        title,
        expected,
        brief,
      ]);
      const target = create ? crypto.randomUUID() : input.projectId;
      const writes = create
        ? `SELECT a.id,?3,?4,'create',?5,?6,1,?7,?8
           FROM actor a
           WHERE (SELECT COUNT(*) FROM workspace_projects p WHERE p.owner=a.id)<?9
             AND (SELECT COUNT(*) FROM workspace_operations o WHERE o.owner=a.id)<?10`
        : `SELECT a.id,?3,?4,'save',p.id,p.title,p.input_version+1,?7,?8
           FROM actor a JOIN workspace_projects p ON p.owner=a.id AND p.id=?5
           WHERE p.input_version=?6
             AND (SELECT COUNT(*) FROM workspace_operations o WHERE o.owner=a.id)<?9`;
      const write = db.prepare(`WITH ${scope.actor(create ? 11 : 10)}
        INSERT INTO workspace_operations
          (owner, operation_id, fingerprint, kind, project_id, title, input_version, pending_brief, written_at)
        ${writes}
        ON CONFLICT(owner,operation_id) DO NOTHING`);
      const args = [
        sessionDigest,
        now,
        operationId,
        hash,
        target,
        create ? title : expected,
        brief,
        now,
      ];
      const results = await db.batch([
        write.bind(
          ...scope.args(...args, ...(create ? [maxProjects, maxOperations] : [maxOperations])),
        ),
        db
          .prepare(
            `WITH ${scope.actor(8)}
          SELECT CASE
            WHEN a.id IS NULL THEN 'session_ended'
            WHEN o.operation_id IS NOT NULL THEN
              CASE WHEN o.fingerprint=?4 THEN 'ok' ELSE 'conflict' END
            WHEN ?6='save' AND p.id IS NULL THEN 'not_found'
            WHEN ?6='save' AND p.input_version<>?7 THEN 'conflict'
            ELSE 'capacity'
          END AS status, o.project_id, o.title, o.input_version
          FROM (SELECT 1) LEFT JOIN actor a ON 1
          LEFT JOIN workspace_operations o ON o.owner=a.id AND o.operation_id=?3
          LEFT JOIN workspace_projects p ON p.owner=a.id AND p.id=?5`,
          )
          .bind(...scope.args(sessionDigest, now, operationId, hash, target, kind, expected)),
      ]);
      if (!Array.isArray(results) || results.length !== 2 || results[0]?.success !== true)
        return unknown();
      const result = rows(results[1]);
      if (result.length !== 1) return unknown();
      const row = result[0];
      if (row.status === "ok") return { status: "ok", project: project(row) };
      if (["session_ended", "not_found", "conflict", "capacity"].includes(row.status))
        return { status: row.status };
      return unknown();
    } catch {
      return unknown();
    }
  }

  return {
    async list(input) {
      if (!validContext(input)) return ended();
      const limit =
        Number.isInteger(input.limit) && input.limit > 0
          ? Math.min(input.limit, maxProjects)
          : maxProjects;
      try {
        // One owner-scoped read; never fetch page bodies or contact the
        // publication service for every card. The release supplies the
        // verified publication schema separately from the feature flag.
        const summary = input.dashboard === true && dashboardPublication;
        const publicationColumn = summary
          ? `, CASE
              WHEN pub.project_id IS NULL THEN 'private'
              WHEN pub.taken_down<>0 OR pub.served_epoch<>pub.epoch THEN 'unconfirmed'
              WHEN pub.served_state='live' AND pub.served_revision IS NOT NULL
                THEN CASE WHEN pub.served_revision=p.revision_id THEN 'published'
                  ELSE 'unpublished_changes' END
              WHEN pub.served_state IN ('revoked','blocked') THEN 'private'
              ELSE 'unconfirmed' END AS publication_state`
          : "";
        const publicationJoin = summary ? "LEFT JOIN publications pub ON pub.project_id=p.id" : "";
        // Revision writes do not change the brief's updated_at column. Use
        // the indexed newest immutable revision time for dashboard recency.
        const order =
          input.dashboard === true
            ? `MAX(p.updated_at,COALESCE((SELECT r.created_at FROM workspace_revisions r
               WHERE r.project_id=p.id AND r.owner=p.owner ORDER BY r.created_at DESC LIMIT 1),p.updated_at)) DESC,p.id`
            : "p.updated_at DESC,p.id";
        const found = rows(
          await db
            .prepare(
              `WITH ${scope.actor(4)}
          SELECT p.id AS project_id,p.title,p.input_version,p.revision_id${publicationColumn}
          FROM actor a LEFT JOIN workspace_projects p ON p.owner=a.id
          ${publicationJoin}
          ORDER BY ${order} LIMIT ?3`,
            )
            .bind(...scope.args(input.sessionDigest, input.now, limit))
            .all(),
        );
        if (!found.length) return ended();
        const saved = found.filter((row) => row.project_id !== null);
        // The list carries the stored draft pointer so a client that knows a
        // newer save can tell a fresh list from a stale one. Empty drafts are null.
        if (saved.some((row) => row.revision_id !== null && !isRevisionUuid(row.revision_id)))
          return unknown();
        return {
          status: "ok",
          projects: saved.map((row) => ({
            ...project(row),
            revisionId: row.revision_id,
            ...(summary ? { publicationState: row.publication_state } : {}),
          })),
        };
      } catch {
        return unknown();
      }
    },
    async read(input) {
      if (!validContext(input)) return ended();
      if (!isUuid(input.projectId)) return { status: "not_found" };
      try {
        const found = rows(
          await db
            .prepare(
              `WITH ${scope.actor(4)}
          SELECT p.id AS project_id,p.title,p.brief,p.input_version
          FROM actor a LEFT JOIN workspace_projects p ON p.owner=a.id AND p.id=?3`,
            )
            .bind(...scope.args(input.sessionDigest, input.now, input.projectId))
            .all(),
        );
        if (!found.length) return ended();
        if (found.length !== 1) return unknown();
        if (found[0].project_id === null) return { status: "not_found" };
        return { status: "ok", project: project(found[0], true) };
      } catch {
        return unknown();
      }
    },
    // Unmounted integration seam. Call only with the reviewed revision schema.
    // Brief and draft come from one owner/session-fenced SQLite snapshot.
    async readCurrent(input) {
      if (!validContext(input)) return ended();
      if (!isUuid(input.projectId)) return { status: "not_found" };
      try {
        const found = rows(
          await db
            .prepare(
              `WITH ${scope.actor(4)}
          SELECT p.id AS project_id,p.title,p.brief,p.input_version,
                 p.revision_id,p.draft_version,r.content
          FROM actor a LEFT JOIN workspace_projects p ON p.owner=a.id AND p.id=?3
          LEFT JOIN workspace_revisions r
            ON r.id=p.revision_id AND r.project_id=p.id AND r.owner=p.owner`,
            )
            .bind(...scope.args(input.sessionDigest, input.now, input.projectId))
            .all(),
        );
        if (!found.length) return ended();
        if (found.length !== 1) return unknown();
        const row = found[0];
        if (row.project_id === null) return { status: "not_found" };
        if (
          row.project_id !== input.projectId ||
          !validVersion(row.input_version) ||
          !validBrief(row.brief) ||
          typeof row.title !== "string" ||
          !row.title.trim() ||
          row.title.length > 120 ||
          !row.title.isWellFormed() ||
          row.title.includes("\0")
        )
          return unknown();

        const { revision_id: revisionId, draft_version: draftVersion, content } = row;
        if (revisionId === null) {
          if (draftVersion !== 0 || content !== null) return unknown();
          return {
            status: "ok",
            project: { ...project(row, true), draftVersion, revision: null },
          };
        }
        if (
          !isRevisionUuid(revisionId) ||
          !validVersion(draftVersion) ||
          draftVersion >= Number.MAX_SAFE_INTEGER ||
          typeof content !== "string" ||
          new TextEncoder().encode(content).byteLength > MAX_DOCUMENT_RECORD_BYTES
        )
          return unknown();
        const parsed = JSON.parse(content);
        if (parsed && Object.hasOwn(parsed, "documentContractVersion")) {
          const revision = decodePrivateDocument(content, "rev-" + revisionId);
          return {
            status: "ok",
            project: { ...project(row, true), revisionId, draftVersion, revision },
          };
        }
        if (new TextEncoder().encode(content).byteLength > MAX_MANIFEST_BYTES) return unknown();
        if (
          !parsed ||
          !Object.hasOwn(parsed, "sectionContractVersion") ||
          !Object.hasOwn(parsed, "sections") ||
          Object.keys(parsed).length !== (Object.hasOwn(parsed, "theme") ? 3 : 2)
        )
          return unknown();
        const revision = {
          id: "rev-" + revisionId,
          sectionContractVersion: parsed.sectionContractVersion,
          sections: parsed.sections,
          ...(Object.hasOwn(parsed, "theme") ? { theme: parsed.theme } : {}),
        };
        validateManifest(revision);
        return {
          status: "ok",
          project: { ...project(row, true), revisionId, draftVersion, revision },
        };
      } catch {
        return unknown();
      }
    },
    create: (input) => mutate(input, "create"),
    saveBrief: (input) => mutate(input, "save"),
  };
}
