import test from "node:test";
import assert from "node:assert/strict";
import { verifyPublicDns, inspectInspirationLink, publicAddress } from "../src/references.mjs";
import { recordReferenceMetric, readOps } from "../src/ops.mjs";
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
const html = () =>
  new Response("<html><main>OK</main></html>", { headers: { "content-type": "text/html" } });
test("Cloudflare transient failure falls back to Google and analyzes site", async () => {
  const events = [],
    calls = [];
  const result = await inspectInspirationLink(
    "https://design.example.com",
    async (url) => {
      calls.push(url);
      if (cf(url)) return new Response("", { status: 503 });
      if (google(url)) return answer(url);
      return html();
    },
    (e) => events.push(e),
  );
  assert.equal(result.kind, "website");
  assert.deepEqual(events, [
    { attempt: 1, provider: "cloudflare" },
    { attempt: 1, provider: "google" },
    { resolved: "google" },
  ]);
  assert.equal(calls.filter(google).length, 2);
});
test("both valid families are required but empty A or AAAA is allowed", async () => {
  for (const [a, aaaa] of [
    [["93.184.216.34"], []],
    [[], ["2606:4700:4700::1111"]],
  ])
    await verifyPublicDns("design.example.com", (url) => answer(url, a, aaaa));
  let page = false;
  await assert.rejects(
    inspectInspirationLink("https://design.example.com", async (url) => {
      if (cf(url) || google(url))
        return new URL(url).searchParams.get("type") === "AAAA"
          ? new Response("", { status: 503 })
          : answer(url);
      page = true;
      return html();
    }),
    (e) => e.code === "dns_unavailable",
  );
  assert.equal(page, false);
});
test("observed private address prevents fallback even when other family fails", async () => {
  let fallback = false;
  await assert.rejects(
    verifyPublicDns("design.example.com", async (url) => {
      if (google(url)) {
        fallback = true;
        return answer(url);
      }
      return new URL(url).searchParams.get("type") === "A"
        ? answer(url, ["10.1.2.3"])
        : new Response("", { status: 503 });
    }),
    (e) => e.code === "unsafe_dns",
  );
  assert.equal(fallback, false);
});
test("fallback private IPv6 and CNAME to restricted name fail closed", async () => {
  await assert.rejects(
    verifyPublicDns("design.example.com", (url) =>
      cf(url) ? new Response("", { status: 503 }) : answer(url, [], ["fc00::1"]),
    ),
    (e) => e.code === "unsafe_dns",
  );
  await assert.rejects(
    verifyPublicDns("design.example.com", async () =>
      Response.json({ Status: 0, Answer: [{ type: 5, data: "internal.local." }] }),
    ),
    (e) => e.code === "unsafe_dns",
  );
  assert.equal(publicAddress("192.0.0.99"), false);
});
test("bounded retry after both providers fail; no extra calls on success", async () => {
  let calls = 0;
  await verifyPublicDns("design.example.com", async (url) => {
    calls++;
    return calls <= 4 ? new Response("bad", { status: 503 }) : answer(url);
  });
  assert.equal(calls, 6);
  calls = 0;
  await assert.rejects(
    verifyPublicDns("design.example.com", async () => {
      calls++;
      return new Response("not json");
    }),
    (e) => e.code === "dns_unavailable",
  );
  assert.equal(calls, 6);
});
test("NXDOMAIN and no-address responses have distinct terminal errors", async () => {
  let calls = 0;
  await assert.rejects(
    verifyPublicDns("design.example.com", async () => {
      calls++;
      return Response.json({ Status: 3 });
    }),
    (e) => e.code === "dns_not_found",
  );
  assert.equal(calls, 2);
  await assert.rejects(
    verifyPublicDns("design.example.com", (url) => answer(url, [], [])),
    (e) => e.code === "dns_no_address",
  );
});
test("redirect destination is revalidated using fallback and unsafe redirect cannot fetch", async () => {
  const calls = [];
  await assert.rejects(
    inspectInspirationLink("https://design.example.com", async (url) => {
      calls.push(url);
      if (cf(url) || google(url)) {
        if (new URL(url).searchParams.get("name") === "other.example.com")
          return answer(url, ["127.0.0.1"]);
        return answer(url);
      }
      return new Response(null, {
        status: 302,
        headers: { location: "https://other.example.com/" },
      });
    }),
    (e) => e.code === "unsafe_dns",
  );
  assert.ok(!calls.includes("https://other.example.com/"));
});
test("reference errors distinguish blocked pages and missing pages", async () => {
  for (const [status, code] of [
    [403, "access_blocked"],
    [404, "page_not_found"],
  ])
    await assert.rejects(
      inspectInspirationLink("https://design.example.com", async (url) =>
        cf(url) ? answer(url) : new Response("", { status }),
      ),
      (e) => e.code === code,
    );
});
test("reference metric stores only allowlisted outcomes and numeric counts", async () => {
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
  const event = {
    operation: "references",
    session: "12345678-1234-4123-8123-123456789abc",
    status: 422,
    duration: 1500,
    code: "unsafe_dns",
    dnsAttempts: 2,
    fallbackUsed: true,
    url: "https://private.example.com",
  };
  assert.equal(await recordReferenceMetric(db, event), true);
  assert.deepEqual(bound.slice(1), ["unsafe_dns", 1500, 2, 1, 0]);
  assert.doesNotMatch(JSON.stringify(bound), /private\.example|12345678/);
  await recordReferenceMetric(db, { ...event, code: "raw private hostname" });
  assert.equal(bound[1], "other_failure");
  assert.equal(await recordReferenceMetric({}, event), false);
});
test("dashboard exposes separate reference outcomes while preserving quota aggregates", async () => {
  const db = {
    prepare(sql) {
      if (sql.includes("operation_metrics")) throw Error("missing table");
      return {
        first: async () => ({ count: 1 }),
        bind() {
          return {
            all: async () => ({
              results: sql.includes("reference_metrics")
                ? [
                    { outcome: "success", requests: 2 },
                    { outcome: "dns_unavailable", requests: 1 },
                  ]
                : [],
            }),
          };
        },
      };
    },
  };
  const ops = await readOps(db, 7);
  assert.equal(ops.product.activeSites, 1);
  assert.equal(ops.product.referenceReliability.length, 2);
});

test("legacy Workers fetch supports manual redirects and rejects DNS resolver redirects", async () => {
  let calls = 0;
  await verifyPublicDns("design.example.com", async (url, options) => {
    assert.equal(options.redirect, "manual");
    calls++;
    if (cf(url))
      return new Response(null, {
        status: 302,
        headers: { location: "https://untrusted.example.com/" },
      });
    assert.ok(google(url));
    return answer(url);
  });
  assert.equal(calls, 4);
});
