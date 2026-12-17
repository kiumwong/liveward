// Local, memory-only unsaved draft isolation for the Studio integration.
// The caller must supply an opaque, verified stable account ID (never email,
// profile data or a browser-invented identity) and invalidate on identity loss.
// No storage, transport, rendering or production mount.
import { validPrivateDocument } from "./document.mjs";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const validId = (value) => typeof value === "string" && uuid.test(value);
const validOwner = (value) => typeof value === "string" && /^[A-Za-z0-9_-]{16,128}$/.test(value);
const validVersion = (value) =>
  Number.isSafeInteger(value) && value >= 0 && value < Number.MAX_SAFE_INTEGER;
const closed = () => ({ status: "session_changed" });

export function createStudioBuffer({ mode, maxDrafts = 8 } = {}) {
  if (mode !== "test" || !Number.isSafeInteger(maxDrafts) || maxDrafts < 1 || maxDrafts > 8)
    throw Error("Local Studio buffer requires explicit test configuration");
  const owners = new Map();
  let epoch = 0;
  let active = null;
  let count = 0;

  function activate(owner) {
    // Even a failed identity transition must invalidate previous handles.
    const captured = ++epoch;
    active = null;
    if (!validOwner(owner)) throw Error("Verified opaque account identity required");
    active = owner;
    const isCurrent = () => active === owner && epoch === captured;
    const entries = () => owners.get(owner);
    return Object.freeze({
      isCurrent,
      read(projectId) {
        if (!isCurrent()) return closed();
        if (!validId(projectId)) return { status: "invalid" };
        const record = entries()?.get(projectId);
        return record ? { status: "ok", draft: { ...record } } : { status: "empty" };
      },
      retain({ projectId, baseRevisionId, draftVersion, html } = {}) {
        if (!isCurrent()) return closed();
        if (
          !validId(projectId) ||
          !validVersion(draftVersion) ||
          !(draftVersion === 0 ? baseRevisionId === null : validId(baseRevisionId)) ||
          !validPrivateDocument({ documentContractVersion: 1, html })
        )
          return { status: "invalid" };
        let records = entries();
        if (!records?.has(projectId) && count >= maxDrafts) return { status: "capacity" };
        if (!records) {
          records = new Map();
          owners.set(owner, records);
        }
        if (!records.has(projectId)) count++;
        records.set(projectId, { projectId, baseRevisionId, draftVersion, html });
        return { status: "retained" };
      },
      // Compare the exact snapshot before discarding. A save of earlier bytes
      // must never remove edits typed while that save was in flight.
      discard(snapshot) {
        if (!isCurrent()) return closed();
        if (!snapshot || !validId(snapshot.projectId)) return { status: "invalid" };
        const records = entries();
        const stored = records?.get(snapshot.projectId);
        if (!stored) return { status: "empty" };
        if (
          stored.baseRevisionId !== snapshot.baseRevisionId ||
          stored.draftVersion !== snapshot.draftVersion ||
          stored.html !== snapshot.html
        )
          return { status: "newer_local_draft" };
        records.delete(snapshot.projectId);
        count--;
        if (!records.size) owners.delete(owner);
        return { status: "discarded" };
      },
    });
  }
  return Object.freeze({
    activate,
    invalidate() {
      epoch++;
      active = null;
    },
    // Explicit end-of-session purge, not an automatic eviction policy.
    purge() {
      epoch++;
      active = null;
      owners.clear();
      count = 0;
    },
  });
}
