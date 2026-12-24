import { studioModeAllowed } from "./studio-client-mode.mjs";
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

export function createStudioBuffer({ mode, maxDrafts = 8, clock = Date.now } = {}) {
  if (
    !studioModeAllowed(mode) ||
    !Number.isSafeInteger(maxDrafts) ||
    maxDrafts < 1 ||
    maxDrafts > 8
  )
    throw Error("Local Studio buffer requires explicit test configuration");
  const owners = new Map();
  let epoch = 0;
  let active = null;
  let count = 0;

  function activate(owner, lease = () => true) {
    // Even a failed identity transition must invalidate previous handles.
    const captured = ++epoch;
    active = null;
    if (!validOwner(owner)) throw Error("Verified opaque account identity required");
    active = owner;
    const isCurrent = () => {
      if (active !== owner || epoch !== captured) return false;
      if (lease() === true) return true;
      // Once a lease fails, a clock correction must never revive the old handle.
      epoch++;
      active = null;
      return false;
    };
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
    // Only the synthetic fixtures use activate(owner). The authenticated mount
    // should provide the exact server binding, after its own response-epoch check.
    activate: (owner) => activate(owner),
    activateVerified(binding) {
      epoch++;
      active = null;
      const now = () => {
        try {
          const value = clock();
          return Number.isSafeInteger(value) && value >= 0 ? value : null;
        } catch {
          return null;
        }
      };
      let last = now();
      const expiry = typeof binding?.expiresAt === "string" ? Date.parse(binding.expiresAt) : NaN;
      if (
        binding?.status !== "authenticated" ||
        typeof binding.accountRef !== "string" ||
        !/^w1_[A-Za-z0-9_-]{43}$/.test(binding.accountRef) ||
        !Number.isSafeInteger(expiry) ||
        new Date(expiry).toISOString() !== binding.expiresAt ||
        last === null ||
        expiry <= last
      )
        throw Error("Current verified account binding required");
      return activate(binding.accountRef, () => {
        const current = now();
        if (current === null || current < last || current >= expiry) return false;
        last = current;
        return true;
      });
    },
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
