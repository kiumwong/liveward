import assert from "node:assert/strict";
import test from "node:test";
import { createAccountGenerationClient } from "../public/account-generation-client.mjs";

// A real generated page is JSON-escaped on the wire: newlines, quotes, backslashes and
// non-ASCII text all become escape sequences. The client's duplicate-key guard has to read
// them, or it refuses every real result after the generation has already been charged.
const REF = "w1_" + "A".repeat(43);
const generate = { kind: "generate", prompt: "Design a café", model: "auto" };

function client(bodyFor, type) {
  return createAccountGenerationClient({
    fetchFn: async () =>
      new Response(bodyFor(), { status: 200, headers: { "Content-Type": type } }),
    getIdentity: () => ({ status: "active", epoch: 1, accountRef: REF, expiresAt: 10000 }),
    captureEditor: () => 1,
    isEditorCurrent: (c) => c === 1,
    clock: () => 1000,
  });
}
const json = (data) => () => JSON.stringify(data);
const ndjson = (data) => () => JSON.stringify({ type: "result", status: 200, data }) + "\n";

const realistic =
  '<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<style>\n' +
  'body { font-family: "Inter", sans-serif; }\n.a::after { content: "\\201C"; }\n</style>\n</head>\n' +
  "<body>\n<h1>Rise &amp; Crumb — café</h1>\n<p>Path C:\\bakery\\menu, tab\there, 🍞</p>\n" +
  '<script type="application/json">{"k":"v\\n"}</script>\n' +
  "<p>x</p>\n".repeat(4000) +
  "</body>\n</html>";

for (const [label, type, make] of [
  ["JSON", "application/json", json],
  ["NDJSON", "application/x-ndjson", ndjson],
]) {
  test(`${label}: a real page with newlines, quotes, backslashes and unicode applies`, async () => {
    const out = await client(make({ status: "completed", html: realistic }), type).submit(
      generate,
      { stream: label === "NDJSON" },
    );
    assert.equal(out.status, "completed");
    assert.equal(out.html, realistic);
  });

  test(`${label}: escaped duplicate keys are still refused`, async () => {
    const body = () => {
      const raw = make({ status: "completed", html: "<html></html>" })();
      return raw.replace('"status":"completed"', '"status":"completed","\\u0073tatus":"x"');
    };
    const out = await client(body, type).submit(generate, { stream: label === "NDJSON" });
    assert.equal(out.status, "unknown");
  });

  test(`${label}: a malformed escape fails closed`, async () => {
    const body = () =>
      make({ status: "completed", html: "<html>AAAA</html>" })().replace("AAAA", "\\q");
    const out = await client(body, type).submit(generate, { stream: label === "NDJSON" });
    assert.equal(out.status, "unknown");
  });
}
