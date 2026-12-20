import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Miniflare } from "miniflare";
import {
  commitFixtureClaim,
  lookupFixtureClaim,
  projectClaimSchema,
} from "./fixtures/project-claim-d1.mjs";

test("a verified guest draft claim and session rotation share one local D1 write", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "liveward-project-claim-"));
  const start = (name) =>
    new Miniflare({
      resourcePersistencePath: join(root, "data"),
      unsafeDevRegistryPath: join(root, "registry-" + name),
      workers: [
        {
          config: {
            name,
            compatibilityDate: "2026-03-24",
            env: { DB: { type: "d1", id: "claim-fixture" } },
            manifest: {
              mainModule: "test.mjs",
              modules: {
                "test.mjs": {
                  type: "esm",
                  contents: "export default{fetch(){return new Response()}}",
                },
              },
            },
          },
        },
      ],
      cf: false,
    });
  const a = start("claim-a");
  let b;
  t.after(async () => {
    try {
      await Promise.allSettled([a.dispose(), b?.dispose()]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  const A = await a.getD1Database("DB");
  await A.batch(projectClaimSchema().map((sql) => A.prepare(sql)));
  b = start("claim-b");
  const B = await b.getD1Database("DB");
  const now = 1800000000000;
  const issuer = "https://accounts.google.com";
  const insert = (sql, ...v) => A.prepare(sql).bind(...v);
  const read = (sql, ...v) => insert(sql, ...v).first();
  async function seed(tag, confirmed = 1) {
    const h = {
      handoff: "h-" + tag,
      previousDigest: "old-" + tag,
      nextDigest: "new-" + tag,
      expires: now + 60000,
    };
    await A.batch([
      insert("INSERT INTO identities VALUES(?,?,?,1)", issuer, "subject-" + tag, "account-" + tag),
      insert("INSERT INTO admissions VALUES(?,1,?)", "guest-" + tag, now + 60000),
      insert(
        "INSERT INTO sessions VALUES(?,'guest',?,?,0)",
        h.previousDigest,
        "guest-" + tag,
        now + 60000,
      ),
      insert(
        "INSERT INTO projects VALUES(?,'guest',?,?,2,NULL)",
        "project-" + tag,
        "guest-" + tag,
        "draft-" + tag,
      ),
      insert(
        "INSERT INTO handoffs VALUES(?,?,?,?,2,?,'pending')",
        h.handoff,
        h.previousDigest,
        "project-" + tag,
        "draft-" + tag,
        now + 60000,
      ),
      insert(
        "INSERT INTO fixture_verified_handoff VALUES(?,?,?,?,?,?)",
        h.handoff,
        issuer,
        "subject-" + tag,
        h.previousDigest,
        confirmed,
        now + 60000,
      ),
    ]);
    return h;
  }
  await t.test("two independent claims produce one exact outcome without publication", async () => {
    const h = await seed("race");
    const second = { ...h, nextDigest: "second-race" };
    const results = await Promise.all([
      commitFixtureClaim(A, h, now),
      commitFixtureClaim(B, second, now),
    ]);
    assert.equal(results.filter((s) => s === "claimed").length, 1);
    const winningSession = results[0] === "claimed" ? h.nextDigest : second.nextDigest;
    const losingSession = winningSession === h.nextDigest ? second.nextDigest : h.nextDigest;
    assert.deepEqual(await lookupFixtureClaim(B, h.handoff, winningSession, now), {
      project: "project-race",
      draft: "draft-race",
      version: 2,
    });
    assert.equal(await lookupFixtureClaim(A, h.handoff, losingSession, now), null);
    assert.equal(await lookupFixtureClaim(A, h.handoff, h.previousDigest, now), null);
    assert.deepEqual(
      await read("SELECT kind,owner,live FROM projects WHERE id=?", "project-race"),
      { kind: "account", owner: "account-race", live: null },
    );
    assert.equal(
      (await read("SELECT revoked FROM sessions WHERE digest=?", h.previousDigest)).revoked,
      1,
    );
    assert.equal(await commitFixtureClaim(A, h, now), "refused");
  });
  for (const [tag, mutate] of [
    ["unconfirmed", null],
    [
      "stale-draft",
      () => insert("UPDATE projects SET version=3 WHERE id='project-stale-draft'").run(),
    ],
    [
      "expired-admission",
      () =>
        insert("UPDATE admissions SET expires=? WHERE guest='guest-expired-admission'", now).run(),
    ],
  ]) {
    await t.test(tag + " leaves the guest draft and session in place", async () => {
      const h = await seed(tag, tag === "unconfirmed" ? 0 : 1);
      if (mutate) await mutate();
      assert.equal(await commitFixtureClaim(B, h, now), "refused");
      assert.equal(
        (await read("SELECT kind FROM projects WHERE id=?", "project-" + tag)).kind,
        "guest",
      );
      assert.equal(
        (await read("SELECT revoked FROM sessions WHERE digest=?", h.previousDigest)).revoked,
        0,
      );
      assert.equal(await read("SELECT id FROM outcomes WHERE id=?", h.handoff), null);
    });
  }
  await t.test("session insertion failure rolls back ownership, handoff and outcome", async () => {
    const h = await seed("collision");
    await insert(
      "INSERT INTO sessions VALUES(?,'account',?,?,0)",
      h.nextDigest,
      "account-collision",
      now + 60000,
    ).run();
    assert.equal(await commitFixtureClaim(B, h, now), "unknown");
    assert.equal((await read("SELECT state FROM handoffs WHERE id=?", h.handoff)).state, "pending");
    assert.equal(
      (await read("SELECT kind FROM projects WHERE id=?", "project-collision")).kind,
      "guest",
    );
    assert.equal(
      (await read("SELECT revoked FROM sessions WHERE digest=?", h.previousDigest)).revoked,
      0,
    );
    assert.equal(await read("SELECT id FROM outcomes WHERE id=?", h.handoff), null);
  });
  await t.test(
    "lost response leaves one read-only outcome for the verified new session",
    async () => {
      const h = await seed("lost");
      const lose = {
        prepare(sql) {
          return {
            bind(...p) {
              return {
                async all() {
                  await A.prepare(sql)
                    .bind(...p)
                    .all();
                  throw Error("synthetic lost response");
                },
              };
            },
          };
        },
      };
      assert.equal(await commitFixtureClaim(lose, h, now), "unknown");
      assert.equal(await commitFixtureClaim(B, { ...h, nextDigest: "extra-lost" }, now), "refused");
      assert.equal(await lookupFixtureClaim(B, h.handoff, h.previousDigest, now), null);
      assert.deepEqual(await lookupFixtureClaim(B, h.handoff, h.nextDigest, now), {
        project: "project-lost",
        draft: "draft-lost",
        version: 2,
      });
      assert.equal(await read("SELECT digest FROM sessions WHERE digest=?", "extra-lost"), null);
    },
  );
  await t.test("a fresh account session recovers only its own outcome", async () => {
    const h = await seed("renewed");
    const other = await seed("unrelated");
    assert.equal(await commitFixtureClaim(A, h, now), "claimed");
    assert.equal(await commitFixtureClaim(B, other, now), "claimed");
    await A.batch([
      insert("UPDATE sessions SET revoked=1 WHERE digest=?", h.nextDigest),
      insert(
        "INSERT INTO sessions VALUES(?,'account',?,?,0)",
        "fresh-renewed",
        "account-renewed",
        now + 60000,
      ),
    ]);
    assert.equal(await lookupFixtureClaim(B, h.handoff, h.nextDigest, now), null);
    assert.equal(await lookupFixtureClaim(B, h.handoff, h.previousDigest, now), null);
    assert.equal(await lookupFixtureClaim(B, h.handoff, other.nextDigest, now), null);
    assert.deepEqual(await lookupFixtureClaim(B, h.handoff, "fresh-renewed", now), {
      project: "project-renewed",
      draft: "draft-renewed",
      version: 2,
    });
    assert.equal(await commitFixtureClaim(B, h, now), "refused");
  });
  await t.test("a later owner change prevents outcome lookup by the old account", async () => {
    const h = await seed("moved");
    assert.equal(await commitFixtureClaim(A, h, now), "claimed");
    assert.ok(await lookupFixtureClaim(B, h.handoff, h.nextDigest, now));
    await insert("UPDATE projects SET owner='new-owner' WHERE id='project-moved'").run();
    assert.equal(await lookupFixtureClaim(B, h.handoff, h.nextDigest, now), null);
  });
});
