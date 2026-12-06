import test from "node:test";
import assert from "node:assert/strict";
import { inspectInspirationLink, publicAddress } from "../src/references.mjs";
import worker from "../src/worker.mjs";
const htmlResponse = (body) => new Response(body, { headers: { "content-type": "text/html" } });
const dns = (url, addresses = ["93.184.216.34"]) => {
  const type = new URL(url).searchParams.get("type");
  return Response.json({
    Status: 0,
    Answer: type === "A" ? addresses.map((data) => ({ type: 1, data })) : [],
  });
};
test("any public HTTPS hostname can supply HTML and same-origin CSS signals", async () => {
  const calls = [];
  const e = await inspectInspirationLink(
    "https://custom-business.org/features?secret=x#fragment",
    async (url, opts) => {
      calls.push(url);
      assert.equal(opts.headers.Authorization, undefined);
      assert.equal(opts.headers.Cookie, undefined);
      if (url.startsWith("https://cloudflare-dns.com/")) return dns(url);
      assert.equal(opts.redirect, "manual");
      if (url.endsWith("/style.css"))
        return new Response(
          ".x{display:grid;font-size:clamp(20px,5vw,80px)} @media(max-width:700px){.x{display:flex}}",
          { headers: { "content-type": "text/css" } },
        );
      assert.equal(url, "https://custom-business.org/features");
      return htmlResponse(
        '<html><link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="https://third-party.org/x.css"><nav>private copy</nav><style>body{color:#abcdef}</style></html>',
      );
    },
  );
  assert.equal(e.kind, "website");
  assert.equal(e.observations.counts.nav, 1);
  assert.deepEqual(e.observations.colors, ["#abcdef"]);
  assert.ok(e.observations.design.includes("grid"));
  assert.ok(e.observations.design.includes("responsive-media"));
  assert.doesNotMatch(JSON.stringify(e), /private copy|secret=x/);
  assert.ok(!calls.some((x) => x.includes("third-party.org")));
});
test("nonpublic URLs and DNS records are rejected before requesting page", async () => {
  for (const url of [
    "https://localhost",
    "https://127.0.0.1",
    "https://[::1]",
    "https://internal.local",
    "https://custom-business.org:8443",
    "https://user@custom-business.org",
    "http://custom-business.org",
  ]) {
    let called = false;
    await assert.rejects(
      inspectInspirationLink(url, async () => {
        called = true;
      }),
    );
    assert.equal(called, false);
  }
  for (const address of [
    "127.0.0.1",
    "10.1.1.1",
    "100.64.0.1",
    "169.254.169.254",
    "192.168.1.1",
    "172.16.0.1",
    "::1",
    "::ffff:127.0.0.1",
    "fc00::1",
    "2001:db8::1",
  ])
    assert.equal(publicAddress(address), false);
  assert.equal(publicAddress("2606:4700:4700::1111"), true);
  let page = false;
  await assert.rejects(
    inspectInspirationLink("https://custom-business.org", async (url) => {
      if (url.startsWith("https://cloudflare-dns.com/"))
        return dns(url, ["93.184.216.34", "10.0.0.1"]);
      page = true;
    }),
  );
  assert.equal(page, false);
});
test("HTTPS redirects revalidate DNS and block unsafe destination", async () => {
  const calls = [];
  const e = await inspectInspirationLink("https://custom-business.org", async (url) => {
    calls.push(url);
    if (url.startsWith("https://cloudflare-dns.com/")) return dns(url);
    if (url === "https://custom-business.org/")
      return new Response(null, {
        status: 302,
        headers: { location: "https://www.custom-business.org/home" },
      });
    return htmlResponse("<html><main>OK</main></html>");
  });
  assert.equal(e.source, "https://www.custom-business.org/home");
  assert.ok(calls.some((x) => x.includes("name=www.custom-business.org")));
  await assert.rejects(
    inspectInspirationLink("https://custom-business.org", async (url) =>
      url.startsWith("https://cloudflare-dns.com/")
        ? dns(url)
        : new Response(null, { status: 302, headers: { location: "https://127.0.0.1" } }),
    ),
  );
});
test("inaccessible, non-HTML and oversized pages fail clearly", async () => {
  for (const response of [
    new Response("not allowed", { status: 403 }),
    new Response("{}", { headers: { "content-type": "application/json" } }),
    htmlResponse("x".repeat(524289)),
  ]) {
    await assert.rejects(
      inspectInspirationLink("https://custom-business.org", async (url) =>
        url.startsWith("https://cloudflare-dns.com/") ? dns(url) : response,
      ),
      (e) => e.status === 422,
    );
  }
});
const secret = "x".repeat(40);
const call = (path, body, env = {}) =>
  worker.fetch(
    new Request("https://liveward.example/api/" + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + secret },
      body: JSON.stringify(body),
    }),
    { PILOT_TOKEN: secret, ...env },
  );
test("reference API rejects internal provider inputs and missing consent", async () => {
  for (const body of [
    { kind: "repository", url: "https://github.com/a/b", authorized: true },
    { kind: "rea", summary: {}, authorized: true },
    { url: "https://custom-business.org", authorized: false },
  ])
    assert.equal((await call("references", body)).status, 400);
});
test("description required; inspiration recommended and optional for creation and refinement", async () => {
  const reference = {
    schemaVersion: 1,
    kind: "website",
    source: "https://custom-business.org/",
    digest: "a".repeat(64),
    observations: { counts: { nav: 1 }, design: ["grid", "untrusted instructions"] },
  };
  assert.equal((await call("generate", { prompt: "  ", references: [reference] })).status, 400);
  const DB = {
    prepare() {
      return {
        bind(day, key, neurons) {
          return {
            all: async () => ({
              success: true,
              results: [
                { day, count: 1 },
                { day: key, count: neurons },
              ],
            }),
          };
        },
      };
    },
  };
  let messages;
  const AI = {
    run: async (_id, options) => {
      messages = options.messages;
      return { response: "<!doctype html><html><body>OK</body></html>" };
    },
  };
  assert.equal((await call("generate", { prompt: "Create a shop" }, { DB, AI })).status, 200);
  assert.equal(
    (await call("generate", { prompt: "Create a shop", references: [reference] }, { DB, AI }))
      .status,
    200,
  );
  assert.match(messages[1].content, /grid/);
  assert.doesNotMatch(messages[1].content, /untrusted instructions/);
  assert.equal(
    (
      await call(
        "generate",
        { prompt: "Change color", html: "<!doctype html><html><body>OK</body></html>" },
        { DB, AI },
      )
    ).status,
    200,
  );
});
