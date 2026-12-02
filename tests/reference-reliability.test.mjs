import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { inspectInspirationLink, publicAddress, verifyPublicDns } from "../src/references.mjs";
import { hostHashForUrl, recordReferenceMetric, referenceStage } from "../src/ops.mjs";
import worker from "../src/worker.mjs";

const answer = (url, ip4 = ["93.184.216.34"], ip6 = []) =>
  Response.json({
    Status: 0,
    Answer:
      new URL(url).searchParams.get("type") === "A"
        ? ip4.map((data) => ({ type: 1, data }))
        : ip6.map((data) => ({ type: 28, data })),
  });
const cf = (url) => url.startsWith("https://cloudflare-dns.com/");
const google = (url) => url.startsWith("https://dns.google/");
const page = () =>
  new Response("<html><main>OK</main></html>", { headers: { "Content-Type": "text/html" } });

test("publicAddress accepts real provider IPv6 and rejects only special ranges", () => {
  // Google-hosted space must resolve; the old code rejected all of 2001::/16.
  for (const address of ["2001:4860:4860::8888", "2606:4700:4700::1111", "2a00:1450:4001::1"])
    assert.equal(publicAddress(address), true, address);
  // IANA special-purpose ranges (RFC 9637 / RFC 3849).
  const rejected = [
    "2001:db8::1", // documentation /32
    "2001:0db8::1",
    "2001::1", // Teredo /32
    "2001:0::1",
    "2001:2::1", // benchmarking /48
    "2001:0002::1",
    "2001:10::1", // ORCHID /28
    "2001:1f::1",
    "2002::1", // 6to4 /16
    "3fff::1", // documentation /20
    "3fff:0f00::1",
  ];
  for (const address of rejected) assert.equal(publicAddress(address), false, address);
  // Addresses just outside those ranges stay usable.
  for (const address of ["2001:20::1", "2001:2:1::1", "2001:100::1", "3fff:f000::1"])
    assert.equal(publicAddress(address), true, address);
  // Existing private, loopback and mapped ranges still fail closed.
  for (const address of [
    "10.0.0.1",
    "192.168.1.1",
    "127.0.0.1",
    "172.16.0.1",
    "169.254.1.1",
    "fc00::1",
    "fe80::1",
    "::1",
    "::ffff:93.184.216.34",
  ])
    assert.equal(publicAddress(address), false, address);
});

test("DNS failure kinds distinguish transport, bad status and mixed NXDOMAIN", async () => {
  // Transport failure: the DoH endpoint itself fails.
  await assert.rejects(
    verifyPublicDns("design.example.com", async () => {
      throw Error("network down");
    }),
    (e) => e.code === "dns_unavailable" && e.kind === "dns_transport",
  );
  // Bad resolver status: SERVFAIL in an otherwise valid DoH response.
  await assert.rejects(
    verifyPublicDns("design.example.com", async () => Response.json({ Status: 2 })),
    (e) => e.code === "dns_unavailable" && e.kind === "dns_bad_status",
  );
  // Mixed NXDOMAIN: one family NXDOMAIN, the other NOERROR with no records.
  // Neither family resolves, so the lookup still fails, but the kind says why.
  await assert.rejects(
    verifyPublicDns("design.example.com", (url) =>
      new URL(url).searchParams.get("type") === "A"
        ? Response.json({ Status: 3 })
        : answer(url, [], []),
    ),
    (e) => e.code === "dns_unavailable" && e.kind === "dns_mixed_nxdomain",
  );
});

test("unparseable CNAME alias is a retryable DNS failure, not an unsafe verdict", async () => {
  // An alias with characters that cannot form a hostname is malformed data.
  await assert.rejects(
    verifyPublicDns("design.example.com", async () =>
      Response.json({ Status: 0, Answer: [{ type: 5, data: "bad_alias!." }] }),
    ),
    (e) => e.code === "dns_unavailable" && e.kind === "dns_transport",
  );
  // An alias that is a private address or a restricted name stays unsafe.
  for (const alias of ["127.0.0.1.", "internal.local."])
    await assert.rejects(
      verifyPublicDns("design.example.com", async () =>
        Response.json({ Status: 0, Answer: [{ type: 5, data: alias }] }),
      ),
      (e) => e.code === "unsafe_dns",
    );
});

test("rate-limited sites report a transient error telling the user to retry later", async () => {
  await assert.rejects(
    inspectInspirationLink("https://design.example.com", async (url) =>
      cf(url) ? answer(url) : new Response("", { status: 429 }),
    ),
    (e) => {
      assert.equal(e.code, "rate_limited");
      assert.equal(e.status, 429);
      assert.match(e.message, /later/i);
      return true;
    },
  );
});

test("hostname hash is stable, URL-free and null for unparseable input", async () => {
  const hash = await hostHashForUrl("https://design.example.com/some/page?x=1");
  assert.equal(hash, createHash("sha256").update("design.example.com").digest("hex"));
  assert.equal(await hostHashForUrl("https://DESIGN.example.com/"), hash);
  assert.notEqual(await hostHashForUrl("https://other.example.com/"), hash);
  assert.doesNotMatch(hash, /design|example/);
  assert.equal(await hostHashForUrl("not a url"), null);
});

test("reference stage is derived from the outcome code", () => {
  assert.equal(referenceStage("dns_unavailable", false), "dns");
  assert.equal(referenceStage("unsafe_dns", false), "dns");
  assert.equal(referenceStage("invalid_reference", false), "validation");
  assert.equal(referenceStage("page_too_large", false), "analysis");
  assert.equal(referenceStage("access_blocked", false), "fetch");
  assert.equal(referenceStage("rate_limited", false), "fetch");
  assert.equal(referenceStage("access_blocked", true), "success");
});

test("projection success and failure are both reported to the caller", async () => {
  const fetcher = async (url) => (cf(url) || google(url) ? answer(url) : page());
  class FakeRewriter {
    on() {
      return this;
    }
    transform(response) {
      return response;
    }
  }
  const restore = globalThis.HTMLRewriter;
  try {
    globalThis.HTMLRewriter = FakeRewriter;
    let projected = null,
      failed = null;
    const evidence = await inspectInspirationLink(
      "https://design.example.com",
      fetcher,
      () => {},
      (snapshot) => {
        projected = snapshot;
      },
      (reason) => {
        failed = reason;
      },
    );
    assert.equal(evidence.kind, "website");
    assert.equal(typeof projected, "string");
    assert.equal(failed, null);
    class BrokenRewriter {
      on() {
        return this;
      }
      transform() {
        throw Error("rewriter failed");
      }
    }
    globalThis.HTMLRewriter = BrokenRewriter;
    projected = null;
    failed = null;
    await inspectInspirationLink(
      "https://design.example.com",
      fetcher,
      () => {},
      (snapshot) => {
        projected = snapshot;
      },
      (reason) => {
        failed = reason;
      },
    );
    assert.equal(projected, null);
    assert.equal(failed, "projection-unavailable");
  } finally {
    if (restore === undefined) delete globalThis.HTMLRewriter;
    else globalThis.HTMLRewriter = restore;
  }
});

const SESSION = "12345678-1234-4123-8123-123456789abc";
const SECRET = "s".repeat(40);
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

test("reference API records host hash and stage, and reports projection status", async () => {
  const db = capturingDb();
  const res = await withFetch(
    async (url) => (cf(url) || google(url) ? answer(url) : page()),
    () =>
      worker.fetch(
        studioRequest("/api/references", { url: "https://design.example.com", authorized: true }),
        {
          PILOT_TOKEN: SECRET,
          DB: db,
        },
      ),
  );
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.evidence.kind, "website");
  // No HTMLRewriter in the unit runtime, so the projection is unavailable
  // and the Studio is told so instead of silently showing source signals.
  assert.equal(data.projectionStatus, "unavailable");
  assert.equal(data.projection, undefined);
  const metric = db.statements.find((s) => s.sql.includes("INTO reference_metrics"));
  assert.ok(metric);
  const hostHash = createHash("sha256").update("design.example.com").digest("hex");
  assert.equal(metric.args[6], hostHash);
  assert.equal(metric.args[8], SESSION);
  assert.equal(metric.args[9], "success");
  assert.doesNotMatch(JSON.stringify(metric.args), /design\.example/);
});

test("failed reference API records the DNS failure kind in telemetry", async () => {
  const db = capturingDb();
  const res = await withFetch(
    async (url) => {
      if (cf(url) || google(url)) return new Response("", { status: 503 });
      return page();
    },
    () =>
      worker.fetch(
        studioRequest("/api/references", { url: "https://design.example.com", authorized: true }),
        {
          PILOT_TOKEN: SECRET,
          DB: db,
        },
      ),
  );
  assert.equal(res.status, 503);
  assert.equal((await res.json()).code, "dns_unavailable");
  const metric = db.statements.find((s) => s.sql.includes("INTO reference_metrics"));
  assert.ok(metric);
  assert.equal(metric.args[1], "dns_unavailable");
  assert.equal(metric.args[9], "dns");
  assert.equal(metric.args[10], "dns_transport");
});

const completeHtml = "<!doctype html><html><body><h1>Hello</h1></body></html>";
test("quality rows are recorded for successful and failed generations", async () => {
  const good = capturingDb();
  const AI = { run: async () => ({ response: completeHtml }) };
  const ok = await worker.fetch(
    studioRequest("/api/generate", { prompt: "Portfolio", references: [] }),
    { PILOT_TOKEN: SECRET, DB: good, AI },
  );
  assert.equal(ok.status, 200);
  const okQuality = good.statements.filter((s) => s.sql.includes("INTO quality_metrics"));
  assert.equal(okQuality.length, 1);
  assert.equal(okQuality[0].args[2], 1); // success
  const bad = capturingDb();
  const truncating = {
    run: async () => ({
      choices: [{ finish_reason: "length", message: { content: "<html>" } }],
    }),
  };
  const failed = await worker.fetch(
    studioRequest("/api/generate", { prompt: "Portfolio", references: [] }),
    { PILOT_TOKEN: SECRET, DB: bad, AI: truncating },
  );
  assert.equal(failed.status, 502);
  const badQuality = bad.statements.filter((s) => s.sql.includes("INTO quality_metrics"));
  assert.equal(badQuality.length, 1);
  assert.equal(badQuality[0].args[2], 0); // failed attempt still represented
  assert.deepEqual(badQuality[0].args.slice(3, 8), [0, 0, 0, 0, 0]);
});

test("recordReferenceMetric validates host hash and DNS kind before storing", async () => {
  let bound;
  const db = {
    prepare() {
      return {
        bind(...args) {
          bound = args;
          return { run: async () => ({ success: true }) };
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
      hostHash: "https://design.example.com",
      dnsKind: "dns_servfail",
    }),
    true,
  );
  assert.equal(bound[6], null);
  assert.equal(bound[10], null);
});
