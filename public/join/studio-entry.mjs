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
      // Slice K: landing piece composes here. R9.2 stays independently
      // flag-off: it mounts only on an explicit server-injected R92
      // "true", never as a side effect of Workspace being enabled
      // (Dot single-integration plan, #58 8046935054). Otherwise legacy
      // Studio is untouched and no landing module is loaded. Create
      // dispatch is joined.creationContract only — no second pipeline.
      if (globalThis.__LW_R92_FE1_ENABLED__ === "true") {
        const { composeLandingPiece } = await import("../lw-landing-entry.mjs");
        composeLandingPiece({
          document: globalThis.document,
          window: globalThis.window,
          env: { R92_FE1_ENABLED: "true" },
          joined,
          seam: globalThis.__LW_JOIN_SEAM__ ?? null,
        });
      }
      return joined;
    })
    .catch(() => {
      globalThis.window?.__LW_JOIN_SEAM__?.setWorkspaceUnavailable?.();
      globalThis.document.documentElement.dataset.workspaceMount = "off";
    });
}
