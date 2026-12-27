// Fetch the server-owned presentation configuration before selecting Studio
// UI. No local/session storage, query override, account token or route switch.
// A caller still needs a verified account and canonical API admission.
const PATH = "/api/studio/config";
const MAX_BYTES = 128;
const canonical =
  /^[\t\n\r ]*\{[\t\n\r ]*"workspaceMountEnabled"[\t\n\r ]*:[\t\n\r ]*true[\t\n\r ]*\}[\t\n\r ]*$/;

async function readConfig(response, signal) {
  if (
    !response?.body ||
    response.status !== 200 ||
    response.redirected ||
    response.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !==
      "application/json" ||
    !response.headers
      .get("Cache-Control")
      ?.split(",")
      .some((v) => v.trim().toLowerCase() === "no-store")
  ) {
    void response?.body?.cancel().catch(() => {});
    return false;
  }
  const reader = response.body.getReader();
  const decoder = new globalThis.TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const cancel = () => void reader.cancel().catch(() => {});
  signal?.addEventListener("abort", cancel, { once: true });
  let size = 0,
    raw = "";
  try {
    while (!signal?.aborted) {
      const part = await reader.read();
      if (signal?.aborted) return false;
      if (part.done) return canonical.test(raw + decoder.decode());
      size += part.value.byteLength;
      if (size > MAX_BYTES) return false;
      raw += decoder.decode(part.value, { stream: true });
    }
    return false;
  } finally {
    signal?.removeEventListener("abort", cancel);
    cancel();
    reader.releaseLock();
  }
}

// Exactly one GET; caller owns optional explicit cancellation and mounting.
// Failure is disabled, never an automatic retry or a stale enabled result.
async function fetchFlag(fetchFn, signal) {
  try {
    if (typeof fetchFn !== "function" || signal?.aborted) return false;
    const response = await fetchFn(PATH, {
      method: "GET",
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      referrerPolicy: "no-referrer",
      headers: { Accept: "application/json" },
      ...(signal ? { signal } : {}),
    });
    if (signal?.aborted) {
      void response?.body?.cancel().catch(() => {});
      return false;
    }
    const enabled = await readConfig(response, signal);
    return enabled && !signal?.aborted;
  } catch {
    return false;
  }
}

export async function loadWorkspaceMountFlag({ fetchFn, signal } = {}) {
  if (signal?.aborted) return false;
  const controller = new globalThis.AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener("abort", abort, { once: true });
  const timeout = globalThis.setTimeout(abort, 10000);
  let cancel;
  try {
    const stopped = new Promise((resolve) => {
      cancel = () => resolve(false);
      controller.signal.addEventListener("abort", cancel, { once: true });
    });
    return await Promise.race([fetchFlag(fetchFn, controller.signal), stopped]);
  } catch {
    return false;
  } finally {
    globalThis.clearTimeout(timeout);
    signal?.removeEventListener("abort", abort);
    if (cancel) controller.signal.removeEventListener("abort", cancel);
  }
}
