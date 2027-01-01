import test from "node:test";
import assert from "node:assert/strict";
import { cloudDraftConsent } from "../public/cloud-draft-consent.mjs";
test("embedded literal, entity and CSS-escaped resources require explicit cloud consent", () => {
  for (const html of [
    '<img src="data:image/png;base64,AAAA">',
    '<img src="d&#97;t&#x61;&colon;image/png;base64,AAAA">',
    '<img src="da&Tab;ta:image/png;base64,AAAA">',
    String.raw`<style>i{background:url(\64 ata\3a image/png;base64,AAAA)}</style>`,
    '<img src="d&amp;#97;ta:image/png;base64,AAAA">',
  ]) {
    assert.equal(cloudDraftConsent(html), false, html);
    assert.equal(cloudDraftConsent(html, { includeImages: true }), true, html);
  }
});
test("device-only resources refused even with image consent", () => {
  for (const html of [
    '<img src="blob:https://example.invalid/token">',
    '<img src="f&#x69;le&colon;///private/photo.png">',
    String.raw`<style>i{background:url(\62 lob\3a resource)}</style>`,
    '<iframe srcdoc="<img src=anything>"></iframe>',
  ])
    assert.equal(cloudDraftConsent(html, { includeImages: true }), false, html);
});
test("normal user draft can be saved without image opt-in; no network or mutation", () => {
  const html = '<html><body><h1>Café &amp; pastry</h1><img src="/photos/cafe.webp"></body></html>';
  assert.equal(cloudDraftConsent(html), true);
  assert.equal(cloudDraftConsent(html, { includeImages: true }), true);
  assert.equal(cloudDraftConsent(null), false);
});

test("autosave accepts unchanged confirmed image data but not fresh or ambiguous image transfer", async () => {
  const { cloudAutosaveConsent } = await import("../public/cloud-draft-consent.mjs");
  const base = '<h1>Old</h1><img src="data:image/png;base64,AAAA">';
  assert.equal(cloudAutosaveConsent(base.replace("Old", "New"), base), true);
  assert.equal(cloudAutosaveConsent(base.replace("AAAA", "BBBB"), base), false);
  assert.equal(
    cloudAutosaveConsent(base + '<img src="d&#97;ta:image/png;base64,AAAA">', base),
    false,
  );
  assert.equal(cloudAutosaveConsent(base + '<img src="blob:local">', base), false);
  assert.equal(cloudAutosaveConsent("<h1>Text</h1>", null), false);
  assert.equal(cloudAutosaveConsent("<h1>Text</h1>", base), true);
});
