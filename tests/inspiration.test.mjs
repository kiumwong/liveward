import test from "node:test";
import assert from "node:assert/strict";
import { inspectInspirationLink } from "../src/references.mjs";
import worker from "../src/worker.mjs";

test("website link fetches approved origin with no credentials, queries or redirect", async () => {
  const evidence = await inspectInspirationLink(
    "https://linear.app/features?secret=x#fragment",
    async (url, options) => {
      assert.equal(url, "https://linear.app/features");
      assert.equal(options.redirect, "error");
      assert.equal(options.headers.Authorization, undefined);
      assert.equal(options.headers.Cookie, undefined);
      return new Response(
        "<html><nav>private copy</nav><style>body{color:#abcdef}</style></html>",
        { headers: { "content-type": "text/html" } },
      );
    },
  );
  assert.equal(evidence.kind, "website");
  assert.equal(evidence.observations.counts.nav, 1);
  assert.deepEqual(evidence.observations.colors, ["#abcdef"]);
  assert.doesNotMatch(JSON.stringify(evidence), /private copy|secret=x/);
});
test("unsupported or private-looking destinations are never fetched", async () => {
  for (const url of [
    "https://evil.example",
    "https://linear.app.evil.example",
    "https://localhost",
    "https://127.0.0.1",
    "https://linear.app:8443",
    "https://user@linear.app",
  ]) {
    let called = false;
    await assert.rejects(
      inspectInspirationLink(url, async () => {
        called = true;
      }),
    );
    assert.equal(called, false);
  }
});
test("inaccessible, non-HTML and oversized pages fail clearly", async () => {
  for (const response of [
    new Response("not allowed", { status: 403 }),
    new Response("{}", { headers: { "content-type": "application/json" } }),
    new Response("x".repeat(524289), { headers: { "content-type": "text/html" } }),
  ]) {
    await assert.rejects(
      inspectInspirationLink("https://linear.app", async () => response),
      (e) => e.status === 422,
    );
  }
});
test("reference API rejects internal provider inputs and missing consent", async () => {
  const secret = "x".repeat(40);
  for (const body of [
    { kind: "repository", url: "https://github.com/a/b", authorized: true },
    { kind: "rea", summary: {}, authorized: true },
    { url: "https://linear.app", authorized: false },
  ]) {
    const r = await worker.fetch(
      new Request("https://liveward.example/api/references", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + secret },
        body: JSON.stringify(body),
      }),
      { PILOT_TOKEN: secret },
    );
    assert.equal(r.status, 400);
  }
});

test("new generation requires summary and at least one inspiration before quota or AI", async () => {
  const secret = "x".repeat(40);
  const reference = {
    schemaVersion: 1,
    kind: "website",
    source: "https://linear.app/",
    digest: "a".repeat(64),
    observations: { counts: { nav: 1 } },
  };
  const call = (body, env = {}) =>
    worker.fetch(
      new Request("https://liveward.example/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + secret },
        body: JSON.stringify(body),
      }),
      { PILOT_TOKEN: secret, ...env },
    );
  const missing = await call({ prompt: "Create a shop" });
  assert.equal(missing.status, 400);
  assert.equal((await missing.json()).code, "inspiration_required");
  assert.equal((await call({ prompt: "  ", references: [reference] })).status, 400);
  const DB = {
    prepare() {
      return {
        bind() {
          return { first: async () => ({ count: 1 }) };
        },
      };
    },
  };
  const AI = { run: async () => ({ response: "<!doctype html><html><body>OK</body></html>" }) };
  assert.equal(
    (await call({ prompt: "Create a shop", references: [reference] }, { DB, AI })).status,
    200,
  );
  assert.equal(
    (
      await call(
        {
          prompt: "Create a shop",
          references: [reference, { ...reference, source: "https://stripe.com/" }],
        },
        { DB, AI },
      )
    ).status,
    200,
  );
  assert.equal(
    (
      await call(
        { prompt: "Change color", html: "<!doctype html><html><body>OK</body></html>" },
        { DB, AI },
      )
    ).status,
    200,
  );
});
