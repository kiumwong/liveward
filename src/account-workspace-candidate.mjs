import { workspaceModeAllowed, workspaceSourceFence } from "./workspace-production-policy.mjs";
// Local-only mounted Worker route composition. No production flag, runtime secret,
// migration, paid provider or production activation is introduced here.
import { createAccountGenerationHttp } from "./account-generation-http.mjs";
import { structuredGenerationEnabled } from "./section-generation.mjs";
import {
  createAccountGenerationStatusHttp,
  GENERATION_STATUS_PATH,
} from "./account-generation-status.mjs";
import { createAccountQuotaHttp } from "./account-quota-http.mjs";
import { STUDIO_CONFIG_PATH, studioWorkspaceConfig } from "./studio-workspace-config.mjs";
import { STUDIO_SECTION_CONFIG_PATH, studioSectionConfig } from "./studio-section-config.mjs";
import { createWorkspaceAccountBinding } from "./workspace/account-binding.mjs";
import { createBoundWorkspaceHttp } from "./workspace/bound-http.mjs";

const headers = {
  "Cache-Control": "no-store, private",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};
const refusal = (status, code) => Response.json({ status: code }, { status, headers });

export function createAccountWorkspaceCandidateRouter({
  mode,
  studioOrigin,
  key,
  ledgerForRequest,
  readQuota,
  provider,
} = {}) {
  if (
    !workspaceModeAllowed(mode) ||
    typeof ledgerForRequest !== "function" ||
    typeof provider?.run !== "function" ||
    !(key instanceof Uint8Array) ||
    key.byteLength !== 32
  )
    throw Error("Explicit local candidate ports required");
  const origin = new URL(studioOrigin);
  if (origin.protocol !== "https:" || origin.origin !== studioOrigin)
    throw Error("Explicit trusted HTTPS Studio origin required");
  const localKey = new Uint8Array(key);

  return async (request, env, ctx) => {
    const path = new URL(request.url).pathname;
    const mountReady =
      env?.WORKSPACE_MOUNT_ENABLED === "true" &&
      typeof env?.DB?.withSession === "function" &&
      typeof readQuota === "function";
    if (path === STUDIO_CONFIG_PATH)
      return studioWorkspaceConfig(request, { studioOrigin, enabled: mountReady });
    if (path === STUDIO_SECTION_CONFIG_PATH)
      return studioSectionConfig(request, { studioOrigin, workspaceReady: mountReady, env });
    const workspace =
      path === "/api/projects" ||
      path.startsWith("/api/projects/") ||
      path === "/api/workspace" ||
      path.startsWith("/api/workspace/");
    const generation = path === "/api/generate";
    // Disabled paths may not fall through into the legacy bearer path.
    // Keep external reference acquisition off until independently reviewed.
    if (["/api/publish", "/api/unpublish", "/api/references", "/api/metrics"].includes(path))
      return refusal(404, "disabled");
    if (!workspace && !generation) return null;
    try {
      if (!env?.DB || typeof env.DB.withSession !== "function") return refusal(503, "unavailable");
      if (path === "/api/workspace/quota") {
        const accountBinding = await createWorkspaceAccountBinding({
          mode,
          db: env.DB.withSession("first-primary"),
          key: localKey,
        });
        return await createAccountQuotaHttp({
          mode,
          studioOrigin,
          db: env.DB,
          accountBinding,
          readQuota: typeof readQuota === "function" ? (ctx) => readQuota(env.DB, ctx) : undefined,
        })(request);
      }
      if (path === GENERATION_STATUS_PATH) {
        const accountBinding = await createWorkspaceAccountBinding({
          mode,
          db: env.DB.withSession("first-primary"),
          key: localKey,
        });
        return await createAccountGenerationStatusHttp({
          mode,
          studioOrigin,
          db: env.DB,
          accountBinding,
        })(request);
      }
      if (generation) {
        const accountBinding = await createWorkspaceAccountBinding({
          mode,
          db: env.DB.withSession("first-primary"),
          key: localKey,
        });
        const ledger = await ledgerForRequest(env.DB, workspaceSourceFence(mode));
        return await createAccountGenerationHttp({
          mode,
          studioOrigin,
          configuredModel: env.AI_MODEL,
          ledger,
          accountBinding,
          provider,
          deliveryDb: env.DB,
          // Section-based generation shares the section editing switch (#69).
          structuredGeneration: structuredGenerationEnabled(env),
          waitUntil: ctx?.waitUntil ? (work) => ctx.waitUntil(work) : undefined,
        })(request);
      }
      const handle = await createBoundWorkspaceHttp({
        mode,
        studioOrigin,
        db: env.DB,
        key: localKey,
        // Off unless this exact switch is set (#69); not set anywhere.
        sectionEditing: structuredGenerationEnabled(env),
      });
      return (await handle(request)) ?? refusal(404, "not_found");
    } catch {
      return refusal(503, "unavailable");
    }
  };
}
