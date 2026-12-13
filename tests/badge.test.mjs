import assert from "node:assert/strict";
import test from "node:test";
import {
  BADGE_HTML,
  BadgePlacementError,
  badgeRequired,
  publishable,
  stripBadge,
  withBadge,
} from "../src/badge.mjs";
import { CONTENT_CSP } from "../public/content-csp.js";

const DOC = "<!doctype html><html><head><title>t</title></head><body><main>Hi</main></body></html>";

test("Free shows the badge; Creator and Pro may remove it; unknown plans show it", () => {
  assert.deepEqual(["free", "creator", "pro", "enterprise", undefined].map(badgeRequired), [
    true,
    false,
    false,
    true,
    true,
  ]);
  assert.equal(publishable(DOC, "pro"), DOC);
  assert.equal(publishable(DOC, "creator"), DOC);
  assert.ok(publishable(DOC, "free").includes(BADGE_HTML));
});

test("exactly one badge, at the end of the body, whatever the input", () => {
  const once = withBadge(DOC);
  assert.equal(once, DOC.replace("</main></body>", "</main>" + BADGE_HTML + "</body>"));
  assert.equal(withBadge(once), once, "idempotent");
  const spoofed = DOC.replace("<main>", "<p data-liveward-badge>fake</p><main>");
  assert.equal(withBadge(spoofed), once, "an existing badge is replaced, not duplicated");
  const nested = DOC.replace("<main>Hi</main>", "<main>Hi <code>&lt;/body&gt;</code></main>");
  assert.ok(withBadge(nested).endsWith(BADGE_HTML + "</body></html>"));
  assert.equal(withBadge("<p>x</p>"), "<p>x</p>" + BADGE_HTML);
  assert.equal(withBadge("<html><p>x</p></html>"), "<html><p>x</p>" + BADGE_HTML + "</html>");
});

test("the badge fits the site CSP: no links, scripts, images or external styles", () => {
  assert.ok(CONTENT_CSP.includes("style-src 'unsafe-inline'"));
  assert.doesNotMatch(BADGE_HTML, /<(a|script|img|link|iframe)\b|url\(|https?:/i);
  assert.match(BADGE_HTML, />Made with Liveward<\/p>$/);
});

test("tags inside comments, scripts and textareas don't count; only the exact attribute is a badge", () => {
  const customer = '<p data-liveward-badge-note="keep">Customer note</p>';
  const trailing = DOC + "<!-- </body> -->";
  const once = withBadge(trailing);
  assert.equal(
    once,
    DOC.replace("</main></body>", "</main>" + BADGE_HTML + "</body>") + "<!-- </body> -->",
  );
  assert.equal(withBadge(once), once, "idempotent");
  const similar = DOC.replace("<main>", customer + "<main>");
  assert.ok(withBadge(withBadge(similar)).includes(customer), "similar attribute kept");
  const raw = DOC.replace(
    "<main>Hi</main>",
    "<textarea></body></textarea><script></body></script>",
  );
  assert.ok(withBadge(raw).endsWith(BADGE_HTML + "</body></html>"));
  assert.equal(withBadge("<p>x</p><!-- open"), "<p>x</p><!-- open-->" + BADGE_HTML);
  assert.equal(withBadge('<p>x</p><div title="a>b'), '<p>x</p><div title="a>b">' + BADGE_HTML);
  assert.equal(
    withBadge("<p DATA-LIVEWARD-BADGE>a</p><p data-liveward-badge=''>b</p>" + "<p>x</p>"),
    "<p>x</p>" + BADGE_HTML,
  );
});

test("removing a badge never reaches past its own text", () => {
  const input = "<p data-liveward-badge>Made with Liveward<p>Customer note</p>";
  const out = withBadge(withBadge(input));
  assert.equal(out, "<p>Customer note</p>" + BADGE_HTML);
  const nested = '<div><p data-liveward-badge>x</div><p class="keep">Kept</p>';
  assert.equal(withBadge(nested), '<div></div><p class="keep">Kept</p>' + BADGE_HTML);
  assert.equal(withBadge("<p data-liveward-badge>tail"), BADGE_HTML);
});

test("each publish follows the plan at that moment: upgrade strips, downgrade restores", () => {
  const free = publishable(DOC, "free");
  assert.equal((free.match(/data-liveward-badge/g) ?? []).length, 1);
  // Free, then upgrade, then republish the same (badged) document: no badge.
  for (const paid of ["creator", "pro"]) assert.equal(publishable(free, paid), DOC);
  // Downgrade, then republish: exactly one badge again.
  assert.equal(publishable(publishable(free, "pro"), "free"), free);
  assert.equal(stripBadge(stripBadge(free)), DOC);
  const customer = DOC.replace("<main>", '<p data-liveward-badge-note="k">note</p><main>');
  assert.equal(publishable(customer, "pro"), customer, "similar attributes are kept");
});

test("every badge declaration is !important", () => {
  const style = BADGE_HTML.match(/style="([^"]+)"/)[1].split(";");
  assert.ok(style.length >= 10);
  for (const d of style) assert.match(d, / !important$/, d);
  for (const p of ["display:block", "visibility:visible", "opacity:1", "position:static"])
    assert.ok(style.includes(p + " !important"), p);
});

test("markup that would hide the badge is refused, not published unbadged (LW131 P2)", () => {
  const body = (inner) => DOC.replace("<main>Hi</main>", inner);
  for (const [html, reason] of [
    ["<html><frameset><frame></frameset></html>", "frameset"],
    [body("<plaintext>rest"), "plaintext"],
    [body("<template><p>t"), "template"],
    [body("<svg><foreignObject>x"), "foreignobject"],
    [body("<svg><desc>x"), "desc"],
    [body("<svg><title>x"), "title"],
    [body("<math><annotation-xml>x"), "annotation-xml"],
    [body("<select><option>a"), "select"],
    [body("<details><summary>s"), "details"],
    [body("<dialog>d"), "dialog"],
    [body("<div hidden>h"), "div"],
    [body("<section inert>i"), "section"],
    // A </body> inside an unclosed template is not the real end of the body.
    [body("<template></body></template>").replace("</template></body>", "</body>"), "template"],
    // Inside svg, style is an ordinary element, so a </body> in it is not
    // skipped as raw text, and the open svg title still takes the badge in.
    [body("<svg><title>t<style>a{}</body>"), "title"],
  ]) {
    assert.throws(
      () => withBadge(html),
      (e) =>
        e instanceof BadgePlacementError && e.code === "badge_placement" && e.reason === reason,
      html,
    );
    assert.throws(() => publishable(html, "free"), BadgePlacementError);
    assert.equal(publishable(html, "pro"), html, "paid plans don't need placement");
  }
  // Closed containers and ordinary unclosed elements are fine.
  for (const inner of [
    "<template><p>t</p></template><svg><style>a</style></svg><math></math>",
    "<details><summary>s</summary></details><select><option>a</select><dialog>d</dialog>",
    "<div hidden>h</div><img hidden><p>unclosed<li>item",
    "<svg><title></body></title></svg>",
    // </svg> inside an svg style is a real end tag, as in a browser.
    "<svg><style></svg>",
    // A <p> breaks out of open svg or math content back into the body.
    "<svg><text>x",
    "<math><mi>x",
  ]) {
    const html = body(inner);
    assert.ok(withBadge(html).endsWith(BADGE_HTML + "</body></html>"), inner);
  }
});
