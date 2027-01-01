// Signed-in inspiration check for Create (#229): one permitted link per call,
// POST /api/references. Loaded only when the server says inspiration is on.
// No retry, no storage, no generation; the server re-validates the evidence
// again when it is sent with Create.
import { captureBinding, ACCOUNT_REF_HEADER } from "./bound-request.mjs";

const TIMEOUT_MS = 30_000;
const PHOTO_TIMEOUT_MS = 45_000;
const MAX_RESPONSE_CHARS = 100_000;
const failed = (code) => Object.freeze({ status: "failed", code });

export function createAccountReferenceClient({ fetchFn, getIdentity, clock = Date.now }) {
  // { status: "resolved", evidence } or { status: "failed", code }
  const check = async (path, kind, input, timeoutMs, fallback) => {
    const binding = captureBinding(getIdentity(), clock());
    if (!binding) return failed("sign_in_required");
    try {
      const response = await fetchFn(path, {
        method: "POST",
        signal: globalThis.AbortSignal.timeout(timeoutMs),
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        referrerPolicy: "no-referrer",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          "X-Liveward-Mutation": "1",
          [ACCOUNT_REF_HEADER]: binding.accountRef,
        },
        body: JSON.stringify({ ...input, authorized: true }),
      });
      const raw = await response.text();
      if (raw.length > MAX_RESPONSE_CHARS) return failed(fallback);
      const body = JSON.parse(raw);
      const evidence = body?.evidence;
      if (
        response.status === 200 &&
        body.status === "resolved" &&
        evidence?.schemaVersion === 1 &&
        evidence.kind === kind &&
        typeof evidence.source === "string" &&
        /^[a-f0-9]{64}$/.test(evidence.digest)
      )
        return Object.freeze({ status: "resolved", evidence });
      const code = body?.status === "reference_failed" ? body.code : body?.status;
      return failed(typeof code === "string" && response.status !== 200 ? code : fallback);
    } catch (error) {
      return failed(
        error?.name === "TimeoutError"
          ? kind === "photo"
            ? "photo_timeout"
            : "reference_timeout"
          : fallback,
      );
    }
  };
  return Object.freeze({
    resolve: (url) => check("/api/references", "website", { url }, TIMEOUT_MS, "fetch_failed"),
    // One image the browser already made smaller (#176). Only its style comes back.
    resolvePhoto: (image) =>
      check("/api/references/photo", "photo", { image }, PHOTO_TIMEOUT_MS, "photo_failed"),
  });
}
