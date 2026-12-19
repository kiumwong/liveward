import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { googleAccountSchema } from "../src/auth/google-account-store.mjs";
import { publicOAuthSchema } from "../src/auth/public-oauth-allocation.mjs";
import { publicCallbackSchema } from "../src/auth/public-oauth-callback-store.mjs";
import { digestToken } from "../src/auth/session.mjs";
import { createWorkspaceHttp } from "../src/workspace/http.mjs";
import { createWorkspaceAccountBinding } from "../src/workspace/account-binding.mjs";

const cookie = (token) => "__Host-liveward_session=" + token;
const token = (n) => Buffer.alloc(32, n).toString("base64url");

test("workspace identity binding requires public session provenance and a test key", async (t) => {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec("PRAGMA foreign_keys=ON");
  for (const statement of [...googleAccountSchema, ...publicOAuthSchema, ...publicCallbackSchema]) {
    sql.exec(statement);
  }
  const db = {
    prepare(statement) {
      return {
        bind(...args) {
          return {
            async first() {
              const params = Object.fromEntries(args.map((v, i) => [String(i + 1), v]));
              return sql.prepare(statement).get(params) ?? null;
            },
          };
        },
      };
    },
  };
  const now = Date.now();
  const expiry = now + 60000;
  const owner = crypto.randomUUID();
  const other = crypto.randomUUID();
  for (const [id, subject] of [
    [owner, "synthetic-one"],
    [other, "synthetic-two"],
  ]) {
    sql
      .prepare("INSERT INTO auth_accounts VALUES (?,?,?,1)")
      .run(id, "https://accounts.google.com", subject);
  }
  async function seed(n, id, linked = true, expires = expiry) {
    const digest = await digestToken(token(n));
    sql.prepare("INSERT INTO auth_account_sessions VALUES (?,?,?,0)").run(digest, id, expires);
    if (!linked) return digest;
    const state = "state-" + n;
    sql
      .prepare("INSERT INTO public_oauth_flows VALUES (?,?,?,?,?,?,?,?,2)")
      .run(state, "challenge-" + n, "proof-" + n, "browser-" + n, "", "", now - 1000, now + 1000);
    sql.prepare("INSERT INTO public_oauth_session_links VALUES (?,?)").run(state, digest);
    return digest;
  }
  const first = await seed(1, owner);
  await seed(2, owner);
  await seed(3, other);
  await seed(4, owner, false);
  await seed(5, owner, true, now - 1000);
  const key = new Uint8Array(32).fill(7);
  const config = { mode: "test", db, key, clock: () => now };
  const binding = await createWorkspaceAccountBinding(config);
  const a = await binding(cookie(token(1)));
  const studioOrigin = "https://studio.example.invalid";
  const http = createWorkspaceHttp({
    mode: "test",
    studioOrigin,
    accountBinding: binding,
    clock: () => now,
  });
  const request = (n) =>
    new Request(studioOrigin + "/api/workspace/account-binding", {
      headers: { Cookie: cookie(token(n)), "Sec-Fetch-Site": "same-origin" },
    });
  const result = await http(request(1));
  assert.equal(result.status, 200);
  assert.equal(result.headers.get("Cache-Control"), "no-store, private");
  assert.equal(result.headers.get("Access-Control-Allow-Origin"), null);
  assert.deepEqual(await result.json(), a);
  assert.equal((await http(request(4))).status, 401);
  const renewed = await binding(cookie(token(2)));
  const b = await binding(cookie(token(3)));
  assert.deepEqual(Object.keys(a).sort(), ["accountRef", "expiresAt", "status"]);
  assert.equal(a.status, "authenticated");
  assert.equal(a.expiresAt, new Date(expiry).toISOString());
  assert.match(a.accountRef, /^w1_[A-Za-z0-9_-]{43}$/);
  assert.equal(renewed.accountRef, a.accountRef);
  assert.notEqual(b.accountRef, a.accountRef);
  assert.ok(!JSON.stringify(a).includes(owner));
  assert.ok(!JSON.stringify(a).includes(token(1)));
  for (const input of [
    "",
    cookie(token(4)),
    cookie(token(5)),
    cookie(token(1)) + "; " + cookie(token(1)),
  ]) {
    assert.deepEqual(await binding(input), { status: "anonymous" });
  }
  // Deterministically revoke after the first lookup has captured a row,
  // before the binding can return its asynchronously signed namespace.
  const racingDigest = await seed(6, owner);
  let lookups = 0;
  const revoke = sql.prepare("UPDATE auth_account_sessions SET revoked=1 WHERE digest=?");
  const racing = await createWorkspaceAccountBinding({
    ...config,
    db: {
      prepare(statement) {
        return {
          bind(...args) {
            return {
              async first() {
                const row = await db
                  .prepare(statement)
                  .bind(...args)
                  .first();
                if (++lookups === 1) {
                  revoke.run(racingDigest);
                }
                return row;
              },
            };
          },
        };
      },
    },
  });
  assert.deepEqual(await racing(cookie(token(6))), { status: "anonymous" });
  assert.equal(lookups, 2);
  // The signing window may also cross the session expiry or a clock rollback.
  let reads = 0;
  const expiring = await createWorkspaceAccountBinding({
    ...config,
    clock: () => (++reads === 1 ? now : expiry),
  });
  assert.deepEqual(await expiring(cookie(token(1))), { status: "anonymous" });
  reads = 0;
  const rollback = await createWorkspaceAccountBinding({
    ...config,
    clock: () => (++reads === 1 ? now : now - 1),
  });
  assert.deepEqual(await rollback(cookie(token(1))), { status: "unavailable" });
  const rotated = await createWorkspaceAccountBinding({
    ...config,
    key: new Uint8Array(32).fill(8),
  });
  assert.notEqual((await rotated(cookie(token(1)))).accountRef, a.accountRef);
  sql.prepare("UPDATE auth_account_sessions SET revoked=1 WHERE digest=?").run(first);
  assert.deepEqual(await binding(cookie(token(1))), { status: "anonymous" });
  const revokedResponse = await http(request(1));
  assert.equal(revokedResponse.status, 401);
  assert.deepEqual(await revokedResponse.json(), { status: "anonymous" });
  sql.prepare("UPDATE auth_accounts SET active=0 WHERE id=?").run(owner);
  assert.deepEqual(await binding(cookie(token(2))), { status: "anonymous" });
  const broken = await createWorkspaceAccountBinding({
    ...config,
    db: {
      prepare: () => {
        throw Error("unavailable");
      },
    },
  });
  assert.deepEqual(await broken(cookie(token(3))), { status: "unavailable" });
  const disabled = await createWorkspaceAccountBinding({ ...config, mode: "public" });
  assert.deepEqual(await disabled(cookie(token(3))), { status: "disabled" });
  await assert.rejects(createWorkspaceAccountBinding({ ...config, key: new Uint8Array(31) }));
});

test("account binding HTTP boundary refuses writes, cross-origin requests, query identity and invalid response envelopes", async () => {
  const studioOrigin = "https://studio.example.invalid";
  const endpoint = studioOrigin + "/api/workspace/account-binding";
  const now = Date.now();
  const valid = {
    status: "authenticated",
    accountRef: "w1_" + "A".repeat(43),
    expiresAt: new Date(now + 60000).toISOString(),
  };
  let calls = 0;
  let next = valid;
  const config = {
    mode: "test",
    studioOrigin,
    clock: () => now,
    accountBinding: async () => {
      calls++;
      return next;
    },
  };
  const handle = createWorkspaceHttp(config);
  for (const [request, expected] of [
    [new Request(endpoint, { method: "POST" }), 405],
    [new Request(endpoint + "?accountRef=A"), 404],
    [new Request(endpoint, { headers: { Origin: "https://foreign.example.invalid" } }), 403],
    [new Request(endpoint, { headers: { "Sec-Fetch-Site": "cross-site" } }), 403],
    [new Request("https://foreign.example.invalid/api/workspace/account-binding"), 404],
  ]) {
    const response = await handle(request);
    assert.equal(response.status, expected);
    assert.equal(response.headers.get("Cache-Control"), "no-store, private");
  }
  assert.equal(calls, 0);
  assert.equal(
    (await createWorkspaceHttp({ ...config, mode: "public" })(new Request(endpoint))).status,
    404,
  );
  assert.equal(
    (await createWorkspaceHttp({ ...config, accountBinding: undefined })(new Request(endpoint)))
      .status,
    404,
  );
  const missingCookie = await handle(new Request(endpoint));
  assert.equal(missingCookie.status, 401);
  assert.deepEqual(await missingCookie.json(), { status: "anonymous" });
  assert.equal(calls, 0);
  const authenticatedRequest = () =>
    new Request(endpoint, { headers: { Cookie: cookie(token(1)) } });
  const good = await handle(authenticatedRequest());
  assert.deepEqual(await good.json(), valid);
  for (const invalid of [
    { ...valid, accountId: "raw-identity" },
    { ...valid, expiresAt: new Date(now).toISOString() },
    { ...valid, expiresAt: "invalid" },
    { ...valid, accountRef: "email@example.invalid" },
    { status: "unavailable" },
    { status: "disabled" },
    null,
  ]) {
    next = invalid;
    const response = await handle(authenticatedRequest());
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { status: "unavailable" });
    assert.equal(response.headers.get("Cache-Control"), "no-store, private");
  }
});
