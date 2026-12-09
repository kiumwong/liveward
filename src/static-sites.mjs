// V0.6 #62 public sites as static files (founder decision Dec 9, 2026:
// "Serve sites as static files"). Offline code only: no Worker, token or
// deployment exists for it yet, and activation needs a founder-provided API
// token. See docs/V0.6-static-hosting.md.
//
// Every live site in the public projection becomes one static asset,
// /<site_id>/index.html, in a separate assets-only Worker. Requests that
// return a static asset are free and do not count against the Workers daily
// request allowance, so public traffic cannot exhaust the Studio. Each
// publish, unpublish or takedown redeploys the full asset manifest from the
// projection (Cloudflare keeps unchanged files by hash, so only new or
// changed sites are uploaded).
//
// Security: assets carry the same sandbox CSP and isolation headers as the
// sites Worker (via _headers). The API token is used only in Authorization
// headers and never appears in errors, logs or return values.
import { PUBLIC_HEADERS } from "./sites-worker.mjs";
import { SITE_CSP } from "./site-csp.mjs";

export const SITES_SCRIPT = "liveward-sites";
const API = "https://api.cloudflare.com/client/v4";
const SITE = /^[A-Za-z0-9_-]{16,128}$/;
const ACCOUNT = /^[0-9a-f]{32}$/;
const MAX_DOCUMENT = 160000;
// Workers Free allows 20,000 asset files per version; keep headroom for the
// fixed files (_headers, 404.html).
export const MAX_STATIC_SITES = 19000;
const COMPATIBILITY_DATE = "2026-11-01";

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
export function headersFile() {
  const lines = [
    "/*",
    ...Object.entries(PUBLIC_HEADERS).map(([k, v]) => "  " + k + ": " + v),
    "  Content-Security-Policy: " + SITE_CSP,
  ];
  return lines.join("\n") + "\n";
}

const validHtml = (html) =>
  typeof html === "string" &&
  html.length <= MAX_DOCUMENT &&
  /^\s*<!doctype html>/i.test(html) &&
  /<\/html>\s*$/i.test(html);

// rows: live projection rows { site_id, html }. Any malformed row aborts the
// whole build, so a bad row can never silently drop every other site.
export function buildSiteFiles(rows) {
  if (!Array.isArray(rows)) throw new StaticDeployError("invalid_rows");
  if (rows.length > MAX_STATIC_SITES) throw new StaticDeployError("too_many_sites");
  const enc = new TextEncoder();
  const files = new Map();
  for (const row of rows) {
    if (!row || typeof row.site_id !== "string" || !SITE.test(row.site_id))
      throw new StaticDeployError("invalid_site_id");
    if (!validHtml(row.html)) throw new StaticDeployError("invalid_document");
    const path = "/" + row.site_id + "/index.html";
    if (files.has(path)) throw new StaticDeployError("duplicate_site");
    files.set(path, { body: enc.encode(row.html), type: "text/html" });
  }
  files.set("/404.html", { body: enc.encode(NOT_FOUND), type: "text/html" });
  files.set("/_headers", { body: enc.encode(headersFile()), type: "application/null" });
  return files;
}

const toBase64 = (bytes) => {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};

// 32 hex characters, as the Direct Upload API requires. Content plus
// extension, so identical bytes served with another type get another hash.
export async function assetHash(bytes, path) {
  const ext = path.includes(".") ? path.slice(path.lastIndexOf(".") + 1) : "";
  const data = new TextEncoder().encode(toBase64(bytes) + ext);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  return [...digest]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 32);
}

async function call(fetchImpl, url, init, code) {
  let res;
  try {
    res = await fetchImpl(url, { ...init, redirect: "error" });
  } catch {
    throw new StaticDeployError(code + "_network");
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    // Fall through: a non-JSON body is a contract failure below.
  }
  if (!res.ok || data?.success !== true) throw new StaticDeployError(code, res.status);
  return data.result;
}

// Deploys the complete file set as the assets-only Worker SITES_SCRIPT.
// Returns { files, uploaded } (counts only).
export async function deployStaticSites({
  accountId,
  token,
  files,
  fetch: fetchImpl = globalThis.fetch,
  scriptName = SITES_SCRIPT,
}) {
  if (typeof accountId !== "string" || !ACCOUNT.test(accountId))
    throw new StaticDeployError("invalid_account");
  if (typeof token !== "string" || token.length < 20) throw new StaticDeployError("missing_token");
  if (!(files instanceof Map) || !files.has("/_headers"))
    throw new StaticDeployError("invalid_files");
  const auth = { Authorization: "Bearer " + token };
  const base = API + "/accounts/" + accountId + "/workers";
  const byHash = new Map();
  const manifest = {};
  for (const [path, file] of files) {
    const hash = await assetHash(file.body, path);
    manifest[path] = { hash, size: file.body.length };
    byHash.set(hash, file);
  }
  // 1. Register the full manifest.
  const session = await call(
    fetchImpl,
    base + "/scripts/" + scriptName + "/assets-upload-session",
    {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify({ manifest }),
    },
    "session",
  );
  if (typeof session?.jwt !== "string" || !Array.isArray(session.buckets))
    throw new StaticDeployError("session_contract");
  // 2. Upload only the buckets Cloudflare asks for.
  let completion = session.jwt;
  let uploaded = 0;
  for (const bucket of session.buckets) {
    if (!Array.isArray(bucket) || !bucket.length) throw new StaticDeployError("session_contract");
    const form = new FormData();
    for (const hash of bucket) {
      const file = byHash.get(hash);
      if (!file) throw new StaticDeployError("session_contract");
      form.append(hash, new Blob([toBase64(file.body)], { type: file.type }), hash);
      uploaded++;
    }
    const result = await call(
      fetchImpl,
      base + "/assets/upload?base64=true",
      { method: "POST", headers: { Authorization: "Bearer " + session.jwt }, body: form },
      "upload",
    );
    if (typeof result?.jwt === "string") completion = result.jwt;
  }
  if (session.buckets.length && completion === session.jwt)
    throw new StaticDeployError("upload_incomplete");
  // 3. Deploy: assets only, no script, so no request ever invokes code here.
  const metadata = {
    compatibility_date: COMPATIBILITY_DATE,
    assets: {
      jwt: completion,
      config: { html_handling: "auto-trailing-slash", not_found_handling: "404-page" },
    },
  };
  const form = new FormData();
  form.append(
    "metadata",
    new Blob([JSON.stringify(metadata)], { type: "application/json" }),
    "metadata.json",
  );
  await call(
    fetchImpl,
    base + "/scripts/" + scriptName,
    { method: "PUT", headers: auth, body: form },
    "deploy",
  );
  return { files: files.size, uploaded };
}

const fingerprint = (rows) =>
  rows
    .map((r) => r.site_id + ":" + r.epoch)
    .sort()
    .join(",");

// Reads live sites from the public projection and deploys them. Publishes
// can race: if the projection changed while deploying, deploy again so the
// last deploy always reflects a state read after the last change. Bounded;
// a later publish or a scheduled run repairs anything left.
export async function reconcileStaticSites(projection, deploy, maxRounds = 3) {
  const read = async () => {
    const result = await projection
      .prepare(
        "SELECT site_id, epoch, html FROM public_sites WHERE state = 'live' ORDER BY site_id",
      )
      .all();
    if (!Array.isArray(result?.results)) throw new StaticDeployError("projection_unavailable");
    return result.results;
  };
  let rows = await read();
  for (let round = 1; round <= maxRounds; round++) {
    const deployed = await deploy(buildSiteFiles(rows));
    const after = await read();
    if (fingerprint(after) === fingerprint(rows))
      return { ...deployed, sites: rows.length, rounds: round, settled: true };
    rows = after;
  }
  return { sites: rows.length, rounds: maxRounds, settled: false };
}
