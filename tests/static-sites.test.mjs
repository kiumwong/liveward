import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import {
  assetHash,
  buildSiteFiles,
  deployStaticSites,
  headersFile,
  MAX_STATIC_SITES,
  reconcileStaticSites,
  SITES_SCRIPT,
  StaticDeployError,
} from "../src/static-sites.mjs";
import { SCHEMA_PROJECTION } from "../src/publication.mjs";
import { SITE_CSP } from "../src/site-csp.mjs";

const ACCOUNT = "0123456789abcdef0123456789abcdef";
const TOKEN = "t".repeat(40);
const doc = (n) => "<!doctype html><html><body><h1>Site " + n + "</h1></body></html>";
const id = (n) => ("site" + n).padEnd(20, "x");

// Fake Cloudflare API: records calls; uploads every requested hash.
function fakeApi({ known = [], fail } = {}) {
  const calls = [];
  const fetch = async (url, init) => {
    const u = new URL(url);
    const call = { path: u.pathname + u.search, method: init.method, headers: init.headers };
    calls.push(call);
    if (init.redirect !== "error") throw Error("redirects must be refused");
    if (fail && u.pathname.endsWith(fail))
      return Response.json(
        { success: false, errors: [{ message: "secret detail" }] },
        { status: 403 },
      );
    if (u.pathname.endsWith("/assets-upload-session")) {
      const { manifest } = JSON.parse(init.body);
      call.manifest = manifest;
      const hashes = Object.values(manifest)
        .map((m) => m.hash)
        .filter((h) => !known.includes(h));
      const buckets = hashes.length
        ? [hashes.slice(0, 2), hashes.slice(2)].filter((b) => b.length)
        : [];
      return Response.json({ success: true, result: { jwt: "session-jwt", buckets } });
    }
    if (u.pathname.endsWith("/workers/assets/upload")) {
      call.fields = [...init.body.keys()];
      call.bodies = await Promise.all([...init.body.values()].map((v) => v.text()));
      call.types = [...init.body.values()].map((v) => v.type);
      return Response.json({ success: true, result: { jwt: "completion-jwt" } }, { status: 201 });
    }
    if (u.pathname.endsWith("/scripts/" + SITES_SCRIPT) && init.method === "PUT") {
      call.parts = [...init.body.keys()];
      call.metadata = JSON.parse(await init.body.get("metadata").text());
      return Response.json({ success: true, result: { id: SITES_SCRIPT } });
    }
    return Response.json({ success: false }, { status: 404 });
  };
  return { calls, fetch };
}

test("headers file applies the site CSP and isolation headers to every path", () => {
  const text = headersFile();
  assert.match(text, /^\/\*\n/);
  assert.ok(text.includes("  Content-Security-Policy: " + SITE_CSP + "\n"));
  for (const h of ["Cache-Control: no-store", "X-Content-Type-Options: nosniff", "X-Robots-Tag"])
    assert.ok(text.includes(h), h);
  assert.ok(text.split("\n").every((line) => line.length <= 2000));
});

test("only valid live documents become files, and a bad row aborts the build", () => {
  const files = buildSiteFiles([{ site_id: id(1), html: doc(1) }]);
  assert.deepEqual([...files.keys()].sort(), [
    "/404.html",
    "/_headers",
    "/" + id(1) + "/index.html",
  ]);
  assert.equal(files.get("/_headers").type, "application/null");
  for (const bad of [
    [{ site_id: "short", html: doc(1) }],
    [{ site_id: "../" + id(1), html: doc(1) }],
    [{ site_id: id(1), html: "<p>not a document</p>" }],
    [{ site_id: id(1), html: null }],
    [{ site_id: id(1), html: doc(1) + "x".repeat(160001) }],
    [
      { site_id: id(1), html: doc(1) },
      { site_id: id(1), html: doc(2) },
    ],
  ])
    assert.throws(() => buildSiteFiles(bad), StaticDeployError);
  assert.throws(
    () => buildSiteFiles(Array.from({ length: MAX_STATIC_SITES + 1 }, () => ({}))),
    /too_many_sites/,
  );
});

test("asset hashes are 32 hex characters and depend on content and extension", async () => {
  const bytes = new TextEncoder().encode("same");
  const a = await assetHash(bytes, "/a/index.html");
  assert.match(a, /^[0-9a-f]{32}$/);
  assert.equal(a, await assetHash(bytes, "/b/index.html"));
  assert.notEqual(a, await assetHash(bytes, "/_headers"));
  assert.notEqual(a, await assetHash(new TextEncoder().encode("other"), "/a/index.html"));
});

test("deploy registers the full manifest, uploads requested buckets, then deploys assets only", async () => {
  const api = fakeApi();
  const files = buildSiteFiles([1, 2, 3].map((n) => ({ site_id: id(n), html: doc(n) })));
  const out = await deployStaticSites({
    accountId: ACCOUNT,
    token: TOKEN,
    files,
    fetch: api.fetch,
  });
  assert.deepEqual(out, { files: 5, uploaded: 5 });
  const [session, up1, up2, deploy] = api.calls;
  assert.equal(
    session.path,
    `/client/v4/accounts/${ACCOUNT}/workers/scripts/${SITES_SCRIPT}/assets-upload-session`,
  );
  assert.equal(session.headers.Authorization, "Bearer " + TOKEN);
  assert.deepEqual(Object.keys(session.manifest).sort(), [...files.keys()].sort());
  for (const up of [up1, up2]) {
    assert.equal(up.path, `/client/v4/accounts/${ACCOUNT}/workers/assets/upload?base64=true`);
    assert.equal(
      up.headers.Authorization,
      "Bearer session-jwt",
      "uploads use the session JWT, not the token",
    );
  }
  const sent = [...up1.bodies, ...up2.bodies].map((b) => Buffer.from(b, "base64").toString());
  assert.equal(sent.length, 5);
  for (const n of [1, 2, 3]) assert.ok(sent.includes(doc(n)), "site " + n + " uploaded");
  assert.ok(sent.includes(headersFile()));
  assert.ok([...up1.types, ...up2.types].includes("application/null"));
  assert.equal(deploy.method, "PUT");
  assert.deepEqual(deploy.parts, ["metadata"], "no script module is uploaded");
  assert.equal(deploy.metadata.main_module, undefined);
  assert.equal(deploy.metadata.assets.jwt, "completion-jwt");
  assert.deepEqual(deploy.metadata.assets.config, {
    html_handling: "auto-trailing-slash",
    not_found_handling: "404-page",
  });
  assert.equal(api.calls.length, 4);
});

test("unchanged files are not uploaded again; the session JWT completes the deploy", async () => {
  const files = buildSiteFiles([{ site_id: id(1), html: doc(1) }]);
  const hashes = await Promise.all([...files].map(([p, f]) => assetHash(f.body, p)));
  const api = fakeApi({ known: hashes });
  const out = await deployStaticSites({
    accountId: ACCOUNT,
    token: TOKEN,
    files,
    fetch: api.fetch,
  });
  assert.equal(out.uploaded, 0);
  assert.equal(api.calls.length, 2);
  assert.equal(api.calls[1].metadata.assets.jwt, "session-jwt");
});

test("API failures are typed and never expose the token or provider error text", async () => {
  const files = buildSiteFiles([{ site_id: id(1), html: doc(1) }]);
  for (const fail of [
    "/assets-upload-session",
    "/workers/assets/upload",
    "/scripts/" + SITES_SCRIPT,
  ]) {
    const api = fakeApi({ fail });
    const error = await deployStaticSites({
      accountId: ACCOUNT,
      token: TOKEN,
      files,
      fetch: api.fetch,
    }).then(
      () => null,
      (e) => e,
    );
    assert.ok(error instanceof StaticDeployError, fail);
    assert.equal(error.status, 403);
    assert.ok(!error.message.includes(TOKEN) && !error.message.includes("secret detail"));
  }
  const down = await deployStaticSites({
    accountId: ACCOUNT,
    token: TOKEN,
    files,
    fetch: async () => {
      throw Error("boom " + TOKEN);
    },
  }).catch((e) => e);
  assert.equal(down.code, "session_network");
  assert.ok(!down.message.includes(TOKEN));
  await assert.rejects(
    deployStaticSites({ accountId: "nope", token: TOKEN, files }),
    /invalid_account/,
  );
  await assert.rejects(
    deployStaticSites({ accountId: ACCOUNT, token: "", files }),
    /missing_token/,
  );
});

function projection() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(SCHEMA_PROJECTION);
  const db = {
    prepare: (sql) => ({ all: async () => ({ results: sqlite.prepare(sql).all() }) }),
  };
  return { sqlite, db };
}

test("reconcile deploys only live sites, so unpublish and takedown remove them", async () => {
  const { sqlite, db } = projection();
  const put = sqlite.prepare(
    "INSERT INTO public_sites (site_id, epoch, state, html) VALUES (?, ?, ?, ?)",
  );
  put.run(id(1), 1, "live", doc(1));
  put.run(id(2), 2, "revoked", null);
  put.run(id(3), 3, "blocked", null);
  const deployed = [];
  const out = await reconcileStaticSites(db, async (files) => {
    deployed.push([...files.keys()].sort());
    return { files: files.size, uploaded: 0 };
  });
  assert.equal(out.settled, true);
  assert.equal(out.sites, 1);
  assert.deepEqual(deployed, [["/404.html", "/_headers", "/" + id(1) + "/index.html"]]);
  sqlite.close();
});

test("reconcile redeploys when a publish lands during a deploy", async () => {
  const { sqlite, db } = projection();
  const put = sqlite.prepare(
    "INSERT INTO public_sites (site_id, epoch, state, html) VALUES (?, ?, ?, ?)",
  );
  put.run(id(1), 1, "live", doc(1));
  let rounds = 0;
  const out = await reconcileStaticSites(db, async (files) => {
    if (++rounds === 1) put.run(id(2), 1, "live", doc(2));
    return { files: files.size, uploaded: 0, last: [...files.keys()] };
  });
  assert.equal(out.rounds, 2);
  assert.equal(out.sites, 2);
  assert.ok(out.last.includes("/" + id(2) + "/index.html"));
  // A projection that never settles stops after the bound, reported unsettled.
  let n = 3;
  const busy = await reconcileStaticSites(db, async () => {
    put.run(id(n++), 1, "live", doc(n));
    return {};
  });
  assert.equal(busy.settled, false);
  assert.equal(busy.rounds, 3);
  sqlite.close();
});
