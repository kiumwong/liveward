import { digestToken, readSessionCookie } from "./auth/session.mjs";
import { sourceIdValid } from "./auth/closure-source-identity.mjs";
import {
  productionSchemaDigest,
  productionReceiptSchemaDigest,
  productionSchemaQuery,
} from "./workspace/schema-attestation.mjs";
// Production capability is process-local and minted only after the default
// Worker verifies the exact reviewed build and runtime prerequisites. It is
// never a string accepted from an environment variable or request.
const modes = new WeakMap();
const rollingModes = new WeakMap();
const metadataModes = new WeakMap();
// Only a process-local verified production mode may carry the attested
// rolling schema capability. Flags alone cannot construct it, and pausing
// automatic writes must keep existing private recovery/promotion possible.
export const workspaceRollingCapability = (mode) =>
  rollingModes.get(mode) ?? Object.freeze({ available: false, writeAllowed: false });
// #227 compatibility stage: exact release descriptors may pin metadata schemas.
// Routes consume the attested capability; writes still require separate activation.
export const workspaceMetadataCapability = (mode) =>
  metadataModes.get(mode) ?? Object.freeze({ available: false, writeAllowed: false });
export const workspaceSourceFence = (mode) => modes.get(mode);
export const workspaceModeAllowed = (mode) => mode === "test" || modes.has(mode);
export const productionWorkspaceRequested = (env) =>
  env?.WORKSPACE_MOUNT_ENABLED !== undefined &&
  env.WORKSPACE_MOUNT_ENABLED !== "false" &&
  env.WORKSPACE_MOUNT_ENABLED !== "";
export const WORKSPACE_MANIFEST_PATH = "/workspace-runtime/manifest.json";
export const WORKSPACE_MODULES = Object.freeze(
  [
    "entry.mjs",
    "studio-client-mode.mjs",
    "studio-binding-reader.mjs",
    "studio-binding-controller.mjs",
    "studio-buffer.mjs",
    "document.mjs",
    "studio-bound-client.mjs",
    "studio-bound-transport.mjs",
    "studio-bound-journal.mjs",
    "studio-journal.mjs",
    "studio-save-client.mjs",
  ].sort(),
);
const hex = /^[0-9a-f]{64}$/;
const rollingPinsValid = (release) => {
  const a = release.rollingSchemaSha256,
    b = release.rollingPublishingSchemaSha256;
  if (a === undefined && b === undefined) return true;
  if (!hex.test(a ?? "") || !hex.test(b ?? "") || !hex.test(release.publishingSchemaSha256 ?? ""))
    return false;
  const pins = [release.schemaSha256, release.publishingSchemaSha256, a, b];
  return new Set(pins).size === pins.length;
};
const metadataPinKeys = ["base", "publishing", "rolling", "rollingPublishing"];
const metadataPinsValid = (release) => {
  const pins = release.metadataSchemaPins;
  if (pins === undefined) return true;
  if (
    !pins ||
    typeof pins !== "object" ||
    Array.isArray(pins) ||
    Object.keys(pins).length !== metadataPinKeys.length ||
    !metadataPinKeys.every(
      (k) => Object.hasOwn(pins, k) && typeof pins[k] === "string" && hex.test(pins[k]),
    )
  )
    return false;
  const all = [
    release.schemaSha256,
    release.publishingSchemaSha256,
    release.rollingSchemaSha256,
    release.rollingPublishingSchemaSha256,
    ...metadataPinKeys.map((k) => pins[k]),
  ];
  return all.every((p) => typeof p === "string" && hex.test(p)) && new Set(all).size === all.length;
};
const validRelease = (release) =>
  release &&
  typeof release.manifestSha256 === "string" &&
  hex.test(release.manifestSha256) &&
  release.assetPath === WORKSPACE_MANIFEST_PATH &&
  hex.test(release.schemaSha256 ?? "") &&
  hex.test(release.receiptSchemaSha256 ?? "") &&
  (release.publishingSchemaSha256 === undefined || hex.test(release.publishingSchemaSha256)) &&
  rollingPinsValid(release) &&
  metadataPinsValid(release) &&
  sourceIdValid(release.sourceId) &&
  sourceIdValid(release.incarnation);
const sha256 = async (bytes) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
async function boundedAsset(response, maximum, mediaTypes) {
  if (
    response?.status !== 200 ||
    response.redirected ||
    !response.body ||
    !mediaTypes.includes(response.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase())
  )
    return null;
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > maximum) return null;
      chunks.push(part.value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    return bytes;
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
export async function verifyProductionWorkspace({
  env,
  release,
  request,
  assetOnly = false,
  requireSession = false,
} = {}) {
  // Never log or include secret content in a failure result.
  try {
    if (
      env?.WORKSPACE_MOUNT_ENABLED !== "true" ||
      env.WORKSPACE_RELEASE_READY !== "true" ||
      env.GOOGLE_AUTH_MODE !== "public" ||
      env.PUBLIC_GOOGLE_AUTH_ENABLED !== "true" ||
      !validRelease(release)
    )
      return null;
    const origin = env.STUDIO_ORIGIN;
    const url = new URL(request.url);
    if (
      typeof origin !== "string" ||
      url.protocol !== "https:" ||
      url.origin !== origin ||
      new URL(origin).origin !== origin ||
      !hex.test(env.WORKSPACE_ACCOUNT_REF_KEY ?? "") ||
      /^([0-9a-f]{2})\1{31}$/.test(env.WORKSPACE_ACCOUNT_REF_KEY) ||
      typeof env.DB?.withSession !== "function" ||
      typeof env.WORKSPACE_CLOSURE_LEDGER?.withSession !== "function" ||
      env.WORKSPACE_CLOSURE_LEDGER === env.DB ||
      typeof env.AI?.run !== "function" ||
      typeof env.ASSETS?.fetch !== "function"
    )
      return null;
    const res = await env.ASSETS.fetch(
      new Request(origin + WORKSPACE_MANIFEST_PATH, { redirect: "manual" }),
    );
    const bytes = await boundedAsset(res, 16384, ["application/json"]);
    if (!bytes || (await sha256(bytes)) !== release.manifestSha256) return null;
    const assetManifest = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (
      assetManifest.version !== 1 ||
      assetManifest.mode !== "production" ||
      JSON.stringify(Object.keys(assetManifest.files ?? {}).sort()) !==
        JSON.stringify(WORKSPACE_MODULES) ||
      !Object.values(assetManifest.files).every(
        (item) =>
          hex.test(item?.sha256 ?? "") &&
          Number.isSafeInteger(item.bytes) &&
          item.bytes > 0 &&
          item.bytes <= 1000000,
      )
    )
      return null;
    // Static code has no account authority. Do not spend D1 reads for each
    // public module; config and every private API still check runtime schema.
    if (assetOnly) return { studioOrigin: origin, manifestBytes: bytes, assetManifest };
    // Exact table/trigger/index/view definitions. Bound row count prevents an
    // unexpectedly large schema from being accepted or partially compared.
    // Unauthenticated requests cannot force the expensive schema/receipt
    // attestation. This indexed lookup is admission to the expensive check
    // only; the regular request binding and atomic SQL checks still apply.
    let preflightDigest;
    if (requireSession) {
      const header = request.headers.get("Cookie") ?? "";
      const named = header
        .split(";")
        .map((v) => v.trim())
        .filter((v) => v.split("=", 1)[0].trim() === "__Host-liveward_session");
      const token = named.length === 1 ? readSessionCookie(header) : null;
      preflightDigest = await digestToken(token);
      if (!preflightDigest) return { anonymous: true };
    }
    const primary = env.DB.withSession("first-primary");
    if (requireSession) {
      const known = await primary
        .prepare(
          `SELECT 1 AS authorized FROM auth_account_sessions s
        JOIN auth_accounts a ON a.id=s.account_id
        JOIN public_oauth_session_links l ON l.digest=s.digest
        JOIN public_oauth_flows f ON f.state_digest=l.state_digest AND f.phase=2
        WHERE s.digest=?1 AND s.revoked=0 AND s.expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER)
          AND a.active=1 AND a.issuer='https://accounts.google.com'`,
        )
        .bind(preflightDigest)
        .first();
      if (known?.authorized !== 1) return { anonymous: true };
    }
    const receiptPrimary = env.WORKSPACE_CLOSURE_LEDGER.withSession("first-primary");
    const [result, receiptSchema] = await Promise.all([
      primary.prepare(productionSchemaQuery).all(),
      receiptPrimary.prepare(productionSchemaQuery).all(),
    ]);
    // Existing schemas before and after publishing are accepted. A later release
    // may optionally pin both compatible rolling variants; publishing requires
    // its own schema variant and rolling requires its exact variant.
    const schema = result?.success === true ? await productionSchemaDigest(result.results) : null;
    const mp = release.metadataSchemaPins;
    const metadataSchema = schema !== null && !!mp && metadataPinKeys.some((k) => schema === mp[k]);
    const rollingSchema =
      schema !== null &&
      (schema === release.rollingSchemaSha256 ||
        schema === release.rollingPublishingSchemaSha256 ||
        (metadataSchema && (schema === mp.rolling || schema === mp.rollingPublishing)));
    const publishingSchema =
      schema !== null &&
      (schema === release.publishingSchemaSha256 ||
        schema === release.rollingPublishingSchemaSha256 ||
        (metadataSchema && (schema === mp.publishing || schema === mp.rollingPublishing)));
    if (
      schema === null ||
      (schema !== release.schemaSha256 && !publishingSchema && !rollingSchema && !metadataSchema) ||
      receiptSchema?.success !== true ||
      (await productionReceiptSchemaDigest(receiptSchema.results)) !== release.receiptSchemaSha256
    )
      return null;
    // Source and independently retained receipt ledger must belong to the
    // pinned source incarnation, be unfrozen and agree on the protected owner.
    // No identity is returned to the requesting browser.
    const ready = await primary
      .prepare(
        `SELECT d.id,d.restore_ready,a.incarnation,a.protected_account_id
      FROM deployment_identity d JOIN workspace_erasure_authority a
      ON a.singleton=1 AND a.source_id=d.id WHERE d.singleton=1`,
      )
      .first();
    if (
      ready?.restore_ready !== 1 ||
      ready.id !== release.sourceId ||
      ready.incarnation !== release.incarnation ||
      !sourceIdValid(ready.protected_account_id)
    )
      return null;
    const ledger = await receiptPrimary
      .prepare(
        `
      SELECT c.source_id,c.frozen,c.role,a.incarnation,a.protected_account_id
      FROM workspace_lifecycle_control c JOIN workspace_erasure_authority a
      ON a.singleton=1 AND a.source_id=c.source_id WHERE c.singleton=1
      AND NOT EXISTS (SELECT 1 FROM sqlite_schema WHERE type='table'
        AND name IN ('auth_accounts','workspace_projects','deployment_identity'))`,
      )
      .first();
    if (
      ledger?.frozen !== 0 ||
      ledger.role !== "workspace_receipt_ledger" ||
      ledger.source_id !== ready.id ||
      ledger.incarnation !== ready.incarnation ||
      ledger.protected_account_id !== ready.protected_account_id
    )
      return null;
    const mode = Object.freeze({});
    modes.set(
      mode,
      Object.freeze({ sourceId: release.sourceId, incarnation: release.incarnation }),
    );
    rollingModes.set(
      mode,
      Object.freeze({
        available: rollingSchema,
        writeAllowed: rollingSchema && env.WORKSPACE_ROLLING_AUTOSAVE === "on",
      }),
    );
    metadataModes.set(
      mode,
      Object.freeze({
        available: metadataSchema,
        writeAllowed: metadataSchema && env.WORKSPACE_PROJECT_METADATA === "on",
      }),
    );
    const key = Uint8Array.from(env.WORKSPACE_ACCOUNT_REF_KEY.match(/../g), (v) =>
      Number.parseInt(v, 16),
    );
    return {
      mode,
      studioOrigin: origin,
      key,
      manifestBytes: bytes,
      assetManifest,
      publishingSchema,
    };
  } catch {
    return null;
  }
}

// The Worker owns every production workspace module URL. No unverified,
// stale, extra, test or raw file can fall through to generic static assets.
export async function verifiedWorkspaceAsset(request, env, verified) {
  const url = new URL(request.url);
  if (request.method !== "GET" || url.search || url.origin !== verified?.studioOrigin) return null;
  const headers = {
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  };
  if (url.pathname === WORKSPACE_MANIFEST_PATH)
    return new Response(verified.manifestBytes, {
      headers: { ...headers, "Content-Type": "application/json" },
    });
  const name = url.pathname.slice("/workspace-runtime/".length);
  if (!WORKSPACE_MODULES.includes(name)) return null;
  try {
    const expected = verified.assetManifest.files[name];
    const response = await env.ASSETS.fetch(
      new Request(url.origin + url.pathname, { redirect: "manual" }),
    );
    const bytes = await boundedAsset(response, expected.bytes, [
      "application/javascript",
      "text/javascript",
    ]);
    if (!bytes || bytes.length !== expected.bytes || (await sha256(bytes)) !== expected.sha256)
      return null;
    return new Response(bytes, {
      headers: { ...headers, "Content-Type": "text/javascript; charset=utf-8" },
    });
  } catch {
    return null;
  }
}
