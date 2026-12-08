// V0.6 #62 publication core (offline design implementation, LW62-ARCH-02).
//
// Two stores with separate trust:
//   - the owner store (Studio D1): projects, revisions, publication state and
//     operations. Only authenticated owner requests reach it.
//   - the public projection (a separate least-privilege database read by the
//     public-only origin): one row per stable site ID, holding the currently
//     served revision or a durable tombstone. It never holds owner identity.
//
// Rules:
//   - Every write is one atomic batch of single statements (D1 has no
//     interactive transactions); no step relies on changes(). Results are
//     read back explicitly.
//   - The owner store records the desired version and, separately, the
//     version confirmed as serving. An owner commit is never reported as a
//     live success.
//   - Each publish/unpublish gets the next per-site epoch. The projection
//     accepts a write only when its epoch is newer (CAS), so an older publish
//     or repair can never resurrect a site after a newer unpublish/takedown.
//     Tombstones are rows, not deletions.
//   - Operations are idempotent by caller key plus fingerprint. Reconciling
//     a lost response means replaying the same key, which either creates the
//     operation or returns the recorded one; there is no blind retry with a
//     new key.
//   - Removal is acknowledged only after the projection tombstone is applied.
//   - The first publish allocates the stable site ID server-side, inside the
//     same batch that checks project ownership and the revision.
//
// `db` is an async adapter: batch(statements) runs [{sql, params}] atomically
// and returns one row array per statement; first(sql, params) returns a row
// or null. Workers D1 and the node:sqlite test adapter both satisfy it.

export const SCHEMA_OWNER = `
CREATE TABLE IF NOT EXISTS projects (project_id TEXT PRIMARY KEY, owner TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS revisions (
  project_id TEXT NOT NULL, revision_id TEXT NOT NULL, html TEXT NOT NULL,
  PRIMARY KEY (project_id, revision_id));
CREATE TABLE IF NOT EXISTS publications (
  project_id TEXT PRIMARY KEY, owner TEXT NOT NULL, site_id TEXT NOT NULL UNIQUE,
  epoch INTEGER NOT NULL CHECK (epoch >= 0), desired_revision TEXT,
  confirmed_epoch INTEGER NOT NULL DEFAULT 0, confirmed_revision TEXT, confirmed_state TEXT);
CREATE TABLE IF NOT EXISTS publication_ops (
  op_key TEXT NOT NULL, owner TEXT NOT NULL, project_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('publish','unpublish')), revision_id TEXT,
  site_id TEXT NOT NULL, epoch INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','applied','superseded')),
  PRIMARY KEY (owner, op_key));
`;

export const SCHEMA_PROJECTION = `
CREATE TABLE IF NOT EXISTS public_sites (
  site_id TEXT PRIMARY KEY, epoch INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('live','revoked')),
  revision_id TEXT, html TEXT,
  CHECK ((state = 'live' AND html IS NOT NULL) OR (state = 'revoked' AND html IS NULL)));
`;

// Binds exactly the numbered parameters a statement uses (?1..?N), so one
// shared parameter list can serve every statement in a batch.
function stmt(sql, params) {
  const used = Math.max(0, ...[...sql.matchAll(/\?(\d+)/g)].map((m) => Number(m[1])));
  return { sql, params: params.slice(0, used) };
}

const KEY = /^[A-Za-z0-9_-]{16,128}$/;
const ID = /^[A-Za-z0-9_-]{1,128}$/;

export class PublicationError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function validate(owner, projectId, opKey, revisionId) {
  if (typeof owner !== "string" || !owner || owner.length > 256)
    throw new PublicationError("unauthenticated", "A verified owner is required.");
  if (!ID.test(projectId)) throw new PublicationError("invalid", "Invalid project.");
  if (!KEY.test(opKey)) throw new PublicationError("invalid", "Invalid operation key.");
  if (revisionId !== null && !ID.test(revisionId))
    throw new PublicationError("invalid", "Invalid revision.");
}

// Step 1 (owner store): record the operation and the new desired version.
// Returns the recorded operation; replaying the same key returns it unchanged.
export async function requestChange(
  db,
  { owner, projectId, opKey, kind, revisionId = null },
  newId,
) {
  if (kind !== "publish" && kind !== "unpublish")
    throw new PublicationError("invalid", "Invalid operation.");
  if (kind === "unpublish") revisionId = null;
  validate(owner, projectId, opKey, kind === "publish" ? revisionId : null);
  const site = newId();
  if (!ID.test(site)) throw Error("Invalid generated site ID");
  const owned = "EXISTS (SELECT 1 FROM projects WHERE project_id = ?2 AND owner = ?1)";
  const fresh = "NOT EXISTS (SELECT 1 FROM publication_ops WHERE owner = ?1 AND op_key = ?3)";
  const revisionOk =
    kind === "publish"
      ? "EXISTS (SELECT 1 FROM revisions WHERE project_id = ?2 AND revision_id = ?4)"
      : "EXISTS (SELECT 1 FROM publications WHERE project_id = ?2 AND owner = ?1)";
  const params = [owner, projectId, opKey, revisionId, site, kind];
  const results = await db.batch([
    // First publish only: allocate the stable site ID bound to the owner.
    stmt(
      `INSERT INTO publications (project_id, owner, site_id, epoch)
            SELECT ?2, ?1, ?5, 0 WHERE ?6 = 'publish' AND ${owned} AND ${fresh} AND ${revisionOk}
            ON CONFLICT (project_id) DO NOTHING`,
      params,
    ),
    stmt(
      `INSERT INTO publication_ops (op_key, owner, project_id, kind, revision_id, site_id, epoch, status)
            SELECT ?3, ?1, ?2, ?6, ?4, p.site_id, p.epoch + 1, 'pending'
            FROM publications p WHERE p.project_id = ?2 AND p.owner = ?1
              AND ${owned} AND ${fresh} AND ${revisionOk}`,
      params,
    ),
    stmt(
      `UPDATE publications SET epoch = epoch + 1, desired_revision = ?4
            WHERE project_id = ?2 AND owner = ?1 AND EXISTS (
              SELECT 1 FROM publication_ops o WHERE o.owner = ?1 AND o.op_key = ?3
                AND o.project_id = ?2 AND o.epoch = publications.epoch + 1)`,
      params,
    ),
    stmt(
      `SELECT op_key, project_id, kind, revision_id, site_id, epoch, status
            FROM publication_ops WHERE owner = ?1 AND op_key = ?3`,
      params,
    ),
  ]);
  const op = results.at(-1)?.[0];
  if (!op) {
    const project = await db.first("SELECT owner FROM projects WHERE project_id = ?1", [projectId]);
    // Same answer for "not yours" and "does not exist": no cross-tenant oracle.
    if (!project || project.owner !== owner)
      throw new PublicationError("not_found", "Project not found.");
    throw new PublicationError(
      kind === "publish" ? "revision_not_found" : "not_published",
      kind === "publish" ? "Revision not found." : "Nothing is published.",
    );
  }
  if (op.project_id !== projectId || op.kind !== kind || op.revision_id !== revisionId)
    throw new PublicationError("idempotency_conflict", "Operation key reused with other inputs.");
  return op;
}

// Step 2 (projection): epoch-fenced CAS. Idempotent; an older epoch never
// overwrites a newer row, so a stale publish cannot undo a tombstone.
export async function applyToProjection(projection, op, html) {
  if (op.kind === "publish" && typeof html !== "string")
    throw Error("Publish requires the revision document");
  const live = op.kind === "publish";
  const [, rows] = await projection.batch([
    stmt(
      `INSERT INTO public_sites (site_id, epoch, state, revision_id, html)
            VALUES (?1, ?2, ?3, ?4, ?5)
            ON CONFLICT (site_id) DO UPDATE SET epoch = excluded.epoch, state = excluded.state,
              revision_id = excluded.revision_id, html = excluded.html
            WHERE excluded.epoch > public_sites.epoch`,
      [op.site_id, op.epoch, live ? "live" : "revoked", op.revision_id, live ? html : null],
    ),
    stmt("SELECT epoch, state FROM public_sites WHERE site_id = ?1", [op.site_id]),
  ]);
  const row = rows?.[0];
  if (!row || row.epoch < op.epoch) throw Error("Projection did not record the operation");
  return row.epoch === op.epoch ? "applied" : "superseded";
}

// Step 3 (owner store): record the confirmed serving version. Monotonic.
export async function confirm(db, owner, op, outcome) {
  const status = outcome === "applied" ? "applied" : "superseded";
  const results = await db.batch([
    stmt(
      `UPDATE publication_ops SET status = ?3 WHERE owner = ?1 AND op_key = ?2 AND status = 'pending'`,
      [owner, op.op_key, status],
    ),
    stmt(
      `UPDATE publications SET confirmed_epoch = ?3, confirmed_revision = ?4, confirmed_state = ?5
            WHERE project_id = ?2 AND owner = ?1 AND confirmed_epoch < ?3 AND ?6 = 'applied'`,
      [
        owner,
        op.project_id,
        op.epoch,
        op.revision_id,
        op.kind === "publish" ? "live" : "revoked",
        status,
      ],
    ),
    stmt("SELECT status FROM publication_ops WHERE owner = ?1 AND op_key = ?2", [owner, op.op_key]),
  ]);
  return results.at(-1)?.[0]?.status;
}

// Full flow for one request. Callers that lose the response call this again
// with the same key; every step is idempotent, so that is the reconciliation.
export async function runChange(db, projection, request, newId = () => crypto.randomUUID()) {
  const op = await requestChange(db, request, newId);
  let html = null;
  if (op.kind === "publish") {
    const rev = await db.first(
      "SELECT html FROM revisions WHERE project_id = ?1 AND revision_id = ?2",
      [op.project_id, op.revision_id],
    );
    if (!rev) throw new PublicationError("revision_not_found", "Revision not found.");
    html = rev.html;
  }
  const outcome = await applyToProjection(projection, op, html);
  const status = await confirm(db, request.owner, op, outcome);
  return {
    siteId: op.site_id,
    epoch: op.epoch,
    kind: op.kind,
    status,
    // Only an applied publish is live; only an applied unpublish is removed.
    live: op.kind === "publish" && status === "applied",
    removed: op.kind === "unpublish" && status === "applied",
  };
}

// Public-only origin: reads the projection and nothing else.
export const PUBLIC_HEADERS = Object.freeze({
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex",
  "Cross-Origin-Resource-Policy": "same-origin",
});
export async function servePublic(projection, siteId, csp) {
  if (!ID.test(siteId ?? "")) return new Response("Not found", { status: 404 });
  const row = await projection.first("SELECT state, html FROM public_sites WHERE site_id = ?1", [
    siteId,
  ]);
  if (!row) return new Response("Not found", { status: 404 });
  if (row.state !== "live") return new Response("Gone", { status: 410 });
  return new Response(row.html, {
    status: 200,
    headers: { ...PUBLIC_HEADERS, "Content-Security-Policy": csp },
  });
}
