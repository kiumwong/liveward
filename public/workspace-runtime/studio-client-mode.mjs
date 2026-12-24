// Internal browser composition marker. It is not authentication, a secret,
// or an admission credential. Server cookie/owner/ledger checks still apply.
export const PRODUCTION_STUDIO_MODE = Symbol("liveward-reviewed-workspace-runtime");
export const studioModeAllowed = (mode) => mode === "test" || mode === PRODUCTION_STUDIO_MODE;
export const studioJournalPrefix = (mode) =>
  mode === "test" ? "lw-test-" : mode === PRODUCTION_STUDIO_MODE ? "lw-workspace-v1-" : null;
