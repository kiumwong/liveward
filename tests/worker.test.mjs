import test from "node:test";
import assert from "node:assert/strict";
import worker, { extractHtml, validHtml } from "../src/worker.mjs";
const html = "<!doctype html><html><body><h1>Hello</h1></body></html>";
const inspiration = [
  {
    schemaVersion: 1,
    kind: "website",
    source: "https://linear.app/",
    digest: "a".repeat(64),
    observations: { counts: { nav: 1 } },
  },
];
const secret = "a".repeat(40);
const call = (path, body, env = {}, token = secret) =>
  worker.fetch(
    new Request("https://liveward.example" + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
      body: JSON.stringify(body),
    }),
    { PILOT_TOKEN: secret, ...env },
  );
test("validates complete documents and strips code fences", () => {
  assert.equal(validHtml(html), true);
  assert.equal(validHtml("<h1>Hi</h1>"), false);
  assert.equal(extractHtml("\x60\x60\x60html\n" + html + "\n\x60\x60\x60"), html);
  assert.throws(() => extractHtml("not html"));
});
test("write API fails closed without token", async () => {
  const res = await call("/api/publish", { html }, {}, "bad");
  assert.equal(res.status, 401);
});
test("invalid HTML fails before database write", async () => {
  const res = await call("/api/publish", { html: "<h1>hi</h1>" });
  assert.equal(res.status, 400);
});
test("publish persists HTML and returns URL", async () => {
  let saved;
  const DB = {
    prepare(sql) {
      assert.match(sql, /INSERT INTO sites/);
      return {
        bind(...args) {
          saved = args;
          return { run: async () => ({ success: true }) };
        },
      };
    },
  };
  const res = await call("/api/publish", { title: "Test", html }, { DB });
  assert.equal(res.status, 201);
  const result = await res.json();
  assert.equal(saved[2], html);
  assert.equal(result.url, "https://liveward.example/s/" + saved[0]);
});
test("published HTML is sandboxed by response headers", async () => {
  const DB = {
    prepare() {
      return {
        bind() {
          return { first: async () => ({ html }) };
        },
      };
    },
  };
  const res = await worker.fetch(
    new Request("https://liveward.example/s/12345678-1234-1234-1234-123456789abc"),
    { DB },
  );
  assert.equal(res.status, 200);
  assert.match(res.headers.get("Content-Security-Policy"), /sandbox; default-src 'none'/);
  assert.equal(await res.text(), html);
});
test("generation returns model HTML with quota guard", async () => {
  const DB = {
    prepare() {
      return {
        bind() {
          return { first: async () => ({ count: 1 }) };
        },
      };
    },
  };
  const AI = { run: async () => ({ response: html }) };
  const res = await call(
    "/api/generate",
    { prompt: "Portfolio", references: inspiration },
    { DB, AI },
  );
  assert.equal(res.status, 200);
  assert.equal((await res.json()).html, html);
});
test("quota exhaustion prevents model execution", async () => {
  const DB = {
    prepare() {
      return {
        bind() {
          return { first: async () => null };
        },
      };
    },
  };
  const res = await call(
    "/api/generate",
    { prompt: "Portfolio", references: inspiration },
    {
      DB,
      AI: {
        run() {
          throw Error("must not run");
        },
      },
    },
  );
  assert.equal(res.status, 429);
});

test("health reports missing secret without disclosing it", async () => {
  const r = await worker.fetch(new Request("https://liveward.example/api/health"), {
    DB: {},
    AI: {},
  });
  assert.equal((await r.json()).configured, false);
});
test("health reports configured bindings", async () => {
  const r = await worker.fetch(new Request("https://liveward.example/api/health"), {
    DB: {},
    AI: {},
    PILOT_TOKEN: secret,
  });
  const data = await r.json();
  assert.equal(data.configured, true);
  assert.ok(!JSON.stringify(data).includes(secret));
});
test("studio asset response retains security policy", async () => {
  const r = await worker.fetch(new Request("https://liveward.example/"), {
    ASSETS: {
      fetch: async () => new Response("liveward", { headers: { "Content-Type": "text/html" } }),
    },
  });
  assert.equal(r.status, 200);
  assert.match(r.headers.get("Content-Security-Policy"), /frame-ancestors 'none'/);
  assert.equal(await r.text(), "liveward");
});
test("unpublish rejects invalid ID", async () => {
  assert.equal((await call("/api/unpublish", { id: "invalid" })).status, 400);
});
test("missing published site returns 404", async () => {
  const DB = {
    prepare() {
      return {
        bind() {
          return { first: async () => null };
        },
      };
    },
  };
  const r = await worker.fetch(
    new Request("https://liveward.example/s/12345678-1234-1234-1234-123456789abc"),
    { DB },
  );
  assert.equal(r.status, 404);
});

test("studio policy permits inline CSS and data images for sandboxed preview", async () => {
  const r = await worker.fetch(new Request("https://liveward.example/"), {
    ASSETS: { fetch: async () => new Response("studio") },
  });
  const c = r.headers.get("Content-Security-Policy");
  assert.match(c, /style-src 'self' 'unsafe-inline'/);
  assert.match(c, /img-src 'self' data:/);
  assert.match(c, /script-src 'self';/);
});
test("unknown model is rejected before quota or inference", async () => {
  const r = await call("/api/generate", {
    prompt: "Test",
    references: inspiration,
    model: "arbitrary-model",
  });
  assert.equal(r.status, 400);
});
test("alternate model uses allowlisted ID and supports chat completion response", async () => {
  const DB = {
    prepare() {
      return {
        bind() {
          return { first: async () => ({ count: 1 }) };
        },
      };
    },
  };
  const AI = {
    run: async (id, opts) => {
      assert.equal(id, "@cf/openai/gpt-oss-120b");
      assert.equal(opts.max_tokens, 8192);
      return { choices: [{ message: { content: html } }] };
    },
  };
  const r = await call(
    "/api/generate",
    { prompt: "Test", references: inspiration, model: "gpt" },
    { DB, AI },
  );
  assert.equal(r.status, 200);
  assert.equal((await r.json()).model, "@cf/openai/gpt-oss-120b");
});
test("generated artwork is embedded before returning", async () => {
  const DB = {
    prepare() {
      return {
        bind() {
          return { first: async () => ({ count: 1 }) };
        },
      };
    },
  };
  const AI = {
    run: async () => ({
      response: '<!doctype html><html><body><img src="liveward-asset:botanical"></body></html>',
    }),
  };
  const r = await call("/api/generate", { prompt: "Test", references: inspiration }, { DB, AI });
  assert.equal(r.status, 200);
  assert.match((await r.json()).html, /data:image\/svg\+xml,/);
});

test("generation returns measured metrics and remaining attempts", async () => {
  const DB = {
    prepare() {
      return {
        bind() {
          return { first: async () => ({ count: 3 }) };
        },
      };
    },
  };
  const AI = { run: async () => ({ response: html, usage: { total_tokens: 400, neurons: 20 } }) };
  const r = await call("/api/generate", { prompt: "test", references: inspiration }, { DB, AI });
  const data = await r.json();
  assert.equal(r.status, 200);
  assert.equal(data.metrics.totalTokens, 400);
  assert.equal(data.metrics.neurons, 20);
  assert.equal(data.attemptsRemaining, 7);
});
test("truncation response keeps metrics, code and quota count", async () => {
  const DB = {
    prepare() {
      return {
        bind() {
          return { first: async () => ({ count: 4 }) };
        },
      };
    },
  };
  const AI = {
    run: async () => ({
      choices: [{ finish_reason: "length", message: { content: "<html>" } }],
      usage: { total_tokens: 8000 },
    }),
  };
  const r = await call(
    "/api/generate",
    { prompt: "test", references: inspiration, model: "glm" },
    { DB, AI },
  );
  const data = await r.json();
  assert.equal(r.status, 502);
  assert.equal(data.code, "truncated");
  assert.equal(data.attemptsRemaining, 6);
  assert.equal(data.metrics.totalTokens, 8000);
  assert.equal(data.html, undefined);
});
