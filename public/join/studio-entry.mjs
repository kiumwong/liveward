import { bootstrapStudioJoin } from "./studio-join.mjs";

// Presentation only: CSS hides every competing Studio surface until the
// server-owned landing result is known. Never set feature flags here.
export function finishStudioFirstPaint(doc, status) {
  const root = doc?.documentElement;
  if (!root?.dataset || !root.dataset.studioFirstPaint) return;
  const startup = doc.getElementById("studioStartup");
  const focused = startup?.contains?.(doc.activeElement);
  if (status === "enabled" || status === "disabled") {
    delete root.dataset.studioFirstPaint;
    // If the user tabbed to Reload while loading, don't strand focus.
    // The existing stage owner retains any focus already handed to it.
    if (focused) doc.getElementById("studioMain")?.focus?.();
  } else {
    root.dataset.studioFirstPaint = "unavailable";
    const line = doc.getElementById("studioStartupStatus");
    if (line) line.textContent = "Studio couldn't load. Reload to try again.";
  }
}

// Browser entry (no-op under Node tests). Dot blocker 2: capture the
// actual canonical Save/generation/quota factories, not just mount.
if (
  typeof globalThis.document !== "undefined" &&
  typeof globalThis.fetch === "function" &&
  typeof globalThis.window !== "undefined"
) {
  const doc = globalThis.document;
  const reload = doc.getElementById("studioStartupReload");
  reload?.addEventListener("click", (event) => {
    event.preventDefault();
    globalThis.window.location.reload();
  });
  Promise.all([
    import("../workspace-mount.mjs"),
    import("../account-generation-client.mjs"),
    import("../account-quota-client.mjs"),
  ])
    .then(async ([mountMod, genMod, quotaMod]) => {
      const joined = await bootstrapStudioJoin({
        document: globalThis.document,
        window: globalThis.window,
        fetchFn: globalThis.fetch.bind(globalThis),
        createStudioMount: mountMod.createStudioMount,
        createAccountGenerationClient: genMod.createAccountGenerationClient,
        createAccountQuotaClient: quotaMod.createAccountQuotaClient,
        // Import only after verified server flag, and require the genuine
        // production entry marker. Test staging is never a fallback.
        loadProductionWorkspace: () => import("/workspace-runtime/entry.mjs"),
      });
      // Slice R prototype: landing piece composes only when the
      // server landing-config gate (independent of workspace mount)
      // returns exact true. A confirmed false keeps the legacy stage;
      // unknown/error stays on the neutral recovery shell.
      // No global/query/storage override.
      // Create dispatch is joined.creationContract only.
      try {
        const { loadLandingFlagStatus, loadInspirationFlag, loadPhotoInspirationFlag } =
          await import("../studio-landing-config-client.mjs");
        const fetchFn = globalThis.fetch.bind(globalThis);
        const landingStatus = await loadLandingFlagStatus({ fetchFn });
        if (landingStatus === "enabled") {
          // Inspiration (#229) has its own server switch. Off or
          // unreadable keeps the composer's "not available yet" state.
          if (joined.creationContract && (await loadInspirationFlag({ fetchFn }))) {
            const { createAccountReferenceClient } = await import(
              "../account-reference-client.mjs"
            );
            joined.creationContract.enableInspiration(
              createAccountReferenceClient({ fetchFn, getIdentity: joined.identityHolder.get }),
              { photos: await loadPhotoInspirationFlag({ fetchFn }) },
            );
          }
          if (joined.creationContract) {
            const { createTestingModelsClient } = await import("../testing-models-client.mjs");
            joined.creationContract.enableTestingModels(
              createTestingModelsClient({ fetchFn, getIdentity: joined.identityHolder.get }),
            );
          }
          const { composeLandingPiece } = await import("../lw-landing-entry.mjs");
          const result = composeLandingPiece({
            document: globalThis.document,
            window: globalThis.window,
            env: { R92_FE1_ENABLED: "true" },
            joined,
            seam: globalThis.__LW_JOIN_SEAM__ ?? null,
          });
          finishStudioFirstPaint(doc, result.mounted ? "enabled" : "unavailable");
        } else finishStudioFirstPaint(doc, landingStatus);
      } catch {
        // Landing is presentation-only: don't tear down the joined
        // workspace. Show an honest reload path, not old clickable UI.
        finishStudioFirstPaint(doc, "unavailable");
      }
      // Review & publish (#62): its own server switch, default off. Off or
      // unreadable leaves "Publishing isn't available yet" as it is.
      try {
        const seam = globalThis.__LW_JOIN_SEAM__;
        const { loadPublishingFlag } = await import("../studio-landing-config-client.mjs");
        const fetchFn = globalThis.fetch.bind(globalThis);
        if (joined.enabled && seam && (await loadPublishingFlag({ fetchFn }))) {
          const { attachPublishing } = await import("../publish-studio-host.mjs");
          attachPublishing({ document: globalThis.document, fetchFn, seam, joined });
        }
      } catch {
        // The private workspace keeps working without it.
      }
      return joined;
    })
    .catch(() => {
      globalThis.window?.__LW_JOIN_SEAM__?.setWorkspaceUnavailable?.();
      globalThis.document.documentElement.dataset.workspaceMount = "off";
      finishStudioFirstPaint(doc, "unavailable");
    });
}
