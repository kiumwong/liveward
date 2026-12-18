import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { googleAccountSchema } from "../src/auth/google-account-store.mjs";
import { publicOAuthSchema } from "../src/auth/public-oauth-allocation.mjs";
import { publicCallbackSchema } from "../src/auth/public-oauth-callback-store.mjs";
import { digestToken } from "../src/auth/session.mjs";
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
