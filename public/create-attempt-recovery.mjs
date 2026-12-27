// Reload recovery for Create (#245). A page reload drops the response of a
// generation that was already sent. This keeps the one fact needed to ask the
// server about it afterwards: the operation id, bound to the opaque display ref
// of the account that sent it. Never the brief, the generated page, a title or
// a credential. Tab-scoped storage only; the server stays authoritative.
import { ACCOUNT_REF_HEADER, captureBinding } from "./bound-request.mjs";

const KEY = "lw-create-attempt-v1";
const ENDPOINT = "/api/workspace/generation-status";
const MAX_BYTES = 1024;
const TIMEOUT_MS = 10_000;
const MAX_RELEASE_SECONDS = 86_400;
const OP_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const REF = /^w1_[A-Za-z0-9_-]{43}$/;
const STATES = new Set([
  "in_progress",
  "unconfirmed",
  "interrupted",
  "finished",
  "failed_counted",
  "released",
  "not_found",
]);
// Results that say nothing certain about what the server did with the operation.
// Every other result is an answer, so the record has served its purpose.
const UNSETTLED = new Set([
  "unknown",
  "unavailable",
  "session_changed",
  "editor_changed",
  "replay",
  "conflict",
]);
const outcome = (status) => Object.freeze({ status });

export function createAttemptRecovery({
  fetchFn,
  getIdentity,
  storage = null,
  clock = Date.now,
} = {}) {
  if (typeof fetchFn !== "function" || typeof getIdentity !== "function")
    throw Error("Explicit transport and identity ports required");
  const binding = () => {
    try {
      return captureBinding(getIdentity(), clock());
    } catch {
      return null;
    }
  };
  const clear = () => {
    try {
      storage?.removeItem(KEY);
    } catch {
      // Storage may be blocked; the server still refuses a parallel generation.
    }
  };
  // Only the account that sent the attempt may see it. Signed out: keep it for
  // that account's return. A different account: drop it.
  const pending = () => {
    let record;
    try {
      const raw = storage?.getItem(KEY);
      if (!raw) return null;
      record = JSON.parse(raw);
    } catch {
      record = null;
    }
    if (
      !OP_ID.test(record?.operationId ?? "") ||
      !REF.test(record.accountRef ?? "") ||
      !Number.isSafeInteger(record.sentAt)
    ) {
      clear();
      return null;
    }
    const current = binding();
    if (!current) return null;
    if (current.accountRef !== record.accountRef) {
      clear();
      return null;
    }
    return Object.freeze({ operationId: record.operationId, sentAt: record.sentAt });
  };
  return Object.freeze({
    pending,
    clear,
    // Called immediately before the request leaves.
    sent({ operationId, accountRef, kind } = {}) {
      if (kind !== "generate") return;
      try {
        storage?.setItem(KEY, JSON.stringify({ operationId, accountRef, sentAt: clock() }));
      } catch {
        // Recovery is best effort; it must never stop a Create.
      }
    },
    settled(status) {
      if (typeof status === "string" && !UNSETTLED.has(status)) clear();
    },
    async check() {
      const attempt = pending();
      const before = binding();
      if (!attempt || !before) return outcome("none");
      const controller = new globalThis.AbortController();
      const timer = globalThis.setTimeout(() => controller.abort(), TIMEOUT_MS);
      try {
        const response = await fetchFn(ENDPOINT, {
          method: "GET",
          signal: controller.signal,
          credentials: "same-origin",
          cache: "no-store",
          redirect: "error",
          referrerPolicy: "no-referrer",
          headers: {
            Accept: "application/json",
            [ACCOUNT_REF_HEADER]: before.accountRef,
            "X-Liveward-Operation": attempt.operationId,
          },
        });
        const raw = await response.text();
        const now = binding();
        if (!now || now.accountRef !== before.accountRef || now.epoch !== before.epoch)
          return outcome("session_changed");
        if (response.status !== 200 || raw.length > MAX_BYTES) return outcome("unavailable");
        const data = JSON.parse(raw);
        if (
          data?.status !== "known" ||
          !STATES.has(data.state) ||
          !Number.isSafeInteger(data.releaseInSeconds) ||
          data.releaseInSeconds < 0 ||
          data.releaseInSeconds > MAX_RELEASE_SECONDS
        )
          return outcome("unavailable");
        return Object.freeze({
          status: "known",
          state: data.state,
          releaseInSeconds: data.releaseInSeconds,
          sentAt: attempt.sentAt,
        });
      } catch {
        return outcome("unavailable");
      } finally {
        globalThis.clearTimeout(timer);
      }
    },
  });
}

// The request may still be on its way when the page comes back, so "no such
// operation" is an answer only once it has had time to arrive.
const NOT_FOUND_GRACE_MS = 60_000;

/** Map a status check to a settled progress reason, or null while undecided. */
export function settledAttemptReason(check, now = Date.now()) {
  if (check?.status !== "known") return null;
  if (check.state === "finished") return "reload-generated";
  if (check.state === "failed_counted") return "counted";
  if (check.state === "interrupted") return "interrupted";
  if (check.state === "released") return "not-sent";
  if (check.state === "not_found")
    return now - check.sentAt >= NOT_FOUND_GRACE_MS ? "not-sent" : null;
  return null;
}
