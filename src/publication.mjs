// V0.6 #62 publication core (offline design implementation, LW62-ARCH-02,
// revised for LW62-PUBLICATION-01).
//
// Two stores with separate trust:
//   - the owner store (Studio D1): projects, revisions, publication state and
//     operations. Only authenticated owner requests reach it.
//   - the public projection (a separate least-privilege database read by the
//     public-only origin): one row per stable site ID, holding the currently
//     served revision, a reversible tombstone ('revoked') or a permanent
//     founder takedown ('blocked'). It never holds owner identity.
//
// Rules:
//   - Every write is one atomic batch of single statements (D1 has no
//     interactive transactions); no step relies on changes(). Results are
//     read back explicitly.
//   - Ownership is read from projects on every mutation and replay, so an
//     ownership transfer fences the previous owner, including replays of
//     operations they recorded earlier.
//   - Each mutation names the publication epoch it was based on
//     (expectedEpoch, 0 before the first publish). A stale tab fails with
//     stale_version instead of silently overwriting a newer change.
//   - The owner store records the desired version and, separately, the
//     version confirmed as serving. An owner commit is never reported as a
//     live success, and neither is a historical operation: live/removed
//     describe the current projection row for this operation's epoch.
//   - Each change gets the next per-site epoch. The projection accepts a
//     write only when its epoch is newer and the row is not blocked (CAS), so
//     an older publish or repair can never resurrect a site after a newer
//     unpublish or takedown. Tombstones are rows, not deletions. An
//     equal-epoch replay verifies state, revision and content, not epoch
//     alone.
//   - Operations are idempotent by caller key plus fingerprint (project,
//     kind, revision, expected epoch). Reconciling a lost response means
//     replaying the same key; there is no blind retry with a new key.
//   - Removal is acknowledged only after the projection tombstone is applied.
//   - A founder takedown is permanent for the owner: it blocks the site and
//     every later owner publish or unpublish. Only a separate, audited founder
//     action (not implemented here) may lift it.
//   - The first publish allocates the stable, high-entropy site ID
//     server-side, inside the same batch that checks ownership and the
//     revision.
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
  project_id TEXT PRIMARY KEY, site_id TEXT NOT NULL UNIQUE,
  epoch INTEGER NOT NULL CHECK (epoch >= 0), desired_revision TEXT,
  taken_down INTEGER NOT NULL DEFAULT 0 CHECK (taken_down IN (0, 1)),
  confirmed_epoch INTEGER NOT NULL DEFAULT 0, confirmed_revision TEXT, confirmed_state TEXT);
CREATE TABLE IF NOT EXISTS publication_ops (
  op_key TEXT NOT NULL, owner TEXT NOT NULL, project_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('publish','unpublish')), revision_id TEXT,
  site_id TEXT NOT NULL, epoch INTEGER NOT NULL, expected_epoch INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','applied','superseded')),
  PRIMARY KEY (owner, op_key));
`;

export const SCHEMA_PROJECTION = `
CREATE TABLE IF NOT EXISTS public_sites (
  site_id TEXT PRIMARY KEY, epoch INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('live','revoked','blocked')),
  revision_id TEXT, html TEXT,
  CHECK ((state = 'live' AND html IS NOT NULL) OR (state <> 'live' AND html IS NULL)));
`;

// Binds exactly the numbered parameters a statement uses (?1..?N), so one
// shared parameter list can serve every statement in a batch.
function stmt(sql, params) {
  const used = Math.max(0, ...[...sql.matchAll(/\?(\d+)/g)].map((m) => Number(m[1])));
  return { sql, params: params.slice(0, used) };
}

const KEY = /^[A-Za-z0-9_-]{16,128}$/;
const ID = /^[A-Za-z0-9_-]{1,128}$/;
// Server-generated site IDs must be long enough to be unguessable.
const SITE = /^[A-Za-z0-9_-]{16,128}$/;
const MAX_DOCUMENT = 160000;
const is = (re, v) => typeof v === "string" && re.test(v);

export class PublicationError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

// Bounded structural check before anything reaches the public projection.
// The public origin still serves every document under a sandboxing CSP.
export function validDocument(html) {
  return (
    typeof html === "string" &&
    html.length <= MAX_DOCUMENT &&
    /^\s*<!doctype html>/i.test(html) &&
    /<\/html>\s*$/i.test(html)
  );
}

function validateRequest({ owner, projectId, opKey, kind, revisionId, expectedEpoch }) {
  if (typeof owner !== "string" || !owner || owner.length > 256)
    throw new PublicationError("unauthenticated", "A verified owner is required.");
  if (kind !== "publish" && kind !== "unpublish")
    throw new PublicationError("invalid", "Invalid operation.");
  if (!is(ID, projectId)) throw new PublicationError("invalid", "Invalid project.");
  if (!is(KEY, opKey)) throw new PublicationError("invalid", "Invalid operation key.");
  if (kind === "publish" && !is(ID, revisionId))
    throw new PublicationError("invalid", "Invalid revision.");
  if (!Number.isSafeInteger(expectedEpoch) || expectedEpoch < 0)
    throw new PublicationError("invalid", "Invalid expected version.");
}

const OWNED = "EXISTS (SELECT 1 FROM projects WHERE project_id = ?2 AND owner = ?1)";

// Step 1 (owner store): record the operation and the new desired version.
// Returns the recorded operation; replaying the same key returns it unchanged
// while the caller still owns the project.
export async function requestChange(db, request, newId) {
  validateRequest(request);
  const { owner, projectId, opKey, kind, expectedEpoch } = request;
  const revisionId = kind === "publish" ? request.revisionId : null;
  const site = newId();
  if (!is(SITE, site)) throw Error("Invalid generated site ID");
  const fresh = "NOT EXISTS (SELECT 1 FROM publication_ops WHERE owner = ?1 AND op_key = ?3)";
  const revisionOk =
    kind === "publish"
      ? "EXISTS (SELECT 1 FROM revisions WHERE project_id = ?2 AND revision_id = ?4)"
      : "1";
  const params = [owner, projectId, opKey, revisionId, site, kind, expectedEpoch];
  const results = await db.batch([
    // First publish only: allocate the stable site ID.
    stmt(
      `INSERT INTO publications (project_id, site_id, epoch)
            SELECT ?2, ?5, 0 WHERE ?6 = 'publish' AND ?7 = 0 AND ${OWNED} AND ${fresh} AND ${revisionOk}
            ON CONFLICT (project_id) DO NOTHING`,
      params,
    ),
    stmt(
      `INSERT INTO publication_ops
              (op_key, owner, project_id, kind, revision_id, site_id, epoch, expected_epoch, status)
            SELECT ?3, ?1, ?2, ?6, ?4, p.site_id, p.epoch + 1, ?7, 'pending'
            FROM publications p WHERE p.project_id = ?2 AND p.epoch = ?7 AND p.taken_down = 0
              AND ${OWNED} AND ${fresh} AND ${revisionOk}`,
      params,
    ),
    stmt(
      `UPDATE publications SET epoch = epoch + 1, desired_revision = ?4
            WHERE project_id = ?2 AND taken_down = 0 AND EXISTS (
              SELECT 1 FROM publication_ops o WHERE o.owner = ?1 AND o.op_key = ?3
                AND o.project_id = ?2 AND o.status = 'pending'
                AND o.epoch = publications.epoch + 1)`,
      params,
    ),
    // Replays only return an operation while its recorder still owns the project.
    stmt(
      `SELECT op_key, owner, project_id, kind, revision_id, site_id, epoch, expected_epoch, status
            FROM publication_ops WHERE owner = ?1 AND op_key = ?3 AND project_id = ?2 AND ${OWNED}`,
      params,
    ),
  ]);
  const op = results.at(-1)?.[0];
  if (!op) throw await explainRefusal(db, request);
  if (op.kind !== kind || op.revision_id !== revisionId || op.expected_epoch !== expectedEpoch)
    throw new PublicationError("idempotency_conflict", "Operation key reused with other inputs.");
  return op;
}

async function explainRefusal(db, { owner, projectId, opKey, kind, revisionId, expectedEpoch }) {
  const project = await db.first("SELECT owner FROM projects WHERE project_id = ?1", [projectId]);
  // Same answer for "not yours" and "does not exist": no cross-tenant oracle.
  if (!project || project.owner !== owner)
    return new PublicationError("not_found", "Project not found.");
  const used = await db.first(
    "SELECT project_id FROM publication_ops WHERE owner = ?1 AND op_key = ?2",
    [owner, opKey],
  );
  if (used) return new PublicationError("idempotency_conflict", "Operation key already used.");
  const pub = await db.first("SELECT epoch, taken_down FROM publications WHERE project_id = ?1", [
    projectId,
  ]);
  if (pub?.taken_down) return new PublicationError("taken_down", "This site was taken down.");
  if (kind === "unpublish" && (!pub || pub.epoch === 0))
    return new PublicationError("not_published", "Nothing is published.");
  if ((pub?.epoch ?? 0) !== expectedEpoch)
    return new PublicationError("stale_version", "The site changed since this page loaded.");
  if (kind === "publish") {
    const rev = await db.first(
      "SELECT 1 AS found FROM revisions WHERE project_id = ?1 AND revision_id = ?2",
      [projectId, revisionId],
    );
    if (!rev) return new PublicationError("revision_not_found", "Revision not found.");
  }
  return new PublicationError("unavailable", "Publishing is unavailable. Try again.");
}

const expectedState = (kind) => (kind === "publish" ? "live" : "revoked");

// Step 2 (projection): epoch-fenced CAS. Idempotent; an older epoch never
// overwrites a newer row and nothing overwrites a blocked row. Returns the
// outcome for this operation and the current row.
export async function applyToProjection(projection, op, html) {
  const live = op.kind === "publish";
  if (live && !validDocument(html))
    throw new PublicationError("invalid_document", "The page is not a complete HTML document.");
  const content = live ? html : null;
  const [, rows] = await projection.batch([
    stmt(
      `INSERT INTO public_sites (site_id, epoch, state, revision_id, html)
            VALUES (?1, ?2, ?3, ?4, ?5)
            ON CONFLICT (site_id) DO UPDATE SET epoch = excluded.epoch, state = excluded.state,
              revision_id = excluded.revision_id, html = excluded.html
            WHERE excluded.epoch > public_sites.epoch AND public_sites.state <> 'blocked'`,
      [op.site_id, op.epoch, expectedState(op.kind), op.revision_id, content],
    ),
    stmt(
      `SELECT epoch, state, revision_id, (html IS ?2) AS same_html
            FROM public_sites WHERE site_id = ?1`,
      [op.site_id, content],
    ),
  ]);
  const row = rows?.[0];
  if (!row) throw Error("Projection did not record the operation");
  if (row.epoch > op.epoch) return { outcome: "superseded", row };
  if (row.epoch === op.epoch) {
    if (
      row.state !== expectedState(op.kind) ||
      row.revision_id !== op.revision_id ||
      row.same_html !== 1
    )
      throw new PublicationError("integrity", "Projection disagrees with the recorded operation.");
    return { outcome: "applied", row };
  }
  // Only a blocked row at an older epoch can refuse a newer write, and
  // takedown advances the epoch first, so this is an integrity failure.
  throw new PublicationError("integrity", "Projection refused a newer operation.");
}

// Step 3 (owner store): record the confirmed serving version. Monotonic.
export async function confirm(db, op, outcome) {
  const status = outcome === "applied" ? "applied" : "superseded";
  const results = await db.batch([
    stmt(
      `UPDATE publication_ops SET status = ?3 WHERE owner = ?1 AND op_key = ?2 AND status = 'pending'`,
      [op.owner, op.op_key, status],
    ),
    stmt(
      `UPDATE publications SET confirmed_epoch = ?3, confirmed_revision = ?4, confirmed_state = ?5
            WHERE project_id = ?2 AND confirmed_epoch < ?3 AND ?6 = 'applied'
              AND EXISTS (SELECT 1 FROM projects WHERE project_id = ?2 AND owner = ?1)`,
      [op.owner, op.project_id, op.epoch, op.revision_id, expectedState(op.kind), status],
    ),
    stmt("SELECT status FROM publication_ops WHERE owner = ?1 AND op_key = ?2", [
      op.owner,
      op.op_key,
    ]),
  ]);
  return results.at(-1)?.[0]?.status;
}

// Full flow for one request. Callers that lose the response call this again
// with the same key; every step is idempotent, so that is the reconciliation.
export async function runChange(db, projection, request, newId = randomSiteId) {
  const op = await requestChange(db, request, newId);
  let html = null;
  if (op.kind === "publish") {
    // Fenced to the current owner, so a transfer between steps stops the apply.
    const rev = await db.first(
      `SELECT r.html FROM revisions r JOIN projects p ON p.project_id = r.project_id
            WHERE r.project_id = ?1 AND r.revision_id = ?2 AND p.owner = ?3`,
      [op.project_id, op.revision_id, request.owner],
    );
    if (!rev) throw new PublicationError("not_found", "Project not found.");
    html = rev.html;
  }
  const { outcome, row } = await applyToProjection(projection, op, html);
  const status = await confirm(db, op, outcome);
  const current = row.epoch === op.epoch;
  return {
    siteId: op.site_id,
    epoch: op.epoch,
    kind: op.kind,
    status,
    servingEpoch: row.epoch,
    // Current truth for this operation, not its history: a replayed older
    // operation reports neither live nor removed.
    live: op.kind === "publish" && current && row.state === "live",
    removed: op.kind === "unpublish" && current && row.state === "revoked",
  };
}

// Founder-only permanent takedown. Advances the epoch, blocks every later
// owner change and writes a blocked projection row that nothing overwrites.
// Idempotent: replaying it re-applies the same epoch.
export async function takedown(db, projection, actor, projectId, newId = randomSiteId) {
  if (actor?.role !== "founder")
    throw new PublicationError("forbidden", "Only the founder can take a site down.");
  if (!is(ID, projectId)) throw new PublicationError("invalid", "Invalid project.");
  const site = newId();
  if (!is(SITE, site)) throw Error("Invalid generated site ID");
  const results = await db.batch([
    // A never-published project still gets a blocked identity.
    stmt(
      `INSERT INTO publications (project_id, site_id, epoch)
            SELECT ?1, ?2, 0 WHERE EXISTS (SELECT 1 FROM projects WHERE project_id = ?1)
            ON CONFLICT (project_id) DO NOTHING`,
      [projectId, site],
    ),
    stmt(
      `UPDATE publications SET taken_down = 1, epoch = epoch + 1, desired_revision = NULL
            WHERE project_id = ?1 AND taken_down = 0`,
      [projectId],
    ),
    stmt("SELECT site_id, epoch, taken_down FROM publications WHERE project_id = ?1", [projectId]),
  ]);
  const pub = results.at(-1)?.[0];
  if (!pub) throw new PublicationError("not_found", "Project not found.");
  const [, rows] = await projection.batch([
    stmt(
      `INSERT INTO public_sites (site_id, epoch, state, revision_id, html)
            VALUES (?1, ?2, 'blocked', NULL, NULL)
            ON CONFLICT (site_id) DO UPDATE SET epoch = excluded.epoch, state = 'blocked',
              revision_id = NULL, html = NULL
            WHERE excluded.epoch > public_sites.epoch`,
      [pub.site_id, pub.epoch],
    ),
    stmt("SELECT epoch, state FROM public_sites WHERE site_id = ?1", [pub.site_id]),
  ]);
  const row = rows?.[0];
  if (!row || row.epoch !== pub.epoch || row.state !== "blocked")
    throw new PublicationError("integrity", "Takedown was not applied.");
  await db.batch([
    stmt(
      `UPDATE publications SET confirmed_epoch = ?2, confirmed_revision = NULL,
              confirmed_state = 'blocked'
            WHERE project_id = ?1 AND confirmed_epoch < ?2`,
      [projectId, pub.epoch],
    ),
  ]);
  return { siteId: pub.site_id, epoch: pub.epoch, blocked: true };
}

function randomSiteId() {
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_");
}

// Public-only origin: reads the projection and nothing else. Every response,
// including 404/410, carries the same no-store and isolation headers.
export const PUBLIC_HEADERS = Object.freeze({
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex",
  "Cross-Origin-Resource-Policy": "same-origin",
});
const plain = (body, status) =>
  new Response(body, {
    status,
    headers: {
      ...PUBLIC_HEADERS,
      "Content-Type": "text/plain; charset=utf-8",
      "Content-Security-Policy": "default-src 'none'",
    },
  });
export async function servePublic(projection, siteId, csp) {
  if (!is(SITE, siteId)) return plain("Not found", 404);
  const row = await projection.first("SELECT state, html FROM public_sites WHERE site_id = ?1", [
    siteId,
  ]);
  if (!row) return plain("Not found", 404);
  if (row.state !== "live") return plain("Gone", 410);
  return new Response(row.html, {
    status: 200,
    headers: {
      ...PUBLIC_HEADERS,
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": csp,
    },
  });
}
