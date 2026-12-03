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
    { attempt: 2, provider: "google" },
    { resolved: "google" },
  ]);
  assert.equal(calls.filter(google).length, 2);
});
test("one family NOERROR with no records is accepted when the other has public addresses", async () => {
  for (const [a, aaaa] of [
    [["93.184.216.34"], []],
    [[], ["2606:4700:4700::1111"]],
  ])
    await verifyPublicDns("design.example.com", (url) => answer(url, a, aaaa));
  // Both families NOERROR with addresses also succeeds.
  await verifyPublicDns("design.example.com", (url) =>
    answer(url, ["93.184.216.34"], ["2606:4700:4700::1111"]),
  );
});
test("failed AAAA must not trigger a page fetch (and the reverse)", async () => {
  for (const failing of ["A", "AAAA"]) {
    let page = false,
      calls = 0;
    await assert.rejects(
      inspectInspirationLink("https://design.example.com", async (url) => {
        if (cf(url) || google(url)) {
          calls++;
          return new URL(url).searchParams.get("type") === failing
            ? new Response("", { status: 503 })
            : answer(url);
        }
        page = true;
        return html();
      }),
      (e) => e.code === "dns_unavailable" && e.kind === "dns_transport",
    );
    assert.equal(page, false);
    assert.equal(calls, 6);
  }
});
test("mixed NXDOMAIN retries then fails without fetching", async () => {
  for (const nx of ["A", "AAAA"]) {
    let page = false,
      calls = 0;
    await assert.rejects(
      inspectInspirationLink("https://design.example.com", async (url) => {
        if (cf(url) || google(url)) {
          calls++;
          return new URL(url).searchParams.get("type") === nx
            ? Response.json({ Status: 3 })
            : answer(url);
        }
        page = true;
        return html();
      }),
      (e) => e.code === "dns_unavailable" && e.kind === "dns_mixed_nxdomain",
    );
    assert.equal(page, false);
    assert.equal(calls, 6);
  }
});
test("malformed answers and transport failures in either family retry then fail without fetching", async () => {
  for (const failing of ["A", "AAAA"]) {
    let calls = 0;
    await assert.rejects(
      verifyPublicDns("design.example.com", async (url) => {
        calls++;
        return new URL(url).searchParams.get("type") === failing
          ? new Response("not json")
          : answer(url);
      }),
      (e) => e.code === "dns_unavailable" && e.kind === "dns_transport",
    );
    assert.equal(calls, 6);
    calls = 0;
    let page = false;
    await assert.rejects(
      inspectInspirationLink("https://design.example.com", async (url) => {
        if (cf(url) || google(url)) {
          calls++;
          if (new URL(url).searchParams.get("type") === failing) throw Error("network down");
          return answer(url);
        }
        page = true;
        return html();
      }),
      (e) => e.code === "dns_unavailable" && e.kind === "dns_transport",
    );
    assert.equal(page, false);
    assert.equal(calls, 6);
  }
});
test("bad resolver status in either family retries then fails without fetching", async () => {
  for (const failing of ["A", "AAAA"]) {
    let calls = 0;
    await assert.rejects(
      verifyPublicDns("design.example.com", async (url) => {
        calls++;
        return new URL(url).searchParams.get("type") === failing
          ? Response.json({ Status: 2 })
          : answer(url);
      }),
      (e) => e.code === "dns_unavailable" && e.kind === "dns_bad_status",
    );
    assert.equal(calls, 6);
  }
});
test("unsafe address in either family terminates immediately without retry", async () => {
  for (const [type, bad] of [
    ["A", ["10.1.2.3"]],
    ["AAAA", ["fc00::1"]],
  ]) {
    let calls = 0;
    await assert.rejects(
      verifyPublicDns("design.example.com", async (url) => {
        calls++;
        if (new URL(url).searchParams.get("type") === type)
          return answer(url, type === "A" ? bad : [], type === "AAAA" ? bad : []);
        return new Response("", { status: 503 });
      }),
      (e) => e.code === "unsafe_dns",
    );
    assert.equal(calls, 2);
  }
});
test("publicAddress rejects every IANA special-purpose range in 2000::/3 (CIDR, compressed forms)", () => {
  const rejected = [
    "2001::1", // Teredo /32
    "2001:0::1",
    "2001:0000::1",
    "2001:0:0:0:0:0:0:1",
    "2001:2::1", // benchmarking /48
    "2001:0002::1",
    "2001:2:0::1",
    "2001:2:0:0:0:0:0:1",
    "2001:10::1", // ORCHID /28 (deprecated)
    "2001:1f::1",
    "2001:0010::1",
    "2001:db8::1", // documentation /32
    "2001:0db8::1",
    "2001:db8:0:0:0:0:0:1",
    "2001:DB8::1",
    "2001:db8::",
    "2002::1", // 6to4 /16
    "2002:5cb8:0:0:0:0:0:1",
    "3fff::1", // documentation /20
    "3fff:0f00::1",
    "3fff:0fff::1",
    // Unallocated remainder inside 2001::/23 (Globally Reachable=False
    // unless a more-specific allocation allows it).
    "2001:100::1",
    "2001:2:1::1", // just outside benchmarking /48, still inside /23
    "2001:40::1", // just outside Drone DETs /28
    "2001:1ff::1", // top of 2001::/23
    "2001:4:113::1", // just outside AS112-v6 /48
  ];
  for (const address of rejected) assert.equal(publicAddress(address), false, address);
  const accepted = [
    "2001:4860:4860::8888", // Google 2001:4860::/32
    "2001:4860::1",
    "2606:4700:4700::1111",
    "2a00:1450:4001::1",
    // Registry entries inside 2000::/3 marked Globally Reachable=True.
    "2001:20::1", // ORCHIDv2 2001:20::/28
    "2001:2f::1", // top of ORCHIDv2 /28
    "2001:3::1", // AMT 2001:3::/32
    "2001:4:112::1", // AS112-v6 2001:4:112::/48
    "2001:4:112:ffff::1", // inside AS112-v6 /48
    "2001:30::1", // Drone Remote ID DETs 2001:30::/28
    "2001:3f::1", // top of Drone DETs /28
    "2001:1::1", // Port Control Protocol anycast
    "2001:1::2", // Traversal Using Relays around NAT anycast
    "2001:1::3", // DNS-SD Service Registration Protocol anycast
    "2620:4f:8000::1", // Direct Delegation AS112 Service
    // Just outside the rejected ranges.
    "3fff:f000::1",
    "2003::1",
    "2001:200::1", // just outside 2001::/23
  ];
  for (const address of accepted) assert.equal(publicAddress(address), true, address);
  // Non-global ranges never pass, including mapped and embedded forms.
  for (const address of [
    "fc00::1",
    "fd00::1",
    "fe80::1",
    "::1",
    "::",
    "::ffff:93.184.216.34",
    "64:ff9b::93.184.216.34",
    "100::1",
    "5f00::1",
  ])
    assert.equal(publicAddress(address), false, address);
  // Malformed input is never public.
  for (const address of [
    "",
    "2001:db8:::1",
    "2001:db8::1::1",
    "2001:db8::g1",
    "2001:db8:1:2:3:4:5:6:7",
    "12345::1",
    "2001:db8::1.2.3",
    "2001:db8::1%eth0",
    "example.com",
    "2001:db8::1/64",
  ])
    assert.equal(publicAddress(address), false, address);
});
test("publicAddress applies longest-prefix classification inside 2001::/23", () => {
  // The 2001::/23 parent is Globally Reachable=False unless a
  // more-specific allocation allows it (IANA footnote [1]). A
  // more-specific Globally Reachable=True allocation wins over the
  // parent denial; the unallocated remainder does not.
  for (const address of [
    "2001:100::1", // unallocated remainder
    "2001:2:1::1", // remainder just outside benchmarking /48
    "2001:40::1", // remainder just outside Drone DETs /28
    "2001:1ff::1", // top of 2001::/23
    "2001:4:113::1", // remainder just outside AS112-v6 /48
    "2001::1", // Teredo /32 still denied, not treated as an allocation
  ])
    assert.equal(publicAddress(address), false, address);
  for (const address of [
    "2001:20::1", // ORCHIDv2 2001:20::/28
    "2001:2f::1", // top of ORCHIDv2 /28
    "2001:3::1", // AMT 2001:3::/32
    "2001:4:112::1", // AS112-v6 2001:4:112::/48
    "2001:30::1", // Drone DETs 2001:30::/28
    "2001:1::1", // PCP anycast /128
    "2001:1::2", // TURN anycast /128
    "2001:1::3", // DNS-SD anycast /128
    "2001:200::1", // just outside 2001::/23
    "2001:4860::1", // ordinary provider space (Google)
  ])
    assert.equal(publicAddress(address), true, address);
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
test("reference errors distinguish blocked pages, rate limits and missing pages", async () => {
  for (const [status, code] of [
    [403, "access_blocked"],
    [429, "rate_limited"],
    [404, "page_not_found"],
  ])
    await assert.rejects(
      inspectInspirationLink("https://design.example.com", async (url) =>
        cf(url) ? answer(url) : new Response("", { status }),
      ),
      (e) => e.code === code && (code !== "rate_limited" || e.status === 429),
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
  // Extended 0005 columns: day, outcome, duration, attempts and fallback
  // flags first, then stage and DNS kind only — no host hash, session or
  // timestamp identifiers are stored. The URL never is.
  assert.deepEqual(bound.slice(1, 6), ["unsafe_dns", 1500, 2, 1, 0]);
  assert.equal(bound[6], "dns");
  assert.equal(bound[7], null);
  assert.doesNotMatch(JSON.stringify(bound), /private\.example/);
  await recordReferenceMetric(db, { ...event, code: "raw private hostname" });
  assert.equal(bound[1], "other_failure");
  assert.equal(await recordReferenceMetric({}, event), false);
});
test("reference metric falls back to legacy columns when migration 0005 is unapplied", async () => {
  const statements = [];
  const db = {
    prepare(sql) {
      return {
        bind(...args) {
          statements.push({ sql, args });
          if (sql.includes("stage"))
            throw Error("table reference_metrics has no column named stage");
          return { run: async () => ({ success: true }) };
        },
      };
    },
  };
  const event = {
    operation: "references",
    session: "12345678-1234-4123-8123-123456789abc",
    status: 200,
    duration: 100,
    code: "success",
  };
  assert.equal(await recordReferenceMetric(db, event), true);
  assert.equal(statements.length, 2);
  assert.equal(statements[1].args[1], "success");
  assert.equal(statements[1].args.length, 6);
});
test("reference metric does not retry the legacy insert for other write failures", async () => {
  const statements = [];
  const db = {
    prepare() {
      return {
        bind(...args) {
          statements.push(args);
          throw Error("D1 is unavailable");
        },
      };
    },
  };
  assert.equal(
    await recordReferenceMetric(db, {
      operation: "references",
      session: "12345678-1234-4123-8123-123456789abc",
      status: 200,
      duration: 100,
    }),
    false,
  );
  assert.equal(statements.length, 1);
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
