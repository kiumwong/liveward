// Signed-in inspiration check (#229): one permitted public link in, one
// website evidence record out. Mounted only while WORKSPACE_INSPIRATION is
// "on" (see account-workspace-candidate.mjs). It charges no generation and
// stores or logs neither the link nor the evidence. The browser-rendering
// fallback is deliberately not wired here: it spends a shared daily allowance.
import { allowSessionMutation } from "./auth/request-security.mjs";
import { inspectInspirationLink, ReferenceError } from "./references.mjs";

export const ACCOUNT_REFERENCE_PATH = "/api/references";
const MAX_BODY_BYTES = 4096;
const headers = {
  "Cache-Control": "no-store, private",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};
const reply = (status, body) => Response.json(body, { status, headers });
const refuse = (status, code) => reply(status, { status: code });

// Codes the composer can explain. Anything else is reported as fetch_failed,
// so internal detail never reaches the page.
const FAILURES = new Set([
  "invalid_reference",
  "access_blocked",
  "unsafe_dns",
  "redirect_limit",
  "page_not_found",
  "page_too_large",
  "non_html",
  "reference_timeout",
  "rate_limited",
  "dns_unavailable",
  "dns_not_found",
  "dns_no_address",
  "fetch_failed",
]);

// Link checks per UTC day. Both counters live in the existing quota table, move
// together in one statement, and are reserved before anything is fetched.
export const DAILY_ACCOUNT_REFERENCES = 20;
export const DAILY_SHARED_REFERENCES = 200;
const PREFIX = "!inspire:";
export async function reserveReferenceCheck(db, accountId, now = Date.now()) {
  const day = new Date(now).toISOString().slice(0, 10);
  // The account row is a per-day digest: no account id, link or website, and
  // rows of different days cannot be matched. Earlier days are removed here.
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify([PREFIX, day, accountId])),
  );
  const digest = Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
  const shared = PREFIX + day;
  const [, reserved] = await db.batch([
    db.prepare("DELETE FROM generation_quota WHERE day>=?1 AND day<?2").bind(PREFIX, shared),
    db
      .prepare(
        `WITH used AS MATERIALIZED (SELECT
           COALESCE((SELECT count FROM generation_quota WHERE day=?1),0) AS shared,
           COALESCE((SELECT count FROM generation_quota WHERE day=?2),0) AS account)
         INSERT INTO generation_quota(day,count)
         SELECT k.day,1 FROM (SELECT ?1 AS day UNION ALL SELECT ?2) k, used
         WHERE used.shared BETWEEN 0 AND ?3-1 AND used.account BETWEEN 0 AND ?4-1
         ON CONFLICT(day) DO UPDATE SET count=generation_quota.count+1
         RETURNING day`,
      )
      .bind(shared, shared + ":" + digest, DAILY_SHARED_REFERENCES, DAILY_ACCOUNT_REFERENCES),
  ]);
  return reserved.results.length === 2;
}

async function readInput(request) {
  if (!request.body) return null;
  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let raw = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) {
        await reader.cancel();
        return null;
      }
      raw += decoder.decode(value, { stream: true });
    }
    const body = JSON.parse(raw + decoder.decode());
    return body &&
      typeof body === "object" &&
      !Array.isArray(body) &&
      Object.keys(body).length === 2 &&
      typeof body.url === "string" &&
      body.authorized === true
      ? body.url
      : null;
  } catch {
    return null;
  }
}

export function createAccountReferenceHttp({
  studioOrigin,
  accountBinding,
  reserve,
  fetcher = (...args) => fetch(...args),
}) {
  // refused is null when the cookie still belongs to the account the page displays.
  const checkSession = async (request) => {
    const binding = await accountBinding.authorize(
      request.headers.get("Cookie"),
      request.headers.get("X-Liveward-Account-Ref"),
    );
    if (binding?.status === "authenticated") return { refused: null, accountId: binding.accountId };
    if (binding?.status === "anonymous") return { refused: refuse(401, "sign_in_required") };
    if (binding?.status === "session_changed") return { refused: refuse(401, "session_changed") };
    return { refused: refuse(503, "unavailable") };
  };
  return async function handle(request) {
    const url = new URL(request.url);
    if (
      request.method !== "POST" ||
      url.pathname !== ACCOUNT_REFERENCE_PATH ||
      url.search ||
      request.headers.has("Authorization") ||
      !allowSessionMutation(request, studioOrigin)
    )
      return refuse(403, "forbidden");
    // Nothing is fetched for a caller without a current session.
    const { refused, accountId } = await checkSession(request);
    if (refused) return refused;
    const link = await readInput(request);
    if (link === null) return refuse(400, "invalid_input");
    // An unreadable counter throws, and the router answers 503 without a fetch.
    if (!(await reserve(accountId))) return refuse(429, "reference_limit");
    let evidence;
    try {
      evidence = await inspectInspirationLink(link, fetcher);
    } catch (error) {
      const known = error instanceof ReferenceError && FAILURES.has(error.code);
      return reply(known ? error.status : 502, {
        status: "reference_failed",
        code: known ? error.code : "fetch_failed",
      });
    }
    // The read can take seconds: never answer a session that has since ended.
    return (await checkSession(request)).refused ?? reply(200, { status: "resolved", evidence });
  };
}
