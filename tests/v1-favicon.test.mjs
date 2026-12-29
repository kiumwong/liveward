import assert from "node:assert/strict";
import test from "node:test";
import { repairDocument } from "../public/design.js";
import {
  encodePrivateDocument,
  decodePrivateDocument,
  MAX_DOCUMENT_CHARS,
} from "../src/workspace/document.mjs";
import { prepareNewSavedFavicon, buildConfirmedV1FaviconExport } from "../public/v1-favicon.mjs";
const source =
  "<!doctype html><html><head><title>Orchard</title></head><body><h1>Orchard</h1></body></html>";
const encode = (html) => encodePrivateDocument({ id: "rev-a", documentContractVersion: 1, html });
const present = (revision, repair = repairDocument, expectedRevisionId = "a") =>
  buildConfirmedV1FaviconExport({ expectedRevisionId, revision, repair });
const icon = (result) => result.html.match(/data:image\/png;base64,[A-Za-z0-9+/=]+/)?.[0];

test("v1 saved bytes survive real encode/decode and restore; export modes generate identical icons", async () => {
  const html = await prepareNewSavedFavicon(source, { siteName: "Orchard", accent: "#214d41" });
  assert.ok(html.includes('name="liveward-favicon-v1"'));
  const saved = decodePrivateDocument(encode(html), "rev-a");
  assert.equal(saved.html, html);
  const restored = decodePrivateDocument(encode(saved.html), "rev-b");
  assert.equal(restored.html, html);
  const download = present(saved);
  const publish = present(saved, (html) => repairDocument(html, "preserve"));
  assert.equal(download.favicon, "embedded");
  assert.equal(icon(publish), icon(download));
  assert.equal(icon(present(restored, repairDocument, "b")), icon(download));
  assert.equal(await new Blob([download.html]).text(), download.html);
  assert.equal(encode(saved.html), encode(html));
  assert.equal(await prepareNewSavedFavicon(html, { siteName: "Other" }), html);
});
test("different new site produces its own icon; v1 legacy and opt-out get none", async () => {
  const a = await prepareNewSavedFavicon(source, { siteName: "Orchard", accent: "#214d41" });
  const b = await prepareNewSavedFavicon(source, { siteName: "Florist", accent: "#c45623" });
  const none = await prepareNewSavedFavicon(source, { mode: "none" });
  assert.notEqual(
    icon(present(decodePrivateDocument(encode(a), "rev-a"))),
    icon(present(decodePrivateDocument(encode(b), "rev-a"))),
  );
  assert.equal(present(decodePrivateDocument(encode(source), "rev-a")).favicon, "legacy");
  assert.equal(present(decodePrivateDocument(encode(none), "rev-a")).favicon, "disabled");
});
test("exact saved revision is required and existing data stays unchanged at the size cap", async () => {
  const html = await prepareNewSavedFavicon(source, { siteName: "Orchard" });
  assert.equal(
    present(decodePrivateDocument(encode(html), "rev-a"), repairDocument, "b").ok,
    false,
  );
  const large = source.replace(
    "Orchard</h1>",
    "x".repeat(MAX_DOCUMENT_CHARS - source.length + 7) + "</h1>",
  );
  assert.equal(large.length, MAX_DOCUMENT_CHARS);
  assert.equal(await prepareNewSavedFavicon(large, { siteName: "Orchard" }), large);
});
