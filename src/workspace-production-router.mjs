import { createAccountWorkspaceCandidateRouter } from "./account-workspace-candidate.mjs";
import { makeFreeLedgerForRequest } from "./free-route-ledger.mjs";
import { readFreeQuota } from "./free-quota-projection.mjs";
import {
  productionWorkspaceRequested,
  verifyProductionWorkspace,
  verifiedWorkspaceAsset,
} from "./workspace-production-policy.mjs";
import { legacyWorkspaceIngressDisabled } from "./workspace-ingress-fence.mjs";
import { STUDIO_CONFIG_PATH, studioWorkspaceConfig } from "./studio-workspace-config.mjs";
import { STUDIO_SECTION_CONFIG_PATH, studioSectionConfig } from "./studio-section-config.mjs";
import { STUDIO_PUBLISHING_CONFIG_PATH, studioPublishingConfig } from "./studio-landing-config.mjs";
import { publishingPorts } from "./publication-release.mjs";
// Pinned by the reviewed V0.5.9 production asset build. No environment value,
// query parameter or test fixture can replace this. The source and incarnation
// IDs are generated offline and are written to production only by the
// separately approved cutover; the Worker verifies them against live state
// before any workspace route is served. Workspace stays disabled by default.
export const RELEASE_WORKSPACE_ASSETS = Object.freeze({
  assetPath: "/workspace-runtime/manifest.json",
  manifestSha256: "5d8c2d9017e548a05b82a02a71fa48e34ac9aa23fdeaa4a77629c55f950e41a7",
  schemaSha256: "0520aa266bc97b275e636c11c878851148d8d33fd5e29da83e90fba10313dc41",
  // The same schema plus migrations/0013_publication.sql (#62).
  publishingSchemaSha256: "b3d265e15337449905f4b3a171f9b93efceb4b10a5821a90f945986d0b142afe",
  // Additive rolling compatibility pins, independently rehearsed against
  // both source variants. This does not apply the proposed DDL or enable
  // automatic writes; those remain separate founder-authorized steps.
  rollingSchemaSha256: "61b5485be4bceea9bec929660354d7e7b929d0b25f55f7985ab74b2cafcfb234",
  rollingPublishingSchemaSha256: "2c221ac6d22df6715844e3576c2c3bf6ecace55cb6578ca6fbbef81b8ebf67e0",
  // Compatible private-name DDL variants, derived from exact synthetic
  // predecessors and rehearsed through operator close/erase/frozen replay.
  // The serving old schema remains valid; these pins do NOT apply a migration
  // or enable writes (verified metadata schema + separate flag required).
  metadataSchemaPins: Object.freeze({
    base: "702a716ba048592f467576965dcd02ee80f5dd491941400f26239935008573e2",
    publishing: "9e930f0a9902a841416f3259bab3c9e52693f598baaf880b0042646bfbb5e863",
    rolling: "7ab4462d4fbca76ae680c8b9133f0b11f92f47e250f479ae5f4b62eb45fd508e",
    rollingPublishing: "ed4fd9053980fb12037dec42a3252902a789103bfb4136f854937b061b33a646",
  }),
  receiptSchemaSha256: "aa80c9d5ba0b2e5748b61a9dedc886c7cb6fec74feb86bcd2313392d3d1a3afc",
  sourceId: "ef4a8eb7-fec6-4846-a189-a1c307f9f2c7",
  incarnation: "8b058b4d-f6a3-452b-a29e-c217ed2cde9d",
});
const protectedPath = (path) =>
  path === "/api/projects" ||
  path.startsWith("/api/projects/") ||
  path === "/api/workspace" ||
  path.startsWith("/api/workspace/") ||
  [
    "/api/generate",
    "/api/publish",
    "/api/unpublish",
    "/api/references",
    "/api/references/photo",
    "/api/metrics",
  ].includes(path);
const refuse = (status, code) =>
  Response.json(
    { status: code },
    {
      status,
      headers: {
        "Cache-Control": "private, no-store",
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff",
      },
    },
  );
const unavailable = () => refuse(503, "unavailable");
export async function productionWorkspaceRoute(
  request,
  env,
  { release = RELEASE_WORKSPACE_ASSETS, ctx } = {},
) {
  const path = new URL(request.url).pathname;
  const runtimeAsset = path === "/workspace-runtime" || path.startsWith("/workspace-runtime/");
  if (
    !productionWorkspaceRequested(env) &&
    legacyWorkspaceIngressDisabled(env) &&
    protectedPath(path)
  )
    return unavailable();
  if (runtimeAsset && !productionWorkspaceRequested(env))
    return new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
  if (
    !productionWorkspaceRequested(env) ||
    (path !== STUDIO_CONFIG_PATH &&
      path !== STUDIO_SECTION_CONFIG_PATH &&
      path !== STUDIO_PUBLISHING_CONFIG_PATH &&
      !protectedPath(path) &&
      !runtimeAsset)
  )
    return null;
  const sectionConfig = path === STUDIO_SECTION_CONFIG_PATH;
  const publishingConfig = path === STUDIO_PUBLISHING_CONFIG_PATH;
  const config = path === STUDIO_CONFIG_PATH || sectionConfig || publishingConfig;
  // Validate the request before any backend fetch or database work.
  if (config) {
    const answer = sectionConfig
      ? studioSectionConfig
      : publishingConfig
        ? studioPublishingConfig
        : studioWorkspaceConfig;
    const preflight = answer(request, { studioOrigin: env?.STUDIO_ORIGIN, enabled: false });
    if (preflight.status !== 200) return preflight;
  } else if (!runtimeAsset && release) {
    const url = new URL(request.url),
      source = request.headers.get("Origin"),
      site = request.headers.get("Sec-Fetch-Site");
    if (
      url.origin !== env?.STUDIO_ORIGIN ||
      url.search ||
      request.headers.has("Authorization") ||
      (source !== null && source !== url.origin) ||
      (site !== null && site !== "same-origin")
    )
      return refuse(403, "forbidden");
  }
  const verified = await verifyProductionWorkspace({
    env,
    release,
    request,
    assetOnly: runtimeAsset || config,
    requireSession: !runtimeAsset && !config,
  });
  if (runtimeAsset)
    return (
      (verified ? await verifiedWorkspaceAsset(request, env, verified) : null) ??
      new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } })
    );
  // Public config is presentation only; no D1 rows are read for anonymous
  // clients. The immutable descriptor and explicit readiness flags still
  // must exist. Every private API independently attests both databases.
  // Section editing presentation (#69): a separate boolean, so the exact
  // one-key workspace config above stays unchanged. True only with the same
  // asset-only workspace proof and WORKSPACE_SECTION_EDITING exactly "on".
  if (sectionConfig)
    return studioSectionConfig(request, {
      studioOrigin: env?.STUDIO_ORIGIN,
      workspaceReady: !!verified,
      env,
    });
  // Presentation only: every publishing request also checks the live schema.
  if (publishingConfig)
    return studioPublishingConfig(request, {
      studioOrigin: env?.STUDIO_ORIGIN,
      enabled: !!verified && env.WORKSPACE_PUBLISHING === "on" && publishingPorts(env) !== null,
    });
  if (config)
    return studioWorkspaceConfig(request, {
      studioOrigin: env?.STUDIO_ORIGIN,
      enabled: !!verified,
    });
  if (!verified) return unavailable();
  if (verified.anonymous)
    return refuse(
      401,
      path === "/api/workspace/account-binding" ? "anonymous" : "sign_in_required",
    );
  const candidate = createAccountWorkspaceCandidateRouter({
    mode: verified.mode,
    studioOrigin: verified.studioOrigin,
    key: verified.key,
    ledgerForRequest: (db, fence) =>
      makeFreeLedgerForRequest(db, fence, env.FOUNDER_ALLOWANCE_ACCOUNT_ID),
    readQuota: (db, context) => readFreeQuota(db, context, env.FOUNDER_ALLOWANCE_ACCOUNT_ID),
    provider: { run: (id, options) => env.AI.run(id, options) },
    publishing: verified.publishingSchema ? publishingPorts(env) : null,
  });
  return (await candidate(request, env, ctx)) ?? unavailable();
}
