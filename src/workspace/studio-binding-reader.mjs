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

async function readSmallJson(response) {
  if (!response.body) throw Error("Missing binding response");
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maximumBytes) throw Error("Binding response too large");
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } catch (cause) {
    // Do not allow cancellation failure or a stalled producer to mask refusal.
    void reader.cancel().catch(() => {});
    throw cause;
  } finally {
    reader.releaseLock();
  }
}

export function createStudioBindingReader({ mode, transport, clock = Date.now } = {}) {
  if (mode !== "test" || typeof transport !== "function")
    throw Error("Local account binding reader requires test configuration");
  return async function readBinding() {
    try {
      const response = await transport(endpoint, {
        method: "GET",
        mode: "same-origin",
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
      });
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
      const value = await readSmallJson(response);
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
  };
}
