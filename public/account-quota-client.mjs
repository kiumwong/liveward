// Read-only Studio v0.5.9 quota transport. Explicit construction only.
// The real editor owns rendering, refresh scheduling and account invalidation.
// Nothing here grants permission to Generate or Refine.
import { ACCOUNT_REF_HEADER, captureBinding } from "./bound-request.mjs";

const DAY = 86_400_000;
const MAX_AGE = 60_000;
const MAX_BYTES = 4096;
const KEYS = Object.freeze([
  "status",
  "known",
  "observedAtMs",
  "resetAtUtc",
  "generateCap",
  "generateRemaining",
  "refineCap",
  "refineRemaining",
  "sharedAttemptCap",
  "sharedAttemptsRemaining",
  "sharedComputeExhausted",
  "inFlight",
  "guestGenerationEnabled",
]);
const unknown = () => Object.freeze({ status: "unknown", known: false });
const outcome = (status) => Object.freeze({ status });
const exact = (value, keys) =>
  !!value &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.keys(value).length === keys.length &&
  keys.every((k) => Object.hasOwn(value, k));
const within = (v, cap) => Number.isSafeInteger(v) && v >= 0 && v <= cap;
const sameBinding = (a, b) =>
  !!a && !!b && a.epoch === b.epoch && a.accountRef === b.accountRef && a.expiresAt === b.expiresAt;

function knownSnapshot(data, now) {
  try {
    if (
      !exact(data, KEYS) ||
      data.status !== "known" ||
      data.known !== true ||
      !Number.isSafeInteger(now) ||
      now < 0 ||
      !Number.isSafeInteger(data.observedAtMs) ||
      data.observedAtMs < 0 ||
      data.observedAtMs > now ||
      now - data.observedAtMs > MAX_AGE ||
      Math.floor(data.observedAtMs / DAY) !== Math.floor(now / DAY) ||
      data.resetAtUtc !== new Date((Math.floor(now / DAY) + 1) * DAY).toISOString() ||
      data.generateCap !== 2 ||
      !within(data.generateRemaining, 2) ||
      data.refineCap !== 3 ||
      !within(data.refineRemaining, 3) ||
      data.sharedAttemptCap !== 25 ||
      !within(data.sharedAttemptsRemaining, 25) ||
      typeof data.sharedComputeExhausted !== "boolean" ||
      typeof data.inFlight !== "boolean" ||
      data.guestGenerationEnabled !== false
    )
      return null;
    return Object.freeze(Object.fromEntries(KEYS.map((k) => [k, data[k]])));
  } catch {
    return null;
  }
}

async function readJson(response, current) {
  if (
    !response?.body ||
    response.redirected ||
    !Number.isInteger(response.status) ||
    response.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/json"
  )
    return null;
  const reader = response.body.getReader();
  const decoder = new globalThis.TextDecoder("utf-8", { fatal: true });
  let size = 0,
    raw = "";
  try {
    while (current()) {
      const part = await reader.read();
      if (!current()) return null;
      if (part.done) return JSON.parse(raw + decoder.decode());
      size += part.value.byteLength;
      if (size > MAX_BYTES) return null;
      raw += decoder.decode(part.value, { stream: true });
    }
    return null;
  } catch {
    return null;
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

// Every refresh invalidates the prior display immediately. Only the latest
// request may publish a snapshot. The caller renders readView() at paint time
// (not a cached return value), including on expiry/focus/account changes.
// clear() invalidates during Generate/Refine submission or sign-out.
export function createAccountQuotaClient({ fetchFn, getIdentity, clock = Date.now } = {}) {
  if (![fetchFn, getIdentity, clock].every((fn) => typeof fn === "function"))
    throw Error("Explicit account quota ports required");
  let latest = null,
    snapshot = null;
  const clear = () => {
    latest = null;
    snapshot = null;
  };
  return Object.freeze({
    clear,
    readView() {
      try {
        const now = clock();
        if (!snapshot || !sameBinding(snapshot.binding, captureBinding(getIdentity(), now)))
          return unknown();
        if (now < snapshot.startedAt) return unknown();
        return knownSnapshot(snapshot.data, now) ?? unknown();
      } catch {
        return unknown();
      }
    },
    async refresh() {
      const request = Symbol();
      latest = request;
      snapshot = null;
      let binding, startedAt;
      try {
        startedAt = clock();
        binding = captureBinding(getIdentity(), startedAt);
      } catch {
        return outcome("unknown");
      }
      if (latest !== request) return outcome("superseded");
      if (!binding) return outcome("sign_in_required");
      const current = () => {
        try {
          const now = clock();
          return (
            latest === request &&
            now >= startedAt &&
            sameBinding(binding, captureBinding(getIdentity(), now))
          );
        } catch {
          return false;
        }
      };
      const stale = () => outcome(latest === request ? "session_changed" : "superseded");
      try {
        if (!current()) return stale();
        const response = await fetchFn("/api/workspace/quota", {
          method: "GET",
          credentials: "same-origin",
          cache: "no-store",
          redirect: "error",
          referrerPolicy: "no-referrer",
          headers: { [ACCOUNT_REF_HEADER]: binding.accountRef, Accept: "application/json" },
        });
        if (!current()) {
          void response?.body?.cancel().catch(() => {});
          return stale();
        }
        const data = await readJson(response, current);
        if (!current()) return stale();
        if (
          response.status === 401 &&
          exact(data, ["status", "known"]) &&
          data.known === false &&
          data.status === "sign_in_required"
        )
          return outcome("sign_in_required");
        if (
          response.status === 409 &&
          exact(data, ["status", "known"]) &&
          data.known === false &&
          data.status === "session_changed"
        )
          return outcome("session_changed");
        if (response.status !== 200) return outcome("unknown");
        const validated = knownSnapshot(data, clock());
        if (!validated) return outcome("unknown");
        if (!current()) return stale();
        snapshot = { binding, startedAt, data: validated };
        return outcome("updated");
      } catch {
        return current() ? outcome("unknown") : stale();
      }
    },
  });
}
