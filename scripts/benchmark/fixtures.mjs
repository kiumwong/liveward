// Deterministic synthetic fixtures for the offline audit harness.
// Each fixture is a repaired-HTML-shaped document (post-repair: no scripts,
// iframes, external resources or navigation) with a declared expected
// outcome per check. The harness E2E run renders every fixture and verifies
// the expected finding is detected; the clean fixture must pass every check.
// Fixtures contain no prompts, reference URLs, secrets or user data.
const PIXEL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const INVALID_PIXEL = "data:image/png;base64,!!!not-valid-base64!!!";

function doc(body, head = "") {
  return (
    '<!doctype html><html><head><meta name="viewport" content="width=device-width, ' +
    'initial-scale=1"><style>*{box-sizing:border-box}body{margin:0;font:16px Arial;color:#222;background:#fff}' +
    head +
    "</style></head><body>" +
    body +
    "</body></html>"
  );
}

export const FIXTURES = Object.freeze([
  {
    id: "clean",
    description: "Clean document: passes every check.",
    html: doc(
      "<main><h1>Kinu</h1><p>Welcome to Kinu.</p>" +
        `<img src="${PIXEL}" alt="Kinu dining room" width="600" height="400">` +
        '<a href="#menu">See the menu</a><button type="button">Reserve a table</button>' +
        '<section id="menu"><h2>Menu</h2><p>Seasonal dishes.</p></section></main>',
    ),
    expected: {
      overflow: "pass",
      images: "pass",
      names: "pass",
      h1: "pass",
      contrast: "pass",
      targets: "pass",
    },
  },
  {
    id: "overflow",
    description: "Fixed 2000px-wide element overflows both viewports.",
    html: doc(
      '<main><h1>Kinu</h1><div style="width:2000px;height:40px;background:#ddd">Wide</div>' +
        "<p>Welcome to Kinu.</p></main>",
    ),
    expected: { overflow: "fail" },
  },
  {
    id: "broken-image",
    description: "Image with an undecodable embedded data URI.",
    html: doc(
      `<main><h1>Kinu</h1><img src="${INVALID_PIXEL}" alt="Dining room"><p>Welcome.</p></main>`,
    ),
    expected: { images: "fail" },
  },
  {
    id: "missing-alt",
    description: "Image without an alt attribute.",
    html: doc(
      `<main><h1>Kinu</h1><img src="${PIXEL}" width="600" height="400"><p>Welcome.</p></main>`,
    ),
    expected: { images: "fail" },
  },
  {
    id: "unnamed-control",
    description: "Button with no accessible name.",
    html: doc('<main><h1>Kinu</h1><button type="button"></button><p>Welcome.</p></main>'),
    expected: { names: "fail" },
  },
  {
    id: "low-contrast",
    description: "Dark-grey text on a black background below AA.",
    html: doc('<main><h1>Kinu</h1><p style="color:#333;background:#000">Hard to read.</p></main>'),
    expected: { contrast: "fail" },
  },
  {
    id: "small-target",
    description: "Button smaller than 24x24 CSS pixels.",
    html: doc(
      '<main><h1>Kinu</h1><button type="button" style="width:10px;height:10px;padding:0">X</button>' +
        "<p>Welcome.</p></main>",
    ),
    expected: { targets: "fail" },
  },
  {
    id: "multi-h1",
    description: "Two h1 elements; the product heuristic is exactly one.",
    html: doc("<main><h1>Kinu</h1><h1>Menu</h1><p>Welcome.</p></main>"),
    expected: { h1: "fail" },
  },
  {
    id: "console-error",
    description:
      "Inline event handler is blocked by the preview CSP (script-src 'none'), " +
      "which surfaces as a console error. repairDocument does not strip event handlers.",
    html: doc(
      '<main><h1>Kinu</h1><button type="button" onclick="alert(1)">Reserve</button>' +
        "<p>Welcome.</p></main>",
    ),
    expected: { console: "fail" },
  },
]);

export function fixtureById(id) {
  return FIXTURES.find((fixture) => fixture.id === id) ?? null;
}
