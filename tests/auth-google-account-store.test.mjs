import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Miniflare } from "miniflare";
import {
  createD1GoogleAccountStore,
  googleAccountSchema,
} from "../src/auth/google-account-store.mjs";

test("verified Google account commits on one shared local D1", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "liveward-google-store-"));
  const start = (name) =>
    new Miniflare({
      resourcePersistencePath: join(root, "data"),
      unsafeDevRegistryPath: join(root, name),
      workers: [
        {
          config: {
            name,
            compatibilityDate: "2025-05-05",
            env: { DB: { type: "d1", id: "google-accounts" } },
            manifest: {
              mainModule: "index.mjs",
              modules: {
                "index.mjs": {
                  type: "esm",
                  contents: "export default {fetch(){return new Response()}}",
                },
              },
            },
          },
        },
      ],
      cf: false,
    });
  const a = start("account-a");
  let b;
  t.after(async () => {
    await Promise.allSettled([a.dispose(), b?.dispose()]);
    await rm(root, { recursive: true, force: true });
  });
  const db = await a.getD1Database("DB");
  await db.batch(googleAccountSchema.map((sql) => db.prepare(sql)));
  b = start("account-b");
  const A = createD1GoogleAccountStore(db);
  const B = createD1GoogleAccountStore(await b.getD1Database("DB"));
  const login = (subject, token, previous = null, now = 100) => ({
    identity: { issuer: "https://accounts.google.com", subject },
    digest: token.repeat(43),
    flowDigest: ("flow-" + token).padEnd(43, "_"),
    previousDigest: previous?.repeat(43) ?? null,
    now,
    expiresAt: now + 500,
  });
  const reserve = (store, x) =>
    store.openFlow({
      flowDigest: x.flowDigest,
      previousDigest: x.previousDigest,
      now: x.now,
      expiresAt: x.now + 100,
    });
  const commit = async (store, x) => {
    const reserved = await reserve(store, x);
    if (!reserved) return false;
    return store.commitLogin(x);
  };
  const account = async (d) => (await B.lookupActive(d.repeat(43)))?.principalId;
  await t.test("concurrent first sign-ins resolve to one member account", async () => {
    assert.deepEqual(
      await Promise.all([commit(A, login("alice", "a")), commit(B, login("alice", "b"))]),
      [true, true],
    );
    assert.ok(await account("a"));
    assert.equal(await account("a"), await account("b"));
    assert.equal((await B.lookupActive("a".repeat(43))).principal.role, "member");
  });
  await t.test("one winner rotates the same current session", async () => {
    const results = await Promise.all([
      commit(A, login("alice", "c", "a")),
      commit(B, login("alice", "d", "a")),
    ]);
    assert.equal(results.filter(Boolean).length, 1);
    assert.equal(await account("a"), undefined);
    assert.equal(await account(results[0] ? "c" : "d"), await account("b"));
  });
  await t.test("unknown, expired and different-account prior sessions cannot rotate", async () => {
    assert.equal(await commit(A, login("other", "e", "b")), false);
    assert.equal(
      await commit(B, {
        ...login("alice", "e", "z"),
        flowDigest: "Z".repeat(43),
      }),
      false,
    );
    assert.equal(
      await commit(A, {
        ...login("alice", "e", "b", 600),
        flowDigest: "W".repeat(43),
      }),
      false,
    );
    assert.ok(await account("b"));
    assert.equal(await account("e"), undefined);
  });
  await t.test("session insert collision rolls back new account and prior rotation", async () => {
    assert.equal(await commit(A, { ...login("other", "b"), flowDigest: "X".repeat(43) }), false);
    assert.equal(
      await commit(A, {
        ...login("alice", "b", (await account("c")) ? "c" : "d"),
        flowDigest: "Y".repeat(43),
      }),
      false,
    );
    assert.equal(
      await db.prepare("SELECT id FROM auth_accounts WHERE subject='other'").first(),
      null,
    );
    assert.ok((await account("c")) ?? (await account("d")));
  });
  await t.test(
    "logout fences a callback even when its identity has already been verified",
    async () => {
      const first = login("flow-user", "g");
      assert.equal(await reserve(A, first), true);
      assert.equal(
        await B.cancelLoginAndRevoke({
          flowDigest: first.flowDigest,
          sessionDigest: null,
        }),
        true,
      );
      assert.equal(await A.commitLogin(first), false);
      assert.equal(await account("g"), undefined);

      const second = login("flow-user", "h");
      assert.equal(await reserve(A, second), true);
      assert.equal(await A.commitLogin(second), true);
      assert.ok(await account("h"));
      assert.equal(
        await B.cancelLoginAndRevoke({
          flowDigest: second.flowDigest,
          sessionDigest: null,
        }),
        true,
      );
      assert.equal(await account("h"), undefined);
      assert.equal(await A.commitLogin(second), false);
      const initial = login("prior-user", "i");
      const rotated = login("prior-user", "j", "i");
      assert.equal(await commit(B, initial), true);
      assert.equal(await commit(A, rotated), true);
      assert.equal(
        await B.cancelLoginAndRevoke({
          flowDigest: null,
          sessionDigest: initial.digest,
        }),
        true,
      );
      assert.equal(await account("j"), undefined);
    },
  );
  await t.test("revocation and disabled accounts are not restored at sign-in", async () => {
    assert.equal(await A.revoke("b".repeat(43)), true);
    assert.equal(await account("b"), undefined);
    await db.prepare("UPDATE auth_accounts SET active=0 WHERE subject='alice'").run();
    assert.equal(await commit(A, login("alice", "f")), false);
    assert.equal(await account("f"), undefined);
  });
});
