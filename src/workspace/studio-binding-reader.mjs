import { studioModeAllowed } from "./studio-client-mode.mjs";
// Unmounted account-binding reader. Only the explicit local test adapter may
// call it. The returned namespace is not a credential or an authorization.
const endpoint = "/api/workspace/account-binding";
const maximumBytes = 512;
const unavailable = () => ({ status: "unavailable" });
const exactKeys = (value, keys) =>
  value !== null &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.keys(value).length === keys.length &&
  keys.every((key) => Object.hasOwn(value, key));

async function readSmallJson(response, signal) {
  if (!response.body) throw Error("Missing binding response");
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let text = "";
  const cancel = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    signal.throwIfAborted();
    for (;;) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maximumBytes) throw Error("Binding response too large");
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } catch (cause) {
    // Do not allow cancellation failure or a stalled producer to mask refusal.
    cancel();
    throw cause;
  } finally {
    signal.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}

export function createStudioBindingReader({
  mode,
  transport,
  clock = Date.now,
  deadlineMs = 8000,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
} = {}) {
  if (
    !studioModeAllowed(mode) ||
    typeof transport !== "function" ||
    !Number.isSafeInteger(deadlineMs) ||
    deadlineMs < 1 ||
    deadlineMs > 10000
  )
    throw Error("Local account binding reader requires test configuration");
  async function request(signal) {
    try {
      signal.throwIfAborted();
      const response = await transport(endpoint, {
        method: "GET",
        mode: "same-origin",
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        signal,
      });
      if (signal.aborted) {
        // An injected transport might ignore abort and deliver a body later.
        if (response?.body && !response.body.locked) void response.body.cancel().catch(() => {});
        return unavailable();
      }
      if (
        !response ||
        response.redirected ||
        ![200, 401].includes(response.status) ||
        response.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !==
          "application/json" ||
        !response.headers
          .get("Cache-Control")
          ?.split(",")
          .some((directive) => directive.trim().toLowerCase() === "no-store")
      )
        return unavailable();
      const value = await readSmallJson(response, signal);
      signal.throwIfAborted();
      if (response.status === 401 && exactKeys(value, ["status"]) && value.status === "anonymous")
        return { status: "anonymous" };
      if (
        response.status !== 200 ||
        !exactKeys(value, ["status", "accountRef", "expiresAt"]) ||
        value.status !== "authenticated" ||
        typeof value.accountRef !== "string" ||
        !/^w1_[A-Za-z0-9_-]{43}$/.test(value.accountRef) ||
        typeof value.expiresAt !== "string"
      )
        return unavailable();
      const now = clock();
      const expiry = Date.parse(value.expiresAt);
      if (
        !Number.isSafeInteger(now) ||
        now < 0 ||
        !Number.isSafeInteger(expiry) ||
        expiry <= now ||
        new Date(expiry).toISOString() !== value.expiresAt
      )
        return unavailable();
      return { status: "authenticated", accountRef: value.accountRef, expiresAt: value.expiresAt };
    } catch {
      return unavailable();
    }
  }
  return async function readBinding({ signal: callerSignal } = {}) {
    if (callerSignal !== undefined && !(callerSignal instanceof AbortSignal)) return unavailable();
    const attempt = new AbortController();
    const signal = attempt.signal;
    const abort = () => attempt.abort();
    let timer = null;
    let settle;
    const stopped = new Promise((resolve) => {
      settle = () => resolve(unavailable());
      signal.addEventListener("abort", settle, { once: true });
    });
    try {
      const started = clock();
      if (!Number.isSafeInteger(started) || started < 0 || callerSignal?.aborted)
        return unavailable();
      callerSignal?.addEventListener("abort", abort, { once: true });
      timer = setTimer(abort, deadlineMs);
      // Race the entire operation, including a stalled response body.
      // Aborting the transport alone is not enough for injected transports
      // that do not honor the signal. A late result cannot win this race.
      const result = await Promise.race([stopped, request(signal)]);
      // Timers can be delayed during browser suspension. Recheck elapsed
      // time after the read so an already-late success cannot be presented.
      const ended = clock();
      if (
        signal.aborted ||
        !Number.isSafeInteger(ended) ||
        ended < started ||
        ended - started >= deadlineMs
      ) {
        abort();
        return unavailable();
      }
      return result;
    } catch {
      abort();
      return unavailable();
    } finally {
      callerSignal?.removeEventListener("abort", abort);
      signal.removeEventListener("abort", settle);
      if (timer !== null) clearTimer(timer);
    }
  };
}
