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
    .then(([mountMod, genMod, quotaMod]) =>
      bootstrapStudioJoin({
        document: globalThis.document,
        window: globalThis.window,
        fetchFn: globalThis.fetch.bind(globalThis),
        createStudioMount: mountMod.createStudioMount,
        createAccountGenerationClient: genMod.createAccountGenerationClient,
        createAccountQuotaClient: quotaMod.createAccountQuotaClient,
        // Import only after verified server flag, and require the genuine
        // production entry marker. Test staging is never a fallback.
        loadProductionWorkspace: () => import("/workspace-runtime/entry.mjs"),
      }),
    )
    .catch(() => {
      globalThis.window?.__LW_JOIN_SEAM__?.setWorkspaceUnavailable?.();
      globalThis.document.documentElement.dataset.workspaceMount = "off";
    });
}
