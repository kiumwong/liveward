// Slice R prototype: fetch the server-owned R9.2 landing gate before
// composing the landing piece. Independent of the workspace mount
// flag. Fail-closed: anything except the exact canonical
// {"r92LandingEnabled":true} body from a no-store JSON 200 is off.
// No query/storage/global override, no retry, no stale enabled.
const MAX_BYTES = 128;
const canonical = (key) =>
  new RegExp(
    `^[\\t\\n\\r ]*\\{[\\t\\n\\r ]*"${key}"[\\t\\n\\r ]*:[\\t\\n\\r ]*true[\\t\\n\\r ]*\\}[\\t\\n\\r ]*$`,
  );

export const LANDING_FLAG_TIMEOUT_MS = 3000;

export const loadLandingFlag = (ports) =>
  loadFlag("/api/studio/landing-config", "r92LandingEnabled", ports);
// Inspiration in signed-in Create (#229): read only once the landing is on.
export const loadInspirationFlag = (ports) =>
  loadFlag("/api/studio/inspiration-config", "inspirationEnabled", ports);
// Review & publish (#62): read only once the private workspace is joined.
export const loadPublishingFlag = (ports) =>
  loadFlag("/api/studio/publishing-config", "publishingEnabled", ports);

async function loadFlag(path, key, { fetchFn, signal, timeoutMs = LANDING_FLAG_TIMEOUT_MS } = {}) {
  // Fail-closed bound: a hung gate must not hang landing
  // composition. Timeout aborts the fetch/body read and returns
  // off; a late canonical true after the bound is never honoured.
  const ctl = new globalThis.AbortController();
  const onOuterAbort = () => ctl.abort();
  if (signal?.aborted) return false;
  signal?.addEventListener?.("abort", onOuterAbort, { once: true });
  const bound = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : LANDING_FLAG_TIMEOUT_MS;
  const timer = globalThis.setTimeout(() => ctl.abort(), bound);
  try {
    if (typeof fetchFn !== "function") return false;
    const response = await fetchFn(path, {
      method: "GET",
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      referrerPolicy: "no-referrer",
      headers: { Accept: "application/json" },
      signal: ctl.signal,
    });
    if (
      ctl.signal.aborted ||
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
      void response?.body?.cancel?.().catch(() => {});
      return false;
    }
    const reader = response.body.getReader();
    const decoder = new globalThis.TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    let size = 0,
      raw = "";
    try {
      for (;;) {
        const part = await reader.read();
        if (ctl.signal.aborted) return false;
        if (part.done) return canonical(key).test(raw + decoder.decode());
        size += part.value.byteLength;
        if (size > MAX_BYTES) return false;
        raw += decoder.decode(part.value, { stream: true });
      }
    } finally {
      void reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  } catch {
    return false;
  } finally {
    globalThis.clearTimeout(timer);
    signal?.removeEventListener?.("abort", onOuterAbort);
  }
}
