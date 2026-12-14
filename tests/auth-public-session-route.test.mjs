import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createPublicSessionRoute } from "../src/auth/public-session-route.mjs";
import { publicOAuthSchema } from "../src/auth/public-oauth-allocation.mjs";
import {
  publicCallbackSchema,
  createPublicOAuthCallbackStore,
} from "../src/auth/public-oauth-callback-store.mjs";
const origin = "https://studio.example";
const tok = (n) => Buffer.alloc(32, n).toString("base64url");
const digestToken = async (t) => (/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(t) ? t : null);
const mutation = (r, o) =>
  r.method === "POST" &&
  r.headers.get("Origin") === o &&
  r.headers.get("X-Liveward-Mutation") === "1" &&
  r.headers.get("Content-Type") === "application/json";
const session = (n) => `__Host-liveward_session=${tok(n)}`;
const flow = (n) => `__Host-liveward_public_oauth=${tok(n)}`;
function fixture() {
  const sql = new DatabaseSync(":memory:");
  sql.exec("PRAGMA foreign_keys=ON");
  sql.exec(
    `CREATE TABLE auth_accounts(id TEXT PRIMARY KEY,issuer TEXT NOT NULL,subject TEXT NOT NULL,active INTEGER NOT NULL,UNIQUE(issuer,subject)) STRICT; CREATE TABLE auth_account_sessions(digest TEXT PRIMARY KEY,account_id TEXT NOT NULL REFERENCES auth_accounts(id),expires_at INTEGER NOT NULL,revoked INTEGER NOT NULL) STRICT;`,
  );
  for (const s of [...publicOAuthSchema, ...publicCallbackSchema]) sql.exec(s);
  let fail = false,
    lost = false;
  const db = {
    prepare(q) {
      return {
        bind(...args) {
          const stmt = sql.prepare(q);
          const v = Object.fromEntries(args.map((x, i) => [String(i + 1), x]));
          return {
            async first() {
              if (fail) throw Error("DB unavailable");
              return stmt.get(v) ?? null;
            },
            async all() {
              return { success: true, results: stmt.all(v) };
            },
            run() {
              stmt.run(v);
              return { success: true };
            },
          };
        },
      };
    },
    async batch(stmts) {
      sql.exec("BEGIN");
      try {
        const r = stmts.map((s) => s.run());
        sql.exec("COMMIT");
        return lost ? [] : r;
      } catch (e) {
        sql.exec("ROLLBACK");
        throw e;
      }
    },
  };
  const store = createPublicOAuthCallbackStore(db),
    now = Math.floor(Date.now() / 1000) * 1000;
  const seed = () =>
    sql
      .prepare("INSERT INTO public_oauth_flows VALUES (?,?,?,?,?,?,?,?,0)")
      .run(tok(1), "challenge-1", tok(11), tok(21), tok(31), tok(41), now - 1000, now + 599000);
  const ctx = { mode: "public", stateDigest: tok(1), browserDigest: tok(21), now };
  const commit = () =>
    store.commit({
      ...ctx,
      identity: {
        issuer: "https://accounts.google.com",
        subject: "synthetic",
        profile: {
          name: "Example Member",
          email: "member@example.invalid",
          email_verified: true,
          hd: "example.invalid",
          locale: "en-US",
        },
      },
      previousDigest: null,
      sessionDigest: tok(51),
      expiresAt: now + 3600000,
    });
  const call = async (path, cookie = "", method = "GET", over = {}, mode = "public") =>
    createPublicSessionRoute({
      mode,
      origin,
      db,
      digestToken,
      allowSessionMutation: mutation,
      clock: () => now,
    })(
      new Request(origin + path, {
        method,
        headers: {
          Cookie: cookie,
          ...(method === "POST"
            ? { Origin: origin, "X-Liveward-Mutation": "1", "Content-Type": "application/json" }
            : {}),
          ...over,
        },
      }),
    );
  return {
    sql,
    store,
    seed,
    ctx,
    commit,
    call,
    now,
    fail: () => {
      fail = true;
    },
    lose: () => {
      lost = true;
    },
  };
}
const run = (name, fn) =>
  test(name, async () => {
    const f = fixture();
    try {
      await fn(f);
    } finally {
      f.sql.close();
    }
  });
const get = "/api/auth/session",
  logout = "/api/auth/logout",
  cancel = "/api/auth/google/cancel";
async function login(f) {
  f.seed();
  assert.ok(await f.store.consume(f.ctx));
  assert.equal(await f.commit(), true);
}
run("public session is authenticated but has no product permissions", async (f) => {
  await login(f);
  const r = await f.call(get, session(51));
  const v = await r.json();
  assert.equal(v.status, "authenticated");
  assert.equal(v.actor, "member");
  assert.deepEqual(v.profile, {
    name: "Example Member",
    email: "member@example.invalid",
    email_verified: true,
    hd: "example.invalid",
    locale: "en-US",
  });
  assert.ok(Object.values(v.capabilities).every((x) => x === false));
  assert.equal(r.headers.get("Cache-Control"), "no-store, private");
});
run("controlled session is denied public authentication", async (f) => {
  f.sql
    .prepare("INSERT INTO auth_accounts VALUES (?,?,?,1)")
    .run("test", "https://accounts.google.com", "test");
  f.sql
    .prepare("INSERT INTO auth_account_sessions VALUES (?,?,?,0)")
    .run(tok(52), "test", f.now + 60000);
  assert.equal((await (await f.call(get, session(52))).json()).status, "anonymous");
});
run("database failure not reported as anonymous", async (f) => {
  await login(f);
  f.fail();
  const r = await f.call(get, session(51));
  assert.equal(r.status, 503);
  assert.equal((await r.json()).status, "unavailable");
});
run("logout revokes current session and fences linked flow without browser cookie", async (f) => {
  await login(f);
  const r = await f.call(logout, session(51), "POST");
  assert.equal(r.status, 200);
  assert.equal(r.headers.getSetCookie().length, 2);
  assert.equal((await (await f.call(get, session(51))).json()).status, "anonymous");
  assert.equal(f.sql.prepare("SELECT phase FROM public_oauth_flows").get().phase, 3);
});
run("cancel before callback commit fences the flow using browser cookie alone", async (f) => {
  f.seed();
  assert.ok(await f.store.consume(f.ctx));
  assert.equal((await f.call(cancel, flow(21), "POST")).status, 200);
  assert.equal(await f.commit(), false);
});
run("cancel after callback revokes successor without session cookie", async (f) => {
  await login(f);
  const r = await f.call(cancel, flow(21), "POST");
  assert.equal(r.status, 200);
  assert.equal(r.headers.getSetCookie().length, 1);
  assert.equal((await (await f.call(get, session(51))).json()).status, "anonymous");
});
run("lost logout acknowledgment cannot clear cookies or claim success", async (f) => {
  await login(f);
  f.lose();
  const r = await f.call(logout, session(51), "POST");
  assert.equal(r.status, 503);
  assert.equal(r.headers.getSetCookie().length, 0);
  assert.equal((await (await f.call(get, session(51))).json()).status, "anonymous");
});
run("foreign origin, bearer and disabled mode denied", async (f) => {
  await login(f);
  assert.equal(
    (await f.call(logout, session(51), "POST", { Origin: "https://other.example" })).status,
    403,
  );
  assert.equal(
    (await f.call(get, session(51), "GET", { Authorization: "Bearer fake" })).status,
    403,
  );
  assert.equal((await f.call(get, session(51), "GET", {}, "test")).status, 404);
});
run("duplicate malformed cookie cannot authorize or revoke", async (f) => {
  await login(f);
  assert.equal((await f.call(logout, session(51) + "; " + session(51), "POST")).status, 503);
  assert.equal((await (await f.call(get, session(51))).json()).status, "authenticated");
});
run("cancel marks only target browser unused challenges without deletion", async (f) => {
  const ins = f.sql.prepare(
    "INSERT INTO public_oauth_challenges(intent,browser_digest,issued_at,expires_at) VALUES (?,?,?,?)",
  );
  ins.run("unused-target", tok(21), f.now - 1000, f.now + 120000);
  ins.run("unused-other", tok(22), f.now - 1000, f.now + 120000);
  assert.equal((await f.call(cancel, flow(21), "POST")).status, 200);
  const rows = f.sql
    .prepare("SELECT intent,cancelled FROM public_oauth_challenges ORDER BY intent")
    .all();
  assert.deepEqual(
    rows.map((r) => [r.intent, r.cancelled]),
    [
      ["unused-other", 0],
      ["unused-target", 1],
    ],
  );
});
run("session-only logout marks linked browser unused challenges", async (f) => {
  await login(f);
  f.sql
    .prepare(
      "INSERT INTO public_oauth_challenges(intent,browser_digest,issued_at,expires_at) VALUES (?,?,?,?)",
    )
    .run("unused-linked", tok(21), f.now - 1000, f.now + 120000);
  assert.equal((await f.call(logout, session(51), "POST")).status, 200);
  assert.equal(
    f.sql
      .prepare("SELECT cancelled FROM public_oauth_challenges WHERE intent='unused-linked'")
      .get().cancelled,
    1,
  );
});

run("profile is not exposed to anonymous, cross-origin, revoked or unrelated sessions", async (f) => {
  await login(f);
  const anonymous = await (await f.call(get)).json();
  assert.equal(anonymous.profile, undefined);
  const other = await (await f.call(get, session(52))).json();
  assert.equal(other.profile, undefined);
  const foreign = await f.call(get, session(51), "GET", { Origin: "https://other.example" });
  assert.equal(foreign.status, 403);
  assert.equal((await foreign.json()).profile, undefined);
  await f.call(logout, session(51), "POST");
  assert.equal((await (await f.call(get, session(51))).json()).profile, undefined);
});
