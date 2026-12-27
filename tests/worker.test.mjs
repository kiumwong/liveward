import test from "node:test";
import assert from "node:assert/strict";
import worker, {
  extractHtml,
  validHtml,
  reserveGeneration,
  DAILY_ATTEMPT_LIMIT,
} from "../src/worker.mjs";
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
function reservationResult(day, key, neurons, count) {
  return {
    success: true,
    results: count
      ? [
          { day, count },
          { day: key, count: neurons },
        ]
      : [],
  };
}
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
        bind(day, key, neurons) {
          return { all: async () => reservationResult(day, key, neurons, 1) };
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
          return { all: async () => ({ success: true, results: [] }) };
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
test("token-free Workspace health reports binding presence without reads, AI or a founder token", async () => {
  const unavailable = () => assert.fail("health must not invoke runtime bindings");
  const db = { withSession: unavailable };
  const ledger = { withSession: unavailable };
  const env = {
    WORKSPACE_MOUNT_ENABLED: "true",
    DB: db,
    WORKSPACE_CLOSURE_LEDGER: ledger,
    AI: { run: unavailable },
    ASSETS: { fetch: unavailable },
  };
  const request = () => new Request("https://liveward.example/api/health");
  const data = await (await worker.fetch(request(), env)).json();
  assert.equal(data.configured, true);
  assert.deepEqual(Object.keys(data).sort(), [
    "configured",
    "guestGeneration",
    "status",
    "version",
  ]);
  assert.equal(data.guestGeneration, false);
  for (const invalid of [
    { ...env, DB: null },
    { ...env, WORKSPACE_CLOSURE_LEDGER: db },
    { ...env, WORKSPACE_CLOSURE_LEDGER: null },
    { ...env, AI: {} },
    { ...env, ASSETS: {} },
  ]) {
    assert.equal((await (await worker.fetch(request(), invalid)).json()).configured, false);
  }
  const off = { ...env, WORKSPACE_MOUNT_ENABLED: "false" };
  assert.equal((await (await worker.fetch(request(), off)).json()).configured, false);
  const fenced = { ...off, WORKSPACE_LEGACY_INGRESS_DISABLED: "true" };
  assert.equal((await (await worker.fetch(request(), fenced)).json()).configured, true);
  const config = await worker.fetch(new Request("https://liveward.example/api/studio/config"), env);
  assert.deepEqual(await config.json(), { workspaceMountEnabled: false });
  const maintenance = await worker.fetch(request(), {
    ...env,
    WORKSPACE_MAINTENANCE_FENCE: "true",
  });
  assert.equal(maintenance.status, 503);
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
test("public sign-in page allows Turnstile at both asset paths", async () => {
  const env = {
    GOOGLE_AUTH_MODE: "public",
    PUBLIC_GOOGLE_AUTH_ENABLED: "true",
    ASSETS: { fetch: async () => new Response("sign-in") },
  };
  for (const path of ["/sign-in.html", "/sign-in"]) {
    const r = await worker.fetch(new Request("https://liveward.example" + path), env);
    const c = r.headers.get("Content-Security-Policy");
    assert.match(c, /script-src 'self' https:\/\/challenges\.cloudflare\.com;/, path);
    assert.match(c, /frame-src 'self' about: https:\/\/challenges\.cloudflare\.com;/, path);
    assert.equal(r.headers.get("Cross-Origin-Opener-Policy"), "same-origin", path);
  }
  const off = await worker.fetch(new Request("https://liveward.example/sign-in"), {
    ...env,
    GOOGLE_AUTH_MODE: "test",
  });
  assert.match(off.headers.get("Content-Security-Policy"), /script-src 'self';/);
  const other = await worker.fetch(new Request("https://liveward.example/"), env);
  assert.match(other.headers.get("Content-Security-Policy"), /script-src 'self';/);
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
        bind(day, key, neurons) {
          return { all: async () => reservationResult(day, key, neurons, 1) };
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
        bind(day, key, neurons) {
          return { all: async () => reservationResult(day, key, neurons, 1) };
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
        bind(day, key, neurons) {
          return { all: async () => reservationResult(day, key, neurons, 3) };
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
  assert.equal(data.attemptsRemaining, 22);
});
test("truncation response keeps metrics, code and quota count", async () => {
  const DB = {
    prepare() {
      return {
        bind(day, key, neurons) {
          return { all: async () => reservationResult(day, key, neurons, 4) };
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
  assert.equal(data.attemptsRemaining, 21);
  assert.equal(data.metrics.totalTokens, 8000);
  assert.equal(data.html, undefined);
});

const SESSION = "12345678-1234-4123-8123-123456789abc";
function capturingDb(quota = { count: 1 }) {
  const statements = [];
  return {
    statements,
    prepare(sql) {
      return {
        bind(...args) {
          statements.push({ sql, args });
          return {
            run: async () => ({ success: true }),
            first: async () => quota,
            all: async () =>
              sql.includes("WITH previous")
                ? reservationResult(args[0], args[1], args[2], quota?.count)
                : { results: [] },
          };
        },
      };
    },
  };
}
function studioRequest(path, body) {
  return new Request("https://liveward.example" + path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + secret,
      "X-Liveward-Session": SESSION,
    },
    body: JSON.stringify(body),
  });
}
const qualityRows = (db) => db.statements.filter((s) => s.sql.includes("INTO quality_metrics"));
const operationRows = (db) => db.statements.filter((s) => s.sql.includes("INTO operation_metrics"));
const referenceRows = (db) => db.statements.filter((s) => s.sql.includes("INTO reference_metrics"));
const visualReference = {
  schemaVersion: 1,
  kind: "website",
  source: "https://linear.app/",
  digest: "a".repeat(64),
  observations: {
    visual: {
      desktop: {
        headingPx: 68,
        bodyPx: 16,
        headingWeight: 700,
        font: "serif",
        layout: "grid",
        alignment: "center",
        background: ["#ffffff"],
        foreground: ["#333333"],
        spacingPx: 90,
        heroWidthPct: 90,
        imageCoveragePct: 45,
        sections: ["header", "section"],
      },
      mobile: {
        headingPx: 36,
        bodyPx: 16,
        headingWeight: 700,
        font: "serif",
        layout: "grid",
        alignment: "center",
        background: ["#ffffff"],
        foreground: ["#333333"],
        spacingPx: 90,
        heroWidthPct: 90,
        imageCoveragePct: 45,
        sections: ["header", "section"],
      },
    },
  },
};

test("quota failure (429 pilot_limit) produces no quality row", async () => {
  const db = capturingDb(null);
  const res = await worker.fetch(
    studioRequest("/api/generate", { prompt: "Portfolio", references: inspiration }),
    {
      PILOT_TOKEN: secret,
      DB: db,
      AI: {
        run() {
          throw Error("must not run");
        },
      },
    },
  );
  assert.equal(res.status, 429);
  assert.equal((await res.json()).code, "pilot_limit");
  assert.equal(qualityRows(db).length, 0);
  // The attempt itself is still counted in operation_metrics.
  assert.equal(operationRows(db).length, 1);
});

test("validation failure (400) produces no quality row", async () => {
  const db = capturingDb();
  const res = await worker.fetch(studioRequest("/api/generate", { prompt: "", references: [] }), {
    PILOT_TOKEN: secret,
    DB: db,
    AI: {
      run() {
        throw Error("must not run");
      },
    },
  });
  assert.equal(res.status, 400);
  assert.equal(qualityRows(db).length, 0);
  assert.equal(operationRows(db).length, 1);
});

test("generation failure (502) produces no quality row", async () => {
  const db = capturingDb();
  const truncating = {
    run: async () => ({
      choices: [{ finish_reason: "length", message: { content: "<html>" } }],
    }),
  };
  const res = await worker.fetch(
    studioRequest("/api/generate", { prompt: "Portfolio", references: [] }),
    { PILOT_TOKEN: secret, DB: db, AI: truncating },
  );
  assert.equal(res.status, 502);
  assert.equal((await res.json()).code, "truncated");
  assert.equal(qualityRows(db).length, 0);
  assert.equal(operationRows(db).length, 1);
});

test("successful generate produces one quality row with real counts", async () => {
  const db = capturingDb();
  const AI = {
    run: async () => ({
      response: '<!doctype html><html><body><img src="/logo.png" alt="Cafe"></body></html>',
    }),
  };
  const res = await worker.fetch(
    studioRequest("/api/generate", { prompt: "Portfolio", references: [visualReference] }),
    { PILOT_TOKEN: secret, DB: db, AI },
  );
  assert.equal(res.status, 200);
  assert.ok((await res.json()).quality);
  const rows = qualityRows(db);
  assert.equal(rows.length, 1);
  // (day, operation, success, images, navigation, embeds, styles,
  // unsupported, visual_references)
  assert.equal(rows[0].args[1], "generate");
  assert.equal(rows[0].args[2], 1);
  assert.equal(rows[0].args[3], 1); // the non-embedded logo image was repaired
  assert.equal(rows[0].args[8], 1); // one reference carried visual observations
});

test("publish 422 quality_gate produces a quality row with success=0", async () => {
  const db = capturingDb();
  const res = await worker.fetch(
    studioRequest("/api/publish", {
      html: '<!doctype html><html><body><form action="/submit"><input></form></body></html>',
    }),
    { PILOT_TOKEN: secret, DB: db },
  );
  assert.equal(res.status, 422);
  const data = await res.json();
  assert.equal(data.code, "quality_gate");
  assert.ok(data.quality);
  const rows = qualityRows(db);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].args[1], "publish");
  assert.equal(rows[0].args[2], 0);
  assert.equal(rows[0].args[7], 1); // unsupported content remains after repair
});

test("references API reports projection availability, never measured", async () => {
  const answer = (url, ip4 = ["93.184.216.34"], ip6 = []) =>
    Response.json({
      Status: 0,
      Answer:
        new URL(url).searchParams.get("type") === "A"
          ? ip4.map((data) => ({ type: 1, data }))
          : ip6.map((data) => ({ type: 28, data })),
    });
  const page = () =>
    new Response("<html><main>OK</main></html>", { headers: { "Content-Type": "text/html" } });
  const stubFetch = async (url) =>
    url.startsWith("https://cloudflare-dns.com/") || url.startsWith("https://dns.google/")
      ? answer(url)
      : page();
  const originalFetch = globalThis.fetch;
  const originalRewriter = globalThis.HTMLRewriter;
  try {
    globalThis.fetch = stubFetch;
    // No HTMLRewriter in the unit runtime: no projection is constructed.
    const db = capturingDb();
    const unavailable = await worker.fetch(
      studioRequest("/api/references", { url: "https://design.example.com", authorized: true }),
      { PILOT_TOKEN: secret, DB: db },
    );
    assert.equal(unavailable.status, 200);
    assert.equal((await unavailable.json()).projectionStatus, "unavailable");
    // With a working rewriter the server constructs a projection, which
    // the API reports as available — actual measurement happens in the
    // client and may fail, so it is never "measured".
    class FakeRewriter {
      on() {
        return this;
      }
      transform(response) {
        return response;
      }
    }
    globalThis.HTMLRewriter = FakeRewriter;
    const db2 = capturingDb();
    const available = await worker.fetch(
      studioRequest("/api/references", { url: "https://design.example.com", authorized: true }),
      { PILOT_TOKEN: secret, DB: db2 },
    );
    assert.equal(available.status, 200);
    const data = await available.json();
    assert.equal(data.projectionStatus, "available");
    assert.equal(typeof data.projection, "string");
    // No host hash is computed or stored anywhere.
    for (const rows of [referenceRows(db), referenceRows(db2)]) {
      assert.equal(rows.length, 1);
      assert.doesNotMatch(rows[0].sql, /host_hash|session_id|created_at/);
      assert.doesNotMatch(JSON.stringify(rows[0].args), /design\.example/);
    }
  } finally {
    globalThis.fetch = originalFetch;
    if (originalRewriter === undefined) delete globalThis.HTMLRewriter;
    else globalThis.HTMLRewriter = originalRewriter;
  }
});

test("configured default is truthful without exposing secrets", async () => {
  const r = await worker.fetch(new Request("https://liveward.example/api/model-default"), {
    AI_MODEL: "@cf/google/gemma-4-26b-a4b-it",
    PILOT_TOKEN: secret,
  });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).label, "Gemma 4 26B");
});
test("oversized full refinement is rejected before quota or dispatch", async () => {
  const r = await call("/api/generate", {
    model: "qwen",
    prompt: "Test",
    html: "<html><body>" + "x".repeat(40000) + "</body></html>",
  });
  assert.equal(r.status, 400);
  assert.equal((await r.json()).code, "context_limit");
});
// node:sqlite is available without a flag from Node 22.13.0 (see package.json
// engines). Skip locally on older runtimes with a clear reason, but never in
// CI, where a silent skip would hide loss of this concurrency guarantee.
let DatabaseSync;
try {
  ({ DatabaseSync } = await import("node:sqlite"));
} catch (error) {
  // Only a missing builtin on a runtime below the supported engine is a local
  // diagnostic skip. Any other failure, any supported runtime, or CI throws.
  const [major, minor] = process.versions.node.split(".").map(Number);
  const unsupported = major < 22 || (major === 22 && minor < 13);
  if (process.env.CI || !unsupported || error?.code !== "ERR_UNKNOWN_BUILTIN_MODULE") throw error;
}
const sqliteSkip = DatabaseSync
  ? false
  : "node:sqlite unavailable on Node " +
    process.version +
    "; use Node >=22.13.0 (see package.json engines)";
test(
  "atomic reservation on a real SQLite database respects both counters",
  { skip: sqliteSkip },
  async () => {
    const sqlite = new DatabaseSync(":memory:");
    try {
      sqlite.exec("CREATE TABLE generation_quota(day TEXT PRIMARY KEY,count INTEGER NOT NULL)");
      const db = {
        prepare(sql) {
          return {
            bind(day, key, neurons, priorMax, neuronLimit) {
              return {
                all: async () => ({
                  success: true,
                  results: sqlite
                    .prepare(sql)
                    .all({ 1: day, 2: key, 3: neurons, 4: priorMax, 5: neuronLimit }),
                }),
              };
            },
          };
        },
      };
      const day = "2026-12-05";
      await reserveGeneration(db, day, 9000);
      const pair = await Promise.all([
        reserveGeneration(db, day, 600),
        reserveGeneration(db, day, 600),
      ]);
      assert.equal(pair.filter(Boolean).length, 1);
      assert.equal(
        sqlite.prepare("SELECT count FROM generation_quota WHERE day=?").get(day).count,
        2,
      );
      assert.equal(
        sqlite.prepare("SELECT count FROM generation_quota WHERE day=?").get("!neurons:" + day)
          .count,
        9600,
      );
      sqlite.exec("INSERT INTO generation_quota VALUES ('2026-12-06',1)");
      assert.equal(await reserveGeneration(db, "2026-12-06", 100), null);
      // The attempt cap (25) admits exactly 25 small reservations per day.
      const capDay = "2026-12-07";
      const results = [];
      for (let i = 0; i < DAILY_ATTEMPT_LIMIT + 1; i++)
        results.push(await reserveGeneration(db, capDay, 100));
      assert.equal(DAILY_ATTEMPT_LIMIT, 25);
      assert.equal(results.filter(Boolean).length, DAILY_ATTEMPT_LIMIT);
      assert.equal(results.at(-1), null);
      assert.equal(results[DAILY_ATTEMPT_LIMIT - 1].count, DAILY_ATTEMPT_LIMIT);
    } finally {
      sqlite.close();
    }
  },
);

test("unsupported configured default returns 503", async () => {
  const r = await worker.fetch(new Request("https://liveward.example/api/model-default"), {
    AI_MODEL: "unsupported",
  });
  assert.equal(r.status, 503);
});

test("auto and omitted model dispatch the configured Gemma", async () => {
  for (const model of [undefined, "auto"]) {
    const DB = capturingDb();
    let selected;
    const AI = {
      run: async (id) => {
        selected = id;
        return {
          choices: [{ finish_reason: "stop", message: { content: html } }],
          usage: { prompt_tokens: 10, completion_tokens: 20 },
        };
      },
    };
    const id = "@cf/google/gemma-4-26b-a4b-it";
    const r = await call("/api/generate", { prompt: "Portfolio", model }, { DB, AI, AI_MODEL: id });
    assert.equal(r.status, 200);
    assert.equal(selected, id);
    assert.equal((await r.json()).model, id);
  }
});
test("the Studio's what-to-borrow note on a reference reaches the model through /api/generate", async () => {
  const DB = {
    prepare() {
      return {
        bind(day, key, neurons) {
          return { all: async () => reservationResult(day, key, neurons, 1) };
        },
      };
    },
  };
  let sent;
  const AI = {
    run: async (_id, opts) => {
      sent = opts.messages;
      return { response: html };
    },
  };
  const references = [{ ...inspiration[0], trait: "the online booking button" }];
  const r = await call("/api/generate", { prompt: "A hair salon", references }, { DB, AI });
  assert.equal(r.status, 200);
  const user = sent.find((m) => m.role === "user").content;
  assert.match(user, /"userWantsToBorrow":"the online booking button"/);
  assert.doesNotMatch(user, /linear\.app/);
});
test("Feature Library picks reach the model through /api/generate; unknown ids are refused", async () => {
  const DB = {
    prepare() {
      return {
        bind(day, key, neurons) {
          return { all: async () => reservationResult(day, key, neurons, 1) };
        },
      };
    },
  };
  let sent;
  const AI = {
    run: async (_id, opts) => {
      sent = opts.messages;
      return { response: html };
    },
  };
  const ok = await call(
    "/api/generate",
    { prompt: "A hair salon", libraryFeatures: ["booking-link", "reviews-quotes"] },
    { DB, AI },
  );
  assert.equal(ok.status, 200);
  const user = sent.find((m) => m.role === "user").content;
  assert.match(user, /"pattern":"booking","variant":"link"/);
  assert.match(user, /"pattern":"reviews","variant":"quotes"/);
  sent = null;
  const bad = await call(
    "/api/generate",
    { prompt: "A hair salon", libraryFeatures: ["booking-embed"] },
    { DB, AI },
  );
  assert.equal(bad.status, 400);
  assert.equal(sent, null);
});
test("/api/references: a blocked site is read with the browser only when switched on", async () => {
  const answer = (url) =>
    Response.json({
      Status: 0,
      Answer:
        new URL(url).searchParams.get("type") === "A" ? [{ type: 1, data: "93.184.216.34" }] : [],
    });
  const stubFetch = async (url) =>
    url.startsWith("https://cloudflare-dns.com/") || url.startsWith("https://dns.google/")
      ? answer(url)
      : url.endsWith("/robots.txt")
        ? new Response("", { status: 404 })
        : new Response("", { status: 403, headers: { "Content-Type": "text/html" } });
  const rendered =
    '<html><body><header><nav></nav></header><section class="hero"><h1>Hi</h1><img src="/a.jpg"></section>' +
    '<section id="menu"><h2>Menu</h2><ul><li>Toast $8</li><li>Eggs $12</li><li>Tea $3</li><li>Pie $5</li></ul></section></body></html>';
  let renders = 0;
  const BROWSER = { quickAction: async () => (renders++, rendered) };
  const reserving = () => {
    const db = capturingDb();
    const prepare = db.prepare;
    db.prepare = (sql) =>
      sql.includes("!browser") || sql.includes("generation_quota(day,count) VALUES")
        ? { bind: () => ({ all: async () => ({ success: true, results: [{ count: 1 }] }) }) }
        : prepare(sql);
    return db;
  };
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = stubFetch;
    const off = await worker.fetch(
      studioRequest("/api/references", { url: "https://design.example.com", authorized: true }),
      { PILOT_TOKEN: secret, DB: reserving(), BROWSER, BROWSER_REFERENCES: "off" },
    );
    assert.equal(off.status, 422);
    assert.equal((await off.json()).code, "access_blocked");
    assert.equal(renders, 0);
    const on = await worker.fetch(
      studioRequest("/api/references", { url: "https://design.example.com", authorized: true }),
      { PILOT_TOKEN: secret, DB: reserving(), BROWSER, BROWSER_REFERENCES: "on" },
    );
    assert.equal(on.status, 200);
    const data = await on.json();
    assert.equal(renders, 1);
    assert.equal(data.readBy, "browser");
    assert.equal(data.projectionStatus, "unavailable");
    assert.ok(data.evidence.observations.features.some((f) => f.pattern === "menu"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});
