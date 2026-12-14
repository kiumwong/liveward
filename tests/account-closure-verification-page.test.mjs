import test from "node:test";
import assert from "node:assert/strict";
import { mountClosureVerificationPage } from "../public/reconfirm.js";

function fixture(result, hash = "") {
  let starts = 0;
  const status = { textContent: "" };
  const begin = {
    hidden: false,
    addEventListener(type, fn) {
      this[type] = fn;
    },
  };
  return {
    status,
    begin,
    starts: () => starts,
    mount: () =>
      mountClosureVerificationPage({
        client: {
          status: async () => result,
          begin: async () => {
            starts++;
          },
        },
        status,
        begin,
        hash,
      }),
  };
}
test("verification requires authoritative availability and an explicit click", async () => {
  const f = fixture({ available: true, status: "available" });
  await f.mount();
  assert.equal(f.begin.hidden, false);
  assert.equal(f.starts(), 0);
  await f.begin.click();
  await f.begin.click();
  assert.equal(f.starts(), 1);
});
test("return hash cannot manufacture a verified identity or restart verification", async () => {
  for (const [result, hash] of [
    [{ available: true, status: "available" }, "#complete"],
    [{ available: true, status: "available" }, "#failed"],
    [{ available: true, status: "waiting" }, ""],
    [{ available: false }, "#complete"],
  ]) {
    const f = fixture(result, hash);
    await f.mount();
    assert.equal(f.begin.hidden, true);
    assert.doesNotMatch(f.status.textContent, /^Identity verified/);
    await f.begin.click();
    assert.equal(f.starts(), 0);
  }
});
test("only server proof reports verified and sends user back to original tab", async () => {
  const f = fixture({ available: true, status: "verified" }, "#complete");
  await f.mount();
  assert.equal(f.begin.hidden, true);
  assert.match(f.status.textContent, /Identity verified.*original Studio tab/);
});
