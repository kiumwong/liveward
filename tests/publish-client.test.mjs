import assert from "node:assert/strict";
import test from "node:test";
import { createPublishClient, wasRefused } from "../public/publish-client.mjs";
import { suggestAddress } from "../public/publish-screen.mjs";
import { validAddress } from "../src/publication.mjs";

const json = (status, body) => async () => Response.json(body, { status });

test("only a named refusal is a refusal; everything else may have been recorded", async () => {
  const account = { accountRef: "w1_a", isCurrent: () => true };
  const result = (fetch) => createPublishClient({ fetch, capture: () => account }).change("p", {});
  const refused = await result(json(409, { error: "site_limit" }));
  assert.deepEqual([refused.code, wasRefused(refused)], ["site_limit", true]);
  for (const fetch of [
    json(503, { error: "site_limit" }),
    json(502, {}),
    json(404, {}),
    async () => new Response("<html>", { status: 200 }),
    async () => {
      throw Error("offline");
    },
  ]) {
    const lost = await result(fetch);
    assert.deepEqual([lost.code, wasRefused(lost)], ["outcome_unconfirmed", false]);
  }
});

test("a request carries the displayed account, and a reply for another account is dropped", async () => {
  let current = true;
  const seen = [];
  const client = createPublishClient({
    capture: () => ({ accountRef: "w1_a", isCurrent: () => current }),
    async fetch(path, init) {
      seen.push([path, init.method, init.headers["X-Liveward-Account-Ref"]]);
      current = false;
      return Response.json({ site: { status: "live" } });
    },
  });
  assert.deepEqual(await client.status("a/b"), { ok: false, code: "session_changed" });
  assert.deepEqual(seen, [["/api/projects/a%2Fb/publication", "GET", "w1_a"]]);
  const signedOut = createPublishClient({ capture: () => null, fetch: () => assert.fail() });
  assert.equal((await signedOut.status("p")).code, "session_ended");
});

test("a request that never answers times out as unconfirmed", async () => {
  const client = createPublishClient({
    capture: () => ({ accountRef: "w1_a", isCurrent: () => true }),
    timeoutMs: 5,
    fetch: (_, { signal }) =>
      new Promise((_, reject) => signal.addEventListener("abort", () => reject(Error("aborted")))),
  });
  assert.equal((await client.change("p", {})).code, "outcome_unconfirmed");
});

test("suggested addresses are valid", () => {
  assert.equal(suggestAddress("Sunrise Bakery & Café"), "sunrise-bakery-cafe");
  assert.equal(suggestAddress("Joe’s"), "joes");
  for (const title of [
    "",
    null,
    "日本",
    "A",
    "--",
    "x".repeat(200),
    "a ".repeat(90),
    "Zoë's  No. 1!",
  ])
    assert.ok(validAddress(suggestAddress(title)), String(title));
});
