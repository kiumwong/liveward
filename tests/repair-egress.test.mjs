import assert from "node:assert/strict";
import test from "node:test";
import { previewDocument, repairDocument } from "../public/design.js";
import { previewLeaks } from "../public/curated-preview.js";

// #165 egress parity: repairDocument is the export/publish repair seam.
// Every shape a browser fetches as an image (or navigates to) must not
// carry a /photos/... (or any external) reference out of repair, and
// previewLeaks must flag the same shapes before repair.
const LEAKS = [
  '<input type="image" src="/photos/home-services/hero-1-800.webp">',
  '<svg><image href="/photos/home-services/hero-1-800.webp"/></svg>',
  '<svg><image xlink:href="/photos/home-services/hero-1-800.webp"/></svg>',
  '<svg><use href="/photos/home-services/hero-1-800.webp#i"/></svg>',
  '<body background="/photos/home-services/hero-1-800.webp">x</body>',
  '<table><tr><td background="/photos/x/y.webp">x</td></tr></table>',
  '<map><area href="/photos/x/y.webp"></map>',
  '<track src="/photos/x/y.webp">',
  '<meta property="og:image" content="/photos/x/y.webp">',
  '<meta name="twitter:image" content="https://example.com/x.webp">',
  '<input type="image" src="https://example.com/x.webp">',
  // Round 2 (16:55 ET adversarial pass): HTML <image> alias, SVG
  // feImage, frame/bgsound/applet embeds, legacy + navigation URL
  // attributes, SMIL values. Criterion is literal: no /photos/ string
  // survives repair in any attribute.
  '<image src="/photos/x/y.webp">',
  '<input src="/photos/x/y.webp">',
  '<svg><feImage href="/photos/x/y.webp"/></svg>',
  '<frame src="/photos/x/y.webp">',
  '<bgsound src="/photos/x/y.webp">',
  '<applet archive="/photos/x/y.webp"></applet>',
  '<img dynsrc="/photos/x/y.webp" lowsrc="/photos/x/y.webp">',
  '<img usemap="/photos/x/y.webp" longdesc="/photos/x/y.webp">',
  '<form action="/photos/x/y.webp"><button formaction="/photos/x/y.webp">go</button></form>',
  '<a ping="/photos/x/y.webp" href="#x">x</a>',
  '<blockquote cite="/photos/x/y.webp">x</blockquote>',
  '<body manifest="/photos/x/y.webp">x</body>',
  '<svg><animate attributeName="href" values="/photos/x/y.webp"/></svg>',
];

test("repair removes fetched-image egress shapes", () => {
  for (const doc of LEAKS) {
    const out = repairDocument(doc).html;
    assert.ok(!out.includes("/photos/"), doc + " -> " + out);
    assert.ok(!out.includes("example.com"), doc + " -> " + out);
  }
});

test("repair keeps embedded and fragment references", () => {
  const keep = [
    '<svg><use href="#icon"/></svg>',
    '<input type="image" src="data:image/webp;base64,AAAA">',
    '<svg><image href="data:image/webp;base64,AAAA"/></svg>',
    '<body background="data:image/webp;base64,AAAA">x</body>',
    '<map><area href="#menu"></map>',
    '<meta property="og:image" content="data:image/webp;base64,AAAA">',
    '<input type="text" value="photos">',
    '<svg><animate attributeName="opacity" values="0;1"/></svg>',
    "<form><button>Send</button></form>",
  ];
  for (const doc of keep) assert.equal(repairDocument(doc).html, doc, doc);
});

test("previewLeaks flags the same static-photo shapes", () => {
  for (const doc of LEAKS.filter((d) => d.includes("/photos/"))) {
    assert.ok(previewLeaks(doc).length > 0, doc);
    assert.deepEqual(previewLeaks(repairDocument(doc).html), [], doc);
  }
});

// Round 3 (17:05 ET adversarial pass): duplicate attributes, ">" inside
// quoted values, slash attribute separators, image-set(), unquoted style,
// lazy-load data-*, SVG href carriers, fill=url(), meta variants, on*
// handlers, and comments. Plain text mentioning the path is copy and
// stays; the smoke criterion must be attribute/CSS-scoped, not raw grep.
const LEAKS3 = [
  '<img src="data:image/webp;base64,AAAA" src="/photos/x/y.webp">',
  '<img alt="a>b" src="/photos/x/y.webp">',
  '<div title="a>b" data-src="/photos/x/y.webp"></div>',
  '<img/src="/photos/x/y.webp">',
  '<image srcset="/photos/x/y.webp 1x">',
  '<img data-src="/photos/x/y.webp" data-srcset="/photos/x/y.webp 1x">',
  "<div style=\"background-image:image-set('/photos/x/y.webp' 1x)\"></div>",
  '<style>.a{background:image-set("/photos/x/y.webp" 1x)}</style>',
  "<div style=background:url(/photos/x/y.webp)></div>",
  '<svg><a xlink:href="/photos/x/y.webp"><text>x</text></a></svg>',
  '<svg><mpath href="/photos/x/y.webp"/></svg>',
  '<svg><cursor xlink:href="/photos/x/y.webp"/></svg>',
  '<svg><rect fill="url(/photos/x/y.webp)"/></svg>',
  '<meta itemprop="image" content="/photos/x/y.webp">',
  '<meta property="og:image:secure_url" content="/photos/x/y.webp">',
  '<img src="data:image/webp;base64,AAAA" onerror="this.src=\'/photos/x/y.webp\'">',
  "<!-- /photos/x/y.webp --><p>hi</p>",
  '<div data-x="&#47;photos&#47;x&#47;y.webp"></div>',
  '<input type="image" srcset="/photos/x/y.webp 1x">',
  '<a href="#x" href="/photos/x/y.webp">x</a>',
  "<details open ontoggle=\"this.innerHTML='/photos/x/y.webp'\">x</details>",
];

test("round 3: repair removes remaining /photos carriers", () => {
  for (const doc of LEAKS3) {
    const out = repairDocument(doc).html;
    assert.ok(!out.includes("/photos/"), doc + " -> " + out);
    assert.ok(!out.includes("photos&#47;"), doc + " -> " + out);
  }
});

test("round 3: previewLeaks flags them and repaired output is clean", () => {
  for (const doc of LEAKS3) {
    assert.ok(previewLeaks(doc).length > 0, doc);
    assert.deepEqual(previewLeaks(repairDocument(doc).html), [], doc);
  }
});

test("round 3: quoted > and embedded image-set survive intact", () => {
  const keep = [
    '<img alt="a>b" src="data:image/webp;base64,AAAA">',
    "<div style=\"background-image:image-set('data:image/webp;base64,AAAA' 1x)\"></div>",
    "<p>Our photos/ page is coming soon</p>",
  ];
  for (const doc of keep) assert.equal(repairDocument(doc).html, doc, doc);
});

// Round 4 (17:15 ET adversarial pass): CSS escapes respelling the
// fetching function/at-rule and comments between name and "(" still
// fetch in a browser; previewLeaks missed them because the path token
// stayed glued to the closing brace.
const LEAKS4 = [
  String.raw`<style>.a{background:u\72l(/photos/x/y.webp)}</style>`,
  String.raw`<style>.a{background:\75rl(/photos/x/y.webp)}</style>`,
  String.raw`<style>.a{background:image-s\65t('/photos/x/y.webp' 1x)}</style>`,
  String.raw`<style>@\69mport "/photos/x/y.webp";</style>`,
  `<style>.a{background:url/**/("/photos/x/y.webp")}</style>`,
  String.raw`<div style="background:u\72l(/photos/x/y.webp)"></div>`,
];

test("round 4: repair removes CSS-escaped fetching names", () => {
  for (const doc of LEAKS4) {
    const out = repairDocument(doc).html;
    assert.ok(!out.includes("/photos/"), doc + " -> " + out);
  }
});

test("round 4: previewLeaks flags them and repaired output is clean", () => {
  for (const doc of LEAKS4) {
    assert.ok(previewLeaks(doc).length > 0, doc);
    assert.deepEqual(previewLeaks(repairDocument(doc).html), [], doc);
  }
});

test("round 4: embedded CSS data URIs survive name normalization", () => {
  const keep = [
    `<style>.a{background:url(data:image/webp;base64,AAAA)}</style>`,
    String.raw`<style>.a{content:"\201C"}</style>`,
  ];
  for (const doc of keep) assert.equal(repairDocument(doc).html, doc, doc);
});

// Round 5 (17:25 ET adversarial pass): an unclosed <style> applies to
// EOF in a browser (and </style/> still closes it), so its CSS fetches
// even though neither repair nor previewLeaks matched the block.
const LEAKS5 = [
  "<style>.a{background:url(/photos/x/y.webp)}",
  "<body><p>hi</p><style>.a{background:url(/photos/x/y.webp)}",
  "<style>.a{background:url(/photos/x/y.webp)}</style/>",
  "<style>.a{background:url(/photos/x/y.webp)}</style >",
];

test("round 5: repair cleans unclosed/slash-closed style blocks", () => {
  for (const doc of LEAKS5) {
    const out = repairDocument(doc).html;
    assert.ok(!out.includes("/photos/"), doc + " -> " + out);
  }
});

test("round 5: previewLeaks flags them and repaired output is clean", () => {
  for (const doc of LEAKS5) {
    assert.ok(previewLeaks(doc).length > 0, doc);
    assert.deepEqual(previewLeaks(repairDocument(doc).html), [], doc);
  }
});

test("round 5: closed style blocks and following content survive", () => {
  const doc = "<style>.a{color:red}</style><p>after</p>";
  assert.equal(repairDocument(doc).html, doc);
});

test("round 5: unclosed comment carrying /photos is stripped and flagged", () => {
  const doc = "<!-- /photos/x/y.webp";
  assert.ok(previewLeaks(doc).length > 0);
  assert.ok(!repairDocument(doc).html.includes("/photos/"));
  assert.equal(repairDocument("<!-- keep --><p>hi</p>").html, "<!-- keep --><p>hi</p>");
});

// Round 6 (17:35 ET adversarial pass): leading C0 controls (literal or
// entity-spelled) are stripped by URL parsers before fetching, so
// previewLeaks must flag them; a malformed entity-spelled attribute
// name (src&#61;"...") left a literal /photos/ string in repaired
// output because the sweep required a literal "=".
const LEAKS6 = [
  '<img src="\x00/photos/x/y.webp">',
  '<img src="\x01/photos/x/y.webp">',
  '<img src="&#1;/photos/x/y.webp">',
  '<a href="\x02/photos/x/y.webp">x</a>',
];

test("round 6: previewLeaks flags C0-prefixed photo paths", () => {
  for (const doc of LEAKS6) {
    assert.ok(previewLeaks(doc).length > 0, JSON.stringify(doc));
    assert.deepEqual(previewLeaks(repairDocument(doc).html), [], doc);
    assert.ok(!repairDocument(doc).html.includes("/photos/"), doc);
  }
});

test("round 6: repair strips entity-spelled attribute names", () => {
  const doc = '<img src&#61;"/photos/x/y.webp">';
  const out = repairDocument(doc).html;
  assert.ok(!out.includes("/photos/"), out);
  const keep = '<div title="Our photos page">x</div>';
  assert.equal(repairDocument(keep).html, keep);
});

// Round 7 (17:45 ET adversarial pass): relative/dot-segment paths,
// srcdoc, CSS variables/cursor/mask, preload imagesrcset and meta
// refresh were already clean; the one blind spot was previewLeaks
// missing a script-carried path (repair strips scripts, but the
// switch-on smoke scan must flag the shape before repair).
const LEAKS7 = [
  '<img src="photos/x/y.webp">',
  '<img src="./photos/x/y.webp">',
  '<img src="../photos/x/y.webp">',
  "<iframe srcdoc=\"<img src='/photos/x/y.webp'>\"></iframe>",
  "<style>:root{--x:url(/photos/x/y.webp)}body{background:var(--x)}</style>",
  "<style>body{cursor:url(/photos/x/y.webp),auto}</style>",
  "<style>.x{-webkit-mask-image:url(/photos/x/y.webp)}</style>",
  '<script>new Image().src="/photos/x/y.webp"</script>',
  "<script>fetch('/photos/x/y.webp')</script>",
  '<link rel="preload" as="image" imagesrcset="/photos/x/y.webp">',
  '<meta http-equiv="refresh" content="0;url=/photos/x/y.webp">',
];

test("round 7: previewLeaks flags them and repaired output is clean", () => {
  for (const doc of LEAKS7) {
    assert.ok(previewLeaks(doc).length > 0, doc);
    const out = repairDocument(doc).html;
    assert.ok(!out.includes("photos/x"), doc + " -> " + out);
    assert.deepEqual(previewLeaks(out), [], doc);
  }
});

test("round 7: plain-text photos mention and clean script survive scan", () => {
  assert.deepEqual(previewLeaks("<p>Our photos page</p>"), []);
  assert.deepEqual(previewLeaks("<script>console.log('hi')</script>"), []);
});

// Round 8 (18:05 ET adversarial pass): 64 shapes probed (relative
// paths, CSS font-face/content/mask/border-image/list-style/cursor/
// shape-outside/filter/clip-path, SVG use/animate/set, template,
// noscript, bgsound, formaction, ping, manifest, cite, duplicate
// style attrs, entity/percent/backslash/tab encodings) — repair was
// already clean for all. The one blind spot: entity-escaped srcdoc
// glued &gt; to the path token so previewLeaks missed a carrier a
// browser decodes and fetches. Token splits now include &.
const LEAKS8 = [
  '<iframe srcdoc="&lt;img src=/photos/x/y.webp&gt;"></iframe>',
  "<iframe srcdoc='&lt;img src=&quot;/photos/x/y.webp&quot;&gt;'></iframe>",
  "<style>@font-face{src:url(/photos/x/y.webp)}</style>",
  "<style>a::before{content:url(/photos/x/y.webp)}</style>",
  '<svg><use href="/photos/x/y.webp"/></svg>',
  '<svg><animate attributeName="href" values="/photos/x/y.webp"/></svg>',
  '<template><img src="/photos/x/y.webp"></template>',
  '<bgsound src="/photos/x/y.webp">',
  '<form><button formaction="/photos/x/y.webp">x</button></form>',
  '<a href="https://example.com" ping="/photos/x/y.webp">x</a>',
  '<img src="\\photos\\x\\y.webp">',
  '<img src="/pho\ttos/x/y.webp">',
];

test("round 8: previewLeaks flags them and repaired output is clean", () => {
  for (const doc of LEAKS8) {
    assert.ok(previewLeaks(doc).length > 0, doc);
    const out = repairDocument(doc).html;
    assert.ok(!out.includes("photos/x"), doc + " -> " + out);
    assert.deepEqual(previewLeaks(out), [], doc);
  }
});

test("round 8: entity copy without a photo path stays clean", () => {
  assert.deepEqual(previewLeaks("<p>Fish &amp; chips &lt;3</p>"), []);
  assert.deepEqual(previewLeaks('<iframe srcdoc="&lt;p&gt;hello&lt;/p&gt;"></iframe>'), []);
});

// Round 9 (18:15 ET adversarial pass): tab/LF/CR inside the namespace
// (/pho\ttos/...) is stripped by URL parsers, so generic carriers
// (data-src, on* handlers, SVG fill) survived repair and still fetch
// when assigned; previewLeaks also missed handler/fill tab shapes and
// CSS/JS-escaped paths (url(/ph\6f tos/...), "\x2fphotos...") that
// repair already strips. %09 stays encoded in a URL, so it is not a
// fetch of the guarded file and is not flagged/removed.
const LEAKS9 = [
  '<div data-src="/pho\ttos/x/y.webp"></div>',
  '<div data-src="/pho\ntos/x/y.webp"></div>',
  '<div data-src="/pho&#9;tos/x/y.webp"></div>',
  "<div onclick=\"this.src='/pho\ttos/x/y.webp'\"></div>",
  '<svg><rect fill="url(/pho\ttos/x/y.webp)"/></svg>',
  "<style>a{background:url(/ph\\6f tos/x/y.webp)}</style>",
  "<style>a{background:url(/\\70 hotos/x/y.webp)}</style>",
  '<div style="background:url(/ph\\6f tos/x/y.webp)"></div>',
  '<script>new Image().src="\\x2fphotos\\x2fx\\x2fy.webp"</script>',
  '<script>new Image().src="\\u002fphotos/x/y.webp"</script>',
];

test("round 9: previewLeaks flags them and repaired output is clean", () => {
  for (const doc of LEAKS9) {
    assert.ok(previewLeaks(doc).length > 0, JSON.stringify(doc));
    const out = repairDocument(doc).html;
    assert.ok(!/pho[\t\r\n]*tos\/x/i.test(out), doc + " -> " + out);
    assert.deepEqual(previewLeaks(out), [], doc);
  }
});

test("round 9: percent-encoded tab and escaped copy stay clean", () => {
  const keep = '<div data-src="/pho%09tos/x/y.webp"></div>';
  assert.deepEqual(previewLeaks(keep), []);
  assert.equal(repairDocument(keep).html, keep);
  assert.deepEqual(previewLeaks("<p>caf\\e9 photos page</p>"), []);
});

// Round 10 (18:25 ET adversarial pass): repair already cleaned every
// fresh carrier probed (object/embed/poster/@import/menuitem/command
// icon/math href/srcset data-comma candidate/foreignObject), but
// previewLeaks missed two shapes repair strips: entity-encoded CSS
// url(&#47;photos/...) (the &/; token split shredded the entity) and
// <base href="/photos/x/"> (no photo file, but re-roots relative refs
// into the guarded namespace). Plain-text title/textarea mentions and
// a non-photos base stay clean by design.
const LEAKS10 = [
  '<div style="background:url(&#47;photos&#47;x&#47;y.webp)"></div>',
  '<div style="background:url(&sol;photos&sol;x&sol;y.webp)"></div>',
  '<base href="/photos/x/"><img src="y.webp">',
  '<base href="photos/x/">',
  '<base href="../photos/x/">',
  '<object data="/photos/x/y.webp"></object>',
  '<embed src="/photos/x/y.webp">',
  '<video poster="/photos/x/y.webp"></video>',
  '<style>@import "/photos/x/y.webp";</style>',
  '<menuitem icon="/photos/x/y.webp">x</menuitem>',
  '<math href="/photos/x/y.webp"><mi>x</mi></math>',
  '<img srcset="data:image/png;base64,AAAA 1x, /photos/x/y.webp 2x">',
];

test("round 10: previewLeaks flags them and repaired output is clean", () => {
  for (const doc of LEAKS10) {
    assert.ok(previewLeaks(doc).length > 0, doc);
    const out = repairDocument(doc).html;
    assert.ok(!out.includes("photos/x"), doc + " -> " + out);
    assert.deepEqual(previewLeaks(out), [], doc);
  }
});

test("round 10: non-photos base and plain-text mentions stay clean", () => {
  assert.deepEqual(previewLeaks('<base href="/images/">'), []);
  assert.deepEqual(previewLeaks("<title>/photos/x/y.webp</title>"), []);
  assert.deepEqual(previewLeaks("<p>Fish &amp; chips</p>"), []);
});

// Round 11 (18:35 ET adversarial pass): repair already stripped
// every fresh carrier probed (meta refresh, preload imagesrcset,
// icon, iframe/srcdoc, @font-face/cursor/content/mask CSS, SMIL,
// param, dot-segment and percent-encoded img paths, background
// attrs, cite, script/audio/source, image-set), but previewLeaks
// missed namespace-root values with no photo file: base href with
// an interior dot segment (/z/../photos/x/ — round 10 only stripped
// leading ../), and object/applet codebase/archive pointing into
// the guarded namespace. Non-photos codebase stays clean.
const LEAKS11 = [
  '<base href="/z/../photos/x/"><img src="y.webp">',
  '<base href="https://example.com/z/../photos/x/">',
  '<object codebase="/photos/x/" data="y.webp"></object>',
  '<object archive="/photos/x/y.jar"></object>',
  '<applet archive="y.jar" codebase="../photos/x/"></applet>',
  '<meta http-equiv="refresh" content="0;url=/photos/x/y.webp">',
  '<link rel="preload" as="image" imagesrcset="/photos/x/y.webp 1x">',
  '<iframe srcdoc="&lt;img src=/photos/x/y.webp&gt;"></iframe>',
  "<style>@font-face{src:url(/photos/x/y.webp)}</style>",
  '<img src="/z/../photos/x/y.webp">',
];

test("round 11: previewLeaks flags them and repaired output is clean", () => {
  for (const doc of LEAKS11) {
    assert.ok(previewLeaks(doc).length > 0, doc);
    const out = repairDocument(doc).html;
    assert.ok(!out.includes("photos/x"), doc + " -> " + out);
    assert.deepEqual(previewLeaks(out), [], doc);
  }
});

test("round 11: non-photos codebase/base stay clean", () => {
  assert.deepEqual(previewLeaks('<div codebase="/images/"></div>'), []);
  assert.deepEqual(previewLeaks('<base href="/z/../images/">'), []);
});

// Round 12 (18:45 ET adversarial pass): 33 fresh carriers probed —
// noscript/template img, JSON-LD image, cross-fade/border-image/
// list-style/shape-outside/clip-path/-webkit-mask/filter CSS url(),
// ::before content, @namespace, SVG mpath/set, download anchor,
// classid/pluginspage, manifest/prefetch/prerender links,
// msapplication-TileImage, microdata image, paint-worklet script —
// repair and previewLeaks already handled every one; pinned here
// as regression coverage. dns-prefetch to a photos.* host is not
// a guarded-path leak and stays clean.
const LEAKS12 = [
  '<noscript><img src="/photos/x/y.webp"></noscript>',
  '<template><img src="/photos/x/y.webp"></template>',
  '<script type="application/ld+json">{"image":"/photos/x/y.webp"}</script>',
  '<div style="background:cross-fade(url(/photos/x/y.webp),url(/photos/x/z.webp),50%)">x</div>',
  '<div style="border-image-source:url(/photos/x/y.webp)">x</div>',
  '<div style="list-style-image:url(/photos/x/y.webp)">x</div>',
  '<div style="shape-outside:url(/photos/x/y.webp)">x</div>',
  '<div style="clip-path:url(/photos/x/y.webp)">x</div>',
  '<div style="-webkit-mask-image:url(/photos/x/y.webp)">x</div>',
  '<div style="filter:url(/photos/x/y.webp)">x</div>',
  "<style>.a::before{content:url(/photos/x/y.webp)}</style>",
  "<style>@namespace svg url(/photos/x/y.webp);</style>",
  '<svg><mpath href="/photos/x/y.webp"/></svg>',
  '<svg><set attributeName="href" to="/photos/x/y.webp"/></svg>',
  '<a href="/photos/x/y.webp" download>x</a>',
  '<object classid="/photos/x/y.webp"></object>',
  '<embed pluginspage="/photos/x/y.webp">',
  '<link rel="manifest" href="/photos/x/y.webp">',
  '<link rel="prefetch" href="/photos/x/y.webp">',
  '<link rel="prerender" href="/photos/x/y.webp">',
  '<meta name="msapplication-TileImage" content="/photos/x/y.webp">',
  '<meta itemprop="image" content="/photos/x/y.webp">',
  '<link itemprop="image" href="/photos/x/y.webp">',
  "<script>CSS.paintWorklet.addModule('/photos/x/y.webp')</script>",
];

test("round 12: previewLeaks flags them and repaired output is clean", () => {
  for (const doc of LEAKS12) {
    assert.ok(previewLeaks(doc).length > 0, doc);
    const out = repairDocument(doc).html;
    assert.ok(!out.includes("photos/x"), doc + " -> " + out);
    assert.deepEqual(previewLeaks(out), [], doc);
  }
});

test("round 12: dns-prefetch host hint stays clean", () => {
  assert.deepEqual(previewLeaks('<link rel="dns-prefetch" href="//photos.example.com">'), []);
});

// Round 13 (18:55 ET adversarial pass): ~95 fresh carriers probed.
// Real miss found and fixed: a scheme with fewer than two slashes
// (https:/photos/..., https:photos/..., https:./photos/...) resolves
// against the current origin/base and reaches the guarded path, but
// previewLeaks did not flag it (repair already stripped it as
// external); same for base/codebase root values. Everything else
// probed was already clean; pinned below. ////photos/... resolves
// to host "photos", not the guarded path, and stays clean; bare
// /photos (namespace root, no file) stays a plain mention.
const LEAKS13 = [
  '<img src="https:/photos/x/y.webp">',
  '<img src="https:photos/x/y.webp">',
  '<img src="https:./photos/x/y.webp">',
  '<img src="http:/photos/x/y.webp">',
  '<div style="background:url(https:/photos/x/y.webp)">x</div>',
  '<base href="https:/photos/">',
  '<base href="https:photos/">',
  '<div codebase="https:/photos/x/">x</div>',
  '<link rel="icon" href="/photos/x/y.webp">',
  '<link rel="apple-touch-icon" href="/photos/x/y.webp">',
  '<link rel="modulepreload" href="/photos/x/y.webp">',
  '<fencedframe src="/photos/x/y.webp"></fencedframe>',
  '<math><mi href="/photos/x/y.webp">x</mi></math>',
  '<style>@import "/photos/x/y.webp";</style>',
  "<style>@page{background:url(/photos/x/y.webp)}</style>",
  "<style>@counter-style c{system:cyclic;symbols:url(/photos/x/y.webp)}</style>",
  '<div style="--x:url(/photos/x/y.webp);background:var(--x)">x</div>',
  '<div style="background:image(url(/photos/x/y.webp))">x</div>',
  '<img src="photos/x/y.webp">',
  '<img src="../photos/x/y.webp">',
  '<img src="/z/%2e%2e/photos/x/y.webp">',
  '<div data-x="photos/x/y.webp">x</div>',
  '<div style="background:url(photos/x/y.webp)">x</div>',
  '<base href="photos/">',
  '<img srcset="photos/x/y.webp 1x">',
  '<picture><source srcset="/photos/x/y.webp 1x"><img src="data:,x"></picture>',
  '<svg><foreignObject><img src="/photos/x/y.webp"></foreignObject></svg>',
  '<q cite="/photos/x/y.webp">x</q>',
  '<script type="importmap">{"imports":{"/x/":"/photos/x/y.webp"}}</script>',
  '<script type="speculationrules">{"prerender":[{"urls":["/photos/x/y.webp"]}]}</script>',
  "<object data=\"data:image/svg+xml,<svg><image href='/photos/x/y.webp'/></svg>\"></object>",
  "<details open ontoggle=\"fetch('/photos/x/y.webp')\">x</details>",
  '<div itemid="/photos/x/y.webp">x</div>',
  '<img src="&#x2f;photos/x/y.webp">',
  '<img src="%2fphotos/x/y.webp">',
];

test("round 13: previewLeaks flags them and repaired output is clean", () => {
  for (const doc of LEAKS13) {
    assert.ok(previewLeaks(doc).length > 0, doc);
    const out = repairDocument(doc).html;
    assert.ok(!out.includes("photos/x"), doc + " -> " + out);
    assert.deepEqual(previewLeaks(out), [], doc);
  }
});

test("round 13: host-form and bare-root mentions stay clean", () => {
  assert.deepEqual(previewLeaks('<img src="////photos/x/y.webp">'), []);
  assert.deepEqual(previewLeaks('<div data-x="/photos">x</div>'), []);
  assert.deepEqual(previewLeaks('<img src="https:/example.com/photos/x/y.webp">'), []);
});

// Round 14 (19:05 ET adversarial pass): namespace-root values that
// percent-encode the guarded directory (encoded p/slash/dot-segment,
// entity-spelled percent, C0 prefix) or hide it as a later entry in
// a multi-value archive list evaded previewLeaks' root check, while
// repair already removed/stripped them. Fixed in the root check
// (bounded percent-decode, C0 strip, archive split). Credentialed
// absolute URLs, tab/entity-split schemes, importmap values and
// SMIL values probed already flagged; pinned below.
const LEAKS14 = [
  '<base href="/%70hotos/x/"><img src="y.webp">',
  '<base href="/z/%2e%2e/photos/x/"><img src="y.webp">',
  '<base href="/photos%2fx/"><img src="y.webp">',
  '<base href="%2fphotos/x/"><img src="y.webp">',
  '<base href="&#37;70hotos/x/"><img src="y.webp">',
  '<div codebase="/%70hotos/x/">x</div>',
  '<base href="\x01/photos/x/"><img src="y.webp">',
  '<object archive="/ok.jar /photos/x/y.jar"></object>',
  '<img src="https://user:pass@example.com/photos/x/y.webp">',
  '<img src="https&#58;/photos/x/y.webp">',
  '<script type="importmap">{"imports":{"x":"/photos/x/y.webp"}}</script>',
  '<svg><animate values=";/photos/x/y.webp"/></svg>',
];

test("round 14: previewLeaks flags them and repaired output is clean", () => {
  for (const doc of LEAKS14) {
    assert.ok(previewLeaks(doc).length > 0, doc);
    const out = repairDocument(doc).html;
    assert.ok(!out.includes("photos/x"), doc + " -> " + out);
    assert.deepEqual(previewLeaks(out), [], doc);
  }
});

test("round 14: encoded non-photos roots stay clean", () => {
  assert.deepEqual(previewLeaks('<base href="/%69mages/x/">'), []);
  assert.deepEqual(previewLeaks('<object archive="/ok.jar /images/y.jar"></object>'), []);
});

// Round 15 (19:15 ET): previewLeaks matched only the catalog shape
// photos/<dir>/<file>.webp, so guarded-namespace references in any
// other shape (/photos/x.webp, .png, uppercase, extensionless,
// double-slash) slipped the switch-on smoke detector even though
// repairDocument stripped them and the Worker guard covers all of
// /photos/*. Detector widened to first-segment "photos" (any case)
// plus at least one more segment; bare mentions stay unflagged.
const LEAKS15 = [
  '<div data-src="/photos/x.webp"></div>',
  '<div data-src="/photos/x/y.png"></div>',
  '<div data-src="/photos/x/y"></div>',
  '<div data-src="/photos/x/y.WEBP"></div>',
  '<div data-src="/PHOTOS/x/y.webp"></div>',
  '<div data-src="/photos//x.webp"></div>',
  '<a href="photos/x">x</a>',
  '<base href="/PHOTOS/x/">',
];

test("round 15: previewLeaks flags every guarded-namespace shape", () => {
  for (const doc of LEAKS15) {
    assert.ok(previewLeaks(doc).length > 0, doc);
    assert.deepEqual(previewLeaks(repairDocument(doc).html), [], doc);
  }
});

test("round 15: mentions and lookalike segments stay unflagged", () => {
  for (const doc of [
    '<div data-x="/photos">x</div>',
    "<p>Visit our /photos page</p>",
    '<a href="#photos">Photos</a>',
    '<img src="/photography/studio.jpg" alt="studio">',
    '<img src="/photoshoot.jpg" alt="shoot">',
    '<img src="data:image/webp;base64,AAAA" alt="embedded">',
  ])
    assert.deepEqual(previewLeaks(doc), [], doc);
});

// Round 16 (19:25 ET): comment-joined/spaceless @import fetched past
// repair; CSS strings and custom properties carried the guarded path
// out of repair (tripping the detector on repaired output); backtick
// template literals, string concatenation, path-parameter spellings
// and entity-spelled attribute names slipped previewLeaks.
const LEAKS16 = [
  '<style>@import/**/"/photos/x/y.webp";</style>',
  '<style>@import /*c*/ "/photos/x/y.webp" screen;</style>',
  '<style>@import"/photos/x/y.webp";</style>',
  '<style>a::before{content:"/photos/x/y.webp"}</style>',
  '<style>@font-face{src:"/photos/x/y.webp"}</style>',
  "<style>:root{--x:/photos/x/y.webp}</style>",
  '<div style="--x:/photos/x/y.webp;background:url(var(--x))"></div>',
  "<script>new Image().src=`/photos/x/y.webp`</script>",
  '<script>new Image().src="/pho"+"tos/x/y.webp"</script>',
  '<div onclick="new Image().src=`/photos/x/y.webp`"></div>',
  '<div data-src="/photos;/x/y.webp"></div>',
  '<div data-src="/photos;v=1/x/y.webp"></div>',
  '<img sr&#99;="/photos/x/y.webp">',
];

test("round 16: previewLeaks flags them and repaired output is clean", () => {
  for (const doc of LEAKS16) {
    assert.ok(previewLeaks(doc).length > 0, doc);
    const out = repairDocument(doc).html;
    assert.ok(!out.includes("photos/x"), doc + " -> " + out);
    assert.deepEqual(previewLeaks(out), [], doc);
  }
});

test("round 16: clean CSS strings and mentions stay clean", () => {
  for (const doc of [
    '<style>a::before{content:"Our photos"}</style>',
    "<style>:root{--brand:#365b54}a{color:var(--brand)}</style>",
    '<div alt="photos; fun">x</div>',
    '<style>a{background:url("data:image/webp;base64,AAAA")}</style>',
  ]) {
    assert.deepEqual(previewLeaks(doc), [], doc);
    assert.deepEqual(previewLeaks(repairDocument(doc).html), [], doc);
  }
  assert.ok(
    repairDocument('<style>a::before{content:"Our photos"}</style>').html.includes("Our photos"),
  );
});

// Round 17 (19:35 ET): EOF-truncated carriers and CSS comments inside
// url(). An unclosed script executes to EOF and an unclosed tag's
// attributes rode past every pass needing ">"; url(/*c*//photos/...)
// fetched past previewLeaks; a DOCTYPE entity subset carried the path.
const LEAKS17 = [
  '<img src="/photos/x/y.webp"',
  "<img src=/photos/x/y.webp",
  "<img src='/photos/x/y.webp'",
  '<img src="/photos/x/y.webp" alt="unclosed',
  '<div data-x="/photos/x/y.webp"',
  '<a href="/photos/x/y.webp"',
  '<svg><image href="/photos/x/y.webp"',
  '<script>fetch("/photos/x/y.webp")',
  "<style>.a{background:url(/*c*//photos/x/y.webp)}</style>",
  "<style>.a{background:url(/ph/**/otos/x/y.webp)}</style>",
  '<div style="background:url(/*c*//photos/x/y.webp)"></div>',
  '<!DOCTYPE html [<!ENTITY x "/photos/x/y.webp">]><p>hi</p>',
];

test("round 17: previewLeaks flags them and repaired output is clean", () => {
  for (const doc of LEAKS17) {
    assert.ok(previewLeaks(doc).length > 0, doc);
    const out = repairDocument(doc).html;
    assert.ok(!out.includes("photos/x"), doc + " -> " + out);
    assert.deepEqual(previewLeaks(out), [], doc);
  }
});

test("round 17: clean doctype and trailing text stay clean", () => {
  for (const doc of [
    "<!DOCTYPE html><p>hi</p>",
    "<p>Our photos</p>",
    '<div style="background:url(/*c*/data:image/webp;base64,AAAA)"></div>',
  ]) {
    assert.deepEqual(previewLeaks(doc), [], doc);
    assert.deepEqual(previewLeaks(repairDocument(doc).html), [], doc);
  }
  assert.ok(repairDocument("<!DOCTYPE html><p>hi</p>").html.includes("<!DOCTYPE html>"));
});

// Round 18 (19:45 ET): saturation probe — 57 fresh carriers, all
// already clean in repair + flagged by previewLeaks except the
// documented host-form ////photos (not same-origin). Pin the shapes
// not already covered so the packet cannot regress silently.
const LEAKS18 = [
  '<div><template shadowrootmode="open"><img src="/photos/x/y.webp"></template></div>',
  '<math><annotation-xml encoding="text/html"><img src="/photos/x/y.webp"></annotation-xml></math>',
  '<iframe srcdoc="&lt;img src=/photos/x/y.webp&gt;"></iframe>',
  '<svg><animate attributeName="href" from="/photos/x/y.webp" to="/photos/x/y.webp"/></svg>',
  '<svg><set attributeName="href" to="/photos/x/y.webp"/></svg>',
  '<svg><mpath href="/photos/x/y.webp"/></svg>',
  '<style>@import url("/photos/x/y.webp") layer supports(display:grid);</style>',
  "<style>a{cursor:url(/photos/x/y.webp),auto;list-style-image:url(/photos/x/y.webp);border-image-source:url(/photos/x/y.webp);-webkit-mask-box-image:url(/photos/x/y.webp);shape-outside:url(/photos/x/y.webp);clip-path:url(/photos/x/y.webp);filter:url(/photos/x/y.webp);content:url(/photos/x/y.webp)}</style>",
  "<style>a{background:cross-fade(url(/photos/x/y.webp) 50%,red);background:image(url(/photos/x/y.webp))}</style>",
  '<link rel="preload" as="image" imagesrcset="/photos/x/y.webp 1x">',
  '<link rel="mask-icon" href="/photos/x/y.webp">',
  "<style>@counter-style x{system:cyclic;symbols:url(/photos/x/y.webp)}</style>",
  '<isindex formaction="/photos/x/y.webp">',
  '<menuitem icon="/photos/x/y.webp">',
  '<command icon="/photos/x/y.webp">',
  '<object codebase="/photos/" data="x/y.webp"></object>',
  '<applet codebase="/photos/" archive="x.jar"></applet>',
  '<img srcset="data:image/png;base64,AAAA 1x, /photos/x/y.webp 2x">',
];

test("round 18: previewLeaks flags them and repaired output is clean", () => {
  for (const doc of LEAKS18) {
    assert.ok(previewLeaks(doc).length > 0, doc);
    const out = repairDocument(doc).html;
    assert.ok(!out.includes("photos/x"), doc + " -> " + out);
    assert.deepEqual(previewLeaks(out), [], doc);
  }
});

// Porting guard (19:55 ET): packet design.js must keep main's #185
// previewLinks behavior — wholesale port must not regress it.
test("previewDocument keeps #185 in-page link rewrite", () => {
  const out = previewDocument(
    '<!doctype html><html><head><title>t</title></head><body><a href="#menu" target="_top">Menu</a></body></html>',
  );
  assert.ok(out.includes('href="about:srcdoc#menu"'), out);
  assert.ok(!out.includes('target="_top"'), out);
});
