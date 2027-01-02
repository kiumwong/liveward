import { workspaceModeAllowed, workspaceSourceFence } from "./workspace-production-policy.mjs";
// Local-only mounted Worker route composition. No production flag, runtime secret,
// migration, paid provider or production activation is introduced here.
import { createAccountGenerationHttp } from "./account-generation-http.mjs";
import { liveModelIds } from "./live-progress.mjs";
import { assetsPhotosOptions } from "./photo-options.mjs";
import { reservePhotoCheck } from "./photo-inspiration.mjs";
import { structuredGenerationEnabled } from "./section-generation.mjs";
import {
  createAccountGenerationStatusHttp,
  GENERATION_STATUS_PATH,
} from "./account-generation-status.mjs";
import { createTestingModelsHttp, geminiTesting, MODELS_PATH } from "./gemini-testing.mjs";
import { MODELS } from "./generation.mjs";
import { countModelRequest, readModelRequests, readTestingLeft } from "./model-usage.mjs";
import { createAccountQuotaHttp } from "./account-quota-http.mjs";
import {
  ACCOUNT_PHOTO_PATH,
  ACCOUNT_REFERENCE_PATH,
  createAccountPhotoHttp,
  createAccountReferenceHttp,
  reserveReferenceCheck,
} from "./account-reference-http.mjs";
import {
  STUDIO_PUBLISHING_CONFIG_PATH,
  studioInspirationEnabled,
  studioPhotoInspirationEnabled,
  studioPublishingConfig,
} from "./studio-landing-config.mjs";
import { STUDIO_CONFIG_PATH, studioWorkspaceConfig } from "./studio-workspace-config.mjs";
import { STUDIO_SECTION_CONFIG_PATH, studioSectionConfig } from "./studio-section-config.mjs";
import { createWorkspaceAccountBinding } from "./workspace/account-binding.mjs";
import { createBoundWorkspaceHttp } from "./workspace/bound-http.mjs";
import { createPublicationHttp, isPublicationPath } from "./workspace/publication-http.mjs";
import { createWorkspacePublisher } from "./workspace/publication.mjs";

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
  // Publishing (#62): { sitesOrigin, projection, build, limits, check }. The
  // release supplies it only on the reviewed publishing schema, so the switch
  // alone can't turn publishing on.
  publishing = null,
  rollingAutosave = false,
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
    const canPublish = mountReady && !!publishing && env.WORKSPACE_PUBLISHING === "on";
    if (path === STUDIO_PUBLISHING_CONFIG_PATH)
      return studioPublishingConfig(request, { studioOrigin, enabled: canPublish });
    const workspace =
      path === "/api/projects" ||
      path.startsWith("/api/projects/") ||
      path === "/api/workspace" ||
      path.startsWith("/api/workspace/");
    const generation = path === "/api/generate";
    // Disabled paths may not fall through into the legacy bearer path.
    // External reference reads stay off until they are independently reviewed
    // and WORKSPACE_INSPIRATION is separately switched on (#229).
    const reference = path === ACCOUNT_REFERENCE_PATH;
    const photo = path === ACCOUNT_PHOTO_PATH;
    if (
      ["/api/publish", "/api/unpublish", "/api/metrics"].includes(path) ||
      (reference && !studioInspirationEnabled(env)) ||
      (photo && !studioPhotoInspirationEnabled(env))
    )
      return refusal(404, "disabled");
    if (!workspace && !generation && !reference && !photo) return null;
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
      if (path === MODELS_PATH) {
        const accountBinding = await createWorkspaceAccountBinding({
          mode,
          db: env.DB.withSession("first-primary"),
          key: localKey,
        });
        return await createTestingModelsHttp({
          studioOrigin,
          accountBinding,
          gemini: geminiTesting(env),
          readRequests: () => readModelRequests(env.DB.withSession("first-primary")),
          readLeft: (id) => readTestingLeft(env.DB.withSession("first-primary"), id),
          builtIn: Object.entries(MODELS).map(([id, { label }]) => ({ id, label })),
        })(request);
      }
      if (reference || photo) {
        const accountBinding = await createWorkspaceAccountBinding({
          mode,
          db: env.DB.withSession("first-primary"),
          key: localKey,
        });
        if (photo)
          return await createAccountPhotoHttp({
            studioOrigin,
            accountBinding,
            reserve: (accountId) => reservePhotoCheck(env.DB, accountId),
            provider,
          })(request);
        return await createAccountReferenceHttp({
          studioOrigin,
          accountBinding,
          reserve: (accountId) => reserveReferenceCheck(env.DB, accountId),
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
          photoOptions: assetsPhotosOptions(env, new URL(request.url)),
          // Only where the owner can turn the form on when publishing.
          forms: canPublish && publishing.forms === true,
          photos: studioPhotoInspirationEnabled(env),
          gemini: geminiTesting(env),
          liveModels: liveModelIds(env),
          countRequest: (id) =>
            countModelRequest(env.DB, id, { sourceFence: workspaceSourceFence(mode) }),
          waitUntil: ctx?.waitUntil ? (work) => ctx.waitUntil(work) : undefined,
        })(request);
      }
      if (isPublicationPath(path)) {
        if (!canPublish) return refusal(404, "disabled");
        const db = env.DB.withSession("first-primary");
        return await createPublicationHttp({
          mode,
          studioOrigin,
          sitesOrigin: publishing.sitesOrigin,
          accountBinding: await createWorkspaceAccountBinding({ mode, db, key: localKey }),
          bindPublisher: (expectedAccountId) =>
            createWorkspacePublisher({
              ...publishing,
              db,
              expectedAccountId,
              sourceFence: workspaceSourceFence(mode),
            }),
        })(request);
      }
      const handle = await createBoundWorkspaceHttp({
        mode,
        studioOrigin,
        db: env.DB,
        key: localKey,
        dashboardPublication: !!publishing,
        // Off unless this exact switch is set (#69); not set anywhere.
        sectionEditing: structuredGenerationEnabled(env),
        rollingAutosave: mode === "test" && rollingAutosave === true,
        // The released workspace uses the same document-only restore contract.
        // Local callers still opt in explicitly; the verified production route owns mode.
        historyRestore:
          Boolean(workspaceSourceFence(mode)) ||
          (mode === "test" && env.WORKSPACE_HISTORY_RESTORE_ENABLED === "true"),
      });
      return (await handle(request)) ?? refusal(404, "not_found");
    } catch {
      return refusal(503, "unavailable");
    }
  };
}
