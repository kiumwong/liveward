// Explicit local adapter. Each request captures its cookie/display namespace,
// builds owner-scoped stores, and fences successful replies on the primary.
import {
  workspaceSourceFence,
  workspaceRollingCapability,
  workspaceMetadataCapability,
} from "../workspace-production-policy.mjs";
import { createWorkspaceAccountBinding } from "./account-binding.mjs";
import { createD1WorkspaceStore } from "./d1.mjs";
import { createWorkspaceHttp } from "./http.mjs";
import { createRevisionStore } from "./revisions.mjs";
import { createRollingAutosaveStore } from "./rolling-autosave.mjs";
import { createProjectMetadataStore } from "./project-metadata.mjs";
import { createProjectRevisionRestore } from "./project-revision-restore.mjs";
import { digestToken, readSessionCookie } from "../auth/session.mjs";
import { createAccountGenerationDelivery } from "../account-generation-delivery.mjs";

const headers = {
  "Cache-Control": "no-store, private",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};
const refuse = (status, error) => Response.json({ error }, { status, headers });

export async function createBoundWorkspaceHttp({
  mode,
  studioOrigin,
  db,
  key,
  clock = Date.now,
  sectionEditing = false,
  historyRestore = false,
  dashboardPublication = false,
  rollingAutosave = false,
  rollingWritesAllowed = rollingAutosave,
}) {
  const capability =
    mode === "test"
      ? {
          available: rollingAutosave === true,
          writeAllowed: rollingAutosave === true && rollingWritesAllowed === true,
        }
      : workspaceRollingCapability(mode);
  const metadataCapability = workspaceMetadataCapability(mode);
  const sourceFence = workspaceSourceFence(mode);
  const accountBinding = await createWorkspaceAccountBinding({ mode, db, key, clock });
  const verifyDelivery = createAccountGenerationDelivery({ db, clock, sourceFence });
  return async function handle(request) {
    const cookie = request.headers.get("Cookie");
    const ref = request.headers.get("X-Liveward-Account-Ref");
    const unchanged = () =>
      request.headers.get("Cookie") === cookie &&
      request.headers.get("X-Liveward-Account-Ref") === ref;
    let owner;
    // These captures are per invocation even when the constructor is shared
    // across parallel requests. Never retain the last verified owner globally.
    const binding = Object.assign((value) => accountBinding(value), {
      authorize: (value, expected) =>
        value === cookie && expected === ref && unchanged()
          ? accountBinding.authorize(value, expected)
          : Promise.resolve({ status: "session_changed" }),
    });
    const response = await createWorkspaceHttp({
      mode,
      studioOrigin,
      accountBinding: binding,
      clock,
      sectionEditing: sectionEditing === true,
      historyRestore: historyRestore === true,
      rollingAutosave: capability.available,
      rollingWritesAllowed: capability.writeAllowed,
      bindStores: (expectedAccountId) => {
        owner = expectedAccountId;
        const revisions = createRevisionStore(db, {
          expectedAccountId,
          sourceFence,
          rollingAutosave: capability.available,
        });
        return {
          store: createD1WorkspaceStore(db, {
            expectedAccountId,
            sourceFence,
            dashboardPublication,
          }),
          revisions,
          metadata: metadataCapability.available
            ? createProjectMetadataStore(db, { expectedAccountId, sourceFence })
            : null,
          rolling: capability.available
            ? createRollingAutosaveStore(db, { mode, expectedAccountId, sourceFence })
            : null,
          restore:
            historyRestore === true
              ? createProjectRevisionRestore(db, {
                  revisions,
                  expectedAccountId,
                  sourceFence,
                  documentOnly: sectionEditing !== true,
                })
              : null,
        };
      },
    })(request);
    if (!response?.ok || new URL(request.url).pathname === "/api/workspace/account-binding")
      return response;
    try {
      // The store's read/write was authorized at its own atomic SQL boundary.
      // This read is separate and can only withhold output; it never undoes a
      // committed Save or creates another operation.
      if (!unchanged()) return refuse(409, "session_changed");
      const sessionDigest = await digestToken(readSessionCookie(cookie));
      if (!owner || !sessionDigest) return refuse(503, "outcome_unconfirmed");
      const current = await verifyDelivery({ accountId: owner, sessionDigest });
      if (!unchanged()) return refuse(409, "session_changed");
      if (current === "session_changed") return refuse(401, "session_ended");
      if (current !== "authorized") return refuse(503, "outcome_unconfirmed");
      return response;
    } catch {
      return refuse(503, "outcome_unconfirmed");
    }
  };
}
