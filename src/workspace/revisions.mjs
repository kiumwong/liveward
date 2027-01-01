// Section revision history (#69, #117 item 10). Offline candidate: not
// mounted, no migration applied. Built on #114's account and project
// authority (LW118-REVIEW-01):
//
// - The caller passes a server-derived session digest and time, never an
//   account ID. Every statement, including the outcome lookup, re-derives the
//   actor from an active, unrevoked, unexpired session of an active account,
//   and touches only projects that actor owns.
// - One canonical draft pointer: workspace_projects.revision_id plus a
//   monotonic workspace_projects.draft_version. Apply, Undo and Redo all
//   compare-and-swap on the pair, so an old tab can't pass after
//   Apply -> Undo returns the pointer to an earlier revision ID. The brief's
//   input_version stays separate.
// - Each operation stores its own outcome (revision and committed draft
//   version) in the same statement that commits it, and the response is read
//   from that row, never from the pointer afterwards. A replay with the same
//   operation ID and request returns the stored outcome even after newer
//   edits; a lost acknowledgement is "outcome_unconfirmed", never "conflict".
// - IDs are bare UUIDs in storage and in this API, matching #109. The section
//   contract needs ids that start with a letter, so contractRevisionId() adds
//   the "rev-" prefix only when building a section revision object.
import { createWorkspaceActorScope } from "./actor-scope.mjs";
import { MAX_MANIFEST_BYTES, storedSections, validateManifest } from "../section.mjs";
import { decodePrivateDocument, encodePrivateDocument } from "./document.mjs";

// Section text keeps its 64 KiB; embedded photos have their own budget.
export const MAX_CONTENT = MAX_MANIFEST_BYTES;
// Bounded history per project; see docs/V0.6-section-revisions.md for the
// proposed retention and deletion policy (to agree before any migration).
export const MAX_REVISIONS = 200;
export const MAX_DRAFT_OPERATIONS = 5000;
// Provisional local rehearsal limits, not approved production entitlements.
// The database ceiling leaves headroom for auth, receipts, indexes and pages.
export const WORKSPACE_STORAGE_LIMITS = Object.freeze({
  projectBytes: 8 * 1024 * 1024,
  accountBytes: 24 * 1024 * 1024,
  databaseBytes: 100 * 1024 * 1024,
  documentsPerProject: 8,
});
function checkedLimits(limits) {
  return Object.keys(WORKSPACE_STORAGE_LIMITS).map((key) => {
    const value = limits[key];
    if (!Number.isSafeInteger(value) || value < 1 || value > WORKSPACE_STORAGE_LIMITS[key])
      throw Error("Invalid workspace storage limit");
    return value;
  });
}
// Used by both write and receipt lookup, inside one D1 transaction. Project
// and account are the already session-scoped SQL aliases p and a.
function fitsBudget(start) {
  const [bytes, document, project, account, database, count] = Array.from(
    { length: 6 },
    (_, i) => "?" + (start + i),
  );
  const usage = (column, scope, id) =>
    `COALESCE((SELECT ${column} FROM workspace_revision_usage WHERE scope='${scope}' AND scope_id=${id}),0)`;
  return `(${usage("content_bytes", "project", "p.id")}+${bytes}<=${project}
    AND ${usage("content_bytes", "account", "a.id")}+${bytes}<=${account}
    AND ${usage("content_bytes", "database", "'all'")}+${bytes}<=${database}
    AND ${usage("documents", "project", "p.id")}+${document}<=${count})`;
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const DIGEST = /^[A-Za-z0-9_-]{43}$/;
const isUuid = (v) => typeof v === "string" && UUID.test(v);
const validContext = ({ sessionDigest, now } = {}) =>
  typeof sessionDigest === "string" &&
  DIGEST.test(sessionDigest) &&
  Number.isSafeInteger(now) &&
  now >= 0;
const validVersion = (v) => Number.isSafeInteger(v) && v >= 0 && v < Number.MAX_SAFE_INTEGER;

export const contractRevisionId = (id) => (isUuid(id) ? "rev-" + id : null);
export const storageRevisionId = (id) =>
  typeof id === "string" && id.startsWith("rev-") && isUuid(id.slice(4)) ? id.slice(4) : null;

const unconfirmed = () => ({ status: "outcome_unconfirmed" });
const ended = () => ({ status: "session_ended" });
const invalid = () => ({ status: "invalid" });

async function sha256(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function encode(revision) {
  if (revision && Object.hasOwn(revision, "documentContractVersion")) {
    return encodePrivateDocument(revision);
  }
  validateManifest(revision);
  const content = JSON.stringify({
    sectionContractVersion: revision.sectionContractVersion,
    sections: storedSections(revision.sections),
  });
  if (new TextEncoder().encode(content).byteLength > MAX_CONTENT) throw Error("Revision too large");
  return content;
}

function rows(result) {
  if (result?.success !== true || !Array.isArray(result.results)) throw Error("Unconfirmed result");
  return result.results;
}

export function createRevisionStore(
  db,
  {
    newId = () => crypto.randomUUID(),
    limits = WORKSPACE_STORAGE_LIMITS,
    expectedAccountId,
    sourceFence,
    // Local rehearsal: ordinary Apply cannot bypass promotion of an active
    // rolling slot. Production composition does not pass this option.
    rollingAutosave = false,
  } = {},
) {
  const budget = checkedLimits(limits);
  const scope = createWorkspaceActorScope(expectedAccountId, sourceFence);
  // Runs the guarded write and the outcome lookup as one D1 batch (one
  // transaction). The outcome row is the operation's own stored result.
  async function commit(
    {
      sessionDigest,
      now,
      operationId,
      projectId,
      fingerprint,
      kind,
      bytes = 0,
      document = 0,
      revisionId = null,
      draftVersion = null,
      redoable = 0,
    },
    write,
  ) {
    const outcome = db
      .prepare(
        `WITH ${scope.actor(18)}
        SELECT CASE
          WHEN a.id IS NULL THEN 'session_ended'
          WHEN o.operation_id IS NOT NULL THEN
            CASE WHEN o.fingerprint=?4 THEN 'ok' ELSE 'conflict' END
          WHEN p.id IS NULL THEN 'not_found'
          WHEN ?6='redo' AND NOT (p.draft_version=?16 AND p.revision_id=?15)
            THEN 'conflict'
          WHEN ?6='redo' AND ?17=0 THEN 'nothing_to_redo'
          WHEN ?6='redo' AND (SELECT COUNT(*) FROM workspace_revisions r WHERE r.project_id=p.id)>=?7
            THEN 'capacity'
          WHEN ?6='redo' AND NOT ${fitsBudget(9)}
            THEN 'capacity'
          WHEN ?6='undo' AND p.draft_version=?16 AND p.revision_id=?15
            AND (SELECT r.parent_id FROM workspace_revisions r
              WHERE r.id=p.revision_id AND r.project_id=p.id) IS NULL
            THEN 'nothing_to_undo'
          WHEN ?6='apply' AND (SELECT COUNT(*) FROM workspace_revisions r WHERE r.project_id=p.id)>=?7
            THEN 'capacity'
          WHEN ?6='apply' AND NOT ${fitsBudget(9)}
            THEN 'capacity'
          WHEN (SELECT COUNT(*) FROM workspace_draft_operations d WHERE d.owner=a.id)>=?8
            THEN 'capacity'
          ELSE 'conflict'
        END AS status, o.revision_id, o.committed_version
        FROM (SELECT 1) LEFT JOIN actor a ON 1
        LEFT JOIN workspace_draft_operations o ON o.owner=a.id AND o.operation_id=?3
        LEFT JOIN workspace_projects p ON p.owner=a.id AND p.id=?5`,
      )
      .bind(
        ...scope.args(
          sessionDigest,
          now,
          operationId,
          fingerprint,
          projectId,
          kind,
          MAX_REVISIONS,
          MAX_DRAFT_OPERATIONS,
          bytes,
          document,
          ...budget,
          revisionId,
          draftVersion,
          redoable,
        ),
      );
    try {
      const results = await db.batch([write, outcome]);
      if (!Array.isArray(results) || results.length !== 2 || results[0]?.success !== true)
        return unconfirmed();
      const found = rows(results[1]);
      if (found.length !== 1) return unconfirmed();
      const row = found[0];
      if (row.status === "ok") {
        if (!isUuid(row.revision_id) || !validVersion(row.committed_version)) return unconfirmed();
        return { status: "ok", revisionId: row.revision_id, draftVersion: row.committed_version };
      }
      if (
        [
          "session_ended",
          "not_found",
          "conflict",
          "capacity",
          "nothing_to_undo",
          "nothing_to_redo",
        ].includes(row.status)
      )
        return { status: row.status };
      return unconfirmed();
    } catch {
      return unconfirmed();
    }
  }

  return {
    // Applies a full revision on top of the caller's view of the draft:
    // baseRevisionId (null before the first revision) AND draftVersion
    // (0 before the first revision). Returns { status: "ok", revisionId,
    // draftVersion } | conflict | not_found | capacity | session_ended |
    // invalid | outcome_unconfirmed.
    async apply(input) {
      if (!validContext(input)) return ended();
      const { sessionDigest, now, operationId, projectId, baseRevisionId, draftVersion } = input;
      if (
        !isUuid(operationId) ||
        !isUuid(projectId) ||
        !(baseRevisionId === null || isUuid(baseRevisionId)) ||
        !validVersion(draftVersion) ||
        (baseRevisionId === null) !== (draftVersion === 0)
      )
        return invalid();
      let content;
      try {
        content = encode(input.revision);
      } catch {
        return invalid();
      }
      const id = newId();
      if (!isUuid(id)) return invalid();
      const bytes = new TextEncoder().encode(content).byteLength;
      const document = Object.hasOwn(input.revision, "documentContractVersion") ? 1 : 0;
      const hash = await sha256(content);
      const fingerprint = await sha256(
        JSON.stringify(["apply", projectId, baseRevisionId, draftVersion, hash]),
      );
      const write = db
        .prepare(
          `WITH ${scope.actor(19)}
          INSERT INTO workspace_draft_operations
            (owner, operation_id, fingerprint, kind, project_id, revision_id, from_revision_id,
             base_version, committed_version, content_hash, pending_content, written_at)
          SELECT a.id, ?3, ?4, 'apply', p.id, ?5, p.revision_id, p.draft_version,
                 p.draft_version+1, ?6, ?7, ?2
          FROM actor a JOIN workspace_projects p ON p.owner=a.id AND p.id=?8
          WHERE p.draft_version=?9 AND p.revision_id IS ?10
            ${rollingAutosave === true ? "AND NOT EXISTS(SELECT 1 FROM workspace_rolling_drafts w WHERE w.project_id=p.id AND w.owner=a.id)" : ""}
            AND (SELECT COUNT(*) FROM workspace_revisions r WHERE r.project_id=p.id)<?11
            AND (SELECT COUNT(*) FROM workspace_draft_operations d WHERE d.owner=a.id)<?12
            AND ${fitsBudget(13)}
          ON CONFLICT(owner, operation_id) DO NOTHING`,
        )
        .bind(
          ...scope.args(
            sessionDigest,
            now,
            operationId,
            fingerprint,
            id,
            hash,
            content,
            projectId,
            draftVersion,
            baseRevisionId,
            MAX_REVISIONS,
            MAX_DRAFT_OPERATIONS,
            bytes,
            document,
            ...budget,
          ),
        );
      return commit(
        { sessionDigest, now, operationId, projectId, fingerprint, kind: "apply", bytes, document },
        write,
      );
    },

    // Moves the draft to the current revision's parent, if the caller still
    // sees exactly (revisionId, draftVersion). Revisions are kept for redo.
    // Returns ok | nothing_to_undo | conflict | not_found | capacity |
    // session_ended | invalid | outcome_unconfirmed.
    async undo(input) {
      if (!validContext(input)) return ended();
      const { sessionDigest, now, operationId, projectId, revisionId, draftVersion } = input;
      if (
        !isUuid(operationId) ||
        !isUuid(projectId) ||
        !isUuid(revisionId) ||
        !validVersion(draftVersion) ||
        draftVersion < 1
      )
        return invalid();
      const fingerprint = await sha256(
        JSON.stringify(["undo", projectId, revisionId, draftVersion]),
      );
      const write = db
        .prepare(
          `WITH ${scope.actor(9)}
          INSERT INTO workspace_draft_operations
            (owner, operation_id, fingerprint, kind, project_id, revision_id, from_revision_id,
             base_version, committed_version, content_hash, pending_content, written_at)
          SELECT a.id, ?3, ?4, 'undo', p.id, r.parent_id, p.revision_id, p.draft_version,
                 p.draft_version+1, NULL, NULL, ?2
          FROM actor a JOIN workspace_projects p ON p.owner=a.id AND p.id=?5
          JOIN workspace_revisions r ON r.id=p.revision_id AND r.project_id=p.id
          WHERE p.draft_version=?6 AND p.revision_id=?7 AND r.parent_id IS NOT NULL
            AND (SELECT COUNT(*) FROM workspace_draft_operations d WHERE d.owner=a.id)<?8
          ON CONFLICT(owner, operation_id) DO NOTHING`,
        )
        .bind(
          ...scope.args(
            sessionDigest,
            now,
            operationId,
            fingerprint,
            projectId,
            draftVersion,
            revisionId,
            MAX_DRAFT_OPERATIONS,
          ),
        );
      // The current view with no earlier revision is "nothing_to_undo", kept
      // distinct from a stale view ("conflict") so the editor never has to
      // guess from a bare conflict (#69 decision 8102759500).
      return commit(
        {
          sessionDigest,
          now,
          operationId,
          projectId,
          fingerprint,
          kind: "undo",
          revisionId,
          draftVersion,
        },
        write,
      );
    },

    // Redo (#69, no migration): appends a NEW head revision copying the
    // undone revision's content, stored as kind='apply' because the
    // schema CHECK allows only apply/undo and no migration/attestation
    // fixture may change. The redo fingerprint is domain-separated
    // (["redo", ...] vs apply's ["apply", ...]), which is also how the
    // lineage fold below tells a redo-apply from an ordinary apply:
    // an ordinary apply's fingerprint is recomputable from its stored
    // (project, from, base_version, content_hash), a redo's is not.
    // Any future writer of workspace_draft_operations must keep that
    // property or the fold fails closed (nothing_to_redo/unconfirmed).
    //
    // Lineage guard: fold the project's operation log (Undo pushes the
    // undone revision, Redo pops, any ordinary apply clears) and allow
    // only the stack top as target. The fold is read before the write
    // but pinned by the write's (revisionId, draftVersion) CAS:
    // draft_version is monotonic, so any intervening write makes the
    // CAS fail as conflict and the folded lineage can never be acted
    // on stale. A current CAS with a non-top/invented/cross-project
    // target is nothing_to_redo, distinct from stale conflict.
    // Replay of the same operationId+body returns the stored receipt
    // (commit outcome checks the existing row first); because the row
    // is kind='apply', operationStatus() also finds it for Check.
    // Returns ok | nothing_to_redo | conflict | not_found | capacity |
    // session_ended | invalid | outcome_unconfirmed.
    async redo(input) {
      if (!validContext(input)) return ended();
      const { sessionDigest, now, operationId, projectId, revisionId, draftVersion } = input;
      const targetRevisionId = input.targetRevisionId;
      if (
        !isUuid(operationId) ||
        !isUuid(projectId) ||
        !isUuid(revisionId) ||
        !isUuid(targetRevisionId) ||
        !validVersion(draftVersion) ||
        draftVersion < 1
      )
        return invalid();
      const fingerprint = await sha256(
        JSON.stringify(["redo", projectId, revisionId, draftVersion, targetRevisionId]),
      );
      const id = newId();
      if (!isUuid(id)) return invalid();
      // Pre-read (owner-scoped, read-only): head, target size/kind for
      // the capacity budget, and the operation log to fold. Every
      // authoritative check is repeated or pinned in the write/commit
      // statements below; this read only computes `redoable` + budget.
      let bytes = 0;
      let document = 0;
      let redoable = 0;
      try {
        const headRows = rows(
          await db
            .prepare(
              `WITH ${scope.actor(5)}
              SELECT a.id AS actor_id, p.id AS project_id, p.revision_id, p.draft_version,
                     t.id AS target_id, length(CAST(t.content AS BLOB)) AS bytes,
                     json_extract(t.content, '$.documentContractVersion') AS document
              FROM (SELECT 1) LEFT JOIN actor a ON 1
              LEFT JOIN workspace_projects p ON p.owner=a.id AND p.id=?3
              LEFT JOIN workspace_revisions t
                ON t.id=?4 AND t.project_id=p.id AND t.owner=a.id`,
            )
            .bind(...scope.args(sessionDigest, now, projectId, targetRevisionId))
            .all(),
        );
        if (headRows.length !== 1) return unconfirmed();
        const head = headRows[0];
        if (head.actor_id !== null && head.project_id === projectId && head.target_id !== null) {
          if (!Number.isSafeInteger(head.bytes) || head.bytes < 2) return unconfirmed();
          bytes = head.bytes;
          document = head.document === 1 ? 1 : 0;
        }
        const opRows = rows(
          await db
            .prepare(
              `WITH ${scope.actor(6)}
              SELECT o.kind, o.fingerprint, o.revision_id, o.from_revision_id,
                     o.base_version, o.committed_version, o.content_hash
              FROM actor a JOIN workspace_draft_operations o
                ON o.owner=a.id AND o.project_id=?3 AND o.committed_version<=?4
              ORDER BY o.committed_version ASC LIMIT ?5`,
            )
            .bind(
              ...scope.args(sessionDigest, now, projectId, draftVersion, MAX_DRAFT_OPERATIONS + 1),
            )
            .all(),
        );
        // Fold. Malformed chain => redoable stays 0; the commit
        // outcome then answers conflict (stale CAS) or
        // nothing_to_redo (current CAS), never a guessed write.
        if (
          head.actor_id !== null &&
          head.project_id === projectId &&
          head.revision_id === revisionId &&
          head.draft_version === draftVersion &&
          head.target_id === targetRevisionId &&
          opRows.length === draftVersion
        ) {
          const stack = [];
          const hashByRevision = new Map();
          let prevHead = null;
          let ok = true;
          for (const op of opRows) {
            if (
              op.base_version !== op.committed_version - 1 ||
              op.from_revision_id !== prevHead ||
              !isUuid(op.revision_id)
            ) {
              ok = false;
              break;
            }
            if (op.kind === "undo") {
              if (!isUuid(op.from_revision_id)) {
                ok = false;
                break;
              }
              stack.push(op.from_revision_id);
            } else if (op.kind === "apply") {
              if (typeof op.content_hash !== "string" || !/^[0-9a-f]{64}$/.test(op.content_hash)) {
                ok = false;
                break;
              }
              const ordinary = await sha256(
                JSON.stringify([
                  "apply",
                  projectId,
                  op.from_revision_id,
                  op.base_version,
                  op.content_hash,
                ]),
              );
              if (op.fingerprint === ordinary) {
                stack.length = 0; // any non-Undo/Redo write clears Redo
              } else {
                const top = stack.pop();
                if (!top || hashByRevision.get(top) !== op.content_hash) {
                  ok = false;
                  break;
                }
              }
              hashByRevision.set(op.revision_id, op.content_hash);
            } else {
              ok = false;
              break;
            }
            prevHead = op.revision_id;
          }
          if (ok && prevHead === revisionId && stack[stack.length - 1] === targetRevisionId)
            redoable = 1;
        }
      } catch {
        return unconfirmed();
      }
      const write = db
        .prepare(
          `WITH ${scope.actor(19)}
          INSERT INTO workspace_draft_operations
            (owner, operation_id, fingerprint, kind, project_id, revision_id, from_revision_id,
             base_version, committed_version, content_hash, pending_content, written_at)
          SELECT a.id, ?3, ?4, 'apply', p.id, ?5, p.revision_id, p.draft_version,
                 p.draft_version+1, t.content_hash, t.content, ?2
          FROM actor a JOIN workspace_projects p ON p.owner=a.id AND p.id=?6
          JOIN workspace_revisions t ON t.id=?7 AND t.project_id=p.id AND t.owner=a.id
          WHERE p.draft_version=?8 AND p.revision_id=?9 AND ?10=1
            AND (SELECT COUNT(*) FROM workspace_revisions r WHERE r.project_id=p.id)<?11
            AND (SELECT COUNT(*) FROM workspace_draft_operations d WHERE d.owner=a.id)<?12
            AND ${fitsBudget(13)}
          ON CONFLICT(owner, operation_id) DO NOTHING`,
        )
        .bind(
          ...scope.args(
            sessionDigest,
            now,
            operationId,
            fingerprint,
            id,
            projectId,
            targetRevisionId,
            draftVersion,
            revisionId,
            redoable,
            MAX_REVISIONS,
            MAX_DRAFT_OPERATIONS,
            bytes,
            document,
            ...budget,
          ),
        );
      return commit(
        {
          sessionDigest,
          now,
          operationId,
          projectId,
          fingerprint,
          kind: "redo",
          bytes,
          document,
          revisionId,
          draftVersion,
          redoable,
        },
        write,
      );
    },

    // Read-only status of one document/apply operation (Redo rows are
    // kind='apply', so a lost Redo acknowledgement is checked here
    // too, never by blind replay). Absence is an
    // observation, not a promise that an in-flight request cannot commit.
    // No replay, content transfer, or additional mutation occurs here.
    async operationStatus(input) {
      if (!validContext(input)) return ended();
      if (!isUuid(input.projectId) || !isUuid(input.operationId)) return invalid();
      try {
        const found = rows(
          await db
            .prepare(
              `WITH ${scope.actor(5)}
              SELECT p.id AS project_id, o.operation_id, o.revision_id, o.committed_version
              FROM actor a LEFT JOIN workspace_projects p ON p.owner=a.id AND p.id=?3
              LEFT JOIN workspace_draft_operations o
                ON o.owner=a.id AND o.project_id=p.id AND o.operation_id=?4 AND o.kind='apply'`,
            )
            .bind(...scope.args(input.sessionDigest, input.now, input.projectId, input.operationId))
            .all(),
        );
        if (!found.length) return ended();
        if (found.length !== 1) return unconfirmed();
        const row = found[0];
        if (row.project_id === null) return { status: "not_found" };
        if (row.project_id !== input.projectId) return unconfirmed();
        if (row.operation_id === null) return { status: "not_recorded" };
        if (
          row.operation_id !== input.operationId ||
          !isUuid(row.revision_id) ||
          !validVersion(row.committed_version) ||
          row.committed_version < 1
        )
          return unconfirmed();
        return {
          status: "recorded",
          revisionId: row.revision_id,
          draftVersion: row.committed_version,
        };
      } catch {
        return unconfirmed();
      }
    },

    // Read-only metadata snapshot: the pointer and history are read in the
    // same owner-scoped statement. Never select document bytes or receipts.
    async history(input) {
      if (!validContext(input)) return ended();
      if (!isUuid(input.projectId)) return { status: "not_found" };
      try {
        const found = rows(
          await db
            .prepare(
              `WITH ${scope.actor(5)}
             SELECT p.id AS project_id, p.revision_id, p.draft_version,
                    r.id AS history_id, r.created_at
             FROM actor a LEFT JOIN workspace_projects p ON p.owner=a.id AND p.id=?3
             LEFT JOIN workspace_revisions r ON r.owner=a.id AND r.project_id=p.id
             ORDER BY r.created_at DESC, r.id ASC LIMIT ?4`,
            )
            .bind(...scope.args(input.sessionDigest, input.now, input.projectId, MAX_REVISIONS + 1))
            .all(),
        );
        if (!found.length) return ended();
        const first = found[0];
        if (first.project_id === null) return { status: "not_found" };
        if (
          found.length > MAX_REVISIONS ||
          first.project_id !== input.projectId ||
          !validVersion(first.draft_version) ||
          !(first.revision_id === null || isUuid(first.revision_id)) ||
          (first.revision_id === null) !== (first.draft_version === 0)
        )
          return unconfirmed();
        const revisions = [];
        for (const row of found) {
          if (
            row.project_id !== first.project_id ||
            row.revision_id !== first.revision_id ||
            row.draft_version !== first.draft_version
          )
            return unconfirmed();
          if (row.history_id === null && found.length === 1 && first.revision_id === null) continue;
          if (
            !isUuid(row.history_id) ||
            !Number.isSafeInteger(row.created_at) ||
            row.created_at < 0
          )
            return unconfirmed();
          revisions.push({ revisionId: row.history_id, createdAt: row.created_at });
        }
        if (
          first.revision_id === null
            ? revisions.length !== 0
            : !revisions.some((r) => r.revisionId === first.revision_id)
        )
          return unconfirmed();
        return {
          status: "ok",
          projectId: first.project_id,
          revisionId: first.revision_id,
          draftVersion: first.draft_version,
          revisions,
        };
      } catch {
        return unconfirmed();
      }
    },

    // One stored revision of a project the session's account owns, for
    // preview or as the base of a section edit. Read-only: the draft pointer
    // and version are not read or moved. A revision outside the owned
    // project is not_found, like a missing project.
    async revisionAt(input) {
      if (!validContext(input)) return ended();
      if (!isUuid(input.projectId) || !isUuid(input.revisionId)) return { status: "not_found" };
      try {
        const found = rows(
          await db
            .prepare(
              `WITH ${scope.actor(5)}
              SELECT p.id AS project_id, r.id AS revision_id, r.content
              FROM actor a LEFT JOIN workspace_projects p ON p.owner=a.id AND p.id=?3
              LEFT JOIN workspace_revisions r
                ON r.id=?4 AND r.project_id=p.id AND r.owner=p.owner`,
            )
            .bind(...scope.args(input.sessionDigest, input.now, input.projectId, input.revisionId))
            .all(),
        );
        if (!found.length) return ended();
        if (found.length !== 1) return unconfirmed();
        const row = found[0];
        if (row.project_id === null || row.revision_id === null) return { status: "not_found" };
        if (row.project_id !== input.projectId || row.revision_id !== input.revisionId)
          return unconfirmed();
        const parsed = JSON.parse(row.content);
        const id = contractRevisionId(row.revision_id);
        const revision = Object.hasOwn(parsed, "documentContractVersion")
          ? decodePrivateDocument(row.content, id)
          : { ...parsed, id };
        if (!Object.hasOwn(revision, "documentContractVersion")) validateManifest(revision);
        return { status: "ok", revisionId: row.revision_id, revision };
      } catch {
        return unconfirmed();
      }
    },

    // The current draft for a project the session's account owns.
    async current(input) {
      if (!validContext(input)) return ended();
      if (!isUuid(input.projectId)) return { status: "not_found" };
      try {
        const found = rows(
          await db
            .prepare(
              `WITH ${scope.actor(4)}
              SELECT p.id AS project_id, p.revision_id, p.draft_version, r.content
              FROM actor a LEFT JOIN workspace_projects p ON p.owner=a.id AND p.id=?3
              LEFT JOIN workspace_revisions r ON r.id=p.revision_id AND r.project_id=p.id AND r.owner=p.owner`,
            )
            .bind(...scope.args(input.sessionDigest, input.now, input.projectId))
            .all(),
        );
        if (!found.length) return ended();
        if (found.length !== 1) return unconfirmed();
        const row = found[0];
        if (row.project_id === null) return { status: "not_found" };
        if (row.revision_id === null)
          return {
            status: "ok",
            revisionId: null,
            draftVersion: row.draft_version,
            revision: null,
          };
        if (!isUuid(row.revision_id) || !validVersion(row.draft_version) || row.draft_version < 1)
          return unconfirmed();
        const parsed = JSON.parse(row.content);
        const id = contractRevisionId(row.revision_id);
        const revision = Object.hasOwn(parsed, "documentContractVersion")
          ? decodePrivateDocument(row.content, id)
          : { ...parsed, id };
        if (!Object.hasOwn(revision, "documentContractVersion")) validateManifest(revision);
        return {
          status: "ok",
          revisionId: row.revision_id,
          draftVersion: row.draft_version,
          revision,
        };
      } catch {
        return unconfirmed();
      }
    },
  };
}
