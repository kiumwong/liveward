// V0.6 #62 public sites as static files. Founder decision (Dave, founder Kiu):
// Dec 9, 2026, with the site-files-only deploy exception on Dec 10. Run by the
// deployer Worker (sites-deployer.mjs). See docs/V0.6-static-hosting.md.
//
// Every live site in the public projection becomes one static asset,
// /<address>/index.html (the site_id), in a separate assets-only Worker (SITES_SCRIPT).
// Static asset responses are free and don't count against the Workers daily
// request allowance, so public traffic can't exhaust the Studio.
//
// Control plane (LW104-STATIC-01):
// - Fixed destination. The target script is a constant; no caller can
//   choose another, so this code can never overwrite the Studio.
// - Isolated credential. Only a separate deployer Worker holds the deploy
//   token; the customer-facing Studio never does (docs, "Activation").
// - Serialized, fenced deploys. One durable lease row; each deploy takes a
//   new generation, and only the lease holder may record its result or
//   change the hash cache and removal list. Nothing is sent after the lease
//   margin. A client-side abort can't prove that Cloudflare won't still
//   apply a PUT it already received, so this is NOT a strict atomic external
//   deploy: a late stale upload is caught by the scheduled serving audit,
//   which marks the state unknown so the next run redeploys (LW104-REVIEW-16).
// - Explicit states: pending -> deployed | unknown | failed. A lost response
//   is "unknown" and the next run redeploys. A removal counts only once the
//   public origin is verified to return 404 for it.
// - Bounded memory: content hashes are cached per (site, epoch) in D1, so a
//   deploy holds one upload bucket of documents at a time, never every site.
//
// The API token is used only in Authorization headers and never appears in
// errors, logs or return values.
import { PUBLIC_HEADERS } from "./sites-worker.mjs";
import { validDocument } from "./publication.mjs";
import { SITE_CSP } from "./site-csp.mjs";

export const SITES_SCRIPT = "liveward-sites";
const API = "https://api.cloudflare.com/client/v4";
// The site address (publication.mjs): a DNS-label-safe name.
const SITE = /^(?=.{3,63}$)[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ACCOUNT = /^[0-9a-f]{32}$/;
const HASH = /^[0-9a-f]{32}$/;
const ORIGIN = /^https:\/\/liveward-sites\.[a-z0-9-]+\.workers\.dev$/;
// Matches publication.mjs MAX_DOCUMENT (validDocument is the shared check).
const MAX_DOCUMENT = 160000;
// Pilot bounds (LW104-CAPACITY). A Workers Free invocation allows 50 database
// queries and 50 subrequests, and a deploy must read every document that
// Cloudflare asks for in the same invocation. So the pilot is capped at 20
// live sites, and a run refuses before uploading if more documents are asked
// for than UPLOAD_DOC_BUDGET. Raising the cap needs a measured hosted run.
export const MAX_STATIC_SITES = 20;
export const UPLOAD_DOC_BUDGET = 20;
// One invocation may make 50 database queries on a Workers Free plan,
// counted across BOTH bindings (the app store and the projection). A run meters
// every statement. It stops hashing or removing early, with nothing uploaded,
// when the statements already made plus the planned work plus the reserve for
// finishing (mark removals, record the outcome, ledger) would pass the limit.
export const DB_QUERIES_PER_RUN = 45;
export const FINISH_RESERVE = 6;
export const MAX_BUCKET_BYTES = 8 * 1024 * 1024;
const MAX_BUCKETS = 1000;
const MAX_RESPONSE_BYTES = 256 * 1024;
const COMPATIBILITY_DATE = "2026-11-01";
export const LEASE_MS = 5 * 60 * 1000;
// Nothing is sent to Cloudflare after this point in a lease.
export const LEASE_MARGIN_MS = 90 * 1000;
const REQUEST_TIMEOUT_MS = 30 * 1000;
// Bounded work per run (LW104-CAPACITY). A run or audit makes at most this
// many removal checks; the rest wait for the next scheduled audit, so cost
// follows churn, never removal history.
export const REMOVAL_CHECKS_PER_RUN = 25;
// A reconcile run also spends subrequests on the upload session, buckets and
// PUT, so it probes fewer removals than an audit (the rest wait for the audit).
export const RECONCILE_REMOVAL_CHECKS = 10;
// After an upload, the public address needs time to show it: from under a
// second to about a minute in the hosted test (docs/V0.6-static-hosting.md).
// So a run looks again after these waits, 90 seconds in all, before calling
// its own upload unconfirmed.
export const VERIFY_WAITS_MS = [500, 1000, 2000, 4000, 8000, 15000, 30000, 30000];
// A Workers Free invocation may make 50 outgoing requests. Another look is
// taken only if it still fits.
export const REQUESTS_PER_RUN = 45;
// Verified removal proofs kept for audit sweeps; older ones are pruned when a
// sweep completes.
export const MAX_REMOVAL_PROOFS = 5000;

export const SCHEMA_STATIC = `
CREATE TABLE IF NOT EXISTS static_deploy (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  generation INTEGER NOT NULL, lease_until INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('idle','pending','deployed','unknown','failed')),
  deployed_generation INTEGER NOT NULL, fingerprint TEXT,
  deployed_at INTEGER, site_count INTEGER, version_id TEXT, manifest TEXT,
  prior_unknown INTEGER NOT NULL DEFAULT 0);
INSERT OR IGNORE INTO static_deploy (id, generation, lease_until, state, deployed_generation) VALUES (1, 0, 0, 'idle', 0);
CREATE TABLE IF NOT EXISTS static_assets (
  site_id TEXT PRIMARY KEY, epoch INTEGER NOT NULL, hash TEXT NOT NULL, size INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS static_removals (
  site_id TEXT PRIMARY KEY, generation INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending','verified')),
  epoch INTEGER NOT NULL DEFAULT 0);
-- Removal bookkeeping happens in the same statement as the cache change, so a
-- crash can't leave a removed site cached without a removal row, or a live
-- site with a stale removal row.
CREATE TRIGGER IF NOT EXISTS static_assets_removed AFTER DELETE ON static_assets BEGIN
  INSERT INTO static_removals (site_id, generation, state, epoch)
    SELECT OLD.site_id, generation, 'pending', OLD.epoch FROM static_deploy WHERE id = 1
    ON CONFLICT(site_id) DO UPDATE SET generation = excluded.generation, state = 'pending', epoch = excluded.epoch;
END;
CREATE TRIGGER IF NOT EXISTS static_assets_live_insert AFTER INSERT ON static_assets BEGIN
  DELETE FROM static_removals WHERE site_id = NEW.site_id;
END;
CREATE TRIGGER IF NOT EXISTS static_assets_live_update AFTER UPDATE ON static_assets BEGIN
  DELETE FROM static_removals WHERE site_id = NEW.site_id;
END;
CREATE TABLE IF NOT EXISTS static_audit (
  id INTEGER PRIMARY KEY CHECK (id = 1), deployed_generation INTEGER NOT NULL,
  manifest TEXT NOT NULL, cursor TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS static_deploy_log (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, generation INTEGER NOT NULL,
  state TEXT NOT NULL, code TEXT, actor TEXT NOT NULL, version_id TEXT, manifest TEXT,
  site_count INTEGER, at INTEGER NOT NULL);
CREATE TRIGGER IF NOT EXISTS static_deploy_log_no_update BEFORE UPDATE ON static_deploy_log
  BEGIN SELECT RAISE(ABORT, 'append-only'); END;
CREATE TRIGGER IF NOT EXISTS static_deploy_log_no_delete BEFORE DELETE ON static_deploy_log
  BEGIN SELECT RAISE(ABORT, 'append-only'); END;
`;

// Append-only deploy ledger (#94): one row per finished reconcile run, with
// the deployer as actor. Content-free: no site ids, HTML or token. A failed
// ledger write doesn't change the authoritative static_deploy row, but it is
// never silent: the run reports audit "unavailable", releaseStatus refuses
// to claim the release, and reconcileLedger backfills the row from the
// confirmed static_deploy state on the next scheduled run.
export const DEPLOY_ACTOR = "liveward-sites-deployer";
async function logOutcome(store, row) {
  try {
    await run(
      store,
      "INSERT INTO static_deploy_log (generation, state, code, actor, version_id, manifest, site_count, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
      [
        row.generation,
        row.state,
        row.code ?? null,
        DEPLOY_ACTOR,
        row.versionId ?? null,
        row.manifest ?? null,
        row.sites ?? null,
        row.at,
      ],
    );
    return "recorded";
  } catch {
    return "unavailable";
  }
}

export class StaticDeployError extends Error {
  constructor(code, status = 0) {
    super("Static sites deploy failed: " + code + (status ? " (HTTP " + status + ")" : ""));
    this.code = code;
    this.status = status;
  }
}

const NOT_FOUND =
  "<!doctype html><html><head><meta charset=utf-8><title>Not found</title></head>" +
  "<body><p>This site is not available.</p></body></html>";

// One rule for every path; well inside the 100-rule and 2,000-character limits.
export function headersFile(csp = SITE_CSP) {
  const lines = [
    "/*",
    ...Object.entries(PUBLIC_HEADERS).map(([k, v]) => "  " + k + ": " + v),
    "  Content-Security-Policy: " + csp,
  ];
  return lines.join("\n") + "\n";
}

const enc = new TextEncoder();

const toBase64 = (bytes) => {
  // Built in to current runtimes, and far cheaper than building a string.
  if (typeof bytes.toBase64 === "function") return bytes.toBase64();
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};

// 32 hex characters, as the Direct Upload API requires. Content plus
// extension, so identical bytes served with another type get another hash.
export async function assetHash(bytes, path) {
  const ext = path.includes(".") ? path.slice(path.lastIndexOf(".") + 1) : "";
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", enc.encode(toBase64(bytes) + ext)),
  );
  return [...digest]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 32);
}

const generationFile = (generation, manifest) => JSON.stringify({ generation, manifest });

// Digest of the site entries (path and content hash) in an upload manifest.
// The generation marker carries it, so the verifier can tell that the origin
// serves exactly this upload, not just some generation number.
export async function manifestDigest(entries) {
  const lines = Object.keys(entries)
    .sort()
    .map((path) => path + "=" + entries[path].hash)
    .join("\n");
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(lines)));
  return [...digest].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export const fixedFiles = (generation, manifest) =>
  new Map([
    ["/404.html", { body: enc.encode(NOT_FOUND), type: "text/html" }],
    // Lets the verifier read which generation the public origin serves.
    [
      "/_liveward/generation.json",
      { body: enc.encode(generationFile(generation, manifest)), type: "application/json" },
    ],
  ]);

// --- D1 helpers: every read checks success and shape; anything else fails closed.
async function all(db, sql, params = []) {
  const r = await db
    .prepare(sql)
    .bind(...params)
    .all();
  if (r?.success !== true || !Array.isArray(r.results))
    throw new StaticDeployError("projection_unavailable");
  return r.results;
}
async function run(db, sql, params = []) {
  const r = await db
    .prepare(sql)
    .bind(...params)
    .run();
  if (r?.success !== true) throw new StaticDeployError("store_unavailable");
  return r;
}

// Live sites, validated. A malformed row aborts: a partial projection must
// never silently drop every other site.
//
// Over the pilot limit the run must still remove sites: an unpublish or a
// founder takedown can never wait for capacity. So it keeps the sites already
// deployed that are still live, fills any free places in site_id order, and
// leaves the rest undeployed (overLimit). Those sites are absent from the
// recorded fingerprint, so nothing can report them as serving. Admission
// belongs in front of the projection; this is the backstop.
//
// readCached is called only when over the limit. It returns the static_assets
// rows, which are never more than MAX_STATIC_SITES.
async function readLive(projection, readCached) {
  const rows = await all(
    projection,
    "SELECT site_id, epoch FROM public_sites WHERE state = 'live' ORDER BY site_id LIMIT ?1",
    [MAX_STATIC_SITES + 1],
  );
  const overLimit = rows.length > MAX_STATIC_SITES;
  let selected = rows;
  if (overLimit) {
    const ids = (await readCached()).map((r) => r.site_id);
    if (ids.length > MAX_STATIC_SITES) throw new StaticDeployError("too_many_sites");
    const kept = ids.length
      ? await all(
          projection,
          "SELECT site_id, epoch FROM public_sites WHERE state = 'live' AND site_id IN (" +
            ids.map((_, i) => "?" + (i + 1)).join(",") +
            ")",
          ids,
        )
      : [];
    const keptIds = new Set(kept.map((r) => r.site_id));
    selected = [...kept, ...rows.filter((r) => !keptIds.has(r?.site_id))]
      .slice(0, MAX_STATIC_SITES)
      .sort((a, b) => (a.site_id < b.site_id ? -1 : 1));
  }
  for (const r of selected)
    if (!SITE.test(String(r?.site_id)) || !Number.isSafeInteger(r.epoch) || r.epoch < 1)
      throw new StaticDeployError("invalid_projection_row");
  return { rows: selected, overLimit };
}
const readCache = (store) => all(store, "SELECT site_id, epoch, hash, size FROM static_assets");
async function readDocument(projection, siteId, epoch) {
  const [row] = await all(
    projection,
    "SELECT html FROM public_sites WHERE site_id = ?1 AND epoch = ?2 AND state = 'live'",
    [siteId, epoch],
  );
  if (!row) throw new StaticDeployError("projection_changed");
  if (!validDocument(row.html)) throw new StaticDeployError("invalid_document");
  return enc.encode(row.html);
}
export const fingerprint = (rows) => rows.map((r) => r.site_id + ":" + r.epoch).join(",");

// Cache and removal writes are fenced on the lease generation: a stale run
// can't change them after a newer run takes over, and finds out it lost the
// lease (lease_lost) instead of carrying on.
const OWNS = "EXISTS (SELECT 1 FROM static_deploy WHERE id = 1 AND generation = ?9)";
async function fencedWrite(store, generation, sql, params) {
  // ?9 is always the generation: callers bind at most 8 parameters.
  if (params.length > 8) throw new StaticDeployError("fence_params");
  const r = await run(store, sql, [...params, ...Array(8 - params.length).fill(null), generation]);
  if (r.meta?.changes >= 1) return;
  const [owner] = await all(store, "SELECT generation FROM static_deploy WHERE id = 1");
  if (owner?.generation !== generation) throw new StaticDeployError("lease_lost");
}

// Hashes are cached by (site, epoch); a site is read in full only when new
// or changed, one at a time.
async function siteHashes(store, projection, rows, generation, cachedRows, budget) {
  const cached = new Map(
    (cachedRows ?? (await all(store, "SELECT site_id, epoch, hash, size FROM static_assets"))).map(
      (r) => [r.site_id, r],
    ),
  );
  const out = [];
  for (const { site_id, epoch } of rows) {
    let hit = cached.get(site_id);
    if (!hit || hit.epoch !== epoch || !HASH.test(String(hit.hash))) {
      // Two database operations. Out of budget: stop with the cache already
      // written for earlier sites, so the next run continues, and upload nothing.
      if (budget && !budget.can(2)) throw new StaticDeployError("incomplete_budget");
      const body = await readDocument(projection, site_id, epoch);
      hit = { site_id, epoch, hash: await assetHash(body, "/x.html"), size: body.length };
      // The cache triggers clear any removal row for a site that is live again.
      await fencedWrite(
        store,
        generation,
        "INSERT INTO static_assets SELECT ?1, ?2, ?3, ?4 WHERE " +
          OWNS +
          " ON CONFLICT(site_id) DO UPDATE SET epoch = ?2, hash = ?3, size = ?4",
        [site_id, epoch, hit.hash, hit.size],
      );
    }
    out.push(hit);
  }
  return out;
}

// Reads at most MAX_RESPONSE_BYTES from the body stream and cancels the rest,
// so an oversized or endless response never gets buffered whole.
export async function readBounded(res) {
  const declared = Number(res.headers?.get?.("content-length"));
  if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) {
    await res.body?.cancel().catch(() => {});
    return null;
  }
  if (!res.body) return null;
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    bytes.set(c, offset);
    offset += c.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return null;
  }
}

function apiClient({ accountId, token, fetch: fetchImpl, deadline, now }) {
  if (typeof accountId !== "string" || !ACCOUNT.test(accountId))
    throw new StaticDeployError("invalid_account");
  if (typeof token !== "string" || token.length < 20) throw new StaticDeployError("missing_token");
  const base = API + "/accounts/" + accountId + "/workers";
  return async function call(path, init, code, { mustFinishBefore = deadline } = {}) {
    const remaining = mustFinishBefore - now();
    if (remaining <= 0) throw new StaticDeployError("lease_expiring");
    let res;
    try {
      res = await fetchImpl(base + path, {
        ...init,
        headers: { Authorization: "Bearer " + (init.bearer ?? token), ...init.headers },
        redirect: "error",
        signal: AbortSignal.timeout(Math.min(REQUEST_TIMEOUT_MS, remaining)),
      });
    } catch {
      throw new StaticDeployError(code + "_network");
    }
    const data = await readBounded(res);
    if (!res.ok || data?.success !== true) throw new StaticDeployError(code, res.status);
    return data.result;
  };
}

// Uploads and deploys one generation. Only the fixed SITES_SCRIPT can be the
// target. Returns { files, uploaded } or throws StaticDeployError; a throw
// from the final PUT is "deploy_*" and its outcome is unknown.
export async function deployGeneration({
  csp = SITE_CSP,
  api,
  store,
  projection,
  rows,
  generation,
  cached,
  budget,
}) {
  const sites = await siteHashes(store, projection, rows, generation, cached, budget);
  const manifest = {};
  const byHash = new Map();
  let total = 0;
  for (const s of sites) {
    manifest["/" + s.site_id + "/index.html"] = { hash: s.hash, size: s.size };
    byHash.set(s.hash, { site: s });
    total += s.size;
  }
  // Cloudflare may ask for any of these documents, one projection read each.
  // Without room for the worst case, stop now: no session, no upload.
  if (budget && !budget.can(sites.length)) throw new StaticDeployError("incomplete_budget");
  const evidence = await manifestDigest(manifest);
  const fixed = fixedFiles(generation, evidence);
  for (const [path, file] of fixed) {
    const hash = await assetHash(file.body, path);
    manifest[path] = { hash, size: file.body.length };
    byHash.set(hash, { file });
  }
  if (total > MAX_STATIC_SITES * MAX_DOCUMENT) throw new StaticDeployError("too_large");
  const session = await api(
    "/scripts/" + SITES_SCRIPT + "/assets-upload-session",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ manifest }),
    },
    "session",
  );
  // Preflight: every requested document is read from the projection in this
  // invocation. Refuse before any upload if that would exceed the budget.
  const asked = new Set((session?.buckets ?? []).flat());
  if (
    Array.isArray(session?.buckets) &&
    [...asked].filter((h) => byHash.get(h)?.site).length > UPLOAD_DOC_BUDGET
  )
    throw new StaticDeployError("upload_budget");
  // Each requested document is one projection read in this invocation. If the
  // statements so far leave no room, stop before uploading; the next run has
  // a complete cache and the whole budget.
  if (budget && !budget.can([...asked].filter((h) => byHash.get(h)?.site).length))
    throw new StaticDeployError("incomplete_budget");
  if (
    typeof session?.jwt !== "string" ||
    !Array.isArray(session.buckets) ||
    session.buckets.length > MAX_BUCKETS
  )
    throw new StaticDeployError("session_contract");
  const requested = new Set();
  let completion = session.jwt;
  let uploaded = 0;
  for (const bucket of session.buckets) {
    if (!Array.isArray(bucket) || !bucket.length) throw new StaticDeployError("session_contract");
    const form = new FormData();
    let bytes = 0;
    for (const hash of bucket) {
      const entry = byHash.get(hash);
      if (!entry || requested.has(hash)) throw new StaticDeployError("session_contract");
      requested.add(hash);
      const body = entry.file
        ? entry.file.body
        : await readDocument(projection, entry.site.site_id, entry.site.epoch);
      if (entry.site && (await assetHash(body, "/x.html")) !== hash)
        throw new StaticDeployError("projection_changed");
      bytes += body.length;
      if (bytes > MAX_BUCKET_BYTES) throw new StaticDeployError("bucket_too_large");
      form.append(
        hash,
        new Blob([toBase64(body)], { type: entry.file?.type ?? "text/html" }),
        hash,
      );
      uploaded++;
    }
    const result = await api(
      "/assets/upload?base64=true",
      { method: "POST", bearer: session.jwt, body: form },
      "upload",
    );
    if (typeof result?.jwt === "string") completion = result.jwt;
  }
  if (session.buckets.length && completion === session.jwt)
    throw new StaticDeployError("upload_incomplete");
  const metadata = {
    compatibility_date: COMPATIBILITY_DATE,
    assets: {
      jwt: completion,
      config: {
        html_handling: "auto-trailing-slash",
        not_found_handling: "404-page",
        // The API takes the header rules here. Uploaded as a file, as Wrangler
        // projects keep them, they do nothing and the file itself is public.
        _headers: headersFile(csp),
      },
    },
  };
  const form = new FormData();
  form.append(
    "metadata",
    new Blob([JSON.stringify(metadata)], { type: "application/json" }),
    "metadata.json",
  );
  // The final PUT may be applied even if this invocation then stops before it
  // can record anything. Persist that uncertainty first, so the next run
  // (taking over an expired lease) keeps "unknown" until it has verified what
  // is serving, and never reports a plain failure over it.
  await fencedWrite(
    store,
    generation,
    "UPDATE static_deploy SET prior_unknown = 1 WHERE id = 1 AND generation = ?9",
    [],
  );
  const put = await api("/scripts/" + SITES_SCRIPT, { method: "PUT", body: form }, "deploy");
  // Content-free audit: the deployed version id only, when Cloudflare returns one.
  const versionId = typeof put?.id === "string" && put.id.length <= 64 ? put.id : null;
  return { files: Object.keys(manifest).length, uploaded, versionId, manifest: evidence };
}

// Reads the public origin. Verified only when it serves exactly this
// generation with this upload's manifest digest, and every removed site
// returns 404 with the fixed headers. A newer generation on the origin is
// reported as superseded and is never attributed to this upload.
const DIGEST = /^[0-9a-f]{64}$/;
export async function verifyServing({
  origin,
  fetch: fetchImpl,
  generation,
  manifest,
  removed,
  csp = SITE_CSP,
}) {
  if (!ORIGIN.test(String(origin))) throw new StaticDeployError("invalid_origin");
  // Two absent or malformed digests must never compare equal as "verified".
  if (typeof manifest !== "string" || !DIGEST.test(manifest))
    throw new StaticDeployError("invalid_manifest");
  if (!Number.isSafeInteger(generation) || generation < 1)
    throw new StaticDeployError("invalid_generation");
  const get = (path) =>
    fetchImpl(origin + path, {
      redirect: "manual",
      headers: { "Cache-Control": "no-cache" },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  const g = await get("/_liveward/generation.json");
  // Customer pages must never count as published without the isolation headers.
  if (g.ok && g.headers.get("content-security-policy") !== csp) {
    await g.body?.cancel().catch(() => {});
    return { verified: false, served: null, unprotected: true };
  }
  const marker = g.ok ? await readBounded(g) : null;
  const served = marker?.generation;
  if (!Number.isSafeInteger(served)) return { verified: false, served: null };
  if (served > generation) return { verified: false, served, superseded: true };
  if (
    served !== generation ||
    typeof marker.manifest !== "string" ||
    !DIGEST.test(marker.manifest) ||
    marker.manifest !== manifest
  )
    return { verified: false, served };
  for (const siteId of removed) {
    const res = await get("/" + siteId + "/");
    // Only status and headers matter; release the body.
    await res.body?.cancel().catch(() => {});
    if (res.status !== 404 || res.headers.get("content-security-policy") !== csp)
      return { verified: false, served, stillServed: siteId };
  }
  return { verified: true, served };
}

// One reconcile run: take the lease, deploy the current projection, verify,
// then record the outcome only if this run still owns the generation.
export async function reconcile({
  // The header every site is served with. A site served with another one is
  // not confirmed, so changing it redeploys them.
  csp = SITE_CSP,
  store: appStore,
  projection: appProjection,
  accountId,
  token,
  origin,
  fetch: sendRequest = globalThis.fetch,
  now = Date.now,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  const start = now();
  let requests = 0;
  const fetchImpl = (url, init) => {
    requests++;
    return sendRequest(url, init);
  };
  // Every statement on either binding counts against one invocation's limit.
  const used = { n: 0 };
  const metered = (db) => ({
    prepare(sql) {
      used.n++;
      return db.prepare(sql);
    },
  });
  const store = metered(appStore);
  const projection = metered(appProjection);
  const budget = {
    used,
    can: (k) => used.n + k + FINISH_RESERVE <= DB_QUERIES_PER_RUN,
  };
  // prior_unknown remembers a lost-response outcome across runs that stop
  // before uploading, so it is never overwritten by a preparation stop.
  const [lease] = await all(
    store,
    "UPDATE static_deploy SET prior_unknown = CASE WHEN state = 'unknown' THEN 1 WHEN state = 'pending' THEN prior_unknown ELSE 0 END, generation = generation + 1, lease_until = ?1, state = 'pending' WHERE id = 1 AND lease_until <= ?2 RETURNING generation, deployed_generation, prior_unknown",
    [start + LEASE_MS, start],
  );
  // A skipped run did nothing, so it has nothing to record.
  if (!lease) return { state: "busy", audit: "skipped" };
  const generation = lease.generation;
  if (!Number.isSafeInteger(generation) || generation < 1)
    throw new StaticDeployError("store_unavailable");
  const deadline = start + LEASE_MS - LEASE_MARGIN_MS;
  const fenced = async (state, extra = "", params = []) => {
    const r = await run(
      store,
      "UPDATE static_deploy SET state = ?1, lease_until = 0, prior_unknown = CASE WHEN ?1 = 'unknown' THEN 1 ELSE 0 END" +
        extra +
        " WHERE id = 1 AND generation = ?2",
      [state, generation, ...params],
    );
    return r.meta?.changes === 1;
  };
  let rows;
  let overLimit = false;
  let deployed;
  try {
    const cached = await readCache(store);
    ({ rows, overLimit } = await readLive(projection, () => cached));
    const live = new Set(rows.map((r) => r.site_id));
    // Sites that were deployed before and are no longer live are removals.
    // Deleting the cache row records the pending removal in the same
    // statement (trigger), and a republished site's cache insert clears it.
    // Work beyond the budget continues on the next run; nothing is uploaded
    // until all of it is done.
    const kept = [];
    for (const row of cached) {
      if (live.has(row.site_id)) {
        kept.push(row);
        continue;
      }
      if (!budget.can(1)) throw new StaticDeployError("incomplete_budget");
      await fencedWrite(
        store,
        generation,
        "DELETE FROM static_assets WHERE site_id = ?1 AND " + OWNS,
        [row.site_id],
      );
    }
    const api = apiClient({ accountId, token, fetch: fetchImpl, deadline, now });
    deployed = await deployGeneration({
      csp,
      api,
      store,
      projection,
      rows,
      generation,
      cached: kept,
      budget,
    });
  } catch (error) {
    const code = error instanceof StaticDeployError ? error.code : "internal";
    // A failed or interrupted final PUT may still have been applied.
    // A stop before uploading keeps an earlier unknown serving outcome.
    const state = code.startsWith("deploy") || lease.prior_unknown ? "unknown" : "failed";
    const owned = await fenced(state);
    const audit = await logOutcome(store, { generation, state, code, at: now() });
    return { state, code, generation, owned, audit };
  }
  const pending = (
    await all(
      store,
      "SELECT site_id FROM static_removals WHERE state = 'pending' ORDER BY site_id LIMIT ?1",
      [RECONCILE_REMOVAL_CHECKS],
    )
  ).map((r) => r.site_id);
  let check;
  for (let look = 0; ; look++) {
    try {
      check = await verifyServing({
        csp,
        origin,
        fetch: fetchImpl,
        generation,
        manifest: deployed.manifest,
        removed: pending,
      });
    } catch {
      check = { verified: false };
    }
    // A newer generation is an answer, not a delay.
    if (check.verified || check.superseded || look >= VERIFY_WAITS_MS.length) break;
    if (requests + 1 + pending.length > REQUESTS_PER_RUN) break;
    if (now() + VERIFY_WAITS_MS[look] >= deadline) break;
    await sleep(VERIFY_WAITS_MS[look]);
  }
  if (!check.verified) {
    // Never record this upload as deployed on another generation's evidence.
    const owned = await fenced("unknown");
    const code = check.superseded ? "superseded" : "not_verified";
    const audit = await logOutcome(store, {
      generation,
      state: "unknown",
      code,
      versionId: deployed.versionId,
      manifest: deployed.manifest,
      at: now(),
    });
    return { state: "unknown", code, generation, owned, audit };
  }
  const owned = await fenced(
    "deployed",
    ", deployed_generation = ?3, fingerprint = ?4, deployed_at = ?5, site_count = ?6, version_id = ?7, manifest = ?8",
    [generation, fingerprint(rows), now(), rows.length, deployed.versionId, deployed.manifest],
  );
  // One statement for the whole page, so finishing costs a fixed number of queries.
  if (owned && pending.length)
    await run(
      store,
      "UPDATE static_removals SET state = 'verified' WHERE site_id IN (" +
        pending.map((_, i) => "?" + (i + 2)).join(",") +
        ") AND generation <= ?1 AND EXISTS (SELECT 1 FROM static_deploy WHERE id = 1 AND generation = ?1)",
      [generation, ...pending],
    );
  const audit = await logOutcome(store, {
    generation,
    state: owned ? "deployed" : "superseded",
    ...(overLimit && { code: "over_limit" }),
    versionId: deployed.versionId,
    manifest: deployed.manifest,
    sites: rows.length,
    at: now(),
  });
  return {
    state: owned ? "deployed" : "superseded",
    generation,
    sites: rows.length,
    // Live sites were left undeployed because the pilot limit is full.
    overLimit,
    owned,
    audit,
  };
}

// Backfills a missing ledger row for the confirmed deployed generation from
// the authoritative static_deploy row (code "backfill"). One conditional
// INSERT ... SELECT reads the current deployed state and the missing receipt
// in the same statement, so a receipt is only ever written for a generation
// that is deployed at that instant, and concurrent backfills write exactly
// one row (LW104-REVIEW-17). Returns "recorded" when the deployed generation
// has its row, "unavailable" if it can't be written, or "not_deployed".
const EVIDENCED =
  "EXISTS (SELECT 1 FROM static_deploy_log l WHERE l.generation = d.deployed_generation AND l.state = 'deployed')";
export async function reconcileLedger(store, now = Date.now) {
  try {
    await run(
      store,
      "INSERT INTO static_deploy_log (generation, state, code, actor, version_id, manifest, site_count, at) " +
        "SELECT d.deployed_generation, 'deployed', 'backfill', ?1, d.version_id, d.manifest, d.site_count, COALESCE(d.deployed_at, ?2) " +
        "FROM static_deploy d WHERE d.id = 1 AND d.state = 'deployed' AND NOT " +
        EVIDENCED,
      [DEPLOY_ACTOR, now()],
    );
  } catch {
    return "unavailable";
  }
  const status = await releaseStatus(store);
  if (status.released) return "recorded";
  return status.state === "audit_pending" ? "unavailable" : "not_deployed";
}

// What a release claim may say. Only a deployed state whose generation has a
// ledger row counts as released; deployed without one is "audit_pending".
// State and receipt are read in one statement, so a downgrade between two
// reads can't produce a release claim (LW104-REVIEW-17).
export async function releaseStatus(store) {
  const [s] = await all(
    store,
    "SELECT d.state, d.deployed_generation, " +
      EVIDENCED +
      " AS evidenced, (SELECT COUNT(*) FROM static_removals WHERE state = 'pending') AS pending_removals FROM static_deploy d WHERE d.id = 1",
  );
  if (!s) throw new StaticDeployError("store_unavailable");
  if (s.state !== "deployed") return { released: false, state: s.state };
  if (!s.evidenced)
    return { released: false, state: "audit_pending", generation: s.deployed_generation };
  // Removals beyond a run's bounded check page stay pending until a scheduled
  // audit sees their 404. A partly verified removal set is not a release.
  if (s.pending_removals > 0)
    return {
      released: false,
      state: "removals_pending",
      generation: s.deployed_generation,
      pending: s.pending_removals,
    };
  return { released: true, generation: s.deployed_generation };
}

// Evidence for one site (used by confirmServing and publicationStatus in
// publication.mjs). A deployed generation is recorded only after the public
// origin was checked, so:
//   - live: that generation contains this site at exactly this epoch;
//   - not live: it does not contain the site at all, nothing of it is cached
//     for upload, and its removal is not still waiting for a 404 check.
// Call it only for a change the projection already holds. Everything is read
// in one statement. "unknown" means the serving outcome is uncertain.
export async function siteServing(store, { siteId, epoch, state }) {
  const [d] = await all(
    store,
    "SELECT d.state, d.fingerprint, d.deployed_at, " +
      EVIDENCED +
      " AS evidenced, EXISTS (SELECT 1 FROM static_assets WHERE site_id = ?1) AS cached, EXISTS (SELECT 1 FROM static_removals WHERE site_id = ?1 AND state = 'pending') AS removing FROM static_deploy d WHERE d.id = 1",
    [siteId],
  );
  if (!d) throw new StaticDeployError("store_unavailable");
  if (d.state === "unknown") return { state: "unknown" };
  if (d.state !== "deployed" || !d.evidenced) return { state: "pending" };
  const entry = (d.fingerprint ?? "").split(",").find((e) => e.startsWith(siteId + ":"));
  const confirmed =
    state === "live" ? entry === siteId + ":" + epoch : !entry && !d.cached && !d.removing;
  return confirmed ? { state: "confirmed", at: d.deployed_at } : { state: "pending" };
}

// True when the projection has changed since the last verified deploy, or the
// last run ended pending, unknown or failed. A scheduled run calls reconcile
// when this is true, so recovery needs no later customer action.
export async function needsReconcile(store, projection) {
  const [s] = await all(store, "SELECT state, fingerprint FROM static_deploy WHERE id = 1");
  if (!s) throw new StaticDeployError("store_unavailable");
  if (s.state !== "deployed") return true;
  const { rows } = await readLive(projection, () => readCache(store));
  return s.fingerprint !== fingerprint(rows);
}

// Scheduled audit: the public origin must still serve exactly the last
// verified generation and manifest, with every recorded removal absent. Work
// is bounded: each call checks the marker, then at most REMOVAL_CHECKS_PER_RUN
// removals (pending ones first, then the next page of a persisted sweep), then
// re-reads the marker before recording anything. The sweep cursor is bound to
// the deployed generation and manifest digest and is discarded if either
// changes, so progress from an older deployment never counts. A sweep that is
// not finished reports complete:false and is never a full verification.
// Anything wrong, such as a stale upload that landed late, marks the state
// unknown so the next reconcile redeploys. The audit never uploads and is
// fenced: it never overrides a newer run.
export async function auditServing({
  store,
  origin,
  fetch: fetchImpl = globalThis.fetch,
  csp = SITE_CSP,
}) {
  const [s] = await all(
    store,
    "SELECT generation, deployed_generation, state, manifest FROM static_deploy WHERE id = 1",
  );
  if (!s) throw new StaticDeployError("store_unavailable");
  if (s.state !== "deployed") return { ok: false, state: s.state };
  const [progress] = await all(
    store,
    "SELECT deployed_generation, manifest, cursor FROM static_audit WHERE id = 1",
  );
  const cursor =
    progress &&
    progress.deployed_generation === s.deployed_generation &&
    progress.manifest === s.manifest &&
    typeof progress.cursor === "string"
      ? progress.cursor
      : "";
  const pending = (
    await all(
      store,
      "SELECT site_id FROM static_removals WHERE state = 'pending' AND generation <= ?1 ORDER BY site_id LIMIT ?2",
      [s.deployed_generation, REMOVAL_CHECKS_PER_RUN],
    )
  ).map((r) => r.site_id);
  const room = REMOVAL_CHECKS_PER_RUN - pending.length;
  const sweep =
    room > 0
      ? (
          await all(
            store,
            "SELECT site_id FROM static_removals WHERE state = 'verified' AND generation <= ?1 AND site_id > ?2 ORDER BY site_id LIMIT ?3",
            [s.deployed_generation, cursor, room],
          )
        ).map((r) => r.site_id)
      : [];
  const failed = async (check) => {
    await run(
      store,
      "UPDATE static_deploy SET state = 'unknown' WHERE id = 1 AND generation = ?1 AND state = 'deployed'",
      [s.generation],
    );
    await run(store, "DELETE FROM static_audit WHERE id = 1");
    return { ok: false, state: "unknown", ...check };
  };
  let check;
  try {
    check = await verifyServing({
      csp,
      origin,
      fetch: fetchImpl,
      generation: s.deployed_generation,
      manifest: s.manifest,
      removed: [...pending, ...sweep],
    });
    // The marker must still be this generation after the page was checked.
    if (check.verified)
      check = await verifyServing({
        csp,
        origin,
        fetch: fetchImpl,
        generation: s.deployed_generation,
        manifest: s.manifest,
        removed: [],
      });
  } catch {
    check = { verified: false };
  }
  if (!check.verified) return failed(check);
  const same =
    "EXISTS (SELECT 1 FROM static_deploy WHERE id = 1 AND generation = ?1 AND state = 'deployed' AND manifest = ?2)";
  for (const siteId of pending)
    await run(
      store,
      "UPDATE static_removals SET state = 'verified' WHERE site_id = ?3 AND generation <= ?4 AND " +
        same,
      [s.generation, s.manifest, siteId, s.deployed_generation],
    );
  // A page that came back short has reached the end of the sweep.
  const complete = room > 0 && sweep.length < room;
  const next = complete ? "" : (sweep.at(-1) ?? cursor);
  await run(
    store,
    "INSERT INTO static_audit (id, deployed_generation, manifest, cursor) SELECT 1, ?3, ?2, ?4 WHERE " +
      same +
      " ON CONFLICT(id) DO UPDATE SET deployed_generation = ?3, manifest = ?2, cursor = ?4",
    [s.generation, s.manifest, s.deployed_generation, next],
  );
  if (complete)
    await run(
      store,
      "DELETE FROM static_removals WHERE state = 'verified' AND site_id IN (SELECT site_id FROM static_removals WHERE state = 'verified' ORDER BY generation DESC, site_id LIMIT -1 OFFSET ?3) AND " +
        same,
      [s.generation, s.manifest, MAX_REMOVAL_PROOFS],
    );
  const left = (
    await all(store, "SELECT COUNT(*) AS n FROM static_removals WHERE state = 'pending'")
  )[0]?.n;
  return {
    ok: true,
    served: check.served,
    complete: complete && left === 0,
    checked: pending.length + sweep.length,
  };
}
