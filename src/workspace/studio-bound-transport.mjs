import { studioModeAllowed } from "./studio-client-mode.mjs";
// Test-only client seam. Capture one verified display epoch for the entire
// operation; never read the newer account's header on behalf of an older draft.
const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
const project = new RegExp(
  "^/api/projects/(" +
    uuid +
    ")(/history(?:/(" +
    uuid +
    ")(/restore)?)?|/draft(?:/operations/(" +
    uuid +
    "))?)?$",
);
// #69: read one section revision's rendered page (GET only).
const revisionRead = new RegExp("^/api/projects/" + uuid + "/revisions/" + uuid + "$");
const changed = () => Response.json({ error: "session_changed" }, { status: 409 });
const invalid = () => Response.json({ error: "invalid_request" }, { status: 400 });
const unavailable = () => Response.json({ error: "outcome_unconfirmed" }, { status: 503 });
const exactError = (value, code) =>
  value &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.keys(value).length === 1 &&
  value.error === code;

const rollingRoute = new RegExp(
  "^/api/projects/" + uuid + "/rolling-draft(?:/(promote|discard))?$",
);
const metadataRoute = new RegExp(
  "^/api/projects/" + uuid + "/metadata(?:/(check|cancel)|/operations/(" + uuid + "))?$",
);
function permitted(path, method, mode, rollingAutosave) {
  const metadata = typeof path === "string" && metadataRoute.exec(path);
  if (metadata)
    return (
      studioModeAllowed(mode) &&
      (metadata[1]
        ? method === "POST"
        : metadata[2]
          ? method === "GET"
          : method === "GET" || method === "PATCH")
    );
  if (path === "/api/workspace/rolling-capability")
    return studioModeAllowed(mode) && rollingAutosave === true && method === "GET";
  const rolling = typeof path === "string" && rollingRoute.exec(path);
  if (rolling)
    return (
      studioModeAllowed(mode) &&
      rollingAutosave === true &&
      (rolling[1] ? method === "POST" : method === "GET" || method === "PUT")
    );
  if (path === "/api/projects") return method === "GET" || method === "POST";
  if (typeof path === "string" && revisionRead.test(path)) return method === "GET";
  const match = typeof path === "string" && project.exec(path);
  if (!match) return false;
  if (match[3]) return studioModeAllowed(mode) && (match[4] ? method === "POST" : method === "GET");
  if (match[5] || match[2] === "/history") return method === "GET";
  if (match[2]) return method === "POST";
  return method === "GET" || method === "PATCH";
}

// Test-adapter default only; production policy/SLA remains a separate gate.
export function captureBoundStudioTransport({
  mode,
  controller,
  transport,
  rollingAutosave = false,
  deadlineMs = 15000,
  clock = () => performance.now(),
  setTimer = setTimeout,
  clearTimer = clearTimeout,
} = {}) {
  if (!studioModeAllowed(mode) || typeof transport !== "function") return null;
  if (!Number.isSafeInteger(deadlineMs) || deadlineMs < 1 || deadlineMs > 60000)
    throw Error("Invalid local workspace request deadline");
  const captured = controller?.capture();
  if (!captured || !/^w1_[A-Za-z0-9_-]{43}$/.test(captured.accountRef) || !captured.signal)
    return null;
  const lifetime = new AbortController();
  const current = () => {
    try {
      return (
        !lifetime.signal.aborted &&
        !captured.signal.aborted &&
        controller.current() === captured.handle
      );
    } catch {
      return false;
    }
  };
  const discard = (response) => {
    try {
      void response?.body?.cancel().catch(() => {});
    } catch {
      /* best effort */
    }
  };
  async function request(path, init = {}) {
    if (!current()) return changed();
    const method = init.method ?? "GET";
    const body = init.body;
    if (
      !permitted(path, method, mode, rollingAutosave) ||
      (method === "GET" ? body !== undefined : typeof body !== "string")
    )
      return invalid();
    const headers = new Headers();
    headers.set("X-Liveward-Account-Ref", captured.accountRef);
    // Only this exact read-only representation may cross the captured
    // transport. Do not forward arbitrary caller headers or credentials.
    if (
      method === "GET" &&
      path === "/api/projects" &&
      init.headers?.Accept === "application/vnd.liveward.dashboard+json"
    )
      headers.set("Accept", "application/vnd.liveward.dashboard+json");
    if (method !== "GET") {
      headers.set("Content-Type", "application/json");
      headers.set("X-Liveward-Mutation", "1");
    }
    const abort = new AbortController();
    const opts = {
      method,
      headers,
      credentials: "same-origin",
      redirect: "error",
      cache: "no-store",
      signal: abort.signal,
      ...(body === undefined ? {} : { body }),
    };
    const readClock = () => {
      try {
        const value = clock();
        return Number.isFinite(value) && value >= 0 ? value : null;
      } catch {
        return null;
      }
    };
    const started = readClock();
    if (started === null) return unavailable();
    let last = started;
    let raw;
    let timer;
    let stopped = false;
    let resolveStop;
    const stopResult = new Promise((resolve) => {
      resolveStop = resolve;
    });
    function stop(result) {
      if (!stopped) {
        stopped = true;
        abort.abort();
        discard(raw);
        resolveStop(result);
      }
      return result;
    }
    const onInvalidated = () => stop(changed());
    const check = () => {
      if (!current()) return stop(changed());
      if (stopped) return unavailable();
      const now = readClock();
      if (now === null || now < last || now - started >= deadlineMs) return stop(unavailable());
      last = now;
      return null;
    };
    const work = async () => {
      try {
        const before = check();
        if (before) return before;
        // No await between current/deadline check and actual dispatch.
        raw = await transport(path, opts);
        const atHeaders = check();
        if (atHeaders) {
          discard(raw);
          return atHeaders;
        }
        if (!raw || raw.redirected) return stop(unavailable());
        // The deadline covers the entire response, including JSON. Returning
        // headers alone would leave a save indefinitely pending on a stalled body.
        const value = await raw.json();
        const atBody = check();
        if (atBody) return atBody;
        if (raw.status === 409 || raw.status === 401) {
          if (
            (raw.status === 409 && exactError(value, "session_changed")) ||
            (raw.status === 401 && exactError(value, "session_ended"))
          ) {
            controller.invalidate();
            return changed();
          }
          if (raw.status === 409 && exactError(value, "conflict"))
            return Response.json({ error: "conflict" }, { status: 409 });
          if (
            raw.status === 409 &&
            metadataRoute.test(path) &&
            exactError(value, "metadata_paused")
          )
            return Response.json({ error: "metadata_paused" }, { status: 409 });
          if (raw.status === 409 && rollingAutosave === true && rollingRoute.test(path)) {
            for (const code of ["stale_base", "unsupported_revision", "rolling_paused"]) {
              if (exactError(value, code)) return Response.json({ error: code }, { status: 409 });
            }
          }
          return unavailable();
        }
        const status = raw.status;
        // Still fence the caller's eventual consumption, even after the
        // bounded parse finished. Never return old account data after a switch.
        return Object.freeze({
          status,
          redirected: false,
          async json() {
            return current() ? value : { error: "session_changed" };
          },
        });
      } catch {
        return stop(current() ? unavailable() : changed());
      }
    };
    try {
      captured.signal.addEventListener("abort", onInvalidated, { once: true });
      lifetime.signal.addEventListener("abort", onInvalidated, { once: true });
      if (!current()) return stop(changed());
      timer = setTimer(() => stop(current() ? unavailable() : changed()), deadlineMs);
      return await Promise.race([stopResult, work()]);
    } catch {
      return stop(current() ? unavailable() : changed());
    } finally {
      captured.signal.removeEventListener("abort", onInvalidated);
      lifetime.signal.removeEventListener("abort", onInvalidated);
      if (timer !== undefined) clearTimer(timer);
    }
  }
  return Object.freeze({
    transport: request,
    contextIsCurrent: current,
    close: () => lifetime.abort(),
  });
}
