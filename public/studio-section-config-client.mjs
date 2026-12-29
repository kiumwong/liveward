// Independent and default-off: do not add feature keys to /api/studio/config,
// whose exact-response parser is the existing workspace readiness gate.
const PATH = "/api/studio/section-config";
const MAX_BYTES = 128;
const canonical =
  /^[\t\n\r ]*\{[\t\n\r ]*"sectionEditingEnabled"[\t\n\r ]*:[\t\n\r ]*true[\t\n\r ]*\}[\t\n\r ]*$/;

async function read(response, signal) {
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
  signal.addEventListener("abort", cancel, { once: true });
  let size = 0;
  let raw = "";
  try {
    while (!signal.aborted) {
      const part = await reader.read();
      if (signal.aborted) return false;
      if (part.done) return canonical.test(raw + decoder.decode());
      size += part.value.byteLength;
      if (size > MAX_BYTES) return false;
      raw += decoder.decode(part.value, { stream: true });
    }
    return false;
  } finally {
    signal.removeEventListener("abort", cancel);
    cancel();
    reader.releaseLock();
  }
}

export async function loadSectionEditingFlag({ fetchFn, workspaceMounted = false, signal } = {}) {
  if (workspaceMounted !== true || typeof fetchFn !== "function" || signal?.aborted) return false;
  const controller = new globalThis.AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener("abort", abort, { once: true });
  const timer = globalThis.setTimeout(abort, 3000);
  let stop;
  try {
    const aborted = new Promise((resolve) => {
      stop = () => resolve(false);
      controller.signal.addEventListener("abort", stop, { once: true });
    });
    const fetchFlag = async () => {
      const response = await fetchFn(PATH, {
        method: "GET",
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
        referrerPolicy: "no-referrer",
        headers: { Accept: "application/json" },
        signal: controller.signal,
      });
      if (controller.signal.aborted) {
        void response?.body?.cancel().catch(() => {});
        return false;
      }
      return (await read(response, controller.signal)) && !controller.signal.aborted;
    };
    return await Promise.race([fetchFlag(), aborted]);
  } catch {
    return false;
  } finally {
    globalThis.clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
    if (stop) controller.signal.removeEventListener("abort", stop);
  }
}
