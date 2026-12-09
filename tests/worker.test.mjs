import test from "node:test";
import assert from "node:assert/strict";
import worker, { extractHtml, validHtml, reserveGeneration } from "../src/worker.mjs";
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
  assert.equal(data.attemptsRemaining, 7);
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
  assert.equal(data.attemptsRemaining, 6);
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
test("atomic reservation on a real SQLite database respects both counters", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const sqlite = new DatabaseSync(":memory:");
  try {
    sqlite.exec("CREATE TABLE generation_quota(day TEXT PRIMARY KEY,count INTEGER NOT NULL)");
    const db = {
      prepare(sql) {
        return {
          bind(day, key, neurons) {
            return {
              all: async () => ({
                success: true,
                results: sqlite.prepare(sql).all({ 1: day, 2: key, 3: neurons }),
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
      sqlite.prepare("SELECT count FROM generation_quota WHERE day=?").get("!neurons:" + day).count,
      9600,
    );
    sqlite.exec("INSERT INTO generation_quota VALUES ('2026-12-06',1)");
    assert.equal(await reserveGeneration(db, "2026-12-06", 100), null);
  } finally {
    sqlite.close();
  }
});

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

// Reference Match Check wiring: the Glossier measurement case — the model
// substituted its own warm-beige palette and used neither distinctive
// reference color (#0600ff vivid blue, #fbd1da pale pink).
const glossierReference = [
  {
    schemaVersion: 1,
    kind: "website",
    source: "https://www.glossier.com/",
    digest: "b".repeat(64),
    observations: { colors: ["#0600ff", "#ffffff", "#fbd1da", "#000000", "#fff"] },
  },
];
const missHtml =
  "<!doctype html><html><head><style>:root{--color-bg:#FDFBF9;--color-text:#2D3436;--color-accent:#7C9082;--color-muted:#E8D5C4;--color-white:#FFFFFF;--color-black:#000000;}</style></head><body><h1>Beauty</h1></body></html>";
const fixedHtml =
  "<!doctype html><html><head><style>:root{--color-bg:#fbd1da;--color-text:#000000;--color-accent:#0600ff;--color-muted:#E8D5C4;--color-white:#FFFFFF;}body{background:var(--color-bg);color:var(--color-text);border-color:var(--color-accent);}</style></head><body><h1>Beauty</h1></body></html>";
function countingDb() {
  let n = 0;
  return {
    prepare() {
      return {
        bind(day, key, neurons) {
          return {
            all: async () => {
              n += 1;
              return reservationResult(day, key, neurons, n);
            },
          };
        },
      };
    },
  };
}

test("reference palette pass needs no repair attempt", async () => {
  let calls = 0;
  const AI = {
    run: async () => {
      calls += 1;
      return { response: fixedHtml };
    },
  };
  const r = await call(
    "/api/generate",
    { prompt: "Beauty brand", references: glossierReference },
    { DB: countingDb(), AI },
  );
  assert.equal(r.status, 200);
  const data = await r.json();
  assert.equal(data.html, fixedHtml);
  assert.equal(calls, 1);
  assert.equal(data.attemptsRemaining, 9);
  assert.equal(data.referenceMatch.checked, true);
  assert.equal(data.referenceMatch.passed, true);
  assert.equal(data.referenceMatch.evidence, "syntactic-css-only");
  assert.deepEqual(data.referenceMatch.missing, []);
  assert.equal(data.referenceMatch.repairSkipped, undefined);
});

test("reference palette miss is report-only and preserves first result and metrics", async () => {
  let calls = 0;
  let reservations = 0;
  const DB = {
    prepare() {
      return {
        bind(day, key, neurons) {
          return {
            all: async () => {
              reservations += 1;
              return reservationResult(day, key, neurons, reservations);
            },
          };
        },
      };
    },
  };
  const AI = {
    run: async () => {
      calls += 1;
      return calls === 1
        ? {
            response: missHtml,
            usage: {
              prompt_tokens: 101,
              completion_tokens: 202,
              total_tokens: 303,
              neurons: 12.5,
            },
          }
        : {
            response: fixedHtml,
            usage: {
              prompt_tokens: 999,
              completion_tokens: 999,
              total_tokens: 1998,
              neurons: 99,
            },
          };
    },
  };
  const r = await call(
    "/api/generate",
    { prompt: "Beauty brand", references: glossierReference },
    { DB, AI },
  );
  assert.equal(r.status, 200);
  const data = await r.json();
  assert.equal(calls, 1);
  assert.equal(reservations, 1);
  assert.equal(data.html, missHtml);
  assert.equal(data.attemptsRemaining, 9);
  assert.equal(data.metrics.inputTokens, 101);
  assert.equal(data.metrics.outputTokens, 202);
  assert.equal(data.metrics.totalTokens, 303);
  assert.equal(data.metrics.neurons, 12.5);
  assert.equal(data.referenceMatch.checked, true);
  assert.equal(data.referenceMatch.passed, false);
  assert.equal(data.referenceMatch.evidence, "syntactic-css-only");
  assert.equal(data.referenceMatch.repairSkipped, "disabled");
  assert.deepEqual(data.referenceMatch.missing, ["#0600ff", "#fbd1da"]);
});

test("report-only miss never attempts a second quota reservation", async () => {
  let calls = 0;
  let reservations = 0;
  const DB = {
    prepare() {
      return {
        bind(day, key, neurons) {
          return {
            all: async () => {
              reservations += 1;
              if (reservations > 1) throw Error("quota database unavailable");
              return reservationResult(day, key, neurons, 1);
            },
          };
        },
      };
    },
  };
  const AI = {
    run: async () => {
      calls += 1;
      return { response: missHtml };
    },
  };
  const r = await call(
    "/api/generate",
    { prompt: "Beauty brand", references: glossierReference },
    { DB, AI },
  );
  assert.equal(r.status, 200);
  const data = await r.json();
  assert.equal(calls, 1);
  assert.equal(reservations, 1);
  assert.equal(data.html, missHtml);
  assert.equal(data.attemptsRemaining, 9);
  assert.equal(data.referenceMatch.checked, true);
  assert.equal(data.referenceMatch.passed, false);
  assert.equal(data.referenceMatch.repairSkipped, "disabled");
  assert.deepEqual(data.referenceMatch.missing, ["#0600ff", "#fbd1da"]);
});

test("report-only miss preserves unknown first-attempt usage", async () => {
  let calls = 0;
  const AI = {
    run: async () => {
      calls += 1;
      return { response: missHtml };
    },
  };
  const r = await call(
    "/api/generate",
    { prompt: "Beauty brand", references: glossierReference },
    { DB: countingDb(), AI },
  );
  assert.equal(r.status, 200);
  const data = await r.json();
  assert.equal(calls, 1);
  assert.equal(data.html, missHtml);
  assert.equal(data.attemptsRemaining, 9);
  assert.equal(data.metrics.inputTokens, null);
  assert.equal(data.metrics.outputTokens, null);
  assert.equal(data.metrics.totalTokens, null);
  assert.equal(data.metrics.neurons, null);
  assert.equal(data.referenceMatch.repairSkipped, "disabled");
});

test("no references means no check and no repair", async () => {
  let calls = 0;
  const AI = {
    run: async () => {
      calls += 1;
      return { response: missHtml };
    },
  };
  const r = await call(
    "/api/generate",
    { prompt: "Beauty brand", references: [] },
    { DB: countingDb(), AI },
  );
  assert.equal(r.status, 200);
  const data = await r.json();
  assert.equal(calls, 1);
  assert.equal(data.html, missHtml);
  assert.equal(data.referenceMatch.checked, false);
  assert.equal(data.referenceMatch.evidence, "syntactic-css-only");
  assert.equal(data.referenceMatch.reason, "no-references");
  assert.equal(data.referenceMatch.repairSkipped, undefined);
});
