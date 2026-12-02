import test from "node:test";
import assert from "node:assert/strict";
import {
  BROWSER_CHECK_TIMEOUT_MS,
  BROWSER_DAILY_CAP_SECONDS,
  BROWSER_ESTIMATED_SECONDS_PER_CHECK,
  fetchRenderedHtml,
} from "../src/browser-reference.mjs";
import { inspectInspirationLink } from "../src/references.mjs";
import { readBrowserBudget, recordReferenceMetric } from "../src/ops.mjs";
import worker from "../src/worker.mjs";

const SESSION = "12345678-1234-4123-8123-123456789abc";
const SECRET = "s".repeat(40);

// Fake Puppeteer browser: no real browser, no network.
function fakeBrowser({
  html = "<html><main>OK</main></html>",
  finalUrl = "https://design.example.com/",
  gotoError = null,
  settleError = null,
} = {}) {
  const state = { closed: false, gotoCalls: 0 };
  const page = {
    async setUserAgent() {},
    async goto() {
      state.gotoCalls += 1;
      if (gotoError) throw gotoError;
    },
    async waitForNetworkIdle() {
      if (settleError) throw settleError;
    },
    async content() {
      return html;
    },
    url() {
      return finalUrl;
    },
  };
  const browser = {
    page,
    async newPage() {
      return page;
    },
    async close() {
      state.closed = true;
    },
  };
  return { browser, state, launch: async () => browser };
}

test("browser fetch returns rendered HTML, final URL and measured seconds, then closes", async () => {
  const { state, launch } = fakeBrowser();
  const result = await fetchRenderedHtml("https://design.example.com", launch);
  assert.equal(result.html, "<html><main>OK</main></html>");
  assert.equal(result.finalUrl, "https://design.example.com/");
  assert.equal(typeof result.browserSeconds, "number");
  assert.ok(result.browserSeconds >= 1);
  assert.ok(result.browserSeconds <= Math.ceil(BROWSER_CHECK_TIMEOUT_MS / 1000));
  assert.equal(state.closed, true);
});

test("browser fetch closes the browser when navigation fails", async () => {
  const { state, launch } = fakeBrowser({ gotoError: new Error("navigation failed") });
  await assert.rejects(fetchRenderedHtml("https://design.example.com", launch));
  assert.equal(state.closed, true);
});

test("browser fetch rejects a redirect to a non-public host and still closes", async () => {
  const { state, launch } = fakeBrowser({ finalUrl: "https://example.local/" });
  await assert.rejects(fetchRenderedHtml("https://design.example.com", launch), (e) => {
    assert.equal(e.code, "unsafe_redirect");
    return true;
  });
  assert.equal(state.closed, true);
});

test("browser fetch still captures the page when the settle wait times out", async () => {
  const { state, launch } = fakeBrowser({ settleError: new Error("settle timeout") });
  const result = await fetchRenderedHtml("https://design.example.com", launch);
  assert.equal(result.html, "<html><main>OK</main></html>");
  assert.equal(state.closed, true);
});

test("browser fetch is bounded by the per-check timeout", async () => {
  const started = Date.now();
  await assert.rejects(
    fetchRenderedHtml("https://design.example.com", () => new Promise(() => {}), {
      checkTimeoutMs: 50,
    }),
    /timed out/,
  );
  assert.ok(Date.now() - started < 5000);
});

test("daily budget allows a check while headroom remains and stops at the cap", async () => {
  const budgetDb = (used) => ({
    prepare() {
      return {
        bind() {
          return { first: async () => ({ used }) };
        },
      };
    },
  });
  const allowed = await readBrowserBudget(budgetDb(BROWSER_DAILY_CAP_SECONDS - 20));
  assert.equal(allowed.available, true);
  assert.equal(allowed.usedSeconds, BROWSER_DAILY_CAP_SECONDS - 20);
  assert.equal(allowed.remainingSeconds, 20);
  // Fewer than one estimated check (10 s) remains: hard stop.
  const exhausted = await readBrowserBudget(
    budgetDb(BROWSER_DAILY_CAP_SECONDS - BROWSER_ESTIMATED_SECONDS_PER_CHECK + 1),
  );
  assert.equal(exhausted.available, false);
  assert.equal(exhausted.reason, "budget-exhausted");
  assert.equal(exhausted.remainingSeconds, BROWSER_ESTIMATED_SECONDS_PER_CHECK - 1);
});

test("daily budget fails closed when the recorded-seconds column is missing", async () => {
  const db = {
    prepare() {
      throw new Error("no such column: browser_seconds");
    },
  };
  const budget = await readBrowserBudget(db);
  assert.equal(budget.available, false);
  assert.equal(budget.reason, "budget-unknown");
  assert.equal(budget.usedSeconds, null);
});

// Mocked DNS + page responses, following the reference-reliability tests.
const answer = (url) =>
  Response.json({
    Status: 0,
    Answer:
      new URL(url).searchParams.get("type") === "A" ? [{ type: 1, data: "93.184.216.34" }] : [],
  });
const cf = (url) => url.startsWith("https://cloudflare-dns.com/");
const google = (url) => url.startsWith("https://dns.google/");
const pageResponse = (status) =>
  new Response(status === 200 ? "<html><main>OK</main></html>" : "blocked", {
    status,
    headers: { "Content-Type": "text/html" },
  });
const siteFetcher = (status) => async (url) =>
  cf(url) || google(url) ? answer(url) : pageResponse(status);
const openBudget = { available: true, remainingSeconds: 290, reason: null };

test("bot-blocked Worker fetch falls back to the browser and reports the cost", async () => {
  const calls = [];
  const seen = [];
  const provider = {
    checkBudget: async () => openBudget,
    fetchPage: async (url) => {
      calls.push(url);
      return {
        html: "<html><main>OK</main></html>",
        finalUrl: "https://design.example.com/",
        browserSeconds: 7,
      };
    },
  };
  const evidence = await inspectInspirationLink(
    "https://design.example.com",
    siteFetcher(403),
    (event) => seen.push(event),
    undefined,
    undefined,
    provider,
  );
  assert.equal(evidence.kind, "website");
  assert.deepEqual(calls, ["https://design.example.com/"]);
  assert.equal(
    seen.some((e) => e.browserUsed === true),
    true,
  );
  assert.equal(seen.find((e) => e.browserSeconds)?.browserSeconds, 7);
  assert.equal(
    seen.some((e) => e.fetchMethod === "browser"),
    true,
  );
});

test("rate-limited Worker fetch is also eligible for the browser fallback", async () => {
  const provider = {
    checkBudget: async () => openBudget,
    fetchPage: async () => ({
      html: "<html><main>OK</main></html>",
      finalUrl: "https://design.example.com/",
      browserSeconds: 6,
    }),
  };
  const evidence = await inspectInspirationLink(
    "https://design.example.com",
    siteFetcher(429),
    () => {},
    undefined,
    undefined,
    provider,
  );
  assert.equal(evidence.kind, "website");
});

test("exhausted budget keeps the original block error and never launches a browser", async () => {
  let launched = 0;
  const provider = {
    checkBudget: async () => ({
      available: false,
      remainingSeconds: 4,
      reason: "budget-exhausted",
    }),
    fetchPage: async () => {
      launched += 1;
      throw new Error("must not launch");
    },
  };
  await assert.rejects(
    inspectInspirationLink(
      "https://design.example.com",
      siteFetcher(403),
      () => {},
      undefined,
      undefined,
      provider,
    ),
    (e) => {
      assert.equal(e.code, "access_blocked");
      assert.equal(e.browserFallback, "budget-exhausted");
      return true;
    },
  );
  assert.equal(launched, 0);
});

test("unknown budget fails closed instead of launching without a spend record", async () => {
  const provider = {
    checkBudget: async () => ({ available: false, remainingSeconds: 0, reason: "budget-unknown" }),
    fetchPage: async () => {
      throw new Error("must not launch");
    },
  };
  await assert.rejects(
    inspectInspirationLink(
      "https://design.example.com",
      siteFetcher(403),
      () => {},
      undefined,
      undefined,
      provider,
    ),
    (e) => {
      assert.equal(e.code, "access_blocked");
      assert.equal(e.browserFallback, "budget-unknown");
      return true;
    },
  );
});

test("browser failure rethrows the original block error, annotated", async () => {
  const provider = {
    checkBudget: async () => openBudget,
    fetchPage: async () => {
      throw new Error("Browser time limit exceeded for today");
    },
  };
  await assert.rejects(
    inspectInspirationLink(
      "https://design.example.com",
      siteFetcher(403),
      () => {},
      undefined,
      undefined,
      provider,
    ),
    (e) => {
      assert.equal(e.code, "access_blocked");
      assert.equal(e.browserFallback, "browser-failed");
      return true;
    },
  );
});

test("non-block failures never reach the browser", async () => {
  let launched = 0;
  const provider = {
    checkBudget: async () => openBudget,
    fetchPage: async () => {
      launched += 1;
      throw new Error("must not launch");
    },
  };
  await assert.rejects(
    inspectInspirationLink(
      "https://design.example.com",
      siteFetcher(404),
      () => {},
      undefined,
      undefined,
      provider,
    ),
    (e) => {
      assert.equal(e.code, "page_not_found");
      assert.equal(e.browserFallback, undefined);
      return true;
    },
  );
  assert.equal(launched, 0);
});

test("without a browser provider a blocked site fails exactly as before", async () => {
  await assert.rejects(
    inspectInspirationLink("https://design.example.com", siteFetcher(403), () => {}),
    (e) => {
      assert.equal(e.code, "access_blocked");
      assert.equal(e.browserFallback, undefined);
      return true;
    },
  );
});

test("reference metric records browser seconds and the browser stage", async () => {
  let bound;
  const db = {
    prepare(sql) {
      return {
        bind(...args) {
          bound = { sql, args };
          return { run: async () => ({ success: true }) };
        },
      };
    },
  };
  assert.equal(
    await recordReferenceMetric(db, {
      operation: "references",
      session: SESSION,
      status: 200,
      duration: 9000,
      browserUsed: true,
      browserSeconds: 7,
    }),
    true,
  );
  assert.ok(bound.sql.includes("browser_seconds"));
  assert.equal(bound.args[9], "browser");
  assert.equal(bound.args[11], 7);
});

test("reference metric steps down one tier when the browser-seconds column is missing", async () => {
  const statements = [];
  const db = {
    prepare(sql) {
      return {
        bind(...args) {
          statements.push({ sql, args });
          return {
            run: async () => {
              if (sql.includes("browser_seconds"))
                throw new Error("no column named browser_seconds");
              return { success: true };
            },
          };
        },
      };
    },
  };
  assert.equal(
    await recordReferenceMetric(db, {
      operation: "references",
      session: SESSION,
      status: 200,
      duration: 9000,
      browserUsed: true,
      browserSeconds: 7,
    }),
    true,
  );
  assert.equal(statements.length, 2);
  assert.ok(!statements[1].sql.includes("browser_seconds"));
  assert.ok(statements[1].sql.includes("host_hash"));
  assert.equal(statements[1].args[9], "browser");
});

test("reference metric steps down to legacy columns when both telemetry migrations are missing", async () => {
  const statements = [];
  const db = {
    prepare(sql) {
      return {
        bind(...args) {
          statements.push({ sql, args });
          return {
            run: async () => {
              if (sql.includes("host_hash")) throw new Error("no such column: host_hash");
              return { success: true };
            },
          };
        },
      };
    },
  };
  assert.equal(
    await recordReferenceMetric(db, {
      operation: "references",
      session: SESSION,
      status: 503,
      duration: 12,
      code: "dns_unavailable",
    }),
    true,
  );
  assert.equal(statements.length, 3);
  assert.ok(!statements[2].sql.includes("host_hash"));
  assert.equal(statements[2].args[1], "dns_unavailable");
});

function capturingDb() {
  const statements = [];
  return {
    statements,
    prepare(sql) {
      return {
        bind(...args) {
          statements.push({ sql, args });
          return {
            run: async () => ({ success: true }),
            first: async () => ({ count: 1 }),
            all: async () => ({ results: [] }),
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
      Authorization: "Bearer " + SECRET,
      "X-Liveward-Session": SESSION,
    },
    body: JSON.stringify(body),
  });
}
async function withFetch(stub, run) {
  const original = globalThis.fetch;
  globalThis.fetch = stub;
  try {
    return await run();
  } finally {
    globalThis.fetch = original;
  }
}

test("reference API with a browser binding reports a failed browser retry, not a crash", async () => {
  const db = capturingDb();
  const res = await withFetch(siteFetcher(403), () =>
    worker.fetch(
      studioRequest("/api/references", { url: "https://design.example.com", authorized: true }),
      { PILOT_TOKEN: SECRET, DB: db, BROWSER: {} },
    ),
  );
  assert.equal(res.status, 422);
  const data = await res.json();
  assert.equal(data.code, "access_blocked");
  assert.equal(data.browserFallback, "browser-failed");
});

test("reference API without a browser binding keeps the plain block error", async () => {
  const db = capturingDb();
  const res = await withFetch(siteFetcher(403), () =>
    worker.fetch(
      studioRequest("/api/references", { url: "https://design.example.com", authorized: true }),
      { PILOT_TOKEN: SECRET, DB: db },
    ),
  );
  assert.equal(res.status, 422);
  const data = await res.json();
  assert.equal(data.code, "access_blocked");
  assert.equal(data.browserFallback, undefined);
});

test("reference API success with a browser binding present never launches a browser", async () => {
  const db = capturingDb();
  const res = await withFetch(siteFetcher(200), () =>
    worker.fetch(
      studioRequest("/api/references", { url: "https://design.example.com", authorized: true }),
      { PILOT_TOKEN: SECRET, DB: db, BROWSER: {} },
    ),
  );
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.evidence.kind, "website");
  assert.equal(data.fetchMethod, undefined);
});
