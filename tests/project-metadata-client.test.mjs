import test from "node:test";
import assert from "node:assert/strict";
import { createProjectMetadataClient } from "../public/project-metadata-client.mjs";
const projectId = "11111111-1111-4111-8111-111111111111";
const op = "22222222-2222-4222-8222-222222222222";
const path = "/api/projects/" + projectId + "/metadata";
const deferred = () => {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
};
function fixture() {
  let current = true,
    record = null,
    latest = { projectId, title: "Original", metadataVersion: 1, writeAllowed: true },
    receipt = null,
    lose = false,
    held = null,
    beforeDispatchLoss = false,
    loseCancel = false,
    cancelled = null;
  const calls = [];
  const j = {
    read: async () => record,
    reserve: async (r) => {
      if (record) return false;
      record = { ...r };
      return true;
    },
    clear: async (p, id) => {
      if (record?.operationId !== id) return false;
      record = null;
      return true;
    },
  };
  const transport = async (url, init) => {
    calls.push([url, init.method, init.body]);
    if (held && init.method === "PATCH") await held.promise;
    if (url === path && init.method === "GET") return Response.json(latest);
    if (url === path && init.method === "PATCH") {
      const b = JSON.parse(init.body);
      if (beforeDispatchLoss)
        return Response.json({ error: "outcome_unconfirmed" }, { status: 503 });
      if (cancelled?.operationId === b.operationId)
        return Response.json({ error: "conflict" }, { status: 409 });
      if (receipt?.operationId === b.operationId) return Response.json({ receipt });
      if (b.expectedMetadataVersion !== latest.metadataVersion)
        return Response.json({ error: "conflict" }, { status: 409 });
      latest = { ...latest, title: b.title, metadataVersion: latest.metadataVersion + 1 };
      receipt = {
        projectId,
        operationId: b.operationId,
        title: b.title,
        metadataVersion: latest.metadataVersion,
      };
      if (lose) return Response.json({ error: "outcome_unconfirmed" }, { status: 503 });
      return Response.json({ receipt });
    }
    if (url === path + "/cancel" && init.method === "POST") {
      const body = JSON.parse(init.body);
      if (receipt) return Response.json({ receipt });
      cancelled = { projectId, ...body };
      if (loseCancel) return Response.json({ error: "outcome_unconfirmed" }, { status: 503 });
      return Response.json({ cancelled });
    }
    if (url === path + "/operations/" + op)
      return cancelled
        ? Response.json({ cancelled })
        : receipt
          ? Response.json({ receipt })
          : Response.json({ error: "outcome_unconfirmed" }, { status: 503 });
    throw Error("unexpected call");
  };
  const client = () =>
    createProjectMetadataClient({
      projectId,
      transport,
      captureJournal: async () => j,
      contextIsCurrent: () => current,
      newId: () => op,
    });
  return {
    client,
    calls,
    pending: () => record,
    lose: () => (lose = true),
    loseBefore: () => (beforeDispatchLoss = true),
    loseCancel: () => (loseCancel = true),
    fence: () => (current = false),
    hold: () => (held = deferred()),
    advance: () => (latest = { ...latest, title: "Later owner edit", metadataVersion: 3 }),
  };
}
test("private rename saves one intent, no plaintext journal, and recovers original receipt with GET after reload", async () => {
  const f = fixture();
  let c = f.client();
  f.lose();
  assert.equal((await c.save("New private name", 1)).status, "unknown");
  assert.equal(f.pending().operationId, op);
  assert.deepEqual(
    Object.keys(f.pending()).sort(),
    ["projectId", "operationId", "expectedMetadataVersion", "contentHash"].sort(),
  );
  assert.ok(!JSON.stringify(f.pending()).includes("New private name"));
  c = f.client();
  assert.equal((await c.save("Different", 1)).status, "pending");
  assert.equal((await c.retry("Different", 1)).status, "intent_mismatch");
  assert.equal(f.calls.filter((c) => c[1] === "PATCH").length, 1);
  f.advance();
  const result = await c.check();
  assert.equal(result.status, "saved");
  assert.equal(result.current.title, "Later owner edit");
  assert.equal(result.current.metadataVersion, 3);
  assert.equal(f.pending(), null);
  assert.equal(f.calls.filter((c) => c[1] === "PATCH").length, 1);
  assert.equal(
    f.calls.filter((c) => c[0] === path + "/operations/" + op && c[1] === "GET").length,
    1,
  );
});
test("double submit and account switch during write cannot repaint or clear pending", async () => {
  const f = fixture(),
    c = f.client(),
    hold = f.hold();
  const p = c.save("New name", 1);
  while (!f.calls.some((c) => c[1] === "PATCH")) await new Promise((r) => setTimeout(r, 0));
  assert.equal((await c.save("Other", 1)).status, "busy");
  f.fence();
  hold.resolve();
  assert.equal((await p).status, "session_changed");
  assert.ok(f.pending());
  assert.equal(f.calls.filter((c) => c[1] === "PATCH").length, 1);
  assert.equal((await c.check()).status, "session_changed");
});
test("invalid name or unavailable durable storage dispatches nothing", async () => {
  const f = fixture();
  for (const name of ["", "x".repeat(66), "A\0B"])
    assert.equal((await f.client().save(name, 1)).status, "invalid");
  const c = createProjectMetadataClient({
    projectId,
    transport: async () => {
      throw Error("must not send");
    },
    captureJournal: async () => null,
    contextIsCurrent: () => true,
  });
  assert.equal((await c.save("Valid", 1)).status, "storage_unavailable");
  assert.equal(f.calls.length, 0);
});

test("explicit cancellation resolves a forgotten pre-dispatch intent, including lost cancel response", async () => {
  const f = fixture();
  f.loseBefore();
  assert.equal((await f.client().save("Forgotten", 1)).status, "unknown");
  assert.equal((await f.client().check()).status, "unknown");
  const pending = f.pending();
  f.loseCancel();
  assert.equal((await f.client().cancel()).status, "unknown");
  assert.deepEqual(f.pending(), pending);
  const checked = await f.client().check();
  assert.equal(checked.status, "cancelled");
  assert.equal(checked.current.title, "Original");
  assert.equal(checked.current.metadataVersion, 1);
  assert.equal(f.pending(), null);
  assert.equal(f.calls.filter((c) => c[1] === "PATCH").length, 1);
  assert.equal(f.calls.filter((c) => c[0] === path + "/cancel").length, 1);
  assert.ok(!f.calls.find((c) => c[0] === path + "/cancel")[2].includes("Forgotten"));
});
test("cancel after an already committed rename keeps that authoritative name", async () => {
  const f = fixture();
  f.lose();
  assert.equal((await f.client().save("New", 1)).status, "unknown");
  const result = await f.client().cancel();
  assert.equal(result.status, "saved");
  assert.equal(result.current.title, "New");
  assert.equal(f.pending(), null);
});
