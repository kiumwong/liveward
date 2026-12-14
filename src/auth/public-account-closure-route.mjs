// Unmounted candidate; account closure is not complete data erasure.
// No runtime route or production enablement. Policy and close are server-only.
import { allowSessionMutation } from "./request-security.mjs";
import { digestToken } from "./session.mjs";

const root = "/api/auth/account/closure/";
const cookie = "__Host-liveward_session";
const operations = new Set(["status", "cancel", "confirm"]);
function reply(status, value) {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store, private",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
const denied = () => reply(403, { status: "denied" });

async function confirmation(request) {
  // Strict bounded JSON; never trust a client-provided subject or policy flag.
  const reader = request.body?.getReader();
  if (!reader) return false;
  const bytes = new Uint8Array(256);
  let count = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (count + value.byteLength > bytes.length) {
        await reader.cancel();
        return false;
      }
      bytes.set(value, count);
      count += value.byteLength;
    }
    const value = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, count)),
    );
    return value && Object.keys(value).length === 1 && value.confirmation === "DELETE";
  } catch {
    return false;
  } finally {
    reader.releaseLock();
  }
}

export function createAccountClosureRoute({
  enabled = false,
  origin,
  store,
  protectedSubject,
  approved = false,
  close,
}) {
  return async function handle(request) {
    try {
      const url = new URL(request.url);
      if (!url.pathname.startsWith(root)) return null;
      const operation = url.pathname.slice(root.length);
      if (!operations.has(operation)) return null;
      if (enabled !== true || approved !== true) return reply(404, { status: "disabled" });
      if (
        new URL(origin).protocol !== "https:" ||
        new URL(origin).origin !== origin ||
        url.origin !== origin ||
        url.search ||
        request.headers.has("Authorization") ||
        typeof protectedSubject !== "string" ||
        !protectedSubject ||
        typeof close !== "function"
      )
        return denied();
      if (operation === "status") {
        const source = request.headers.get("Origin");
        const site = request.headers.get("Sec-Fetch-Site");
        if (
          request.method !== "GET" ||
          (source !== null && source !== origin) ||
          (site !== null && site !== "same-origin")
        )
          return denied();
      } else if (request.method !== "POST" || !allowSessionMutation(request, origin)) {
        return denied();
      }
      const values = (request.headers.get("Cookie") ?? "")
        .split(";")
        .map((part) => part.trim())
        .filter((part) => part.split("=", 1)[0].trim() === cookie);
      if (values.length !== 1 || !values[0].startsWith(cookie + "=")) return denied();
      const sessionDigest = await digestToken(values[0].slice(cookie.length + 1));
      if (!sessionDigest) return denied();
      const record = await store.status({ sessionDigest });
      if (!record?.subject || record.subject === protectedSubject) return denied();
      if (operation === "status") {
        return reply(200, {
          available: true,
          status: record.phase === 2 ? "verified" : record.phase == null ? "available" : "waiting",
        });
      }
      if (operation === "cancel") {
        const cancelled = await store.cancel({ sessionDigest });
        return cancelled ? reply(200, { status: "cancelled" }) : denied();
      }
      if (record.phase !== 2 || !(await confirmation(request))) return denied();
      const closed = await close({
        sessionDigest,
        verifiedSubject: record.subject,
        protectedSubject,
        approved: true,
        confirmed: true,
      });
      // The injected closure primitive must recheck the proof atomically.
      // Never describe a partial closure as complete erasure.
      if (closed === true || closed === "closed") return reply(200, { status: "closed" });
      if (closed === "closed_pending_confirmation")
        return reply(202, { status: "closed_pending_confirmation" });
      if (closed === "not_closed") return reply(409, { status: "not_closed" });
      return reply(409, { status: "unconfirmed" });
    } catch {
      return reply(503, { status: "unavailable" });
    }
  };
}
