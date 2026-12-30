import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { repairDocument } from "../public/design.js";
import { prepareNewSavedFavicon, buildConfirmedV1FaviconExport } from "../public/v1-favicon.mjs";
import { stripSavedFaviconMarker } from "../public/v1-favicon-marker.mjs";
const source = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
const handler = source.slice(
  source.indexOf('$("download").onclick'),
  source.indexOf('$("insertArtwork").onclick'),
);
const html =
  "<!doctype html><html><head><title>Cafe</title></head><body><h1>Cafe</h1></body></html>";
const marked = await prepareNewSavedFavicon(html, { siteName: "Cafe" });
const revisionId = "synthetic-a";
const exact = buildConfirmedV1FaviconExport({
  expectedRevisionId: revisionId,
  revision: { id: "rev-" + revisionId, documentContractVersion: 1, html: marked },
  repair: repairDocument,
});
function fixture(overrides = {}) {
  const button = {},
    downloads = [],
    anchor = { click: () => downloads.push(anchor.href) };
  const context = vm.createContext({
    html: marked,
    currentProjectId: "a",
    draftRevision: 1,
    operationSeq: 1,
    pendingCode: null,
    candidate: null,
    joinedMode: true,
    confirmedFaviconExport: null,
    $: () => button,
    document: { createElement: () => anchor },
    repairDocument,
    stripSavedFaviconMarker,
    Blob,
    URL: { createObjectURL: (blob) => blob, revokeObjectURL: () => {} },
    setTimeout: () => {},
    ...overrides,
  });
  vm.runInContext(handler, context);
  return { context, downloads, click: () => button.onclick() };
}
test("actual Download handler leaves default-off path identical", async () => {
  const f = fixture({ joinedMode: false });
  await f.click();
  assert.equal(await f.downloads[0].text(), repairDocument(marked).html);
});
test("actual Download handler strips marker and emits no icon on unconfirmed or dirty export", async () => {
  for (const opts of [
    { confirmedFaviconExport: async () => null },
    {
      confirmedFaviconExport: async () => {
        throw Error("offline");
      },
    },
    {
      confirmedFaviconExport: async () => {
        throw Error("must not run");
      },
      pendingCode: "typed",
    },
  ]) {
    const f = fixture(opts);
    await f.click();
    const result = await f.downloads[0].text();
    assert.equal(result, repairDocument(html).html);
    assert.equal(result.includes("liveward-favicon-v1"), false);
    assert.equal(result.includes('rel="icon"'), false);
  }
});
test("actual Download handler uses confirmed bytes and refuses stale asynchronous selection", async () => {
  const f = fixture({ confirmedFaviconExport: async () => exact.html });
  await f.click();
  assert.equal(await f.downloads[0].text(), exact.html);
  for (const change of [
    { currentProjectId: "b" },
    { operationSeq: 2 },
    { pendingCode: "typed" },
    { candidate: {} },
  ]) {
    let resolve;
    const f = fixture({ confirmedFaviconExport: () => new Promise((r) => (resolve = r)) });
    const pending = f.click();
    Object.assign(f.context, change);
    resolve(exact.html);
    await pending;
    assert.equal(f.downloads.length, 0);
  }
  const interrupted = fixture({ confirmedFaviconExport: async () => ({ interrupted: true }) });
  await interrupted.click();
  assert.equal(interrupted.downloads.length, 0);
});

test("moved canonical marker remains stripped from an ordinary dirty export", async () => {
  const moved = marked.replace("</head>", '<meta name="description" content="Updated"></head>');
  const f = fixture({ html: moved, confirmedFaviconExport: async () => null });
  await f.click();
  const out = await f.downloads[0].text();
  assert.equal(out.includes("liveward-favicon-v1"), false);
  assert.ok(out.includes("Updated"));
  assert.equal(out.includes('rel="icon"'), false);
});
