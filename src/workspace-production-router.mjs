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
// Null until a separately reviewed production asset build pins its manifest.
// No environment value, query parameter or test fixture can replace this.
export const RELEASE_WORKSPACE_ASSETS = null;
const protectedPath = (path) =>
  path === "/api/projects" ||
  path.startsWith("/api/projects/") ||
  path === "/api/workspace" ||
  path.startsWith("/api/workspace/") ||
  ["/api/generate", "/api/publish", "/api/unpublish", "/api/references", "/api/metrics"].includes(
    path,
  );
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
  { release = RELEASE_WORKSPACE_ASSETS } = {},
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
    (path !== STUDIO_CONFIG_PATH && !protectedPath(path) && !runtimeAsset)
  )
    return null;
  const config = path === STUDIO_CONFIG_PATH;
  // Validate the request before any backend fetch or database work.
  if (config) {
    const preflight = studioWorkspaceConfig(request, {
      studioOrigin: env?.STUDIO_ORIGIN,
      enabled: false,
    });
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
    ledgerForRequest: makeFreeLedgerForRequest,
    readQuota: readFreeQuota,
    provider: { run: (id, options) => env.AI.run(id, options) },
  });
  return (await candidate(request, env)) ?? unavailable();
}
