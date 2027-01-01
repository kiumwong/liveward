// Bounded, owner-fenced rolling working copy.
// A production request requires exact schema/source/receipt attestation and
// an explicit writes flag; the current deployment does not authorize either.
// Never change immutable history, published pointers, or the eight-document
// cap on an automatic write. Promotion is an explicit Save and uses the
// existing immutable receipt in one D1 statement/transaction.
import { createWorkspaceActorScope } from "./actor-scope.mjs";
import {
  workspaceRollingCapability,
  workspaceSourceFence,
} from "../workspace-production-policy.mjs";
import { WORKSPACE_STORAGE_LIMITS, MAX_REVISIONS, MAX_DRAFT_OPERATIONS } from "./revisions.mjs";
import { encodePrivateDocument, decodePrivateDocument } from "./document.mjs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DIGEST = /^[A-Za-z0-9_-]{43}$/;
const isUuid = (v) => typeof v === "string" && UUID.test(v);
const version = (v) => Number.isSafeInteger(v) && v >= 1 && v < Number.MAX_SAFE_INTEGER;
const nullableUuid = (v) => v === null || isUuid(v);
const ctxValid = (v) =>
  DIGEST.test(v?.sessionDigest ?? "") && Number.isSafeInteger(v?.now) && v.now >= 0;
const result = (status) => ({ status });
const bytes = (s) => new TextEncoder().encode(s).length;
const hex = (a) => Array.from(a, (v) => v.toString(16).padStart(2, "0")).join("");
const hash = async (s) =>
  hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))));
const usage = (column, scope, id) =>
  `COALESCE((SELECT ${column} FROM workspace_revision_usage WHERE scope='${scope}' AND scope_id=${id}),0)`;
const oldBytes = "COALESCE(length(CAST(r.content AS BLOB)),0)";
const budgetSql = (byteParam, projectParam, accountParam, dbParam) =>
  `(${usage("content_bytes", "project", "p.id")}+${byteParam}-${oldBytes}<=${projectParam}
    AND ${usage("content_bytes", "account", "a.id")}+${byteParam}-${oldBytes}<=${accountParam}
    AND ${usage("content_bytes", "database", "'all'")}+${byteParam}-${oldBytes}<=${dbParam})`;
const currentHtml = `EXISTS(SELECT 1 FROM workspace_revisions v
  WHERE v.id=p.revision_id AND v.project_id=p.id AND v.owner=a.id
    AND json_extract(v.content,'$.documentContractVersion')=1)`;
// Keep the admission predicate in the same atomic D1 statement as the
// write. Triggers independently increment the single shared counter and
// enforce the ceiling even if another writer attempts to bypass this store.
export const ROLLING_DAILY_WRITE_LIMIT = 500;
const dailyBudget = `NOT EXISTS(SELECT 1 FROM workspace_rolling_daily_budget
  WHERE singleton=1 AND (utc_day>CAST(?2/86400000 AS INTEGER)
    OR (utc_day=CAST(?2/86400000 AS INTEGER) AND accepted_writes>=${ROLLING_DAILY_WRITE_LIMIT})))`;
const currentSlot = "(r.base_revision_id=p.revision_id AND r.base_draft_version=p.draft_version)";
const checkedLimits = (limits) =>
  Object.keys(WORKSPACE_STORAGE_LIMITS).map((k) => {
    const n = limits[k];
    if (!Number.isSafeInteger(n) || n < 1 || n > WORKSPACE_STORAGE_LIMITS[k])
      throw Error("Invalid rolling storage limit");
    return n;
  });

export function createRollingAutosaveStore(
  db,
  {
    mode,
    limits = WORKSPACE_STORAGE_LIMITS,
    expectedAccountId,
    sourceFence,
    newId = () => crypto.randomUUID(),
  } = {},
) {
  const capability =
    mode === "test" ? { available: true, writeAllowed: true } : workspaceRollingCapability(mode);
  if (!capability.available) throw Error("Rolling autosave requires the verified schema");
  if (mode !== "test") {
    // The immutable source/incarnation fence must be the same capability, not
    // a caller-supplied identity or alternate database.
    if (sourceFence !== workspaceSourceFence(mode)) throw Error("Rolling source fence unavailable");
  }
  const [projectBytes, accountBytes, databaseBytes, documents] = checkedLimits(limits);
  const scope = createWorkspaceActorScope(expectedAccountId, sourceFence);
  const headValid = (x) =>
    isUuid(x?.projectId) && isUuid(x?.baseRevisionId) && version(x?.draftVersion);
  const encode = (html) => encodePrivateDocument({ id: "draft", documentContractVersion: 1, html });

  // The current slot token is itself the receipt for the latest rolling write.
  // An older superseded operation is never replayed as a successful current copy.
  async function read(input) {
    if (!ctxValid(input)) return result("session_ended");
    if (!isUuid(input.projectId)) return result("invalid");
    try {
      const row = await db
        .prepare(
          `WITH ${scope.actor(4)}
        SELECT a.id AS actor_id,p.id AS project_id,p.revision_id,p.draft_version,
          r.operation_id,r.base_revision_id,r.base_draft_version,r.content_hash,r.content,r.written_at
        FROM (SELECT 1) LEFT JOIN actor a ON 1
        LEFT JOIN workspace_projects p ON p.owner=a.id AND p.id=?3
        LEFT JOIN workspace_rolling_drafts r ON r.project_id=p.id AND r.owner=a.id`,
        )
        .bind(...scope.args(input.sessionDigest, input.now, input.projectId))
        .first();
      if (!row?.actor_id) return result("session_ended");
      if (!row.project_id) return result("not_found");
      if (!row.operation_id) return { status: "empty", rolling: null };
      if (
        !isUuid(row.operation_id) ||
        !isUuid(row.base_revision_id) ||
        !version(row.base_draft_version) ||
        !Number.isSafeInteger(row.written_at) ||
        (await hash(row.content)) !== row.content_hash
      )
        return result("outcome_unconfirmed");
      const document = decodePrivateDocument(row.content, "rolling");
      return {
        status: "ok",
        rolling: {
          token: row.operation_id,
          baseRevisionId: row.base_revision_id,
          draftVersion: row.base_draft_version,
          html: document.html,
          updatedAt: row.written_at,
          stale:
            row.base_revision_id !== row.revision_id ||
            row.base_draft_version !== row.draft_version,
        },
      };
    } catch {
      return result("outcome_unconfirmed");
    }
  }

  async function put(input) {
    if (!capability.writeAllowed) return result("paused");
    if (!ctxValid(input)) return result("session_ended");
    if (
      !headValid(input) ||
      !isUuid(input.operationId) ||
      !nullableUuid(input.expectedToken) ||
      input.operationId === input.expectedToken
    )
      return result("invalid");
    let content;
    try {
      content = encode(input.html);
    } catch {
      return result("invalid");
    }
    const contentHash = await hash(content);
    const fingerprint = await hash(
      JSON.stringify([
        "rolling",
        input.projectId,
        input.baseRevisionId,
        input.draftVersion,
        input.expectedToken,
        contentHash,
      ]),
    );
    const expected =
      "((r.project_id IS NULL AND ?6 IS NULL) OR (r.operation_id=?6 AND r.owner=a.id AND " +
      currentSlot +
      "))";
    const budget = budgetSql("?11", "?12", "?13", "?14");
    const args = scope.args(
      input.sessionDigest,
      input.now,
      input.projectId,
      input.baseRevisionId,
      input.draftVersion,
      input.expectedToken,
      input.operationId,
      fingerprint,
      contentHash,
      content,
      bytes(content),
      projectBytes,
      accountBytes,
      databaseBytes,
    );
    const write = db
      .prepare(
        `WITH ${scope.actor(15)}
      INSERT INTO workspace_rolling_drafts
        (project_id,owner,base_revision_id,base_draft_version,operation_id,fingerprint,content_hash,content,written_at)
      SELECT p.id,a.id,p.revision_id,p.draft_version,?7,?8,?9,?10,?2
      FROM actor a JOIN workspace_projects p ON p.owner=a.id AND p.id=?3
      LEFT JOIN workspace_rolling_drafts r ON r.project_id=p.id
      WHERE p.revision_id=?4 AND p.draft_version=?5 AND ${currentHtml}
        AND ${expected} AND ${budget} AND ${dailyBudget}
        AND NOT EXISTS(SELECT 1 FROM workspace_rolling_drafts q WHERE q.owner=a.id AND q.operation_id=?7)
      ON CONFLICT(project_id) DO UPDATE SET
        operation_id=excluded.operation_id,fingerprint=excluded.fingerprint,
        content_hash=excluded.content_hash,content=excluded.content,written_at=excluded.written_at
      WHERE workspace_rolling_drafts.owner=excluded.owner AND workspace_rolling_drafts.operation_id=?6`,
      )
      .bind(...args);
    const outcome = db
      .prepare(
        `WITH ${scope.actor(15)}
      SELECT CASE
        WHEN a.id IS NULL THEN 'session_ended'
        WHEN p.id IS NULL THEN 'not_found'
        WHEN ?9 IS NULL OR ?10 IS NULL THEN 'conflict'
        WHEN r.operation_id=?7 AND r.fingerprint<>?8 THEN 'conflict'
        WHEN r.operation_id=?7 AND r.fingerprint=?8 AND ${currentSlot} THEN 'ok'
        WHEN p.revision_id IS NOT ?4 OR p.draft_version<>?5 THEN 'stale_base'
        WHEN NOT ${currentHtml} THEN 'unsupported_revision'
        WHEN r.project_id IS NOT NULL AND NOT ${currentSlot} THEN 'stale_base'
        WHEN NOT ${expected} THEN 'conflict'
        WHEN NOT ${budget} THEN 'capacity'
        WHEN NOT ${dailyBudget} THEN 'rolling_limit'
        ELSE 'conflict' END AS status,
        r.operation_id AS token,r.base_revision_id,r.base_draft_version
      FROM (SELECT 1) LEFT JOIN actor a ON 1
      LEFT JOIN workspace_projects p ON p.owner=a.id AND p.id=?3
      LEFT JOIN workspace_rolling_drafts r ON r.project_id=p.id AND r.owner=a.id`,
      )
      .bind(...args);
    try {
      const out = await db.batch([write, outcome]);
      if (out?.[0]?.success !== true || out?.[1]?.results?.length !== 1)
        return result("outcome_unconfirmed");
      const row = out[1].results[0];
      if (row.status === "ok") {
        if (
          row.token !== input.operationId ||
          row.base_revision_id !== input.baseRevisionId ||
          row.base_draft_version !== input.draftVersion
        )
          return result("outcome_unconfirmed");
        return {
          status: "ok",
          token: row.token,
          baseRevisionId: row.base_revision_id,
          draftVersion: row.base_draft_version,
        };
      }
      return result(row.status);
    } catch {
      return result("outcome_unconfirmed");
    }
  }

  // Explicit Save. Verify exact rolling token and saved base, charge one
  // document slot, and swap rolling bytes for immutable revision bytes inside
  // the existing ledger. Existing apply receipt is the durable replay record.
  async function promote(input) {
    if (!ctxValid(input)) return result("session_ended");
    if (
      !headValid(input) ||
      !isUuid(input.operationId) ||
      !isUuid(input.expectedToken) ||
      input.operationId === input.expectedToken
    )
      return result("invalid");
    let content;
    try {
      content = encode(input.html);
    } catch {
      return result("invalid");
    }
    const id = newId();
    if (!isUuid(id)) return result("invalid");
    const contentHash = await hash(content);
    const fingerprint = await hash(
      JSON.stringify([
        "rolling-promote",
        input.projectId,
        input.baseRevisionId,
        input.draftVersion,
        input.expectedToken,
        contentHash,
      ]),
    );
    const budget = budgetSql("?12", "?13", "?14", "?15");
    const countFits = `(${usage("documents", "project", "p.id")}< ?16
      AND (SELECT COUNT(*) FROM workspace_revisions v WHERE v.project_id=p.id)<?17
      AND (SELECT COUNT(*) FROM workspace_draft_operations o WHERE o.owner=a.id)<?18)`;
    const args = scope.args(
      input.sessionDigest,
      input.now,
      input.projectId,
      input.baseRevisionId,
      input.draftVersion,
      input.expectedToken,
      input.operationId,
      fingerprint,
      id,
      contentHash,
      content,
      bytes(content),
      projectBytes,
      accountBytes,
      databaseBytes,
      documents,
      MAX_REVISIONS,
      MAX_DRAFT_OPERATIONS,
    );
    const write = db
      .prepare(
        `WITH ${scope.actor(19)}
      INSERT INTO workspace_rolling_promote_commands
        (owner,operation_id,fingerprint,project_id,slot_operation_id,revision_id,from_revision_id,base_version,content_hash,pending_content,written_at)
      SELECT a.id,?7,?8,p.id,r.operation_id,?9,p.revision_id,p.draft_version,?10,?11,?2
      FROM actor a JOIN workspace_projects p ON p.owner=a.id AND p.id=?3
      JOIN workspace_rolling_drafts r ON r.project_id=p.id AND r.owner=a.id
      WHERE p.revision_id=?4 AND p.draft_version=?5 AND r.operation_id=?6
        AND ${currentSlot} AND ${currentHtml} AND ${budget} AND ${countFits}
        AND NOT EXISTS(SELECT 1 FROM workspace_draft_operations o WHERE o.owner=a.id AND o.operation_id=?7)`,
      )
      .bind(...args);
    const outcome = db
      .prepare(
        `WITH ${scope.actor(19)}
      SELECT CASE
        WHEN a.id IS NULL THEN 'session_ended'
        WHEN ?9 IS NULL OR ?10 IS NULL OR ?11 IS NULL THEN 'conflict'
        WHEN o.operation_id IS NOT NULL THEN CASE WHEN o.fingerprint=?8 AND o.project_id=?3 THEN 'ok' ELSE 'conflict' END
        WHEN p.id IS NULL THEN 'not_found'
        WHEN p.revision_id IS NOT ?4 OR p.draft_version<>?5 THEN 'stale_base'
        WHEN r.project_id IS NULL OR r.operation_id<>?6 THEN 'conflict'
        WHEN NOT ${currentSlot} THEN 'stale_base'
        WHEN NOT ${currentHtml} THEN 'unsupported_revision'
        WHEN NOT ${budget} OR NOT ${countFits} THEN 'capacity'
        ELSE 'conflict' END AS status,o.revision_id,o.committed_version
      FROM (SELECT 1) LEFT JOIN actor a ON 1
      LEFT JOIN workspace_projects p ON p.owner=a.id AND p.id=?3
      LEFT JOIN workspace_rolling_drafts r ON r.project_id=p.id AND r.owner=a.id
      LEFT JOIN workspace_draft_operations o ON o.owner=a.id AND o.operation_id=?7`,
      )
      .bind(...args);
    try {
      const out = await db.batch([write, outcome]);
      if (out?.[0]?.success !== true || out?.[1]?.results?.length !== 1)
        return result("outcome_unconfirmed");
      const row = out[1].results[0];
      if (row.status === "ok") {
        if (!isUuid(row.revision_id) || row.committed_version !== input.draftVersion + 1)
          return result("outcome_unconfirmed");
        return { status: "ok", revisionId: row.revision_id, draftVersion: row.committed_version };
      }
      return result(row.status);
    } catch {
      return result("outcome_unconfirmed");
    }
  }

  // Explicit discard only, scoped to the exact rolling token the person
  // saw. A stale token can never discard another tab's newer working copy.
  async function discard(input) {
    if (!ctxValid(input)) return result("session_ended");
    if (!isUuid(input.projectId) || !isUuid(input.expectedToken)) return result("invalid");
    const args = scope.args(input.sessionDigest, input.now, input.projectId, input.expectedToken);
    const write = db
      .prepare(
        `WITH ${scope.actor(5)}
      DELETE FROM workspace_rolling_drafts
      WHERE project_id=?3 AND operation_id=?4 AND EXISTS(
        SELECT 1 FROM actor a JOIN workspace_projects p ON p.owner=a.id AND p.id=?3
        WHERE workspace_rolling_drafts.owner=a.id)`,
      )
      .bind(...args);
    const outcome = db
      .prepare(
        `WITH ${scope.actor(5)}
      SELECT CASE WHEN a.id IS NULL THEN 'session_ended'
        WHEN p.id IS NULL THEN 'not_found'
        WHEN r.project_id IS NULL THEN 'empty'
        WHEN r.operation_id=?4 THEN 'outcome_unconfirmed'
        ELSE 'conflict' END AS status
      FROM (SELECT 1) LEFT JOIN actor a ON 1
      LEFT JOIN workspace_projects p ON p.owner=a.id AND p.id=?3
      LEFT JOIN workspace_rolling_drafts r ON r.project_id=p.id AND r.owner=a.id`,
      )
      .bind(...args);
    try {
      const out = await db.batch([write, outcome]);
      if (out?.[0]?.success !== true || out?.[1]?.results?.length !== 1)
        return result("outcome_unconfirmed");
      return result(out[1].results[0].status);
    } catch {
      return result("outcome_unconfirmed");
    }
  }

  return Object.freeze({ read, put, promote, discard });
}
