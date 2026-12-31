// Read-only Studio v0.5.9 quota transport. Explicit construction only.
// The real editor owns rendering, refresh scheduling and account invalidation.
// Nothing here grants permission to Generate or Refine.
import { ACCOUNT_REF_HEADER, captureBinding } from "./bound-request.mjs";

const DAY = 86_400_000;
const MAX_AGE = 60_000;
const MAX_BYTES = 4096;
const OBSERVATION_HEADER = "X-Liveward-Quota-Request";
const SERVER_TIME_HEADER = "X-Liveward-Quota-Server-Time";
const REQUEST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
// Small sampling/scheduling differences are allowed; use the larger elapsed
// measure conservatively, not the device's wall-clock offset.
const MAX_CLOCK_DIVERGENCE_MS = 1000;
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
export function sharedOnlyAllowance(view) {
  return (
    view?.generateCap === null &&
    view?.refineCap === null &&
    within(view.sharedAttemptsRemaining, 25) &&
    view.generateRemaining === view.sharedAttemptsRemaining &&
    view.refineRemaining === view.sharedAttemptsRemaining
  );
}
export function validPersonalAllowance(view) {
  return (
    sharedOnlyAllowance(view) ||
    (view?.generateCap === 2 &&
      within(view.generateRemaining, 2) &&
      view.refineCap === 3 &&
      within(view.refineRemaining, 3))
  );
}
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
      !validPersonalAllowance(data) ||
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

// Duplicate JSON keys are parser-differential smuggling (first-wins vs
// last-wins disagree); reject at every object level before JSON.parse.
function hasDuplicateJsonKeys(text) {
  let i = 0;
  const ws = () => {
    while (i < text.length && " \t\n\r".includes(text[i])) i++;
  };
  const str = () => {
    let out = "";
    i++;
    while (i < text.length && text[i] !== '"') {
      if (text[i] === "\\") {
        const m = text.slice(i, i + 6).match(/^\\u[0-9a-fA-F]{4}|^\\./);
        out += JSON.parse('"' + m[0] + '"');
        i += text[i + 1] === "u" ? 6 : 2;
      } else out += text[i++];
    }
    i++;
    return out;
  };
  const value = () => {
    ws();
    if (text[i] === "{") {
      i++;
      const keys = new Set();
      ws();
      if (text[i] === "}") {
        i++;
        return false;
      }
      for (;;) {
        ws();
        const k = str();
        if (keys.has(k)) return true;
        keys.add(k);
        ws();
        i++;
        if (value()) return true;
        ws();
        if (text[i] === ",") {
          i++;
          continue;
        }
        i++;
        return false;
      }
    }
    if (text[i] === "[") {
      i++;
      ws();
      if (text[i] === "]") {
        i++;
        return false;
      }
      for (;;) {
        if (value()) return true;
        ws();
        if (text[i] === ",") {
          i++;
          continue;
        }
        i++;
        return false;
      }
    }
    if (text[i] === '"') {
      str();
      return false;
    }
    while (i < text.length && !" ,}]".includes(text[i])) i++;
    return false;
  };
  try {
    return value();
  } catch {
    return true;
  }
}

async function readJson(response, current, signal) {
  if (
    !response?.body ||
    response.redirected ||
    !Number.isInteger(response.status) ||
    response.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/json"
  ) {
    void response?.body?.cancel().catch(() => {});
    return null;
  }
  const reader = response.body.getReader();
  const decoder = new globalThis.TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const cancel = () => void reader.cancel().catch(() => {});
  signal.addEventListener("abort", cancel, { once: true });
  let size = 0,
    raw = "";
  try {
    while (current()) {
      const part = await reader.read();
      if (!current()) return null;
      if (part.done) {
        const text = raw + decoder.decode();
        return hasDuplicateJsonKeys(text) ? null : JSON.parse(text);
      }
      size += part.value.byteLength;
      if (size > MAX_BYTES) return null;
      raw += decoder.decode(part.value, { stream: true });
    }
    return null;
  } catch {
    return null;
  } finally {
    signal.removeEventListener("abort", cancel);
    cancel();
    reader.releaseLock();
  }
}

// Every refresh invalidates the prior display immediately. Only the latest
// request may publish a snapshot. The caller renders readView() at paint time
// (not a cached return value), including on expiry/focus/account changes.
// clear() invalidates during Generate/Refine submission or sign-out.
export function createAccountQuotaClient({
  fetchFn,
  getIdentity,
  clock = Date.now,
  elapsedClock = () => globalThis.performance.now(),
  mintRequestId = () => globalThis.crypto.randomUUID(),
} = {}) {
  if (
    ![fetchFn, getIdentity, clock, elapsedClock, mintRequestId].every(
      (fn) => typeof fn === "function",
    )
  )
    throw Error("Explicit account quota ports required");
  let latest = null,
    snapshot = null;
  const elapsedSince = (startedAt, startedElapsed, now) => {
    const wall = now - startedAt;
    const monotonic = elapsedClock() - startedElapsed;
    if (
      !Number.isSafeInteger(now) ||
      !Number.isSafeInteger(startedAt) ||
      !Number.isFinite(monotonic) ||
      wall < 0 ||
      monotonic < 0 ||
      Math.abs(wall - monotonic) > MAX_CLOCK_DIVERGENCE_MS
    )
      return null;
    return Math.ceil(Math.max(wall, monotonic));
  };
  const clear = () => {
    latest = null;
    snapshot = null;
  };
  return Object.freeze({
    clear,
    readView() {
      const saved = snapshot;
      if (!saved) return unknown();
      try {
        const now = clock();
        const elapsed = elapsedSince(saved.startedAt, saved.startedElapsed, now);
        const current = sameBinding(saved.binding, captureBinding(getIdentity(), now));
        const view =
          current && elapsed !== null
            ? knownSnapshot(saved.data, saved.serverTime + elapsed)
            : null;
        if (snapshot !== saved) return unknown();
        if (!view) snapshot = null; // An expired/invalid view cannot revive.
        return view ?? unknown();
      } catch {
        if (snapshot === saved) snapshot = null;
        return unknown();
      }
    },
    async refresh() {
      const controller = new globalThis.AbortController();
      let timeout;
      const expired = new Promise((resolve) => {
        timeout = globalThis.setTimeout(() => {
          controller.abort();
          resolve(outcome("unknown"));
        }, 10000);
      });
      const work = async () => {
        const request = Symbol();
        latest = request;
        snapshot = null;
        let binding, startedAt, startedElapsed;
        try {
          startedAt = clock();
          startedElapsed = elapsedClock();
          binding = captureBinding(getIdentity(), startedAt);
        } catch {
          return outcome("unknown");
        }
        if (latest !== request) return outcome("superseded");
        if (!binding) return outcome("sign_in_required");
        const status = () => {
          if (latest !== request) return "superseded";
          if (controller.signal.aborted) return "unknown";
          try {
            const now = clock();
            if (elapsedSince(startedAt, startedElapsed, now) === null) return "unknown";
            if (!sameBinding(binding, captureBinding(getIdentity(), now))) return "session_changed";
            return latest === request ? "current" : "superseded";
          } catch {
            return "unknown";
          }
        };
        const current = () => status() === "current";
        const stale = () => {
          const reason = status();
          return outcome(reason === "current" ? "unknown" : reason);
        };
        try {
          if (!current()) return stale();
          const correlation = mintRequestId();
          if (typeof correlation !== "string" || !REQUEST_ID.test(correlation))
            return outcome("unknown");
          if (!current()) return stale();
          const response = await fetchFn("/api/workspace/quota", {
            signal: controller.signal,
            method: "GET",
            credentials: "same-origin",
            cache: "no-store",
            redirect: "error",
            referrerPolicy: "no-referrer",
            headers: {
              [ACCOUNT_REF_HEADER]: binding.accountRef,
              Accept: "application/json",
              [OBSERVATION_HEADER]: correlation,
            },
          });
          if (!current()) {
            void response?.body?.cancel().catch(() => {});
            return stale();
          }
          const data = await readJson(response, current, controller.signal);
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
          const rawServerTime = response.headers.get(SERVER_TIME_HEADER);
          if (
            response.headers.get(OBSERVATION_HEADER) !== correlation ||
            !response.headers
              .get("Cache-Control")
              ?.split(",")
              .some((v) => v.trim().toLowerCase() === "no-store") ||
            !/^(0|[1-9][0-9]{0,15})$/.test(rawServerTime ?? "")
          )
            return outcome("unknown");
          const serverTime = Number(rawServerTime);
          const elapsed = elapsedSince(startedAt, startedElapsed, clock());
          if (!Number.isSafeInteger(serverTime) || elapsed === null) return outcome("unknown");
          const authoritative = knownSnapshot(data, serverTime);
          const validated = authoritative && knownSnapshot(authoritative, serverTime + elapsed);
          if (!validated) return outcome("unknown");
          if (!current()) return stale();
          snapshot = { binding, startedAt, startedElapsed, serverTime, data: validated };
          return outcome("updated");
        } catch {
          return current() ? outcome("unknown") : stale();
        }
      };
      try {
        return await Promise.race([work(), expired]);
      } finally {
        globalThis.clearTimeout(timeout);
      }
    },
  });
}
