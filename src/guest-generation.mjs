// Guest generation (founder decision: 1 generation per guest a day, from a
// guest pool of 5 inside the shared daily caps). Default off. The production
// router calls this only for a caller it has confirmed is signed out, so a
// signed-in account always uses its own allowance and never this one.
import { allowSessionMutation } from "./auth/request-security.mjs";
import { readSessionCookie } from "./auth/session.mjs";
import { codes, dispatchOnce, prepare, readBody } from "./account-generation-http.mjs";
import { DAILY_ATTEMPT_LIMIT, DAILY_NEURON_LIMIT } from "./generation.mjs";
import { sourceFenceArgs, sourceFenceSql } from "./workspace/source-fence.mjs";

export const GUEST_POOL_LIMIT = 5;
const SESSION_COOKIE = "__Host-liveward_session";
const GUEST_ID = /^[A-Za-z0-9_-]{22}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

// Guests have their own key, never the founder token or the account key. A
// missing or short key keeps the feature off.
export const guestGenerationEnabled = (env) =>
  env?.GUEST_GENERATION === "on" &&
  env.WORKSPACE_MOUNT_ENABLED === "true" &&
  typeof env.GUEST_KEY === "string" &&
  env.GUEST_KEY.length >= 32;

// The Studio sends the displayed account with every signed-in request. If that
// session has ended, the person must sign in again: their request never turns
// into a guest generation.
export const guestGenerationRequest = (request, env) =>
  guestGenerationEnabled(env) &&
  new URL(request.url).pathname === "/api/generate" &&
  !request.headers.has("X-Liveward-Account-Ref");

// A guest is a per-day HMAC of the connecting IP. The raw IP is never stored,
// and one day's value can't be matched to another day's.
export async function guestId(env, request, day) {
  const ip = request.headers.get("CF-Connecting-IP");
  if (!ip || ip.length > 64) return null;
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(env.GUEST_KEY),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign("HMAC", key, encoder.encode("guest|" + day + "|" + ip));
  return btoa(String.fromCharCode(...new Uint8Array(mac).subarray(0, 16)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

const rows = (day, guest) => ({
  neurons: "!neurons:" + day,
  pool: "!guest:" + day,
  mine: "!guest:" + day + ":" + guest,
});

// Why a guest can't be admitted right now, or null when nothing rules it out.
// Four indexed reads: also used to refuse before the costly release check.
export async function guestRefusal(db, day, guest, units) {
  const key = rows(day, guest);
  const row = await db
    .prepare(
      `SELECT (SELECT count FROM generation_quota WHERE day=?1) AS attempts,
        (SELECT count FROM generation_quota WHERE day=?2) AS neurons,
        (SELECT count FROM generation_quota WHERE day=?3) AS pool,
        (SELECT count FROM generation_quota WHERE day=?4) AS mine`,
    )
    .bind(day, key.neurons, key.pool, key.mine)
    .first();
  if (!row) throw Error("Quota unavailable");
  if (row.mine > 0) return "guest_used";
  if (row.pool >= GUEST_POOL_LIMIT) return "guest_pool";
  if (row.attempts >= DAILY_ATTEMPT_LIMIT) return "shared_attempts";
  if ((row.neurons ?? 0) + units > DAILY_NEURON_LIMIT) return "shared_compute";
  return null;
}

// The shared attempt and neuron rows, the day's guest pool row and this guest's
// row are charged together in one statement, or not at all. As for accounts, a
// shared counter that isn't an integer or is below the account ledger admits
// nobody, and the database clock must agree on the day.
export async function reserveGuestGeneration(db, { day, guest, units, sourceFence }) {
  if (!DAY.test(day) || !GUEST_ID.test(guest ?? "") || !Number.isSafeInteger(units) || units < 1)
    throw Error("Invalid reservation");
  const key = rows(day, guest);
  const result = await db
    .prepare(
      `WITH spent AS MATERIALIZED (
        SELECT COALESCE((SELECT count FROM generation_quota WHERE day=?1),0) AS attempts,
          COALESCE((SELECT count FROM generation_quota WHERE day=?2),0) AS neurons,
          COALESCE((SELECT count FROM generation_quota WHERE day=?6),0) AS pool,
          COALESCE((SELECT count FROM generation_quota WHERE day=?7),0) AS mine,
          (SELECT COUNT(*) FROM account_operations WHERE day=?1) AS account_attempts,
          (SELECT COALESCE(SUM(units),0) FROM account_operations WHERE day=?1) AS account_neurons
      ), charges(day,delta) AS (VALUES (?1,1),(?2,?3),(?6,1),(?7,1))
      INSERT INTO generation_quota(day,count)
      SELECT day,delta FROM charges,spent
      WHERE ?1=date('now')
        AND typeof(attempts)='integer' AND typeof(neurons)='integer'
        AND typeof(pool)='integer' AND typeof(mine)='integer'
        AND attempts BETWEEN account_attempts AND ?4
        AND neurons BETWEEN MAX(account_neurons,attempts) AND ?5-?3
        AND (attempts>0 OR neurons=0)
        AND pool BETWEEN 0 AND ?8 AND mine=0
        ${sourceFenceSql(sourceFence, 9)}
      ON CONFLICT(day) DO UPDATE SET count=generation_quota.count+excluded.count
      RETURNING day,count`,
    )
    .bind(
      day,
      key.neurons,
      units,
      DAILY_ATTEMPT_LIMIT - 1,
      DAILY_NEURON_LIMIT,
      key.pool,
      key.mine,
      GUEST_POOL_LIMIT - 1,
      ...sourceFenceArgs(sourceFence),
    )
    .all();
  if (result?.success !== true || !Array.isArray(result.results)) throw Error("Quota unavailable");
  if (result.results.length === 0) {
    const reason = await guestRefusal(db, day, guest, units);
    return reason ? { status: "limit", reason } : { status: "unavailable" };
  }
  const count = (name) => result.results.find((row) => row.day === name)?.count;
  const within = (value, low, high) => Number.isSafeInteger(value) && value >= low && value <= high;
  if (
    result.results.length !== 4 ||
    !within(count(day), 1, DAILY_ATTEMPT_LIMIT) ||
    !within(count(key.neurons), units, DAILY_NEURON_LIMIT) ||
    !within(count(key.pool), 1, GUEST_POOL_LIMIT) ||
    count(key.mine) !== 1
  )
    throw Error("Invalid quota reservation");
  return { status: "reserved" };
}

const reply = (body, status = codes[body.status] ?? 503) =>
  Response.json(body, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    },
  });

// One new site with the default model. Refinement, a chosen model, inspiration
// and the external fallback all need an account.
const outOfScope = (body) =>
  body?.html != null ||
  !(body?.model === undefined || body.model === "auto") ||
  (Array.isArray(body?.references) && body.references.length > 0) ||
  (Array.isArray(body?.libraryFeatures) && body.libraryFeatures.length > 0) ||
  body?.allowExternalFallback === true;

// attest() is the full production release check. It must return the source fence
// of a verified, unfrozen release, or null. It runs only for a valid request
// that still has allowance, so signed-out traffic can't force it repeatedly.
export async function handleGuestGeneration(request, env, { attest }) {
  if (request.method !== "POST" || !allowSessionMutation(request, env.STUDIO_ORIGIN))
    return reply({ status: "forbidden" });
  // A session cookie that is malformed or sent twice is not proof of being
  // signed out.
  const cookie = request.headers.get("Cookie") ?? "";
  const presented = cookie
    .split(";")
    .some((part) => part.split("=", 1)[0].trim() === SESSION_COOKIE);
  if (presented && !readSessionCookie(cookie)) return reply({ status: "unavailable" });
  const body = await readBody(request);
  if (outOfScope(body)) return reply({ status: "guest_scope" }, 403);
  const prepared = prepare(body, env.AI_MODEL);
  if (prepared.status !== "prepared") return reply({ status: prepared.status });
  const units = prepared.input.neurons;
  try {
    const day = new Date().toISOString().slice(0, 10);
    const guest = await guestId(env, request, day);
    if (!guest) return reply({ status: "unavailable" });
    const db = env.DB.withSession("first-primary");
    const reason = await guestRefusal(db, day, guest, units);
    if (reason) return reply({ status: "limit", reason });
    const sourceFence = await attest();
    if (!sourceFence) return reply({ status: "unavailable" });
    const held = await reserveGuestGeneration(db, { day, guest, units, sourceFence });
    if (held.status !== "reserved") return reply(held);
  } catch {
    // The charge may or may not have been written: never dispatch on doubt.
    return reply({ status: "unknown" });
  }
  // Exactly one provider call. A dispatched attempt is never refunded.
  return reply(
    await dispatchOnce({ run: (id, options) => env.AI.run(id, options) })(prepared.input),
  );
}
