// Unmounted #227 candidate. Caller must supply a server-derived actor and
// current source/incarnation; no browser-supplied account identity is accepted.
// Requires the separately reviewed metadata schema and lifecycle integration.
import { createWorkspaceActorScope } from "./actor-scope.mjs";

const id = (value) =>
  typeof value === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
const version = (value) => Number.isSafeInteger(value) && value >= 1;
const unknown = () => ({ status: "outcome_unconfirmed" });
const ended = () => ({ status: "session_ended" });
const validContext = (input) =>
  typeof input?.sessionDigest === "string" &&
  /^[A-Za-z0-9_-]{43}$/.test(input.sessionDigest) &&
  Number.isSafeInteger(input.now) &&
  input.now >= 0;
const validTitle = (value) =>
  typeof value === "string" &&
  value.length > 0 &&
  value.length <= 65 &&
  value.isWellFormed() &&
  !Array.from(value).some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127);
const maxReceipts = 5000;
async function fingerprint(projectId, title, base) {
  const bytes = new TextEncoder().encode(JSON.stringify(["rename", projectId, title, base]));
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), (x) => x.toString(16).padStart(2, "0")).join("");
}

export function createProjectMetadataStore(db, { expectedAccountId, sourceFence } = {}) {
  if (!id(expectedAccountId) || !sourceFence)
    throw Error("Metadata requires a bound actor and source");
  const scope = createWorkspaceActorScope(expectedAccountId, sourceFence);
  async function operation(input, write) {
    if (!validContext(input)) return ended();
    const { sessionDigest, now, projectId, operationId, expectedMetadataVersion: base } = input;
    const title = typeof input.title === "string" ? input.title.trim() : null;
    if (
      !id(projectId) ||
      !id(operationId) ||
      !version(base) ||
      base >= Number.MAX_SAFE_INTEGER ||
      !validTitle(title)
    )
      return { status: "invalid" };
    try {
      const hash = await fingerprint(projectId, title, base);
      const args = scope.args(
        sessionDigest,
        now,
        operationId,
        hash,
        projectId,
        base,
        title,
        maxReceipts,
      );
      const check = db
        .prepare(
          `WITH ${scope.actor(9)}
        SELECT CASE WHEN a.id IS NULL THEN 'session_ended'
          WHEN o.operation_id IS NOT NULL THEN CASE WHEN o.kind='rename' AND o.fingerprint=?4 THEN 'ok' ELSE 'conflict' END
          WHEN p.id IS NULL THEN 'not_found'
          WHEN p.metadata_version<>?6 THEN 'conflict'
          WHEN (SELECT COUNT(*) FROM workspace_metadata_operations m WHERE m.owner=a.id)>=?8 THEN 'capacity'
          ELSE 'outcome_unconfirmed' END AS status,
          CASE WHEN o.fingerprint=?4 THEN o.title END AS title,
          CASE WHEN o.fingerprint=?4 THEN o.committed_version END AS committed_version
        FROM (SELECT 1) LEFT JOIN actor a ON 1
        LEFT JOIN workspace_metadata_operations o ON o.owner=a.id AND o.operation_id=?3
        LEFT JOIN workspace_projects p ON p.owner=a.id AND p.id=?5
        WHERE ?7 IS NOT NULL`,
        )
        .bind(...args);
      let outcome;
      if (write) {
        const insert = db
          .prepare(
            `WITH ${scope.actor(9)}
          INSERT INTO workspace_metadata_operations
            (owner,operation_id,fingerprint,project_id,title,base_version,committed_version,written_at)
          SELECT a.id,?3,?4,p.id,?7,?6,?6+1,?2
          FROM actor a JOIN workspace_projects p ON p.owner=a.id AND p.id=?5
          WHERE p.metadata_version=?6 AND
            (SELECT COUNT(*) FROM workspace_metadata_operations m WHERE m.owner=a.id)<?8
          ON CONFLICT(owner,operation_id) DO NOTHING`,
          )
          .bind(...args);
        const result = await db.batch([insert, check]);
        if (!Array.isArray(result) || result.length !== 2 || result[0]?.success !== true)
          return unknown();
        outcome = result[1];
      } else {
        outcome = await check.all();
      }
      if (outcome?.success !== true || outcome.results?.length !== 1) return unknown();
      const row = outcome.results[0];
      if (row.status === "ok") {
        if (row.title !== title || row.committed_version !== base + 1) return unknown();
        return {
          status: "ok",
          receipt: { projectId, operationId, title, metadataVersion: base + 1 },
        };
      }
      return ["session_ended", "not_found", "conflict", "capacity"].includes(row.status)
        ? { status: row.status }
        : unknown();
    } catch {
      return unknown();
    }
  }
  return {
    async read(input) {
      if (!validContext(input)) return ended();
      if (!id(input.projectId)) return { status: "not_found" };
      try {
        const outcome = await db
          .prepare(
            `WITH ${scope.actor(4)}
          SELECT p.id,p.title,p.metadata_version FROM actor a
          LEFT JOIN workspace_projects p ON p.owner=a.id AND p.id=?3`,
          )
          .bind(...scope.args(input.sessionDigest, input.now, input.projectId))
          .all();
        if (outcome?.success !== true || !Array.isArray(outcome.results)) return unknown();
        if (!outcome.results.length) return ended();
        if (outcome.results.length !== 1) return unknown();
        const row = outcome.results[0];
        if (row.id === null) return { status: "not_found" };
        if (
          row.id !== input.projectId ||
          !version(row.metadata_version) ||
          typeof row.title !== "string" ||
          !row.title.trim() ||
          row.title.length > 120 ||
          !row.title.isWellFormed() ||
          row.title.includes("\0")
        )
          return unknown();
        return {
          status: "ok",
          projectId: row.id,
          title: row.title,
          metadataVersion: row.metadata_version,
        };
      } catch {
        return unknown();
      }
    },
    async receipt(input) {
      if (!validContext(input)) return ended();
      if (!id(input.projectId) || !id(input.operationId)) return { status: "not_found" };
      try {
        const result = await db
          .prepare(
            `WITH ${scope.actor(5)}
          SELECT p.id, o.kind, o.title, o.base_version, o.committed_version, o.fingerprint
          FROM actor a LEFT JOIN workspace_projects p ON p.owner=a.id AND p.id=?3
          LEFT JOIN workspace_metadata_operations o ON o.owner=a.id AND o.project_id=p.id AND o.operation_id=?4`,
          )
          .bind(...scope.args(input.sessionDigest, input.now, input.projectId, input.operationId))
          .all();
        if (result?.success !== true || !Array.isArray(result.results)) return unknown();
        if (!result.results.length) return ended();
        if (result.results.length !== 1) return unknown();
        const row = result.results[0];
        if (row.id === null) return { status: "not_found" };
        if (
          row.id === input.projectId &&
          row.kind === "cancel" &&
          row.title === null &&
          version(row.base_version) &&
          row.committed_version === row.base_version &&
          /^[0-9a-f]{64}$/.test(row.fingerprint)
        ) {
          return {
            status: "cancelled",
            projectId: input.projectId,
            operationId: input.operationId,
            expectedMetadataVersion: row.base_version,
            contentHash: row.fingerprint,
          };
        }
        if (
          row.id !== input.projectId ||
          row.kind !== "rename" ||
          !validTitle(row.title) ||
          !version(row.base_version) ||
          row.committed_version !== row.base_version + 1 ||
          row.fingerprint !== (await fingerprint(input.projectId, row.title, row.base_version))
        )
          return unknown();
        return {
          status: "ok",
          receipt: {
            projectId: input.projectId,
            operationId: input.operationId,
            title: row.title,
            metadataVersion: row.committed_version,
          },
        };
      } catch {
        return unknown();
      }
    },
    async cancel(input) {
      if (!validContext(input)) return ended();
      const {
        sessionDigest,
        now,
        projectId,
        operationId,
        expectedMetadataVersion: base,
        contentHash,
      } = input;
      if (
        !id(projectId) ||
        !id(operationId) ||
        !version(base) ||
        base >= Number.MAX_SAFE_INTEGER ||
        !/^[0-9a-f]{64}$/.test(contentHash ?? "")
      )
        return { status: "invalid" };
      try {
        const args = scope.args(
          sessionDigest,
          now,
          operationId,
          contentHash,
          projectId,
          base,
          maxReceipts,
        );
        const insert = await db
          .prepare(
            `WITH ${scope.actor(8)}
          INSERT INTO workspace_metadata_operations
            (owner,operation_id,fingerprint,project_id,kind,title,base_version,committed_version,written_at)
          SELECT a.id,?3,?4,p.id,'cancel',NULL,?6,?6,?2
          FROM actor a JOIN workspace_projects p ON p.owner=a.id AND p.id=?5
          WHERE p.metadata_version>=?6 AND
            (SELECT COUNT(*) FROM workspace_metadata_operations m WHERE m.owner=a.id)<?7
          ON CONFLICT(owner,operation_id) DO NOTHING`,
          )
          .bind(...args)
          .run();
        if (insert?.success !== true) return unknown();
        // No absent-receipt inference: only the immutable marker or an
        // already committed exact rename may resolve this operation.
        return await this.receipt(input);
      } catch {
        return unknown();
      }
    },
    rename: (input) => operation(input, true),
    checkRename: (input) => operation(input, false),
  };
}
