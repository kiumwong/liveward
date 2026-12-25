import test from "node:test";
import assert from "node:assert/strict";
import { createCreationContract } from "../public/join/studio-join.mjs";

function setup({ result = { status: "ok" }, html = "<p>site</p>" } = {}) {
  const boxes = { prompt: { value: "" }, title: { value: "Sunday Studio" } };
  for (const b of Object.values(boxes)) b.dispatchEvent = () => true;
  const doc = { getElementById: (id) => boxes[id] ?? null, defaultView: { Event: class {} } };
  let project = "p1";
  let identity = { accountRef: "a", epoch: 1 };
  const calls = [];
  const contract = createCreationContract({
    submit: async (kind) => {
      calls.push({ kind, prompt: boxes.prompt.value, title: boxes.title.value });
      return result;
    },
    quotaAdapter: {
      refresh: async () => ({ stale: false, known: true }),
      snapshot: { generateRemaining: 2 },
      clearForOperation: () => calls.push("clear"),
    },
    appSeam: { getCurrentProjectId: () => project, getHtml: () => html },
    doc,
    identityHolder: { get: () => identity },
  });
  return { contract, calls, setProject: (p) => (project = p), setIdentity: (i) => (identity = i) };
}

test("submit fills the composer, runs the canonical flow once and returns a fenced result", async () => {
  const t = setup();
  const r = await t.contract.submit({ kind: "generate", prompt: " A bakery ", siteName: "Rise" });
  assert.equal(r.status, "completed");
  assert.equal(r.html, "<p>site</p>");
  assert.deepEqual(t.calls, [{ kind: "generate", prompt: "A bakery", title: "Rise" }]);
  assert.equal(r.canApply(), true);
  t.setProject("p2");
  assert.equal(r.canApply(), false);
});

test("canApply is false after the signed-in session changes", async () => {
  const t = setup();
  const r = await t.contract.submit({ prompt: "x" });
  t.setIdentity({ accountRef: "b", epoch: 1 });
  assert.equal(r.canApply(), false);
});

test("a blank name clears the name box so a fresh creation gets the default; references and refine refuse before any send", async () => {
  const t = setup();
  await t.contract.submit({ prompt: "x", siteName: "  " });
  assert.equal(t.calls[0].title, "");
  assert.equal("stopWaiting" in t.contract, false);
  const refs = await t.contract.submit({ prompt: "x", references: [{ url: "https://a.test" }] });
  assert.deepEqual([refs.status, refs.reason], ["blocked", "references_unsupported"]);
  const refine = await t.contract.submit({ kind: "refine", prompt: "x" });
  assert.equal(refine.reason, "invalid_kind");
  const empty = await t.contract.submit({ prompt: "  " });
  assert.equal(empty.reason, "invalid_input");
  assert.equal(t.calls.length, 1);
});

test("limit and blocked results pass through unchanged and never look completed", async () => {
  for (const result of [
    { status: "limit", copy: "used up" },
    { status: "blocked", reason: "creation_not_confirmed" },
    { status: "unknown", reason: "outcome_unconfirmed" },
  ]) {
    const t = setup({ result });
    const r = await t.contract.submit({ prompt: "x" });
    assert.equal(r.status, result.status);
  }
});

test("a second submit while one is running is refused", async () => {
  const t = setup();
  const [a, b] = await Promise.all([
    t.contract.submit({ prompt: "x" }),
    t.contract.submit({ prompt: "x" }),
  ]);
  assert.deepEqual([a.status, b.status].sort(), ["completed", "local_busy"]);
  assert.equal(t.calls.length, 1);
});

test("quota reads the canonical view; inspiration resolves only when empty", async () => {
  const t = setup();
  const q = await t.contract.quota();
  assert.equal(q.known, true);
  assert.equal(q.view.generateRemaining, 2);
  assert.equal((await t.contract.resolveInspiration([])).status, "resolved");
  const bad = await t.contract.resolveInspiration([{ url: "https://a.test" }]);
  assert.equal(bad.status, "unresolved");
  assert.deepEqual(bad.failedUrls, ["https://a.test"]);
});

test("unverified session refuses before anything is sent; template is validated and echoed", async () => {
  const t = setup();
  t.setIdentity(null);
  const none = await t.contract.submit({ prompt: "x" });
  assert.deepEqual([none.status, none.reason], ["blocked", "unverified"]);
  assert.equal(t.calls.length, 0);
  t.setIdentity({ accountRef: "a", epoch: 1 });
  const bad = await t.contract.submit({ prompt: "x", selectedTemplate: 1.5 });
  assert.equal(bad.reason, "invalid_input");
  const ok = await t.contract.submit({ prompt: "x", selectedTemplate: 3 });
  assert.equal(ok.selectedTemplate, 3);
});

test("canApply is false when the session is gone, not only when it changed", async () => {
  const t = setup();
  const r = await t.contract.submit({ prompt: "x" });
  t.setIdentity(null);
  assert.equal(r.canApply(), false);
});

test("a failed or stale quota refresh never returns an older snapshot as known", async () => {
  for (const out of [{ stale: false, known: false }, { stale: true }, null]) {
    const c = createCreationContract({
      submit: async () => ({ status: "ok" }),
      quotaAdapter: {
        refresh: async () => {
          if (out === null) throw new Error("offline");
          return out;
        },
        snapshot: { generateRemaining: 2 },
      },
      appSeam: {},
      doc: {},
      identityHolder: { get: () => ({ accountRef: "a", epoch: 1 }) },
    });
    const q = await c.quota();
    assert.deepEqual([q.known, q.view], [false, null]);
  }
});
