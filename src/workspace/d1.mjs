// Unmounted private-workspace storage. The caller passes a server-derived digest
// and time, never an account ID. See tests for the proposed local-only schema.
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const digest = /^[A-Za-z0-9_-]{43}$/;
const isUuid = (value) => typeof value === "string" && uuid.test(value);
const maxProjects = 50;
const maxOperations = 5000;
const validVersion = (v) => Number.isSafeInteger(v) && v >= 1;
const validBrief = (v) => typeof v === "string" && v.length <= 4000 && v.isWellFormed();
const unknown = () => ({ status: "outcome_unconfirmed" });
const ended = () => ({ status: "session_ended" });
const active = `actor AS (
  SELECT a.id FROM auth_account_sessions s
  JOIN auth_accounts a ON a.id=s.account_id
  WHERE s.digest=?1 AND s.revoked=0 AND s.expires_at>?2 AND a.active=1
)`;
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

export function createD1WorkspaceStore(db) {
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
      const write = db.prepare(`WITH ${active}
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
        write.bind(...args, ...(create ? [maxProjects, maxOperations] : [maxOperations])),
        db
          .prepare(
            `WITH ${active}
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
          .bind(sessionDigest, now, operationId, hash, target, kind, expected),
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
        const found = rows(
          await db
            .prepare(
              `WITH ${active}
          SELECT p.id AS project_id,p.title,p.input_version
          FROM actor a LEFT JOIN workspace_projects p ON p.owner=a.id
          ORDER BY p.updated_at DESC,p.id LIMIT ?3`,
            )
            .bind(input.sessionDigest, input.now, limit)
            .all(),
        );
        if (!found.length) return ended();
        return {
          status: "ok",
          projects: found.filter((row) => row.project_id !== null).map((row) => project(row)),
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
              `WITH ${active}
          SELECT p.id AS project_id,p.title,p.brief,p.input_version
          FROM actor a LEFT JOIN workspace_projects p ON p.owner=a.id AND p.id=?3`,
            )
            .bind(input.sessionDigest, input.now, input.projectId)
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
    create: (input) => mutate(input, "create"),
    saveBrief: (input) => mutate(input, "save"),
  };
}
