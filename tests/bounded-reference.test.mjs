import test from "node:test";
import assert from "node:assert/strict";
import { evidenceContext, inspectInspirationLink, validateEvidence } from "../src/references.mjs";

const source = "https://design.example.com/";
const limit = 524288;
const rawLimit = 2097152;
const encode = (text) => new TextEncoder().encode(text);
const html = (body, headers = {}) =>
  new Response(body, { headers: { "content-type": "text/html; charset=utf-8", ...headers } });
function provider(respond) {
  return (url, options) => {
    if (url.startsWith("https://cloudflare-dns.com/"))
      return Response.json({
        Status: 0,
        Answer:
          new URL(url).searchParams.get("type") === "A" ? [{ type: 1, data: "93.184.216.34" }] : [],
      });
    return respond(url, options);
  };
}

test("small and exact-cap delivered HTML take the unchanged path regardless of declared size", async () => {
  for (const text of ["<main><h1>Design</h1></main>", "<main>" + "x".repeat(limit - 6)]) {
    const result = await inspectInspirationLink(
      source,
      provider(() => html(text, { "content-length": String(limit * 2) })),
    );
    assert.equal(result.coverage, undefined);
    assert.equal(result.observations.counts.main, 1);
  }
});

test(
  "chunked oversize stops at the byte cap, including split UTF-8, with no projection or stylesheet reads",
  { timeout: 1000 },
  async () => {
    const head = '<link rel="stylesheet" href="/asset.css"><main><h1>Design</h1></main>';
    const full = encode(head + "é".repeat(rawLimit / 2));
    let cancelled = false;
    let pulls = 0;
    const stream = new ReadableStream(
      {
        pull(controller) {
          pulls++;
          if (pulls === 1) controller.enqueue(full.slice(0, head.length + 1));
          else if (pulls === 2) controller.enqueue(full.slice(head.length + 1));
          else assert.fail("should not pull more after crossing the cap");
        },
        cancel() {
          cancelled = true;
          return new Promise(() => {});
        },
      },
      { highWaterMark: 0 },
    );
    const result = await inspectInspirationLink(
      source,
      provider((url) => {
        assert.equal(url, source);
        return html(stream, { "content-length": "12" });
      }),
      undefined,
      () => assert.fail("partial input must not reach the projection"),
    );
    assert.equal(cancelled, true);
    assert.equal(pulls, 2);
    assert.equal(result.coverage, "partial");
    assert.equal(result.observations.counts.h1, 1);
    assert.equal(evidenceContext(validateEvidence([result]))[0].coverage, "partial");
    assert.doesNotMatch(JSON.stringify(result), /Design|asset\.css/);
  },
);

test("unusable, inert or truncated raw-text-only prefixes retain a clear size error", async () => {
  for (const start of ["", "<script><main>", "<!-- <main>", "<template><h1>"]) {
    await assert.rejects(
      inspectInspirationLink(
        source,
        provider(() => html(start + "x".repeat(limit + 1))),
      ),
      (error) => error.code === "page_too_large" && error.status === 422,
    );
  }
});

test("aborted response stays a timeout, not a successful partial result", async (t) => {
  const timeout = new AbortController();
  t.mock.method(AbortSignal, "timeout", () => timeout.signal);
  await assert.rejects(
    inspectInspirationLink(
      source,
      provider(() =>
        html(
          new ReadableStream(
            {
              pull(controller) {
                controller.enqueue(encode("<main>" + "x".repeat(limit)));
                timeout.abort();
              },
            },
            { highWaterMark: 0 },
          ),
        ),
      ),
    ),
    (error) => error.code === "reference_timeout" && error.status === 504,
  );
});

test(
  "the deadline cancels a stalled body read without waiting for source cleanup",
  { timeout: 1000 },
  async (t) => {
    const timeout = new AbortController();
    t.mock.method(AbortSignal, "timeout", () => timeout.signal);
    let cancels = 0;
    const stream = new ReadableStream(
      {
        pull() {
          queueMicrotask(() => timeout.abort());
          return new Promise(() => {});
        },
        cancel() {
          cancels++;
          return new Promise(() => {});
        },
      },
      { highWaterMark: 0 },
    );
    await assert.rejects(
      inspectInspirationLink(
        source,
        provider(() => html(stream)),
      ),
      (error) => error.code === "reference_timeout" && error.status === 504,
    );
    assert.equal(cancels, 1);
    assert.equal(stream.locked, false);
  },
);

test("blocked responses and unsafe redirects never enter partial processing", async () => {
  for (const [response, code] of [
    [new Response(null, { status: 403 }), "access_blocked"],
    [
      new Response(null, { status: 302, headers: { location: "https://127.0.0.1/" } }),
      "invalid_reference",
    ],
  ]) {
    await assert.rejects(
      inspectInspirationLink(
        source,
        provider(() => response),
      ),
      (error) => error.code === code,
    );
  }
});

test("late body within the original byte cap contributes structure, not fake markup", async () => {
  const before =
    '<html><head><!-- <body><h1>comment</h1> --><script>const v="<body><h1>fake</h1>";' +
    "x".repeat(465000) +
    '</script><style>body{x: "<main>"}</style></head>';
  const after =
    '<body data-example="> <h1>attribute</h1>"><template><template><h1>nested</h1></template></template>' +
    "<header><nav></nav></header><main><section><h2>Visible</h2></section></main>" +
    "<textarea><h1>not a heading</h1></textarea><!-- <article>truncated comment";
  const result = await inspectInspirationLink(
    source,
    provider(() => html(before + after + "y".repeat(limit))),
    undefined,
    () => assert.fail("partial input must not reach projection"),
  );
  assert.equal(result.coverage, "partial");
  for (const tag of ["header", "nav", "main", "section", "h2"])
    assert.equal(result.observations.counts[tag], 1, tag);
  assert.equal(result.observations.counts.h1, 0);
  assert.equal(result.observations.counts.article, 0);
  assert.deepEqual(result.observations.colors, []);
  assert.doesNotMatch(JSON.stringify(result), /Visible|attribute|nested/);
});

test("a prefix ending inside the long head stays unusable", async () => {
  await assert.rejects(
    inspectInspirationLink(
      source,
      provider(() => html('<html><head><script>const v="<body><main>";' + "x".repeat(limit))),
    ),
    (error) => error.code === "page_too_large",
  );
});

test("compact snapshot sampling is separate from a partial byte-cap read", async () => {
  const opening = "<main><h1>Design</h1><p>",
    closing = "</p></main><footer>Contact</footer>";
  const page = (length) => opening + "x".repeat(length - opening.length - closing.length) + closing;
  for (const browser of [false, true]) {
    for (const size of [100000, 100001]) {
      let reads = 0,
        renders = 0;
      const result = await inspectInspirationLink(
        source,
        provider((url) => {
          if (url.endsWith("/robots.txt")) return new Response("");
          assert.equal(url, source);
          reads++;
          return browser ? new Response("Forbidden", { status: 403 }) : html(page(size));
        }),
        undefined,
        undefined,
        undefined,
        browser
          ? {
              render: () => {
                renders++;
                return page(size);
              },
            }
          : undefined,
      );
      assert.equal(reads, 1);
      assert.equal(renders, Number(browser));
      assert.equal(result.coverage, undefined);
      assert.equal(result.sourceSampled, size === 100001 ? true : undefined);
      assert.equal(result.pageSampled, size === 100001 ? true : undefined);
      assert.equal(result.pageWindow, size === 100001 ? "top-bottom" : undefined);
      assert.equal(validateEvidence([result])[0].pageWindow, result.pageWindow);
      assert.equal(validateEvidence([{ ...result, pageWindow: "other" }])[0].pageWindow, undefined);
      assert.equal(result.stylesSampled, undefined);
      const normalized = validateEvidence([result]);
      assert.equal(normalized[0].sourceSampled, result.sourceSampled);
      assert.equal(evidenceContext(normalized)[0].sourceSampled, result.sourceSampled);
      assert.equal(
        validateEvidence([{ ...result, pageSampled: "true", sourceSampled: true }])[0]
          .sourceSampled,
        undefined,
      );
      assert.equal(
        validateEvidence([{ ...result, coverage: "partial" }])[0].sourceSampled,
        undefined,
      );
    }
  }
});

const VISUAL = {
  method: "static-browser-projection",
  desktop: { bodyPx: 16 },
  mobile: { bodyPx: 16 },
};
// A stand-in for workerd's HTMLRewriter: passes markup through unchanged.
class PassRewriter {
  on() {
    return this;
  }
  transform(response) {
    return response;
  }
}
const css = (body) => new Response(body, { headers: { "content-type": "text/css" } });
const sheetPage = (head) =>
  "<html><head>" + head + "</head><body><main><h1>Design</h1></main></body></html>";

test("sampled styles are flagged without claiming the page was cut", async () => {
  const cases = [
    // [label, page head, sheet response or null, stylesSampled]
    ["inline at the analysis sample", "<style>" + "a".repeat(131072) + "</style>", null, false],
    ["inline over the analysis sample", "<style>" + "a".repeat(131073) + "</style>", null, true],
    [
      "sheet at its window",
      '<link rel="stylesheet" href="/s.css">',
      () => css("a".repeat(65536)),
      false,
    ],
    [
      "sheet over its window",
      '<link rel="stylesheet" href="/s.css">',
      () => css("a".repeat(65537)),
      true,
    ],
    [
      "sheet over the read cap",
      '<link rel="stylesheet" href="/s.css">',
      () => css("a".repeat(131073)),
      true,
    ],
    [
      "missing sheet",
      '<link rel="stylesheet" href="/s.css">',
      () => new Response("", { status: 404 }),
      false,
    ],
  ];
  for (const [label, head, sheet, sampled] of cases) {
    const result = await inspectInspirationLink(
      source,
      provider((url) => (url.endsWith("/s.css") ? sheet() : html(sheetPage(head)))),
    );
    assert.equal(result.coverage, undefined, label);
    assert.equal(result.pageSampled, undefined, label);
    assert.equal(result.stylesSampled, sampled || undefined, label);
    assert.equal(result.sourceSampled, sampled || undefined, label);
    assert.equal(result.layoutSampled, undefined, label + ": no projection ran");
    assert.equal(validateEvidence([result])[0].stylesSampled, sampled || undefined, label);
  }
});

test("layout measured on cut styles is flagged at the 50,000-character projection cut", async (t) => {
  globalThis.HTMLRewriter = PassRewriter;
  t.after(() => delete globalThis.HTMLRewriter);
  for (const [length, cut] of [
    [50000, false],
    [50001, true],
  ]) {
    let projected = false;
    const result = await inspectInspirationLink(
      source,
      provider(() => html(sheetPage("<style>" + "a".repeat(length) + "</style>"))),
      undefined,
      () => (projected = true),
    );
    assert.equal(projected, true);
    assert.equal(result.layoutSampled, cut || undefined, String(length));
    // Analysis itself read every style, so neither source flag is set.
    assert.equal(result.stylesSampled, undefined);
    assert.equal(result.pageSampled, undefined);
    assert.equal(result.sourceSampled, undefined);
    const measured = { ...result, observations: { ...result.observations, visual: VISUAL } };
    assert.equal(validateEvidence([measured])[0].layoutSampled, cut || undefined);
    // Without a measured layout the qualifier is dropped.
    assert.equal(validateEvidence([result])[0].layoutSampled, undefined);
  }
});
