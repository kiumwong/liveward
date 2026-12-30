import assert from "node:assert/strict";
import test from "node:test";
import { createPageBuilder } from "../src/public-page.mjs";
import { publishable, BADGE_HTML } from "../src/badge.mjs";
import { artifactDigest, validDocument } from "../src/publication.mjs";
import { prepareNewSavedFavicon } from "../public/v1-favicon.mjs";
import { stripSavedFaviconMarker } from "../public/v1-favicon-marker.mjs";
import { MAX_DOCUMENT_CHARS } from "../src/workspace/document.mjs";
const html = (label) =>
  "<html><head><title>Cafe</title></head><body><h1>" + label + "</h1></body></html>";
const context = {
  owner: "synthetic",
  projectId: "p1",
  revisionId: "r1",
  documentContractVersion: 1,
};
const builder = (plan = "free", savedFavicon = true) =>
  createPageBuilder({ planOf: async () => plan, badge: publishable, savedFavicon });
const icon = (value) => value.match(/data:image\/png;base64,[A-Za-z0-9+/=]+/)?.[0];

test("publisher only adds bounded PNG for marked confirmed v1 and does not touch badge or legacy exports", async () => {
  const saved = await prepareNewSavedFavicon(html("Orchard"), { siteName: "Cafe" });
  const none = await prepareNewSavedFavicon(html("No icon"), { mode: "none" });
  const free = await builder()(saved, context);
  const pro = await builder("pro")(saved, context);
  assert.ok(icon(free));
  assert.equal(icon(free), icon(pro));
  assert.equal(free.split(BADGE_HTML).length - 1, 1);
  assert.ok(!pro.includes(BADGE_HTML));
  assert.ok(!free.includes("liveward-favicon-v1"));
  assert.ok(!pro.includes("liveward-favicon-v1"));
  assert.equal(await artifactDigest(free), await artifactDigest(await builder()(saved, context)));
  for (const [raw, plain] of [
    [html("Legacy"), html("Legacy")],
    [none, stripSavedFaviconMarker(none)],
  ]) {
    const out = await builder()(raw, context);
    assert.equal(out, await builder("free", false)(plain, context));
    assert.equal(icon(out), undefined);
    assert.ok(!out.includes("liveward-favicon-v1"));
  }
  // Explicit candidate gate and server-derived v1 provenance are both required.
  assert.equal(
    await builder("free", false)(saved, context),
    await builder()(saved, { ...context, documentContractVersion: null }),
  );
  assert.equal(
    icon(await builder()(saved, { ...context, documentContractVersion: null })),
    undefined,
  );
});

test("publisher keeps existing artifact cap: if PNG does not fit, original valid page remains icon-free", async () => {
  const sample = await prepareNewSavedFavicon(html("x"), { siteName: "Cafe" });
  const overhead = (await builder("free", false)(stripSavedFaviconMarker(sample), context)).length;
  const n = MAX_DOCUMENT_CHARS - overhead - 32 + 1;
  const near = await prepareNewSavedFavicon(html("x".repeat(n)), { siteName: "Cafe" });
  assert.ok(near.includes("liveward-favicon-v1"));
  const ordinary = await builder("free", false)(stripSavedFaviconMarker(near), context);
  assert.equal(ordinary.length, MAX_DOCUMENT_CHARS - 32);
  const actual = await builder()(near, context);
  assert.equal(actual, ordinary, "must not exceed old cap or change badge");
  assert.equal(validDocument(actual), true);
  assert.equal(icon(actual), undefined);
  assert.equal(actual.split(BADGE_HTML).length - 1, 1);
});
