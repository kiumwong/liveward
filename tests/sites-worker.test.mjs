import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import sites, { PUBLIC_HEADERS } from "../src/sites-worker.mjs";
import { SITE_CSP } from "../src/site-csp.mjs";

// Unit tests for the read-only public sites Worker (#62, docs/V0.6-hosting.md
// sections 3, 7 and 9). The real workerd run is in scripts/d1-publication.mjs.

const SITE = "site-000000000001";
const DOC = "<!doctype html><html><body><script>alert(1)</script>hi</body></html>";

function env(rows = {}, { fail = false } = {}) {
  const calls = [];
  return {
    calls,
    PUBLIC: {
      prepare(sql) {
        return {
          bind(...params) {
            return {
              async first() {
                calls.push({ sql, params });
                if (fail) throw Error("D1 internal detail: table public_sites");
                return rows[params[0]] ?? null;
              },
            };
          },
        };
      },
    },
  };
}
const get = (path, init = {}) =>
  new Request("https://liveward-sites.example.workers.dev" + path, init);
const rows = {
  [SITE]: { state: "live", html: DOC },
  "site-000000000002": { state: "revoked", html: null },
  "site-000000000003": { state: "blocked", html: null },
};

function assertIsolationHeaders(res, label) {
  for (const [name, value] of Object.entries(PUBLIC_HEADERS))
    assert.equal(res.headers.get(name), value, label + " " + name);
  assert.ok(res.headers.get("Content-Security-Policy"), label);
  assert.equal(res.headers.get("Set-Cookie"), null, label);
}

test("serves a live site with the shared site CSP and isolation headers", async () => {
  const e = env(rows);
  const res = await sites.fetch(get("/" + SITE), e);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Content-Security-Policy"), SITE_CSP);
  // Forms may be sent, to the forms service only. Nothing else is allowed.
  assert.match(SITE_CSP, /^sandbox allow-forms; /);
  assert.match(SITE_CSP, /; form-action https:\/\/liveward-forms\.liveward-studio\.workers\.dev; /);
  assert.match(SITE_CSP, /script-src 'none'/);
  assert.match(SITE_CSP, /frame-ancestors 'none'/);
  assert.equal(res.headers.get("Content-Type"), "text/html; charset=utf-8");
  assertIsolationHeaders(res, "200");
  assert.equal(await res.text(), DOC);
  // Only the projection table is read, by exact site ID.
  assert.deepEqual(e.calls, [
    { sql: "SELECT state, html FROM public_sites WHERE site_id = ?1", params: [SITE] },
  ]);
});

test("revoked and blocked sites are 410; unknown or malformed paths are 404", async () => {
  const e = env(rows);
  for (const [path, status] of [
    ["/site-000000000002", 410],
    ["/site-000000000003", 410],
    ["/site-999999999999", 404],
    ["/Not_An_Address", 404],
    ["/", 404],
    ["/s/" + SITE, 404],
    ["/" + SITE + "/", 404],
    ["/" + SITE + "?x=1", 404],
    ["/api/generate", 404],
    ["/%2e%2e%2f" + SITE, 404],
  ]) {
    const res = await sites.fetch(get(path), e);
    assert.equal(res.status, status, path);
    assertIsolationHeaders(res, path);
    if (status !== 200) {
      assert.equal(res.headers.get("Content-Type"), "text/plain; charset=utf-8", path);
      assert.equal(
        res.headers.get("Content-Security-Policy"),
        "default-src 'none'; frame-ancestors 'none'",
      );
    }
  }
  // Malformed IDs never reach the database.
  assert.deepEqual(
    e.calls.map((c) => c.params[0]),
    ["site-000000000002", "site-000000000003", "site-999999999999"],
  );
});

test("only GET and HEAD are allowed; HEAD has no body", async () => {
  const e = env(rows);
  for (const method of ["POST", "PUT", "DELETE", "PATCH", "OPTIONS"]) {
    const res = await sites.fetch(get("/" + SITE, { method }), e);
    assert.equal(res.status, 405, method);
    assert.equal(res.headers.get("Allow"), "GET, HEAD");
    assertIsolationHeaders(res, method);
  }
  const head = await sites.fetch(get("/" + SITE, { method: "HEAD" }), e);
  assert.equal(head.status, 200);
  assert.equal(head.headers.get("Content-Security-Policy"), SITE_CSP);
  assert.equal(await head.text(), "");
  assert.equal(e.calls.length, 1, "rejected methods never read storage");
});

test("cookies and credentials on the request are ignored, never echoed", async () => {
  const e = env(rows);
  const res = await sites.fetch(
    get("/" + SITE, { headers: { Cookie: "lw_session=secret", Authorization: "Bearer x" } }),
    e,
  );
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Set-Cookie"), null);
  assert.doesNotMatch([...res.headers].join("\n"), /secret|Bearer/);
});

test("storage errors and a missing binding fail closed without detail", async () => {
  for (const e of [env(rows, { fail: true }), {}, { PUBLIC: {} }]) {
    const res = await sites.fetch(get("/" + SITE), e);
    assert.equal(res.status, 503);
    assertIsolationHeaders(res, "503");
    assert.equal(await res.text(), "Unavailable");
  }
});

test("the sites Worker and everything it imports contain no write statements", () => {
  const files = ["../src/sites-worker.mjs", "../src/site-csp.mjs", "../public/content-csp.js"];
  const imports = new Set();
  for (const f of files) {
    const src = readFileSync(new URL(f, import.meta.url), "utf8");
    assert.doesNotMatch(
      src,
      /\b(INSERT|UPDATE|DELETE|REPLACE|CREATE|DROP|ALTER)\b|\.run\(|\.exec\(|\.batch\(/,
      f,
    );
    for (const m of src.matchAll(/^import .* from "([^"]+)";$/gm)) imports.add(m[1]);
  }
  // The import graph is exactly the files checked above.
  assert.deepEqual([...imports].sort(), ["../public/content-csp.js", "./site-csp.mjs"]);
  // No access to Studio-only bindings.
  const worker = readFileSync(new URL("../src/sites-worker.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(worker, /env\.(DB|AI|ASSETS|PILOT_TOKEN)\b|env\[/);
});
