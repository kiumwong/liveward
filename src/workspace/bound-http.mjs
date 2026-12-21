// Explicit unmounted local adapter. No Worker route or numbered migration.
// Each request resolves its cookie and expected display namespace, then
// constructs stores whose every SQL actor also checks that verified owner.
import { createWorkspaceAccountBinding } from "./account-binding.mjs";
import { createD1WorkspaceStore } from "./d1.mjs";
import { createWorkspaceHttp } from "./http.mjs";
import { createRevisionStore } from "./revisions.mjs";

export async function createBoundWorkspaceHttp({ mode, studioOrigin, db, key, clock = Date.now }) {
  const accountBinding = await createWorkspaceAccountBinding({ mode, db, key, clock });
  return createWorkspaceHttp({
    mode,
    studioOrigin,
    accountBinding,
    clock,
    bindStores: (expectedAccountId) => ({
      store: createD1WorkspaceStore(db, { expectedAccountId }),
      revisions: createRevisionStore(db, { expectedAccountId }),
    }),
  });
}
