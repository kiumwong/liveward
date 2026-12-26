import { test } from "node:test";
import assert from "node:assert/strict";
import { createMountedBoundGeneration } from "../public/join/studio-join.mjs";

const html = "<html><body>Original</body></html>";
const output = "<html><body>New</body></html>";
const A = {
  status: "active",
  epoch: 1,
  accountRef: "w1_" + "a".repeat(43),
  expiresAt: Date.now() + 600000,
};
const B = { ...A, epoch: 2, accountRef: "w1_" + "b".repeat(43) };
function fixture() {
  let identity = A,
    owner = A,
    editor = 1,
    receiveCount = 0,
    apply = null;
  const calls = [];
  let response = async () => Response.json({ status: "completed", html: output });
  const gen = createMountedBoundGeneration({
    fetchFn: async (path, init) => {
      calls.push({ path, init });
      return response();
    },
    getIdentity: () => identity,
    getOwner: () => owner,
    seam: {
      captureCanonicalGeneration(kind) {
        const captured = editor;
        return {
          input: {
            kind,
            prompt: "Make it better",
            ...(kind === "refine" ? { html } : {}),
            model: "auto",
            references: [{ url: "https://example.com" }],
            libraryFeatures: ["gallery"],
          },
          isCurrent: () => captured === editor,
          receive: (_html, guard) => {
            receiveCount++;
            apply = guard;
            return true;
          },
        };
      },
    },
  });
  return {
    gen,
    calls,
    setIdentity: (v) => {
      identity = v;
    },
    setOwner: (v) => {
      owner = v;
    },
    edit: () => {
      editor++;
    },
    setResponse: (v) => {
      response = v;
    },
    received: () => receiveCount,
    canApply: () => apply?.() === true,
  };
}
test("untouched or edited A editor cannot send first Refine under account B", async () => {
  const f = fixture();
  f.setIdentity(B);
  assert.equal((await f.gen.submit("refine")).reason, "editor_owner_unverified");
  f.edit();
  assert.equal((await f.gen.submit("generate")).reason, "editor_owner_unverified");
  assert.equal(f.calls.length, 0);
});
test("same account but moved epoch cannot submit retained editor snapshot", async () => {
  const f = fixture();
  f.setIdentity({ ...A, epoch: 2 });
  assert.equal((await f.gen.submit("generate")).reason, "editor_owner_unverified");
  assert.equal(f.calls.length, 0);
});
test("verified new owner sends full input once; edit invalidates staged Apply", async () => {
  const f = fixture();
  f.setIdentity(B);
  f.setOwner(B);
  assert.equal((await f.gen.submit("refine")).status, "ok");
  assert.equal(f.received(), 1);
  assert.equal(f.calls.length, 1);
  const body = JSON.parse(f.calls[0].init.body);
  assert.equal(body.html, html);
  assert.deepEqual(body.libraryFeatures, ["gallery"]);
  assert.equal(body.model, "auto");
  assert.equal(f.canApply(), true);
  f.edit();
  assert.equal(f.canApply(), false);
});
test("held result cannot apply under a different owner", async () => {
  const f = fixture();
  let release, started;
  const began = new Promise((r) => {
    started = r;
  });
  f.setResponse(() => {
    started();
    return new Promise((r) => {
      release = r;
    });
  });
  const pending = f.gen.submit("refine");
  await began;
  f.setIdentity(B);
  f.setOwner(B);
  release(Response.json({ status: "completed", html: output }));
  assert.notEqual((await pending).status, "ok");
  assert.equal(f.received(), 0);
  assert.equal(f.calls.length, 1);
});
test("Stop Waiting aborts local wait and late completion cannot apply", async () => {
  const f = fixture();
  let release, started;
  const began = new Promise((r) => {
    started = r;
  });
  f.setResponse(() => {
    started();
    return new Promise((r) => {
      release = r;
    });
  });
  const pending = f.gen.submit("generate");
  await began;
  assert.equal(f.gen.stopWaiting(), true);
  assert.notEqual((await pending).status, "ok");
  release(Response.json({ status: "completed", html: output }));
  await new Promise((r) => setImmediate(r));
  assert.equal(f.received(), 0);
  assert.equal(f.calls.length, 1);
});

import { bootstrapStudioJoin } from "../public/join/studio-join.mjs";
test("positive config without captured canonical workspace refuses before mount or legacy action", async () => {
  const elements = new Map(
    ["generate", "refine", "newProjectButton", "signinState"].map((id) => [
      id,
      {
        listeners: [],
        addEventListener(type, fn, capture) {
          this.listeners.push({ type, fn, capture });
        },
      },
    ]),
  );
  const doc = { documentElement: { dataset: {} }, getElementById: (id) => elements.get(id) };
  let joined = false,
    calls = 0;
  const result = await bootstrapStudioJoin({
    document: doc,
    window: {},
    seam: {
      setJoinedMode: (value) => {
        joined = value;
      },
    },
    fetchFn: async (path) => {
      calls++;
      assert.equal(path, "/api/studio/config");
      return Response.json(
        { workspaceMountEnabled: true },
        { headers: { "Cache-Control": "private, no-store" } },
      );
    },
    createStudioMount: () => assert.fail("must not mount without real ports"),
  });
  assert.equal(result.reason, "canonical_workspace_unavailable");
  assert.equal(joined, true);
  assert.equal(calls, 1);
  assert.equal(doc.documentElement.dataset.workspaceMount, "off");
  for (const id of ["generate", "refine", "newProjectButton"]) {
    const el = elements.get(id);
    assert.equal(el.disabled, true);
    let stopped = false;
    el.listeners[0].fn({
      stopImmediatePropagation: () => {
        stopped = true;
      },
    });
    assert.equal(stopped, true);
  }
});

test("production asset loader is never called when server flag is off, and invalid staged entry refuses mount", async () => {
  let loads = 0;
  const makeDoc = () => ({ documentElement: { dataset: {} }, getElementById: () => null });
  const off = await bootstrapStudioJoin({
    document: makeDoc(),
    window: {},
    fetchFn: async () =>
      Response.json(
        { workspaceMountEnabled: false },
        { headers: { "Cache-Control": "private, no-store" } },
      ),
    loadProductionWorkspace: async () => {
      loads++;
      return {};
    },
  });
  assert.equal(off.enabled, false);
  assert.equal(loads, 0);
  const on = await bootstrapStudioJoin({
    document: makeDoc(),
    window: {},
    fetchFn: async () =>
      Response.json(
        { workspaceMountEnabled: true },
        { headers: { "Cache-Control": "private, no-store" } },
      ),
    loadProductionWorkspace: async () => {
      loads++;
      return { productionMode: "production" };
    },
    createStudioMount: () => assert.fail("invalid production entry cannot mount"),
  });
  assert.equal(on.reason, "canonical_workspace_unavailable");
  assert.equal(loads, 1);
});
