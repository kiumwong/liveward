import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import {
  assetHash,
  auditServing,
  headersFile,
  LEASE_MARGIN_MS,
  LEASE_MS,
  needsReconcile,
  reconcile,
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
  assert.deepEqual(await reconcile(args(w, c)), { state: "busy" });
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
