import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import {
  assetHash,
  auditServing,
  headersFile,
  LEASE_MARGIN_MS,
  LEASE_MS,
  MAX_REMOVAL_PROOFS,
  MAX_STATIC_SITES,
  RECONCILE_REMOVAL_CHECKS,
  UPLOAD_DOC_BUDGET,
  DB_QUERIES_PER_RUN,
  needsReconcile,
  readBounded,
  REMOVAL_CHECKS_PER_RUN,
  reconcile,
  reconcileLedger,
  releaseStatus,
  SCHEMA_STATIC,
  SITES_SCRIPT,
} from "../src/static-sites.mjs";
import { SCHEMA_PROJECTION } from "../src/publication.mjs";
import { SITE_CSP } from "../src/site-csp.mjs";

const ACCOUNT = "0123456789abcdef0123456789abcdef";
const TOKEN = "t".repeat(40);
const ORIGIN = "https://liveward-sites.example.workers.dev";
const doc = (n) => "<!doctype html><html><body><h1>Site " + n + "</h1></body></html>";
const id = (n) => ("site" + n).padEnd(20, "x");

// D1-shaped wrapper over node:sqlite.
function d1(sqlite, { failReads = false } = {}) {
  return {
    prepare(sql) {
      const bind = (...params) => ({
        async all() {
          if (failReads) return { success: false };
          return { success: true, results: sqlite.prepare(sql).all(...params) };
        },
        async run() {
          const r = sqlite.prepare(sql).run(...params);
          return { success: true, meta: { changes: Number(r.changes) } };
        },
      });
      return { bind };
    },
  };
}

function world() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(SCHEMA_PROJECTION);
  sqlite.exec(SCHEMA_STATIC);
  const put = (n, state = "live", epoch = 1) =>
    sqlite
      .prepare(
        "INSERT INTO public_sites (site_id, epoch, state, html) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(site_id) DO UPDATE SET epoch = ?2, state = ?3, html = ?4",
      )
      .run(id(n), epoch, state, state === "live" ? doc(n) : null);
  const deploy = () => sqlite.prepare("SELECT * FROM static_deploy").get();
  const removal = (n) =>
    sqlite.prepare("SELECT state FROM static_removals WHERE site_id = ?").get(id(n))?.state;
  return { sqlite, db: d1(sqlite), put, deploy, removal };
}

// Fake Cloudflare: content store by hash; the origin serves the last PUT.
function cloud({ hooks = {}, blobs = new Map() } = {}) {
  const sessions = [];
  const calls = [];
  const state = { served: new Map() };
  const api = async (url, init) => {
    const u = new URL(url);
    calls.push({ path: u.pathname, redirect: init.redirect });
    if (init.redirect !== "error") throw Error("redirects must be refused");
    if (!u.pathname.includes("/accounts/" + ACCOUNT + "/")) throw Error("wrong account");
    if (u.pathname.endsWith("/assets-upload-session")) {
      assert.ok(u.pathname.endsWith("/scripts/" + SITES_SCRIPT + "/assets-upload-session"));
      assert.equal(init.headers.Authorization, "Bearer " + TOKEN);
      const { manifest } = JSON.parse(init.body);
      const missing = [...new Set(Object.values(manifest).map((m) => m.hash))].filter(
        (h) => !blobs.has(h),
      );
      sessions.push(manifest);
      if (hooks.session) return hooks.session(missing);
      const buckets = [];
      for (let i = 0; i < missing.length; i += 2) buckets.push(missing.slice(i, i + 2));
      return Response.json({ success: true, result: { jwt: "session-jwt", buckets } });
    }
    if (u.pathname.endsWith("/workers/assets/upload")) {
      assert.equal(init.headers.Authorization, "Bearer session-jwt");
      for (const [hash, blob] of init.body)
        blobs.set(hash, Buffer.from(await blob.text(), "base64").toString());
      return Response.json({ success: true, result: { jwt: "completion-jwt" } }, { status: 201 });
    }
    if (u.pathname.endsWith("/scripts/" + SITES_SCRIPT) && init.method === "PUT") {
      assert.equal(init.headers.Authorization, "Bearer " + TOKEN);
      const meta = JSON.parse(await init.body.get("metadata").text());
      assert.equal(meta.main_module, undefined, "assets only, no script");
      assert.deepEqual([...init.body.keys()], ["metadata"]);
      const manifest = sessions.at(-1);
      const apply = () =>
        (state.served = new Map(Object.entries(manifest).map(([p, m]) => [p, blobs.get(m.hash)])));
      if (hooks.put) return hooks.put(apply);
      apply();
      return Response.json({ success: true, result: { id: "v-" + sessions.length } });
    }
    return Response.json({ success: false }, { status: 404 });
  };
  const serve = (files) => async (url) => {
    const u = new URL(url);
    const path = u.pathname.endsWith("/") ? u.pathname + "index.html" : u.pathname;
    const text = files().get(path);
    const headers = { "content-security-policy": SITE_CSP };
    return text !== undefined
      ? new Response(text, { status: 200, headers })
      : new Response("not found", { status: 404, headers });
  };
  const origin = serve(() => state.served);
  const fetch = (url, init) => (String(url).startsWith(ORIGIN) ? origin(url) : api(url, init));
  return { fetch, blobs, calls, state, serve };
}

const args = (w, c, extra = {}) => ({
  store: w.db,
  projection: w.db,
  accountId: ACCOUNT,
  token: TOKEN,
  origin: ORIGIN,
  fetch: c.fetch,
  ...extra,
});

test("headers file applies the site CSP and isolation headers to every path", () => {
  const text = headersFile();
  assert.match(text, /^\/\*\n/);
  assert.ok(text.includes("  Content-Security-Policy: " + SITE_CSP + "\n"));
  for (const h of ["Cache-Control: no-store", "X-Content-Type-Options: nosniff", "X-Robots-Tag"])
    assert.ok(text.includes(h), h);
  assert.ok(text.split("\n").every((line) => line.length <= 2000));
});

test("asset hashes are 32 hex characters and depend on content and extension", async () => {
  const bytes = new TextEncoder().encode("same");
  const a = await assetHash(bytes, "/a/index.html");
  assert.match(a, /^[0-9a-f]{32}$/);
  assert.equal(a, await assetHash(bytes, "/b/index.html"));
  assert.notEqual(a, await assetHash(bytes, "/_headers"));
});

test("a deploy uploads live sites and fixed files to the fixed script and verifies serving", async () => {
  const w = world();
  w.put(1);
  w.put(2);
  w.put(3, "blocked");
  const c = cloud();
  const out = await reconcile(args(w, c));
  assert.equal(out.state, "deployed");
  assert.equal(out.sites, 2);
  const served = c.state.served;
  assert.deepEqual(
    [...served.keys()].sort(),
    [
      "/404.html",
      "/_headers",
      "/_liveward/generation.json",
      "/" + id(1) + "/index.html",
      "/" + id(2) + "/index.html",
    ].sort(),
  );
  assert.equal(served.get("/_headers"), headersFile());
  assert.equal(served.get("/" + id(1) + "/index.html"), doc(1));
  assert.equal(JSON.parse(served.get("/_liveward/generation.json")).generation, 1);
  assert.ok(c.calls.every((x) => x.redirect === "error"));
  assert.equal(w.deploy().state, "deployed");
  assert.equal(w.deploy().site_count, 2);
  assert.equal(w.deploy().version_id, "v-1");
  assert.ok(w.deploy().deployed_at > 0);
  assert.equal(await needsReconcile(w.db, w.db), false);
  // An unchanged second run uploads only the new generation file.
  const before = c.blobs.size;
  assert.equal((await reconcile(args(w, c))).state, "deployed");
  assert.equal(c.blobs.size, before + 1);
});

test("a removal counts only once the origin returns 404; failure after removal recovers", async () => {
  const w = world();
  w.put(1);
  w.put(2);
  const c = cloud();
  await reconcile(args(w, c));
  w.put(2, "revoked", 2);
  assert.equal(await needsReconcile(w.db, w.db), true);
  // The final deploy fails after the removal was recorded.
  const failing = (url, init) =>
    String(url).endsWith("/scripts/" + SITES_SCRIPT) && init.method === "PUT"
      ? Promise.resolve(Response.json({ success: false }, { status: 500 }))
      : c.fetch(url, init);
  const bad = await reconcile(args(w, { fetch: failing }));
  assert.equal(bad.state, "unknown");
  assert.equal(w.removal(2), "pending");
  assert.ok(c.state.served.has("/" + id(2) + "/index.html"), "still served");
  // Recovery with no customer action: a scheduled run sees work to do.
  assert.equal(await needsReconcile(w.db, w.db), true);
  assert.equal((await reconcile(args(w, c))).state, "deployed");
  assert.ok(!c.state.served.has("/" + id(2) + "/index.html"));
  assert.equal(w.removal(2), "verified");
  // Republishing clears the removal record.
  w.put(2, "live", 3);
  assert.equal((await reconcile(args(w, c))).state, "deployed");
  assert.equal(w.removal(2), undefined);
});

test("a deploy the origin does not reflect is unknown, never deployed", async () => {
  const w = world();
  w.put(1);
  const c = cloud({ hooks: { put: () => Response.json({ success: true, result: {} }) } });
  const out = await reconcile(args(w, c));
  assert.equal(out.state, "unknown");
  assert.equal(out.code, "not_verified");
  assert.equal(await needsReconcile(w.db, w.db), true);
});

test("a lost response on the final deploy is unknown, and the next run settles it", async () => {
  const w = world();
  w.put(1);
  const blobs = new Map();
  const lost = cloud({
    blobs,
    hooks: {
      put: (apply) => {
        apply(); // Applied by Cloudflare, but the response was lost.
        throw Error("connection reset");
      },
    },
  });
  const out = await reconcile(args(w, lost));
  assert.equal(out.state, "unknown");
  assert.equal(out.code, "deploy_network");
  assert.equal(w.deploy().state, "unknown");
  assert.equal(await needsReconcile(w.db, w.db), true);
  assert.equal((await reconcile(args(w, cloud({ blobs })))).state, "deployed");
});

test("deploys are serialized: a second deployer during a lease does nothing", async () => {
  const w = world();
  w.put(1);
  let release;
  const gate = new Promise((r) => (release = r));
  const c = cloud({
    hooks: {
      put: async (apply) => {
        await gate;
        apply();
        return Response.json({ success: true, result: {} });
      },
    },
  });
  const first = reconcile(args(w, c));
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(await reconcile(args(w, c)), { state: "busy", audit: "skipped" });
  release();
  assert.equal((await first).state, "deployed");
});

test("a stale deployer past its lease margin sends nothing more and cannot record", async () => {
  const w = world();
  w.put(1);
  let clock = 1_000_000;
  const now = () => clock;
  const c = cloud({
    hooks: {
      session: (missing) => {
        // The session call is so slow that the upload margin has passed.
        clock += LEASE_MS - LEASE_MARGIN_MS + 1;
        return Response.json({
          success: true,
          result: { jwt: "session-jwt", buckets: [missing] },
        });
      },
    },
  });
  const stale = await reconcile(args(w, c, { now }));
  assert.equal(stale.state, "failed");
  assert.equal(stale.code, "lease_expiring");
  assert.equal(c.state.served.size, 0, "no upload or deploy after the margin");
  // B takes over once the lease ends and deploys a newer generation.
  clock += LEASE_MARGIN_MS;
  w.put(2);
  const fresh = await reconcile(args(w, cloud(), { now }));
  assert.equal(fresh.state, "deployed");
  assert.equal(fresh.generation, stale.generation + 1);
  // A late write for the old generation is fenced out.
  const late = w.sqlite
    .prepare("UPDATE static_deploy SET state = 'failed' WHERE id = 1 AND generation = ?")
    .run(stale.generation);
  assert.equal(Number(late.changes), 0);
  assert.equal(w.deploy().state, "deployed");
});

test("out of order: an older generation landing late is caught by the serving audit", async () => {
  const w = world();
  w.put(1);
  w.put(2);
  const c = cloud();
  await reconcile(args(w, c));
  const generationOne = c.state.served;
  w.put(2, "revoked", 2);
  assert.equal((await reconcile(args(w, c))).state, "deployed");
  assert.equal((await auditServing({ store: w.db, origin: ORIGIN, fetch: c.fetch })).ok, true);
  // A delayed generation-1 deploy lands now, restoring the removed site.
  c.state.served = generationOne;
  const audit = await auditServing({ store: w.db, origin: ORIGIN, fetch: c.fetch });
  assert.equal(audit.ok, false);
  assert.equal(w.deploy().state, "unknown");
  assert.equal(await needsReconcile(w.db, w.db), true, "the next run redeploys");
  assert.equal((await reconcile(args(w, c))).state, "deployed");
  assert.ok(!c.state.served.has("/" + id(2) + "/index.html"));
});

test("malformed or unavailable projection reads fail closed without contacting Cloudflare", async () => {
  const w = world();
  w.put(1);
  w.sqlite
    .prepare("INSERT INTO public_sites (site_id, epoch, state, html) VALUES ('bad', 1, 'live', ?)")
    .run(doc(9));
  const c = cloud();
  const out = await reconcile(args(w, c));
  assert.equal(out.state, "failed");
  assert.equal(out.code, "invalid_projection_row");
  const w2 = world();
  w2.put(1);
  const r = await reconcile({ ...args(w2, c), projection: d1(w2.sqlite, { failReads: true }) });
  assert.equal(r.code, "projection_unavailable");
  assert.equal(c.calls.length, 0);
});

test("API contract violations fail, and errors never expose the token", async () => {
  const w = world();
  w.put(1);
  for (const result of [
    { jwt: "session-jwt", buckets: [["f".repeat(32)]] },
    { jwt: "session-jwt", buckets: [[]] },
    { buckets: [] },
  ]) {
    const c = cloud({ hooks: { session: () => Response.json({ success: true, result }) } });
    const out = await reconcile(args(w, c));
    assert.equal(out.state, "failed");
    assert.equal(out.code, "session_contract");
  }
  const c = cloud({
    hooks: {
      session: () =>
        new Response(JSON.stringify({ success: false, errors: [{ message: TOKEN }] }), {
          status: 403,
        }),
    },
  });
  const out = await reconcile(args(w, c));
  assert.equal(out.code, "session");
  assert.ok(!JSON.stringify(out).includes(TOKEN));
  assert.equal((await reconcile({ ...args(w, cloud()), token: "" })).code, "missing_token");
  assert.equal(
    (await reconcile({ ...args(w, cloud()), accountId: "../other" })).code,
    "invalid_account",
  );
});

test("a newer generation on the origin is superseded and never recorded for this upload", async () => {
  const w = world();
  w.put(1);
  const c = cloud({
    hooks: {
      put: (apply) => {
        apply();
        const marker = JSON.parse(c.state.served.get("/_liveward/generation.json"));
        c.state.served.set(
          "/_liveward/generation.json",
          JSON.stringify({ ...marker, generation: marker.generation + 1 }),
        );
        return Response.json({ success: true, result: { id: "v-x" } });
      },
    },
  });
  const out = await reconcile(args(w, c));
  assert.equal(out.code, "superseded");
  assert.notEqual(w.deploy().state, "deployed");
  assert.equal(w.deploy().deployed_generation, 0);
});

test("the same generation with a different manifest is not verified", async () => {
  const w = world();
  w.put(1);
  const c = cloud({
    hooks: {
      put: (apply) => {
        apply();
        const marker = JSON.parse(c.state.served.get("/_liveward/generation.json"));
        c.state.served.set(
          "/_liveward/generation.json",
          JSON.stringify({ ...marker, manifest: "0".repeat(64) }),
        );
        return Response.json({ success: true, result: { id: "v-x" } });
      },
    },
  });
  const out = await reconcile(args(w, c));
  assert.equal(out.code, "not_verified");
  assert.equal(w.deploy().state, "unknown");
});

test("audit requires the exact recorded generation and manifest", async () => {
  const w = world();
  w.put(1);
  const c = cloud();
  assert.equal((await reconcile(args(w, c))).state, "deployed");
  assert.match(w.deploy().manifest, /^[0-9a-f]{64}$/);
  assert.equal((await auditServing(args(w, c))).ok, true);
  const marker = JSON.parse(c.state.served.get("/_liveward/generation.json"));
  c.state.served.set(
    "/_liveward/generation.json",
    JSON.stringify({ ...marker, generation: marker.generation + 1 }),
  );
  const audit = await auditServing(args(w, c));
  assert.equal(audit.ok, false);
  assert.equal(audit.superseded, true);
  assert.equal(w.deploy().state, "unknown");
});

test("each finished run appends one content-free ledger row that cannot be changed", async () => {
  const w = world();
  w.put(1);
  const c = cloud();
  await reconcile(args(w, c));
  const rows = w.sqlite.prepare("SELECT * FROM static_deploy_log").all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].state, "deployed");
  assert.equal(rows[0].actor, "liveward-sites-deployer");
  assert.match(rows[0].manifest, /^[0-9a-f]{64}$/);
  assert.doesNotMatch(JSON.stringify(rows), /site1|<h1>|Bearer/);
  assert.throws(
    () => w.sqlite.prepare("UPDATE static_deploy_log SET state = 'x'").run(),
    /append-only/,
  );
  assert.throws(() => w.sqlite.prepare("DELETE FROM static_deploy_log").run(), /append-only/);
});

test("a failed ledger write is reported, blocks the release claim and is backfilled", async () => {
  const w = world();
  w.put(1);
  let ledgerDown = true;
  const store = {
    prepare(sql) {
      const inner = w.db.prepare(sql);
      return {
        bind: (...params) => {
          const b = inner.bind(...params);
          return {
            all: () => b.all(),
            run: async () => {
              if (ledgerDown && sql.startsWith("INSERT INTO static_deploy_log"))
                throw Error("ledger down");
              return b.run();
            },
          };
        },
      };
    },
  };
  const out = await reconcile(args(w, cloud(), { store }));
  assert.equal(out.state, "deployed");
  assert.equal(out.audit, "unavailable");
  assert.deepEqual(await releaseStatus(store), {
    released: false,
    state: "audit_pending",
    generation: out.generation,
  });
  assert.equal(await reconcileLedger(store), "unavailable");
  ledgerDown = false;
  assert.equal(await reconcileLedger(store), "recorded");
  const rows = w.sqlite
    .prepare("SELECT generation, state, code, manifest FROM static_deploy_log")
    .all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].code, "backfill");
  assert.equal(rows[0].generation, out.generation);
  assert.equal(rows[0].manifest, w.deploy().manifest);
  assert.equal(
    w.sqlite.prepare("SELECT at FROM static_deploy_log").get().at,
    w.deploy().deployed_at,
    "backfilled time is the original deploy time",
  );
  assert.deepEqual(await releaseStatus(store), { released: true, generation: out.generation });
  assert.equal(await reconcileLedger(store), "recorded", "idempotent: no second row");
  assert.equal(w.sqlite.prepare("SELECT COUNT(*) AS n FROM static_deploy_log").get().n, 1);
});

test("a recorded run reports audit recorded and the release is claimable", async () => {
  const w = world();
  w.put(1);
  const out = await reconcile(args(w, cloud()));
  assert.equal(out.audit, "recorded");
  assert.equal((await releaseStatus(w.db)).released, true);
});

test("absent or malformed manifest digests never verify, even when both sides match", async () => {
  const w = world();
  w.put(1);
  const c = cloud();
  assert.equal((await reconcile(args(w, c))).state, "deployed");
  const marker = JSON.parse(c.state.served.get("/_liveward/generation.json"));
  for (const bad of [null, "", "abc", "G".repeat(64), marker.manifest.toUpperCase()]) {
    // Store and origin both carry the same bad value.
    w.sqlite
      .prepare("UPDATE static_deploy SET state = 'deployed', manifest = ? WHERE id = 1")
      .run(bad);
    c.state.served.set(
      "/_liveward/generation.json",
      JSON.stringify(
        bad === null ? { generation: marker.generation } : { ...marker, manifest: bad },
      ),
    );
    const audit = await auditServing(args(w, c));
    assert.equal(audit.ok, false, String(bad));
    assert.equal(w.deploy().state, "unknown");
  }
  // A valid recorded digest with a missing marker digest is not verified either.
  w.sqlite
    .prepare("UPDATE static_deploy SET state = 'deployed', manifest = ? WHERE id = 1")
    .run(marker.manifest);
  c.state.served.set(
    "/_liveward/generation.json",
    JSON.stringify({ generation: marker.generation }),
  );
  assert.equal((await auditServing(args(w, c))).ok, false);
});

test("response reads are bounded and never buffer an oversized body", async () => {
  const big = (n) =>
    new ReadableStream({
      pull(controller) {
        if (n-- <= 0) return controller.close();
        controller.enqueue(new Uint8Array(64 * 1024).fill(32));
      },
    });
  let cancelled = false;
  const endless = new ReadableStream({
    pull(controller) {
      controller.enqueue(new Uint8Array(64 * 1024).fill(32));
    },
    cancel() {
      cancelled = true;
    },
  });
  assert.equal(await readBounded(new Response(endless)), null);
  assert.equal(cancelled, true, "the rest of the stream is cancelled");
  assert.equal(await readBounded(new Response(big(5))), null);
  assert.equal(
    await readBounded(new Response("{}", { headers: { "content-length": String(10 ** 9) } })),
    null,
  );
  assert.equal(await readBounded(new Response(new Uint8Array([0x7b, 0xff, 0x7d]))), null);
  assert.equal(await readBounded(new Response("not json")), null);
  assert.deepEqual(await readBounded(Response.json({ success: true })), { success: true });
});

test("a run that loses its lease can't change the hash cache or removal list", async () => {
  const w = world();
  w.put(1);
  w.put(2);
  // First run caches both sites.
  assert.equal((await reconcile(args(w, cloud()))).state, "deployed");
  const before = w.sqlite.prepare("SELECT * FROM static_assets ORDER BY site_id").all();
  // Site 2 changes; site 1 is unpublished. While this run reads the changed
  // document, a newer run takes the lease (simulated by bumping generation).
  w.put(2, "live", 2);
  w.put(1, "revoked", 2);
  const projection = {
    prepare(sql) {
      const inner = w.db.prepare(sql);
      return {
        bind: (...params) => ({
          all: async () => {
            if (sql.startsWith("SELECT html"))
              w.sqlite.prepare("UPDATE static_deploy SET generation = generation + 1").run();
            return inner.bind(...params).all();
          },
        }),
      };
    },
  };
  const c = cloud();
  const out = await reconcile(args(w, c, { projection }));
  assert.equal(out.state, "failed");
  assert.equal(out.code, "lease_lost");
  assert.equal(out.owned, false);
  // The removal of site 1 was recorded before the takeover; the changed hash
  // for site 2 was not written by the stale run.
  const after = w.sqlite.prepare("SELECT * FROM static_assets ORDER BY site_id").all();
  assert.deepEqual(
    after,
    before.filter((r) => r.site_id === id(2)),
  );
  assert.equal(c.calls.length, 0, "nothing sent to Cloudflare");
});

test("a stale run's removal writes are fenced once a newer run holds the lease", async () => {
  const w = world();
  w.put(1);
  assert.equal((await reconcile(args(w, cloud()))).state, "deployed");
  w.put(1, "revoked", 2);
  // The newer run takes over just before the stale run records the removal.
  const store = {
    prepare(sql) {
      const inner = w.db.prepare(sql);
      return {
        bind: (...params) => {
          const b = inner.bind(...params);
          return {
            all: () => b.all(),
            run: async () => {
              if (sql.startsWith("DELETE FROM static_assets"))
                w.sqlite.prepare("UPDATE static_deploy SET generation = generation + 1").run();
              return b.run();
            },
          };
        },
      };
    },
  };
  const out = await reconcile(args(w, cloud(), { store }));
  assert.equal(out.code, "lease_lost");
  assert.equal(w.removal(1), undefined, "no removal row from the stale run");
  assert.equal(
    w.sqlite.prepare("SELECT COUNT(*) AS n FROM static_assets").get().n,
    1,
    "cache untouched",
  );
});

test("an audit downgrade before a delayed backfill never yields a receipt or release claim", async () => {
  const w = world();
  w.put(1);
  let ledgerDown = true;
  let downgradeBeforeInsert = false;
  const store = {
    prepare(sql) {
      const inner = w.db.prepare(sql);
      return {
        bind: (...params) => {
          const b = inner.bind(...params);
          return {
            all: () => b.all(),
            run: async () => {
              if (sql.startsWith("INSERT INTO static_deploy_log")) {
                if (ledgerDown) throw Error("ledger down");
                // The scheduled audit marks the generation unknown after the
                // backfill decided to run but before its write lands.
                if (downgradeBeforeInsert)
                  w.sqlite.prepare("UPDATE static_deploy SET state = 'unknown' WHERE id = 1").run();
              }
              return b.run();
            },
          };
        },
      };
    },
  };
  const out = await reconcile(args(w, cloud(), { store }));
  assert.equal(out.audit, "unavailable");
  ledgerDown = false;
  downgradeBeforeInsert = true;
  assert.equal(await reconcileLedger(store), "not_deployed");
  assert.equal(w.sqlite.prepare("SELECT COUNT(*) AS n FROM static_deploy_log").get().n, 0);
  assert.deepEqual(await releaseStatus(store), { released: false, state: "unknown" });
});

test("concurrent backfills write exactly one receipt", async () => {
  const w = world();
  w.put(1);
  let ledgerDown = true;
  const store = {
    prepare(sql) {
      const inner = w.db.prepare(sql);
      return {
        bind: (...params) => {
          const b = inner.bind(...params);
          return {
            all: () => b.all(),
            run: async () => {
              if (ledgerDown && sql.startsWith("INSERT INTO static_deploy_log"))
                throw Error("ledger down");
              return b.run();
            },
          };
        },
      };
    },
  };
  const out = await reconcile(args(w, cloud(), { store }));
  ledgerDown = false;
  const results = await Promise.all([1, 2, 3, 4].map(() => reconcileLedger(store)));
  assert.deepEqual(results, ["recorded", "recorded", "recorded", "recorded"]);
  const rows = w.sqlite.prepare("SELECT generation, code FROM static_deploy_log").all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].generation, out.generation);
  assert.equal(rows[0].code, "backfill");
});

// ---- LW104-CAPACITY: bounded work per run and per audit ----

// Counts every statement on every binding it wraps into one shared total,
// like a single Worker invocation's query limit.
const counting = (db, stats = { queries: 0 }) => ({
  stats,
  prepare(sql) {
    stats.queries++;
    return db.prepare(sql);
  },
});
// Counts origin fetches by kind: removal probes, markers and everything else.
const probing = (c) => {
  const seen = { removal: [], marker: 0 };
  return {
    seen,
    fetch(url, init) {
      const u = new URL(url);
      if (String(url).startsWith(ORIGIN)) {
        if (u.pathname === "/_liveward/generation.json") seen.marker++;
        else seen.removal.push(u.pathname);
      }
      return c.fetch(url, init);
    },
  };
};
const history = (w, count, generation = 1) => {
  const ins = w.sqlite.prepare(
    "INSERT INTO static_removals (site_id, generation, state, epoch) VALUES (?1, ?2, 'verified', 1)",
  );
  for (let n = 0; n < count; n++)
    ins.run("old" + String(n).padStart(5, "0").padEnd(20, "x"), generation);
};

test("a cold cache converges in bounded runs, and removal history adds no queries", async () => {
  const run = async (historyRows) => {
    const w = world();
    for (let n = 1; n <= MAX_STATIC_SITES; n++) w.put(n);
    history(w, historyRows, 0);
    const stats = { queries: 0 };
    const store = counting(w.db, stats);
    const projection = counting(w.db, stats);
    const c = cloud();
    let runs = 0;
    let out;
    do {
      runs++;
      const before = stats.queries;
      out = await reconcile(args(w, c, { store, projection }));
      // Both bindings together stay under the 50 queries one Free invocation allows.
      assert.ok(
        stats.queries - before <= DB_QUERIES_PER_RUN,
        "queries in run " + (stats.queries - before),
      );
    } while (out.state !== "deployed" && runs < 10);
    assert.equal(out.state, "deployed");
    return { queries: stats.queries, runs };
  };
  const clean = await run(0);
  const old = await run(400);
  assert.deepEqual(old, clean, "400 historical removals add no queries or runs");
  assert.ok(clean.runs >= 2 && clean.runs <= 4, "runs " + clean.runs);
});

test("the live cap is applied in SQL, before rows are materialized", async () => {
  const w = world();
  let sql = "";
  const store = {
    prepare(text) {
      if (text.includes("FROM public_sites WHERE state = 'live' ORDER BY site_id")) sql = text;
      return w.db.prepare(text);
    },
  };
  w.put(1);
  await reconcile(args(w, cloud(), { store: w.db, projection: store }));
  assert.match(sql, /LIMIT \?1/);
});

test("an audit checks one bounded page of removals and a sweep needs several calls", async () => {
  const w = world();
  w.put(1);
  const c = cloud();
  await reconcile(args(w, c));
  history(w, 60);
  const p = probing(c);
  const audit = () => auditServing({ store: w.db, origin: ORIGIN, fetch: p.fetch });
  const first = await audit();
  assert.deepEqual(
    [first.ok, first.complete, first.checked],
    [true, false, REMOVAL_CHECKS_PER_RUN],
  );
  assert.equal(p.seen.removal.length, REMOVAL_CHECKS_PER_RUN);
  const second = await audit();
  assert.equal(second.complete, false);
  const third = await audit();
  assert.deepEqual([third.ok, third.complete], [true, true]);
  assert.ok(p.seen.removal.length <= 3 * REMOVAL_CHECKS_PER_RUN);
  // Every call re-reads the marker before and after its page.
  assert.equal(p.seen.marker, 6);
  // After a full sweep the next one starts again from the beginning.
  assert.equal(w.sqlite.prepare("SELECT cursor FROM static_audit").get().cursor, "");
});

test("audit progress from another deployment is discarded", async () => {
  const w = world();
  w.put(1);
  const c = cloud();
  await reconcile(args(w, c));
  history(w, 60);
  const p = probing(c);
  await auditServing({ store: w.db, origin: ORIGIN, fetch: p.fetch });
  // Progress that belongs to another manifest must not skip any removal.
  w.sqlite.prepare("UPDATE static_audit SET manifest = 'other', cursor = 'zzzz'").run();
  p.seen.removal.length = 0;
  const redo = await auditServing({ store: w.db, origin: ORIGIN, fetch: p.fetch });
  assert.equal(redo.checked, REMOVAL_CHECKS_PER_RUN);
  assert.ok(p.seen.removal[0].startsWith("/old00000"), "starts from the first removal");
});

test("a generation change mid-audit marks unknown, drops progress and verifies nothing", async () => {
  const w = world();
  w.put(1);
  const c = cloud();
  await reconcile(args(w, c));
  history(w, 10);
  w.sqlite
    .prepare("UPDATE static_removals SET state = 'pending' WHERE site_id LIKE 'old0000%'")
    .run();
  let markers = 0;
  const fetch = async (url, init) => {
    if (new URL(url).pathname === "/_liveward/generation.json" && ++markers === 2)
      return Response.json({ generation: 99, manifest: "f".repeat(64) });
    return c.fetch(url, init);
  };
  const audit = await auditServing({ store: w.db, origin: ORIGIN, fetch });
  assert.equal(audit.ok, false);
  assert.equal(w.deploy().state, "unknown");
  assert.equal(w.sqlite.prepare("SELECT COUNT(*) n FROM static_audit").get().n, 0);
  assert.equal(
    w.sqlite
      .prepare(
        "SELECT COUNT(*) n FROM static_removals WHERE state = 'verified' AND site_id LIKE 'old0000%'",
      )
      .get().n,
    0,
    "no pending removal was marked verified",
  );
});

test("a verification-only audit never uploads, even when the outcome is unknown", async () => {
  const w = world();
  w.put(1);
  const c = cloud();
  await reconcile(args(w, c));
  w.sqlite.prepare("UPDATE static_deploy SET state = 'unknown' WHERE id = 1").run();
  const before = c.calls.length;
  const audit = await auditServing({ store: w.db, origin: ORIGIN, fetch: c.fetch });
  assert.deepEqual([audit.ok, audit.state], [false, "unknown"]);
  assert.equal(c.calls.length, before, "no Cloudflare API call");
});

test("removals beyond one run's page stay pending, block the release claim, and drain by audit", async () => {
  const w = world();
  w.put(1);
  const c = cloud();
  await reconcile(args(w, c));
  // A backlog from earlier runs, larger than one run's page.
  const ins = w.sqlite.prepare(
    "INSERT INTO static_removals (site_id, generation, state, epoch) VALUES (?1, 1, 'pending', 1)",
  );
  for (let n = 0; n < 60; n++) ins.run("gone" + String(n).padStart(5, "0").padEnd(20, "x"));
  w.put(1, "live", 2);
  const p = probing(c);
  const out = await reconcile(args(w, c, { fetch: p.fetch }));
  assert.equal(out.state, "deployed");
  assert.ok(p.seen.removal.length <= RECONCILE_REMOVAL_CHECKS, "bounded probes in one run");
  const pending = () =>
    w.sqlite.prepare("SELECT COUNT(*) n FROM static_removals WHERE state = 'pending'").get().n;
  assert.equal(pending(), 60 - RECONCILE_REMOVAL_CHECKS);
  const status = await releaseStatus(w.db);
  assert.deepEqual(
    [status.released, status.state, status.pending],
    [false, "removals_pending", 50],
  );
  const audit = await auditServing({ store: w.db, origin: ORIGIN, fetch: p.fetch });
  assert.equal(audit.ok, true);
  assert.equal(pending(), 50 - REMOVAL_CHECKS_PER_RUN);
  await auditServing({ store: w.db, origin: ORIGIN, fetch: p.fetch });
  assert.equal(pending(), 0);
  assert.equal((await releaseStatus(w.db)).released, true);
});

test("a republished site clears its verified removal, and old proofs are pruned past the cap", async () => {
  const w = world();
  w.put(1);
  w.put(2);
  const c = cloud();
  await reconcile(args(w, c));
  w.put(2, "revoked", 2);
  await reconcile(args(w, c));
  assert.equal(w.removal(2), "verified");
  w.put(2, "live", 3);
  await reconcile(args(w, c));
  assert.equal(w.removal(2), undefined, "republish removes the proof");
  // Pruning keeps the newest MAX_REMOVAL_PROOFS verified rows.
  history(w, MAX_REMOVAL_PROOFS + 30);
  let done = false;
  for (let i = 0; i < 400 && !done; i++)
    done = (await auditServing({ store: w.db, origin: ORIGIN, fetch: c.fetch })).complete;
  assert.equal(done, true);
  assert.equal(
    w.sqlite.prepare("SELECT COUNT(*) n FROM static_removals").get().n,
    MAX_REMOVAL_PROOFS,
  );
});

const uploads = (c) => c.calls.filter((x) => x.path.endsWith("/assets-upload-session")).length;
const burst = async (w, c, { unknownFirst = false } = {}) => {
  for (let n = 1; n <= MAX_STATIC_SITES; n++) w.put(n);
  let first;
  for (let i = 0; i < 10 && first?.state !== "deployed"; i++) first = await reconcile(args(w, c));
  assert.equal(first.state, "deployed");
  const base = uploads(c);
  if (unknownFirst)
    w.sqlite.prepare("UPDATE static_deploy SET state = 'unknown' WHERE id = 1").run();
  // Every site is removed and as many new ones appear: 20 removals + 20 cold sites.
  for (let n = 1; n <= MAX_STATIC_SITES; n++) w.put(n, "revoked", 2);
  for (let n = 101; n < 101 + MAX_STATIC_SITES; n++) w.put(n);
  return base;
};

test("a burst beyond one run's budget stays unverified, uploads nothing, then uploads once", async () => {
  const w = world();
  const c = cloud();
  const base = await burst(w, c);
  const generation = w.deploy().deployed_generation;
  let runs = 0;
  let out;
  do {
    runs++;
    const calls = c.calls.length;
    const stats = { queries: 0 };
    out = await reconcile(
      args(w, c, { store: counting(w.db, stats), projection: counting(w.db, stats) }),
    );
    // Every phase of the run, on both bindings, including the upload reads and
    // the removal-proof update, fits one invocation.
    assert.ok(stats.queries <= DB_QUERIES_PER_RUN, "queries " + stats.queries);
    if (out.state !== "deployed") {
      assert.deepEqual([out.state, out.code], ["failed", "incomplete_budget"]);
      assert.equal(c.calls.length, calls, "no Cloudflare call while incomplete");
      assert.equal(
        w.deploy().deployed_generation,
        generation,
        "nothing new is recorded as deployed",
      );
      assert.equal((await releaseStatus(w.db)).released, false);
    }
  } while (out.state !== "deployed" && runs < 10);
  assert.equal(out.state, "deployed");
  assert.ok(runs >= 3, "runs " + runs);
  assert.equal(uploads(c) - base, 1, "exactly one upload after the work is complete");
  assert.equal(w.sqlite.prepare("SELECT COUNT(*) n FROM static_assets").get().n, MAX_STATIC_SITES);
});

test("an unknown serving outcome survives preparation stops, with no upload or audit call until the work is complete", async () => {
  const w = world();
  const c = cloud();
  const base = await burst(w, c, { unknownFirst: true });
  let out = await reconcile(args(w, c));
  assert.equal(out.code, "incomplete_budget");
  // The preparation stop must not turn "unknown" into a plain failure.
  assert.equal(w.deploy().state, "unknown");
  assert.equal(out.state, "unknown");
  assert.equal(uploads(c), base, "no upload while incomplete");
  const calls = c.calls.length;
  const audit = await auditServing({ store: w.db, origin: ORIGIN, fetch: c.fetch });
  assert.deepEqual([audit.ok, audit.state], [false, "unknown"]);
  assert.equal(c.calls.length, calls, "an audit makes no Cloudflare call");
  for (let i = 0; i < 10 && out.state !== "deployed"; i++) {
    out = await reconcile(args(w, c));
    if (out.state !== "deployed") {
      assert.equal(w.deploy().state, "unknown");
      assert.equal(uploads(c), base);
    }
  }
  assert.equal(out.state, "deployed");
  assert.equal(uploads(c) - base, 1);
  assert.equal(w.deploy().prior_unknown, 0, "cleared once the new generation is verified");
});

// Runs reconcile until it deploys, checking every run's query bound.
const settle = async (w, c) => {
  let out;
  for (let i = 0; i < 10 && out?.state !== "deployed"; i++) {
    const stats = { queries: 0 };
    out = await reconcile(
      args(w, c, { store: counting(w.db, stats), projection: counting(w.db, stats) }),
    );
    assert.ok(stats.queries <= DB_QUERIES_PER_RUN, "queries " + stats.queries);
  }
  assert.equal(out.state, "deployed");
  return out;
};
const served = (c, n) => c.state.served.has("/" + id(n) + "/index.html");

test("a live set over the pilot cap deploys at most the cap and says so", async () => {
  const w = world();
  for (let n = 1; n <= MAX_STATIC_SITES + 1; n++) w.put(n);
  const c = cloud();
  const out = await settle(w, c);
  assert.equal(out.overLimit, true);
  assert.equal(out.sites, MAX_STATIC_SITES);
  assert.equal(
    w.sqlite.prepare("SELECT code FROM static_deploy_log ORDER BY seq DESC LIMIT 1").get().code,
    "over_limit",
  );
  // The left-out site is not in the recorded fingerprint, so it can't be reported live.
  const listed = w.deploy().fingerprint.split(",");
  assert.equal(listed.length, MAX_STATIC_SITES);
  const all = Array.from({ length: MAX_STATIC_SITES + 1 }, (_, i) => i + 1);
  const out1 = all.filter((n) => !served(c, n));
  assert.equal(out1.length, 1);
  assert.ok(!listed.includes(id(out1[0]) + ":1"));
  assert.equal(await needsReconcile(w.db, w.db), false, "no redeploy loop while full");
  assert.ok(UPLOAD_DOC_BUDGET >= MAX_STATIC_SITES, "the upload budget covers the cap");
  assert.ok(DB_QUERIES_PER_RUN <= 45);
});

test("unpublish, takedown and update complete while over the pilot cap, and no served site is displaced", async () => {
  const w = world();
  const c = cloud();
  for (let n = 101; n < 101 + MAX_STATIC_SITES; n++) w.put(n);
  await settle(w, c);
  // Newcomers sort before every deployed site, so order alone would displace them.
  for (let n = 10; n < 35; n++) w.put(n);
  w.put(101, "revoked", 2);
  w.put(102, "blocked", 2);
  w.put(103, "live", 2);
  assert.equal(await needsReconcile(w.db, w.db), true);
  const out = await settle(w, c);
  assert.equal(out.overLimit, true);
  for (const n of [101, 102]) {
    assert.equal(served(c, n), false, "removed " + n);
    assert.equal(w.removal(n), "verified");
  }
  for (let n = 103; n < 101 + MAX_STATIC_SITES; n++) assert.ok(served(c, n), "kept " + n);
  assert.ok(w.deploy().fingerprint.includes(id(103) + ":2"), "the update was deployed");
  // The two freed places go to newcomers.
  assert.equal(w.deploy().site_count, MAX_STATIC_SITES);
  assert.equal(await needsReconcile(w.db, w.db), false);
});

test("a run stopped during the final PUT leaves the uncertainty marked, and the next run keeps it through a preparation stop", async () => {
  const w = world();
  w.put(1);
  let applied = false;
  const stuck = cloud({
    hooks: {
      // The upload is applied, then the invocation stops: no catch, no finalization.
      put: async (apply) => {
        apply();
        applied = true;
        return new Promise(() => {});
      },
    },
  });
  const t0 = Date.now();
  void reconcile(args(w, stuck, { now: () => t0 }));
  for (let i = 0; i < 400 && !applied; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(applied, true, "the fake PUT hook ran apply() before the takeover");
  assert.equal(uploads(stuck), 1, "the fake origin holds the applied upload");
  const held = w.deploy();
  assert.deepEqual([held.state, held.prior_unknown], ["pending", 1], "marked before the PUT");
  // After the lease expires, a burst of cold sites makes the next run stop in preparation.
  for (let n = 1; n <= MAX_STATIC_SITES; n++) w.put(n);
  const next = cloud({ blobs: stuck.blobs });
  const later = () => t0 + LEASE_MS + 1000;
  const stats = { queries: 0 };
  let out = await reconcile(
    args(w, next, {
      now: later,
      store: counting(w.db, stats),
      projection: counting(w.db, stats),
    }),
  );
  assert.equal(out.code, "incomplete_budget");
  assert.equal(
    w.deploy().state,
    "unknown",
    "not a plain failure: what is serving was never verified",
  );
  assert.ok(stats.queries <= DB_QUERIES_PER_RUN, "queries " + stats.queries);
  assert.equal(uploads(next), 0, "no premature upload or claim");
  assert.equal((await releaseStatus(w.db)).released, false);
  for (let i = 0; i < 10 && out.state !== "deployed"; i++) {
    const run = { queries: 0 };
    out = await reconcile(
      args(w, next, { now: later, store: counting(w.db, run), projection: counting(w.db, run) }),
    );
    assert.ok(run.queries <= DB_QUERIES_PER_RUN, "run " + i + " used " + run.queries);
  }
  assert.equal(out.state, "deployed");
  assert.equal(uploads(next), 1);
  assert.equal(w.deploy().prior_unknown, 0);
});
