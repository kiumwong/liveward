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
//     live success, and neither is a historical operation:
//     projectedLive/projectedRemoved describe the current projection row for
//     this operation's epoch.
//   - The projection is not the public address. "confirmed" means the
//     projection holds the change; "served" means the public origin was
//     checked and serves it (confirmServing). Only "served" may be shown to a
//     customer as Live or Unpublished (publicationStatus).
//   - The public page is built from the saved revision and validated BEFORE
//     anything is recorded, so an unpublishable page leaves nothing pending.
//     It must match the digest the customer reviewed. The built page is stored
//     with the operation, and every retry uses that copy, never a rebuild.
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
//   - A founder ownership transfer advances the epoch, supersedes pending
//     operations and fences the projection (transferOwnership). Deleting a
//     project is a takedown first: its publication and blocked projection row
//     are kept as the tombstone; only owner data may then be removed.
//   - A founder takedown is permanent for the owner: it blocks the site and
//     every later owner publish or unpublish. Only a separate, audited founder
//     action (not implemented here) may lift it.
//   - The first publish claims the site's address: a customer-chosen name
//     that is also its site ID. It is claimed in the same batch that checks
//     ownership and the revision, never changes, and is never given to another
//     project, because publication rows are kept after unpublish and deletion.
//     A name is a label, never authorization.
//   - A site slot is taken in that batch too, against limits the server
//     derives (the account's plan, and the pilot cap for all of Liveward). An
//     update reuses the slot. It is released only when removal was confirmed at
//     the public address. Unpublish and takedown never check a limit.
//   - Closing an account removes its sites as the system (closeAccountSites).
//     It isn't a takedown, but it is final for that owner: no later owner
//     change is accepted. The account's data may be erased only once every
//     removal was confirmed at the public address (accountSitesRemoved).
//   - The server finishes whatever was accepted (finishRecorded): a request
//     that dies between the two stores needs no customer action. It replays
//     only recorded operations and never creates one.
//
// `db` is an async adapter: batch(statements) runs [{sql, params}] atomically
// and returns one row array per statement; first(sql, params) returns a row
// or null. Workers D1 and the node:sqlite test adapter both satisfy it.

import { publicForms } from "./site-forms.mjs";

// Offline stand-ins for the private workspace. A real owner store supplies
// projects and revisions itself (see workspace/publication.mjs).
const SCHEMA_SOURCES = `
CREATE TABLE IF NOT EXISTS projects (project_id TEXT PRIMARY KEY, owner TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS revisions (
  project_id TEXT NOT NULL, revision_id TEXT NOT NULL, html TEXT NOT NULL,
  PRIMARY KEY (project_id, revision_id));
`;

export const SCHEMA_PUBLICATION = `
CREATE TABLE IF NOT EXISTS publications (
  project_id TEXT PRIMARY KEY, site_id TEXT NOT NULL UNIQUE,
  epoch INTEGER NOT NULL CHECK (epoch >= 0), desired_revision TEXT,
  taken_down INTEGER NOT NULL DEFAULT 0 CHECK (taken_down IN (0, 1)),
  confirmed_epoch INTEGER NOT NULL DEFAULT 0, confirmed_revision TEXT, confirmed_state TEXT,
  served_epoch INTEGER NOT NULL DEFAULT 0, served_revision TEXT, served_state TEXT,
  served_at INTEGER, closed_epoch INTEGER, job_at INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS publications_unfinished ON publications (job_at, project_id)
  WHERE confirmed_epoch < epoch;
CREATE INDEX IF NOT EXISTS publications_unserved ON publications (job_at, project_id)
  WHERE served_epoch < confirmed_epoch;
CREATE TABLE IF NOT EXISTS publication_ops (
  op_key TEXT NOT NULL, owner TEXT NOT NULL, project_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('publish','unpublish')), revision_id TEXT,
  site_id TEXT NOT NULL, epoch INTEGER NOT NULL, expected_epoch INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','applied','superseded')),
  artifact_digest TEXT, PRIMARY KEY (owner, op_key),
  CHECK ((kind = 'publish') = (artifact_digest IS NOT NULL)));
CREATE TABLE IF NOT EXISTS publication_artifacts (
  owner TEXT NOT NULL, op_key TEXT NOT NULL, project_id TEXT NOT NULL,
  epoch INTEGER NOT NULL, html TEXT NOT NULL, PRIMARY KEY (owner, op_key));
CREATE TABLE IF NOT EXISTS ownership_transfers (
  transfer_key TEXT PRIMARY KEY, project_id TEXT NOT NULL, from_owner TEXT NOT NULL,
  to_owner TEXT NOT NULL, site_id TEXT, epoch INTEGER,
  state TEXT NOT NULL CHECK (state IN ('new', 'recorded')));
CREATE TABLE IF NOT EXISTS publication_closures (
  owner TEXT PRIMARY KEY, closed_at INTEGER NOT NULL);
`;

export const SCHEMA_OWNER = SCHEMA_SOURCES + SCHEMA_PUBLICATION;

export const SCHEMA_PROJECTION = `
CREATE TABLE IF NOT EXISTS public_sites (
  site_id TEXT PRIMARY KEY, epoch INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('live','revoked','blocked')),
  revision_id TEXT, html TEXT, fenced_from INTEGER,
  CHECK ((state = 'live' AND html IS NOT NULL) OR (state <> 'live' AND html IS NULL)));
`;

// The forms on live pages, read by the forms service (docs/V0.6-forms.md).
// Written only for a page that has a working form, so publishing doesn't need
// this table while forms are off. A row counts only while its epoch is the
// site's live epoch, so nothing has to remove it.
export const SCHEMA_PUBLIC_FORMS = `
CREATE TABLE IF NOT EXISTS public_forms (
  form_id TEXT NOT NULL, form_no INTEGER NOT NULL, site_id TEXT NOT NULL,
  epoch INTEGER NOT NULL, fields TEXT NOT NULL, contact TEXT NOT NULL,
  PRIMARY KEY (form_id, form_no));
`;

// Binds exactly the numbered parameters a statement uses (?1..?N), so one
// shared parameter list can serve every statement in a batch.
function stmt(sql, params) {
  const used = Math.max(0, ...[...sql.matchAll(/\?(\d+)/g)].map((m) => Number(m[1])));
  return { sql, params: params.slice(0, used) };
}

const KEY = /^[A-Za-z0-9_-]{16,128}$/;
const ID = /^[A-Za-z0-9_-]{1,128}$/;
// Addresses stay valid as a DNS label, so they can move to a domain later.
// Single hyphens only, which also rules out "xn--" names.
const ADDRESS = /^(?=.{3,63}$)[a-z0-9]+(?:-[a-z0-9]+)*$/;
const RESERVED = new Set(
  (
    "404 abuse account accounts admin api app assets auth billing blog cdn dashboard dev docs " +
    "email ftp help index legal liveward login mail news ops postmaster pricing privacy root " +
    "secure security signin signup sites ssl staging static status studio support terms test " +
    "webmaster webmail www"
  ).split(" "),
);
export const validAddress = (name) => is(ADDRESS, name) && !RESERVED.has(name);
// A saved page may use all of its own limit (160,000, workspace/document.mjs).
// Publishing then adds the badge, the form's wiring and notices, and the icon,
// so the public page needs more room or a full page could never be published.
export const MAX_PUBLIC_CHARS = 200000;
// A character takes at most three UTF-8 bytes. Use this wherever bytes are counted.
export const MAX_PUBLIC_BYTES = MAX_PUBLIC_CHARS * 3;
const DIGEST = /^[0-9a-f]{64}$/;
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
    html.length <= MAX_PUBLIC_CHARS &&
    /^\s*<!doctype html>/i.test(html) &&
    /<\/html>\s*$/i.test(html)
  );
}

// Identity of a built page: what the review screen shows and publish confirms.
export async function artifactDigest(html) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(html));
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Builds and validates the public page for one saved revision the caller owns.
// Read-only: the review screen uses it, and requestChange repeats it before
// recording. `build(html, { owner, projectId, revisionId })` returns the public
// page or throws PublicationError.
// Returns null when the caller has no such project or revision.
export async function prepareArtifact(
  db,
  { owner, projectId, revisionId, form },
  build = (h) => h,
) {
  const rev = await db.first(
    `SELECT r.html FROM revisions r JOIN projects p ON p.project_id = r.project_id
            WHERE r.project_id = ?1 AND r.revision_id = ?2 AND p.owner = ?3`,
    [projectId, revisionId, owner],
  );
  if (!rev) return null;
  const html = await build(rev.html, { owner, projectId, revisionId, ...(form && { form }) });
  if (!validDocument(html))
    throw new PublicationError("invalid_document", "The page is not a complete HTML document.");
  return { html, digest: await artifactDigest(html) };
}

function validateRequest(request) {
  const { owner, projectId, opKey, kind, revisionId, expectedEpoch, reviewedDigest } = request;
  const first = kind === "publish" && expectedEpoch === 0;
  if (typeof owner !== "string" || !owner || owner.length > 256)
    throw new PublicationError("unauthenticated", "A verified owner is required.");
  if (kind !== "publish" && kind !== "unpublish")
    throw new PublicationError("invalid", "Invalid operation.");
  if (!is(ID, projectId)) throw new PublicationError("invalid", "Invalid project.");
  if (!is(KEY, opKey)) throw new PublicationError("invalid", "Invalid operation key.");
  if (kind === "publish" && !is(ID, revisionId))
    throw new PublicationError("invalid", "Invalid revision.");
  if (kind === "publish" && !is(DIGEST, reviewedDigest))
    throw new PublicationError("invalid", "Invalid reviewed page.");
  if (!Number.isSafeInteger(expectedEpoch) || expectedEpoch < 0)
    throw new PublicationError("invalid", "Invalid expected version.");
  if (first && !validAddress(request.address))
    throw new PublicationError("invalid_address", "Choose a different website address.");
  if (!first && request.address !== undefined)
    throw new PublicationError("address_fixed", "A website address can't be changed.");
}

// Limits come from the server (plan and hosting cap), never from the request.
function checkedLimits(limits) {
  const { accountSites, totalSites } = limits ?? {};
  for (const n of [accountSites, totalSites])
    if (!Number.isSafeInteger(n) || n < 0)
      throw new PublicationError("unavailable", "Publishing is unavailable. Try again.");
  return [accountSites, totalSites];
}

// A site holds a slot from the moment a publish is accepted until its removal
// was confirmed at the public address.
export const HOLDS =
  "x.epoch > 0 AND NOT (x.served_epoch = x.epoch AND x.served_state IN ('revoked', 'blocked'))";
const ACCOUNT_SITES = `(SELECT COUNT(*) FROM publications x JOIN projects y
              ON y.project_id = x.project_id WHERE y.owner = ?1 AND ${HOLDS})`;
const TOTAL_SITES = `(SELECT COUNT(*) FROM publications x WHERE ${HOLDS})`;
const HOLDS_OWN = `EXISTS (SELECT 1 FROM publications x WHERE x.project_id = ?2 AND ${HOLDS})`;

const CLOSED = "EXISTS (SELECT 1 FROM publication_closures WHERE owner = ?1)";
const OWNED = `(EXISTS (SELECT 1 FROM projects WHERE project_id = ?2 AND owner = ?1) AND NOT ${CLOSED})`;

// Step 1 (owner store): record the operation and the new desired version.
// Returns the recorded operation; replaying the same key returns it unchanged
// while the caller still owns the project. A replay never rebuilds the page.
// `limits` ({ accountSites, totalSites }) is required to publish.
export async function requestChange(db, request, { build, limits } = {}) {
  validateRequest(request);
  const { owner, projectId, opKey, kind, expectedEpoch } = request;
  const revisionId = kind === "publish" ? request.revisionId : null;
  const digest = kind === "publish" ? request.reviewedDigest : null;
  const site = request.address ?? null;
  const [accountSites, totalSites] = kind === "publish" ? checkedLimits(limits) : [null, null];
  let html = null;
  if (kind === "publish") {
    const known = await db.first(
      "SELECT 1 AS found FROM publication_ops WHERE owner = ?1 AND op_key = ?2",
      [owner, opKey],
    );
    const built = known ? null : await prepareArtifact(db, request, build);
    if (built && built.digest !== digest)
      throw new PublicationError("review_changed", "The page changed since it was reviewed.");
    html = built?.html ?? null;
  }
  const fresh = "NOT EXISTS (SELECT 1 FROM publication_ops WHERE owner = ?1 AND op_key = ?3)";
  const revisionOk =
    kind === "publish"
      ? "?9 IS NOT NULL AND EXISTS (SELECT 1 FROM revisions WHERE project_id = ?2 AND revision_id = ?4)"
      : "1";
  const slotOk =
    kind === "publish"
      ? `(${HOLDS_OWN} OR (${ACCOUNT_SITES} < ?10 AND ${TOTAL_SITES} < ?11))`
      : "1";
  const params = [
    owner,
    projectId,
    opKey,
    revisionId,
    site,
    kind,
    expectedEpoch,
    digest,
    html,
    accountSites,
    totalSites,
  ];
  const results = await db.batch([
    // First publish only: claim the address.
    stmt(
      `INSERT INTO publications (project_id, site_id, epoch)
            SELECT ?2, ?5, 0 WHERE ?6 = 'publish' AND ?7 = 0 AND ${OWNED} AND ${fresh} AND ${revisionOk}
              AND ${slotOk} AND NOT EXISTS (SELECT 1 FROM publications WHERE site_id = ?5)
            ON CONFLICT (project_id) DO NOTHING`,
      params,
    ),
    stmt(
      `INSERT INTO publication_ops
              (op_key, owner, project_id, kind, revision_id, site_id, epoch, expected_epoch, status,
               artifact_digest)
            SELECT ?3, ?1, ?2, ?6, ?4, p.site_id, p.epoch + 1, ?7, 'pending', ?8
            FROM publications p WHERE p.project_id = ?2 AND p.epoch = ?7 AND p.taken_down = 0
              AND ${OWNED} AND ${fresh} AND ${revisionOk} AND ${slotOk}`,
      params,
    ),
    // The exact page this operation publishes, written only with the operation.
    stmt(
      `INSERT INTO publication_artifacts (owner, op_key, project_id, epoch, html)
            SELECT o.owner, o.op_key, o.project_id, o.epoch, ?9 FROM publication_ops o
            WHERE o.owner = ?1 AND o.op_key = ?3 AND o.project_id = ?2 AND o.status = 'pending'
              AND o.artifact_digest = ?8 AND ?9 IS NOT NULL
            ON CONFLICT (owner, op_key) DO NOTHING`,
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
      `SELECT op_key, owner, project_id, kind, revision_id, site_id, epoch, expected_epoch, status,
              artifact_digest
            FROM publication_ops WHERE owner = ?1 AND op_key = ?3 AND project_id = ?2 AND ${OWNED}`,
      params,
    ),
  ]);
  const op = results.at(-1)?.[0];
  if (!op) throw await explainRefusal(db, request, [accountSites, totalSites]);
  if (
    op.kind !== kind ||
    op.revision_id !== revisionId ||
    op.expected_epoch !== expectedEpoch ||
    op.artifact_digest !== digest ||
    (site !== null && op.site_id !== site)
  )
    throw new PublicationError("idempotency_conflict", "Operation key reused with other inputs.");
  return op;
}

async function explainRefusal(db, request, [accountSites, totalSites]) {
  const { owner, projectId, opKey, kind, revisionId, expectedEpoch, address } = request;
  const project = await db.first("SELECT owner FROM projects WHERE project_id = ?1", [projectId]);
  // Same answer for "not yours" and "does not exist": no cross-tenant oracle.
  if (!project || project.owner !== owner)
    return new PublicationError("not_found", "Project not found.");
  if (await db.first(`SELECT ${CLOSED} AS closed`, [owner]).then((row) => row?.closed))
    return new PublicationError("account_closed", "This account is closed.");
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
    if (
      address !== undefined &&
      (await db.first("SELECT 1 AS found FROM publications WHERE site_id = ?1", [address]))
    )
      return new PublicationError("address_taken", "That website address is taken.");
    const { sql, params } = stmt(
      `SELECT ${HOLDS_OWN} AS own, ${ACCOUNT_SITES} AS account, ${TOTAL_SITES} AS total`,
      [owner, projectId],
    );
    const use = await db.first(sql, params);
    if (!use.own && use.account >= accountSites)
      return new PublicationError("site_limit", "Your plan's live website limit is reached.");
    if (!use.own && use.total >= totalSites)
      return new PublicationError("publishing_full", "Publishing is full right now.");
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
              revision_id = excluded.revision_id, html = excluded.html, fenced_from = NULL
            WHERE excluded.epoch > public_sites.epoch AND public_sites.state <> 'blocked'`,
      [op.site_id, op.epoch, expectedState(op.kind), op.revision_id, content],
    ),
    stmt(
      `SELECT epoch, state, revision_id, (html IS ?2) AS same_html
            FROM public_sites WHERE site_id = ?1`,
      [op.site_id, content],
    ),
    ...(live ? publicForms(html) : []).map(({ formId, no, fields, contact }) =>
      stmt(
        `INSERT INTO public_forms (form_id, form_no, site_id, epoch, fields, contact)
            SELECT ?1, ?2, ?3, ?4, ?5, ?6 WHERE EXISTS (SELECT 1 FROM public_sites
              WHERE site_id = ?3 AND epoch = ?4 AND state = 'live')
            ON CONFLICT (form_id, form_no) DO UPDATE SET site_id = excluded.site_id,
              epoch = excluded.epoch, fields = excluded.fields, contact = excluded.contact`,
        [formId, no, op.site_id, op.epoch, fields, contact],
      ),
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
      `UPDATE publication_ops SET status = ?3 WHERE owner = ?1 AND op_key = ?2 AND status = 'pending'
              AND EXISTS (SELECT 1 FROM projects p, publication_ops o
                WHERE o.owner = ?1 AND o.op_key = ?2 AND p.project_id = o.project_id AND p.owner = ?1)`,
      [op.owner, op.op_key, status],
    ),
    stmt(
      `UPDATE publications SET confirmed_epoch = ?3, confirmed_revision = ?4, confirmed_state = ?5
            WHERE project_id = ?2 AND confirmed_epoch < ?3 AND ?6 = 'applied'
              AND EXISTS (SELECT 1 FROM projects WHERE project_id = ?2 AND owner = ?1)`,
      [op.owner, op.project_id, op.epoch, op.revision_id, expectedState(op.kind), status],
    ),
    // Once the projection holds a newer change, older operations can only be
    // superseded, so their stored pages are no longer needed.
    stmt(
      `DELETE FROM publication_artifacts WHERE project_id = ?1 AND epoch <
              (SELECT confirmed_epoch FROM publications WHERE project_id = ?1)`,
      [op.project_id],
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
//
// The reply separates history from the present (LW62-PUBLICATION-02):
//   - status: this operation's recorded outcome (applied/superseded);
//   - observed: a fresh projection read taken AFTER confirmation, with its
//     epoch and time. projectedLive/projectedRemoved are derived from it only, and are null
//     ("unknown") when that read fails. They describe that observation, not
//     a guarantee about later moments, and say nothing about the public
//     address: see confirmServing and publicationStatus.
export async function runChange(db, projection, request, options) {
  return applyRecorded(db, projection, await requestChange(db, request, options));
}

// Steps 2 and 3 for an operation that is already recorded.
async function applyRecorded(db, projection, op) {
  // Ownership fence at the cross-store handoff, for publish and unpublish:
  // the recorder must still own the project immediately before the apply.
  // transferOwnership() also advances the epoch and fences the projection,
  // so an apply that slips past this check is superseded or frozen there.
  let html = null;
  if (op.kind === "publish") {
    const stored = await db.first(
      `SELECT a.html FROM projects p LEFT JOIN publication_artifacts a
              ON a.owner = p.owner AND a.op_key = ?2 AND a.project_id = p.project_id
            WHERE p.project_id = ?1 AND p.owner = ?3`,
      [op.project_id, op.op_key, op.owner],
    );
    if (!stored) throw new PublicationError("not_found", "Project not found.");
    html = stored.html;
    if (html !== null && (await artifactDigest(html)) !== op.artifact_digest)
      throw new PublicationError("integrity", "The stored page does not match the operation.");
  } else {
    const owned = await db.first(
      "SELECT 1 AS owned FROM projects WHERE project_id = ?1 AND owner = ?2",
      [op.project_id, op.owner],
    );
    if (!owned) throw new PublicationError("not_found", "Project not found.");
  }
  const outcome =
    op.kind === "publish" && html === null
      ? await prunedOutcome(projection, op)
      : (await applyToProjection(projection, op, html)).outcome;
  const status = await confirm(db, op, outcome);
  const observed = await observe(projection, op.site_id);
  const current = observed && observed.epoch === op.epoch;
  return {
    siteId: op.site_id,
    epoch: op.epoch,
    kind: op.kind,
    status,
    observed,
    servingEpoch: observed ? observed.epoch : null,
    projectedLive: observed ? op.kind === "publish" && current && observed.state === "live" : null,
    projectedRemoved: observed
      ? op.kind === "unpublish" && current && observed.state === "revoked"
      : null,
  };
}

// A page is pruned only after a newer change reached the projection.
async function prunedOutcome(projection, op) {
  const row = await projection.first("SELECT epoch FROM public_sites WHERE site_id = ?1", [
    op.site_id,
  ]);
  if (!(row?.epoch > op.epoch))
    throw new PublicationError("integrity", "The stored page is missing.");
  return "superseded";
}

async function observe(projection, siteId) {
  try {
    const row = await projection.first("SELECT epoch, state FROM public_sites WHERE site_id = ?1", [
      siteId,
    ]);
    if (!row || !Number.isSafeInteger(row.epoch) || typeof row.state !== "string") return null;
    return { epoch: row.epoch, state: row.state, at: Date.now() };
  } catch {
    return null;
  }
}

// Step 4 (owner store): record what the public address was checked to serve.
// Runs after a deploy, for any change the projection holds, including
// transfers and takedowns. `check({ siteId, epoch, state })` is the hosting
// layer's evidence (siteServing in static-sites.mjs) and must resolve to
// { state: "confirmed" | "pending" | "unknown", at }. Monotonic and
// idempotent; it never dispatches a publish or an upload. Returns the
// evidence state.
export async function confirmServing(db, projectId, check) {
  if (!is(ID, projectId)) throw new PublicationError("invalid", "Invalid project.");
  const pub = await db.first("SELECT * FROM publications WHERE project_id = ?1", [projectId]);
  if (!pub) throw new PublicationError("not_found", "Project not found.");
  if (pub.confirmed_epoch === 0) return "pending";
  if (pub.served_epoch >= pub.confirmed_epoch) return "confirmed";
  const evidence = await check({
    siteId: pub.site_id,
    epoch: pub.confirmed_epoch,
    state: pub.confirmed_state,
  });
  if (evidence?.state !== "confirmed") return evidence?.state === "pending" ? "pending" : "unknown";
  await db.batch([
    stmt(
      `UPDATE publications SET served_epoch = ?2, served_revision = ?3, served_state = ?4,
              served_at = ?5
            WHERE project_id = ?1 AND served_epoch < ?2`,
      [projectId, pub.confirmed_epoch, pub.confirmed_revision, pub.confirmed_state, evidence.at],
    ),
  ]);
  return "confirmed";
}

// What the owner may be told. Read-only. "live" and "unpublished" require a
// checked public address for the latest change; otherwise the change is still
// publishing, updating or removing, or its outcome is unconfirmed. `check` is
// the same evidence function; it is asked only while a change is unsettled,
// so another customer's deploy never changes a settled site's status.
export async function publicationStatus(db, { owner, projectId }, check) {
  if (typeof owner !== "string" || !owner)
    throw new PublicationError("unauthenticated", "A verified owner is required.");
  if (!is(ID, projectId)) throw new PublicationError("invalid", "Invalid project.");
  const row = await db.first(
    `SELECT p.owner AS project_owner, pub.* FROM projects p
            LEFT JOIN publications pub ON pub.project_id = p.project_id
            WHERE p.project_id = ?1 AND p.owner = ?2`,
    [projectId, owner],
  );
  if (!row) throw new PublicationError("not_found", "Project not found.");
  if (!row.site_id)
    return { status: "not_published", epoch: 0, lastConfirmed: null, settled: true };
  const settled = row.served_epoch === row.epoch;
  const base = {
    epoch: row.epoch,
    siteId: row.site_id,
    settled,
    // The last state checked at the public address, not a claim about now.
    lastConfirmed: row.served_epoch
      ? { state: row.served_state, revisionId: row.served_revision, at: row.served_at }
      : null,
  };
  if (row.taken_down) return { ...base, status: "taken_down" };
  if (settled) return { ...base, status: row.served_state === "live" ? "live" : "unpublished" };
  const evidence = check
    ? await check({
        siteId: row.site_id,
        epoch: row.confirmed_epoch,
        state: row.confirmed_state,
      })
    : null;
  if (evidence?.state === "unknown") return { ...base, status: "unconfirmed" };
  if (row.desired_revision === null) return { ...base, status: "removing" };
  return { ...base, status: row.served_state === "live" ? "updating" : "publishing" };
}

// What the server recorded for one operation, for a caller that lost the
// response. Read-only. null means this owner has no such operation for the
// project, so sending the same operation again is safe.
export async function operationStatus(db, { owner, projectId, opKey }) {
  if (typeof owner !== "string" || !owner)
    throw new PublicationError("unauthenticated", "A verified owner is required.");
  if (!is(ID, projectId)) throw new PublicationError("invalid", "Invalid project.");
  if (!is(KEY, opKey)) throw new PublicationError("invalid", "Invalid operation key.");
  const row = await db.first(
    `SELECT o.kind, o.epoch, o.status FROM projects p LEFT JOIN publication_ops o
            ON o.project_id = p.project_id AND o.owner = p.owner AND o.op_key = ?3
            WHERE p.project_id = ?1 AND p.owner = ?2`,
    [projectId, owner, opKey],
  );
  if (!row) throw new PublicationError("not_found", "Project not found.");
  return row.kind ? { kind: row.kind, epoch: row.epoch, status: row.status } : null;
}

// Founder-only ownership transfer (also the first step of deleting a
// project's owner). Each transfer has a durable identity, transferKey, and
// an immutable fence epoch recorded with it (LW62-PUBLICATION-04).
//
// In one owner-store batch a new key records the transfer at the project's
// next epoch, moves ownership, advances the publication epoch and marks every
// pending operation superseded, so pending publishes, unpublishes and their
// confirmations from the previous owner can no longer advance anything. It
// then raises the projection row to the recorded epoch without changing what
// is served, so a stale apply that arrives later is superseded. An apply that
// won the race before the fence stays served and is recorded as the
// confirmed state. Not acknowledged until the projection fence is applied.
//
// Replaying the same key is the reconciliation. It changes nothing in the
// owner store and fences at the epoch recorded with the transfer, never the
// project's current epoch, so a newer publication change that followed the
// transfer keeps its desired, served and confirmed records.
export async function transferOwnership(db, projection, actor, projectId, newOwner, transferKey) {
  if (actor?.role !== "founder")
    throw new PublicationError("forbidden", "Only the founder can transfer a project.");
  if (!is(ID, projectId)) throw new PublicationError("invalid", "Invalid project.");
  if (typeof newOwner !== "string" || !newOwner || newOwner.length > 256)
    throw new PublicationError("invalid", "Invalid owner.");
  if (!is(KEY, transferKey)) throw new PublicationError("invalid", "Invalid transfer key.");
  const fresh =
    "EXISTS (SELECT 1 FROM ownership_transfers WHERE transfer_key = ?3 AND state = 'new')";
  // A closed account's sites are being removed, and a takedown must reach the
  // projection before anything may freeze what it serves.
  const transferable = `NOT EXISTS (SELECT 1 FROM publication_closures c WHERE c.owner IN (p.owner, ?2))
              AND NOT (COALESCE(pub.taken_down, 0) = 1 AND pub.confirmed_state IS NOT 'blocked')`;
  const params = [projectId, newOwner, transferKey];
  const results = await db.batch([
    stmt(
      `INSERT INTO ownership_transfers
              (transfer_key, project_id, from_owner, to_owner, site_id, epoch, state)
            SELECT ?3, ?1, p.owner, ?2, pub.site_id, pub.epoch + 1, 'new'
            FROM projects p LEFT JOIN publications pub ON pub.project_id = p.project_id
            WHERE p.project_id = ?1 AND p.owner <> ?2 AND ${transferable}
            ON CONFLICT (transfer_key) DO NOTHING`,
      params,
    ),
    stmt(
      `UPDATE publication_ops SET status = 'superseded'
            WHERE project_id = ?1 AND status = 'pending' AND ${fresh}`,
      params,
    ),
    stmt(`UPDATE publications SET epoch = epoch + 1 WHERE project_id = ?1 AND ${fresh}`, params),
    stmt(`UPDATE projects SET owner = ?2 WHERE project_id = ?1 AND ${fresh}`, params),
    stmt(
      "UPDATE ownership_transfers SET state = 'recorded' WHERE transfer_key = ?3 AND state = 'new'",
      params,
    ),
    stmt(
      `SELECT project_id, to_owner, site_id, epoch FROM ownership_transfers
            WHERE transfer_key = ?3`,
      params,
    ),
  ]);
  const transfer = results.at(-1)?.[0];
  if (!transfer) {
    const project = await db.first("SELECT owner FROM projects WHERE project_id = ?1", [projectId]);
    if (project?.owner === newOwner)
      throw new PublicationError("already_owner", "The project already has that owner.");
    if (project)
      throw new PublicationError("not_transferable", "Finish removing the site or account first.");
    throw new PublicationError("not_found", "Project not found.");
  }
  if (transfer.project_id !== projectId || transfer.to_owner !== newOwner)
    throw new PublicationError("idempotency_conflict", "Transfer key reused with other inputs.");
  return { owner: newOwner, transferKey, ...(await fenceTransfer(db, projection, transfer)) };
}

// The projection half of a recorded transfer.
async function fenceTransfer(db, projection, transfer) {
  const base = { siteId: transfer.site_id, epoch: transfer.epoch };
  if (!transfer.site_id) return { ...base, fenced: true, frozen: null, supersededBy: null };
  const [, rows] = await projection.batch([
    // A durable fence row at the transfer's own epoch. An existing row keeps
    // what it serves and records the epoch it was served from (fenced_from),
    // so pre-fence results stay distinguishable. A reserved site with no row
    // yet gets a non-serving tombstone at the fence epoch. A row already at a
    // later epoch belongs to a newer change and is left alone.
    stmt(
      `INSERT INTO public_sites (site_id, epoch, state, revision_id, html, fenced_from)
            VALUES (?1, ?2, 'revoked', NULL, NULL, NULL)
            ON CONFLICT (site_id) DO UPDATE SET fenced_from = public_sites.epoch, epoch = excluded.epoch
            WHERE public_sites.epoch < excluded.epoch`,
      [transfer.site_id, transfer.epoch],
    ),
    stmt("SELECT epoch, state, revision_id, fenced_from FROM public_sites WHERE site_id = ?1", [
      transfer.site_id,
    ]),
  ]);
  const served = rows?.[0];
  if (!served || !Number.isSafeInteger(served.epoch) || served.epoch < transfer.epoch)
    throw new PublicationError("integrity", "Transfer fence was not applied.");
  if (served.epoch > transfer.epoch)
    // A newer change already passed the fence; its own flow confirms it.
    return { ...base, fenced: true, frozen: null, supersededBy: served.epoch };
  await db.batch([
    stmt(
      `UPDATE publications SET confirmed_epoch = ?2, confirmed_revision = ?3, confirmed_state = ?4
            WHERE project_id = ?1 AND confirmed_epoch < ?2`,
      [transfer.project_id, transfer.epoch, served.revision_id, served.state],
    ),
  ]);
  return {
    ...base,
    fenced: true,
    // What the fence froze: the state served and the epoch it came from
    // (null when nothing had been served before the fence).
    frozen: { state: served.state, revisionId: served.revision_id, fromEpoch: served.fenced_from },
    supersededBy: null,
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
  if (!is(ADDRESS, site)) throw Error("Invalid generated site ID");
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
    stmt("SELECT project_id, site_id, epoch FROM publications WHERE project_id = ?1", [projectId]),
  ]);
  const pub = results.at(-1)?.[0];
  if (!pub) throw new PublicationError("not_found", "Project not found.");
  await applyRemoval(db, projection, pub, "blocked");
  return { siteId: pub.site_id, epoch: pub.epoch, blocked: true };
}

// The projection half of a recorded takedown ("blocked") or account closure
// ("revoked"), then its confirmation. Idempotent at the recorded epoch.
async function applyRemoval(db, projection, pub, state) {
  const [, rows] = await projection.batch([
    stmt(
      `INSERT INTO public_sites (site_id, epoch, state, revision_id, html)
            VALUES (?1, ?2, ?3, NULL, NULL)
            ON CONFLICT (site_id) DO UPDATE SET epoch = excluded.epoch, state = excluded.state,
              revision_id = NULL, html = NULL, fenced_from = NULL
            WHERE excluded.epoch > public_sites.epoch
              AND (excluded.state = 'blocked' OR public_sites.state <> 'blocked')`,
      [pub.site_id, pub.epoch, state],
    ),
    stmt("SELECT epoch, state FROM public_sites WHERE site_id = ?1", [pub.site_id]),
  ]);
  const row = rows?.[0];
  if (!row || row.epoch !== pub.epoch || row.state !== state)
    throw new PublicationError("integrity", "The removal was not applied.");
  await db.batch([
    stmt(
      `UPDATE publications SET confirmed_epoch = ?2, confirmed_revision = NULL,
              confirmed_state = ?3
            WHERE project_id = ?1 AND confirmed_epoch < ?2`,
      [pub.project_id, pub.epoch, state],
    ),
    stmt("DELETE FROM publication_artifacts WHERE project_id = ?1 AND epoch < ?2", [
      pub.project_id,
      pub.epoch,
    ]),
  ]);
}

// Removes every site of a closed account, on the server's authority. Call it
// once the account's sessions are revoked, and again until `ready` is true.
// One owner-store batch closes the account to further publishing, supersedes
// its pending operations and records a removal for each site that is or may
// become public. A site already removed, or taken down by the founder, is left
// as it is. Then at most `limit` removals are applied; the rest, and any that
// fail, stay recorded for this function or finishRecorded to finish.
// `ready` is accountSitesRemoved: only then may the account's data be erased.
export async function closeAccountSites(
  db,
  projection,
  actor,
  owner,
  { limit = FINISH_PER_RUN, now = Date.now } = {},
) {
  if (actor?.role !== "system")
    throw new PublicationError("forbidden", "Only the server can close an account's sites.");
  if (typeof owner !== "string" || !owner || owner.length > 256)
    throw new PublicationError("invalid", "Invalid owner.");
  const mine = "project_id IN (SELECT project_id FROM projects WHERE owner = ?1)";
  const results = await db.batch([
    stmt(
      "INSERT INTO publication_closures (owner, closed_at) VALUES (?1, ?2) ON CONFLICT DO NOTHING",
      [owner, now()],
    ),
    stmt(`UPDATE publication_ops SET status = 'superseded' WHERE status = 'pending' AND ${mine}`, [
      owner,
    ]),
    stmt(
      `UPDATE publications AS x SET epoch = epoch + 1, closed_epoch = epoch + 1,
              desired_revision = NULL
            WHERE ${mine} AND taken_down = 0 AND closed_epoch IS NULL AND ${HOLDS}`,
      [owner],
    ),
    stmt(
      `SELECT project_id FROM publications WHERE ${mine} AND confirmed_epoch < epoch
            ORDER BY job_at, project_id LIMIT ?2`,
      [owner, limit],
    ),
  ]);
  const { failed } = await finishEach(db, projection, results.at(-1), now);
  return { ready: await accountSitesRemoved(db, owner), failed };
}

// Sites this account holds a slot for, so a limit can be explained before the
// customer starts. requestChange is what enforces it.
export async function accountSites(db, owner) {
  const row = await db.first(`SELECT ${ACCOUNT_SITES} AS sites`, [owner]);
  return row.sites;
}

// True once the account is closed and none of its sites can still be public.
// Read it before deleting the account's projects: they are how its sites are
// found.
export async function accountSitesRemoved(db, owner) {
  const row = await db.first(`SELECT ${CLOSED} AS closed, ${ACCOUNT_SITES} AS sites`, [owner]);
  return row?.closed === 1 && row.sites === 0;
}

// Last step of erasing a closed account, after its projects are deleted:
// removes its ID from the publication records. The publication rows stay,
// without an owner, so an address is never given to anyone else. Does nothing
// while the account is open or still has projects. Returns whether it is done.
export async function forgetAccount(db, owner) {
  const ready = `${CLOSED} AND NOT EXISTS (SELECT 1 FROM projects WHERE owner = ?1)`;
  const results = await db.batch([
    stmt(`DELETE FROM publication_artifacts WHERE owner = ?1 AND ${ready}`, [owner]),
    stmt(`DELETE FROM publication_ops WHERE owner = ?1 AND ${ready}`, [owner]),
    stmt(`UPDATE ownership_transfers SET from_owner = '' WHERE from_owner = ?1 AND ${ready}`, [
      owner,
    ]),
    stmt(`UPDATE ownership_transfers SET to_owner = '' WHERE to_owner = ?1 AND ${ready}`, [owner]),
    stmt(`DELETE FROM publication_closures WHERE owner = ?1 AND ${ready}`, [owner]),
    stmt(
      `SELECT EXISTS (SELECT 1 FROM projects WHERE owner = ?1) OR ${CLOSED}
              OR EXISTS (SELECT 1 FROM publication_ops WHERE owner = ?1) AS remains`,
      [owner],
    ),
  ]);
  return results.at(-1)?.[0]?.remains === 0;
}

// Sites handled per call. D1 allows a Worker invocation on the free plan a
// limited number of queries, and a deploy uses most of them, so finishing,
// deploying and confirming belong in separate invocations.
// The partial indexes keep an idle run's reads independent of how many sites
// were ever published.
export const FINISH_PER_RUN = 3;
export const CONFIRM_PER_RUN = 10;

// Server job, before a deploy: finishes changes that were accepted but never
// confirmed in the projection. It takes the sites that waited longest, so one
// that keeps failing can't hold up the others. Safe to run alongside the
// original request and to repeat. `failed` holds error codes only.
export async function finishRecorded(
  db,
  projection,
  { limit = FINISH_PER_RUN, now = Date.now } = {},
) {
  const [due] = await db.batch([
    stmt(
      `SELECT project_id FROM publications WHERE confirmed_epoch < epoch
            ORDER BY job_at, project_id LIMIT ?1`,
      [limit],
    ),
  ]);
  return finishEach(db, projection, due, now);
}

async function finishEach(db, projection, due, now) {
  const failed = [];
  for (const { project_id: id } of due ?? []) {
    try {
      await touch(db, id, now());
      await finishOne(db, projection, id);
    } catch (e) {
      failed.push(e instanceof PublicationError ? e.code : "unavailable");
    }
  }
  return { finished: (due?.length ?? 0) - failed.length, failed };
}

// Recorded first, so a site whose handling dies still goes to the back.
const touch = (db, projectId, at) =>
  db.batch([stmt("UPDATE publications SET job_at = ?2 WHERE project_id = ?1", [projectId, at])]);

// Only the newest accepted change is applied, so an older page is never put
// back on the way. Older pending operations can then only be superseded.
async function finishOne(db, projection, projectId) {
  const pub = await db.first("SELECT * FROM publications WHERE project_id = ?1", [projectId]);
  if (!pub) throw new PublicationError("not_found", "Project not found.");
  if (pub.confirmed_epoch < pub.epoch) {
    if (pub.taken_down) await applyRemoval(db, projection, pub, "blocked");
    else if (pub.closed_epoch === pub.epoch) await applyRemoval(db, projection, pub, "revoked");
    else {
      const [[op], [transfer]] = await db.batch([
        stmt(
          `SELECT * FROM publication_ops
                WHERE project_id = ?1 AND epoch = ?2 AND status = 'pending'`,
          [projectId, pub.epoch],
        ),
        stmt("SELECT * FROM ownership_transfers WHERE project_id = ?1 AND epoch = ?2", [
          projectId,
          pub.epoch,
        ]),
      ]);
      if (op) await applyRecorded(db, projection, op);
      else if (transfer) await fenceTransfer(db, projection, transfer);
      else throw new PublicationError("integrity", "No recorded change explains this version.");
    }
  }
  await db.batch([
    stmt(
      `UPDATE publication_ops SET status = 'superseded' WHERE project_id = ?1 AND status = 'pending'
            AND epoch < (SELECT confirmed_epoch FROM publications WHERE project_id = ?1)`,
      [projectId],
    ),
  ]);
}

// Server job, after a deploy: records what the public address serves for
// changes the projection holds, longest-waiting first (see confirmServing).
export async function confirmRecorded(db, check, { limit = CONFIRM_PER_RUN, now = Date.now } = {}) {
  const [due] = await db.batch([
    stmt(
      `SELECT project_id FROM publications WHERE served_epoch < confirmed_epoch
            ORDER BY job_at, project_id LIMIT ?1`,
      [limit],
    ),
  ]);
  const counts = { confirmed: 0, pending: 0, unknown: 0 };
  for (const { project_id: id } of due ?? []) {
    try {
      await touch(db, id, now());
      counts[await confirmServing(db, id, check)]++;
    } catch {
      counts.unknown++;
    }
  }
  return counts;
}

// Names the blocked row of a project that never chose an address.
function randomSiteId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return "blocked-" + [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Public serving lives in the read-only sites Worker module; re-exported here
// so the owner-side fixtures can exercise the full flow.
export { PUBLIC_HEADERS, servePublic } from "./sites-worker.mjs";
