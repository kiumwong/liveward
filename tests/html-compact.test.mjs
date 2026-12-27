import test from "node:test";
import assert from "node:assert/strict";
import * as compactModule from "../src/html-compact.mjs";
const { compactHtml } = compactModule;
import { inspectInspirationLink } from "../src/references.mjs";

const source = "https://shop.example.com/";
const html = (body) =>
  new Response(body, { headers: { "content-type": "text/html; charset=utf-8" } });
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

test("drops comments, script bodies, svg drawings and long data URIs; keeps the rest", () => {
  const image = "data:image/png;base64," + "A".repeat(500);
  const out = compactHtml(
    "<head><style>h1{color:#123456}</style><!-- <script>x</script> -->" +
      '<script src="https://calendly.com/w.js" async>var a = "<!--";</script>' +
      '<SCRIPT type="application/json">{"big":"' +
      "x".repeat(1000) +
      '"}</SCRIPT></head>' +
      '<body><svg viewBox="0 0 1 1"><path d="M0 0"/></svg><SVG><g/></Svg>' +
      '<scripts>kept</scripts><svgx>kept</svgx><img src="' +
      image +
      '" alt="Photo">' +
      '<a href="data:,short">Link</a></body>',
  );
  assert.equal(
    out,
    "<head><style>h1{color:#123456}</style>" +
      '<script src="https://calendly.com/w.js" async></script>' +
      '<SCRIPT type="application/json"></script></head>' +
      "<body><svg></svg><svg></svg>" +
      '<scripts>kept</scripts><svgx>kept</svgx><img src="data:," alt="Photo">' +
      '<a href="data:,short">Link</a></body>',
  );
});

test("an unclosed comment, script or svg keeps the rest of the page unchanged", () => {
  for (const tail of ["<!-- <main>", "<script>var a = '<main>'", "<script src=x", "<svg><main>"]) {
    const input = "<header></header>" + tail + "x".repeat(10);
    assert.equal(compactHtml(input), input);
  }
});

test("hostile markup stays linear", () => {
  for (const input of [
    "<!--".repeat(250000),
    "<script>".repeat(125000),
    "data:".repeat(200000),
    "<svg>".repeat(200000),
    "<style>".repeat(140000),
    '<a x="'.repeat(150000),
  ]) {
    const start = performance.now();
    compactHtml(input);
    assert.ok(performance.now() - start < 1000);
  }
});

test("a page over the old size cap that is mostly inline scripts and icons is analyzed in full", async () => {
  // Shaped like a large store homepage: big JSON and app scripts in the head,
  // an inline SVG icon in every card.
  const head =
    "<html><head><style>body{background:#0e1a2b;color:#f4f1ea}h1{font-family:Georgia,serif}</style>" +
    '<link rel="stylesheet" href="/theme.css">' +
    ('<script type="application/json">' + '{"product":"x"}'.repeat(4000) + "</script>").repeat(12) +
    "</head>";
  const icon = '<svg viewBox="0 0 24 24"><path d="' + "M1 1L2 2".repeat(400) + '"/></svg>';
  const body =
    "<body><header><nav><a href='/'>Home</a><a href='/shop'>Shop</a></nav></header><main>" +
    "<section><h1>Make it yours</h1><p>Start selling today.</p></section>" +
    "<section><h2>Products</h2>" +
    Array.from(
      { length: 40 },
      (_, i) => "<article>" + icon + "<h3>Item " + i + "</h3></article>",
    ).join("") +
    "</section></main><footer><p>Footer</p></footer></body></html>";
  const page = head + body;
  assert.ok(page.length > 524288);
  let cssRead = false;
  const result = await inspectInspirationLink(
    source,
    provider((url) => {
      if (url.endsWith("/theme.css")) {
        cssRead = true;
        return new Response("a{color:#c0ffee}", { headers: { "content-type": "text/css" } });
      }
      return html(page);
    }),
  );
  assert.equal(result.coverage, undefined);
  assert.equal(cssRead, true);
  assert.equal(result.observations.counts.footer, 1);
  assert.equal(result.observations.counts.h1, 1);
  assert.ok(result.observations.colors.includes("#0e1a2b"));
  assert.ok(result.observations.features.length > 0);
});

test("a page still over the cap after compaction stays partial", async () => {
  const page = "<html><body><header></header><main><h1>Hi</h1>" + "<p>text</p>".repeat(60000);
  const result = await inspectInspirationLink(
    source,
    provider(() => html(page)),
  );
  assert.equal(result.coverage, "partial");
});

test("Unicode before a script or svg does not shift offsets", () => {
  for (const word of ["İstanbul", "ẞtraße", "ﬀ"]) {
    assert.equal(
      compactHtml("<p>" + word + "</p><script>var x = 1;</script><nav><a>Home</a></nav>"),
      "<p>" + word + "</p><script></script><nav><a>Home</a></nav>",
    );
    assert.equal(
      compactHtml("<p>" + word + "</p><svg><path/></svg><nav></nav>"),
      "<p>" + word + "</p><svg></svg><nav></nav>",
    );
  }
});

test("uppercase DATA: URIs are shortened too", () => {
  assert.equal(
    compactHtml('<img src="DATA:IMAGE/PNG;BASE64,' + "A".repeat(500) + '">'),
    '<img src="data:,">',
  );
});

test("tag ends inside quoted attributes are not tag ends", () => {
  assert.equal(
    compactHtml('<script src="https://example.com/x?a=>">stuff()</script><main>Hi</main>'),
    '<script src="https://example.com/x?a=>"></script><main>Hi</main>',
  );
  assert.equal(
    compactHtml('<div title="<script>literal</script>">Visible</div><svg><g/></svg>'),
    '<div title="<script>literal</script>">Visible</div><svg></svg>',
  );
});

test("raw-text elements such as style and textarea are left unchanged", () => {
  for (const input of [
    '<style>a::after{content:"<script>x</script>"}</style><main></main>',
    "<textarea><script>typed</script><!-- typed --></textarea><main></main>",
    "<title>A <svg> guide</title><main></main>",
  ])
    assert.equal(compactHtml(input), input);
});

test("nested svg and look-alike close tags", () => {
  assert.equal(
    compactHtml('<svg><svg><path/></svg><svg viewBox="0 0 1 1"/></svg><main></main>'),
    "<svg></svg><main></main>",
  );
  assert.equal(compactHtml("<svg/><main></main>"), "<svg></svg><main></main>");
  assert.equal(
    compactHtml("<script>a = '</scripture>'</script><main></main>"),
    "<script></script><main></main>",
  );
});

test("style contents can be moved out, leaving empty style tags", () => {
  const styles = [];
  assert.equal(
    compactHtml('<style media="all">h1{color:#123456}</style><p>x</p><STYLE>a{}</STYLE>', styles),
    '<style media="all"></style><p>x</p><STYLE></STYLE>',
  );
  assert.deepEqual(styles, ["h1{color:#123456}", "a{}"]);
});

test("a style-heavy homepage keeps its landmarks and colors in a full read", async () => {
  // Shaped like the real shopify.com homepage (Dot's replay): about 694 KB,
  // one ~286k-character inline style, nav near 305k and main near 365k.
  const rule = (i) => ".c" + i + "{margin:0 auto;padding:4px 8px;display:flex}";
  let css = "";
  for (let i = 0; css.length < 286000; i++) css += rule(i);
  css += "body{background:#f6f6f1;color:#002e25}h1{font-family:Georgia,serif}";
  const page =
    "<html><head><style>" +
    css +
    "</style>" +
    ('<script type="application/json">' + '{"k":"v"}'.repeat(2000) + "</script>").repeat(5) +
    "</head><body><header><nav><a href='/'>Home</a><a href='/pricing'>Pricing</a></nav></header>" +
    '<div class="' +
    "x ".repeat(30000) +
    '"></div><main><section><h1>Be the next big thing</h1></section>' +
    "<section><h2>Plans</h2>" +
    "<div><h3>Basic</h3><p>$29/mo</p></div><div><h3>Grow</h3><p>$79/mo</p></div><div><h3>Plus</h3><p>$299/mo</p></div>" +
    "</section></main>" +
    "<p>" +
    "Lots of copy. ".repeat(20000) +
    "</p><footer><p>Footer</p></footer></body></html>";
  assert.ok(page.length > 600000);
  assert.ok(compactHtml(page).length > 524288);
  const result = await inspectInspirationLink(
    source,
    provider(() => html(page)),
  );
  assert.equal(result.coverage, undefined);
  for (const tag of ["nav", "main", "h1"]) assert.equal(result.observations.counts[tag], 1, tag);
  assert.ok(result.observations.counts.section >= 2);
  assert.ok(result.observations.colors.includes("#002e25"), "color from deep in the style");
  assert.ok(result.observations.features.length > 0);
});

test("pageWindow keeps the top and bottom of a long page, cut at block starts", () => {
  const { pageWindow } = compactModule;
  const sections = Array.from(
    { length: 400 },
    (_, i) => `<section class="s${i}"><h2>Section ${i}</h2><p>${"copy ".repeat(60)}</p></section>`,
  ).join("");
  const page =
    "<header><nav><a>Home</a></nav></header><main><section><h1>Hero</h1></section>" +
    sections +
    "</main><footer><p>Visit us</p></footer>";
  assert.ok(page.length > 100000);
  const window = pageWindow(page, 100000);
  assert.ok(window.length <= 100000, String(window.length));
  assert.match(window, /^<header><nav>/);
  assert.match(window, /<h1>Hero<\/h1>/);
  assert.match(window, /<footer><p>Visit us<\/p><\/footer>$/);
  // Both cuts fall at element starts: the kept tail begins with a block tag.
  const [head, tail] = window.split("\n");
  assert.match(tail, /^<(section|footer|div|main|article)\b/);
  assert.doesNotMatch(head, /<[^>]*$/, "head does not end inside a tag");
  // Some middle sections are dropped, never duplicated.
  assert.ok(!window.includes('class="s200"'));
  assert.equal(window.split('class="s0"').length, 2);
});

test("pageWindow leaves short pages alone and never cuts inside a tag", () => {
  const { pageWindow } = compactModule;
  assert.equal(pageWindow("<main><h1>Hi</h1></main>", 100000), "<main><h1>Hi</h1></main>");
  // No block elements at all: cut in text, not inside an attribute.
  const text = "<p title='" + "t".repeat(80000) + "'>" + "x".repeat(80000) + "</p>";
  const window = pageWindow(text, 100000);
  assert.ok(window.length <= 100000);
  for (const part of window.split("\n")) assert.doesNotMatch(part, /title='t+$/);
});

test("a long page's footer reaches the analysis and the page is still marked sampled", async () => {
  const filler = Array.from(
    { length: 300 },
    (_, i) => `<section><h2>Part ${i}</h2><p>${"words ".repeat(80)}</p></section>`,
  ).join("");
  const page =
    "<html><body><header><nav><a>Home</a></nav></header><main><section><h1>Welcome</h1></section>" +
    filler +
    "</main><footer><p>Contact</p></footer></body></html>";
  assert.ok(compactHtml(page).length > 100000);
  const result = await inspectInspirationLink(
    source,
    provider(() => html(page)),
  );
  assert.equal(result.coverage, undefined);
  for (const tag of ["header", "nav", "main", "h1", "footer"])
    assert.equal(result.observations.counts[tag], 1, tag);
  assert.equal(result.pageSampled, true);
});
