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

export const loadLandingFlag = (ports) =>
  loadFlag("/api/studio/landing-config", "r92LandingEnabled", ports);
// Inspiration in signed-in Create (#229): read only once the landing is on.
export const loadInspirationFlag = (ports) =>
  loadFlag("/api/studio/inspiration-config", "inspirationEnabled", ports);

async function loadFlag(path, key, { fetchFn, signal } = {}) {
  try {
    if (typeof fetchFn !== "function" || signal?.aborted) return false;
    const response = await fetchFn(path, {
      method: "GET",
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      referrerPolicy: "no-referrer",
      headers: { Accept: "application/json" },
      ...(signal ? { signal } : {}),
    });
    if (
      signal?.aborted ||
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
        if (signal?.aborted) return false;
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
  }
}
