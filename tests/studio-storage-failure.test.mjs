import assert from "node:assert/strict";
import test from "node:test";
import { createStudioSaveClient } from "../src/workspace/studio-save-client.mjs";
import { captureBoundWorkspaceClient } from "../src/workspace/studio-bound-client.mjs";
import { createStudioBindingController } from "../src/workspace/studio-binding-controller.mjs";
import { createWorkspaceJournal } from "../src/workspace/studio-journal.mjs";

const projectId = "11111111-1111-4111-8111-111111111111";
const operationId = "22222222-2222-4222-8222-222222222222";
const revisionId = "33333333-3333-4333-8333-333333333333";
const html = "<html><body>Local edits</body></html>";
const contentHash = Buffer.from(
  await crypto.subtle.digest("SHA-256", new TextEncoder().encode(html)),
).toString("hex");
const record = { projectId, operationId, baseRevisionId: null, draftVersion: 0, contentHash };
const input = { projectId, baseRevisionId: null, draftVersion: 0, html };
const failure = () => {
  throw Error("private storage diagnostic");
};
const unavailable = { status: "storage_unavailable" };
const empty = () =>
  Response.json({ project: { id: projectId, revisionId: null, draftVersion: 0, revision: null } });
const saved = () =>
  Response.json({
    project: {
      id: projectId,
      revisionId,
      draftVersion: 1,
      revision: { id: "rev-" + revisionId, documentContractVersion: 1, html },
    },
  });
function clientFixture({
  read = async () => null,
  reserve = async () => true,
  clear = async () => true,
  transfer = true,
  reply,
  current = () => true,
} = {}) {
  const calls = [];
  const client = createStudioSaveClient({
    mode: "test",
    journal: { read, reserve, clear },
    allowTransfer: () => transfer,
    contextIsCurrent: current,
    newId: () => operationId,
    transport: async (path, init) => {
      calls.push(init.method);
      if (reply) return reply(path, init, calls);
      return empty();
    },
  });
  return { client, calls };
}
for (const action of ["save", "check", "replay"]) {
  for (const read of [failure, async () => failure()]) {
    test(
      action +
        " refuses unavailable journal (" +
        (read === failure ? "sync" : "async") +
        ") before network",
      async () => {
        const { client, calls } = clientFixture({ read });
        const result = await (action === "save"
          ? client.save(input)
          : action === "check"
            ? client.check(projectId)
            : client.replay(projectId, html));
        assert.deepEqual(result, unavailable);
        assert.deepEqual(calls, []);
      },
    );
  }
}
for (const reserve of [failure, async () => failure()]) {
  test(
    "failed reservation " + (reserve === failure ? "sync" : "async") + " never submits POST",
    async () => {
      const { client, calls } = clientFixture({ reserve });
      assert.deepEqual(await client.save(input), unavailable);
      assert.deepEqual(calls, ["GET"]);
    },
  );
}
test("failed reservation is not retried automatically", async () => {
  let count = 0;
  const { client, calls } = clientFixture({
    reserve: async () => {
      count++;
      failure();
    },
  });
  await client.save(input);
  assert.equal(count, 1);
  assert.deepEqual(calls, ["GET"]);
});
test("existing pending receipt is not replaced", async () => {
  const { client, calls } = clientFixture({ read: async () => record, reserve: failure });
  assert.deepEqual(await client.save(input), { status: "pending_operation" });
  assert.deepEqual(calls, []);
});
test("local-only policy is evaluated before storage", async () => {
  const { client, calls } = clientFixture({ transfer: false, read: failure });
  assert.deepEqual(await client.save(input), { status: "local_only" });
  assert.deepEqual(calls, []);
});
test("remote reopen remains available when storage is denied", async () => {
  const { client, calls } = clientFixture({ read: failure, reply: saved });
  assert.equal((await client.reopen(projectId)).project.revision.html, html);
  assert.deepEqual(calls, ["GET"]);
});
test("remote commit followed by failed clear remains unknown, never falsely not sent", async () => {
  const { client, calls } = clientFixture({
    clear: failure,
    reply: (_, init, calls) =>
      init.method === "POST"
        ? Response.json({ revisionId, draftVersion: 1 })
        : calls.length === 1
          ? empty()
          : saved(),
  });
  assert.deepEqual(await client.save(input), { status: "outcome_unconfirmed" });
  assert.deepEqual(calls, ["GET", "POST", "GET"]);
});
test("read-only confirmation with clear failure remains unknown", async () => {
  const { client, calls } = clientFixture({
    read: async () => record,
    clear: failure,
    reply: (path) =>
      path.endsWith(operationId)
        ? Response.json({ status: "recorded", revisionId, draftVersion: 1 })
        : saved(),
  });
  assert.deepEqual(await client.check(projectId), { status: "outcome_unconfirmed" });
  assert.deepEqual(calls, ["GET", "GET"]);
});
test("lease invalidation supersedes storage error", async () => {
  let active = true;
  const { client, calls } = clientFixture({
    current: () => active,
    read: async () => {
      active = false;
      failure();
    },
  });
  assert.deepEqual(await client.save(input), { status: "session_changed" });
  assert.deepEqual(calls, []);
});
async function bound(indexedDB, storageDeadlineMs = 25) {
  const controller = createStudioBindingController({
    mode: "test",
    hide: () => {},
    readBinding: async () => ({
      status: "authenticated",
      accountRef: "w1_" + "A".repeat(43),
      expiresAt: new Date(Date.now() + 60000).toISOString(),
    }),
  });
  await controller.refresh();
  const calls = [];
  const lease = await captureBoundWorkspaceClient({
    mode: "test",
    controller,
    indexedDB,
    name: "lw-test-storage-failure",
    storageDeadlineMs,
    allowTransfer: () => true,
    transport: async (_, init) => {
      calls.push(init.method);
      return saved();
    },
  });
  return {
    lease,
    calls,
    controller,
    close: async () => {
      await lease.close();
      controller.dispose();
    },
  };
}
for (const [label, storage] of [
  ["missing IndexedDB", undefined],
  ["denied IndexedDB", { open: failure }],
  ["hung IndexedDB", { open: () => ({}) }],
]) {
  test(label + " closes safely and denies untracked save", async () => {
    const f = await bound(storage);
    try {
      assert.deepEqual(await f.lease.client.save(input), unavailable);
      assert.deepEqual(f.calls, []);
      assert.equal((await f.lease.client.reopen(projectId)).project.revision.html, html);
      assert.deepEqual(f.calls, ["GET"]);
    } finally {
      await f.close();
    }
  });
}
test("closed composed capture cannot reopen or dispatch", async () => {
  const f = await bound(undefined);
  await f.close();
  assert.equal(f.lease.contextIsCurrent(), false);
  assert.deepEqual(await f.lease.client.reopen(projectId), { status: "session_changed" });
  assert.deepEqual(f.calls, []);
});
test("blocked IndexedDB open closes late connection", async () => {
  const req = {};
  let closed = 0;
  const journal = createWorkspaceJournal({
    mode: "test",
    indexedDB: { open: () => req },
    name: "lw-test-blocked",
  });
  const pending = journal.read(projectId);
  req.onblocked();
  await assert.rejects(pending, /blocked/);
  req.result = { close: () => closed++ };
  req.onsuccess();
  assert.equal(closed, 1);
});

test("throwing browser storage getter fails closed before any write or recovery request", async () => {
  const controller = createStudioBindingController({
    mode: "test",
    hide: () => {},
    readBinding: async () => ({
      status: "authenticated",
      accountRef: "w1_" + "A".repeat(43),
      expiresAt: new Date(Date.now() + 60000).toISOString(),
    }),
  });
  const calls = [];
  let reads = 0;
  const config = {
    mode: "test",
    controller,
    name: "lw-test-getter",
    allowTransfer: () => true,
    readIndexedDB: () => {
      reads++;
      throw new DOMException("Storage denied", "SecurityError");
    },
    transport: async (_, init) => {
      calls.push(init.method);
      return saved();
    },
  };
  assert.equal(await captureBoundWorkspaceClient(config), null);
  assert.equal(reads, 0);
  await controller.refresh();
  const lease = await captureBoundWorkspaceClient(config);
  try {
    assert.equal(reads, 1);
    assert.deepEqual(await lease.client.save(input), unavailable);
    assert.deepEqual(await lease.client.check(projectId), unavailable);
    assert.deepEqual(await lease.client.replay(projectId, html), unavailable);
    assert.deepEqual(calls, []);
    assert.equal((await lease.client.reopen(projectId)).project.revision.html, html);
    assert.deepEqual(calls, ["GET"]);
    await assert.rejects(captureBoundWorkspaceClient({ ...config, indexedDB: {} }), /one explicit/);
  } finally {
    await lease.close();
    controller.dispose();
  }
});

test("composed close aborts in-flight reopen without clearing verified account", async () => {
  const controller = createStudioBindingController({
    mode: "test",
    hide: () => {},
    readBinding: async () => ({
      status: "authenticated",
      accountRef: "w1_" + "A".repeat(43),
      expiresAt: new Date(Date.now() + 60000).toISOString(),
    }),
  });
  await controller.refresh();
  let signal;
  const lease = await captureBoundWorkspaceClient({
    mode: "test",
    controller,
    name: "lw-test-close",
    transport: async (_, init) => {
      signal = init.signal;
      return new Promise(() => {});
    },
  });
  try {
    const request = lease.client.reopen(projectId);
    assert.equal(signal.aborted, false);
    await lease.close();
    assert.equal(signal.aborted, true);
    assert.deepEqual(await request, { status: "session_changed" });
    assert.ok(controller.capture());
  } finally {
    await lease.close();
    controller.dispose();
  }
});
