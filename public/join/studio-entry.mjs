import { bootstrapStudioJoin } from "./studio-join.mjs";

// Browser entry (no-op under Node tests). Dot blocker 2: capture the
// actual canonical Save/generation/quota factories, not just mount.
if (
  typeof globalThis.document !== "undefined" &&
  typeof globalThis.fetch === "function" &&
  typeof globalThis.window !== "undefined"
) {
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
      // returns exact true. Absent/false/error = legacy untouched,
      // no landing module loaded. No global/query/storage override.
      // Create dispatch is joined.creationContract only.
      try {
        const { loadLandingFlag } = await import("../studio-landing-config-client.mjs");
        if (await loadLandingFlag({ fetchFn: globalThis.fetch.bind(globalThis) })) {
          const { composeLandingPiece } = await import("../lw-landing-entry.mjs");
          composeLandingPiece({
            document: globalThis.document,
            window: globalThis.window,
            env: { R92_FE1_ENABLED: "true" },
            joined,
            seam: globalThis.__LW_JOIN_SEAM__ ?? null,
          });
        }
      } catch {
        // Landing is presentation-only: a landing import/compose
        // failure leaves the joined workspace and legacy UI
        // untouched. Never mark the workspace unavailable here.
      }
      return joined;
    })
    .catch(() => {
      globalThis.window?.__LW_JOIN_SEAM__?.setWorkspaceUnavailable?.();
      globalThis.document.documentElement.dataset.workspaceMount = "off";
    });
}
